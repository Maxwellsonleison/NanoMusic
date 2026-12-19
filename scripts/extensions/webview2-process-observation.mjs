import path from "node:path";

const profileArgument = /(?:^|\s)(?:"--user-data-dir=([^"]+)"|--user-data-dir=(?:"([^"]+)"|(\S+)))(?=\s|$)/i;
const processType = /(?:^|\s)(?:"--type=([\w-]+)"|--type=(?:"([\w-]+)"|([\w-]+)))(?=\s|$)/i;

function windowsPath(value) {
  return path.win32.normalize(value).toLowerCase();
}

// Working sets are per PID and may include shared pages.
export function webView2Sample(processes, hostPid, executable, profile) {
  const host = processes.find(row => row.pid === hostPid
    && row.executable && windowsPath(row.executable) === windowsPath(executable)
    && row.startedAt > 0);
  if (!host) return [];

  const webview = processes.filter(row => row.name.toLowerCase() === "msedgewebview2.exe"
    && row.startedAt >= host.startedAt);
  const profileOf = row => {
    const match = profileArgument.exec(row.commandLine ?? "");
    return match && windowsPath(match[1] ?? match[2] ?? match[3]);
  };
  const expected = windowsPath(profile);
  const embedded = path.win32.join(expected, "ebwebview");
  const roots = webview.filter(row => {
    const directory = profileOf(row);
    return (directory === expected || directory === embedded) && !processType.test(row.commandLine ?? "");
  });
  const sample = (row, kind) => ({
    pid: row.pid,
    parentPid: row.parentPid,
    startedAt: row.startedAt,
    kind,
    rssKiB: row.workingSetBytes / 1024,
    privateKiB: row.privateBytes / 1024,
  });
  const members = [sample(host, "host")];
  if (roots.length !== 1) return members;
  const [browser] = roots;
  const browserProfile = profileOf(browser);
  members.push(sample(browser, "browser"));
  const byPid = new Map(webview.map(row => [row.pid, row]));
  for (const row of webview) {
    const match = processType.exec(row.commandLine ?? "");
    const rowProfile = profileOf(row);
    if (!match || (rowProfile && rowProfile !== browserProfile)) continue;
    const type = (match[1] ?? match[2] ?? match[3]).toLowerCase();
    let current = row;
    const visited = new Set([current.pid]);
    while (current.pid !== browser.pid) {
      const parent = byPid.get(current.parentPid);
      if (!parent || parent.startedAt > current.startedAt || visited.has(parent.pid)) break;
      const parentProfile = profileOf(parent);
      if (parentProfile && parentProfile !== browserProfile) break;
      visited.add(parent.pid);
      current = parent;
    }
    if (current.pid === browser.pid) {
      members.push(sample(row, type === "gpu-process" ? "gpu" : type));
    }
  }
  return members;
}

// The live monitor and the offline report enforce the same coverage policy.
export function verifyRendererCoverage(observation) {
  const rendererSamples = observation.samples.filter(row => row.processes.some(process => process.kind === "renderer"));
  if (rendererSamples.length < 3
    || rendererSamples[0].at - observation.startedAt > 15000
    || observation.samples.at(-1).at - rendererSamples.at(-1).at > 10000
    || rendererSamples.length / observation.samples.length < 0.8) {
    throw Error("WebView2 renderer observations did not cover the run");
  }
  return rendererSamples.length;
}
