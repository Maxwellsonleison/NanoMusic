import assert from "node:assert/strict";
import { test } from "node:test";
import { webView2Sample } from "./webview2-process-observation.mjs";

const executable = "C:\\QA\\nanomusic-renderer-qa.exe";
const profile = "C:\\QA 用户\\profile";
const browserCommand = `msedgewebview2.exe --user-data-dir="${profile}"`;
const host = { pid: 40, parentPid: 1, startedAt: 100, executable, name: "nanomusic-renderer-qa.exe", workingSetBytes: 4096 };
const webview = (pid, parentPid, startedAt, commandLine) => ({
  pid, parentPid, startedAt, commandLine, name: "msedgewebview2.exe", workingSetBytes: 2048, privateBytes: 3072,
});

test("attributes only the isolated WebView2 profile and its children", () => {
  const rows = [
    host,
    webview(41, 40, 110, browserCommand),
    webview(42, 41, 120, `${browserCommand} "--type=renderer"`),
    webview(43, 41, 120, 'msedgewebview2.exe --type="gpu-process"'),
    webview(44, 41, 120, "msedgewebview2.exe --type=utility"),
    webview(45, 44, 130, "msedgewebview2.exe --type=renderer"),
    webview(50, 40, 110, `msedgewebview2.exe --user-data-dir="${profile}-other"`),
    webview(51, 50, 120, "msedgewebview2.exe --type=renderer"),
    webview(52, 41, 120, `msedgewebview2.exe --type=renderer --user-data-dir="${profile}-other"`),
    webview(53, 52, 130, "msedgewebview2.exe --type=renderer"),
    webview(54, 44, 115, "msedgewebview2.exe --type=renderer"),
    webview(55, 41, 90, "msedgewebview2.exe --type=renderer"),
    webview(56, 57, 140, "msedgewebview2.exe --type=renderer"),
    webview(57, 56, 140, "msedgewebview2.exe --type=utility"),
  ];
  const sample = webView2Sample(rows, 40, "c:/qa/nanomusic-renderer-qa.exe", profile.toUpperCase());
  assert.deepEqual(sample.map(({ pid, kind }) => [pid, kind]), [
    [40, "host"], [41, "browser"], [42, "renderer"], [43, "gpu"], [44, "utility"], [45, "renderer"],
  ]);
  assert.deepEqual(sample[2], { pid: 42, parentPid: 41, startedAt: 120, kind: "renderer", rssKiB: 2, privateKiB: 3 });
});

test("requires the exact host executable and one browser per profile", () => {
  const root = webview(41, 40, 110, `msedgewebview2.exe "--user-data-dir=${profile}"`);
  const rows = [host, root];
  assert.deepEqual(webView2Sample(rows, 40, "C:\\other\\nanomusic-renderer-qa.exe", profile), []);
  assert.deepEqual(webView2Sample(rows, 999, executable, profile), []);
  assert.deepEqual(webView2Sample(rows, 40, executable, profile).map(row => row.kind), ["host", "browser"]);
  rows.push(webview(50, 1, 120, browserCommand));
  assert.deepEqual(webView2Sample(rows, 40, executable, profile).map(row => row.kind), ["host"]);
});

test("attributes WebView2's EBWebView directory without mixing profiles", () => {
  const embedded = profile + "\\EBWebView";
  const command = directory => `msedgewebview2.exe "--user-data-dir=${directory}"`;
  const rows = [
    host,
    webview(41, 40, 110, command(embedded)),
    webview(42, 41, 120, `${command(embedded)} --type=renderer`),
    webview(43, 41, 120, `${command(profile)} --type=renderer`),
    webview(44, 40, 110, command(embedded + "-other")),
  ];
  assert.deepEqual(webView2Sample(rows, 40, executable, profile).map(row => row.pid), [40, 41, 42]);
  rows.push(webview(45, 40, 110, command(profile)));
  assert.deepEqual(webView2Sample(rows, 40, executable, profile).map(row => row.pid), [40]);
});
