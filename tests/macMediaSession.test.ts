import test from "node:test";
import assert from "node:assert/strict";
import { bindSystemMediaCommands, syncSystemMediaSession, type SystemMediaHandler } from "../src/lib/systemMediaSession.ts";

function session(unsupported: MediaSessionAction[] = []) {
  const handlers = new Map<MediaSessionAction, MediaSessionActionHandler>();
  return {
    handlers,
    setActionHandler(action: MediaSessionAction, handler: MediaSessionActionHandler | null) {
      if (unsupported.includes(action)) throw new TypeError("Unsupported action");
      if (handler) handlers.set(action, handler); else handlers.delete(action);
    },
    send(action: MediaSessionAction, extra: Partial<MediaSessionActionDetails> = {}) {
      handlers.get(action)?.({ action, ...extra });
    },
  };
}

test("system next/previous select queue items; timeline seeking remains a separate command", () => {
  const media = session();
  const received: [string, number][] = [];
  bindSystemMediaCommands(media, () => (action, position) => received.push([action, position]));
  media.send("nexttrack"); media.send("previoustrack"); media.send("seekto", { seekTime: 42 });
  media.send("play"); media.send("pause"); media.send("stop");
  assert.deepEqual(received, [["next", 0], ["previous", 0], ["seek", 42], ["play", 0], ["pause", 0], ["stop", 0]]);
  assert.equal(media.handlers.has("seekforward"), false, "do not replace music queue buttons with interval skip controls");
});

test("a queue/media change does not leave system controls calling a stale render", () => {
  const media = session();
  const received: string[] = [];
  let current: SystemMediaHandler = action => received.push(`old queue: ${action}`);
  bindSystemMediaCommands(media, () => current);
  const installed = media.handlers.get("nexttrack");
  media.send("nexttrack");
  current = action => received.push(`new queue: ${action}`);
  media.send("nexttrack"); media.send("pause");
  assert.deepEqual(received, ["old queue: next", "new queue: next", "new queue: pause"]);
  assert.equal(media.handlers.get("nexttrack"), installed);
});

test("unsupported seek actions do not break track controls, and teardown removes registrations", () => {
  const media = session(["seekto", "stop"]);
  const received: string[] = [];
  const stop = bindSystemMediaCommands(media, () => action => received.push(action));
  media.send("nexttrack"); media.send("pause");
  assert.deepEqual(received, ["next", "pause"]);
  stop(); media.send("nexttrack");
  assert.equal(media.handlers.size, 0);
  assert.deepEqual(received, ["next", "pause"]);
});

test("invalid system timeline positions are ignored while seeking to zero remains valid", () => {
  const media = session();
  const positions: number[] = [];
  bindSystemMediaCommands(media, () => (_action, position) => positions.push(position));
  for (const seekTime of [undefined, NaN, Infinity, -Infinity]) media.send("seekto", { seekTime });
  media.send("seekto", { seekTime: 0 });
  assert.deepEqual(positions, [0]);
});

test("WebKit activation precedes OS capability registration, including pause and track changes", () => {
  const webHandlers = session();
  const osCommands = new Set<MediaSessionAction>();
  let listenerReady = false;
  let playbackState: MediaSessionPlaybackState = "none";
  const webkit = {
    metadata: null,
    get playbackState() { return playbackState; },
    set playbackState(value: MediaSessionPlaybackState) {
      playbackState = value;
      if (value === "playing") listenerReady = true;
    },
    setActionHandler(action: MediaSessionAction, handler: MediaSessionActionHandler | null) {
      webHandlers.setActionHandler(action, handler);
      // NowPlayingManager::addSupportedCommand drops early declarations when
      // its remote command listener does not yet exist, without a JS error.
      if (!listenerReady) return;
      if (handler) osCommands.add(action); else osCommands.delete(action);
    },
  };
  const calls: string[] = [];
  const current = () => (action: string) => { calls.push(action); };
  const earlyCleanup = bindSystemMediaCommands(webkit, current);
  webkit.playbackState = "playing";
  webHandlers.send("nexttrack");
  assert.deepEqual(calls, ["next"], "a working JS callback alone does not prove OS controls work");
  assert.equal(osCommands.size, 0, "reproduce lost early OS declarations");
  earlyCleanup();

  let cleanup = syncSystemMediaSession(webkit, { metadata: null, playbackState: "playing" }, current);
  assert.equal(osCommands.has("nexttrack"), true);
  assert.equal(osCommands.has("previoustrack"), true);
  cleanup();
  cleanup = syncSystemMediaSession(webkit, { metadata: null, playbackState: "paused" }, current);
  assert.equal(osCommands.has("nexttrack"), true, "paused music retains queue controls");
  cleanup();
  cleanup = syncSystemMediaSession(webkit, { metadata: null, playbackState: "playing" }, current);
  assert.equal(osCommands.has("nexttrack"), true, "publish capabilities again for the next track");
  cleanup();
  assert.equal(osCommands.size, 0);
});

test("an empty player clears metadata and state without registering dormant system commands", () => {
  const webkit = { ...session(), metadata: null, playbackState: "paused" as MediaSessionPlaybackState };
  syncSystemMediaSession(webkit, { metadata: null, playbackState: "none" }, () => () => {});
  assert.equal(webkit.playbackState, "none");
  assert.equal(webkit.handlers.size, 0);
});
