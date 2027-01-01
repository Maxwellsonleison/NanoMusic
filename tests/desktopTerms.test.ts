import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
const config = (platform: string) => JSON.parse(read(`../src-tauri/tauri.${platform}.conf.json`)).bundle;

test("desktop packages use the same notice and Windows requires an explicit choice", () => {
  const windows = config("windows.release");
  for (const bundle of [windows, config("macos")]) {
    assert.equal(bundle.licenseFile, "../legal/NanoMusic.zh-CN.txt");
  }
  const hooks = read(`../src-tauri/${windows.windows.nsis.installerHooks}`);
  assert.match(hooks, /!define MUI_LICENSEPAGE_CHECKBOX\s/);
  assert.match(hooks, /同意软件使用协议，并已阅读个人信息声明/);
});

test("settings can display both complete documents and their shared notice offline", () => {
  const terms = read("../legal/NanoMusic.zh-CN.txt");
  const sections = terms.trim().split(/\r?\n\r?\n(?=[一二]、NanoMusic )/);
  assert.equal(sections.length, 3);
  const [notice, agreement, privacy] = sections;
  assert.match(notice, /Fourth Studio/);
  assert.match(agreement, /软件使用协议/);
  assert.match(agreement, /争议/);
  assert.match(privacy, /个人信息收集与处理许可声明/);
  assert.match(privacy, /年度归档/);
  assert.match(privacy, /撤回同意/);
  assert.match(privacy, /未成年人/);
});
