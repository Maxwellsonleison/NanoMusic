import type { LoadRequest, LoopMode, Observation, Outcome, PlaybackBackend, ServiceSnapshot, Transport } from "./backend.ts";

export type PlaybackState = Observation & {
  sessionEpoch: number;
  backendEpoch: number;
  loadId: number;
  playbackRevision: number;
  queueRevision: number;
  queue: readonly string[];
  index: number;
  activeTrackId?: string;
  pendingTrackId?: string;
  preview: boolean;
  loopMode: LoopMode;
  volume: number;
  muted: boolean;
  sleepTimerMinutes: number;
};
export type Receipt = { commandId: number; outcome: Outcome; snapshot: PlaybackState };
export type Step =
  | { kind: "none" | "boundary" | "restart" | "delegated" }
  | { kind: "select"; index: number; source: "repeat" | "auto" | "queue" | "shuffle" | "preview" };
export type QueueActions = {
  preview: boolean;
  cuePreview: (queue: readonly string[]) => Promise<void>;
  ended: () => void;
  boundary: (current: () => boolean) => Promise<void>;
  select: (id: string, queue: readonly string[], source: string) => Promise<boolean>;
};

let sessions = 0;
const empty: Observation = { phase: "idle", playWhenReady: false, positionMs: 0, durationMs: null, sampledAt: 0 };
const sameIds = (left: readonly string[], right: readonly string[]) =>
  left === right || (left.length === right.length && left.every((id, index) => id === right[index]));

export function recoveryCandidate<T extends { id: string }>(tracks: T[], failed: string, excluded: Set<string>) {
  const index = tracks.findIndex(track => track.id === failed);
  if (index < 0) return;
  return tracks.slice(index + 1).find(item => !excluded.has(item.id))
    ?? tracks.slice(0, index).reverse().find(item => !excluded.has(item.id));
}

export class PlaybackController {
  private readonly backend: PlaybackBackend;
  private state: PlaybackState = {
    ...empty, sessionEpoch: ++sessions, backendEpoch: 1, loadId: 0, playbackRevision: 0, queueRevision: 0,
    queue: [], index: -1, preview: false, loopMode: "all", volume: .72, muted: false, sleepTimerMinutes: 0,
  };
  private listeners = new Set<() => void>();
  private serial = 0;
  private selection = 0;
  private transportId = 0;
  private endedLoad = -1;
  private serviceEpoch?: string;
  private wantsPlayback = false;
  private sleepTimer?: ReturnType<typeof setTimeout>;

  constructor(backend: PlaybackBackend) { this.backend = backend; }

  get capabilities() { return this.backend.capabilities; }
  desktopRouteChanged() {
    if (this.backend.owner !== "desktop") return;
    this.update({ backendEpoch: this.state.backendEpoch + 1 });
    this.observe();
  }
  // Secondary callers check immediately before dispatch. Host UI retains its
  // ability to interrupt a preview or replace a pending selection.
  checkIntent(kind: "pause" | "change", expected: Pick<PlaybackState, "sessionEpoch" | "playbackRevision">) {
    const state = this.state;
    if (expected.sessionEpoch !== state.sessionEpoch || expected.playbackRevision !== state.playbackRevision) return "conflict";
    if (kind !== "pause" && (state.preview || state.pendingTrackId)) return "busy";
    return "ready";
  }
  getSnapshot = (): Readonly<PlaybackState> => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(patch: Partial<PlaybackState>) {
    const prev = this.state;
    const next = { ...prev, ...patch };
    if (sameIds(prev.queue, next.queue)) next.queue = prev.queue;
    if (next.queue !== prev.queue || next.index !== prev.index || next.activeTrackId !== prev.activeTrackId) next.queueRevision++;
    if (next.queueRevision !== prev.queueRevision || next.loopMode !== prev.loopMode || next.preview !== prev.preview ||
        next.backendEpoch !== prev.backendEpoch || next.loadId !== prev.loadId) next.playbackRevision++;
    if ((Object.keys(patch) as (keyof PlaybackState)[]).every(key => next[key] === prev[key])) return;
    this.state = next;
    this.listeners.forEach(listener => listener());
  }

  // Desktop library edits must never overwrite a service-owned queue.
  editQueue(edit: (queue: readonly string[]) => readonly string[], revision = this.state.queueRevision) {
    if (this.backend.owner === "service" || revision !== this.state.queueRevision) return false;
    const queue = edit(this.state.queue);
    this.update({ queue, index: queue.indexOf(this.state.activeTrackId ?? "") });
    return true;
  }

  reconcileLibrary(ids: string[]) {
    const available = new Set(ids);
    this.editQueue(queue => {
      const retained = queue.filter(id => available.has(id));
      return retained.length ? retained : ids;
    });
  }

  relocate(remap: (id: string) => string) {
    if (this.backend.owner === "service") return;
    const queue = this.state.queue.map(remap);
    const activeTrackId = this.state.activeTrackId && remap(this.state.activeTrackId);
    this.update({ queue, activeTrackId, index: queue.indexOf(activeTrackId ?? "") });
  }

  enqueue(ids: string[], next: boolean) {
    const current = this.state.activeTrackId;
    const selected = new Set(ids.filter(id => id !== current));
    this.editQueue(queue => {
      const retained = queue.filter(id => !selected.has(id));
      const pos = next ? retained.indexOf(current ?? "") + 1 : retained.length;
      return [...retained.slice(0, pos), ...selected, ...retained.slice(pos)];
    });
  }

  acceptService(snapshot: ServiceSnapshot) {
    const restarted = this.serviceEpoch !== undefined && snapshot.epoch !== this.serviceEpoch;
    if (!restarted && snapshot.sampledAt < this.state.sampledAt) return;
    this.serviceEpoch = snapshot.epoch;
    const { epoch, mediaId, ...observed } = snapshot;
    const changed = restarted || mediaId !== this.state.activeTrackId || observed.index !== this.state.index;
    if (restarted) this.invalidate();
    this.update({ ...observed, activeTrackId: mediaId, backendEpoch: this.state.backendEpoch + Number(restarted),
      loadId: this.state.loadId + Number(changed) });
  }

  observe() {
    if (this.backend.owner !== "desktop" || !this.state.activeTrackId) return;
    const observed = this.backend.observe();
    if (!observed) return;
    // Paused clocks do not need a new React snapshot on every analysis tick.
    const prev = this.state;
    if (observed.phase === prev.phase && observed.positionMs === prev.positionMs &&
        observed.durationMs === prev.durationMs && observed.playWhenReady === prev.playWhenReady) return;
    this.update(observed);
  }

  get generation() { return this.selection; }

  invalidate() {
    ++this.selection;
    ++this.transportId;
    this.update({ pendingTrackId: undefined });
  }

  async load(request: LoadRequest): Promise<Receipt> {
    const commandId = ++this.serial;
    if (request.valid && !request.valid()) return { commandId, outcome: "superseded", snapshot: this.state };
    const generation = ++this.selection;
    ++this.transportId;
    this.wantsPlayback = request.autoplay;
    const current = () => this.selection === generation && (request.valid?.() ?? true);
    this.update({ pendingTrackId: request.track.id });
    let outcome: Outcome;
    try {
      outcome = await this.backend.load(request, {
        current, autoplay: () => this.wantsPlayback,
        selected: () => {
          if (!current()) return;
          request.selected?.(current);
          if (this.backend.owner === "service") {
            this.update({ preview: request.context === "preview" });
            return;
          }
          const queue = request.tracks.map(item => item.id);
          const id = request.track.id;
          this.update({ ...empty, activeTrackId: id, pendingTrackId: undefined, queue, index: queue.indexOf(id),
            phase: "ready", positionMs: request.positionMs, loadId: this.state.loadId + 1,
            preview: request.context === "preview", playWhenReady: this.wantsPlayback });
        },
      });
    } catch (error) {
      if (current()) throw error;
      outcome = "superseded";
    } finally {
      if (this.selection === generation) this.update({ pendingTrackId: undefined });
    }
    if (!current()) outcome = "superseded";
    else this.observe();
    return { commandId, outcome, snapshot: this.state };
  }

  async clearSelection() {
    return this.execute("clear", undefined, undefined, true);
  }

  transport(action: Exclude<Transport, "next" | "previous">, positionMs?: number, revision?: number) {
    return this.execute(action, positionMs, revision, false);
  }

  private async execute(action: Transport, positionMs: number | undefined, revision: number | undefined, retainQueue: boolean): Promise<Receipt> {
    const commandId = ++this.serial;
    const receipt = (outcome: Outcome): Receipt => ({ commandId, outcome, snapshot: this.state });
    if (revision !== undefined && revision !== this.state.playbackRevision) return receipt("conflict");
    if (action === "seek" && !Number.isFinite(positionMs)) return receipt("failed");
    if (action === "clear") this.invalidate();
    if (action === "play" || action === "pause" || action === "stop") this.wantsPlayback = action === "play";
    const intent = ++this.transportId;
    if (action === "play" || action === "seek") this.endedLoad = -1;
    const outcome = await this.backend.transport(action, positionMs);
    if (intent !== this.transportId) return receipt("superseded");
    if (action === "clear" && this.backend.owner === "desktop") {
      this.update({ ...empty, activeTrackId: undefined, queue: retainQueue ? this.state.queue : [], index: -1,
        preview: false, loadId: this.state.loadId + 1 });
    } else this.observe();
    return receipt(outcome);
  }

  toggle() {
    const current = this.backend.observe() ?? this.state;
    if (this.state.pendingTrackId && this.wantsPlayback) return this.transport("pause");
    return this.transport(current.playWhenReady ? "pause" : "play");
  }

  async advance(direction: -1 | 1, natural: boolean, actions: QueueActions, revision?: number): Promise<Outcome> {
    const { playbackRevision, queue } = this.state;
    if (revision !== undefined && revision !== playbackRevision) return "conflict";
    const next = this.step(direction, natural, actions.preview);
    if (next.kind === "none") return "no-media";
    if (next.kind === "delegated") {
      return (await this.execute(direction > 0 ? "next" : "previous", undefined, revision, false)).outcome;
    }
    if (next.kind === "restart") return (await this.transport("seek", 0)).outcome;
    if (next.kind === "select" && next.source === "preview") {
      await actions.cuePreview([...queue.slice(next.index), ...queue.slice(0, next.index)]);
      return "accepted";
    }
    if (natural) actions.ended();
    if (next.kind === "boundary") {
      const generation = this.selection;
      await actions.boundary(() => generation === this.selection && playbackRevision === this.state.playbackRevision);
      return "boundary";
    }
    if (next.kind !== "select") return "no-media";
    return await actions.select(queue[next.index], queue, next.source) ? "accepted" : "failed";
  }

  // Decide synchronously so that a browser user gesture can reach play() in the same task.
  step(direction: -1 | 1, natural: boolean, preview: boolean, random = Math.random): Step {
    if (this.backend.owner === "service") return { kind: natural ? "none" : "delegated" };
    const { index, queue, loopMode, loadId, pendingTrackId } = this.state;
    if (index < 0 || !queue.length || (natural && (pendingTrackId || this.endedLoad === loadId))) return { kind: "none" };
    if (natural) this.endedLoad = loadId;
    if (!natural && direction === -1 && (this.backend.observe()?.positionMs ?? 0) > 3000) return { kind: "restart" };
    const repeat = natural && loopMode === "single";
    let target = repeat ? index : index + direction;
    if (preview) return { kind: "select", index: (target + queue.length) % queue.length, source: "preview" };
    if (loopMode === "shuffle" && queue.length > 1) {
      target = Math.floor(random() * (queue.length - 1));
      if (target >= index) target++;
    }
    if (target < 0 || target >= queue.length) {
      if (loopMode !== "shuffle" && loopMode !== "all") return { kind: "boundary" };
      target = (target + queue.length) % queue.length;
    }
    return { kind: "select", index: target, source: repeat ? "repeat" : loopMode === "shuffle" ? "shuffle" : natural ? "auto" : "queue" };
  }

  restoreMode(loopMode: LoopMode) {
    if (this.backend.owner === "desktop") this.update({ loopMode });
  }
  async setMode(loopMode: LoopMode) {
    this.restoreMode(loopMode);
    await this.backend.mode(loopMode);
  }
  setLevel(volume: number, muted = this.state.muted) {
    if (Number.isFinite(volume)) this.update({ volume: Math.max(0, Math.min(1, volume)), muted });
  }
  applyGain(gain: number) {
    return this.backend.volume(this.state.volume, this.state.muted, gain);
  }
  async setSleep(minutes: number) {
    if (this.backend.owner === "desktop") this.update({ sleepTimerMinutes: minutes });
    await this.backend.sleep(minutes);
  }
  scheduleSleep(onEnd: () => void) {
    clearTimeout(this.sleepTimer);
    const { playWhenReady, sleepTimerMinutes } = this.state;
    if (this.backend.owner === "desktop" && playWhenReady && sleepTimerMinutes > 0) {
      this.sleepTimer = setTimeout(() => {
        void this.transport("pause");
        this.update({ sleepTimerMinutes: 0 });
        onEnd();
      }, sleepTimerMinutes * 60000);
    }
    return () => clearTimeout(this.sleepTimer);
  }
  release() {
    this.invalidate();
    clearTimeout(this.sleepTimer);
    this.backend.release();
  }
}
