import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
const config = (platform: string) => JSON.parse(read(`../src-tauri/tauri.${platform}.conf.json`)).bundle;

test("public desktop builds do not require a local notice", () => {
  for (const bundle of [config("windows.release"), config("macos")]) {
    assert.equal(bundle.licenseFile, undefined);
    const hooks = bundle.windows?.nsis?.installerHooks;
    if (hooks) assert.doesNotMatch(read(`../src-tauri/${hooks}`), /MUI_LICENSEPAGE|terms\.nsh/);
  }
});

test("local packaging enables both the offline notice and the Windows agreement checkbox", () => {
  const local = JSON.parse(read("../src-tauri/tauri.local-terms.conf.json"));
  assert.match(local.build.beforeBuildCommand, /--mode local-terms\b/);
  assert.equal(local.bundle.licenseFile, "../legal/NanoMusic.zh-CN.txt");
  const hooks = read(`../src-tauri/${local.bundle.windows.nsis.installerHooks}`);
  assert.match(hooks, /!define MUI_LICENSEPAGE_CHECKBOX\s/);
  assert.match(hooks, /!include .*webview2\.nsh"/);
});

test("Windows packages probe the shipped binary and recheck after WebView2 repair", () => {
  const windows = config("windows.release").windows;
  assert.equal(windows.webviewInstallMode.type, "embedBootstrapper");
  assert.equal(windows.nsis.installerHooks, "installer/webview2.nsh");
  const hooks = read("../src-tauri/installer/webview2.nsh");
  assert.match(hooks, /!macro NSIS_HOOK_PREINSTALL[\s\S]*MAINBINARYSRCPATH/);
  assert.match(hooks, /!insertmacro NM_ProbeWebView[\s\S]*WEBVIEW2BOOTSTRAPPERPATH[\s\S]*\/silent \/install[\s\S]*!insertmacro NM_ProbeWebView[\s\S]*SetErrorLevel 4/);
  assert.doesNotMatch(hooks, /WriteReg|DeleteReg/);
});
