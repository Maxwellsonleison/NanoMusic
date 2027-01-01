// Exercise actual product builds, with no playback or React-state mocks.
// Serve the P0 build and current dist locally, then pass --before URL --after URL.
// Optional --playwright points at an installed Playwright entry module.
// --eq also exercises the current build with post-EQ visualization.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const value = name => process.argv[process.argv.indexOf(name) + 1];
for (const flag of ["--before", "--after", "--output"]) if (!process.argv.includes(flag)) throw Error(`Missing ${flag}`);
const { chromium } = await import(process.argv.includes("--playwright") ? pathToFileURL(value("--playwright")).href : "playwright");
const browser = await chromium.launch({ headless: true });
const results = [];
const pcm = Buffer.alloc(44 + 16000 * 60 * 2);
pcm.write("RIFF", 0); pcm.writeUInt32LE(pcm.length - 8, 4); pcm.write("WAVEfmt ", 8); pcm.writeUInt32LE(16, 16);
pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22); pcm.writeUInt32LE(16000, 24); pcm.writeUInt32LE(32000, 28);
pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write("data", 36); pcm.writeUInt32LE(pcm.length - 44, 40);

try {
  for (const phase of ["before", "after"]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    const exceptions = [];
    page.on("pageerror", error => exceptions.push(error.message));
    await page.addInitScript(() => {
      window.__testAudio = [];
      window.Audio = new Proxy(window.Audio, {
        construct(Target, args) {
          const media = new Target(...args);
          let loads = 0;
          const load = media.load.bind(media);
          media.load = () => { loads++; load(); };
          window.__testAudio.push({ media, loads: () => loads });
          return media;
        },
      });
    });
    await page.goto(value(`--${phase}`)); await page.waitForTimeout(600);
    await page.evaluate(async () => {
      const db = await new Promise(resolve => { const q = indexedDB.open("nanomusic", 1); q.onsuccess = () => resolve(q.result); });
      const tx = db.transaction("preferences", "readwrite");
      for (const [key, preference] of Object.entries({ theme: "wave", visualMode: "wave", hideDelay: null, language: "en", volume: .55 })) tx.objectStore("preferences").put(preference, key);
      await new Promise(resolve => tx.oncomplete = resolve); db.close();
    });
    await page.reload(); await page.waitForTimeout(600);
    await page.locator('input[type="file"][accept="audio/*"]').setInputFiles({ name: "P01 基线 - 静音.wav", mimeType: "audio/wav", buffer: pcm });
    await page.locator(".visual-layer").waitFor();
    await page.waitForFunction(() => window.__testAudio.some(entry => entry.media.readyState >= 2));
    await page.evaluate(() => { window.__originalAudio = window.__testAudio.find(entry => entry.media.src); window.__originalSource = window.__originalAudio.media.src; });
    const snapshot = () => page.evaluate(() => {
      const entry = window.__originalAudio, media = entry.media;
      return { sameSource: media.src === window.__originalSource, paused: media.paused, volume: media.volume, position: media.currentTime, loads: entry.loads() };
    });
    await page.locator(".play-button").click();
    await page.waitForFunction(() => !window.__originalAudio.media.paused && window.__originalAudio.media.currentTime > .1);
    const initial = await snapshot();
    const exerciseEq = phase === "after" && process.argv.includes("--eq");
    if (exerciseEq) {
      const panel = page.locator(".eq-editor");
      await page.keyboard.press("m");
      await page.waitForFunction(() => window.__originalAudio.media.muted);
      await page.locator(".eq-launch").click();
      const power = panel.getByRole("switch");
      assert.equal(await power.getAttribute("aria-checked"), "false");
      await power.click();
      const preset = panel.getByLabel("Preset", { exact: true });
      const click = text => panel.getByText(text, { exact: true }).first().click();
      await click("Packs");
      const file = panel.locator(".eq-packs input");
      await file.setInputFiles("examples/audio-presets/studio.nmeq");
      await click("Cancel");
      await file.setInputFiles("examples/audio-presets/studio.nmeq");
      await click("Install");
      await click("Enable");
      await panel.getByText("Disable", { exact: true }).waitFor();
      assert.equal(await preset.inputValue(), "flat");
      await preset.selectOption("pack:org.example.studio:1:soft");
      await click("Save as");
      await panel.getByLabel("Preset name").fill("Independent copy");
      await panel.getByLabel("Preset name").press("Enter");
      await preset.selectOption("pack:org.example.studio:1:soft");
      await click("Disable");
      await panel.getByText("Enable", { exact: true }).waitFor();
      assert.equal(await preset.inputValue(), "flat");
      await click("Remove");
      await panel.locator(".eq-packs article").waitFor({ state: "detached" });
      await preset.selectOption({ label: "Independent copy" });
      await click("Packs");
      console.log("EQ pack: cancel, install, enable, apply, save independent copy, disable and remove passed");
      await preset.selectOption("bass");
      const point = await panel.locator(".eq-plot circle").last().boundingBox();
      await page.mouse.move(point.x + 5, point.y + 5);
      await page.mouse.down();
      await page.mouse.move(point.x - 16, point.y - 30, { steps: 8 });
      await page.mouse.up();
      assert.equal(await preset.inputValue(), "custom");
      await panel.getByText("Undo", { exact: true }).click();
      assert.equal(await preset.inputValue(), "bass");
      await panel.getByText("Save as", { exact: true }).click();
      await panel.getByLabel("Preset name").fill("Test EQ");
      await panel.getByLabel("Preset name").press("Enter");
      await panel.locator(".eq-output select").selectOption("post");
      await power.click();
      await power.click();
      await page.keyboard.press("Escape");
      assert.equal(await page.evaluate(() => window.__originalAudio.media.muted), true);
      await page.keyboard.press("m");
      await page.waitForFunction(() => !window.__originalAudio.media.muted);
    }
    const checks = [];
    for (const id of ["ocean", "rain", "earth", "wave"]) {
      await page.locator(".effect-control").click();
      assert.equal(await page.locator(".effect-choice").count(), 9); // includes Prism
      const previewCount = await page.locator('.effect-built-in-preview[src]').count();
      assert.ok(previewCount <= 2, "shared preview decoder budget");
      await page.locator(`.effect-choice:has(.effect-thumbnail.${id})`).click();
      const state = await snapshot();
      assert.equal(state.sameSource, true); assert.equal(state.loads, initial.loads);
      assert.equal(state.paused, false); assert.equal(state.volume, initial.volume);
      assert.ok(state.position >= initial.position);
      checks.push({ theme: id, sourcePreserved: true, playing: true, volume: state.volume, loads: state.loads, previewWithinBudget: true });
    }
    const progress = page.locator(".progress-wrap"); const rect = await progress.boundingBox();
    await progress.click({ position: { x: rect.width / 2, y: rect.height / 2 } });
    const seeked = await snapshot(); assert.ok(seeked.position > 29 && seeked.position < 32);
    await page.locator(".play-button").click();
    const paused = await snapshot(); assert.equal(paused.paused, true);
    await page.locator(".effect-control").click();
    await page.locator(".effect-choice:has(.effect-thumbnail.spectrum)").click();
    const final = await snapshot();
    assert.equal(final.paused, true); assert.equal(final.sameSource, true); assert.equal(final.loads, initial.loads);
    assert.ok(Math.abs(final.position - paused.position) < .01);
    await page.locator(".top-actions").getByRole("button", { name: "Queue", exact: true }).click();
    assert.equal(await page.locator(".queue-item").count(), 1);
    const preferences = await page.evaluate(async () => {
      const db = await new Promise(resolve => { const q = indexedDB.open("nanomusic", 1); q.onsuccess = () => resolve(q.result); });
      const read = key => new Promise(resolve => { const q = db.transaction("preferences").objectStore("preferences").get(key); q.onsuccess = () => resolve(q.result); });
      const result = { theme: await read("theme"), visualMode: await read("visualMode") }; db.close(); return result;
    });
    assert.deepEqual(preferences, { theme: "spectrum", visualMode: "spectrum" });
    if (exerciseEq) {
      await page.reload();
      await page.waitForSelector('input[accept="audio/*"]', { state: "attached" });
      await page.locator('input[accept="audio/*"]').setInputFiles({ name: "Restore.wav", mimeType: "audio/wav", buffer: pcm });
      await page.locator(".eq-launch").click();
      const panel = page.locator(".eq-editor");
      assert.equal(await panel.locator(".eq-tools option:checked").innerText(), "Test EQ");
      assert.equal(await panel.getByRole("switch").getAttribute("aria-checked"), "true");
      assert.equal(await panel.locator(".eq-output select").inputValue(), "post");
      await panel.getByText("Reset", { exact: true }).click();
      assert.equal(await panel.getByRole("switch").getAttribute("aria-checked"), "false");
      assert.equal(await panel.locator(".eq-tools select").inputValue(), "flat");
      console.log("EQ: mute, preset, drag, undo, save, post analysis, bypass, restore and reset passed");
    }
    assert.deepEqual(exceptions, []);
    results.push({ phase, checks, seek: true, pausedSwitch: true, queueCount: 1, preferences, exceptions });
    console.log(`${phase}: upload, play, four switches, seek, pause, paused switch, queue and legacy persistence passed`);
    await page.close();
  }
  assert.deepEqual({ ...results[0], phase: "same" }, { ...results[1], phase: "same" });
} finally {
  await writeFile(value("--output"), JSON.stringify({ browser: browser.version(), results }, null, 2) + "\n");
  await browser.close();
}
