import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("Scene diagnostics require an explicit flag in a Vite build", () => {
  const envDir = mkdtempSync(path.join(os.tmpdir(), "nanomusic-scene-env-"));
  try {
    writeFileSync(path.join(envDir, ".env"), "VITE_NANOMUSIC_SCENE_DIAGNOSTICS=1\n");
    const resolve = (command: "build" | "serve", flag?: string) => {
      const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "development" };
      delete env.VITE_NANOMUSIC_SCENE_DIAGNOSTICS;
      if (flag) env.VITE_NANOMUSIC_SCENE_DIAGNOSTICS = flag;
      return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "--eval", `
        import { resolveConfig } from "vite";
        const [command, envDir] = process.argv.slice(1);
        const config = await resolveConfig({ envDir }, command);
        console.log(JSON.stringify({
          dotenv: config.env.VITE_NANOMUSIC_SCENE_DIAGNOSTICS,
          diagnostics: config.define.__NANOMUSIC_SCENE_DIAGNOSTICS__,
        }));
      `, command, envDir], { env, encoding: "utf8", timeout: 10000 }));
    };
    assert.deepEqual(resolve("build"), { dotenv: "1", diagnostics: "false" });
    assert.equal(resolve("build", "1").diagnostics, "true");
    assert.equal(resolve("serve").diagnostics, "true");
  } finally {
    rmSync(envDir, { recursive: true, force: true });
  }
});
