import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
const [port, exe, profile, pid, mode, modules] = process.argv.slice(2);
const require = createRequire(path.join(modules, "package.json"));
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
const { ToolListChangedNotificationSchema } = require("@modelcontextprotocol/sdk/types.js");
const { chromium } = require("playwright-core");
assert.equal(process.env.NM_P5_SESSION, path.basename(profile));
assert.ok(["Functional", "Recovery", "Soak", "Sample", "Boundary"].includes(mode));
const boundary = mode === "Boundary";
const duration = boundary ? 3 : 35;
const browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
const page = browser.contexts()[0].pages()[0];
page.setDefaultTimeout(8000);
page.on("pageerror", (err) => console.log("page error", err.message.slice(0, 250)));
page.on("console", (msg) => {
  if (msg.type() === "error") console.log("console", msg.text().slice(0, 180));
});
const client = new Client({ name: "nm-qa", version: "1.0" });
let changes = 0;
client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
  changes++;
});
const transport = new StdioClientTransport({ command: exe, args: ["--nanomusic-mcp"], stderr: "pipe" });
const tools = async (client1 = client) => (await client1.listTools()).tools.map((t) => t.name);
const call = async (name, args = {}, expect, client1 = client) => {
  if (args.operationKey) await wait(540);
  const reply = await client1.callTool({ name, arguments: args });
  const r = reply.structuredContent;
  console.log(name, r.status, r.error?.code ?? "");
  assert.ok(!JSON.stringify(r).includes("Users"), "unredacted");
  if (expect) {
    assert.equal(r.error?.code ?? r.status, expect);
    return r;
  }
  assert.equal(r.status, "succeeded", JSON.stringify(r));
  return r.data;
};
const write = (name, args = {}, expect) => call(name, { operationKey: randomUUID(), ...args }, expect);
const mcp = page.locator(".nm-mcp");
const btn = (re, locator = mcp) => locator.getByRole("button", { name: re }).first().click();
try {
  await page.waitForSelector(".app-nav");
  const identifier = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("plugin:app|identifier"));
  console.log(identifier);
  assert.equal(identifier, "com.nanomusic.mcp.p5runner");
  {
    const media = path.resolve(profile, "../silence");
    mkdirSync(media);
    // Silent 16-bit mono PCM. No user media or external files.
    const bytes = duration * 44100 * 2,
      wav = Buffer.alloc(44 + bytes);
    wav.write("RIFF");
    wav.writeUInt32LE(36 + bytes, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(44100, 24);
    wav.writeUInt32LE(88200, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(bytes, 40);
    for (const n of [1, 2]) writeFileSync(path.join(media, "MCP QA " + n + ".wav"), wav);
    const title = "MCP QA folder";
    const pick = promisify(execFile)(
      "powershell.exe",
      [
        "-NoProfile",
        "-File",
        path.resolve("scripts/windows-native-window.ps1"),
        "-Action",
        "choose-folder",
        "-Directory",
        media,
        "-DialogTitle",
        title,
        "-ExpectedPid",
        pid,
        "-WindowTitle",
        "NanoMusic MCP Preview",
      ],
      { windowsHide: true, timeout: 16000 },
    );
    const [chosen] = await Promise.all([
      page.evaluate(
        (title) =>
          window.__TAURI_INTERNALS__.invoke("plugin:dialog|open", {
            options: { directory: true, multiple: false, title },
          }),
        title,
      ),
      pick,
    ]);
    assert.equal(chosen, media);
    const scanned = await page.evaluate(
      (directory) => window.__TAURI_INTERNALS__.invoke("scan_media_directory", { directory }),
      media,
    );
    assert.equal(scanned.length, 2);
    await page.reload();
    await page.waitForSelector(".app-nav");
    await wait(600);
  }
  await page.locator(".app-nav button").last().click();
  await btn(/开启 MCP|Enable MCP/);
  await btn(/允许配对|Allow pairing/);
  await client.connect(transport);
  assert.deepEqual(await tools(), ["get_connection_status"]);
  const pending = await call("get_connection_status");
  assert.equal(pending.connected, true);
  assert.equal(pending.authorized, false);
  await call("get_playback_state", {}, "PERMISSION_DENIED");
  const check = mcp.locator("input[type=checkbox]");
  await check.first().waitFor();
  for (const item of await check.all()) await item.check();
  await btn(/授权连接|Authorize/);
  await wait(300);
  const full = await tools();
  console.log("tools", full.length, changes);
  assert.equal(full.length, 31);
  assert.equal(await check.count(), 11);
  assert.ok(full.every((n) => !n.includes("plugin")));
  for (const name of [
    "list_plugins",
    "enable_plugin",
    "disable_plugin",
    "request_install_plugin",
    "request_uninstall_plugin",
    "request_update_plugin",
  ]) {
    await assert.rejects(client.callTool({ name, arguments: {} }), (e) => e.code === -32602);
  }
  console.log("6 obsolete calls rejected");
  assert.ok(changes > 0);
  const online = await call("get_connection_status");
  assert.equal(online.limits.maxInFlight, 8);
  assert.equal(online.limits.confirmationMs, 120000);
  assert.equal(online.limits.readsPerSecond, 10);
  console.log("LIMITS OK");

  if (mode === "Functional") {
    const old = await call("get_playback_state");
    const rawConfig = JSON.parse(await mcp.locator("textarea").inputValue());
    assert.equal(rawConfig.mcpServers.nanomusic.command.toLowerCase(), path.resolve(exe).toLowerCase());
    assert.deepEqual(rawConfig.mcpServers.nanomusic.args, ["--nanomusic-mcp"]);
    const key = randomUUID();
    await write("set_muted", { muted: true });
    await write("set_volume", { percent: 17, operationKey: key });
    await write("set_volume", { percent: 17, operationKey: key });
    await write("set_volume", { percent: 20, operationKey: key }, "KEY_CONFLICT");
    const once = await call("get_operation", { operationKey: key }, "succeeded");
    await wait(140);
    const again = await call("get_operation", { operationId: once.operationId }, "succeeded");
    assert.equal(once.observedAt, again.observedAt);
    assert.notEqual(once.respondedAt, again.respondedAt);
    console.log("STABLE RECEIPTS OK");
    const state = await call("get_playback_state");
    assert.equal(state.volume, 17);
    assert.equal(state.muted, true);
    await write("set_repeat_mode", { mode: "all" });
    const effects = await call("list_effects");
    assert.ok(effects.items.length);
    assert.equal(effects.displayedEffectId, null);
    assert.equal(effects.reason, "PLAYER_HIDDEN");
    await write("set_effect", { effectId: effects.items.at(-1).effectId });
    await write("set_effect", { mode: "auto" });
    const themes = await call("list_themes");
    await write("set_theme", { themeId: themes.items[0].themeId, expectedRevision: themes.revision });
    const tracks = await call("search_tracks", { query: "MCP QA" });
    console.log("tracks", tracks.items.length);
    const [a, b] = tracks.items;
    const other = new Client({ name: "nm-qa-2", version: "1.0" });
    try {
      await btn(/允许配对|Allow pairing/);
      await other.connect(
        new StdioClientTransport({ command: exe, args: ["--nanomusic-mcp", "--wait-for-pairing"], stderr: "pipe" }),
      );
      const first = tools(other);
      await other.ping();
      await call("pause", { operationKey: randomUUID() }, "PERMISSION_DENIED", other);
      const pending = mcp.locator("fieldset").nth(1);
      await pending.locator('[value="library.read"]').check();
      await pending.locator('[value="playback.read"]').check();
      await btn(/授权连接|Authorize/, pending);
      await wait(250);
      const initial = await first;
      assert.ok(
        initial.includes("get_playback_state") && initial.includes("search_tracks") && !initial.includes("pause"),
      );
      const otherResults = await call("search_tracks", { query: "MCP QA" }, undefined, other);
      assert.notEqual(otherResults.items[0].trackId, a.trackId);
      await call("pause", { operationKey: randomUUID() }, "PERMISSION_DENIED", other);
      await write("play_track", { trackId: otherResults.items[0].trackId }, "NOT_FOUND");
      await write("play_track", { trackId: a.trackId });
      await wait(300);
      assert.ok((await call("get_playback_state", {}, undefined, other)).playing);
      await page.locator(".mini-play-toggle").click();
      await wait(300);
      assert.equal((await call("get_playback_state", {}, undefined, other)).playing, false);
      await write("resume");
    } finally {
      await other.close();
    }
    const title = "MCP QA " + randomUUID().slice(0, 8);
    const list = await write("create_playlist", { title, ...(a && { trackIds: [a.trackId] }) });
    const playlistId = list.playlistId;
    let latest = await write("update_playlist", {
      playlistId,
      title: title + " test",
      expectedRevision: list.revision,
    });
    await write(
      "update_playlist",
      { playlistId, title: "stale", expectedRevision: list.revision },
      "REVISION_CONFLICT",
    );
    if (a && b) {
      await write("set_favorite", { trackId: a.trackId, favorite: true });
      assert.ok((await call("get_favorites")).items.length);
      latest = await write("add_to_playlist", {
        playlistId,
        expectedRevision: latest.revision,
        trackIds: [b.trackId, b.trackId],
      });
      assert.equal(latest.skipped, 1);
      latest = await write("move_playlist_track", {
        playlistId,
        expectedRevision: latest.revision,
        trackId: b.trackId,
        beforeTrackId: a.trackId,
      });
      assert.equal((await call("get_playlist_tracks", { playlistId })).items[0].trackId, b.trackId);
      await write("play_playlist", { playlistId, expectedRevision: latest.revision });
      await wait(400);
      const playing = await call("get_playback_state");
      console.log("playing", playing.phase, playing.positionMs, playing.durationMs);
      assert.ok(playing.playing);
      assert.equal((await call("get_queue")).items.length, 2);
      await page.locator(".mini-controls button").last().click();
      await wait(500);
      const manual = await call("get_playback_state");
      assert.notEqual(manual.current.title, playing.current.title);
      await write("seek", { expectedRevision: playing.revision, positionMs: 1200 }, "REVISION_CONFLICT");
      await write("seek", { expectedRevision: manual.revision, positionMs: 1200 });
      await write("pause");
      await write("resume");
      const advance = { operationKey: randomUUID(), expectedRevision: (await call("get_playback_state")).revision };
      const next = await call("next_track", advance, "succeeded");
      const repeat = await call("next_track", advance, "succeeded");
      assert.equal(repeat.operationId, next.operationId);
      assert.equal(repeat.observedAt, next.observedAt);
      await write("previous_track", { expectedRevision: (await call("get_playback_state")).revision });
      await write("pause");
      const queue = await call("get_queue");
      const remove = queue.items.find((t) => !t.current);
      await write("remove_queue_items", { expectedRevision: queue.revision, itemIds: [remove.itemId] });
      await write("enqueue_tracks", {
        expectedRevision: (await call("get_queue")).revision,
        trackIds: [remove.trackId],
        placement: "end",
      });
      latest = await write("remove_from_playlist", {
        playlistId,
        expectedRevision: latest.revision,
        trackIds: [b.trackId],
      });
    }
    for (const accept of [false, true]) {
      const pending = await write(
        "delete_playlist",
        { playlistId, expectedRevision: latest.revision },
        "pending_confirmation",
      );
      assert.ok(Date.parse(pending.confirmationDeadline) - Date.parse(pending.submittedAt) === 120000);
      assert.equal(pending.pollAfterMs, 1000);
      await btn(accept ? /确认操作|Confirm/ : /拒绝|Decline/, page.locator(".nm-mcp-review"));
      await wait(250);
      const result = await call(
        "get_operation",
        { operationId: pending.operationId },
        accept ? "succeeded" : "USER_DECLINED",
      );
      if (!accept) assert.ok(result.error.recovery && result.error.message);
    }
    assert.ok(!(await call("list_playlists")).items.some((p) => p.playlistId === playlistId));
    await mcp.locator('[value="playback.control"]').uncheck();
    await btn(/缩小权限|Reduce access/);
    await wait(240);
    assert.ok(!(await tools()).includes("pause"));
    await btn(/^断开$|^Disconnect$/);
    await wait(250);
    assert.deepEqual(await tools(), ["get_connection_status"]);
    await btn(/关闭并断开|Turn off/);
    const toggle = page.locator(".mini-play-toggle");
    await toggle.click();
    await page.locator('.mini-play-toggle[aria-label="暂停"],.mini-play-toggle[aria-label="Pause"]').waitFor();
    await page.locator(".app-nav button").nth(-2).click();
    await page.locator(".plugin-menu-panel").waitFor();
    await toggle.click();
    await page.locator(".app-nav button").last().click();
    console.log("MANUAL PLAYBACK AND PLUGIN UI PASS");
    await btn(/开启 MCP|Enable MCP/);
    await btn(/允许配对|Allow pairing/);
    await call("get_connection_status");
    await mcp.locator('[value="playback.read"]').check();
    await btn(/授权连接|Authorize/);
    await wait(300);
    assert.equal((await tools()).length, 3);
    await page.reload();
    await page.waitForSelector(".app-nav");
    await wait(450);
    assert.deepEqual(await tools(), ["get_connection_status"]);
    assert.equal((await call("get_connection_status")).connected, false);
    console.log("RELOAD CLEARS GRANT");
    console.log("PASS", changes);
  } else if (mode === "Recovery") {
    for (const cancel of [true, false]) {
      await btn(/允许配对|Allow pairing/);
      const waiting = new Client({ name: "nm-wait", version: "1.0" });
      try {
        await waiting.connect(
          new StdioClientTransport({ command: exe, args: ["--nanomusic-mcp", "--wait-for-pairing"], stderr: "pipe" }),
        );
        const abort = new AbortController();
        const begin = performance.now();
        const response = waiting.listTools({}, { signal: abort.signal, timeout: 52000 });
        await waiting.ping();
        if (cancel) {
          const cancelled = assert.rejects(response, /abort/i);
          abort.abort();
          await cancelled;
          assert.deepEqual(await tools(waiting), ["get_connection_status"]);
        } else {
          assert.deepEqual(
            (await response).tools.map((item) => item.name),
            ["get_connection_status"],
          );
          assert.ok(performance.now() - begin >= 44950);
        }
        console.log(cancel ? "DISCOVERY CANCELLED" : "DISCOVERY TIMEOUT");
      } finally {
        await waiting.close();
      }
    }
    await mcp
      .locator("details")
      .filter({ has: mcp.page().locator("pre") })
      .locator("summary")
      .click();
    assert.ok((await mcp.locator("pre").innerText()).includes("grant"));
    await btn(/清空记录|^Clear$/);
    assert.equal(await mcp.locator("pre").count(), 0);
    console.log("CLEARED AUDIT");
    await page.evaluate(() => {
      const original = window.fetch;
      window.probe = { writes: 0, failures: 0, reads: 0, blocked: true };
      window.fetch = async (resource, ...args) => {
        const p = window.probe;
        const cmd = String(resource).split("/").at(-1);
        if (cmd === "list_playlists" && p.writes) {
          p.reads++;
          if (p.blocked) {
            p.failures++;
            return new Response('"QA transient list read"', {
              headers: { "Content-Type": "application/json", "Tauri-Response": "error" },
            });
          }
        }
        const result = await original.call(window, resource, ...args);
        if (cmd === "automation_playlist") p.writes++;
        return result;
      };
    });
    const title = "MCP QA Test";
    const created = await write("create_playlist", { title });
    console.log(await page.evaluate(() => window.probe));
    assert.equal(created.refreshPending, true);
    await wait(850);
    const st = await page.evaluate(() => {
      window.probe.blocked = false;
      return window.probe;
    });
    assert.equal(st.writes, 1);
    assert.ok(st.failures >= 2);
    await page.locator(".app-nav button").first().click();
    await page.getByText(title, { exact: true }).first().waitFor({ timeout: 5000 });
    const recovered = await page.evaluate(() => window.probe);
    console.log("UI RECOVERY", recovered);
    assert.equal(recovered.writes, 1);
    assert.equal((await call("list_playlists")).items.filter((i) => i.title === title).length, 1);
    await page.locator(".app-nav button").last().click();
    const reduce = page
      .locator("label.setting-row")
      .filter({ hasText: /减少动态效果|Reduce motion/ })
      .locator("input.setting-toggle")
      .first();
    await reduce.check();
    const tracks = await call("search_tracks", { query: "MCP QA" });
    await write("play_track", { trackId: tracks.items[0].trackId });
    await wait(680);
    const effects = await call("list_effects");
    await page.locator(".mini-player").first().click();
    await wait(1600);
    const rendered = await call("list_effects");
    console.log("VISIBLE", rendered.reason, rendered.renderState, !!rendered.displayedEffectId);
    assert.equal(rendered.reason, "REDUCED_MOTION");
    assert.ok(rendered.displayedEffectId);

    const show = async (mode) => {
      assert.match(pid, /^\d+$/);
      const cmd =
        ". ./scripts/windows-native-window.ps1 -WindowTitle 'NanoMusic MCP Preview'; if ([NanoWindow]::WindowProcessId($window) -ne " +
        pid +
        "){throw 'Wrong test pid'};[NanoWindow]::ShowWindowAsync($window," +
        mode +
        ")";
      await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command", cmd], {
        windowsHide: true,
        timeout: 7000,
      });
      await wait(850);
    };
    await show(6);
    const minimized = await call("list_effects");
    console.log("MINIMIZED", minimized.reason, !!minimized.displayedEffectId);
    assert.equal(minimized.reason, "WINDOW_MINIMIZED");
    assert.equal(minimized.displayedEffectId, null);
    const state = await call("get_playback_state");
    await show(9);
    const restored = await call("list_effects");
    console.log("RESTORED", restored.reason, !!restored.displayedEffectId);
    assert.equal(restored.reason, "REDUCED_MOTION");
    assert.ok(restored.displayedEffectId);
    const after = await call("get_playback_state");
    assert.ok(after.playing && after.positionMs > state.positionMs);

    const target = { playlistId: created.playlistId, expectedRevision: created.revision };
    const req = await write("delete_playlist", target, "pending_confirmation");
    await page.locator(".nm-mcp-review").waitFor();
    await write("pause");
    await wait(120800);
    const end = await call("get_operation", { operationId: req.operationId }, "EXPIRED");
    assert.equal(end.status, "expired");
    assert.equal(await page.locator(".nm-mcp-review").count(), 0);
    assert.ok((await call("list_playlists")).items.some((i) => i.title === title));
    await write("delete_playlist", target, "pending_confirmation");
    await page.locator(".nm-mcp-review").waitFor();
    await client.close();
    await page.locator(".nm-mcp-review").waitFor({ state: "detached" });
    const saved = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("list_playlists"));
    assert.equal(saved.filter((i) => i.title === title).length, 1);
    assert.equal((await page.evaluate(() => window.probe)).writes, 1);
    console.log("EXPIRY AND LOST ADAPTER PASS");

    console.log("RECOVERY PASS");
  } else {
    const timeline = await page.context().newCDPSession(page);
    const prototype = (await timeline.send("Runtime.evaluate", { expression: "HTMLAudioElement.prototype" })).result
      .objectId;
    const audios = (await timeline.send("Runtime.queryObjects", { prototypeObjectId: prototype })).objects.objectId;
    async function readMedia() {
      const value = (
        await timeline.send("Runtime.callFunctionOn", {
          objectId: audios,
          returnByValue: true,
          functionDeclaration:
            "function(){return this.filter(a=>a.duration>0).map(a=>({position:a.currentTime,paused:a.paused,ended:a.ended,error:!!a.error,ready:a.readyState}))}",
        })
      ).result.value;
      return value?.find((a) => !a.paused) ?? value?.[0];
    }
    await write("set_repeat_mode", { mode: "all" });
    const songs = await call("search_tracks", { query: "MCP QA" });
    assert.equal(songs.items.length, 2);
    await write("play_track", { trackId: songs.items[0].trackId });
    await wait(700);
    const first = await readMedia();
    console.log("MEDIA", first);
    assert.ok(first && !first.paused && first.position > 0);
    await btn(/关闭并断开|Turn off/);
    await wait(500);
    const phaseSeconds = boundary ? 65 : mode === "Sample" ? 60 : 455;
    const switchEvery = boundary ? 19 : 5;
    let transition;
    const totals = [];
    const begin = performance.now();
    let last = first,
      lastMovement = performance.now(),
      interruptions = 0,
      maxStallMs = 0,
      wraps = 0,
      incidents = 0;
    const phase = async (test, seconds) => {
      const start = performance.now(),
        times = [];
      const count0 = interruptions;
      let loops = 0;
      console.log("START", test, Date.now());
      while (performance.now() - start < seconds * 1000) {
        const t = performance.now();
        if (test === "read" || test === "switch") {
          const state = (await client.callTool({ name: "get_playback_state", arguments: {} })).structuredContent;
          if (state.status !== "succeeded") throw Error(test + " state " + JSON.stringify(state.error));
          if (!state.data.playing) {
            incidents++;
            console.log("OBSERVATION", test, loops, state.data.phase, state.data.positionMs, last?.position);
            // A natural end can be followed by a short buffering interval.
            // Require evidence on both sides of the boundary, not just a later success.
            assert.ok(["buffering", "ended", "ready"].includes(state.data.phase));
            assert.ok(transition || last?.position >= duration - 1);
            transition ??= t;
          } else if (transition !== undefined) {
            console.log("RECOVERED", test, loops, t - transition, state.data.positionMs);
            assert.ok(t - transition < 1000 && state.data.positionMs < 1000);
            transition = undefined;
          }
          if (test === "switch" && loops % switchEvery === 0) {
            const select = (
              await client.callTool({
                name: "set_effect",
                arguments: {
                  operationKey: randomUUID(),
                  effectId: choices[(loops / switchEvery) % choices.length].effectId,
                },
              })
            ).structuredContent;
            if (select.status !== "succeeded" || !select.data?.selected)
              throw Error("effect switch failed " + JSON.stringify(select.error));
          }
          times.push(performance.now() - t);
        }
        const media = await readMedia();
        const now = performance.now();
        if (media?.error) throw Error("media error");
        if (media && last && media.position + 2 < last.position) wraps++;
        if (media && !media.paused && media.position !== last?.position) lastMovement = now;
        const stalled = now - lastMovement;
        maxStallMs = Math.max(maxStallMs, stalled);
        if (stalled > 2500) {
          interruptions++;
          lastMovement = now;
        }
        if (media) last = media;
        loops++;
        if (loops % 100 === 0) console.log("TICK", test, Math.round((now - start) / 1000), wraps, interruptions);
        await wait(Math.max(10, (boundary ? 135 : 500) - (performance.now() - t)));
      }
      times.sort((a, b) => a - b);
      const summary = {
        test,
        seconds: (performance.now() - start) / 1000,
        loops,
        interruptions: interruptions - count0,
        p95ms: times[Math.floor(times.length * 0.95)],
        maxMs: times.at(-1),
      };
      totals.push(summary);
      console.log("END", test, Date.now(), JSON.stringify(summary));
    };
    async function reconnect() {
      await btn(/允许配对|Allow pairing/);
      await wait(450);
      const status = await call("get_connection_status");
      assert.ok(status.connected);
      await check.first().waitFor();
      for (const item of await check.all()) await item.check();
      await btn(/授权连接|Authorize/);
      await wait(350);
      assert.equal((await tools()).length, 31);
    }
    if (!boundary) await phase("off", phaseSeconds);
    await btn(/开启 MCP|Enable MCP/);
    await reconnect();
    if (!boundary) {
      await phase("idle", phaseSeconds);
      await phase("read", phaseSeconds);
    }
    for (let i = 0; i < 3; i++) {
      await btn(/^断开$|^Disconnect$/);
      await wait(550);
      assert.deepEqual(await tools(), ["get_connection_status"]);
      await reconnect();
    }
    const choices = (await call("list_effects")).items.filter((e) => e.kind === "builtin").slice(0, 3);
    assert.ok(choices.length > 1);
    await page.locator(".mini-player").first().click();
    await wait(1500);
    const rendered = await call("list_effects");
    console.log("LAYER", rendered.reason, rendered.renderState, !!rendered.displayedEffectId);
    assert.equal(rendered.renderState, "ready");
    assert.ok(rendered.displayedEffectId);
    await phase("switch", phaseSeconds);
    await client.close();
    if (!boundary) await phase("disconnected", 60);
    console.log(
      "SOAK",
      JSON.stringify({
        totals,
        wraps,
        interruptions,
        maxStallMs,
        incidents,
        elapsed: (performance.now() - begin) / 1000,
      }),
    );

    assert.equal(interruptions, 0);
    assert.equal(transition, undefined);
    assert.ok(wraps >= (boundary ? 19 : mode === "Sample" ? 7 : 49));
    console.log("PASS", changes);
  }
} catch (e) {
  console.error(e.stack);
  process.exitCode = 1;
} finally {
  await client.close();
  await browser.close();
}
