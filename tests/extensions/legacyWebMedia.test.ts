import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { emptyLegacyWebArtwork, legacyWebLyrics } from "../../src/extensions/runtime/legacyWebMedia.ts";

test("timed lyrics retain instrumental breaks and stay within the web channel's UTF-8 limit", () => {
  const lines = [{ time: 1.25, text: "星光" }, { time: 3, text: "" }];
  assert.deepEqual(legacyWebLyrics([{ time: Infinity, text: "invalid" }, ...lines]), lines);
  assert.equal(legacyWebLyrics([{ time: 1, text: "星".repeat(21_000) }]), undefined);
});

test("sandbox storage remains document-local when browser storage throws", () => {
  const bridge = readFileSync(new URL("../../src/extensions/runtime/legacyWebBridge.js", import.meta.url), "utf8");
  function open() {
    const window = {
      get localStorage(): Storage { throw Error("opaque origin"); },
      get sessionStorage(): Storage { throw Error("opaque origin"); },
      addEventListener() {},
    };
    runInNewContext(bridge, { window, document: { readyState: "loading" }, __NANO_VISUAL_NONCE__: "test" });
    return window;
  }
  const page = open();
  page.localStorage.setItem("theme", "night");
  assert.equal(page.localStorage.getItem("theme"), "night");
  assert.equal(page.sessionStorage.getItem("theme"), null);
  assert.equal(open().localStorage.getItem("theme"), null);
  page.localStorage.clear();
  assert.equal(page.localStorage.length, 0);
});

test("sandbox bridge announces lyric rendering at startup and delivers a clearable thumbnail", () => {
  const bridge = readFileSync(new URL("../../src/extensions/runtime/legacyWebBridge.js", import.meta.url), "utf8");
  const handlers = new Map<string, (event?: any) => void>();
  const ready: unknown[] = [];
  const parent = { postMessage: (value: unknown) => ready.push(value) };
  const window = {
    parent,
    addEventListener: (type: string, callback: (event?: any) => void) => handlers.set(type, callback),
    removeEventListener: (type: string) => handlers.delete(type),
  };
  let now = 0;
  const realm = { window, document: { readyState: "loading" }, __NANO_VISUAL_NONCE__: "test-token", console, performance: { now: () => now }, TextEncoder };
  runInNewContext(bridge, realm);

  const lyrics: unknown[] = [];
  const covers: unknown[] = [];
  const media: string[] = [];
  Object.assign(realm, { lyrics, covers, media });
  runInNewContext(`
    window.nanoMusicRegisterLyricsListener(value => lyrics.push(JSON.stringify(value)));
    window.wallpaperRegisterMediaThumbnailListener(value => covers.push(value));
    window.wallpaperRegisterMediaPropertiesListener(value => media.push("track:" + value.title));
    window.wallpaperRegisterMediaPlaybackListener(value => media.push("playback:" + value.state));
    window.wallpaperRegisterMediaTimelineListener(value => media.push("position:" + value.position));
  `, realm);
  assert.equal(ready.length, 0);
  handlers.get("DOMContentLoaded")!();
  assert.ok(ready[0] && (ready[0] as { rendersLyrics: boolean }).rendersLyrics);

  const sent: string[] = [];
  const port = { onmessage: (_event: { data: object }) => {}, start() {}, postMessage: (data: string) => sent.push(data) };
  handlers.get("message")!({
    source: parent,
    data: { type: "nano-visual-connect", version: 1, nonce: "test-token" },
    ports: [port],
  });
  const artwork = { ...emptyLegacyWebArtwork, thumbnail: "data:image/png;base64,AA==" };
  const timed = { lines: [{ time: 1.25, text: "星光" }], offset: 0.5 };
  port.onmessage({ data: { version: 1, sequence: 1, type: "artwork", value: artwork } });
  port.onmessage({ data: { version: 1, sequence: 2, type: "lyrics", ...timed } });
  port.onmessage({ data: { version: 1, sequence: 3, type: "artwork", value: emptyLegacyWebArtwork } });
  assert.deepEqual(covers, [artwork, emptyLegacyWebArtwork]);
  assert.deepEqual(lyrics, [JSON.stringify(timed)]);

  const playback = { version: 1, type: "media", hasTrack: true, playing: true, properties: { title: "Same name" }, timeline: { position: 12, duration: 60 } };
  port.onmessage({ data: { ...playback, sequence: 4 } });
  port.onmessage({ data: { ...playback, sequence: 5 } });
  port.onmessage({ data: { ...playback, sequence: 6, timeline: { position: 13, duration: 60 } } });
  port.onmessage({ data: { ...playback, sequence: 7, timeline: { position: 13, duration: 60 }, trackChanged: true } });
  port.onmessage({ data: { ...playback, sequence: 8, playing: false, hasTrack: false, timeline: { position: 0, duration: 0 } } });
  assert.deepEqual(media, ["track:Same name", "playback:1", "position:12", "position:13", "track:Same name", "position:13", "playback:0", "position:0"]);

  handlers.get("pointermove")!({ isTrusted: false, clientX: 123, clientY: 456 });
  assert.deepEqual(sent, []);
  handlers.get("pointermove")!({ isTrusted: true, clientX: 123, clientY: 456 });
  handlers.get("pointermove")!({ isTrusted: true });
  assert.deepEqual(sent, ["pointer-activity"]);
  now = 100;
  handlers.get("pointerdown")!({ isTrusted: true });
  assert.deepEqual(sent, ["pointer-activity", "pointer-activity"]);
});

test("Sonic Topography uses its own placeholder for a track without cover art", () => {
  const adapter = readFileSync(new URL("../../src/extensions/runtime/sonicTopographyAdapter.js", import.meta.url), "utf8");
  const seen: string[] = [];
  const media = { _callbacks: [], ...emptyLegacyWebArtwork, thumbnail: "data:image/png;base64,AA==" };
  const window = { __mediaState: media, __notifyMediaChange: () => seen.push(media.thumbnail) };
  runInNewContext(adapter, { window });
  window.__notifyMediaChange();
  Object.assign(media, emptyLegacyWebArtwork);
  window.__notifyMediaChange();
  assert.deepEqual(seen, ["data:image/png;base64,AA==", ""]);
  assert.equal(media.primaryColor, "");
  assert.equal(media.textColor, "");
});
