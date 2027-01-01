import { test } from "node:test";
import assert from "node:assert/strict";
import { DesktopBackend, type NativeCommand, type NativeSnapshot } from "../src/lib/playback/desktopBackend.ts";
import { PlaybackController } from "../src/lib/playback/controller.ts";
import { WebMediaBackend } from "../src/lib/playback/webBackend.ts";
import { builtins } from "../src/lib/playback/equalizer.ts";
import type { LoadRequest } from "../src/lib/playback/backend.ts";

const track = { id: "one", title: "Test", artist: "", nativePath: "one.wav", url: "asset:one" };
const request: LoadRequest = { track, tracks: [track], source: "queue", autoplay: false, context: "ordinary", positionMs: 1250 };

function setup() {
  const audio = Object.assign(new EventTarget(), {
    paused: true, currentTime: 0, duration: 60, readyState: 4, seeking: false, volume: .5,
    load() {}, pause() { this.paused = true; }, async play() { this.paused = false; },
  });
  const web = new WebMediaBackend({ video: () => null, mac: () => false, accessible: () => undefined,
    graphReady() {}, prepareOgg: async () => assert.fail() });
  web.attach(audio as unknown as HTMLAudioElement, () => {});
  let active = false;
  const calls: Parameters<NativeCommand>[1][] = [];
  const state: NativeSnapshot = { playing: false, failed: false, ended: false, sourceRate: 44100, rate: 48000,
    positionMs: 0, durationMs: 60000, latencyMs: 10, underruns: 0 };
  const config: { reject?: string; wait?: Promise<void> } = {};
  const desktop = new DesktopBackend(web, async (_, cmd) => {
    calls.push(cmd);
    if (cmd.action === config.reject) throw Error(cmd.action);
    if (cmd.action === "prepare") {
      assert.equal(active, false);
      await config.wait;
      active = true;
    }
    if (cmd.action === "play" || cmd.action === "resumeBuiltIn") {
      assert.equal(audio.paused, true);
      if (cmd.action === "resumeBuiltIn") state.extensionError = null;
      state.playing = true;
    }
    if (cmd.action === "pause") state.playing = false;
    if (cmd.action === "seek") state.positionMs = cmd.ms;
    if (cmd.action === "configure") state.extensions = {
      backend: cmd.backend, processors: cmd.processors, amounts: cmd.processors.map(() => 1), bypass: false,
      queuedFrames: 4800, metrics: { blocks: 5, totalUs: 900, worstUs: 220, late: 0, rejected: 0,
        bypasses: 0, lookahead: 0, buckets: [5, 0, 0, 0, 0, 0], faults: [] },
    };
    if (cmd.action === "mix" && state.extensions)
      state.extensions = { ...state.extensions, amounts: cmd.amounts, bypass: cmd.bypass };
    if (cmd.action === "stop") state.extensions = null;
    if (cmd.action === "release") { active = false; state.playing = false; state.extensions = null; return null; }
    return { ...state };
  });
  const player = new PlaybackController(desktop);
  const events: string[] = [];
  desktop.connect(event => {
    events.push(event);
    if (event === "route") player.desktopRouteChanged();
    else player.observe();
  }, "web", undefined);
  return { audio, desktop, player, calls, web, config, events, state };
}

test("A5 paused handoff keeps selection, timeline, queue and mute with a single playback epoch change", async t => {
  const { player, calls, desktop, audio, web } = setup();
  t.after(() => player.release());
  web.equalizer.connect(async () => undefined, async () => {});
  await player.load(request);
  assert.equal(calls.length, 0);
  const before = player.getSnapshot();
  player.setLevel(.6, true);
  await player.applyGain(.4);
  web.equalizer.change({ enabled: true, preset: builtins[2] });
  assert.equal(await desktop.switchEngine("native", () => true), "completed");
  const after = player.getSnapshot();
  assert.equal(after.queue, before.queue);
  assert.equal(after.loadId, before.loadId);
  assert.equal(after.backendEpoch, before.backendEpoch + 1);
  assert.equal(after.positionMs, 1250);
  assert.equal(player.capabilities.engine, "native");
  assert.equal(player.checkIntent("change", before), "conflict");
  assert.equal(after.phase, "paused");
  assert.equal(calls.some(c => c.action === "play"), false);
  assert.ok(calls.some(c => c.action === "level" && c.value === 0));
  assert.ok(calls.some(c => c.action === "effects" && c.settings.preamp === -6));
  await player.transport("play");
  await player.transport("pause");
  await player.transport("seek", 6000);
  assert.equal(await desktop.switchEngine("web", () => true), "completed");
  assert.equal(audio.currentTime, 6);
  assert.equal(audio.paused, true);
  assert.equal(player.capabilities.engine, "web-media");
  assert.equal(calls.at(-1)?.action, "release");
});

test("A5 failed preparation keeps Web, stale switch cannot replace newer selection", async t => {
  const { player, desktop, audio, config, calls } = setup();
  t.after(() => player.release());
  await player.load(request);
  config.reject = "prepare";
  audio.paused = false;
  assert.equal(await desktop.switchEngine("native", () => true), "failed");
  assert.equal(audio.paused, false);
  config.reject = undefined;
  let done!: () => void;
  config.wait = new Promise(resolve => { done = resolve; });
  const switching = desktop.switchEngine("native", () => true);
  await Promise.resolve();
  const second = { ...track, id: "two", nativePath: "two.wav" };
  const load = player.load({ ...request, track: second, tracks: [second] });
  done();
  assert.equal(await switching, "superseded");
  await load;
  assert.equal(player.getSnapshot().activeTrackId, "two");
  assert.equal(calls.at(-1)?.action, "release");
  assert.equal(await desktop.switchEngine("native", () => false), "busy");
});

test("A5 late pause wins over playing handoff, release failure never starts Web output", async t => {
  const { player, desktop, audio, config, calls } = setup();
  t.after(() => player.release());
  await player.load(request);
  audio.paused = false;
  const change = desktop.switchEngine("native", () => true);
  const pause = player.transport("pause");
  await Promise.all([change, pause]);
  assert.equal(calls.some(c => c.action === "play"), false);
  config.reject = "release";
  assert.equal(await desktop.switchEngine("web", () => true), "failed");
  assert.equal(player.capabilities.engine, "native");
  assert.equal(audio.paused, true);
  config.reject = undefined;
});

test("A5 non-seekable target and unacknowledged starts roll back to the parked Web track", async t => {
  const { player, desktop, audio, config, calls, web } = setup();
  t.after(() => player.release());
  await player.load(request);
  // Simulate an already initialized browser graph in Node.
  const original = web.transport.bind(web);
  web.transport = async (action, position) => {
    if (action !== "play") return original(action, position);
    assert.equal(calls.at(-1)?.action, "release");
    await audio.play();
    return "completed";
  };
  for (const reject of ["seek", "play"]) {
    audio.paused = false;
    config.reject = reject;
    const revision = player.getSnapshot().playbackRevision;
    assert.equal(await desktop.switchEngine("native", () => true), "failed");
    assert.equal(audio.paused, false);
    assert.equal(audio.currentTime, 1.25);
    assert.equal(player.getSnapshot().playbackRevision, revision);
    assert.equal(player.capabilities.engine, "web-media");
  }
});

test("A7/A8 only commit paused selections to this load and never copy a media path into plugin control", async t => {
  const { player, desktop, calls, config } = setup();
  t.after(() => player.release());
  await player.load(request);
  await desktop.switchEngine("native", () => true);
  const id = desktop.sessionId!;
  const before = player.getSnapshot();
  const command = { action: "configure" as const, backend: "wave", processors: ["unity"] };
  config.reject = "configure";
  await assert.rejects(desktop.extensions(id, command), /configure/);
  assert.equal(player.getSnapshot().backendEpoch, before.backendEpoch);
  config.reject = undefined;
  await desktop.extensions(id, command);
  assert.equal(player.getSnapshot().backendEpoch, before.backendEpoch + 1);
  assert.equal(player.getSnapshot().queue, before.queue);
  assert.equal(player.getSnapshot().loadId, before.loadId);
  assert.equal(desktop.frame?.positionMs, 1250);
  await player.transport("play");
  await assert.rejects(desktop.extensions(id, command), /pause-required/);
  await desktop.extensions(id, { action: "mix", amounts: [.5], bypass: true });
  assert.equal(desktop.frame?.extensions?.bypass, true);
  assert.equal(player.getSnapshot().backendEpoch, before.backendEpoch + 1);
  await player.load({ ...request, track: { ...track, id: "two", nativePath: "two.wav" } });
  assert.notEqual(desktop.sessionId, id);
  assert.equal(desktop.frame?.extensions, null);
  await assert.rejects(desktop.extensions(id, command), /stale-session/);
  assert.deepEqual(calls.filter(c => c.action === "configure"), [command, command]);
});

test("A8 a failed guest parks once and a fresh play intent resumes built-in without a reload", async t => {
  const { player, calls, desktop, audio, state, events } = setup();
  t.after(() => player.release());
  await player.load(request);
  await desktop.switchEngine("native", () => true);
  await desktop.extensions(desktop.sessionId!, { action: "configure", backend: "wave", processors: [] });
  await player.transport("play");
  const before = player.getSnapshot();
  Object.assign(state, { extensionError: "worker-exit", extensions: null, playing: false, positionMs: 8567 });
  await desktop.volume(.7, true, 1);
  await desktop.volume(.8, true, 1);
  assert.equal(events.filter(e => e === "parked").length, 1);
  assert.equal(player.getSnapshot().phase, "paused");
  assert.equal(desktop.frame?.positionMs, 8567);
  assert.equal(player.getSnapshot().backendEpoch, before.backendEpoch + 1);
  assert.ok(!calls.some(c => c.action === "resumeBuiltIn"));
  assert.equal((await player.toggle()).outcome, "completed");
  assert.equal(calls.filter(c => c.action === "resumeBuiltIn").length, 1);
  assert.equal(calls.filter(c => c.action === "prepare").length, 1);
  assert.equal(desktop.frame?.extensionError, null);
  assert.equal(audio.paused, true);
  assert.equal(player.getSnapshot().queue, before.queue);
  assert.equal(player.getSnapshot().loadId, before.loadId);
  assert.equal(player.getSnapshot().phase, "playing");
});

test("A5 device loss marks playback failed and requires an explicit paused recovery", { timeout: 2000 }, async t => {
  const { player, desktop, state, events, audio } = setup();
  t.after(() => player.release());
  await player.load(request);
  await desktop.switchEngine("native", () => true);
  await player.transport("play");
  const failure = new Promise<void>(resolve => {
    const remove = player.subscribe(() => {
      if (player.getSnapshot().phase === "failed") { remove(); resolve(); }
    });
  });
  state.failed = true;
  state.playing = false;
  desktop.poll();
  await failure;
  assert.equal(player.getSnapshot().phase, "failed");
  assert.ok(events.includes("error"));
  assert.equal(audio.paused, true);
  assert.equal(await desktop.switchEngine("web", () => true), "completed");
  assert.equal(audio.paused, true);
});
