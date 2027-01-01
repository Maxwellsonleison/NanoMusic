import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { evaluateDynamicText, recognizeDynamicTextBinding } from "../src/lib/scene/sceneDynamicText.ts";
import { evaluateProperty, parseSceneIr } from "../src/lib/scene/sceneIr.ts";
import { compileRenderGraph } from "../src/lib/scene/sceneRenderGraph.ts";

test("minute-cached clock and weekday labels keep their right edge and expand beyond placeholder bounds", () => {
  const clock = `let cachedMinute = -1, text = '';
    export function update(){const now = Date.now(), d = new Date(now);
    text = (engine.userProperties.clock_24h ? d.getHours() : d.getHours()%12) + ':' + d.getMinutes(); return text;}`;
  const date = `const weekdays=['SUNDAY'];let cachedMinute = -1, text = '';
    export function update(){const now = Date.now(), day = new Date(now);
    text = (day.getMonth() + 1) + ' / ' + day.getDate() + ' · ' + weekdays[day.getDay()]; return text;}`;
  const ir = parseSceneIr({ objects: [clock, date].map((script, i) => ({
    id: String(i), origin: "1100 400 0", text: { script, value: i ? "-- / --" : "00:00" },
    size: "325 137", horizontalalign: "right", pointsize: 28, padding: "32 32",
  })) });
  const when = new Date(2027, 0, 6, 19, 8);
  const labels = ir.nodes.map(node => {
    assert.ok(node.kind === "image" && node.rasterText?.dynamicBinding);
    assert.equal(node.rasterText.horizontalAlign, "right");
    assert.ok(node.size[0] > 325 && node.size[1] > 137);
    return evaluateDynamicText(node.rasterText.dynamicBinding, when);
  });
  assert.deepEqual(labels, ["19:08", "01 / 06 · WEDNESDAY"]);
  assert.equal(evaluateDynamicText(recognizeDynamicTextBinding(clock, {}, { clock_24h: false })!, when), "07:08");
});

test("media dial shows elapsed playback time and bounded progress only for known durations", () => {
  const render = (field: "time" | "percent", positionSeconds: number, durationSeconds = 200) =>
    evaluateDynamicText({ kind: "media-progress", field, refreshMs: 1000 }, new Date(), { media: { positionSeconds, durationSeconds } });
  assert.equal(render("time", 87), "01:27");
  assert.equal(render("percent", 87), "43%");
  assert.equal(render("percent", 250), "100%");
  assert.equal(render("time", 5, 0), "");
});
import { configureWpeTextBufferSampling, sceneCalendarTextWidth, sceneTextContentBox, sceneTextLayoutLines, sceneTextRasterScale, WPE_TEXT_BUFFER_COLOR_SPACE } from "../src/lib/scene/sceneRuntime.ts";

test("measures live calendar labels with the selected font instead of squeezing them into the placeholder", () => {
  const [node] = parseSceneIr({ objects: [{
    id: 10, text: "DAY", size: "368 224", padding: 32, spacing: "2 0", horizontalalign: "center",
  }] }).nodes;
  assert.ok(node.kind === "image" && node.rasterText);
  const text = node.rasterText;
  const measure = (line: string) => line.length * 50;
  text.dynamicBinding = { kind: "weekday-literals", labels: ["F R I", "W E D N E S D A Y"], refreshMs: 60000 };
  assert.equal(sceneCalendarTextWidth(text, "F R I", 368, measure), 850 + 32 + 64);
  assert.equal(sceneCalendarTextWidth({ ...text, limitWidth: true }, "F R I", 368, measure), 368);
  assert.equal(sceneCalendarTextWidth(text, "F R I", 368, () => 20_000), 16_384);
  assert.equal(sceneCalendarTextWidth({ ...text, dynamicBinding: undefined }, "DAY", 368, measure), 368);
});

test("a live frame-rate label waits for a measured sample instead of showing the exported 60 fps", () => {
  const source = `export function update(value) {
    let time = new Date();
    let currentFrame = time.getTime();
    let fps = 1000 / (currentFrame - oldFrame);
    totFps += fps;
    value = scriptProperties.label + ' ' + Math.round(totFps);
    return value;
  }`;
  const binding = recognizeDynamicTextBinding(source, { active: true, label: "fps:", refreshInterval: 500 });
  assert.ok(binding?.kind === "frame-rate");
  assert.equal(binding.refreshMs, 500);
  assert.equal(evaluateDynamicText(binding, new Date()), "");
  assert.equal(evaluateDynamicText(binding, new Date(), { frameRate: 29.98 }), "fps: 30");
  assert.equal(recognizeDynamicTextBinding(source, { active: false }), undefined);
});

test("renders literal scene text with authored whitespace, visibility and backdrop blending", () => {
  const label = "生\nL    I    F    E";
  const ir = parseSceneIr({ objects: [
    { id: 40, text: label, visible: { user: "life", value: true }, colorBlendMode: 23 },
    { id: 41, text: { user: "caption", value: "default" } },
  ] });
  const [literal, bound] = ir.nodes;
  assert.ok(literal.kind === "image" && literal.rasterText);
  assert.equal(literal.rasterText.value, label);
  assert.equal(evaluateProperty(literal.rasterText.valueProperty, 0, {}), label);
  assert.equal(evaluateProperty(literal.visible, 0, { life: false }), false);
  const blend = compileRenderGraph(ir).passes.find(pass => pass.nodeId === "40" && pass.kind === "color-blend");
  assert.equal(blend?.colorBlendMode, 23);
  assert.ok(bound.kind === "image" && bound.rasterText);
  assert.equal(evaluateProperty(bound.rasterText.valueProperty, 0, { caption: "updated" }), "updated");
});

test("text can be the primary visual on a clear backdrop without hiding a broken image layer", () => {
  const caption = { id: "caption", text: "12:30", size: "100 40" };
  assert.equal(parseSceneIr({ objects: [caption] }).primaryLayerId, "caption");
  assert.equal(parseSceneIr({ objects: [{ ...caption, visible: false }] }).primaryLayerId, undefined);
  assert.equal(parseSceneIr({ objects: [caption, { id: "bg", image: "missing.json" }] }).primaryLayerId, undefined);
});

test("shared clock readers use the matching controller, wall clock and layout settings", () => {
  const controller = `let info=shared.widget;
    timeText=two(o.hour24?h:(h%12||12))+':'+two(t.getMinutes());
    dateText=days[t.getDay()]+'   ·   '+two(t.getMonth()+1)+' / '+two(t.getDate());
    info.time=timeText;info.date=dateText;info.half=half;`;
  const scene = { objects: [
    { id: 1, solid: true, visible: { script: controller, value: true } },
    ...["time", "date", "half", "time"].map((field, i) => ({
      id: i + 2, size: field === "half" ? "2 2" : "512 128", visible: { script: "const n=shared.widget;return n.clock>.001;", value: true },
      text: { script: `const n=shared.${i === 3 ? "other" : "widget"};return n.${field};`, value: "placeholder" },
    })),
  ] };
  const ir = parseSceneIr(scene, undefined, {}, { hour24: { value: false }, layout: { value: "2" } } as never);
  const values = ir.nodes.slice(1).map(node => {
    assert.ok(node.kind === "image" && node.rasterText);
    assert.equal(evaluateProperty(node.visible), false);
    const binding = node.rasterText.dynamicBinding;
    if (binding?.kind === "meridiem") assert.ok(node.size[0] > 2 && node.size[1] > 2);
    return binding && evaluateDynamicText(binding, new Date(2027, 0, 1, 15, 7));
  });
  assert.deepEqual(values, ["03:07", "FRI   ·   01 / 01", "PM", undefined]);
});

test("complete calendar labels retain their date when they also return a weekday", () => {
  const source = `export function update(value) { let date=new Date();
    let day=['Sunday']; let month=scriptProperties.monthFormat;
    return day[date.getDay()]+' '+date.getDate()+'/'+date.getMonth()+'/'+date.getFullYear(); }`;
  const binding = recognizeDynamicTextBinding(source, { showDay: true, monthFormat: "1", dayFormat: "2", useDelimiter: true, addDelimiter: "/" });
  assert.equal(binding?.kind, "calendar-date");
  assert.equal(binding && evaluateDynamicText(binding, new Date(2026, 9, 22)), "Thursday 22/10/2026");
});

test("selected seven-literal weekday tables preserve authored punctuation, spacing and case", () => {
  const script = `export function update() {
    let day;
    if (scriptProperties.dayFormat == 1) day = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
    if (scriptProperties.dayFormat == 2) {
      day = ['| S U N |', '| M O N |', '| T U E |', '| W E D |', '| T H U |', '| F R I |', '| S A T |'];
    }
    let date = new Date(); return day[date.getDay()];
  }`;
  const evaluate = (source: string, format: string) => {
    const binding = recognizeDynamicTextBinding(source, { showDay: true, dayFormat: format, alignVertical: true });
    return binding && evaluateDynamicText(binding, new Date(2026, 11, 1));
  };
  assert.equal(evaluate(script, "1"), "Tu");
  assert.equal(evaluate(script, "2"), "| T U E |");
  for (const invalid of ["makeLabel()", "'T' + 'ue'", "`Tu${value}`", "...parts", ""]) {
    const binding = recognizeDynamicTextBinding(script.replace("'| T U E |'", invalid), { showDay: true, dayFormat: "2" });
    assert.notEqual(binding?.kind, "weekday-literals");
  }
});

test("clock labels unwrap authored delimiter braces", () => {
  const source = `let delimiter=getDelimiter(scriptProperties.delimiter);
    export function update(value) { let time=new Date();
      let hours=("00"+time.getHours()).slice(-2);
      let minutes=("00"+time.getMinutes()).slice(-2);
      let seconds=time.getSeconds();value='';return hours+delimiter+minutes+delimiter+seconds; }`;
  const binding = recognizeDynamicTextBinding(source, { delimiter: "{:}", showSeconds: true });
  assert.equal(binding && evaluateDynamicText(binding, new Date(2026, 9, 22, 12, 34, 56)), "12:34:56");
});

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
  const linked = recognizeDynamicTextBinding(source, {
    use24hFormat: { user: "format", value: false }, showSeconds: { user: "seconds", value: true },
    delimiter: { user: "sep", value: ":" },
  }, { format: true, seconds: false, sep: "." });
  assert.equal(linked && evaluateDynamicText(linked, new Date(2027, 0, 1, 15, 33)), "-15.33-");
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

test("maps spaced clock, meridiem, and day-month text used by Workshop 3493992395", () => {
  const clock = recognizeDynamicTextBinding(`
    export var scriptProperties = createScriptProperties().addCheckbox({ name: 'use24hFormat', value: true }).addText({ name: 'delimiter', value: ':' }).finish();
    export function update(value) {
      let time = new Date();
      var hours = time.getHours();
      const numberSpace = '\\u200B';
      const beforeColon = '\\u200A';
      const afterColon = '\\u200A';
      hours = ("00" + hours).slice(-2);
      let spacedHours = hours.toString().split('').join(numberSpace);
      let minutes = ("00" + time.getMinutes()).slice(-2);
      let spacedMinutes = minutes.split('').join(numberSpace);
      return spacedHours + beforeColon + scriptProperties.delimiter + afterColon + spacedMinutes;
    }
  `, { use24hFormat: true, delimiter: ":" });
  assert.equal(clock?.kind, "clock");
  assert.equal(clock && evaluateDynamicText(clock, new Date(2026, 8, 1, 2, 7)), `0\u200B2\u200A:\u200A0\u200B7`);

  const meridiem = recognizeDynamicTextBinding(`
    export function update(value) {
      let time = new Date();
      var hours = time.getHours();
      const microSpace = '\\u200A';
      const meridiem = hours < 12 ? 'AM' : 'PM';
      return meridiem.split('').join(microSpace);
    }
  `, {});
  assert.deepEqual(meridiem, { kind: "meridiem", letterSeparator: "\u200A", refreshMs: 60_000 });
  assert.equal(meridiem && evaluateDynamicText(meridiem, new Date(2026, 8, 1, 14, 7)), `P\u200AM`);

  const date = recognizeDynamicTextBinding(`
    export function update(value) {
      let time = new Date();
      let months = ['J\\u200Aa\\u200An', 'F\\u200Ae\\u200Ab', 'M\\u200Aa\\u200Ar', 'A\\u200Ap\\u200Ar', 'M\\u200Aa\\u200Ay', 'J\\u200Au\\u200An', 'J\\u200Au\\u200Al', 'A\\u200Au\\u200Ag', 'S\\u200Ae\\u200Ap', 'O\\u200Ac\\u200At', 'N\\u200Ao\\u200Av', 'D\\u200Ae\\u200Ac'];
      const day = ("0" + time.getDate()).slice(-2);
      const spacedDay = day.split('').join('\\u200A');
      return spacedDay + ' ' + months[time.getMonth()];
    }
  `, {});
  assert.deepEqual(date, { kind: "day-month", digitSeparator: "\u200A", monthLetterSeparator: "\u200A", separator: " ", refreshMs: 60_000 });
  assert.equal(date && evaluateDynamicText(date, new Date(2026, 8, 1, 14, 7)), `0\u200A1 S\u200Ae\u200Ap`);
});

test("maps Workshop 2902406982 time-period, seconds, and player metadata text", () => {
  const period = recognizeDynamicTextBinding(`
    let shichenC = {1:'凌晨',2:'夜间',3:'早晨',4:'上午',5:'中午',6:'下午',7:'傍晚',8:'晚上'};
    export function update(value) {
      let hour = new Date().getHours();
      let timeTag = hour < 2 ? 'lingchen' : hour < 6 ? 'yejian' : hour < 8 ? 'zaochen' : hour < 11 ? 'shangwu' : hour < 13 ? 'zhongwu' : hour < 17 ? 'xiawu' : hour < 20 ? 'bangwan' : 'wanshang';
      return shichenC[timeTag];
    }
  `, {});
  assert.deepEqual(period, { kind: "time-period", locale: "zh", refreshMs: 60_000 });
  assert.equal(period && evaluateDynamicText(period, new Date(2026, 8, 1, 14, 35, 20)), "下午");
  const englishPeriod = recognizeDynamicTextBinding(`
    let shichenC = {1:'凌晨',6:'下午'};
    let shichenY = {1:'Before dawn',6:'Afternoon'};
    export function update(value) {
      let hour = new Date().getHours();
      let timeTag = hour < 2 ? 1 : hour < 6 ? 2 : hour < 8 ? 3 : hour < 11 ? 4 : hour < 13 ? 5 : hour < 17 ? 6 : hour < 20 ? 7 : 8;
      return shichenY[timeTag];
    }
  `, {});
  assert.deepEqual(englishPeriod, { kind: "time-period", locale: "en", refreshMs: 60_000 });

  const seconds = recognizeDynamicTextBinding(`
    export function update(value) {
      let time = new Date();
      let seconds = ("00" + time.getSeconds()).slice(-2) + 's';
      if (scriptProperties.showSeconds) seconds = '\\0';
      if (scriptProperties.showCD) seconds = '\\0';
      return seconds;
    }
  `, { showSeconds: false, showCD: false });
  assert.deepEqual(seconds, { kind: "seconds", suffix: "s", hidden: false, refreshMs: 1_000 });
  assert.equal(seconds && evaluateDynamicText(seconds, new Date(2026, 8, 1, 14, 35, 7)), "07s");

  const title = recognizeDynamicTextBinding(`
    var mediaData = "";
    export function update(value) { return mediaData; }
    export function mediaPropertiesChanged(event) { mediaData = event.title; }
  `, {});
  const artist = recognizeDynamicTextBinding(`
    var mediaData = "";
    export function update(value) { return mediaData; }
    export function mediaPropertiesChanged(event) { mediaData = event.albumArtist; }
  `, {});
  assert.deepEqual(title, { kind: "media-field", field: "title", refreshMs: 1_000 });
  assert.deepEqual(artist, { kind: "media-field", field: "artist", refreshMs: 1_000 });
  assert.equal(title && evaluateDynamicText(title, new Date(), { media: { title: "Nano Song", artist: "Nano Artist" } }), "Nano Song");
  assert.equal(artist && evaluateDynamicText(artist, new Date(), { media: { title: "Nano Song", artist: "Nano Artist" } }), "Nano Artist");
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
