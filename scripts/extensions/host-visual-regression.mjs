// Real player and iframe messaging. The native resource catalog, session
// issuer and Scene preparation are simulated in this browser test.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

export async function prepareVisuals(page) {
  const asset = file => fileURLToPath(new URL("../../src/assets/" + file, import.meta.url));
  await page.route("**/qa-visual/video.mp4", r =>
    r.fulfill({ path: asset("rainwindow.mp4"), contentType: "video/mp4" }));
  await page.route("**/qa-visual/preview.jpg", r =>
    r.fulfill({ path: asset("effect-previews/rain.jpg"), contentType: "image/jpeg" }));
  await page.route("**/qa-visual/web/*", r => r.fulfill({
    path: fileURLToPath(new URL("../../tests/extensions/fixtures/host-lyrics.html", import.meta.url)),
    contentType: "text/html",
  }));
  await page.addInitScript(() => {
    const video = "/qa-visual/video.mp4";
    const preview = "/qa-visual/preview.jpg";
    const catalog = ["video", "web", "scene", "web-failed", "scene-failed"].map(id => ({
      id, title: "QA " + id, kind: id.split("-")[0], libraryRoot: "/qa-visual",
      projectDirectory: "/qa-visual/" + id, previewPath: preview, supportsAudio: id !== "video",
      entryPath: id === "video" ? video : "/qa-visual/" + id + "/index",
    }));
    const trace = window.__qaVisualTrace = { opened: [], closed: [], prepared: [], streams: [] };
    window.__qaVisualCommands = {
      list_visual_resources: () => catalog,
      load_track_lyrics: () => "[00:00.00]First line\n[01:00.00]Second line",
      inspect_macos_visual_videos: () => [{ id: "video", status: "direct" }],
      prepare_macos_visual_video: () => video,
      open_macos_visual_video: () => {
        trace.streams.push(video);
        return location.origin + video;
      },
      open_web_visual_session: ({resourceId}) => {
        if (resourceId === "web-failed") throw Error("Injected web session failure");
        const token = "session-" + trace.opened.length;
        trace.opened.push(token);
        return { token, url: "/qa-visual/web/" + token };
      },
      renew_web_visual_session: () => null,
      close_web_visual_session: ({token}) => { trace.closed.push(token); },
      prepare_scene_wallpaper: ({wallpaperDirectory}) => {
        trace.prepared.push(wallpaperDirectory);
        if (wallpaperDirectory.endsWith("-failed")) throw Error("Injected Scene failure");
        return {
          cacheKey: "qa-preview", rootDir: "/qa-visual", previewPath: preview,
          manifestPath: "/qa-visual/manifest.json",
          compatibility: { level: "preview-only", supportedFeatures: [], unsupportedFeatures: [], warnings: [] },
          manifest: { manifestVersion: 1, decoderSchemaVersion: 1, conversionProfile: "fixture",
            assets: [], dependencies: { materials: [], nodes: [] } },
        };
      },
    };
  });
}

async function choose(page, id, external = false) {
  const control = page.locator(".player-page-layer .effect-control");
  await control.focus();
  if (await control.getAttribute("aria-expanded") === "false") await control.press("Enter");
  const picker = page.locator("#effect-picker:not(.is-closing)");
  const choice = external ? picker.getByRole("button", { name: "QA " + id, exact: true })
    : picker.locator(".effect-choice:has(.effect-thumbnail." + id + ")");
  await choice.click({ timeout: 5000 });
  await page.locator("#effect-picker").waitFor({ state: "hidden", timeout: 3000 });
}

async function lyric(page, owner, text) {
  await page.waitForFunction(({ owner, text }) => {
    const active = document.querySelectorAll(".lyric-gather,.external-visual-lyric,.spectrum-ring-lyric,[data-plugin-lyrics]");
    return owner ? active.length === 1 && active[0].matches(owner) && active[0].textContent === text
      : active.length === 0;
  }, { owner, text }, { timeout: 4000 });
}

export async function verifyVisuals(page, publish, desired, themes) {
  const seek = seconds => page.evaluate(time => { window.__qaContinuity.sample.media.currentTime = time; }, seconds);
  await seek(1);
  await lyric(page, ".spectrum-ring-lyric", "First line");
  for (const { id, lyricMode } of themes) {
    if (id === "spectrum" || id === "wave") continue;
    await choose(page, id);
    assert.equal(await page.locator(".visual-layer").count(), 1, id);
    await lyric(page, lyricMode === "host" ? ".lyric-gather" : null, "First line");
  }
  await choose(page, "wave");
  await lyric(page, ".lyric-gather", "First line");
  await seek(62);
  await lyric(page, ".lyric-gather", "Second line");

  const id = desired.skin.packageId;
  for (const kind of ["video", "web", "scene", "web-failed", "scene-failed"]) {
    await choose(page, kind, true);
    const root = page.locator('.external-visual-theme[data-resource-id="' + kind + '"]');
    await root.waitFor({ timeout: 4000 });
    if (kind === "video") {
      await page.waitForFunction(() => {
        const video = document.querySelector("video.external-visual-media");
        return video && !video.paused && video.readyState >= 2 && video.currentTime > 0;
      }, null, { timeout: 7000 });
    } else if (kind === "web") {
      const body = root.frameLocator("iframe").locator("body");
      await body.waitFor({ state: "attached" });
      await lyric(page, ".external-visual-lyric", "Second line");
      await body.evaluate(() => window.startHandshake());
      await body.getByText("Second line", { exact: true }).waitFor({ timeout: 4000 });
      await lyric(page, null);
      await seek(1);
      await body.getByText("First line", { exact: true }).waitFor({ timeout: 4000 });
    } else {
      if (kind === "web-failed") await root.getByText(/网页视觉无法加载/).waitFor({ timeout: 4000 });
      if (kind === "scene-failed") await page.locator('[data-visual-state="failed"]').waitFor({ timeout: 4000 });
      await root.locator("img.external-visual-media").evaluate(img => img.decode());
    }
    const current = kind === "video" ? "Second line" : "First line";
    if (kind !== "web") await lyric(page, ".external-visual-lyric", current);
    const baseline = await root.evaluate(el => {
      const media = el.querySelector("video,iframe,img");
      window.__qaVisualBaseline = { el, media, layer: el.closest(".visual-layer") };
      const countLoad = () => { window.__qaVisualBaseline.reloads++; };
      window.__qaVisualBaseline.reloads = 0;
      media.addEventListener(media instanceof HTMLVideoElement ? "loadstart" : "load", countLoad);
      return { calls: structuredClone(window.__qaVisualTrace), src: media.src, time: media.currentTime,
        audio: window.__qaContinuity.sample.media.currentTime };
    });
    const changes = [
      ["safe", { enabled: true }, false],
      ["safe", { enabled: false }, true],
    ];
    // A damaged theme must fall back without invalidating the live webpage
    // or its lyric channel. Repair still requires explicit activation.
    if (kind === "web") changes.push(
      ["quarantine", {}, false],
      ["repair", {}, false],
      ["toggle", { id, enabled: true }, false],
      ["select", { desired }, true],
    );
    for (const [op, args, themed] of changes) {
      await publish(op, args);
      await page.locator("[data-interface-theme]").waitFor({ state: themed ? "attached" : "detached", timeout: 5000 });
      const state = await page.evaluate(() => {
        const { el, media, layer, reloads } = window.__qaVisualBaseline;
        const { sample, src, loads, audioCount } = window.__qaContinuity;
        return { reloads, calls: window.__qaVisualTrace, src: media.src,
          connected: el.isConnected && media.isConnected && layer === document.querySelector(".visual-layer"),
          audio: !sample.media.paused && sample.media.currentSrc === src && sample.loads === loads &&
            window.__qaPlaybackProbe.audio.length === audioCount };
      });
      assert.deepEqual(state, { reloads: 0, calls: baseline.calls, src: baseline.src, connected: true, audio: true }, kind + ":" + op);
      if (kind === "web") {
        await root.frameLocator("iframe").getByText(current, { exact: true }).waitFor({ timeout: 4000 });
      }
      await lyric(page, kind === "web" ? null : ".external-visual-lyric", current);
    }
    await page.waitForFunction(({ audio, time }) => {
      const { media } = window.__qaVisualBaseline;
      return window.__qaContinuity.sample.media.currentTime > audio &&
        (!(media instanceof HTMLVideoElement) || (!media.paused && media.currentTime > time));
    }, baseline, { timeout: 3000 });
  }
  await choose(page, "wave");
  await lyric(page, ".lyric-gather", "First line");
  const trace = await page.evaluate(() => window.__qaVisualTrace);
  assert.ok(trace.opened.length > 0);
  assert.deepEqual(trace.closed.sort(), trace.opened.sort());
  assert.ok(trace.prepared.some(p => p.endsWith("/scene")));
}
