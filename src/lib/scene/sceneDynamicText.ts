import { parse } from "acorn";

export type DynamicTextBindingIR =
  | {
    kind: "clock";
    use24Hour: boolean;
    showSeconds: boolean;
    delimiter: string;
    layout: "inline" | "lines";
    leadingZero: boolean;
    prefix: string;
    suffixBeforeSeconds: string;
    digitSeparator?: string;
    beforeDelimiter?: string;
    afterDelimiter?: string;
    refreshMs: 1_000 | 60_000;
  }
  | {
    kind: "calendar-date";
    monthFormat: "numeric" | "short" | "long";
    weekdayFormat: "short" | "long";
    showWeekday: boolean;
    alignWeekdayVertical: boolean;
    delimiter: string;
    monthFirst?: boolean;
    verticalCharacters?: boolean;
    refreshMs: 60_000;
  }
  | {
    kind: "clock-calendar";
    use24Hour: boolean;
    delimiter: string;
    leadingZero: boolean;
    monthStyle: "short-dot" | "short" | "numeric";
    refreshMs: 60_000;
  }
  | { kind: "weekday"; locale: "zh-short" | "en-short" | "en-long"; vertical: boolean; uppercase?: boolean; refreshMs: 60_000 }
  | { kind: "weekday-literals"; labels: string[]; refreshMs: 60_000 }
  | { kind: "weekday-month-day"; refreshMs: 60_000 }
  | { kind: "meridiem"; letterSeparator: string; refreshMs: 60_000 }
  | { kind: "day-month"; digitSeparator: string; monthLetterSeparator: string; separator: string; refreshMs: 60_000 }
  | { kind: "time-period"; locale: "zh" | "en"; refreshMs: 60_000 }
  | { kind: "frame-rate"; label: string; refreshMs: number }
  | { kind: "seconds"; suffix: string; hidden: boolean; refreshMs: 1_000 }
  | { kind: "media-field"; field: "title" | "artist"; refreshMs: 1_000 }
  | { kind: "media-progress"; field: "time" | "percent"; refreshMs: 1_000 }
  | { kind: "month-day-weekday"; refreshMs: 60_000 }
  | { kind: "ymd-vertical"; refreshMs: 60_000 }
  | { kind: "lunar-zh-vertical"; refreshMs: 60_000 }
  | { kind: "solar-term"; vertical: boolean; dates: Record<string, string>; refreshMs: 60_000 };

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function booleanProperty(properties: JsonRecord, name: string, fallback: boolean) {
  const candidate = properties[name];
  if (typeof candidate === "boolean") return candidate;
  if (isRecord(candidate) && typeof candidate.value === "boolean") return candidate.value;
  return fallback;
}

function stringProperty(properties: JsonRecord, name: string, fallback: string) {
  const value = properties[name];
  if (typeof value !== "string" && typeof value !== "number") return fallback;
  return String(value).replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 8);
}

/** Reads only a quoted string literal assigned to a named local. Package code
 * is never evaluated; the sole escape admitted here is a Unicode code point. */
function declaredString(scriptSource: string, name: string, fallback = "") {
  const match = new RegExp(`\\b(?:const|let|var)\\s+${name}\\s*=\\s*(["'])([^"'\\r\\n]{0,32})\\1`).exec(scriptSource);
  if (!match) return fallback;
  return match[2].replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))).slice(0, 8);
}

/** Only admit a direct assignment of seven strings in the selected format
 * branch of update. Expressions and nested transforms keep the existing fallback. */
function literalWeekdayLabels(source: string, format: unknown): string[] | undefined {
  if (!source.includes("scriptProperties.dayFormat")) return undefined;
  try {
    const program = parse(source, { ecmaVersion: "latest", sourceType: "module" });
    for (const statement of program.body) {
      const fn = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
      if (fn?.type !== "FunctionDeclaration" || fn.id?.name !== "update") continue;
      for (const branch of fn.body.body) {
        if (branch.type !== "IfStatement" || branch.test.type !== "BinaryExpression") continue;
        const { left, operator, right } = branch.test;
        if (left.type !== "MemberExpression" || left.computed || left.object.type !== "Identifier" || left.object.name !== "scriptProperties"
          || left.property.type !== "Identifier" || left.property.name !== "dayFormat" || right.type !== "Literal"
          || (typeof right.value !== "string" && typeof right.value !== "number")) continue;
        const selected = operator === "===" ? format === right.value : operator === "==" && String(format) === String(right.value);
        if (!selected) continue;
        const body = branch.consequent.type === "BlockStatement" ? branch.consequent.body : [branch.consequent];
        const assignment = body.length === 1 && body[0].type === "ExpressionStatement" ? body[0].expression : undefined;
        if (assignment?.type !== "AssignmentExpression" || assignment.operator !== "=" || assignment.left.type !== "Identifier"
          || assignment.left.name !== "day" || assignment.right.type !== "ArrayExpression" || assignment.right.elements.length !== 7) return undefined;
        const labels: string[] = [];
        for (const entry of assignment.right.elements) {
          if (entry?.type !== "Literal" || typeof entry.value !== "string" || entry.value.length > 128) return undefined;
          labels.push(entry.value);
        }
        return labels;
      }
    }
  } catch {
    // Unsupported syntax leaves package code unevaluated.
  }
  return undefined;
}

/**
 * Recognizes a deliberately small, declarative subset of common Wallpaper Engine
 * date/time text scripts. The source is inspected as text and is never executed.
 */
export function recognizeDynamicTextBinding(scriptSource: unknown, scriptProperties: unknown, userProperties: Readonly<Record<string, unknown>> = {}): DynamicTextBindingIR | undefined {
  if (typeof scriptSource !== "string" || scriptSource.length === 0 || scriptSource.length > 65_536) return undefined;
  if (!/\bfunction\s+update\s*\(/.test(scriptSource)) return undefined;
  if (/\bnow\s*=\s*Date\.now\(\)/.test(scriptSource) && /\bnew Date\(now\)/.test(scriptSource)
    && scriptSource.includes("cachedMinute") && /\breturn\s+text\b/.test(scriptSource)) {
    if (scriptSource.includes("clock_24h") && scriptSource.includes(".getHours()") && scriptSource.includes(".getMinutes()")) {
      return { kind: "clock", use24Hour: userProperties.clock_24h !== false, showSeconds: false,
        delimiter: ":", layout: "inline", leadingZero: true, prefix: "", suffixBeforeSeconds: "", refreshMs: 60_000 };
    }
    if (scriptSource.includes("SUNDAY") && scriptSource.includes("weekdays[day.getDay()]")
      && scriptSource.includes("day.getMonth()") && scriptSource.includes("day.getDate()") && scriptSource.includes(" · ")) {
      return { kind: "month-day-weekday", refreshMs: 60_000 };
    }
  }
  if (/\bfunction\s+mediaPropertiesChanged\s*\(/.test(scriptSource)
    && /\breturn\s+mediaData\s*;?/.test(scriptSource)) {
    if (/mediaData\s*=\s*event\.(?:albumArtist|artist)\b/.test(scriptSource)) {
      return { kind: "media-field", field: "artist", refreshMs: 1_000 };
    }
    if (/mediaData\s*=\s*event\.(?:title|trackTitle)\b/.test(scriptSource)) {
      return { kind: "media-field", field: "title", refreshMs: 1_000 };
    }
  }
  // Wallpaper Engine's bundled scripts commonly use both `new Date()` and
  // the equivalent legacy spelling `new Date`. Keep recognition declarative
  // while accepting both forms.
  if (!/\bnew\s+Date(?:\s*\(\s*\))?\s*[;.]/.test(scriptSource)) return undefined;
  // The editor serializes a fallback next to each project-property link.
  // A scene can enable 24-hour time even when the preset defaults to 12.
  const properties = Object.fromEntries(Object.entries(isRecord(scriptProperties) ? scriptProperties : {}).map(([key, entry]) => {
    if (!isRecord(entry)) return [key, entry];
    const linked = typeof entry.user === "string" ? userProperties[entry.user] : undefined;
    return [key, typeof linked === typeof entry.value && linked !== undefined ? linked : entry.value];
  }));
  const has = (method: string) => scriptSource.includes(`.${method}(`);

  if (has("getTime") && /1000\s*\/\s*\(\s*currentFrame\s*-\s*oldFrame\s*\)/.test(scriptSource)
    && /scriptProperties\.label\s*\+\s*['"] ['"]\s*\+\s*Math\.round\(totFps\)/.test(scriptSource)
    && booleanProperty(properties, "active", true)) {
    const interval = Number.parseInt(String(properties.refreshInterval), 10);
    return { kind: "frame-rate", label: stringProperty(properties, "label", "fps:"),
      refreshMs: Number.isFinite(interval) ? Math.max(100, Math.min(interval, 10_000)) : 500 };
  }

  if (scriptSource.includes("getFullLunarDate") && scriptSource.includes("getGanZhiHour")
    && scriptSource.includes("calculateKe") && scriptSource.includes("createTwoColumns")) {
    return { kind: "lunar-zh-vertical", refreshMs: 60_000 };
  }

  if (scriptSource.includes("getCurrentSolarTermOrFestival") && scriptSource.includes("solarTerms")
    && has("getFullYear") && has("getMonth") && has("getDate")) {
    return {
      kind: "solar-term",
      vertical: /formatVertical\s*\(\s*event\s*\)/.test(scriptSource),
      dates: extractSolarTermDates(scriptSource),
      refreshMs: 60_000,
    };
  }

  const clockTextAssignment = /value\s*=\s*[^;\n]*\bhours\b[^;\n]*\bminutes\b/.test(scriptSource);
  const returnedClockAssembly = /return\s+[^;\n]*\b(?:spacedHours|hours)\b[^;\n]*\b(?:spacedMinutes|minutes)\b/.test(scriptSource);
  const formatsClockString = /(?:slice\s*\(\s*-2|padStart\s*\(\s*2)/.test(scriptSource);
  // A common VHS overlay writes a clock on the first row and a calendar date
  // on the second. It is neither a clock-only nor date-only binding, so map
  // the structural Date API contract before those narrower recognizers. The
  // authored month table only selects punctuation; package code is never run.
  if (has("getHours") && has("getMinutes") && has("getFullYear") && has("getMonth") && has("getDate")
    && clockTextAssignment && /(?:\\n|["']\s*\+\s*ent\s*\+)/.test(scriptSource)) {
    const dottedMonths = /['"]Jan\.['"]/.test(scriptSource) && /['"]Dec\.['"]/.test(scriptSource);
    const namedMonths = dottedMonths || /['"]January['"]/.test(scriptSource) || /['"]Jan['"]/.test(scriptSource);
    return {
      kind: "clock-calendar",
      use24Hour: booleanProperty(properties, "use24hFormat", true),
      delimiter: stringProperty(properties, "delimiter", ":"),
      leadingZero: formatsClockString,
      monthStyle: dottedMonths ? "short-dot" : namedMonths ? "short" : "numeric",
      refreshMs: 60_000,
    };
  }
  if (has("getHours") && has("getMinutes") && !has("getFullYear") && !has("getMonth") && !has("getDate") && !has("getDay")
    && (/(?:value\s*=|return)[^;\n]*["'`]/.test(scriptSource) || ((clockTextAssignment || returnedClockAssembly) && formatsClockString))) {
    const use24Hour = scriptSource.includes("scriptProperties.clock_format")
      ? booleanProperty(properties, "clock_format", true)
      : booleanProperty(properties, "use24hFormat", true);
    const showSeconds = has("getSeconds") && booleanProperty(properties, "showSeconds", false);
    const vertical = /\$\{hours\}\\n\$\{minutes\}/.test(scriptSource);
    const wrapped = /value\s*=\s*["']-["']\s*\+\s*hours/.test(scriptSource) && /minutes\s*\+\s*["']-["']/.test(scriptSource);
    return {
      kind: "clock",
      use24Hour,
      showSeconds,
      delimiter: scriptSource.includes("getDelimiter(scriptProperties.delimiter)")
        ? stringProperty(properties, "delimiter", ":").replace(/^\{(.*)\}$/, "$1")
        : stringProperty(properties, "delimiter", ":"),
      layout: vertical ? "lines" : "inline",
      leadingZero: /padStart\s*\(\s*2|slice\s*\(\s*-2/.test(scriptSource),
      prefix: wrapped ? "-" : "",
      suffixBeforeSeconds: wrapped ? "-" : "",
      ...(declaredString(scriptSource, "numberSpace") ? { digitSeparator: declaredString(scriptSource, "numberSpace") } : {}),
      ...(declaredString(scriptSource, "beforeColon") ? { beforeDelimiter: declaredString(scriptSource, "beforeColon") } : {}),
      ...(declaredString(scriptSource, "afterColon") ? { afterDelimiter: declaredString(scriptSource, "afterColon") } : {}),
      refreshMs: showSeconds ? 1_000 : 60_000,
    };
  }

  if (has("getHours") && !has("getMinutes") && /hours\s*<\s*12/.test(scriptSource)
    && /["']AM["']/.test(scriptSource) && /["']PM["']/.test(scriptSource)) {
    return {
      kind: "meridiem",
      letterSeparator: declaredString(scriptSource, "microSpace"),
      refreshMs: 60_000,
    };
  }

  if (has("getHours") && !has("getMinutes")
    && /hour\s*<\s*2/.test(scriptSource) && /hour\s*<\s*6/.test(scriptSource)
    && /hour\s*<\s*20/.test(scriptSource)) {
    // These Workshop scripts declare both dictionaries in every variant;
    // inspect the table actually selected by the switch/return instead of
    // inferring the locale from strings that merely exist in source.
    const selectsChinese = /(?:kong\s*=\s*shichenC\s*\[|return\s+shichenC\s*\[)/.test(scriptSource);
    const selectsEnglish = /(?:kong\s*=\s*shichenY\s*\[|return\s+shichenY\s*\[)/.test(scriptSource);
    if (selectsChinese !== selectsEnglish) {
      return { kind: "time-period", locale: selectsEnglish ? "en" : "zh", refreshMs: 60_000 };
    }
  }

  if (has("getSeconds") && /slice\s*\(\s*-2\s*\)/.test(scriptSource)
    && /return\s+seconds\s*;?/.test(scriptSource)) {
    return {
      kind: "seconds",
      suffix: /getSeconds\s*\(\s*\)\s*\)\.slice\s*\(\s*-2\s*\)\s*\+\s*["']s["']/.test(scriptSource) ? "s" : "",
      hidden: booleanProperty(properties, "showSeconds", false) || booleanProperty(properties, "showCD", false),
      refreshMs: 1_000,
    };
  }

  if (has("getMonth") && has("getDate") && !has("getFullYear")
    && /\bmonths\s*=\s*\[/.test(scriptSource) && /months\s*\[[^\]]*getMonth/.test(scriptSource)) {
    const monthLetterSeparator = /["']J\\u([0-9a-f]{4})a\\u\1n["']/i.exec(scriptSource);
    return {
      kind: "day-month",
      digitSeparator: declaredString(scriptSource, "spacedDay") || declaredString(scriptSource, "numberSpace") || "\u200A",
      monthLetterSeparator: monthLetterSeparator ? String.fromCharCode(Number.parseInt(monthLetterSeparator[1], 16)) : "",
      separator: /spacedDay\s*\+\s*["'] (["'])?\s*\+\s*months/.test(scriptSource) ? " " : " ",
      refreshMs: 60_000,
    };
  }

  if (has("getFullYear") && has("getMonth") && has("getDate")
    && scriptSource.includes("yearVertical") && scriptSource.includes("monthVertical") && scriptSource.includes("dayVertical")) {
    return { kind: "ymd-vertical", refreshMs: 60_000 };
  }

  if (has("getDay") && /return\s+day\s*\[[^\]]*\.getDay\s*\(\s*\)\s*\]\s*(?:;|})/.test(scriptSource)
    && booleanProperty(properties, "showDay", false)) {
    const labels = literalWeekdayLabels(scriptSource, properties.dayFormat ?? "1");
    if (labels) return { kind: "weekday-literals", labels, refreshMs: 60_000 };
    const longEnglish = stringProperty(properties, "dayFormat", "1") === "2" || /Sunday/.test(scriptSource);
    return {
      kind: "weekday",
      locale: longEnglish ? "en-long" : "en-short",
      vertical: booleanProperty(properties, "alignVertical", false),
      uppercase: /['"]S['"]\s*\+|['"]SUN['"]/.test(scriptSource),
      refreshMs: 60_000,
    };
  }

  if (has("getDay") && !has("getFullYear") && !has("getMonth") && !has("getDate")
    && (scriptSource.includes("weekdays") || scriptSource.includes("days"))) {
    const chinese = scriptSource.includes("周") || /[日一二三四五六]/.test(scriptSource);
    const vertical = /split\s*\(\s*["']{2}\s*\)\s*\.join\s*\(\s*["']\\n["']\s*\)/.test(scriptSource);
    const longEnglish = /Sunday/.test(scriptSource);
    return { kind: "weekday", locale: chinese ? "zh-short" : longEnglish ? "en-long" : "en-short", vertical, refreshMs: 60_000 };
  }

  if (has("getFullYear") && has("getMonth") && has("getDate") && scriptSource.includes("scriptProperties.monthFormat")) {
    const monthValue = stringProperty(properties, "monthFormat", "1");
    const verticalCharacters = booleanProperty(properties, "alignVertical", false)
      && !booleanProperty(properties, "useDelimiter", false)
      && /\bdtt\b/.test(scriptSource);
    return {
      kind: "calendar-date",
      monthFormat: monthValue === "3" ? "long" : monthValue === "2" ? "short" : "numeric",
      weekdayFormat: stringProperty(properties, "dayFormat", "1") === "2" ? "long" : "short",
      showWeekday: has("getDay") && booleanProperty(properties, "showDay", false),
      alignWeekdayVertical: booleanProperty(properties, "alignVertical", false),
      delimiter: booleanProperty(properties, "useDelimiter", false) ? stringProperty(properties, "addDelimiter", "/") : " ",
      ...(verticalCharacters ? { verticalCharacters: true } : {}),
      refreshMs: 60_000,
    };
  }

  if (has("getFullYear") && has("getMonth") && has("getDate") && scriptSource.includes("scriptProperties.date_format")) {
    return {
      kind: "calendar-date",
      monthFormat: "numeric",
      weekdayFormat: "short",
      showWeekday: false,
      alignWeekdayVertical: false,
      delimiter: "/",
      monthFirst: booleanProperty(properties, "date_format", true),
      refreshMs: 60_000,
    };
  }

  return undefined;
}

const SHORT_MONTHS = [" JAN ", " FEB ", " MAR ", " APR ", " MAY ", " JUN ", " JUL ", " AUG ", " SEP ", " OCT ", " NOV ", " DEC "];
const LONG_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const LONG_WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ZH_WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];
const HEAVENLY_STEMS = ["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛", "壬", "癸"];
const EARTHLY_BRANCHES = ["子", "丑", "寅", "卯", "辰", "巳", "午", "未", "申", "酉", "戌", "亥"];
const SOLAR_TERM_NAMES = ["小寒", "大寒", "立春", "雨水", "惊蛰", "春分", "清明", "谷雨", "立夏", "小满", "芒种", "夏至", "小暑", "大暑", "立秋", "处暑", "白露", "秋分", "寒露", "霜降", "立冬", "小雪", "大雪", "冬至"] as const;
const SOLAR_TERM_MINUTES = [0, 21208, 42467, 63836, 85337, 107014, 128867, 150921, 173149, 195551, 218072, 240693, 263343, 285989, 308563, 331033, 353350, 375494, 397447, 419210, 440795, 462224, 483532, 504758] as const;
const SOLAR_TERM_SET = new Set<string>(SOLAR_TERM_NAMES);

const pad2 = (value: number) => String(value).padStart(2, "0");

function extractSolarTermDates(scriptSource: string) {
  const dates: Record<string, string> = {};
  const yearPattern = /["'](19\d{2}|20\d{2}|2100)["']\s*:\s*\{([^}]{1,6000})\}/g;
  let yearCount = 0;
  for (const match of scriptSource.matchAll(yearPattern)) {
    if (yearCount >= 32) break;
    const year = Number(match[1]);
    if (year < 1900 || year > 2100) continue;
    const termPattern = /["']([^"']{2})["']\s*:\s*["'](\d{2})-(\d{2})(?:\s+\d{2}:\d{2})?["']/g;
    let termCount = 0;
    for (const termMatch of match[2].matchAll(termPattern)) {
      if (termCount >= 24 || !SOLAR_TERM_SET.has(termMatch[1])) continue;
      const month = Number(termMatch[2]);
      const day = Number(termMatch[3]);
      const probe = new Date(year, month - 1, day);
      if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== day) continue;
      dates[`${year}-${termMatch[2]}-${termMatch[3]}`] = termMatch[1];
      termCount += 1;
    }
    yearCount += 1;
  }
  return dates;
}

function chineseDayName(day: number) {
  const digits = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
  if (day <= 0 || day > 30) return String(day);
  if (day <= 10) return `初${digits[day]}`;
  if (day < 20) return `十${digits[day - 10]}`;
  if (day === 20) return "二十";
  if (day < 30) return `廿${digits[day - 20]}`;
  return "三十";
}

function vertical(value: string) {
  return value.split("").join("\n");
}

function twoColumns(left: string, right: string) {
  const leftLines = left.split("\n");
  const rightLines = right.split("\n");
  const start = Math.floor((leftLines.length - rightLines.length) / 2);
  return Array.from({ length: Math.max(leftLines.length, rightLines.length) }, (_, index) => {
    const rightIndex = index - start;
    return `${leftLines[index] ?? " "} ${rightIndex >= 0 && rightIndex < rightLines.length ? rightLines[rightIndex] : " "}`;
  }).join("\n").trim();
}

function evaluateChineseLunar(date: Date) {
  try {
    const parts = new Intl.DateTimeFormat("zh-CN-u-ca-chinese", { year: "numeric", month: "long", day: "numeric" }).formatToParts(date);
    const part = (type: string) => parts.find((candidate) => candidate.type === type)?.value;
    const relatedYear = Number(part("relatedYear"));
    const yearName = part("yearName") ?? (Number.isInteger(relatedYear)
      ? `${HEAVENLY_STEMS[(relatedYear - 4) % 10]}${EARTHLY_BRANCHES[(relatedYear - 4) % 12]}`
      : undefined);
    const month = part("month");
    const dayValue = part("day");
    const day = dayValue && /^\d+$/.test(dayValue) ? chineseDayName(Number(dayValue)) : dayValue;
    if (!yearName || !month || !day) throw new Error("Chinese calendar parts unavailable");
    const dateColumn = `${vertical(`${yearName}年`)}\n${vertical(`${month}${day}`)}`;
    const branch = EARTHLY_BRANCHES[Math.floor((date.getHours() + 1) / 2) % 12];
    const totalMinutes = (date.getHours() % 2) * 60 + date.getMinutes();
    const segment = totalMinutes < 60 ? "正" : "初";
    const minuteInSegment = totalMinutes % 60;
    const ke = minuteInSegment < 14.4 ? `${segment}初刻`
      : minuteInSegment < 28.8 ? `${segment}一刻`
        : minuteInSegment < 43.2 ? `${segment}二刻`
          : minuteInSegment < 57.6 ? `${segment}三刻`
            : "小刻";
    return twoColumns(dateColumn, `${vertical(`${branch}时`)}\n${vertical(ke)}`);
  } catch {
    return " ";
  }
}

function approximateSolarTerm(date: Date) {
  const year = date.getFullYear();
  if (year < 1900 || year > 2100) return undefined;
  for (let index = 0; index < SOLAR_TERM_NAMES.length; index += 1) {
    const milliseconds = Date.UTC(1900, 0, 6, 2, 5) + 31_556_925_974.7 * (year - 1900) + SOLAR_TERM_MINUTES[index] * 60_000;
    const termDate = new Date(milliseconds);
    if (termDate.getUTCMonth() === date.getMonth() && termDate.getUTCDate() === date.getDate()) return SOLAR_TERM_NAMES[index];
  }
  return undefined;
}

export function evaluateDynamicText(
  binding: DynamicTextBindingIR,
  date: Date,
  context: { frameRate?: number; media?: { title?: string; artist?: string; positionSeconds?: number; durationSeconds?: number } } = {},
) {
  if (!Number.isFinite(date.getTime())) return "";
  if (binding.kind === "frame-rate") {
    return Number.isFinite(context.frameRate) ? `${binding.label} ${Math.round(context.frameRate!)}` : "";
  }
  if (binding.kind === "month-day-weekday") {
    const weekday = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"][date.getDay()];
    return pad2(date.getMonth() + 1) + " / " + pad2(date.getDate()) + " · " + weekday;
  }
  if (binding.kind === "media-progress") {
    const duration = context.media?.durationSeconds ?? 0;
    if (!(duration > 0)) return "";
    const elapsed = Math.max(0, Math.min(duration, context.media?.positionSeconds ?? 0));
    if (binding.field === "percent") return Math.floor(elapsed / duration * 100) + "%";
    return pad2(Math.floor(elapsed / 60)) + ":" + pad2(Math.floor(elapsed % 60));
  }
  if (binding.kind === "media-field") return String(context.media?.[binding.field] ?? "").slice(0, 2_048);
  if (binding.kind === "seconds") return binding.hidden ? "" : `${pad2(date.getSeconds())}${binding.suffix}`;
  if (binding.kind === "time-period") {
    const hour = date.getHours();
    const index = hour < 2 ? 0 : hour < 6 ? 1 : hour < 8 ? 2 : hour < 11 ? 3 : hour < 13 ? 4 : hour < 17 ? 5 : hour < 20 ? 6 : 7;
    return binding.locale === "zh"
      ? ["凌晨", "夜间", "早晨", "上午", "中午", "下午", "傍晚", "晚上"][index]
      : ["Before dawn", "At night", "Morning", "Morning", "Noon", "Afternoon", "Evening", "Night"][index];
  }
  if (binding.kind === "clock") {
    let hour = date.getHours();
    if (!binding.use24Hour) hour = hour % 12 || 12;
    const separateDigits = (value: string) => binding.digitSeparator ? value.split("").join(binding.digitSeparator) : value;
    const hourText = separateDigits(binding.leadingZero ? pad2(hour) : String(hour));
    const minuteText = separateDigits(pad2(date.getMinutes()));
    const separator = binding.layout === "lines"
      ? "\n"
      : `${binding.beforeDelimiter ?? ""}${binding.delimiter}${binding.afterDelimiter ?? ""}`;
    let result = `${binding.prefix}${hourText}${separator}${minuteText}${binding.suffixBeforeSeconds}`;
    if (binding.showSeconds) result += `${binding.delimiter}${pad2(date.getSeconds())}`;
    return result;
  }
  if (binding.kind === "meridiem") {
    return (date.getHours() < 12 ? "AM" : "PM").split("").join(binding.letterSeparator);
  }
  if (binding.kind === "day-month") {
    const day = pad2(date.getDate()).split("").join(binding.digitSeparator);
    const month = SHORT_MONTHS[date.getMonth()].trim().replace(/^(.)(.*)$/, (_, first: string, rest: string) => `${first}${rest.toLowerCase()}`)
      .split("").join(binding.monthLetterSeparator);
    return `${day}${binding.separator}${month}`;
  }
  if (binding.kind === "clock-calendar") {
    let hour = date.getHours();
    let meridiem = "";
    if (!binding.use24Hour) {
      meridiem = hour < 12 ? "AM " : "PM ";
      hour = hour % 12 || 12;
    }
    const hourText = binding.leadingZero ? pad2(hour) : String(hour);
    const rawMonth = SHORT_MONTHS[date.getMonth()].trim();
    const month = binding.monthStyle === "numeric"
      ? String(date.getMonth() + 1)
      : `${rawMonth.slice(0, 1)}${rawMonth.slice(1).toLowerCase()}${binding.monthStyle === "short-dot" ? "." : ""}`;
    return `${meridiem}${hourText}${binding.delimiter}${pad2(date.getMinutes())}\n${month} ${date.getDate()} ${date.getFullYear()}`;
  }
  if (binding.kind === "ymd-vertical") {
    return `${String(date.getFullYear()).split("").join("\n")}\n\n${pad2(date.getMonth() + 1).split("").join("\n")}\n\n${pad2(date.getDate()).split("").join("\n")}`;
  }
  if (binding.kind === "lunar-zh-vertical") return evaluateChineseLunar(date);
  if (binding.kind === "solar-term") {
    const key = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
    const term = binding.dates[key] ?? approximateSolarTerm(date);
    return term ? (binding.vertical ? vertical(term) : term) : " ";
  }
  if (binding.kind === "weekday") {
    let value = binding.locale === "zh-short"
      ? `周${ZH_WEEKDAYS[date.getDay()]}`
      : binding.locale === "en-long"
        ? LONG_WEEKDAYS[date.getDay()]
        : SHORT_WEEKDAYS[date.getDay()];
    if (binding.uppercase) value = value.toUpperCase();
    return binding.vertical ? value.split("").join("\n") : value;
  }
  if (binding.kind === "weekday-literals") return binding.labels[date.getDay()];
  if (binding.kind === "weekday-month-day") {
    return `${SHORT_WEEKDAYS[date.getDay()].toUpperCase()}   ·   ${pad2(date.getMonth() + 1)} / ${pad2(date.getDate())}`;
  }
  const month = binding.monthFormat === "long"
    ? LONG_MONTHS[date.getMonth()]
    : binding.monthFormat === "short"
      ? SHORT_MONTHS[date.getMonth()]
      : String(date.getMonth() + 1);
  if (binding.verticalCharacters) {
    const day = vertical(pad2(date.getDate()));
    const verticalMonth = vertical(String(month).trim().padStart(binding.monthFormat === "numeric" ? 2 : 0, "0"));
    const year = vertical(String(date.getFullYear()));
    return `${day}\n\n${verticalMonth}\n\n${year}`;
  }
  const dateText = binding.monthFirst
    ? `${month}${binding.delimiter}${date.getDate()}${binding.delimiter}${date.getFullYear()}`
    : `${date.getDate()}${binding.delimiter}${month}${binding.delimiter}${date.getFullYear()}`;
  if (!binding.showWeekday) return dateText;
  const weekday = binding.weekdayFormat === "long" ? LONG_WEEKDAYS[date.getDay()] : SHORT_WEEKDAYS[date.getDay()];
  return `${weekday}${binding.alignWeekdayVertical ? "\n" : ""} ${dateText}`;
}
