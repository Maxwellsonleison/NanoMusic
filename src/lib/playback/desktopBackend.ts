import type { LoadGate, LoadRequest, Observation, Outcome, PlaybackBackend, Transport } from "./backend.ts";
import type { WebMediaBackend } from "./webBackend.ts";
import type { EqSettings } from "./equalizer.ts";
import { compatible } from "./equalizer.ts";
import type { EffectStatus } from "./webEffects.ts";

export type NativeSnapshot = {
  extensionError?: string | null;
  extensions?: {
    backend: string | null; processors: string[]; amounts: number[]; bypass: boolean; queuedFrames: number;
    metrics: { blocks: number; totalUs: number; worstUs: number; late: number; rejected: number;
      bypasses: number; lookahead: number; buckets: number[]; faults: [string, string][] };
  } | null;
  positionMs: number; durationMs: number; rate: number; sourceRate: number;
  playing: boolean; ended: boolean; failed: boolean; latencyMs: number; underruns: number;
  analysis?: { frequency: number[]; timeDomain: number[]; rms: number };
};
type ExtensionCommand =
  | { action: "configure"; backend: string | null; processors: string[] }
  | { action: "mix"; amounts: number[]; bypass: boolean };
type Command = ExtensionCommand
  | { action: "prepare"; path: string }
  | { action: "play" | "pause" | "stop" | "release" | "resumeBuiltIn" }
  | { action: "seek"; ms: number }
  | { action: "read"; visual: boolean }
  | { action: "level"; value: number }
  | { action: "effects"; settings: Pick<EqSettings["preset"], "bands" | "preamp"> & { enabled: boolean; post: boolean } };
export type NativeCommand = (id: string, request: Command) => Promise<NativeSnapshot | null>;
type Engine = "web" | "native";
type Route = { engine: Engine; preferred: Engine; switching: boolean; error?: "fallback" | "failed" | "device" | "busy" };
type Session = { id: string; state: NativeSnapshot; sampledAt: number; effects?: EqSettings };
type Listener = (event: "stop" | "playing" | "ended" | "change" | "route" | "error" | "parked", duration?: number) => void;

const candidate = (track: LoadRequest["track"]) => track.mediaKind !== "video" &&
  !!track.nativePath && /\.(mp3|flac|m4a|wav|ogg)$/i.test(track.nativePath);
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// Desktop output ownership lives here. Only the controller advances the queue.
// With Web selected the original gesture -> play() call stays synchronous.
export class DesktopBackend implements PlaybackBackend {
  readonly owner = "desktop";
  readonly web: WebMediaBackend;
  private readonly send?: NativeCommand;
  private route: Route = { engine: "web", preferred: "web", switching: false };
  private listeners = new Set<() => void>();
  private native?: Session;
  private current?: LoadRequest;
  private notify?: Listener;
  private timer?: ReturnType<typeof setTimeout>;
  private tasks?: Promise<void>;
  private level = 0;
  private generation = 0;
  private pausedDuringSwitch = false;
  private visual = true;
  private effectQueued = false;
  private polling = false;
  private save?: (engine: Engine | "switching") => void;

  constructor(web: WebMediaBackend, send?: NativeCommand) {
    this.web = web;
    this.send = send;
  }
  get available() { return !!this.send; }
  get capabilities() {
    return this.native ? { ...this.web.capabilities, engine: "native", effects: "native-eq", analysis: "native-frames" } as const
      : this.web.capabilities;
  }
  getSnapshot = () => this.route;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private update(patch: Partial<Route>) {
    this.route = { ...this.route, ...patch };
    this.listeners.forEach(listener => listener());
  }
  connect(notify: Listener, preferred: Engine, save: DesktopBackend["save"]) {
    this.notify = notify;
    this.save = save;
    this.update({ preferred });
  }

  private queue<T>(fn: () => Promise<T>): Promise<T> {
    const result = (this.tasks ?? Promise.resolve()).then(fn);
    const settled = result.then(() => {}, () => {});
    this.tasks = settled;
    void settled.then(() => { if (this.tasks === settled) this.tasks = undefined; });
    return result;
  }

  private async command(session: Session, command: Command) {
    const state = await this.send!(session.id, command);
    if (!state) throw Error("Missing native state");
    const previous = session.state;
    session.state = state;
    session.sampledAt = performance.now();
    if (this.native === session) {
      if ((previous.extensions?.backend ?? null) !== (state.extensions?.backend ?? null)) this.notify?.("route");
      if (previous.playing !== state.playing) this.notify?.(state.playing ? "playing" : "stop", state.durationMs / 1000);
      if (previous.extensionError !== state.extensionError && (previous.extensionError || state.extensionError)) {
        this.update({});
        if (state.extensionError && !state.failed) this.notify?.("parked");
      }
      if (state.failed && !previous.failed) {
        this.update({ error: "device" });
        this.notify?.("error");
      } else if (state.ended && !previous.ended && !this.route.switching) this.notify?.("ended");
      else if (previous.playing !== state.playing || Math.abs(previous.positionMs - state.positionMs) >= 100 ||
        command.action !== "read") this.notify?.("change");
    }
    return state;
  }

  private async effects(session: Session, settings: EqSettings) {
    const { preset, enabled, analysis } = settings;
    const rate = session.state.rate;
    const valid = compatible(preset, rate);
    const status: EffectStatus = !enabled ? "bypass" : !valid ? "incompatible" :
      preset.preamp || preset.bands.some(b => b.enabled && b.gain) ? "active" : "flat";
    const previous = session.effects;
    if (!previous || previous.analysis !== analysis || previous.enabled !== enabled ||
        previous.preset.bands !== preset.bands || previous.preset.preamp !== preset.preamp) {
      await this.command(session, { action: "effects",
        settings: { enabled: enabled && valid, preamp: preset.preamp, bands: preset.bands, post: analysis === "post" } });
      session.effects = settings;
    }
    return status;
  }

  private scheduleEffects = (): EffectStatus => {
    if (!this.effectQueued) {
      this.effectQueued = true;
      void this.queue(async () => {
        this.effectQueued = false;
        const session = this.native;
        if (!session) return;
        const eq = this.web.equalizer;
        const settings = eq.getSnapshot().settings;
        try {
          const status = await this.effects(session, settings);
          if (eq.getSnapshot().settings === settings) eq.route(status, session.state.rate);
        } catch {
          try { await this.effects(session, { ...settings, enabled: false }); }
          catch { await this.fail(session); }
          eq.route("failed", session.state.rate);
        }
      });
    }
    return "pending";
  };

  private async fail(session: Session) {
    if (session !== this.native) return;
    clearTimeout(this.timer);
    session.state = { ...session.state, failed: true, playing: false, analysis: undefined };
    this.update({ error: "device" });
    this.notify?.("stop");
    this.notify?.("error");
    try { await this.send!(session.id, { action: "release" }); } catch { /* Require a confirmed release before Web can play. */ }
  }

  setVisible(visible: boolean) { this.visual = visible; this.poll(); }
  poll = (id?: string) => {
    if (!this.native || this.native.state.failed || this.polling || id && id !== this.native.id) return;
    this.polling = true;
    clearTimeout(this.timer);
    void this.queue(async () => {
      const session = this.native;
      try {
        if (session) await this.command(session, { action: "read", visual: this.visual && session.state.playing });
      } catch { if (session) await this.fail(session); }
      finally {
        this.polling = false;
        if (this.native && !this.native.state.failed) {
          this.timer = setTimeout(this.poll, this.native.state.playing ? this.visual ? 33 : 500 : 5000);
        }
      }
    });
  };
  get frame() { return this.native?.state; }
  get sessionId() { return this.native?.id; }

  extensions(id: string, command: ExtensionCommand) {
    const generation = this.generation;
    return this.queue(async () => {
      const session = this.native;
      if (!session || session.id !== id || generation !== this.generation || this.route.switching ||
        session.state.failed) throw Error("stale-session");
      if (command.action === "configure" && session.state.playing) throw Error("pause-required");
      return this.command(session, command);
    });
  }
  observe(): Observation | undefined {
    if (!this.native) return this.web.observe();
    const { state, sampledAt } = this.native;
    return { phase: state.failed ? "failed" : state.ended ? "ended" : state.playing ? "playing" : "paused",
      positionMs: state.positionMs, durationMs: state.durationMs, playWhenReady: state.playing, sampledAt };
  }

  private async dropNative() {
    const active = this.native;
    if (!active) return;
    clearTimeout(this.timer);
    await this.send!(active.id, { action: "release" });
    this.native = undefined;
    this.notify?.("stop");
    this.web.externalEffects = undefined;
    this.update({ engine: "web" });
    this.notify?.("route");
  }

  private async startNative(request: LoadRequest, gate: LoadGate, handoff: boolean): Promise<Outcome> {
    const id = crypto.randomUUID();
    const state = await this.send!(id, { action: "prepare", path: request.track.nativePath! });
    if (!state || state.failed || state.playing) {
      await this.send!(id, { action: "release" });
      throw Error("Native preparation failed");
    }
    const session: Session = { id, state, sampledAt: performance.now() };
    const eq = this.web.equalizer;
    let frozen = false;
    let committed = false;
    let resume = false;
    try {
      const settings = eq.getSnapshot().settings;
      if (settings.enabled && !compatible(settings.preset, state.rate)) throw Error("incompatible-rate");
      const status = await this.effects(session, settings);
      if (!gate.current()) return "superseded";
      const old = this.web.observe();
      resume = handoff && !!old?.playWhenReady;
      if (resume && this.web.active && !this.web.active.muted) {
        const media = this.web.active;
        // Lower the outgoing element without changing the user's saved level.
        for (let step = 3; step >= 0; step--) {
          media.volume = this.level * step / 4;
          await delay(4);
        }
        media.pause();
        media.volume = this.level;
      } else this.web.active?.pause();
      frozen = true;
      const ms = Math.round(handoff ? this.web.observe()?.positionMs ?? 0 : request.positionMs);
      if (ms > 0) await this.command(session, { action: "seek", ms });
      let applied: number;
      do {
        applied = this.level;
        await this.command(session, { action: "level", value: applied });
      } while (gate.current() && applied !== this.level);
      if (!gate.current()) return "superseded";
      if (settings !== eq.getSnapshot().settings) throw Error("settings-changed");
      if (session.state.failed) throw Error("Native device unavailable");
      // During handoff Web is parked, but remains recoverable until play is acknowledged.
      if (handoff && resume && !this.pausedDuringSwitch) {
        const started = await this.command(session, { action: "play" });
        if (!started.playing || started.failed) throw Error("Native start failed");
        if (!gate.current()) return "superseded";
        if (this.pausedDuringSwitch) await this.command(session, { action: "pause" });
      }
      this.notify?.("stop");
      this.web.relinquish();
      this.native = session;
      committed = true;
      this.current = request;
      this.web.externalEffects = this.scheduleEffects;
      eq.route(status, state.rate);
      gate.selected();
      this.update({ engine: "native", error: undefined });
      this.notify?.("route");
      if (session.state.playing) this.notify?.("playing", state.durationMs / 1000);
      if (!handoff && gate.autoplay()) {
        await this.command(session, { action: "play" });
      }
      this.poll();
      return "completed";
    } finally {
      if (!committed) {
        try {
          await this.send!(id, { action: "release" });
        } catch (error) {
          // Keep the token for a later release retry. Never unpark Web on an
          // ambiguous acknowledgement from a target that could have started.
          if (frozen) {
            this.web.relinquish();
            this.native = session;
            this.web.externalEffects = this.scheduleEffects;
            this.update({ engine: "native", preferred: "native" });
            this.notify?.("route");
            await this.fail(session);
          }
          throw error;
        }
        if (frozen && resume && gate.current() && !this.pausedDuringSwitch) await this.web.transport("play");
      }
    }
  }

  private async returnToWeb(request: LoadRequest, gate: LoadGate): Promise<Outcome> {
    const session = this.native!;
    const resume = session.state.playing;
    let releasing = false;
    if (!session.state.failed) {
      if (resume) {
        for (let step = 3; step >= 0; step--) {
          await this.command(session, { action: "level", value: this.level * step / 4 });
          await delay(4);
        }
      }
      await this.command(session, { action: "pause" });
      await this.command(session, { action: "level", value: this.level });
    }
    const positionMs = session.state.positionMs;
    try {
      const result = await this.web.load({ ...request, positionMs, autoplay: false },
        { current: gate.current, selected: () => {}, autoplay: () => false });
      if (result !== "completed") throw Error("Web preparation failed");
      const media = this.web.active!;
      const deadline = performance.now() + 5000;
      while (gate.current() && !media.error && (media.readyState < 2 || media.seeking) && performance.now() < deadline) await delay(20);
      if (!gate.current() || media.error || media.readyState < 2 || media.seeking ||
          Math.abs(media.currentTime * 1000 - positionMs) > 250) throw Error("Web seek failed");
      releasing = true;
      await this.dropNative();
      if (!gate.current()) return "superseded";
      if (resume && !this.pausedDuringSwitch) return this.web.transport("play");
      return "completed";
    } catch (error) {
      this.web.relinquish();
      if (this.native === session) {
        this.web.equalizer.route(await this.effects(session, this.web.equalizer.getSnapshot().settings), session.state.rate);
        if (!releasing && gate.current() && resume && !this.pausedDuringSwitch && !session.state.failed)
          await this.command(session, { action: "play" });
        if (releasing) await this.fail(session);
      }
      throw error;
    }
  }

  async switchEngine(target: Engine, allowed: () => boolean) {
    if (!this.available || this.route.switching || !allowed()) return "busy";
    if (target === this.route.engine) {
      this.update({ preferred: target, error: undefined });
      this.save?.(target);
      return "completed";
    }
    const request = this.current;
    if (!request || !candidate(request.track)) { this.update({ error: "failed" }); return "unavailable"; }
    const generation = this.generation;
    const current = () => generation === this.generation && allowed();
    this.pausedDuringSwitch = false;
    this.update({ switching: true, error: undefined });
    this.save?.("switching");
    return this.queue(async () => {
      try {
        if (!current()) return "superseded";
        const gate = { current, selected: () => {}, autoplay: () => false };
        const result = target === "native" ? await this.startNative(request, gate, true) : await this.returnToWeb(request, gate);
        if (result === "completed" || result === "accepted") this.update({ preferred: target });
        else if (target === "web" && !this.native) this.update({ preferred: "web", error: "failed" });
        else if (result !== "superseded") this.update({ error: "failed" });
        return result;
      } catch {
        this.update({ error: this.native?.state.failed ? "device" : "failed" });
        return "failed";
      } finally {
        this.save?.(this.route.preferred);
        this.update({ switching: false });
      }
    });
  }

  load(request: LoadRequest, gate: LoadGate): Promise<Outcome> {
    ++this.generation;
    const preferNative = this.available && this.route.preferred === "native" && request.context !== "preview";
    const webLoad = () => this.web.load(request, { ...gate, selected: () => { this.current = request; gate.selected(); } });
    if (!preferNative && !this.native && !this.tasks) return webLoad();
    return this.queue(async () => {
      if (!gate.current()) return "superseded";
      if (this.native) await this.dropNative();
      if (!gate.current()) return "superseded";
      if (preferNative && candidate(request.track)) {
        try { return await this.startNative(request, gate, false); }
        catch {
          if (this.native) { await this.fail(this.native); return "failed"; }
          if (!gate.current()) return "superseded";
          this.update({ error: "fallback" });
        }
      }
      return webLoad();
    });
  }

  transport(action: Transport, positionMs = 0): Promise<Outcome> {
    const parked = action === "play" && this.native?.state.extensionError ? this.native : undefined;
    if (action === "clear") { ++this.generation; this.current = undefined; }
    if (action === "pause" || action === "stop" || action === "clear") this.pausedDuringSwitch = true;
    if (!this.native && !this.tasks) return this.web.transport(action, positionMs);
    return this.queue(async () => {
      const session = this.native;
      if (parked && session !== parked) return "superseded";
      if (!session) return this.web.transport(action, positionMs);
      if (action === "clear") { await this.dropNative(); return "completed"; }
      if (action === "next" || action === "previous") return "failed";
      if (action === "seek" && !Number.isFinite(positionMs)) return "failed";
      try {
        const result = await this.command(session, action === "seek" ?
          { action, ms: Math.max(0, Math.round(positionMs)) } :
          parked === session && session.state.extensionError ? { action: "resumeBuiltIn" } : { action });
        if (action === "play") this.poll();
        return result.failed || (action === "play" && result.extensionError) ? "failed" : "completed";
      } catch { await this.fail(session); return "failed"; }
    });
  }

  async volume(value: number, muted: boolean, gain: number) {
    this.level = muted ? 0 : Math.max(0, Math.min(1, value * gain));
    await this.web.volume(value, muted, gain);
    if (this.native || this.tasks || this.route.switching) await this.queue(async () => {
      const session = this.native;
      if (!session || session.state.failed) return;
      try { await this.command(session, { action: "level", value: this.level }); }
      catch { await this.fail(session); }
    });
  }
  async mode() {}
  async sleep() {}
  release() {
    ++this.generation;
    this.notify = undefined;
    clearTimeout(this.timer);
    if (this.native || this.tasks) void this.queue(() => this.dropNative()).catch(() => {});
    this.web.release();
  }
}
