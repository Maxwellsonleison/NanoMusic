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
  const roots = webview.filter(row => profileOf(row) === expected && !processType.test(row.commandLine ?? ""));
  const sample = (row, kind) => ({
    pid: row.pid,
    parentPid: row.parentPid,
    startedAt: row.startedAt,
    kind,
    rssKiB: row.workingSetBytes / 1024,
  });
  const members = [sample(host, "host")];
  if (roots.length !== 1) return members;
  const [browser] = roots;
  members.push(sample(browser, "browser"));
  const byPid = new Map(webview.map(row => [row.pid, row]));
  for (const row of webview) {
    const match = processType.exec(row.commandLine ?? "");
    const rowProfile = profileOf(row);
    if (!match || (rowProfile && rowProfile !== expected)) continue;
    const type = (match[1] ?? match[2] ?? match[3]).toLowerCase();
    let current = row;
    const visited = new Set([current.pid]);
    while (current.pid !== browser.pid) {
      const parent = byPid.get(current.parentPid);
      if (!parent || parent.startedAt > current.startedAt || visited.has(parent.pid)) break;
      const parentProfile = profileOf(parent);
      if (parentProfile && parentProfile !== expected) break;
      visited.add(parent.pid);
      current = parent;
    }
    if (current.pid === browser.pid) {
      members.push(sample(row, type === "gpu-process" ? "gpu" : type));
    }
  }
  return members;
}
