// Packaged native full-App functional matrix. Uses the normal release renderer
// and backend plus an explicit test entry/probe; no HTTP frontend or API mocks.
import assert from "node:assert/strict";
import { evaluateNativeCoexistence } from "./native-coexistence-evaluate.mjs";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, writeFile, cp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { build } from "vite";
const exec = promisify(execFile),
  arg = (n) => process.argv[process.argv.indexOf(n) + 1],
  output = arg("--output"),
  fixtureRoot = arg("--fixtures"),
  userPaths = process.argv.includes("--user-paths"),
  boundary = process.argv.includes("--boundary"),
  soak = boundary || process.argv.includes("--soak"),
  planFile = boundary ? "scripts/extensions/native-boundary-plan.v1.json" : "scripts/extensions/native-coexistence-soak-plan.v1.json",
  soakPlan = soak
    ? JSON.parse(
        await readFile(
          planFile,
          "utf8",
        ),
      )
    : null;
if(userPaths && soak) throw Error("User paths must be a separate run");
const frameOwners = process.argv.includes("--frame-owners");
const naturalOnly = process.argv.includes("--natural-only");
if (naturalOnly && (!soak || userPaths || frameOwners)) throw Error("--natural-only requires a separate soak/boundary run");
if (frameOwners && (soak || userPaths)) throw Error("Frame ownership diagnostics must be a separate matrix, never a natural soak");
const entry = userPaths ? "scripts/extensions/user-paths-native.html" : boundary ? "scripts/extensions/boundary-native.html" : "scripts/extensions/coexistence-native.html";
const artifact = userPaths ? "native-userpaths" : "native-coexistence";
let sceneInputs=[];
if(userPaths && process.argv.includes("--scene-registry")) {
  const registry=JSON.parse(await readFile(arg("--scene-registry"),"utf8"));
  sceneInputs=registry.fixtures.filter(f=>["3014351069","3403771915"].includes(f.id)).map(f=>f.path);
}
if (
  process.platform !== "darwin" ||
  !process.argv.includes("--output") ||
  !path.isAbsolute(output) ||
  !process.argv.includes("--fixtures") ||
  !path.isAbsolute(fixtureRoot)
)
  throw Error(
    "macOS --output NEW_ABSOLUTE_DIRECTORY --fixtures OWNED_ABSOLUTE_DIRECTORY required",
  );
await mkdir(output);
const root = await mkdtemp(path.join(os.tmpdir(), "nanomusic-native-matrix-")),
  identifier = (userPaths ? "com.nanomusic.p4paths.r" : "com.nanomusic.p4matrix.r") + Date.now();
const locked = /"IOConsoleLocked"\s*=\s*Yes/.test(
  (await exec("/usr/sbin/ioreg", ["-n", "Root", "-d", "1"])).stdout,
);
await writeFile(
  path.join(output, "console-preflight.json"),
  JSON.stringify({ locked, at: Date.now() }) + "\n",
);
if (locked)
  throw Error("Console locked; native visible matrix is pending unlock");
const sha = (b) => createHash("sha256").update(b).digest("hex");
const policyBytes = await readFile(
    "scripts/extensions/acceptance-policy.v1.json",
  ),
  policy = JSON.parse(policyBytes);
assert.equal(
  sha(policyBytes),
  "d459e8d2777bb6198ca4513682f6b6009c1bf00b490bc45b2574e2e1bf99c832",
);
await writeFile(path.join(output, "policy-before-run.json"), policyBytes);
await cp(
  path.join(fixtureRoot, "inventory.json"),
  path.join(output, "fixture-inventory.json"),
);
await mkdir(path.join(output, "source"));
for (const file of [
  "src/dev/NativeCoexistenceBootstrap.ts",
  "src/dev/nativeIdentitySnapshot.ts",
  "src/dev/nativeCoexistenceProbe.ts",
  "src/dev/nativeObservedCore.ts",
  "scripts/extensions/theme-native-coexistence.mjs",
  "scripts/extensions/native-coexistence-evaluate.mjs",
  "scripts/extensions/coexistence-native.html",
  "scripts/extensions/generate-native-coexistence-fixtures.py",
  ...(boundary ? ["src/dev/NativeBoundaryReceipts.ts","src/dev/nativeControlWitness.ts","scripts/extensions/native-boundary-plan.v1.json","scripts/extensions/boundary-native.html"] : []),
  ...(userPaths ? ["src/dev/NativeUserPathBootstrap.ts","scripts/extensions/user-paths-native.html","scripts/extensions/seed-user-path-repository.mjs"] : []),
])
  await cp(file, path.join(output, "source", path.basename(file) + ".txt"));
if (soak) {
  const inventory = JSON.parse(
    await readFile(path.join(fixtureRoot, "inventory.json"), "utf8"),
  );
  assert(inventory.functionalAudioSeconds >= soakPlan.audioSeconds);
  await cp(
    planFile,
    path.join(output, "soak-plan-before-run.json"),
  );
}
const frontend = path.join(root, "frontend");
await build({
  resolve: {
    alias: [
      {
        find: "@tauri-apps/api/core",
        replacement: path.resolve("src/dev/nativeObservedCore.ts"),
      },
    ],
  },
  define: {
    "import.meta.env.VITE_NANOMUSIC_SCENE_DIAGNOSTICS": JSON.stringify("1"),
    __NATIVE_FRAME_OWNER_DIAGNOSTICS__: JSON.stringify(frameOwners),
    __NATIVE_COEXISTENCE_CONFIG__: JSON.stringify({
      identifier,
      fixtureRoot,
      soakPlan,
      boundaryMode: boundary,
      finishAfterNatural: naturalOnly,
    }),
    __NATIVE_BOUNDARY_RECEIPTS__: JSON.stringify(boundary),
    __NATIVE_USER_PATH_CONFIG__: JSON.stringify({identifier,fixtureRoot,sceneInputs}),
  },
  build: {
    outDir: frontend,
    emptyOutDir: true,
    rollupOptions: {
      input: path.resolve(entry),
    },
  },
});
const mac = JSON.parse(
  await readFile("src-tauri/tauri.macos.conf.json", "utf8"),
);
const productName = "NanoMusic P4 " + (userPaths ? "Paths " : "Matrix ") + identifier.split(".").at(-1);
const config = {
  productName,
  identifier,
  build: { beforeBuildCommand: "", frontendDist: frontend },
  app: {
    windows: [
      {
        ...mac.app.windows[0],
        title: productName,
        ...(soak || userPaths ? { devtools: true } : {}),
        url: entry,
      },
    ],
    security: {
      capabilities: [
        "default",
        "macos",
        "macos-settings-commands",
        {
          identifier: "native-matrix-window",
          windows: ["main"],
          permissions: [
            "core:window:allow-show",
            "core:window:allow-set-focus",
            "core:window:allow-set-always-on-top",
          ],
        },
      ],
    },
  },
  bundle: { active: true, targets: ["app"], fileAssociations: [] },
};
const configFile = path.join(root, "tauri.matrix.conf.json");
await writeFile(configFile, JSON.stringify(config, null, 2) + "\n");
await cp(configFile, path.join(output, "tauri.matrix.conf.json"));
console.log("Building complete production QA .app: " + identifier);
let buildLog = "";
const builder = spawn(
  process.execPath,
  [
    "node_modules/.bin/tauri",
    "build",
    "--config",
    configFile,
    "--",
    "--locked",
    "--no-default-features",
    ...(soak || userPaths ? ["--features", "tauri/devtools"] : []),
  ],
  { stdio: ["ignore", "pipe", "pipe"] },
);
for (const s of [builder.stdout, builder.stderr])
  s.on("data", (d) => (buildLog += d));
const code = await new Promise((r) => builder.on("exit", r));
await writeFile(path.join(output, "native-build.txt"), buildLog);
if (code !== 0) throw Error("Packaged build failed: " + buildLog.slice(-2000));
const app = path.resolve(
    "src-tauri/target/release/bundle/macos/" + productName + ".app",
  ),
  binary = path.join(app, "Contents/MacOS/nanomusic");
const signature = await exec("codesign", [
  "--verify",
  "--deep",
  "--strict",
  "--verbose=2",
  app,
]);
await writeFile(
  path.join(output, "codesign.txt"),
  signature.stdout + signature.stderr,
);
await writeFile(
  path.join(output, "runtime-manifest.json"),
  JSON.stringify(
    {
      identifier,
      app,
      binarySha256: sha(await readFile(binary)),
      frontend,
      root,
      productionBuild: true,
      embeddedAssets: true,
      backendFeatures: userPaths
        ? "--no-default-features --features tauri/devtools; isolated manual UI diagnostics"
        : soak ? "--no-default-features --features tauri/devtools; Inspector closed during natural run"
        : "--no-default-features",
      probeScope:
        "explicit bundled full-App QA entry, no API response/state mocks",
      temporaryWindowAlwaysOnTop: !userPaths,
      mode: userPaths ? "user-paths" : boundary ? "legal-boundary" : "original-matrix",
      sceneInputCount: sceneInputs.length,
      policySha256: sha(policyBytes),
    },
    null,
    2,
  ) + "\n",
);
if(userPaths) {
  const store=path.join(os.homedir(),"Library/Application Support",identifier,"extensions/state.sqlite");
  const seeded=await exec(process.execPath,["scripts/extensions/seed-user-path-repository.mjs","--store",store,"--fixtures",fixtureRoot,"--output",path.join(output,"historical-seed")],{timeout:60000,maxBuffer:2*1024*1024});
  await writeFile(path.join(output,"seed-console.txt"),seeded.stdout+seeded.stderr);
}
const child = spawn(binary, [], {
  cwd: path.resolve("."),
  env: { ...process.env, NANOMUSIC_SCENE_ACCEPTANCE_OUTPUT: output },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
for (const s of [child.stdout, child.stderr])
  s.on("data", (d) => (log = (log + d).slice(-524288)));
const awake = spawn(
  "/usr/bin/caffeinate",
  ["-d", "-i", "-u", "-t", String(userPaths ? 1800 : soak ? 4200 : 1200), "-w", String(child.pid)],
  { stdio: "ignore" },
);
const samples = [];
let monitor,
  monitorLog = "",
  last = "",
  result;
try {
  const deadline = Date.now() + (userPaths ? 1800000 : soak ? 3600000 : 600000);
  monitor = spawn(
    process.execPath,
    [
      "scripts/extensions/theme-process-monitor.mjs",
      "--host-pid",
      String(child.pid),
      "--output",
      path.join(output, "coalition-process-samples.json"),
      "--duration-ms",
      String(userPaths ? 1800000 : soak ? 3600000 : 600000),
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  for (const s of [monitor.stdout, monitor.stderr])
    s.on("data", (d) => (monitorLog += d));
  while (!result) {
    try {
      result = JSON.parse(
        await readFile(
          path.join(output, artifact + "/result.json"),
          "utf8",
        ),
      );
      break;
    } catch {}
    let phase;
    try {
      phase = JSON.parse(
        await readFile(
          path.join(output, artifact + "/phase.json"),
          "utf8",
        ),
      );
    } catch {}
    if (phase && phase.name !== last) {
      last = phase.name;
      if (!last.includes(":")) console.log("Native phase: " + last);
    }
    const raw = await exec("ps", ["-o", "rss=,time=", "-p", String(child.pid)]);
    const values = raw.stdout.trim().split(/\s+/);
    const sampledAt = Date.now();
    let phaseAfter;
    try {
      phaseAfter = JSON.parse(
        await readFile(
          path.join(output, artifact + "/phase.json"),
          "utf8",
        ),
      );
    } catch {}
    // Read the phase on both sides of ps. A transition-spanning sample must
    // not be accepted as a quiet tail sample, even if it carried the old tag.
    samples.push({
      at: sampledAt,
      phase: phase?.name ?? "startup",
      phaseAt: phase?.at ?? null,
      phaseAfterAt: phaseAfter?.at ?? null,
      phaseStable:
        !!phase &&
        phase.name === phaseAfter?.name &&
        phase.at === phaseAfter?.at,
      pid: child.pid,
      rssKiB: Number(values[0]),
      cpuTime: values[1],
    });
    if (child.exitCode !== null || child.signalCode !== null)
      throw Error("Native app exited before result: " + log.slice(-1500));
    if (Date.now() > deadline)
      throw Error("Native matrix deadline exceeded at " + last);
    await new Promise((r) =>
      setTimeout(r, last.startsWith("soak-") ? 1000 : 200),
    );
  }
  assert.equal(
    sha(await readFile("scripts/extensions/acceptance-policy.v1.json")),
    sha(policyBytes),
  );
  if(userPaths) {
    assert.equal(result.status,"recorded native user path observation; acceptance requires artifact review",JSON.stringify(result.failure));
    assert.equal(result.errors.length,0);
    await writeFile(path.join(output,"evaluation.json"),JSON.stringify({status:"manual observation recorded; review checkpoints and actual native UI actions",acceptance:"pending explicit evidence review",thresholdsChanged:false,windows:"pending",p5Started:false},null,2));
  } else {
  if (result.status !== "passed within packaged native full-App fixture matrix")
    throw Error(result.error ?? "Native assertions failed");
  assert.equal(result.cases.length, 12);
  assert.equal(result.resourceRounds.length, 4);
  const evaluation = evaluateNativeCoexistence(result, samples, policy);
  await writeFile(
    path.join(output, "evaluation.json"),
    JSON.stringify(evaluation, null, 2) + "\n",
  );
  assert.equal(
    evaluation.functional,
    "passed within owned native fixture matrix",
  );
  assert.equal(evaluation.resourceCycles, "passed");
  assert.equal(
    evaluation.hostRss.status,
    "passed",
    JSON.stringify(evaluation.hostRss),
  );
  if (soak) {
    assert(result.soak?.elapsedMs >= soakPlan.durationMs);
    assert(result.soak?.wallElapsedMs >= soakPlan.durationMs);
    assert(result.soak?.samples.length >= 31);
    assert(result.soak?.rotations.length === 3);
    assert(result.soak?.recovery.length === 4);
    assert(result.soak?.errors.length === 0);
  }
  console.log(
    JSON.stringify({
      status: result.status,
      cases: result.cases.length,
      groups: result.results.length,
      faults: result.injectedEffectContextFailures,
      resourceRounds: 4,
    }),
  );
  }
} catch (error) {
  process.exitCode = 1;
  await writeFile(
    path.join(output, "runner-error.json"),
    JSON.stringify(
      { error: String(error), lastPhase: last, at: Date.now() },
      null,
      2,
    ) + "\n",
  );
  console.error(String(error));
} finally {
  child.kill("SIGTERM");
  await new Promise((r) =>
    child.exitCode !== null || child.signalCode !== null
      ? r()
      : child.once("exit", r),
  );
  awake.kill("SIGTERM");
  monitor?.kill("SIGTERM");
  if (monitor)
    await new Promise((r) =>
      monitor.exitCode !== null || monitor.signalCode !== null
        ? r()
        : monitor.once("exit", r),
    );
  await writeFile(
    path.join(output, "host-process-samples.json"),
    JSON.stringify(samples, null, 2) + "\n",
  );
  await writeFile(path.join(output, "host-stderr.txt"), log);
  await writeFile(path.join(output, "monitor-stderr.txt"), monitorLog);
  await writeFile(
    path.join(output, "cleanup.json"),
    JSON.stringify(
      {
        hostPid: child.pid,
        hostExited: child.exitCode !== null || child.signalCode !== null,
        monitorExited:
          !monitor || monitor.exitCode !== null || monitor.signalCode !== null,
        temporaryAwakeProcessStopped: true,
        fixtureRootRetained: true,
        qaStoreRetained: true,
        ordinaryApplicationStoreTouched: false,
      },
      null,
      2,
    ) + "\n",
  );
}
