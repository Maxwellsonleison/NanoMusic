// Full App in Chromium with real Rust repository over an isolated loopback test transport.
// Not a native WKWebView/WebView2 or complete external Scene corpus acceptance.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createServer as createHttpServer } from "node:http";
import { mkdtemp, mkdir, writeFile, readFile, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "vite";
const arg = (n) => process.argv[process.argv.indexOf(n) + 1];
const output = arg("--output"),
  playwright = arg("--playwright");
if (!process.argv.includes("--output") || !path.isAbsolute(output))
  throw Error("--output NEW_ABSOLUTE_DIRECTORY required");
await mkdir(output);
const root = await mkdtemp(path.join(tmpdir(), "nanomusic-coexistence-"));
const pkg = path.resolve("examples/themes/coexistence-minimal"),
  legacy = path.resolve("examples/themes/skin-minimal");
const nextPackage = path.join(root, "next");
const otherPackage = path.join(root, "other");
await cp(pkg, otherPackage, { recursive: true });
const otherManifest = JSON.parse(await readFile(path.join(otherPackage, "manifest.json"), "utf8"));
otherManifest.id = "dev.nanomusic.examples.other";
await writeFile(path.join(otherPackage, "manifest.json"), JSON.stringify(otherManifest));
await cp(pkg, nextPackage, { recursive: true });
const nextManifest = JSON.parse(
  await readFile(path.join(nextPackage, "manifest.json"), "utf8"),
);
nextManifest.version = "2.1.0";
await writeFile(
  path.join(nextPackage, "manifest.json"),
  JSON.stringify(nextManifest),
);
const native = spawn(
  path.resolve("src-tauri/target/debug/theme_tool"),
  ["playback-fixture", path.join(root, "state.sqlite")],
  { stdio: ["pipe", "pipe", "pipe"] },
);
let sequence = 0;
const playbackCalls = [];
const playbackInstances = new Map();
const pending = new Map();
let nativeLogs = "";
native.stderr.on("data", (x) => (nativeLogs += x));
createInterface({ input: native.stdout }).on("line", (line) => {
  const x = JSON.parse(line),
    p = pending.get(x.id);
  if (!p) return;
  pending.delete(x.id);
  clearTimeout(p.timer);
  x.error ? p.reject(x.error) : p.resolve(x.result);
});
const rpc = (request) =>
  new Promise((resolve, reject) => {
    if (request.op === "close" && playbackInstances.has(request.instance)) {
      playbackCalls.push(`close:${playbackInstances.get(request.instance)}`);
      playbackInstances.delete(request.instance);
    }
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error("native RPC timeout"));
    }, 15000);
    pending.set(id, { resolve(result) {
      if (request.op === "openPlayback") {
        playbackInstances.set(result.instance, request.slot);
        playbackCalls.push(`open:${request.slot}`);
      }
      resolve(result);
    }, reject, timer });
    native.stdin.write(JSON.stringify({ id, request }) + "\n");
  });
const secret = crypto.randomUUID(),
  port = 1490,
  origin = `http://127.0.0.1:${port}`;
const server = createHttpServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Headers", "content-type");
  if (req.method === "OPTIONS") {
    res.end();
    return;
  }
  if (req.url !== "/" + secret || req.headers.origin !== origin) {
    res.writeHead(403).end();
    return;
  }
  try {
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 65536) throw Error("message limit");
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ result: await rpc(JSON.parse(body)) }));
  } catch (error) {
    res.end(JSON.stringify({ error }));
  }
});
await new Promise((resolve) => server.listen(1491, "127.0.0.1", resolve));
const vite = await createServer({
  mode: "playback-fixtures",
  server: { host: "127.0.0.1", port, strictPort: true },
});
await vite.listen();
const { chromium } = await import(
  playwright ? pathToFileURL(playwright).href : "playwright"
);
const browser = await chromium.launch({
  headless: true,
  args: ["--autoplay-policy=no-user-gesture-required"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
const errors = [],
  results = [];
page.on("pageerror", (e) => errors.push(e.message));
const summary = {
  scope:
    "full App in Chromium + real Rust repository, loopback test entry; not native platform or full external corpus",
  thresholdsChanged: false,
  p5Started: false,
  windows: "pending",
  results,
  errors,
};
async function action(name, work) {
  await work();
  await page.evaluate(async () => {
    const m = window.__coexistenceApp.manager;
    await m.run(async () => undefined);
    await new Promise((r) =>
      requestAnimationFrame(() => requestAnimationFrame(r)),
    );
    await m.run(async () => undefined);
  });
  results.push({ name, at: Date.now() });
}
const pcm = Buffer.alloc(44 + 8000 * 2 * 180);
pcm.write("RIFF", 0);
pcm.writeUInt32LE(pcm.length - 8, 4);
pcm.write("WAVEfmt ", 8);
pcm.writeUInt32LE(16, 16);
pcm.writeUInt16LE(1, 20);
pcm.writeUInt16LE(1, 22);
pcm.writeUInt32LE(8000, 24);
pcm.writeUInt32LE(16000, 28);
pcm.writeUInt16LE(2, 32);
pcm.writeUInt16LE(16, 34);
pcm.write("data", 36);
pcm.writeUInt32LE(pcm.length - 44, 40);
try {
  await page.addInitScript(
    ({ secret }) => {
      window.__coexistenceTransport = async (request) => {
        const v = await fetch("http://127.0.0.1:1491/" + secret, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request),
        }).then((r) => r.json());
        if (v.error) throw Object.assign(new Error(request.op + " " + v.error.code + " " + v.error.message), v.error);
        return v.result;
      };
      window.__audioRecords = [];
      window.Audio = new Proxy(window.Audio, {
        construct(Target, args) {
          const audio = new Target(...args);
          let loads = 0;
          const load = audio.load.bind(audio);
          audio.load = () => {
            loads++;
            return load();
          };
          window.__audioRecords.push({ audio, loads: () => loads });
          return audio;
        },
      });
    },
    { secret },
  );
  await page.goto(origin + "/scripts/extensions/coexistence-app.html");
  await page.waitForFunction(() => window.__coexistenceApp?.manager.ready);
  await page.evaluate(async () => {
    const db = await new Promise((r) => {
      const q = indexedDB.open("nanomusic", 1);
      q.onsuccess = () => r(q.result);
    });
    const tx = db.transaction("preferences", "readwrite");
    for (const [k, v] of Object.entries({
      theme: "wave",
      visualMode: "wave",
      hideDelay: null,
      language: "en",
      volume: 0.55,
    }))
      tx.objectStore("preferences").put(v, k);
    await new Promise((r) => (tx.oncomplete = r));
    db.close();
  });
  await page.reload();
  await page.waitForFunction(() => window.__coexistenceApp?.manager.ready);
  await page.locator('input[type="file"][accept="audio/*"]').setInputFiles({
    name: "Coexistence-1.wav",
    mimeType: "audio/wav",
    buffer: pcm,
  });
  await page.locator(".visual-layer").waitFor();
  await page.locator('input[type="file"][accept="audio/*"]').setInputFiles({
    name: "Coexistence-2.wav",
    mimeType: "audio/wav",
    buffer: pcm,
  });
  await page.locator(".visual-layer").waitFor();
  await page.waitForFunction(() =>
    window.__audioRecords.some((r) => r.audio.readyState >= 2),
  );
  await page.evaluate(() => {
    window.__originalAudio = window.__audioRecords.find((r) => r.audio.src);
  });
  await page.locator(".play-button").click();
  await page.waitForFunction(
    () =>
      !window.__originalAudio.audio.paused &&
      window.__originalAudio.audio.currentTime > 0,
  );
  await action("install-authorize-approve-format2", () =>
    page.evaluate(async (source) => {
      const m = window.__coexistenceApp.manager,
        s = await m.inspect(source);
      await m.install(s.ticket);
      await m.playback.configure(
        s.package.manifest.id,
        s.package.digest,
        ["lyrics.current", "media.current"],
        s.package.defaults,
      );
      await m.playback.activate(s.package.manifest.id, s.package.digest);
      window.__packageId = s.package.manifest.id;
      window.__oldDigest = s.package.digest;
    }, pkg),
  );
  await action("reject-format1-before-staging", () =>
    page.evaluate(async (source) => {
      const m = window.__coexistenceApp.manager;
      const before = m.snapshot.state.packages.length;
      try {
        await m.inspect(source);
      } catch (error) {
        if ((error.code === "INCOMPATIBLE" || String(error).includes("INCOMPATIBLE"))
          && m.snapshot.state.packages.length === before) return;
        throw error;
      }
      throw Error("legacy import accepted");
    }, legacy),
  );
  const select = async (mode) =>
    page.evaluate(async (mode) => {
      const { manager: m, emptyPluginSelection } = window.__coexistenceApp;
      const id = window.__packageId,
        ref = (kind, id) => ({ packageId: window.__packageId, kind, id });
      let s = {
        ...emptyPluginSelection(),
        skin: mode.includes("skin") ? ref("skin", "controls") : null,
        effect: mode.includes("effect") ? ref("effect", "glow") : null,
        lyrics: mode.includes("lyrics") ? ref("lyrics", "fade") : null,
      };
      await m.select(s);
    }, mode);
  const background = async () => {
    if (!(await page.locator(".queue-drawer").count())) {
      await page.mouse.move(640, 760);
      await page.locator('.top-actions button[title*="("]').click();
    }
    return page.evaluate(() => {
      const root = document.querySelector(".visual-layer");
      const nodes = [root, ...root.querySelectorAll("canvas,video,iframe")];
      const media = window.__originalAudio.audio;
      window.__bg = {
        root,
        nodes,
        audio: media,
        src: media.src,
        loads: window.__originalAudio.loads(),
        volume: media.volume,
        time: media.currentTime,
        queue: Array.from(document.querySelectorAll(".queue-item")).map((n) => [
          n.textContent,
          n.className,
        ]),
        control: [
          document.querySelector(".play-button").getAttribute("aria-label"),
          document.querySelector(".play-button").offsetWidth,
          document.querySelector(".play-button").offsetHeight,
        ],
      };
      return {
        nodes: nodes.length,
        subscriberCount:
          window.__coexistenceApp.visualSchedulerDiagnostics().subscribers,
      };
    });
  };
  const unchanged = async (label) => {
    const value = await page.evaluate(() => {
      const b = window.__bg,
        a = window.__originalAudio.audio;
      return {
        connected: b.nodes.every((n) => n.isConnected),
        sameRoot: b.root === document.querySelector(".visual-layer"),
        sameMedia: b.audio === a && b.src === a.src,
        sameLoads: b.loads === window.__originalAudio.loads(),
        sameVolume: b.volume === a.volume,
        playing: !a.paused,
        progress: a.currentTime >= b.time,
        sameQueue:
          JSON.stringify(b.queue) ===
          JSON.stringify(
            Array.from(document.querySelectorAll(".queue-item")).map((n) => [
              n.textContent,
              n.className,
            ]),
          ),
        sameControls:
          JSON.stringify(b.control) ===
          JSON.stringify([
            document.querySelector(".play-button").getAttribute("aria-label"),
            document.querySelector(".play-button").offsetWidth,
            document.querySelector(".play-button").offsetHeight,
          ]),
      };
    });
    assert.ok(
      Object.values(value).every(Boolean),
      `${label}: ${JSON.stringify(value)}`,
    );
  };
  for (const theme of [
    "spatial",
    "ocean",
    "wave",
    "particles",
    "spectrum",
    "tunnel",
    "earth",
    "rain",
  ]) {
    await select([]);
    await page.mouse.move(640, 760);
    await page.locator(".effect-control").click();
    assert.equal(await page.locator(".effect-choice").count(), 8);
    await page
      .locator(`.effect-choice:has(.effect-thumbnail.${theme})`)
      .click();
    await page.waitForTimeout(250);
    const before = await background();
    for (const roles of [
      ["skin"],
      ["effect"],
      ["lyrics"],
      ["skin", "effect", "lyrics"],
    ]) {
      await action(`${theme}:select:${roles.join("+")}`, () => select(roles));
      if (roles.includes("effect"))
        await page.locator("[data-plugin-effect]").waitFor();
      const integrated = ["spatial", "spectrum", "earth", "rain"].includes(
        theme,
      );
      // These WAVs have no sidecar LRC. Keep the built-in empty/loading
      // state and verify slot ownership independently of visible text.
      assert.equal([...playbackInstances.values()].includes("lyrics"), roles.includes("lyrics") && !integrated);
      assert.equal(await page.locator("[data-plugin-lyrics]").count(), 0);
      if (roles.includes("skin"))
        assert.equal(
          await page
            .locator('.play-button[data-theme-control="pause"]')
            .count(),
          1,
        );
      await unchanged(`${theme}:${roles}`);
    }
    if (theme === "wave") {
      const index = playbackCalls.length;
      for (const enabled of [false, true]) {
        await action(`static-controls-${enabled}`, () =>
          page.evaluate(async enabled => {
            const m = window.__coexistenceApp.manager;
            await m.select({ ...m.selection, enabled: { ...m.selection.enabled, skin: enabled } });
          }, enabled),
        );
        const appearance = await page.evaluate(() => {
          const pause = document.querySelector(".play-button");
          const progress = document.querySelector(".progress-wrap");
          return [
            pause.getAttribute("data-theme-control"),
            pause.style.backgroundColor,
            progress.style.getPropertyValue("--plugin-control-track"),
          ];
        });
        assert.deepEqual(appearance, enabled ? ["pause", "rgb(91, 54, 168)", "#544966"] : [null, "", ""]);
        assert.deepEqual(playbackCalls.slice(index), []);
        await unchanged(`static-controls-${enabled}`);
      }
      await action("unrelated-format2-lifecycle", () =>
        page.evaluate(async source => {
          const m = window.__coexistenceApp.manager;
          const staged = await m.inspect(source);
          const id = staged.package.manifest.id;
          await m.install(staged.ticket);
          await m.playback.activate(id, staged.package.digest);
          await m.mutate("toggle", { id, enabled: false });
          await m.mutate("remove", { id });
        }, otherPackage),
      );
      assert.deepEqual(playbackCalls.slice(index), []);
      await unchanged("unrelated-format2-lifecycle");
      await action("replace-only-lyrics", () => select(["skin", "effect"]));
      await action("restore-only-lyrics", () => select(["skin", "effect", "lyrics"]));
      assert.equal(await page.locator("[data-plugin-lyrics]").count(), 0);
      // React StrictMode may mount the new lyrics host twice. The live effect must never move.
      const changes = playbackCalls.slice(index);
      assert.equal(changes[0], "close:lyrics");
      assert.ok(changes.includes("open:lyrics"));
      assert.ok(changes.every(call => call.endsWith(":lyrics")));
      assert.deepEqual([...playbackInstances.values()].sort(), ["effect", "lyrics"]);
      await unchanged("sibling-slot-lifecycle");
    }
    await action(`${theme}:disable-effect-keep-choice`, () =>
      page.evaluate(async () => {
        const m = window.__coexistenceApp.manager;
        await m.select({
          ...m.selection,
          enabled: { ...m.selection.enabled, effect: false },
        });
        if (!m.selection.effect) throw Error("disabled choice lost");
      }),
    );
    assert.equal(await page.locator("[data-plugin-effect]").count(), 0);
    await unchanged(theme + ":disable");
    await action(`${theme}:disable-package`, () =>
      page.evaluate(() =>
        window.__coexistenceApp.manager.mutate("toggle", {
          id: window.__packageId,
          enabled: false,
        }),
      ),
    );
    await unchanged(theme + ":package-disabled");
    assert.equal(
      await page
        .locator(
          "[data-plugin-effect],[data-plugin-lyrics],[data-theme-control]",
        )
        .count(),
      0,
    );
    await action(`${theme}:enable-package`, () =>
      page.evaluate(() =>
        window.__coexistenceApp.manager.mutate("toggle", {
          id: window.__packageId,
          enabled: true,
        }),
      ),
    );
    await unchanged(theme + ":package-enabled");
    await action(`${theme}:revoke-lyrics`, () =>
      page.evaluate(async () => {
        const m = window.__coexistenceApp.manager,
          p = m.snapshot.state.packages.find(
            (p) => p.id === window.__packageId,
          );
        await m.playback.configure(p.id, p.current, ["media.current"], {});
      }),
    );
    assert.equal(await page.locator("[data-plugin-lyrics]").count(), 0);
    await unchanged(theme + ":revoke");
    await action(`${theme}:safe-mode`, () =>
      page.evaluate(() =>
        window.__coexistenceApp.manager.mutate("safe", { enabled: true }),
      ),
    );
    assert.equal(
      await page
        .locator(
          "[data-plugin-effect],[data-plugin-lyrics],[data-theme-control]",
        )
        .count(),
      0,
    );
    await unchanged(theme + ":safe");
    await action(`${theme}:leave-safe-and-restore`, () =>
      page.evaluate(async () => {
        const m = window.__coexistenceApp.manager;
        await m.mutate("safe", { enabled: false });
        const p = m.snapshot.state.packages.find(
          (p) => p.id === window.__packageId,
        );
        await m.playback.configure(
          p.id,
          p.current,
          ["lyrics.current", "media.current"],
          {},
        );
        await m.select(window.__coexistenceApp.emptyPluginSelection());
      }),
    );
    await unchanged(theme + ":restore");
    await page.evaluate(() =>
      window.__coexistenceApp.manager.mutate("snapshot"),
    );
    assert.equal(
      await page.evaluate(
        () => window.__coexistenceApp.manager.snapshot.runtime.instances,
      ),
      0,
    );
    const after = await page.evaluate(
      () => window.__coexistenceApp.visualSchedulerDiagnostics().subscribers,
    );
    assert.equal(after, before.subscriberCount, theme + ":scheduler release");
  }
  await select(["skin", "effect", "lyrics"]);
  await page.locator("[data-plugin-effect]").waitFor();
  await background();
  await action("manual-upgrade2.1", () =>
    page.evaluate(async (source) => {
      const m = window.__coexistenceApp.manager,
        s = await m.inspect(source);
      await m.install(s.ticket);
      await m.playback.configure(
        s.package.manifest.id,
        s.package.digest,
        ["lyrics.current", "media.current"],
        {},
      );
      await m.playback.activate(s.package.manifest.id, s.package.digest);
    }, nextPackage),
  );
  await unchanged("upgrade");
  await action("rollback2.0", () =>
    page.evaluate(async () => {
      const m = window.__coexistenceApp.manager;
      await m.playback.activate(window.__packageId, window.__oldDigest);
    }),
  );
  await unchanged("rollback");
  // Inject failure only in the additive canvas; original canvases remain untouched.
  await action("single-effect-context-fault", () =>
    page.evaluate(async () => {
      const get = HTMLCanvasElement.prototype.getContext;
      window.__faultContext = get;
      HTMLCanvasElement.prototype.getContext = function (...args) {
        if (this.closest("[data-plugin-effect]")) {
          window.__failedCanvas = this;
          return null;
        }
        return get.apply(this, args);
      };
      const m = window.__coexistenceApp.manager;
      await m.select({
        ...m.selection,
        enabled: { ...m.selection.enabled, effect: false },
      });
      await m.select({
        ...m.selection,
        enabled: { ...m.selection.enabled, effect: true },
      });
    }),
  );
  await page.waitForFunction(
    () =>
      window.__coexistenceApp.manager.snapshot.state.packages.find(
        (p) => p.id === window.__packageId,
      ).failures >= 1,
  );
  assert.equal(await page.locator("[data-plugin-effect]").count(), 0);
  assert.deepEqual(await page.evaluate(() => [window.__failedCanvas.width, window.__failedCanvas.height]), [0, 0]);
  await page.evaluate(() => { delete window.__failedCanvas; });
  await unchanged("effect fault");
  await page.evaluate(
    () => (HTMLCanvasElement.prototype.getContext = window.__faultContext),
  );
  await action("uninstall-retains-playback", () =>
    page.evaluate(() =>
      window.__coexistenceApp.manager.mutate("remove", {
        id: window.__packageId,
        keepSettings: true,
      }),
    ),
  );
  await unchanged("uninstall");
  assert.equal(
    await page
      .locator("[data-plugin-effect],[data-plugin-lyrics],[data-theme-control]")
      .count(),
    0,
  );
  await page.locator(".play-button").focus();
  await page.keyboard.press("Space");
  await page.waitForFunction(() => window.__originalAudio.audio.paused);
  await page.keyboard.press("Space");
  await page.waitForFunction(() => !window.__originalAudio.audio.paused);
  results.push({ name: "host-keyboard-play-pause", passed: true });
  // External adapter fixture: authentic video element, simulated native web/Scene preparation.
  await page.addInitScript(() => {
    window.__externalCalls = {};
    window.__TAURI_INTERNALS__ = {
      convertFileSrc: (v) => v,
      invoke: async (command) => {
        window.__externalCalls[command] =
          (window.__externalCalls[command] ?? 0) + 1;
        if (command === "open_web_visual_session")
          return {
            token: "fixture-token",
            url: "/tests/extensions/fixtures/visual-web.html",
          };
        if (
          command === "close_web_visual_session" ||
          command === "renew_web_visual_session"
        )
          return;
        if (command === "prepare_scene_wallpaper")
          return {
            cacheKey: "fixture-preview",
            rootDir: "/fixtures",
            previewPath: "/src/assets/effect-previews/rain.jpg",
            manifestPath: "/fixtures/manifest.json",
            compatibility: {
              level: "preview-only",
              supportedFeatures: [],
              unsupportedFeatures: [],
              warnings: [],
            },
            manifest: {
              manifestVersion: 1,
              decoderSchemaVersion: 1,
              conversionProfile: "fixture",
              assets: [],
              dependencies: { materials: [], nodes: [] },
            },
          };
        throw Error("Unexpected fixture command: " + command);
      },
    };
  });
  await page.goto(origin + "/scripts/extensions/coexistence-external.html");
  await page.waitForFunction(() => window.__coexistenceExternal);
  await page.evaluate(
    () => (window.__coexistenceApp = window.__coexistenceExternal),
  );
  await action("external:install-authorize", () =>
    page.evaluate(async (source) => {
      const m = window.__coexistenceExternal.manager,
        s = await m.inspect(source);
      await m.install(s.ticket);
      await m.playback.configure(
        s.package.manifest.id,
        s.package.digest,
        ["lyrics.current", "media.current"],
        {},
      );
      await m.playback.activate(s.package.manifest.id, s.package.digest);
      window.__packageId = s.package.manifest.id;
      window.__oldDigest = s.package.digest;
    }, pkg),
  );
  await action("host-lyrics-baseline", async () => {
    await select([]);
    await page.evaluate(() => window.__coexistenceExternal.setKind("host"));
  });
  const subscribers = () => page.evaluate(() => window.__coexistenceExternal.visualSchedulerDiagnostics().subscribers);
  const initialSubscribers = await subscribers();
  await select(["lyrics"]);
  await page.locator("[data-plugin-lyrics]").waitFor();
  assert.equal(await subscribers(), initialSubscribers);
  assert.equal(
    await page
      .locator('[data-plugin-lyrics] [data-current="true"]')
      .textContent(),
    "宿主偏移后的当前行",
  );
  assert.equal(await page.locator(".lyric-gather").count(), 0);
  results.push({
    name: "host-lyric-index-respects-offset-no-double-lyrics",
    mediaPosition: 1,
    lineStart: 100,
    hostActiveIndex: 1,
  });
  const lyricCalls = playbackCalls.length;
  const current = page.locator('[data-plugin-lyrics] [data-current="true"]');
  await page.evaluate(() => window.__coexistenceExternal.setLyricIndex(0));
  assert.equal(await current.textContent(), "宿主歌词");
  await page.evaluate(() => window.__coexistenceExternal.setLyricIndex(-1));
  assert.equal(await page.locator("[data-plugin-lyrics]").count(), 0);
  assert.equal(await page.locator(".lyric-gather").count(), 1);
  await page.evaluate(() => {
    window.__coexistenceExternal.setLyricIndex(1);
    window.__coexistenceExternal.setEffectReduced(true);
  });
  assert.equal(await current.textContent(), "宿主偏移后的当前行");
  assert.equal(await current.evaluate(el => el.style.transition), "");
  await page.evaluate(() => window.__coexistenceExternal.setEffectReduced(false));
  assert.deepEqual(playbackCalls.slice(lyricCalls), []);
  results.push({ name: "lyrics-seek-gap-reduced-motion-no-frame-subscription" });

  // Delay the native acknowledgement after a grant change. The built-in
  // presenter must remain visible until the new instance takes ownership.
  const delayLyrics = grants => page.evaluate(async (grants) => {
    const m = window.__coexistenceExternal.manager;
    const openPlayback = m.playback.openPlayback;
    m.playback.openPlayback = async function (...args) {
      const opened = await openPlayback.apply(this, args);
      if (args[2] === "lyrics") {
        m.playback.openPlayback = openPlayback;
        await new Promise(resolve => { window.__resumeLyrics = resolve; });
      }
      return opened;
    };
    await m.playback.configure(window.__packageId, window.__oldDigest, grants, {});
  }, grants);
  const resumeLyrics = () => page.evaluate(() => { window.__resumeLyrics(); delete window.__resumeLyrics; });
  await delayLyrics(["lyrics.current"]);
  await page.waitForFunction(() => !!window.__resumeLyrics);
  assert.equal(await page.locator("[data-plugin-lyrics]").count(), 0);
  assert.equal(await page.locator(".lyric-gather").count(), 1);
  await resumeLyrics();
  await current.waitFor();
  assert.equal(await page.locator(".lyric-gather").count(), 0);
  results.push({ name: "replacement-lyrics-wait-for-native-instance" });

  await delayLyrics(["lyrics.current", "media.current"]);
  await page.waitForFunction(() => !!window.__resumeLyrics);
  await page.evaluate(() => {
    void window.__coexistenceExternal.manager.run(() => { window.__queueAvailable = true; });
  });
  await page.waitForFunction(() => window.__queueAvailable, null, { timeout: 10000 });
  await action("expired-lyrics-release-late-instance", resumeLyrics);
  assert.equal(await page.locator("[data-plugin-lyrics]").count(), 0);
  assert.equal(await page.locator(".lyric-gather").count(), 1);
  assert.equal([...playbackInstances.values()].includes("lyrics"), false);
  await select([]);
  await select(["lyrics"]);
  await current.waitFor();

  await action("disable-effect-before-preset", () => page.evaluate(async () => {
    const m = window.__coexistenceExternal.manager;
    await m.select({ ...m.selection, enabled: { ...m.selection.enabled, effect: false } });
    window.__coexistenceExternal.setPanel(true);
  }));
  const preset = page.locator(".plugin-presets button").first();
  await page.locator(".plugin-presets summary").click();
  await preset.click();
  await page.waitForFunction(() => !!window.__coexistenceExternal.manager.selection.preset);
  const desired = await page.evaluate(() => window.__coexistenceExternal.manager.selection);
  assert.equal(desired.enabled.effect, false);
  assert.equal(desired.effect.id, "glow");
  assert.equal(desired.skin.id, "controls");
  assert.equal(desired.lyrics.id, "fade");
  assert.equal(await page.locator("[data-plugin-effect]").count(), 0);
  assert.equal(await current.count(), 1);
  results.push({ name: "preset-ui-preserves-disabled-slots" });
  await page.evaluate(() =>
    window.__coexistenceExternal.manager.mutate("safe", { enabled: true }),
  );
  await page.waitForFunction(() => document.querySelector(".plugin-presets button")?.disabled);
  assert.equal(await page.locator("[data-plugin-lyrics]").count(), 0);
  assert.equal(await page.locator(".lyric-gather").count(), 1);
  const panel = page.getByRole("dialog", { name: /^(插件管理|Plugin Manager)$/ });
  await panel.locator("summary").filter({ hasText: /^(播放扩展|Playback Extensions)$/ }).click();
  const lyricsChoice = panel.getByRole("combobox", { name: /^(歌词插件|Lyrics plugin)$/ });
  assert.equal(await lyricsChoice.inputValue(), "dev.nanomusic.examples.coexistence-minimal/fade");
  const retained = lyricsChoice.locator("option:checked");
  assert.equal(await retained.evaluate(option => option.disabled), true);
  assert.match(
    await retained.textContent(),
    /Unavailable|暂不可用/,
  );
  await panel.getByRole("button", { name: /^(关闭|Close)$/ }).click();
  await page.evaluate(() =>
    window.__coexistenceExternal.manager.mutate("safe", { enabled: false }),
  );
  results.push({ name: "unavailable-choice-remains-visible-in-panel" });
  const externalUnchanged = async (label) => {
    const value = await page.evaluate(() => {
      const b = window.__externalBaseline,
        v = b.video;
      return {
        sameRoot: b.root === document.querySelector(".visual-layer"),
        connected: b.nodes.every((n) => n.isConnected),
        noReprepare: JSON.stringify(window.__externalCalls) === b.calls,
        videoContinuous:
          !v ||
          (!v.paused &&
            v.currentTime >= b.time &&
            v.currentSrc === b.src &&
            v.__loadStarts === b.loads),
      };
    });
    assert.ok(
      Object.values(value).every(Boolean),
      label + JSON.stringify(value),
    );
  };
  for (const kind of ["video", "web", "scene"]) {
    await select([]);
    await page.evaluate(
      (kind) => window.__coexistenceExternal.setKind(kind),
      kind,
    );
    if (kind === "video")
      await page.waitForFunction(
        () => document.querySelector(".external-visual-media")?.readyState >= 2,
      );
    if (kind === "web") await page.locator("iframe").waitFor();
    if (kind === "scene")
      await page.waitForFunction(() =>
        document
          .querySelector(".external-visual-media")
          ?.src.endsWith("rain.jpg"),
      );
    await page.waitForTimeout(100);
    const baseline = await page.evaluate(() => {
      const root = document.querySelector(".visual-layer"),
        video = root.querySelector("video");
      if (video && !video.__observed) {
        video.__loadStarts = 0;
        video.addEventListener("loadstart", () => video.__loadStarts++);
        video.__observed = true;
      }
      window.__externalBaseline = {
        root,
        nodes: [root, ...root.querySelectorAll("canvas,iframe,video,img")],
        calls: JSON.stringify(window.__externalCalls),
        video,
        time: video?.currentTime,
        src: video?.currentSrc,
        loads: video?.__loadStarts,
      };
      return window.__coexistenceExternal.visualSchedulerDiagnostics()
        .subscribers;
    });
    for (const roles of [
      ["skin"],
      ["effect"],
      ["lyrics"],
      ["skin", "effect", "lyrics"],
    ]) {
      await action(`external-${kind}:select:${roles.join("+")}`, () =>
        select(roles),
      );
      if (roles.includes("effect"))
        await page.locator("[data-plugin-effect]").waitFor();
      assert.equal(await page.locator("[data-plugin-lyrics]").count(), 0);
      await externalUnchanged(kind + roles);
    }
    const effectCalls = playbackCalls.length;
    const motion = await page.evaluate(async () => {
      const fixture = window.__coexistenceExternal;
      const group = document.querySelector("[data-plugin-effect]");
      const canvas = group.querySelector("canvas");
      window.__lastEffectCanvas = canvas;
      const subscribers = () => fixture.visualSchedulerDiagnostics().subscribers;
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const animated = subscribers();
      fixture.setEffectReduced(true);
      await frame();
      await frame();
      const still = subscribers();
      const image = canvas.toDataURL();
      await frame();
      await frame();
      const stable = canvas.toDataURL() === image;
      fixture.setEffectReduced(false);
      await frame();
      return {
        stable,
        stopped: animated - still,
        restored: subscribers() === animated,
        sameCanvas: canvas.isConnected && group.querySelectorAll("canvas").length === 1,
        bounded: canvas.width > 0 && canvas.height > 0 && canvas.width <= 1920 && canvas.height <= 1080,
      };
    });
    assert.deepEqual(motion, { stable: true, stopped: 1, restored: true, sameCanvas: true, bounded: true });
    assert.deepEqual(playbackCalls.slice(effectCalls), []);
    results.push({ name: `external-${kind}:effect-motion`, motion });
    const bounds = await page.evaluate(() => {
      const group = document.querySelector("[data-plugin-effect]"),
        style = getComputedStyle(group),
        control = document.querySelector("#fixture-control"),
        rect = control.getBoundingClientRect();
      return {
        opacity: style.opacity,
        pointer: style.pointerEvents,
        clipped: style.overflow,
        hit:
          document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          ) === control,
      };
    });
    assert.deepEqual(bounds, {
      opacity: "0.18",
      pointer: "none",
      clipped: "hidden",
      hit: true,
    });
    results.push({ name: `external-${kind}:host-boundaries`, bounds });
    await action(`external-${kind}:disable`, () =>
      page.evaluate(async () => {
        const m = window.__coexistenceExternal.manager;
        await m.select({
          ...m.selection,
          enabled: { ...m.selection.enabled, effect: false },
        });
      }),
    );
    await page.waitForFunction(() => {
      const canvas = window.__lastEffectCanvas;
      return !canvas.isConnected && canvas.width === 0 && canvas.height === 0;
    });
    await page.evaluate(() => { delete window.__lastEffectCanvas; });
    results.push({ name: `external-${kind}:effect-canvas-released` });
    await externalUnchanged(kind + ":disable");
    assert.equal(await page.locator("[data-plugin-effect]").count(), 0);
    await action(`external-${kind}:revoke`, () =>
      page.evaluate(async () => {
        const m = window.__coexistenceExternal.manager,
          p = m.snapshot.state.packages.find(
            (p) => p.id === window.__packageId,
          );
        await m.playback.configure(p.id, p.current, [], {});
      }),
    );
    await externalUnchanged(kind + ":revoke");
    await action(`external-${kind}:safe`, () =>
      page.evaluate(() =>
        window.__coexistenceExternal.manager.mutate("safe", { enabled: true }),
      ),
    );
    await externalUnchanged(kind + ":safe");
    assert.equal(
      await page.locator("[data-plugin-effect],[data-theme-control]").count(),
      0,
    );
    await action(`external-${kind}:restore`, () =>
      page.evaluate(async () => {
        const m = window.__coexistenceExternal.manager;
        await m.mutate("safe", { enabled: false });
        const p = m.snapshot.state.packages.find(
          (p) => p.id === window.__packageId,
        );
        await m.playback.configure(
          p.id,
          p.current,
          ["lyrics.current", "media.current"],
          {},
        );
        await m.select(window.__coexistenceExternal.emptyPluginSelection());
      }),
    );
    await externalUnchanged(kind + ":restore");
    await select(["skin", "effect", "lyrics"]);
    await page.locator("[data-plugin-effect]").waitFor();
    await action(`external-${kind}:upgrade`, () =>
      page.evaluate(async (source) => {
        const m = window.__coexistenceExternal.manager,
          s = await m.inspect(source);
        await m.install(s.ticket);
        await m.playback.configure(
          s.package.manifest.id,
          s.package.digest,
          ["lyrics.current", "media.current"],
          {},
        );
        await m.playback.activate(s.package.manifest.id, s.package.digest);
      }, nextPackage),
    );
    await externalUnchanged(kind + ":upgrade");
    await action(`external-${kind}:rollback`, () =>
      page.evaluate(() =>
        window.__coexistenceExternal.manager.playback.activate(
          window.__packageId,
          window.__oldDigest,
        ),
      ),
    );
    await externalUnchanged(kind + ":rollback");
    await action(`external-${kind}:fault`, () =>
      page.evaluate(async () => {
        const get = HTMLCanvasElement.prototype.getContext;
        window.__faultContext = get;
        HTMLCanvasElement.prototype.getContext = function (...args) {
          return this.closest("[data-plugin-effect]")
            ? null
            : get.apply(this, args);
        };
        const m = window.__coexistenceExternal.manager;
        await m.select({
          ...m.selection,
          enabled: { ...m.selection.enabled, effect: false },
        });
        await m.select({
          ...m.selection,
          enabled: { ...m.selection.enabled, effect: true },
        });
      }),
    );
    await page.waitForFunction(
      () => !document.querySelector("[data-plugin-effect]"),
    );
    await externalUnchanged(kind + ":fault");
    await page.evaluate(
      () => (HTMLCanvasElement.prototype.getContext = window.__faultContext),
    );
    await select([]);
    await page.evaluate(() =>
      window.__coexistenceExternal.manager.mutate("snapshot"),
    );
    assert.equal(
      await page.evaluate(
        () => window.__coexistenceExternal.manager.snapshot.runtime.instances,
      ),
      0,
    );
    assert.equal(
      await page.evaluate(
        () =>
          window.__coexistenceExternal.visualSchedulerDiagnostics().subscribers,
      ),
      baseline,
    );
    results.push({ name: `external-${kind}:release`, instances: 0 });
  }
  summary.externalScope =
    "video actual HTMLMediaElement; native web session and Scene preview responses simulated; full native Scene pending";
  assert.deepEqual(errors, []);
  summary.status = "passed within stated browser/repository scope";
} catch (error) {
  summary.status = "failed";
  summary.error = String(error);
  process.exitCode = 1;
  await page
    .screenshot({ path: path.join(output, "failure.png") })
    .catch(() => {});
} finally {
  await writeFile(
    path.join(output, "summary.json"),
    JSON.stringify(summary, null, 2) + "\n",
  );
  await writeFile(path.join(output, "native-stderr.txt"), nativeLogs);
  await browser.close();
  await vite.close();
  await new Promise((resolve) => server.close(resolve));
  native.kill("SIGTERM");
}
console.log(
  JSON.stringify({
    status: summary.status,
    checks: results.length,
    error: summary.error,
  }),
);
