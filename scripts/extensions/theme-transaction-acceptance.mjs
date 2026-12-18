import { activate } from "./acceptance-support.mjs";
// Format 2 deterministic process death, actual SQLite WAL and production IPC boundary.
// Frozen format 1 examples are copied and explicitly converted only in temporary fixtures.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, cp, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  RepositoryClient,
  install,
  approve,
  grant,
  sleep,
} from "./acceptance-support.mjs";
const option = (name) => process.argv[process.argv.indexOf(name) + 1];
const output = option("--output");
if (!process.argv.includes("--output") || !path.isAbsolute(output))
  throw Error("--output absolute directory required");
await mkdir(output, { recursive: true });
const root = await mkdtemp(
    path.join(os.tmpdir(), "nanomusic-p4-transactions-"),
  ),
  results = [];
const id = "dev.nanomusic.examples.skin-minimal";
const variants = [];
for (let i = 1; i <= 3; i++) {
  const dir = path.join(root, `中文 主题与配置 版本 ${i}`);
  await cp("examples/themes/skin-minimal", dir, { recursive: true });
  const file = path.join(dir, "manifest.json"),
    m = JSON.parse(await readFile(file, "utf8"));
  m.schemaVersion = 2;
  m.themeFormatVersion = 2;
  m.version = `2.0.${i}`;
  m.contributions.effects = [{ id: "glow", name: {en: "Glow"}, file: "effect.json" }];
  await cp("examples/themes/coexistence-minimal/effect.json", path.join(dir, "effect.json"));
  await writeFile(
    path.join(dir, "skin.json"),
    JSON.stringify({
      formatVersion: 2,
      controls: { play: { foreground: "#FFFFFF", background: "#5B36A8" } },
    }),
  );
  await writeFile(file, JSON.stringify(m));
  variants.push(dir);
}
try {
  for (const phase of [
    "staged",
    "install-files",
    "migration-copy",
    "candidate-saved",
    "playback-open",
    "before-version-commit",
    "after-version-commit",
    "cleanup",
  ]) {
    const dir = path.join(root, phase);
    await mkdir(dir);
    const database = path.join(dir, "state.sqlite"),
      checkpoint = path.join(dir, "checkpoint");
    let client = new RepositoryClient(database),
      digests = [];
    try {
      digests.push(await install(client, variants[0]));
      await approve(client, id, digests[0]);
      await grant(client, id, digests[0], { accent: "#abcdef" });
      if (phase === "cleanup") {
        digests.push(await install(client, variants[1]));
        await approve(client, id, digests[1]);
        await grant(client, id, digests[1], { accent: "#abcdef" });
      }
      const source = phase === "cleanup" ? variants[2] : variants[1];
      if (!["staged", "install-files"].includes(phase))
        digests.push(await install(client, source));
      if (
        ![
          "staged",
          "install-files",
          "migration-copy",
          "candidate-saved",
        ].includes(phase)
      )
        await grant(client, id, digests.at(-1), { accent: "#fedcba" });
      await client.command("select", { desired: {
        schemaVersion: 2, skin: null, lyrics: null, preset: null,
        effect: { packageId: id, kind: "effect", id: "glow" },
        enabled: { skin: true, lyrics: true, effect: true },
      } });
      const before = await client.request({ op: "snapshot" });
      await client.close();
      client = new RepositoryClient(database, {
        NANOMUSIC_THEME_TEST_CRASH_AT: phase,
        NANOMUSIC_THEME_TEST_CHECKPOINT: checkpoint,
      });
      await client.request({ op: "snapshot" });
      let trigger;
      if (phase === "staged")
        trigger = client.request({ op: "inspect", path: source });
      else if (phase === "install-files") {
        const stage = await client.request({ op: "inspect", path: source });
        trigger = client.command("install", { ticket: stage.ticket });
      } else if (["migration-copy", "candidate-saved"].includes(phase))
        trigger = client.command("configure", {
          id,
          digest: digests.at(-1),
          grants: ["settings.own"],
          settings: { accent: "#fedcba" },
        });
      else if (phase === "playback-open")
        trigger = client.command("openPlayback", { id, digest: digests[0], slot: "effect" });
      else trigger = activate(client, id, digests.at(-1));
      const interrupted = trigger.catch((e) => e.message);
      const deadline = Date.now() + 15000;
      while (true) {
        try {
          assert.equal(await readFile(checkpoint, "utf8"), phase);
          break;
        } catch (e) {
          if (Date.now() > deadline)
            throw Error(`Checkpoint not reached ${phase}: ${client.log}`);
          await sleep(25);
        }
      }
      await client.kill();
      await interrupted;
      client = new RepositoryClient(database);
      const recovered = await client.request({ op: "snapshot" }),
        entry = recovered.state.packages[0];
      const committed = ["after-version-commit", "cleanup"].includes(phase),
        expected = committed
          ? digests.at(-1)
          : before.state.packages[0].current;
      assert.equal(entry.current, expected);
      assert.equal(
        entry.versions.find((v) => v.digest === expected).settings.accent,
        committed ? "#fedcba" : "#abcdef",
      );
      assert.equal(
        recovered.state.safeMode,
        phase === "playback-open",
      );
      assert.equal(recovered.runtime.instances, 0);
      for (const v of entry.versions)
        assert.ok(
          recovered.reports[v.digest],
          "all live pointers have full package report",
        );
      if (phase === "install-files")
        assert.deepEqual(entry.versions, before.state.packages[0].versions);
      if (phase === "migration-copy")
        assert.equal(
          entry.versions.find((v) => v.digest === digests.at(-1)).settings
            .accent,
          before.state.packages[0].versions.find(
            (v) => v.digest === digests.at(-1),
          ).settings.accent,
        );
      if (phase === "candidate-saved")
        assert.equal(
          entry.versions.find((v) => v.digest === digests.at(-1)).settings
            .accent,
          "#fedcba",
        );
      if (recovered.state.safeMode)
        await client.command("safe", { enabled: false });
      const live = await client.command("openPlayback", {
        id,
        digest: expected,
        slot: "effect",
      });
      await client.request({ op: "playbackResult", outcome: "closed", instance: live.instance });
      results.push({
        phase,
        passed: true,
        restored: committed
          ? "complete-new-version-and-config"
          : "complete-old-version-and-config",
        safeMode: recovered.state.safeMode,
        allPointersComplete: true,
      });
      console.log(`PASS crash at ${phase}`);
    } finally {
      await client.close();
    }
  }
  await writeFile(
    path.join(output, "transactions.json"),
    JSON.stringify(
      {
        platform: process.platform,
        mechanism:
          "feature-gated developer observer + SIGKILL/TerminateProcess + real SQLite WAL",
        results,
      },
      null,
      2,
    ),
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
