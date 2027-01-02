import { observeVisual } from "../src/lib/automation/visual.ts";
import { PlaylistRecovery } from "../src/lib/automation/recovery.ts";
import type { DesktopPlaylist } from "../src/lib/desktopLibrary.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { perform, References, text, type Job, type Host, type Data } from "../src/lib/automation/actions.ts";
import { PlaybackController } from "../src/lib/playback/controller.ts";
import type { PlaybackBackend } from "../src/lib/playback/backend.ts";

function fixture() {
  const library = ["one", "two", "three"].map((title, i) => ({
    title,
    artist: "QA",
    nativePath: "C:\\private\\" + title,
    id: "C:\\private\\" + title,
    album: "file:///secret",
    url: "asset://secret",
    favorite: false,
    addedAtMs: i + 1,
  }));
  const levels: number[] = [];
  const player = new PlaybackController({
    owner: "desktop",
    observe: () => undefined,
    volume: (level: number) => levels.push(level),
  } as unknown as PlaybackBackend);
  player.reconcileLibrary(library.map((t) => t.id));
  const host = {
    library,
    tracks: new Map(library.map((t) => [t.id, t])),
    epoch: 1,
    playback: player,
    preview: () => false,
    busy: () => false,
    observeEffect: async () => ({ displayed: null, reason: "PLAYER_HIDDEN", renderState: "hidden" }),
    automatic: true,
    effects: () => [{ id: "local", name: "C:\\private", kind: "external", selected: true }],
  } as unknown as Host;
  const refs = new References();
  const context = { valid: () => true, claim: async () => {}, confirm: async () => {} };
  const call = (name: string, args: Data = {}, session = refs) =>
    perform({ name, args } as Job, session, () => host, context);
  return { player, host, levels, call, context };
}
test("library page tokens and track handles are private to each connection", async () => {
  const { host, call } = fixture();
  const search = { query: "o", limit: 1 };
  const first = await call("search_tracks", search);
  assert.ok(!JSON.stringify(first).includes("private"));
  assert.ok(!JSON.stringify(first).includes("secret"));
  const trackId = (first.items as Data[])[0].trackId;
  const next = { ...search, cursor: first.nextCursor };
  assert.equal(((await call("search_tracks", next)).items as Data[])[0].title, "two");
  await assert.rejects(call("search_tracks", next, new References()), /STALE_CURSOR/);
  await assert.rejects(call("play_track", { trackId }, new References()), /NOT_FOUND/);
  host.library = host.library.slice();
  host.epoch++;
  await assert.rejects(call("search_tracks", next), /STALE_CURSOR/);
  await assert.rejects(call("play_track", { trackId }), /NOT_FOUND/);
  assert.equal(text("https://example.com/"), "");
});
test("mute is preserved, route changes invalidate playback revisions, preview blocks writes", async () => {
  const { host, call, player, levels } = fixture();
  const old = await call("get_playback_state");
  await call("set_muted", { muted: true });
  await call("set_volume", { percent: 20 });
  assert.equal(levels.at(-1), 0.2);
  assert.equal((await call("get_playback_state")).muted, true);
  player.desktopRouteChanged();
  await assert.rejects(call("next_track", { expectedRevision: old.revision }), /REVISION_CONFLICT/);
  host.preview = () => true;
  await assert.rejects(call("set_volume", { percent: 55 }), /BUSY/);
  assert.equal((await call("get_playback_state")).current, null);
  await assert.rejects(call("get_queue"), /BUSY/);
});
test("queue edits check revision and skip duplicates", async () => {
  const { call } = fixture();
  const { items, revision } = await call("get_queue");
  const { itemId, trackId } = (items as Data[])[0];
  await call("remove_queue_items", { expectedRevision: revision, itemIds: [itemId] });
  await assert.rejects(
    call("enqueue_tracks", { expectedRevision: revision, trackIds: [trackId] }),
    /REVISION_CONFLICT/,
  );
  const { revision: latest } = await call("get_queue");
  assert.deepEqual(await call("enqueue_tracks", { expectedRevision: latest, trackIds: [trackId, trackId] }), {
    changed: 1,
    skipped: 1,
  });
});
test("appearance reports a deferred preference and never passes a path to clients", async () => {
  const { call, host, context } = fixture();
  const { items } = await call("list_effects");
  const choice = (items as Data[])[0];
  assert.equal(choice.active, false);
  assert.equal(choice.name, "");
  let applied = false;
  host.selectEffect = async (id) => {
    applied = id === "local";
  };
  assert.equal((await call("set_effect", { effectId: choice.effectId })).deferred, true);
  assert.ok(applied);
  context.valid = () => false;
  await assert.rejects(call("set_effect", { mode: "auto" }), /REVOKED/);
});

test("actual visual, selection and safe limitations stay distinct", async () => {
  const base = {
    minimized: false,
    hidden: false,
    player: true,
    video: false,
    transition: false,
    reduced: false,
    mounted: true,
    id: "wave",
    available: true,
    external: false,
  };
  const cases = [
    [{ minimized: true }, "WINDOW_MINIMIZED"],
    [{ hidden: true }, "WINDOW_HIDDEN"],
    [{ player: false }, "PLAYER_HIDDEN"],
    [{ video: true }, "VIDEO_PLAYBACK"],
    [{ transition: true }, "WINDOW_TRANSITION"],
    [{ available: false }, "RESOURCE_UNAVAILABLE"],
    [{ external: true, externalState: "failed" }, "RENDER_FAILED"],
    [{ external: true }, "LOADING"],
    [{ mounted: false }, "LOADING"],
  ] as const;
  for (const [flags, reason] of cases) {
    const observation = observeVisual({ ...base, ...flags });
    assert.equal(observation.reason, reason);
    assert.equal(observation.displayed, null);
  }
  assert.equal(observeVisual({ ...base, external: true, externalState: "limited" }).renderState, "limited");
  const { host, call } = fixture();
  host.automatic = false;
  host.observeEffect = async () => observeVisual({ ...base, reduced: true });
  host.effects = () => [
    { id: "other", selected: true, kind: "builtin", name: "Other" },
    { id: "wave", selected: false, kind: "builtin", name: "Wave" },
  ];
  const response = await call("list_effects");
  const [selected, rendered] = response.items as Data[];
  assert.equal(response.selectedEffectId, selected.effectId);
  assert.equal(response.displayedEffectId, rendered.effectId);
  assert.equal(response.reason, "REDUCED_MOTION");
  assert.equal(response.deferred, true);
  assert.ok(rendered.active && !selected.active);
});
test("refresh recovery retries reads only and respects subsequent navigation", async () => {
  let active = 1,
    reads = 0,
    published = 0;
  const list = { id: 1, revision: 1, trackCount: 1 } as DesktopPlaylist;
  const recovered = new PlaylistRecovery({
    lists: async () => {
      if (++reads === 1) throw Error("offline");
      return [list];
    },
    members: async () => {
      active = 2;
      return ["a"];
    },
    current: () => active,
    publish: (snapshot) => {
      assert.equal(snapshot.detail, undefined);
      published++;
    },
  });
  await assert.rejects(recovered.refresh(1), /offline/);
  recovered.wake();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(published, 1);
  recovered.wake();
  assert.equal(reads, 3);
  recovered.stop();
});
test("stale and out-of-order playlist snapshots cannot overwrite newer UI state", async () => {
  let revision = 1,
    reads = 0;
  const applied: number[] = [];
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const recovered = new PlaylistRecovery({
    lists: async () => {
      const snapshot = { id: 1, revision, trackCount: 1 } as DesktopPlaylist;
      if (++reads === 1) await gate;
      return [snapshot];
    },
    current: () => 1,
    members: async () => {
      if (revision === 2) revision++;
      return ["a"];
    },
    publish: ({ lists, detail }) => {
      assert.deepEqual(detail?.members, ["a"]);
      applied.push(lists[0].revision);
    },
  });
  const late = recovered.refresh(1);
  revision = 2;
  await assert.rejects(recovered.refresh(1), /stale/);
  await recovered.refresh(1);
  resume();
  await assert.rejects(late, /superseded/);
  assert.deepEqual(applied, [3]);
  recovered.stop();
});
test("committed deletion returns success with refresh pending and never resubmits", async () => {
  const { host, call } = fixture();
  let writes = 0;
  host.playlists = async () => [{ id: 1, title: "List", trackCount: 0, revision: 1 } as DesktopPlaylist];
  host.edit = async () => {
    writes++;
    return { id: 1, count: 0, changed: 1, skipped: 0 };
  };
  host.refresh = async () => {
    throw Error("I/O");
  };
  const [item] = (await call("list_playlists")).items as Data[];
  const receipt = await call("delete_playlist", {
    playlistId: item.playlistId,
    expectedRevision: item.revision,
    operationKey: "1234567890123456",
  });
  assert.equal(receipt.refreshPending, true);
  assert.equal(writes, 1);
});
