// Independent plugin-free native background controls. Uses the normal release renderer
// and backend plus an explicit test entry/probe; no HTTP frontend or API mocks.
import assert from "node:assert/strict";
import { evaluateBackgroundControl } from "./native-background-control-evaluate.mjs";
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
  arm = arg("--arm"),
  soak = true,
  shortFixedWave = process.argv.includes("--fixed-wave-short"),
  strictFixedWave = process.argv.includes("--strict-fixed-wave"),
  allocationStacks = process.argv.includes("--allocation-stack-diagnostic"),
  stackLogDirectory = allocationStacks ? arg("--stack-log-directory") : undefined,
  planFile = strictFixedWave ? "scripts/extensions/native-fixed-wave-short-plan.v2.json" : shortFixedWave ? "scripts/extensions/native-fixed-wave-short-plan.v1.json" : "scripts/extensions/native-background-control-plan.v1.json",
  soakPlan = JSON.parse(await readFile(planFile, "utf8"));
if (strictFixedWave && !shortFixedWave) throw Error("Strict wave assertions require --fixed-wave-short");
if (allocationStacks && (!shortFixedWave || !strictFixedWave || !path.isAbsolute(stackLogDirectory ?? "")))
  throw Error("Allocation stack diagnostic requires strict short wave and NEW absolute --stack-log-directory");
const allocationEnvironment = allocationStacks ? {
  MallocStackLogging: "full", __XPC_MallocStackLogging: "full",
  MallocStackLoggingDirectory: stackLogDirectory,
  __XPC_MallocStackLoggingDirectory: stackLogDirectory,
} : {};
if (!soakPlan.arms.includes(arm)) throw Error("--arm earth|scene|wave required");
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
  identifier = "com.nanomusic.p4control." + arm + "r" + Date.now();
const locked = /"IOConsoleLocked"\s*=\s*Yes/.test(
  (await exec("/usr/sbin/ioreg", ["-n", "Root", "-d", "1"])).stdout,
);
await writeFile(
  path.join(output, "console-preflight.json"),
  JSON.stringify({ locked, at: Date.now() }) + "\n",
);
if (locked)
  throw Error("Console locked; native visible matrix is pending unlock");
if (allocationStacks) await mkdir(stackLogDirectory);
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
  "src/dev/hostLayerProbe.ts", "scripts/extensions/host-layer-evidence.mjs",
 "src/dev/NativeBackgroundControl.ts", "src/dev/nativeControlWitness.ts", "src/dev/nativeObservedCore.ts",
 "scripts/extensions/theme-native-background-control.mjs", "scripts/extensions/native-background-control-evaluate.mjs",
 planFile, "scripts/extensions/background-control-native.html",
])
  await cp(file, path.join(output, "source", path.basename(file) + ".txt"));
if (soak) {
  const inventory = JSON.parse(
    await readFile(path.join(fixtureRoot, "inventory.json"), "utf8"),
  );
  assert(inventory.functionalAudioSeconds >= soakPlan.audioSeconds);
  await cp(
    planFile,
    path.join(output, "control-plan-before-run.json"),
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
    __NATIVE_BACKGROUND_CONTROL_CONFIG__: JSON.stringify({
      identifier,
      fixtureRoot,
      arm, plan: soakPlan,
    }),
  },
  build: {
    outDir: frontend,
    emptyOutDir: true,
    rollupOptions: {
      input: path.resolve("scripts/extensions/background-control-native.html"),
    },
  },
});
const mac = JSON.parse(
  await readFile("src-tauri/tauri.macos.conf.json", "utf8"),
);
const productName = "NanoMusic P4 Matrix " + identifier.split(".").at(-1);
const config = {
  productName,
  identifier,
  build: { beforeBuildCommand: "", frontendDist: frontend },
  app: {
    windows: [
      {
        ...mac.app.windows[0],
        title: productName,
        ...(soak ? { devtools: true } : {}),
        url: "scripts/extensions/background-control-native.html",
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
    ...(soak ? ["--features", "tauri/devtools"] : []),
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
      backendFeatures: soak
        ? "--no-default-features --features tauri/devtools; Inspector closed during natural run"
        : "--no-default-features",
      probeScope:
        "explicit bundled full-App QA entry, no API response/state mocks",
      temporaryWindowAlwaysOnTop: true,
      allocationStackDiagnostic: allocationStacks,
      allocationEnvironment,
      policySha256: sha(policyBytes),
    },
    null,
    2,
  ) + "\n",
);
const child = spawn(binary, [], {
  cwd: path.resolve("."),
  env: { ...process.env, ...allocationEnvironment, NANOMUSIC_SCENE_ACCEPTANCE_OUTPUT: output },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
for (const s of [child.stdout, child.stderr])
  s.on("data", (d) => (log = (log + d).slice(-524288)));
const awake = spawn(
  "/usr/bin/caffeinate",
  ["-d", "-i", "-u", "-t", String(soak ? 4200 : 1200), "-w", String(child.pid)],
  { stdio: "ignore" },
);
const samples = [];
let monitor,
  monitorLog = "",
  last = "",
  result;
const nativeObservations = [], seenPhases = new Set(), gcEvents = [];
let rendererPid, gcLogger, gcPending = "";
async function observeNativePhase(phase) {
 if (shortFixedWave) return; // The two short experiments timestamp their own distinct probes.
 const eligible = phase.name === "control-baseline" || /^control-(active|recovery)-[123]$/.test(phase.name) || phase.name === "control-final-recovery";
 const offset = phase.name === "control-final-recovery" ? soakPlan.finalNativeObserveAfterMs : soakPlan.nativeObserveAfterMs;
 if (phase.name === "control-diagnostic-hold") { gcLogger?.kill("SIGTERM"); return; }
 if (!eligible || seenPhases.has(phase.name) || Date.now() < phase.at + offset) return;
 if (!rendererPid) {
  const m = JSON.parse(await readFile(path.join(output,"coalition-process-samples.json"),"utf8")), last = m.samples.at(-1);
  const candidates = last?.processes.filter(p=>p.kind==="renderer") ?? [];
  assert(candidates.length === 1 && Date.now()-last.at < 5000, "Missing/ambiguous renderer attribution");
  rendererPid = candidates[0].pid;
  await writeFile(path.join(output,"page-identity.json"),JSON.stringify({hostPid:child.pid,rendererPid,coalitionId:candidates[0].coalitionId,at:Date.now()},null,2));
  gcLogger = spawn("/usr/bin/log",["stream","--style","ndjson","--level","debug","--process",String(rendererPid),"--predicate",'subsystem CONTAINS[c] "JavaScriptCore" OR category CONTAINS[c] "GC" OR eventMessage CONTAINS[c] "garbage"',"--timeout","30m","--no-backtrace"],{stdio:["ignore","pipe","pipe"]});
  gcLogger.stdout.on("data",d=>{gcPending+=d;const lines=gcPending.split("\n");gcPending=lines.pop();for(const l of lines)try{const x=JSON.parse(l);if(x.processID===rendererPid&&gcEvents.length<5000)gcEvents.push({timestamp:x.timestamp,subsystem:x.subsystem,category:x.category,message:String(x.eventMessage??"").slice(0,1024)})}catch{}});
  gcLogger.stderr.on("data",()=>{});
 }
 seenPhases.add(phase.name);
 const destination = path.join(output,"observations",phase.name), startedAt=Date.now();
 await mkdir(path.dirname(destination),{recursive:true});
 const observation = await exec(process.execPath,["scripts/extensions/theme-packaged-native-observe.mjs","--host-pid",String(child.pid),"--renderer-pid",String(rendererPid),"--output",destination],{timeout:90000,maxBuffer:4*1024*1024});
 const captured = JSON.parse(await readFile(path.join(destination,"result.json"),"utf8")), after=JSON.parse(await readFile(path.join(output,"background-control/phase.json"),"utf8"));
 nativeObservations.push({phase:phase.name,phaseAt:phase.at,startedAt,endedAt:Date.now(),phaseAfter:after,phaseStable:phase.name===after.name&&phase.at===after.at,status:captured.status,nativeLeaks:captured.nativeLeaks,rendererPid,output:destination});
 await writeFile(path.join(output,"native-observations.json"),JSON.stringify(nativeObservations,null,2));
 console.log("Native observation: "+phase.name);
}
try {
  const deadline = Date.now() + (soak ? 3600000 : 600000);
  monitor = spawn(
    process.execPath,
    [
      "scripts/extensions/theme-process-monitor.mjs",
      "--host-pid",
      String(child.pid),
      "--output",
      path.join(output, "coalition-process-samples.json"),
      "--duration-ms",
      String(soak ? 3600000 : 600000),
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  for (const s of [monitor.stdout, monitor.stderr])
    s.on("data", (d) => (monitorLog += d));
  while (!result) {
    try {
      result = JSON.parse(
        await readFile(
          path.join(output, "background-control/result.json"),
          "utf8",
        ),
      );
      break;
    } catch {}
    let phase;
    try {
      phase = JSON.parse(
        await readFile(
          path.join(output, "background-control/phase.json"),
          "utf8",
        ),
      );
    } catch {}
    if (phase) await observeNativePhase(phase);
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
          path.join(output, "background-control/phase.json"),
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
      setTimeout(r, 1000),
    );
  }
  assert.equal(
    sha(await readFile("scripts/extensions/acceptance-policy.v1.json")),
    sha(policyBytes),
  );
  if (!result.status?.startsWith("completed diagnostic")) throw Error(result.errors?.join("; ") ?? "Control failed");
  const evaluation = evaluateBackgroundControl(result, samples, soakPlan);
  await writeFile(
    path.join(output, "evaluation.json"),
    JSON.stringify(evaluation, null, 2) + "\n",
  );
  assert.equal(evaluation.status, "valid bounded diagnostic control", JSON.stringify(evaluation));
  assert.equal(nativeObservations.length, shortFixedWave ? 0 : 8, "Mode-specific planned native observations required");
  assert(nativeObservations.every(x=>x.phaseStable && x.status === "observed, diagnostic only"), "Native sample incomplete or crossed a phase");
  console.log(JSON.stringify(evaluation));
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
  gcLogger?.kill("SIGTERM");
  await writeFile(path.join(output,"passive-gc.json"),JSON.stringify({events:gcEvents,scope:"passive after first native observation; no events does not prove no GC"},null,2));
  await writeFile(path.join(output,"native-observations.json"),JSON.stringify(nativeObservations,null,2));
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
