// macOS WKWebView boundary test. Uses its own app identifier, fixture directory and output.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  rm,
  realpath,
  cp,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
if (process.platform !== "darwin")
  throw Error(
    "This runner currently covers macOS WKWebView; WebView2 needs its native runner.",
  );
const option = (name) => process.argv[process.argv.indexOf(name) + 1];
if (!process.argv.includes("--output") || !path.isAbsolute(option("--output")))
  throw Error("--output needs an absolute directory");
const output = option("--output");
await mkdir(output, { recursive: true });
const temp = await mkdtemp(path.join(tmpdir(), "nanomusic-p2-native-"));
const fixtures = path.join(temp, "fixtures");
const html = await readFile(
  "tests/extensions/fixtures/web-security.html",
  "utf8",
);
for (const name of ["one", "two"]) {
  await mkdir(path.join(fixtures, name), { recursive: true });
  await writeFile(path.join(fixtures, name, "index.html"), html);
  await writeFile(path.join(fixtures, name, "own.txt"), "OWN-" + name);
  await writeFile(
    path.join(fixtures, name, "project.json"),
    JSON.stringify({
      title: "Native " + name,
      type: "web",
      file: "index.html",
      general: { properties: {} },
    }),
  );
}
const media = "tests/extensions/fixtures/frozen-v1/video-spectrum/assets";
async function themeFixture(name, asset) {
  const directory = path.join(temp, name);
  await cp("examples/themes/coexistence-minimal", directory, { recursive: true });
  const assets = path.join(directory, "assets");
  await mkdir(assets);
  await cp(path.join(media, asset), path.join(assets, asset));
  const manifestPath = path.join(directory, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.id = `dev.nanomusic.security.${name}`;
  manifest.capabilities.required.push("assets.read-own");
  await writeFile(manifestPath, JSON.stringify(manifest));
  return directory;
}
const decoderFault = await themeFixture("decoder-failure", "loop.mp4");
process.env.VITE_THEME_TEST_BAD_PACKAGE = decoderFault;
process.env.VITE_THEME_TEST_PACKAGE = await themeFixture("native-theme", "poster.png");
process.env.VITE_THEME_TEST_STATIC_PACKAGE = path.resolve("examples/plugins/harbor");
process.env.VITE_THEME_TEST_FIXTURES = await realpath(fixtures);
const server = await createServer({
  server: { host: "127.0.0.1", port: 1435, strictPort: true, hmr: false },
});
await server.listen();
const config = path.join(temp, "tauri.security.conf.json");
await writeFile(
  config,
  JSON.stringify({
    identifier: `com.nanomusic.p2security.r${Date.now()}`,
    productName: "NanoMusic P2 Security",
    build: {
      beforeDevCommand: "",
      devUrl: "http://127.0.0.1:1435/scripts/extensions/native-security.html",
    },
  }),
);
const artifact = path.join(output, "theme-p2/native-security.json");
await rm(artifact, { force: true });
const child = spawn(
  process.execPath,
  [
    "node_modules/.bin/tauri",
    "dev",
    "--no-watch",
    "--no-dev-server",
    "--config",
    config,
  ],
  {
    detached: true,
    env: { ...process.env, NANOMUSIC_SCENE_ACCEPTANCE_OUTPUT: output },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let log = "";
child.stdout.on("data", (d) => (log += d));
child.stderr.on("data", (d) => (log += d));
try {
  let result;
  const start = Date.now();
  while (!result) {
    try {
      result = JSON.parse(await readFile(artifact, "utf8"));
    } catch {}
    if (Date.now() - start > 120000)
      throw Error("Native regression timed out. " + log.slice(-4000));
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(result.failure, undefined);
  assert.equal(result.localThemeTrial, true);
  assert.equal(result.decoderFaultRejected, true);
  assert.equal(result.lateResourceCancelled, true);
  assert.equal(result.invokeKeyCaptured, true);
  assert.equal(result.handshake, true);
  assert.equal(result.web.own.value, "OWN-one");
  assert.equal(result.web.cross.allowed, false);
  assert.equal(result.web.parent.allowed, false);
  assert.ok(result.web.audio > 0 && result.web.media > 0);
  for (const key of ["main", "themeManagement", "pluginDisable", "macSettings", "webSession"])
    assert.equal(result.rawIpc[key].allowed, false);
  assert.equal(result.pluginMutationBlocked, true);
  assert.ok(
    (log.match(/IPC guard\] rejected subframe transport/g) ?? []).length >= 3,
    "Native frame guard must prove rejection, not just a missing JS API",
  );
  await writeFile(
    path.join(output, "native-guard-summary.json"),
    JSON.stringify(
      {
        passed: true,
        validInvokeKeyInjected: true,
        blockedNativeMessages: 5,
        api2PluginMutationBlocked: true,
        nativeLocalThemeTrial: true,
        realDecoderFaultRejected: true,
        lateResourceCancelled: true,
        readOwnResource: true,
        crossResourceDenied: true,
        legacyCallbacks: true,
      },
      null,
      2,
    ),
  );
  console.log(
    "WKWebView own assets and callbacks passed; cross-resource and five authenticated raw IPC attempts rejected.",
  );
} finally {
  await writeFile(path.join(output, "native-run.log"), log);
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {}
  await server.close();
  await rm(temp, { recursive: true, force: true });
}
