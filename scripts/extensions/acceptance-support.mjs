import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";
export const binary = process.env.NANOMUSIC_THEME_TOOL_BINARY ?? path.resolve(
  "src-tauri/target/debug",
  process.platform === "win32" ? "theme_tool.exe" : "theme_tool",
);
export class RepositoryClient {
  pending = new Map();
  next = 0;
  state;
  closed = false;
  constructor(database, env = {}, repositoryTool) {
    this.child = spawn(repositoryTool ?? binary, ["repository", database], {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.log = "";
    this.child.stderr.on(
      "data",
      (d) => (this.log = (this.log + d).slice(-16384)),
    );
    this.exited = new Promise((resolve) =>
      this.child.once("exit", (code, signal) => {
        this.closed = true;
        for (const p of this.pending.values()) {
          clearTimeout(p.timer);
          p.reject(Error(`Repository exited ${code ?? signal}`));
        }
        this.pending.clear();
        resolve({ code, signal });
      }),
    );
    this.child.on("error", (e) => {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(e);
      }
      this.pending.clear();
    });
    createInterface({ input: this.child.stdout }).on("line", (line) => {
      const message = JSON.parse(line),
        p = this.pending.get(message.id);
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(message.id);
      if (message.error)
        p.reject(Object.assign(Error(message.error.message), message.error));
      else {
        if (message.result?.state) this.state = message.result.state;
        else if (this.state && typeof message.result?.revision === "number")
          this.state.revision = message.result.revision;
        p.resolve(message.result);
      }
    });
  }
  request(request) {
    if (this.closed) return Promise.reject(Error("Repository closed"));
    return new Promise((resolve, reject) => {
      const id = ++this.next;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Error("Repository request timeout"));
      }, 20000);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ id, request }) + "\n");
    });
  }
  async command(op, args = {}) {
    if (!this.state) await this.request({ op: "snapshot" });
    return this.request({ op, revision: this.state.revision, ...args });
  }
  async close() {
    if (!this.closed) this.child.stdin.end();
    await this.exited;
  }
  async kill() {
    if (!this.closed) this.child.kill("SIGKILL");
    await this.exited;
  }
}
// Build archives independently of the SDK validator, including intentionally
// malformed manifests. The release repository never accepts directories.
export function packHarborFixture(directory, archive) {
  execFileSync(process.platform === "win32" ? "python" : "python3",
    ["-m", "zipfile", "-c", archive, "manifest.json", "icon.png", "LICENSE.txt"], { cwd: directory });
  return archive;
}

export async function install(client, source) {
  const staged = await client.request({ op: "inspect", path: source });
  await client.command("install", { ticket: staged.ticket });
  return staged.report.digest;
}
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Insert frozen rows only after the isolated test client has closed. No
// application command can create, edit or activate an archived package.
export async function seedInterruptedStore(store) {
  const { DatabaseSync } = await import("node:sqlite");
  const { readFile } = await import("node:fs/promises");
  const fixture = new URL("../../tests/extensions/archived-reports.json", import.meta.url);
  const { entry, reports, desired } = JSON.parse(await readFile(fixture, "utf8"));
  const db = new DatabaseSync(store);
  try {
    db.exec("BEGIN IMMEDIATE");
    const state = JSON.parse(db.prepare("SELECT body FROM state WHERE id=1").get().body);
    if (state.schemaVersion !== 1 || state.safeMode || state.recovery || state.journal ||
        state.desired !== null || state.packages.some(p => !p.api2))
      throw Error("Expected a clean isolated repository");
    const version = db.prepare("INSERT INTO versions(digest, report) VALUES(?, ?)");
    const file = db.prepare("INSERT INTO files(digest, path, body) VALUES(?, ?, ?)");
    for (const report of reports) {
      version.run(report.digest, JSON.stringify(report));
      for (const item of report.files) file.run(report.digest, item.path, Buffer.from(item.text));
    }
    state.packages.push(entry);
    state.desired = desired;
    state.recovery = { phase: "active" };
    db.prepare("UPDATE state SET body=? WHERE id=1").run(JSON.stringify(state));
    db.exec("COMMIT");
    return { entry, desired, id: entry.id, digest: entry.current };
  } finally {
    db.close();
  }
}

// Read the offline copy before a current build rearchives its historical choices.
export async function verifySafeCopy(copy, fixture) {
  const { DatabaseSync } = await import("node:sqlite");
  const { default: assert } = await import("node:assert/strict");
  const db = new DatabaseSync(copy, { readOnly: true });
  try {
    const state = JSON.parse(db.prepare("SELECT body FROM state WHERE id=1").get().body);
    assert.equal(state.safeMode, true);
    assert.deepEqual(state.desired, fixture.desired);
    const old = state.packages.find(p => p.id === fixture.id);
    assert.equal(old.enabled, false);
    for (const key of ["previous", "current", "candidate"]) assert.equal(old[key], fixture.entry[key]);
    assert.deepEqual(old.versions, fixture.entry.versions.map(v => ({ ...v, grants: [] })));
  } finally {
    db.close();
  }
}
