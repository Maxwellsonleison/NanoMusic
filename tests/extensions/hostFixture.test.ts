import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { build } from "vite";
import { layers } from "./hostLayerEvidence.ts";
import { hostFixtureBuild } from "../../scripts/extensions/host-fixture-build.mjs";
import { checkHostSequence } from "../../scripts/extensions/host-layer-evidence.mjs";

test("full-player evidence requires isolation, a fresh retry, stable lyric handoff and final release", () => {
  const rows = [
    { name: "wave", ...layers(), skin: false, hostLyrics: true },
    { name: "combined", ...layers(true, true), skin: true, hostLyrics: false },
    { name: "effect-failed", ...layers(false, true), skin: true, hostLyrics: false },
    { name: "retry", ...layers(true, true), effectCanvasId: 8, skin: true, hostLyrics: false },
    { name: "lyrics-returned", ...layers(true), effectCanvasId: 8, skin: false, hostLyrics: true },
    { name: "released", ...layers(), skin: false, hostLyrics: true },
  ];
  checkHostSequence(rows);
  for (const [i, change] of [
    [1, { hostLyrics: true }], [2, { skin: false }], [2, { currentLyrics: 0 }],
    [3, { effectCanvasId: 7 }], [4, { effectCanvasId: 9 }], [5, { playbackLayers: 1 }],
  ] as const) {
    const bad = structuredClone(rows);
    Object.assign(bad[i], change);
    assert.throws(() => checkHostSequence(bad));
  }
  assert.throws(() => checkHostSequence(rows.slice(1)));
});

// Build the actual packaged entries even on systems without WebKit. This checks
// module identity and isolation only. Native receipts require a desktop run.
test("production, host matrix, warm recovery and format 2 compile with separate playback dependencies", async () => {
  for (const mode of ["product", "matrix", "warm", "format2"]) {
    const host = mode === "matrix" || mode === "warm";
    const warm = mode === "warm";
    const product = mode === "product";
    const entry = product ? "index.html" : "scripts/extensions/" + (warm ? "warm-recovery" : "coexistence") + "-native.html";
    const modules = new Set<string>();
    await build({
      logLevel: "silent",
      plugins: [host && hostFixtureBuild(), {
        name: "record-qa-dependencies",
        generateBundle(_, bundle) {
          for (const chunk of Object.values(bundle)) {
            if (chunk.type === "chunk") for (const id of Object.keys(chunk.modules)) modules.add(id.replaceAll("\\", "/"));
          }
        },
      }],
      resolve: product ? {} : { alias: {
        "@tauri-apps/api/core": path.resolve("src/dev/" + (warm ? "nativeWarmObservedCore" : "nativeObservedCore") + ".ts"),
      } },
      define: {
        __NANOMUSIC_PLAYBACK_TOOLS__: JSON.stringify(mode === "format2"),
        __NATIVE_FRAME_OWNER_DIAGNOSTICS__: "false",
        __NATIVE_COEXISTENCE_CONFIG__: JSON.stringify({ identifier: "com.nanomusic.p4matrix.test", fixtureRoot: "/media" }),
        __NATIVE_WARM_RECOVERY_CONFIG__: JSON.stringify({ identifier: "com.nanomusic.p4warm.test", arm: "B", plan: {} }),
      },
      build: { write: false, reportCompressedSize: false, rollupOptions: { input: path.resolve(entry) } },
    });
    const has = (part: string) => [...modules].some(id => id.includes(part));
    assert.equal(has("/src/dev/playback/observePlayback.ts"), false, mode);
    assert.equal(has("/src/dev/hostFixture.tsx"), host, mode);
    assert.equal(has("/src/dev/playback/"), mode === "format2", mode);
    assert.equal(has("/src/dev/playback/nativeFormat2Matrix.ts"), mode === "format2", mode);
    assert.equal(has("/src/dev/playback/InstalledThemeHost.tsx"), mode === "format2", mode);
    assert.equal(has("/src/extensions/host/PlayerEffectLayer.tsx"), !product, mode);
    assert.equal(has("/src/extensions/host/PlayerLyricsLayer.tsx"), !product, mode);
  }
});
