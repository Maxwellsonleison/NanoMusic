import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
const read = (p: string) => readFileSync(p, "utf8");
test("each registered native command has an explicit app ACL; no remote or visual window permissions", () => {
  const handlers = read("src-tauri/src/lib.rs")
    .split("tauri::generate_handler![")[1]
    .split("])")[0]
    .split("\n")
    .filter((l) => l.includes("::") && !l.includes("#["))
    .map((l) => l.trim().replace(/,$/, "").split("::").at(-1)!)
    .sort();
  const commands = [
    ...read("src-tauri/app_commands.rs").matchAll(/"([a-z_]+)"/g),
  ]
    .map((m) => m[1])
    .sort();
  assert.deepEqual(commands, handlers);
  assert.match(
    read("src-tauri/build.rs"),
    /AppManifest::new\(\).commands\(APP_COMMANDS\)/,
  );
  const capabilities = readdirSync("src-tauri/capabilities").map((file) =>
    JSON.parse(read("src-tauri/capabilities/" + file)),
  );
  for (const cap of capabilities) {
    assert.equal(cap.remote, undefined);
    assert.ok(
      cap.windows.every((w: string) => ["main", "mac-settings"].includes(w)),
    );
  }
  const main = capabilities.find((c) => c.identifier === "default");
  assert.deepEqual(main.windows, ["main"]);
  assert.ok(main.permissions.includes("trusted-main-commands"));
  const permissions = read("src-tauri/permissions/trusted-windows.toml");
  const allow = permissions.split("commands.allow = [")[1].split("]")[0];
  assert.deepEqual(
    [...allow.matchAll(/"([a-z_]+)"/g)].map((match) => match[1]).sort(),
    commands.filter(command => command !== "android_media"),
  );
  assert.match(read("src-tauri/permissions/android.toml"), /"android_media"/);
  assert.deepEqual(capabilities.find(c => c.identifier === "android-m0").platforms, ["android"]);
  const settings = permissions.split(
    'identifier = "trusted-settings-commands"',
  )[1];
  assert.doesNotMatch(
    settings,
    /theme_repository|open_web_visual_session|write_acceptance_artifact|list_library/,
  );
  assert.doesNotMatch(
    read("src/App.tsx"),
    /DeclarativeThemePreview|theme-tool|inspect_package|\.nmtheme/,
  );
});

test("theme CLI is a separately enabled development feature", () => {
  const cargo = read("src-tauri/Cargo.toml");
  assert.match(
    cargo,
    /name = "theme_tool"\s+path = "src\/bin\/theme_tool.rs"\s+required-features = \["theme-tools"\]/,
  );
  assert.match(cargo, /default = \["dev-tools"\]/);
});
