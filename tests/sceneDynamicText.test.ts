import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { evaluateDynamicText, recognizeDynamicTextBinding } from "../src/lib/scene/sceneDynamicText.ts";
import { parseSceneIr } from "../src/lib/scene/sceneIr.ts";
import { configureWpeTextBufferSampling, sceneTextContentBox, sceneTextLayoutLines, sceneTextRasterScale, WPE_TEXT_BUFFER_COLOR_SPACE } from "../src/lib/scene/sceneRuntime.ts";

test("keeps virtual text buffers sharp without exceeding their GPU or pixel budget", () => {
  const wideText = { size: [8119, 224] as [number, number] };
  const ordinary = sceneTextRasterScale(wideText, 16_384);
  const effectInput = sceneTextRasterScale(wideText, 16_384, 2);
  assert.equal(ordinary, 1);
  assert.ok(effectInput > ordinary);
  assert.ok(effectInput <= 2);
  assert.ok(8119 * effectInput <= 16_384);
  assert.ok(8119 * 224 * effectInput * effectInput <= 4_194_304);
});

test("wraps and row-limits WPE raster text before Canvas fillText compression", () => {
  const lines = sceneTextLayoutLines(
    "alpha beta gamma delta epsilon zeta",
    { limitWidth: true, maxWidth: 10, limitRows: true, maxRows: 4, ellipsis: false },
    (line) => line.length,
  );
  assert.deepEqual(lines, ["alpha beta", "gamma", "delta", "epsilon"]);
});

test("treats WPE text padding as effect-buffer margin instead of a content inset", () => {
  assert.deepEqual(sceneTextContentBox(99, 41, [32, 32]), { left: 0, top: 0, right: 99, bottom: 41 });
  assert.deepEqual(sceneTextContentBox(198, 41, [128, 128]), { left: 0, top: 0, right: 198, bottom: 41 });
});

test("keeps generated WPE text buffers in raw UNORM shader space", () => {
  // WPE textbuffer samplers consume render-target bytes directly. This guard
  // prevents a CanvasTexture sRGB decode from making authored dark text nearly
  // black before the circular-text blend shader sees it.
  assert.equal(WPE_TEXT_BUFFER_COLOR_SPACE, "");
});

test("preserves the native single-level linear sampler for virtual WPE text buffers", () => {
  const texture = configureWpeTextBufferSampling(new THREE.Texture());
  assert.equal(texture.generateMipmaps, false);
  assert.equal(texture.minFilter, THREE.LinearFilter);
  assert.equal(texture.magFilter, THREE.LinearFilter);
  assert.equal(texture.anisotropy, 1);
});

test("recognizes and formats a bounded Wallpaper Engine clock without executing its script", () => {
  const source = `
    export function update(value) {
      let time = new Date();
      var hours = time.getHours();
      if (!scriptProperties.use24hFormat) hours %= 12;
      hours = ("00" + hours).slice(-2);
      let minutes = ("00" + time.getMinutes()).slice(-2);
      value = "-" + hours + scriptProperties.delimiter + minutes + "-";
      if (scriptProperties.showSeconds) value += scriptProperties.delimiter + time.getSeconds();
      return value;
    }
  `;
  const binding = recognizeDynamicTextBinding(source, { use24hFormat: false, showSeconds: true, delimiter: ":" });
  assert.deepEqual(binding, {
    kind: "clock",
    use24Hour: false,
    showSeconds: true,
    delimiter: ":",
    layout: "inline",
    leadingZero: true,
    prefix: "-",
    suffixBeforeSeconds: "-",
    refreshMs: 1_000,
  });
  assert.equal(binding && evaluateDynamicText(binding, new Date(2026, 6, 23, 0, 4, 9)), "-12:04-:09");
});

test("recognizes legacy Date spelling and nested Wallpaper Engine clock/date properties", () => {
  const clock = recognizeDynamicTextBinding(`
    export function update(value) {
      let dtime = new Date;
      let hours = dtime.getHours();
      let minutes = ("00" + dtime.getMinutes()).slice(-2);
      if (scriptProperties.clock_format) {
        hours = ("00" + hours).slice(-2);
        value = hours + ":" + minutes;
      }
      return value;
    }
  `, { clock_format: { user: "timeformat", value: true } });
  assert.equal(clock && evaluateDynamicText(clock, new Date(2026, 7, 30, 5, 9)), "05:09");

  const date = recognizeDynamicTextBinding(`
    export function update(value) {
      let date = new Date;
      let day = date.getDate();
      let month = date.getMonth() + 1;
      let year = date.getFullYear();
      value = day + "/" + month + "/" + year;
      if (scriptProperties.date_format) value = month + "/" + day + "/" + year;
      return value;
    }
  `, { date_format: { user: "dateformat", value: true } });
  assert.equal(date && evaluateDynamicText(date, new Date(2026, 7, 30, 5, 9)), "8/30/2026");

  const angle = recognizeDynamicTextBinding(`
    export function update(value) {
      let datetime = new Date;
      return new Vec3(0, 0, datetime.getHours() * 15 + datetime.getMinutes() * 0.25 - 180);
    }
  `, {});
  assert.equal(angle, undefined);
});

test("recognizes clocks that use a ScriptProperty delimiter instead of a string literal", () => {
  const binding = recognizeDynamicTextBinding(`
    export function update(value) {
      let time = new Date();
      var hours = time.getHours();
      if (!scriptProperties.use24hFormat) hours %= 12;
      hours = ("00" + hours).slice(-2);
      let minutes = ("00" + time.getMinutes()).slice(-2);
      value = hours + scriptProperties.delimiter + minutes;
      return value;
    }
  `, { use24hFormat: false, showSeconds: false, delimiter: ":" });
  assert.equal(binding && evaluateDynamicText(binding, new Date(2026, 7, 30, 15, 9)), "03:09");
});

test("maps combined VHS clock and calendar scripts without executing package code", () => {
  const binding = recognizeDynamicTextBinding(`
    export function update(value) {
      let ent = "\\n";
      let time = new Date();
      let months = ['Jan.', 'Feb.', 'Mar.', 'Apr.', 'May.', 'Jun.', 'Jul.', 'Aug.', 'Sep.', 'Oct.', 'Nov.', 'Dec.'];
      var hours = time.getHours();
      if (!scriptProperties.use24hFormat) { var meridiem = hours < 12 ? 'AM' : 'PM'; hours %= 12; if (hours == 0) hours = 12; }
      hours = ("00" + hours).slice(-2);
      let minutes = ("00" + time.getMinutes()).slice(-2);
      value = meridiem + " " + hours + scriptProperties.delimiter + minutes + ent + months[time.getMonth()] + " " + time.getDate() + " " + time.getFullYear();
      return value;
    }
  `, { use24hFormat: { value: false }, delimiter: ":" });
  assert.deepEqual(binding, {
    kind: "clock-calendar",
    use24Hour: false,
    delimiter: ":",
    leadingZero: true,
    monthStyle: "short-dot",
    refreshMs: 60_000,
  });
  assert.equal(binding && evaluateDynamicText(binding, new Date(2026, 7, 30, 15, 6)), "PM 03:06\nAug. 30 2026");
});

test("maps vertical date and Chinese weekday scripts to declarative bindings", () => {
  const verticalDate = recognizeDynamicTextBinding(`
    export function update(value) {
      let time = new Date();
      const year = time.getFullYear().toString();
      const month = (time.getMonth() + 1).toString().padStart(2, '0');
      const day = time.getDate().toString().padStart(2, '0');
      const yearVertical = year.split('').join('\\n');
      const monthVertical = month.split('').join('\\n');
      const dayVertical = day.split('').join('\\n');
      return yearVertical + '\\n\\n' + monthVertical + '\\n\\n' + dayVertical;
    }
  `, {});
  assert.equal(verticalDate?.kind, "ymd-vertical");
  assert.equal(verticalDate && evaluateDynamicText(verticalDate, new Date(2026, 6, 3, 12, 0, 0)), "2\n0\n2\n6\n\n0\n7\n\n0\n3");

  const weekday = recognizeDynamicTextBinding(`
    export function update() {
      const now = new Date();
      const weekdays = { "0": "日", "1": "一", "2": "二", "3": "三", "4": "四", "5": "五", "6": "六" };
      const weekday = \`周\${weekdays[now.getDay()]}\`;
      return weekday.split('').join('\\n');
    }
  `, {});
  assert.deepEqual(weekday, { kind: "weekday", locale: "zh-short", vertical: true, refreshMs: 60_000 });
  assert.equal(weekday && evaluateDynamicText(weekday, new Date(2026, 6, 23, 12, 0, 0)), "周\n四");
});

test("maps configurable day-month-year text and keeps unrelated scripts isolated", () => {
  const dateScript = `
    export function update(value) {
      let date = new Date();
      if (scriptProperties.monthFormat == 2) months = [' JAN ', ' FEB '];
      return date.getDate() + scriptProperties.addDelimiter + months[date.getMonth()] + scriptProperties.addDelimiter + date.getFullYear();
    }
  `;
  const binding = recognizeDynamicTextBinding(dateScript, {
    monthFormat: "2",
    dayFormat: "2",
    showDay: false,
    alignVertical: false,
    useDelimiter: true,
    addDelimiter: "",
  });
  assert.equal(binding?.kind, "calendar-date");
  assert.equal(binding && evaluateDynamicText(binding, new Date(2026, 6, 23, 12, 0, 0)), "23 JUL 2026");

  globalThis.__dynamicTextScriptExecuted = false;
  const ir = parseSceneIr({ objects: [{
    id: 26,
    text: {
      value: "12:34",
      script: `globalThis.__dynamicTextScriptExecuted = true; ${dateScript}`,
      scriptproperties: { monthFormat: "2", showDay: false },
    },
  }] });
  assert.equal(globalThis.__dynamicTextScriptExecuted, false);
  assert.equal(ir.nodes[0].kind === "image" ? ir.nodes[0].rasterText?.dynamicBinding?.kind : undefined, "calendar-date");
  assert.ok(ir.diagnostics.some((item) => item.code === "TextDynamicBindingMapped"));

  const unsupported = recognizeDynamicTextBinding("export function update() { return fetch('https://example.com'); }", {});
  assert.equal(unsupported, undefined);
});

test("maps the Workshop vertical weekday and character date layout", () => {
  const weekday = recognizeDynamicTextBinding(`
    export function update(value) {
      let day = ['S' + nl + 'U' + nl + 'N'];
      let date = new Date();
      if (scriptProperties.showDay == true) return day[date.getDay()];
      return date.getDate() + months[date.getMonth()] + date.getFullYear();
    }
  `, { showDay: true, alignVertical: true, dayFormat: "1", monthFormat: "1" });
  assert.equal(weekday && evaluateDynamicText(weekday, new Date(2026, 7, 30)), "S\nU\nN");

  const date = recognizeDynamicTextBinding(`
    let dtt; let months; let year;
    export function update(value) {
      let date = new Date();
      if (scriptProperties.monthFormat == 2) months = ['AUG'];
      var yearold = date.getFullYear() + "";
      if (scriptProperties.showDay == false) return dtt[date.getDate()] + delimiterValue + months[date.getMonth()] + delimiterValue + year;
    }
  `, { showDay: false, alignVertical: true, useDelimiter: false, monthFormat: "2", dayFormat: "1" });
  assert.equal(date && evaluateDynamicText(date, new Date(2026, 7, 30)), "3\n0\n\nA\nU\nG\n\n2\n0\n2\n6");
});

test("formats Chinese lunar columns through Intl without running the source data table", () => {
  const binding = recognizeDynamicTextBinding(`
    const lunarData = { malicious: (() => { throw new Error('must not run'); })() };
    function getFullLunarDate(date) { return date.getFullYear(); }
    function getGanZhiHour() {}
    function calculateKe() {}
    function createTwoColumns() {}
    export function update() { const now = new Date(); return createTwoColumns(getFullLunarDate(now), getGanZhiHour()); }
  `, {});
  assert.deepEqual(binding, { kind: "lunar-zh-vertical", refreshMs: 60_000 });
  const value = binding && evaluateDynamicText(binding, new Date(2026, 6, 23, 10, 37));
  assert.deepEqual(value?.split("\n").map((line) => line.trimEnd()), ["丙", "午 巳", "年 时", "六 正", "月 二", "初 刻", "十"]);
});

test("extracts only bounded solar-term date literals and formats the event vertically", () => {
  const binding = recognizeDynamicTextBinding(`
    const solarTerms = {
      "2026": { "小暑": "07-07 09:56", "大暑": "07-23 03:12", "恶意": "07-24 00:00" }
    };
    function getCurrentSolarTermOrFestival() {
      const now = new Date();
      now.getFullYear(); now.getMonth(); now.getDate();
    }
    function formatVertical(text) { return text.split('').join('\\n'); }
    export function update() { const event = getCurrentSolarTermOrFestival(); return formatVertical(event); }
  `, {});
  assert.equal(binding?.kind, "solar-term");
  if (!binding || binding.kind !== "solar-term") return;
  assert.deepEqual(binding.dates, { "2026-07-07": "小暑", "2026-07-23": "大暑" });
  assert.equal(evaluateDynamicText(binding, new Date(2026, 6, 23, 10, 37)), "大\n暑");
  assert.equal(evaluateDynamicText(binding, new Date(2026, 6, 24, 10, 37)), " ");
});

declare global {
  // Test sentinel proving source inspection never evaluates the script.
  var __dynamicTextScriptExecuted: boolean;
}
