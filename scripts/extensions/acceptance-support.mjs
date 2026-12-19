import { spawn } from "node:child_process";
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
    this.child = spawn(repositoryTool ?? binary, [repositoryTool ? "repository" : "playback-fixture", database], {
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
export async function install(client, source) {
  const staged = await client.request({ op: "inspect", path: source });
  await client.command("install", { ticket: staged.ticket });
  return staged.report.digest;
}
export function manifest(snapshot, digest) {
  const report = snapshot.reports[digest];
  return JSON.parse(report.files.find((f) => f.path === "manifest.json").text);
}
export async function grant(client, id, digest, settings) {
  const snapshot = await client.request({ op: "snapshot" });
  const m = manifest(snapshot, digest),
    v = snapshot.state.packages
      .find((p) => p.id === id)
      .versions.find((v) => v.digest === digest);
  return client.command("configure", {
    id,
    digest,
    grants: [...m.capabilities.required, ...m.capabilities.optional].filter(
      (c) => c !== "artwork.current",
    ),
    settings: settings ?? v.settings,
  });
}
export async function approve(client, id, digest) {
  await grant(client, id, digest);
  return activate(client, id, digest);
}
export function activate(client, id, digest) {
  const version = client.state.packages.find(p => p.id === id).versions.find(v => v.digest === digest);
  return client.command("activate", { id, digest, settings: version.settings });
}
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Seed a historical interruption only after the isolated fixture process has
// exited. No command or write path for this test exists in the application.
export async function seedInterruptedStore(store) {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(store);
  try {
    const changed = db.prepare(`UPDATE state SET body=json_set(body,'$.recovery',json_object('phase','active'))
      WHERE id=1 AND json_extract(body,'$.recovery') IS NULL AND json_extract(body,'$.safeMode')=0`).run();
    if (changed.changes !== 1) throw Error("Expected a clean isolated repository");
  } finally {
    db.close();
  }
}
