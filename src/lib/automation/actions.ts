import type { VisualObservation } from "./visual.ts";
import type { PlaybackController } from "../playback/controller.ts";
import type { LoopMode, Outcome } from "../playback/backend.ts";
import type { LocalTrack } from "../../BrowseViews";
import type { DesktopPlaylist } from "../desktopLibrary.ts";

// Arguments are validated against the Rust tool descriptor before entering this module.
export type Args = {
  operationKey?: string;
  expectedRevision?: string;
  cursor?: string;
  limit?: number;
  positionMs: number;
  muted: boolean;
  percent: number;
  mode: LoopMode | "auto";
  trackId: string;
  trackIds?: string[];
  itemIds: string[];
  placement: "next" | "end";
  query: string;
  album?: string;
  artist?: string;
  favorite: boolean;
  playlistId: string;
  title?: string;
  description?: string;
  startTrackId?: string;
  beforeTrackId?: string | null;
  effectId?: string;
  themeId: string;
};
export type Job = {
  client: string;
  id: string;
  name: string;
  args: Args;
  confirm: boolean;
  expiresAtMs: number;
  budgetMs: number;
};
export type Data = Record<string, unknown>;
export type Context = {
  claim: () => Promise<void>;
  valid: () => boolean;
  confirm: (message: string) => Promise<void>;
};
export type Host = {
  language: string;
  playback: PlaybackController;
  busy: () => boolean;
  preview: () => boolean;
  library: LocalTrack[];
  epoch: number;
  tracks: Map<string, LocalTrack>;
  start: (track: LocalTrack, queue: LocalTrack[]) => Promise<Outcome>;
  move: (direction: -1 | 1, revision: number) => Promise<Outcome>;
  favorite: (track: LocalTrack, favorite: boolean) => Promise<void>;
  playlists: () => Promise<DesktopPlaylist[]>;
  members: (id: number) => Promise<string[]>;
  edit: (values: Data) => Promise<{ id: number; revision?: number; count: number; changed: number; skipped: number }>;
  refresh: (target: number) => Promise<void>;
  effects: () => { id: string; name: string; kind: string; selected: boolean }[];
  automatic: boolean;
  observeEffect: () => Promise<VisualObservation>;
  selectEffect: (id: string | null) => Promise<void>;
};

export class Rejected extends Error {}
export function fail(code: string): never {
  throw new Rejected(code);
}
export function text(value?: string) {
  if (!value || /[\/\\]|(?:file|data|https?|asset):|[A-Za-z]:[^\s]/i.test(value)) return "";
  return [...value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")].slice(0, 160).join("");
}
const opaque = () =>
  [...crypto.getRandomValues(new Uint8Array(16))].map((n) => n.toString(16).padStart(2, "0")).join("");
export class References {
  private collection?: WeakRef<LocalTrack[]>;
  private stamp = opaque();
  libraryStamp(items: LocalTrack[]) {
    if (items !== this.collection?.deref()) {
      this.collection = new WeakRef(items);
      this.stamp = opaque();
    }
    return this.stamp;
  }
  private tracks = new Map<string, string>();
  track(t: LocalTrack, epoch: number) {
    const ref = this.ref("track", identity(t, epoch));
    this.tracks.set(ref, t.id);
    return ref;
  }
  resolve(ref: string, host: Host) {
    const track = host.tracks.get(this.tracks.get(ref) ?? "");
    if (!track || !libraryTrack(track) || this.track(track, host.epoch) !== ref) fail("NOT_FOUND");
    return track;
  }
  private queueItems = new Map<string, { revision: string; index: number }>();
  item(revision: string, index: number) {
    const ref = this.ref("item", [revision, index]);
    this.queueItems.set(ref, { revision, index });
    return ref;
  }
  itemIndex(revision: string, ref: string) {
    const item = this.queueItems.get(ref);
    return item?.revision === revision ? item.index : fail("NOT_FOUND");
  }
  private ids = new Map<string, string>();
  private positions = new Map<string, { stamp: string; index: number; expires: number }>();
  ref(kind: string, value: unknown) {
    const key = JSON.stringify([kind, value]);
    let id = this.ids.get(key);
    if (!id) {
      if (this.ids.size >= 50000) fail("LIMIT_EXCEEDED");
      this.ids.set(key, (id = opaque()));
    }
    return id;
  }
  check(expected: string | undefined, revision: string) {
    if (expected !== revision) fail("REVISION_CONFLICT");
  }
  page<T>(job: Job, list: readonly T[], stamp: string, project: (item: T, index: number) => Data) {
    const { cursor, limit = 20, ...filter } = job.args;
    const scope = JSON.stringify([job.name, stamp, filter]);
    const now = Date.now();
    for (const [token, p] of this.positions) if (now >= p.expires) this.positions.delete(token);
    const old = cursor ? this.positions.get(cursor) : undefined;
    if (cursor && old?.stamp !== scope) fail("STALE_CURSOR");
    const start = old?.index ?? 0;
    const items: Data[] = [];
    let bytes = 0;
    for (let index = start; index < list.length && items.length < limit; index++) {
      const item = project(list[index], index);
      bytes += new TextEncoder().encode(JSON.stringify(item)).length;
      if (bytes > 64000) break;
      items.push(item);
    }
    const nextCursor = start + items.length < list.length ? opaque() : null;
    if (nextCursor) {
      if (this.positions.size >= 128) fail("LIMIT_EXCEEDED");
      this.positions.set(nextCursor, { stamp: scope, index: start + items.length, expires: now + 60000 });
    }
    return { items, nextCursor, revision: stamp };
  }
}
const errors: Partial<Record<Outcome, string>> = {
  blocked: "PLAYBACK_BLOCKED",
  boundary: "QUEUE_BOUNDARY",
  "no-media": "NO_MEDIA",
  superseded: "SUPERSEDED",
  unavailable: "UNAVAILABLE",
  conflict: "REVISION_CONFLICT",
  busy: "BUSY",
  failed: "PLAYBACK_FAILED",
};
function receipt(outcome: Outcome) {
  if (errors[outcome]) fail(errors[outcome]!);
  return { outcome };
}
function identity(track: LocalTrack, epoch: number) {
  return JSON.stringify([epoch, track.id, track.addedAtMs]);
}
const libraryTrack = (t: LocalTrack) => !!t.nativePath && !t.externalOpenedAtMs;
function trackView(t: LocalTrack) {
  return {
    title: text(t.title),
    artist: text(t.artist),
    album: text(t.album),
    durationMs: t.duration ? Math.max(0, Math.round(t.duration * 1000)) : null,
    available: t.available ?? null,
  };
}
export async function perform(job: Job, refs: References, current: () => Host, context: Context): Promise<Data> {
  const { args: a, name } = job;
  if (!context.valid()) fail("REVOKED");
  const deferClaim = !!a.operationKey && name.includes("playlist");
  if (!deferClaim) await context.claim();
  const host = current();
  const p = host.playback;
  p.observe();
  const state = p.getSnapshot();
  const preview = host.preview() || state.preview;
  const revision = refs.ref("playback", [state.sessionEpoch, state.playbackRevision]);
  const qrev = refs.ref("queue", [state.sessionEpoch, state.queueRevision]);
  const trackRef = (t: LocalTrack) => refs.track(t, host.epoch);
  const show = (t: LocalTrack) => ({ ...trackView(t), trackId: trackRef(t) });
  const ordinary = () => {
    if (preview || host.busy() || p.checkIntent("change", state) !== "ready") fail("BUSY");
  };
  const play = async (t: LocalTrack, queue: LocalTrack[]) => {
    ordinary();
    if (p.getSnapshot().playbackRevision !== state.playbackRevision || current().preview() || current().busy())
      fail("BUSY");
    if (host.epoch !== current().epoch || !context.valid()) fail("REVISION_CONFLICT");
    return receipt(await host.start(t, queue));
  };
  if (name === "get_playback_state") {
    const track = state.activeTrackId && !preview ? host.tracks.get(state.activeTrackId) : undefined;
    return {
      phase: state.phase,
      playing: state.phase === "playing",
      preview,
      current: track ? trackView(track) : null,
      positionMs: Math.max(0, Math.round(state.positionMs)),
      durationMs: state.durationMs == null ? null : Math.round(state.durationMs),
      volume: Math.round(state.volume * 100),
      muted: state.muted,
      mode: state.loopMode,
      revision,
    };
  }
  if (
    ["pause", "resume", "seek", "next_track", "previous_track", "set_muted", "set_volume", "set_repeat_mode"].includes(
      name,
    )
  ) {
    if (a.expectedRevision !== undefined) refs.check(a.expectedRevision, revision);
    if (name !== "pause") ordinary();
    if (name === "set_volume" || name === "set_muted") {
      p.setLevel(name === "set_volume" ? a.percent / 100 : state.volume, name === "set_muted" ? a.muted : state.muted);
      await p.applyGain(1);
      return { action: name };
    }
    if (name === "set_repeat_mode" && a.mode !== "auto") {
      await p.setMode(a.mode);
      return { action: name };
    }
    if (!state.activeTrackId) fail("NO_MEDIA");
    if (name === "next_track" || name === "previous_track") {
      const previous = name === "previous_track";
      const outcome = await host.move(previous ? -1 : 1, state.playbackRevision);
      return {
        ...receipt(outcome),
        action: previous && p.getSnapshot().loadId === state.loadId ? "restart" : "select",
      };
    }
    if (name === "seek" && (state.durationMs == null || a.positionMs > state.durationMs)) fail("INVALID_ARGUMENT");
    if (
      (name === "pause" && !state.playWhenReady && !state.pendingTrackId) ||
      (name === "resume" && state.phase === "playing")
    )
      return { changed: false };
    const r = await p.transport(
      name === "resume" ? "play" : name === "seek" ? "seek" : "pause",
      a.positionMs,
      state.playbackRevision,
    );
    return { ...receipt(r.outcome), ...(name === "seek" ? { positionMs: Math.round(r.snapshot.positionMs) } : {}) };
  }

  if (name === "list_effects" || name === "set_effect") {
    const ref = (id: string) => refs.ref("effect", id);
    const target =
      name === "list_effects" || a.mode === "auto"
        ? null
        : (host.effects().find((e) => ref(e.id) === a.effectId)?.id ?? fail("NOT_FOUND"));
    if (name === "set_effect") await host.selectEffect(target);
    const latest = current();
    const effects = latest.effects();
    const selected = effects.find((e) => e.selected)?.id;
    const observation = await latest.observeEffect();
    const displayed = effects.find((e) => e.id === observation.displayed)?.id;
    const feedback = {
      selectedEffectId: selected ? ref(selected) : null,
      displayedEffectId: displayed ? ref(displayed) : null,
      mode: latest.automatic ? "auto" : "manual",
      reason: observation.reason,
      restricted: observation.reason !== null,
      renderState: observation.renderState,
      deferred: !displayed || displayed !== selected,
    };
    if (name === "list_effects")
      return {
        ...refs.page(
          job,
          effects,
          refs.ref(
            "visuals",
            effects.map((e) => e.id),
          ),
          (e) => ({
            effectId: ref(e.id),
            name: text(e.name),
            kind: e.kind,
            selected: e.selected,
            active: e.id === displayed,
          }),
        ),
        ...feedback,
      };
    if (target ? selected !== target : !latest.automatic) fail("SUPERSEDED");
    return { selected: true, ...feedback };
  }

  const library = () => host.library.filter(libraryTrack);
  const find = (id: string) => refs.resolve(id, host);
  if (name === "search_tracks" || name === "get_favorites") {
    const match = (s: string, query = "") => s.toLowerCase().includes(query.trim().toLowerCase());
    const found =
      name === "get_favorites"
        ? library()
            .filter((t) => t.favorite)
            .sort((a, b) => (b.favoriteAtMs ?? 0) - (a.favoriteAtMs ?? 0))
        : library().filter(
            (t) =>
              match([t.title, t.artist, t.album].map(text).join(" "), a.query) &&
              match(text(t.album), a.album) &&
              match(text(t.artist), a.artist),
          );
    const stamp = refs.libraryStamp(host.library);
    return refs.page(job, found, stamp, show);
  }
  if (name === "set_favorite") {
    const track = find(a.trackId);
    if (track.favorite !== a.favorite) await host.favorite(track, a.favorite);
    return { favorite: a.favorite };
  }
  if (name === "play_track") return play(find(a.trackId), library());

  if (["get_queue", "enqueue_tracks", "remove_queue_items"].includes(name)) {
    if (preview) fail("BUSY");
    if (name === "get_queue")
      return refs.page(job, state.queue, qrev, (id, index) => {
        const t = host.tracks.get(id);
        return {
          itemId: refs.item(qrev, index),
          current: index === state.index,
          ...(t && libraryTrack(t) ? show(t) : { available: false }),
        };
      });
    ordinary();
    refs.check(a.expectedRevision, qrev);
    if (name === "enqueue_tracks") {
      const ids = [...new Set(a.trackIds!.map((id) => find(id).id))].filter((id) => !state.queue.includes(id));
      if (ids.length) p.enqueue(ids, a.placement === "next");
      return { changed: ids.length, skipped: a.trackIds!.length - ids.length };
    }
    const indices = new Set(a.itemIds.map((token) => refs.itemIndex(qrev, token)));
    if (indices.has(state.index)) fail("CURRENT_ITEM");
    if (!p.editQueue((queue) => queue.filter((_, i) => !indices.has(i)), state.queueRevision))
      fail("REVISION_CONFLICT");
    return { changed: indices.size };
  }

  const listRef = (id: number) => refs.ref("playlist", id);
  const version = (id: number, n: number) => refs.ref("members", [id, n]);
  const lists = await host.playlists();
  if (name === "list_playlists")
    return refs.page(
      job,
      lists,
      refs.ref(
        "lists",
        lists.map((l) => [l.id, l.revision]),
      ),
      (l) => ({
        playlistId: listRef(l.id),
        title: text(l.title),
        description: text(l.description),
        count: l.trackCount,
        revision: version(l.id, l.revision),
      }),
    );
  const list =
    name === "create_playlist" ? undefined : (lists.find((l) => listRef(l.id) === a.playlistId) ?? fail("NOT_FOUND"));
  if (list && name !== "get_playlist_tracks") refs.check(a.expectedRevision, version(list.id, list.revision));
  if (list && (name === "get_playlist_tracks" || name === "play_playlist")) {
    const ids = await host.members(list.id);
    if (
      (await host.playlists()).find((l) => l.id === list.id)?.revision !== list.revision ||
      current().epoch !== host.epoch
    )
      fail("REVISION_CONFLICT");
    if (ids.length !== list.trackCount) fail("REVISION_CONFLICT");
    const tracks = ids.map((id) => host.tracks.get(id) ?? fail("NOT_FOUND"));
    if (name === "get_playlist_tracks") return refs.page(job, tracks, version(list.id, list.revision), show);
    if (!tracks.length) fail("EMPTY_PLAYLIST");
    const start = a.startTrackId ? find(a.startTrackId) : tracks[0];
    if (!tracks.includes(start)) fail("NOT_FOUND");
    await context.claim();
    return play(start, tracks);
  }
  if (list && name === "delete_playlist") {
    const label = list.title.replace(/[\p{Cc}\p{Cf}]/gu, " ");
    await context.confirm(
      host.language === "en"
        ? `Delete playlist “${label}” (${list.trackCount} tracks)? Media files will be kept.`
        : `删除歌单「${label}」？共 ${list.trackCount} 首，保留媒体文件。`,
    );
  }
  await context.claim();
  if (!context.valid() || current().epoch !== host.epoch) fail("REVISION_CONFLICT");
  if (
    ![
      "create_playlist",
      "delete_playlist",
      "update_playlist",
      "add_to_playlist",
      "remove_from_playlist",
      "move_playlist_track",
    ].includes(name)
  )
    fail("UNSUPPORTED");
  const targets = a.trackIds ?? (a.trackId ? [a.trackId] : []);
  const result = await host.edit({
    action: name,
    id: list?.id,
    revision: list?.revision,
    title: a.title,
    description: a.description,
    paths: targets.map((id) => find(id).nativePath),
    before: a.beforeTrackId ? find(a.beforeTrackId).nativePath : undefined,
  });
  const refreshPending = await host.refresh(result.id).then(
    () => false,
    () => true,
  );
  return {
    playlistId: listRef(result.id),
    revision: result.revision === undefined ? undefined : version(result.id, result.revision),
    changed: result.changed,
    skipped: result.skipped,
    count: result.count,
    refreshPending,
  };
}
