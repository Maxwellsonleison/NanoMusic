import { spawnSync } from "node:child_process";
import { globSync } from "node:fs";

const files = globSync("tests/extensions/*.test.ts").sort();
if (files.length === 0) {
  console.error("No legacy extension tests found in tests/extensions.");
  process.exit(1);
}

const result = spawnSync(process.execPath, ["--experimental-strip-types", "--test", ...files], {
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
