// Real packaged frontend and SQLite repository. Only the desktop transport,
// media library and platform are simulated. No format 2 test entry is loaded.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { prepareVisuals, verifyVisuals } from "./host-visual-regression.mjs";
import { RepositoryClient } from "./acceptance-support.mjs";

export async function verifyHostPlayback(page, origin, tool, sdk, start, continuity, themes) {
  assert.ok(sdk, "Pass --sdk <plugin_sdk>");
  const root = await mkdtemp(path.join(os.tmpdir(), "nano-host-"));
  const archive = path.join(root, "harbor.nmplugin");
  const database = path.join(root, "host.sqlite");
  const client = new RepositoryClient(database, {}, path.resolve(tool));
  const reads = new Set(["snapshot", "sourceSnapshot", "capabilities", "interfaceImage"]);
  const unexpected = [];
  try {
    execFileSync(path.resolve(sdk), ["plugin-pack", "examples/plugins/harbor", archive]);
    await page.exposeFunction("__qaHostRead", request => {
      if (!reads.has(request.op)) {
        unexpected.push(request.op);
        throw Error("Unexpected host operation " + request.op);
      }
      return client.request(request);
    });
    await prepareVisuals(page);
    await page.goto(origin);
    await page.waitForFunction(() => window.__qaRequests.some(r => r.op === "snapshot"));
    let previous = await start(page);
    const stage = await client.request({ op: "inspect", path: archive });
    const id = stage.report.plugin.id;
    const desired = {
      schemaVersion: 2, skin: { kind: "skin", packageId: id, id: "harbor" },
      effect: null, lyrics: null, enabled: { skin: true, effect: true, lyrics: true }, preset: null,
    };
    const publish = async (op, args = {}) => {
      let snapshot;
      if (op === "quarantine") {
        // Corrupt only this throwaway database, then let the native snapshot
        // path discover the bad file and revoke the active theme itself.
        const db = new DatabaseSync(database);
        try {
          const result = db.prepare("UPDATE files SET body=x'00' WHERE digest=? AND path='manifest.json'")
            .run(stage.report.digest);
          assert.equal(result.changes, 1);
        } finally {
          db.close();
        }
        snapshot = await client.request({ op: "snapshot" });
        assert.equal(snapshot.state.packages[0].quarantined, true);
        assert.equal(snapshot.state.packages[0].enabled, false);
      } else if (op === "repair") {
        const repair = await client.request({ op: "inspect", path: archive });
        assert.equal(repair.repair, true);
        snapshot = await client.command("install", { ticket: repair.ticket });
        assert.equal(snapshot.state.packages[0].quarantined, false);
        assert.equal(snapshot.state.packages[0].enabled, false);
      } else {
        snapshot = await client.command(op, args);
      }
      assert.equal(snapshot.runtime.staging, 0);
      assert.ok(!snapshot.state.recovery, "Interface themes must not arm playback recovery");
      if (op === "safe") assert.deepEqual(snapshot.state.desired, desired);
      await page.evaluate(snapshot => window.__qaPublishHost(snapshot), snapshot);
    };
    for (const [op, args, themed] of [
      ["install", { ticket: stage.ticket }, false],
      ["toggle", { id, enabled: true }, false],
      ["select", { desired }, true],
      ["safe", { enabled: true }, false],
      ["safe", { enabled: false }, true],
      ["quarantine", {}, false],
      ["repair", {}, false],
      ["toggle", { id, enabled: true }, false],
      ["select", { desired }, true],
      ["toggle", { id, enabled: false }, false],
      ["remove", { id, keepSettings: false }, false],
    ]) {
      await publish(op, args);
      await page.waitForFunction(({ previous, themed }) => {
        const { sample, canvas } = window.__qaContinuity;
        const shell = document.querySelector(".player-page-layer")?.parentElement;
        return shell?.hasAttribute("data-interface-theme") === themed
          && sample.media.currentTime > previous.time
          && window.__qaPlaybackProbe.draws.get(canvas) > previous.frames;
      }, { previous, themed }, { timeout: 5000 });
      previous = await continuity(page, op);
      assert.equal(await page.locator("[data-plugin-effect],[data-plugin-lyrics],[data-theme-control]").count(), 0);
    }
    assert.equal(client.state.desired.skin, null);
    const button = page.locator(".player-page-layer .play-button");
    await button.focus();
    for (const paused of [true, false]) {
      await page.keyboard.press("Space");
      await page.waitForFunction(paused => window.__qaContinuity.sample.media.paused === paused, paused);
    }
    await continuity(page, "keyboard");
    const reinstall = await client.request({ op: "inspect", path: archive });
    await publish("install", { ticket: reinstall.ticket });
    await publish("toggle", { id, enabled: true });
    await publish("select", { desired });
    await page.locator("[data-interface-theme]").waitFor();
    await verifyVisuals(page, publish, desired, themes);
    await publish("toggle", { id, enabled: false });
    await page.locator("[data-interface-theme]").waitFor({ state: "detached" });
    await publish("remove", { id, keepSettings: false });
    assert.equal(client.state.desired.skin, null);
    assert.deepEqual(unexpected, []);
  } finally {
    await client.close();
    await rm(root, { recursive: true, force: true });
  }
}
