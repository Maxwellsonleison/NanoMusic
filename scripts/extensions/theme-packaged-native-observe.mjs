// Read-only, bounded native attribution for isolated full-product QA bundles.
// Run outside timing/soak gates: leaks, heap and vmmap can pause/touch the target.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const exec = promisify(execFile);
const arg = (name) =>
  process.argv.includes(name)
    ? process.argv[process.argv.indexOf(name) + 1]
    : undefined;
const hostPid = Number(arg("--host-pid"));
const rendererPid =
  arg("--renderer-pid") === undefined
    ? undefined
    : Number(arg("--renderer-pid"));
const output = arg("--output");
const histories = process.argv.includes("--histories");
if (
  process.platform !== "darwin" ||
  !Number.isSafeInteger(hostPid) ||
  hostPid < 1 ||
  (rendererPid !== undefined &&
    (!Number.isSafeInteger(rendererPid) || rendererPid < 1)) ||
  !path.isAbsolute(output ?? "")
)
  throw Error(
    "macOS --host-pid PID [--renderer-pid VERIFIED_PAGE_PID] --output NEW_ABSOLUTE_DIRECTORY required",
  );
await mkdir(output); // Never overwrite earlier observations.
const save = (name, value) =>
  writeFile(path.join(output, name), JSON.stringify(value, null, 2) + "\n");
const sanitize = (value) =>
  value
    .split("\n")
    .filter(
      (line) =>
        !/^(Process:|Path:|Identifier:|UUID:|Parent Process:|Date\/Time:|OS Version:)/.test(
          line,
        ),
    )
    .join("\n")
    .replace(/0x[0-9a-f]+/gi, "[address]");
const result = {
  startedAt: Date.now(),
  hostPid,
  plan: {
    histories,
    requestedRendererPid: rendererPid ?? null,
    commands: [
      "leaks --noContent --fullStacks --quiet",
      "heap -s",
      "vmmap -summary",
    ],
    commandTimeoutMs: 25000,
    scope:
      "native malloc only; not JS live heap/cache payload/performance gates",
    mutation:
      "none; stack logging must already be enabled in a separate diagnostic launch",
    pauseWarning:
      "Queries can suspend/touch memory; do not overlap timed gates",
    thresholdsChanged: false,
  },
};
await save("plan-before-observation.json", result.plan);
async function identity(pid) {
  const { stdout } = await exec(
    "/usr/bin/lsappinfo",
    ["info", "-long", "-app", String(pid)],
    { timeout: 5000 },
  );
  const actual = stdout.match(/^"pid"=(\d+)$/m);
  const coalition = stdout.match(
    /^"LSApplicationMemberCoalitionIDKey"=(\d+)$/m,
  );
  const identifier = stdout.match(/^"CFBundleIdentifier"="([^"]+)"$/m)?.[1];
  return actual && +actual[1] === pid && coalition && +coalition[1] > 0
    ? { pid, coalitionId: +coalition[1], identifier }
    : null;
}
async function capture(name, command, args) {
  const at = Date.now();
  let stdout = "",
    stderr = "",
    exitCode = 0;
  try {
    ({ stdout, stderr } = await exec(command, args, {
      timeout: 25000,
      maxBuffer: 16 * 1024 * 1024,
    }));
  } catch (error) {
    stdout = String(error.stdout ?? "");
    stderr = String(error.stderr ?? "");
    exitCode = error.code ?? null;
  }
  await writeFile(path.join(output, `${name}.txt`), sanitize(stdout));
  await writeFile(path.join(output, `${name}-stderr.txt`), sanitize(stderr));
  result.commands ??= [];
  result.commands.push({
    name,
    command,
    at,
    durationMs: Date.now() - at,
    exitCode,
  });
  return stdout; // Raw addresses remain in memory only, for targeted history lookups.
}
try {
  const host = await identity(hostPid);
  if (!host?.identifier?.startsWith("com.nanomusic.p4"))
    throw Error("Expected an isolated com.nanomusic.p4* QA application");
  const { stdout } = await exec("/bin/ps", ["-axo", "pid=,comm="], {
    timeout: 5000,
  });
  const renderers = [];
  for (const line of stdout.split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(.+WebKit\.WebContent)$/);
    if (!m) continue;
    const id = await identity(+m[1]);
    if (id?.coalitionId === host.coalitionId) renderers.push(id);
  }
  result.coalitionRendererCandidates = renderers;
  const selected =
    rendererPid === undefined
      ? renderers
      : renderers.filter((p) => p.pid === rendererPid);
  if (selected.length !== 1)
    throw Error(
      "Expected exactly one coalition-verified WebContent; use --renderer-pid only after separately identifying the inspected page, excluding Inspector frontend",
    );
  result.attributionBefore = { at: Date.now(), host, renderer: selected[0] };
  const renderer = selected[0];
  const raw = await capture("native-leaks", "/usr/bin/leaks", [
    "--noContent",
    "--fullStacks",
    "--quiet",
    String(renderer.pid),
  ]);
  const totals = raw.match(
    /Process \d+: (\d+) leaks for (\d+) total leaked bytes/,
  );
  result.nativeLeaks = totals
    ? { blocks: +totals[1], bytes: +totals[2] }
    : null;
  if (histories) {
    // This is a targeted source probe for the historical four-block report,
    // not a rule for suppressing other findings or assigning their ownership.
    const blocks = raw
      .split(/(?=STACK OF )/)
      .filter((s) =>
        s.startsWith(
          "STACK OF 1 INSTANCE OF 'ROOT LEAK: <NSMutableDictionary>':",
        ),
      );
    const block = blocks.length === 1 ? blocks[0] : "";
    const targets = [
      ...block.matchAll(
        /<(NSMutableDictionary(?: \(Storage\))?|CFString) (0x[0-9a-f]+)> \[(\d+)\]/gi,
      ),
    ];
    if (
      targets.length !== 4 ||
      targets.map((m) => +m[3]).join(",") !== "32,1280,224,128"
    ) {
      result.histories = {
        status: "pending",
        reason:
          "Historical four-block type/size tree not uniquely matched; full report retained",
      };
    } else {
      result.histories = {
        status: "captured; inspect stacks",
        allocations: [],
      };
      for (const [index, match] of targets.entries()) {
        await capture(`allocation-${index}`, "/usr/bin/malloc_history", [
          String(renderer.pid),
          match[2],
        ]);
        result.histories.allocations.push({
          index,
          type: match[1],
          bytes: +match[3],
        });
      }
    }
  }
  await capture("heap", "/usr/bin/heap", ["-s", String(renderer.pid)]);
  await capture("vmmap", "/usr/bin/vmmap", ["-summary", String(renderer.pid)]);
  const afterHost = await identity(hostPid),
    afterRenderer = await identity(renderer.pid);
  result.attributionAfter = {
    at: Date.now(),
    host: afterHost,
    renderer: afterRenderer,
  };
  if (
    afterHost?.coalitionId !== host.coalitionId ||
    afterRenderer?.coalitionId !== host.coalitionId
  )
    throw Error("Process attribution changed during observation");
  if (
    !result.nativeLeaks ||
    result.commands.some(
      (c) =>
        c.exitCode !==
        (c.name === "native-leaks" && result.nativeLeaks.blocks > 0 ? 1 : 0),
    )
  )
    throw Error("Incomplete native observation; inspect command results");
  result.status = "observed, diagnostic only";
} catch (error) {
  result.status = "pending";
  result.error = String(error);
  process.exitCode = 1;
} finally {
  result.endedAt = Date.now();
  await save("result.json", result);
}
