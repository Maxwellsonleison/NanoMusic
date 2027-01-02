/** Run with Node 22 and a Windows build with MCP switched off. No UI or credentials. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { resolve } from "node:path";

if (!process.argv[2]) throw Error("Usage: node scripts/mcp-smoke.mjs <path-to-nanomusic.exe>");
const proc = spawn(resolve(process.argv[2]), ["--nanomusic-mcp"], {
  windowsHide: true,
  stdio: ["pipe", "pipe", "pipe"],
});
const closed = once(proc, "close");
const output = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
const timeout = setTimeout(() => {
  proc.kill();
  process.exitCode = 1;
}, 10000);
let counter = 0;
const send = (msg) => proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
async function request(method, params = {}) {
  const id = ++counter;
  send({ id, method, params });
  const { value, done } = await output.next();
  assert.equal(done, false, "MCP server stopped unexpectedly");
  const response = JSON.parse(value);
  assert.equal(response.jsonrpc, "2.0");
  assert.equal(response.id, id);
  return response;
}
try {
  assert.equal((await request("tools/list")).error.code, -32600);
  const hello = await request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "nm-test", version: "1" },
  });
  assert.equal(hello.result.capabilities.tools.listChanged, true);
  assert.equal(hello.result.protocolVersion, "2025-11-25");
  send({ method: "notifications/initialized" });
  assert.deepEqual((await request("ping")).result, {});
  assert.deepEqual(
    (await request("tools/list")).result.tools.map((t) => t.name),
    ["get_connection_status"],
  );
  assert.equal(
    (await request("tools/call", { name: "get_connection_status" })).result.structuredContent.data.connected,
    false,
  );
  assert.equal(
    (await request("tools/call", { name: "set_volume", arguments: { percent: 50 } })).result.structuredContent.error
      .code,
    "PERMISSION_DENIED",
  );
  assert.equal(
    (await request("tools/call", { name: "get_connection_status", arguments: { path: "secret" } })).result
      .structuredContent.error.code,
    "INVALID_ARGUMENT",
  );
  // A client can keep a cached catalog from the original preview. These
  // methods must be unknown, even in builds that support manual updates.
  for (const name of [
    "not_a_tool",
    "list_plugins",
    "enable_plugin",
    "disable_plugin",
    "request_install_plugin",
    "request_update_plugin",
    "request_uninstall_plugin",
  ]) {
    assert.equal((await request("tools/call", { name })).error?.code, -32602, name);
  }
  assert.equal((await request("resources/list")).error.code, -32601);
  proc.stdin.end();
  assert.equal((await closed)[0], 0);
  console.log("MCP stdio smoke passed, host off");
} finally {
  clearTimeout(timeout);
  if (proc.exitCode === null) proc.kill();
}
