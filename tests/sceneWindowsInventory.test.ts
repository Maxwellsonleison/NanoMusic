import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { discoverSceneProjects } from "../scripts/sceneWindowsInventory.mjs";

test("Windows Scene inventory retains templates, unpacked and broken Scene entries without counting Video/Web", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "nanomusic-scene-inventory-"));
  try {
    for (const [id, type, entry, files] of [
      ["1", "Scene", "scene.json", ["scene.pkg"]],
      ["2", "scene", "gifscene.json", ["gifscene.pkg"]],
      ["3", "scene", "custom.json", ["custom.json"]],
      ["4", "scene", "missing.json", []],
      ["5", "video", "video.mp4", ["scene.pkg"]],
      ["6", "web", "index.html", []],
    ] as const) {
      const directory = path.join(root, id);
      await mkdir(directory);
      await writeFile(path.join(directory, "project.json"), JSON.stringify({ type, file: entry }));
      for (const file of files) await writeFile(path.join(directory, file), "fixture");
    }
    await mkdir(path.join(root, "without-metadata"));
    const scenes = await discoverSceneProjects(root);
    assert.deepEqual(scenes.map(scene => [scene.id, scene.entryFile]), [
      ["1", "scene.json"], ["2", "gifscene.json"], ["3", "custom.json"], ["4", "missing.json"],
    ]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
