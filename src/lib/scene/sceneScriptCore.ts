import { parse } from "acorn";

import type { RuntimeProperty } from "./sceneIr.ts";
import type { SceneAudioFrame } from "./sceneAudioBridge.ts";
import { createSceneScriptMediaSnapshot, validateSceneScriptMutations } from "./sceneScriptCompatibility.ts";
import type { SceneScriptMediaSnapshot } from "./sceneScriptCompatibility.ts";
import { fingerprintSceneScript } from "./sceneScriptInventory.ts";
import type { SceneScriptBindingInventory, SceneScriptInventory } from "./sceneScriptInventory.ts";
import { cloneBoundedModuleState, compileBoundedScriptModule, createBoundedModuleState, invokeBoundedScript } from "./sceneScriptVm.ts";
import type { BoundedScriptModule } from "./sceneScriptVm.ts";

type AstNode = { type: string; [key: string]: any };
type CoreValue = number | boolean | string | null | undefined | CoreValue[] | SafeDate | SafeObject;
type SafeObject = { readonly kind: "engine" | "script-properties" | "math"; readonly values?: Readonly<Record<string, unknown>> };
type SafeDate = { readonly kind: "date"; readonly value: Date };
type CoreProgram = { body: AstNode[]; vm?: BoundedScriptModule };
type CoreEntry = {
  mode: "core";
  binding: SceneScriptBindingInventory;
  property: Extract<RuntimeProperty<unknown>, { kind: "script" }>;
  program: CoreProgram;
  shadowValue: unknown;
  lastTick: number;
  faults: number;
  disabled: boolean;
  moduleState: Record<string, unknown>;
};
type MediaEventHandler = "mediaStatusChanged" | "mediaPlaybackChanged" | "mediaPlaybackStateChanged" | "mediaPropertiesChanged" | "mediaTimelineChanged";
type MediaEventEntry = {
  mode: "media-event-vm";
  binding: SceneScriptBindingInventory;
  property: Extract<RuntimeProperty<unknown>, { kind: "script" }>;
  program: CoreProgram;
  shadowValue: unknown;
  lastTick: number;
  faults: number;
  disabled: boolean;
  moduleState: Record<string, unknown>;
  handlerFaults: Partial<Record<MediaEventHandler, number>>;
};
type InputEventHandler = "cursorEnter" | "cursorLeave" | "cursorMove" | "cursorDown" | "cursorUp" | "cursorClick";
type InputEventVmEntry = {
  mode: "input-event-vm";
  binding: SceneScriptBindingInventory;
  property: Extract<RuntimeProperty<unknown>, { kind: "script" }>;
  program: CoreProgram;
  shadowValue: unknown;
  lastTick: number;
  faults: number;
  disabled: boolean;
  moduleState: Record<string, unknown>;
  handlerFaults: Partial<Record<InputEventHandler | "init", number>>;
  hovered: boolean;
  pressed: boolean;
};
type AudioEntry = {
  mode: "audio-response";
  binding: SceneScriptBindingInventory;
  property: Extract<RuntimeProperty<unknown>, { kind: "script" }>;
  initialScalar: number;
  smoothValue: number;
  lastTick: number;
  faults: number;
  disabled: boolean;
};
type InputEntry = {
  mode: "origin-drag";
  binding: SceneScriptBindingInventory;
  property: Extract<RuntimeProperty<unknown>, { kind: "script" }>;
  gateProperty?: string;
  dragOffset: [number, number, number];
  dragging: boolean;
};
type HoverEntry = {
  mode: "hover-scale";
  binding: SceneScriptBindingInventory;
  property: Extract<RuntimeProperty<unknown>, { kind: "script" }>;
  initialScale: [number, number, number];
  hovered: boolean;
};
type MediaEntry = {
  mode: "media-text";
  binding: SceneScriptBindingInventory;
  property: Extract<RuntimeProperty<unknown>, { kind: "script" }>;
  field: "title" | "artist" | "album" | "currentLyric" | "playbackState" | "positionText" | "durationText" | "playing" | "progress";
};
type AudioClickEntry = {
  mode: "double-click-audio";
  binding: SceneScriptBindingInventory;
  property: Extract<RuntimeProperty<unknown>, { kind: "script" }>;
  layerName: string;
  lastClickSeconds: number;
};
type RuntimeEntry = CoreEntry | MediaEventEntry | InputEventVmEntry | AudioEntry | InputEntry | HoverEntry | MediaEntry | AudioClickEntry;

export type SceneScriptClockMode = "fixed-deterministic" | "render-synchronized";

export type SceneScriptCoreRegistration = {
  status: "mapped" | "translated" | "deferred" | "rejected";
  profile?: "core" | "media-event-vm" | "input-event-vm" | "audio-response-16" | "origin-drag" | "hover-scale" | "media-text" | "media-playback" | "media-timeline" | "double-click-audio";
  bindingId?: string;
  reason?: string;
};

const FIXED_HZ = 60;
const MAX_ACTIVE_BINDINGS = 128;
const MAX_AST_NODES = 1_024;
const MAX_AST_DEPTH = 32;
const MAX_OPERATIONS_PER_UPDATE = 2_048;
const MAX_ARRAY_LENGTH = 128;
const MAX_STRING_LENGTH = 8_192;
const MAX_ABSOLUTE_NUMBER = 1_000_000;
const FORBIDDEN_MEMBER_NAMES = new Set(["__proto__", "prototype", "constructor"]);
const BINARY_OPERATORS = new Set(["+", "-", "*", "/", "%", "<", "<=", ">", ">=", "==", "!=", "===", "!=="]);
const LOGICAL_OPERATORS = new Set(["&&", "||"]);
const UNARY_OPERATORS = new Set(["!", "+", "-"]);
const ASSIGNMENT_OPERATORS = new Set(["=", "+=", "-=", "*=", "/="]);
const DATE_METHODS = new Set(["getSeconds", "getMinutes", "getHours", "getDay", "getDate", "getMonth", "getFullYear", "getTime"]);
const STRING_METHODS = new Set(["slice", "substring", "split", "padStart", "padEnd", "toUpperCase", "toLowerCase", "trim", "toString"]);
const ARRAY_METHODS = new Set(["join", "slice"]);
const MATH_METHODS = new Set(["abs", "min", "max", "floor", "ceil", "round", "sin", "cos", "tan", "pow", "sqrt"]);
const MEDIA_EVENT_HANDLERS = [
  "mediaStatusChanged",
  "mediaPlaybackChanged",
  "mediaPlaybackStateChanged",
  "mediaPropertiesChanged",
  "mediaTimelineChanged",
] as const satisfies readonly MediaEventHandler[];
const INPUT_EVENT_HANDLERS = ["cursorEnter", "cursorLeave", "cursorMove", "cursorDown", "cursorUp", "cursorClick"] as const satisfies readonly InputEventHandler[];

class CoreFault extends Error {}

function node(value: unknown): AstNode {
  if (!value || typeof value !== "object" || typeof (value as { type?: unknown }).type !== "string") throw new CoreFault("invalid AST node");
  return value as AstNode;
}

function staticMemberName(member: AstNode) {
  if (!member.computed && node(member.property).type === "Identifier") return String(node(member.property).name);
  if (member.computed && node(member.property).type === "Literal") return String(node(member.property).value);
  return undefined;
}

function validateAst(root: AstNode) {
  let count = 0;
  const visitExpression = (expressionValue: unknown, depth: number): void => {
    if (depth > MAX_AST_DEPTH || ++count > MAX_AST_NODES) throw new CoreFault("AST budget exceeded");
    const expression = node(expressionValue);
    if (expression.type === "Literal" || expression.type === "Identifier") return;
    if (expression.type === "ArrayExpression") {
      if (!Array.isArray(expression.elements) || expression.elements.length > MAX_ARRAY_LENGTH) throw new CoreFault("array literal limit exceeded");
      expression.elements.forEach((item: unknown) => visitExpression(item, depth + 1));
      return;
    }
    if (expression.type === "BinaryExpression") {
      if (!BINARY_OPERATORS.has(String(expression.operator))) throw new CoreFault(`operator ${String(expression.operator)} is not allowed`);
      visitExpression(expression.left, depth + 1); visitExpression(expression.right, depth + 1); return;
    }
    if (expression.type === "LogicalExpression") {
      if (!LOGICAL_OPERATORS.has(String(expression.operator))) throw new CoreFault(`operator ${String(expression.operator)} is not allowed`);
      visitExpression(expression.left, depth + 1); visitExpression(expression.right, depth + 1); return;
    }
    if (expression.type === "UnaryExpression") {
      if (!UNARY_OPERATORS.has(String(expression.operator))) throw new CoreFault(`operator ${String(expression.operator)} is not allowed`);
      visitExpression(expression.argument, depth + 1); return;
    }
    if (expression.type === "ConditionalExpression") {
      visitExpression(expression.test, depth + 1); visitExpression(expression.consequent, depth + 1); visitExpression(expression.alternate, depth + 1); return;
    }
    if (expression.type === "MemberExpression") {
      const name = staticMemberName(expression);
      if (name && FORBIDDEN_MEMBER_NAMES.has(name)) throw new CoreFault(`member ${name} is forbidden`);
      visitExpression(expression.object, depth + 1);
      if (expression.computed) visitExpression(expression.property, depth + 1);
      return;
    }
    if (expression.type === "CallExpression") {
      if (!Array.isArray(expression.arguments) || expression.arguments.length > 8) throw new CoreFault("call argument limit exceeded");
      const callee = node(expression.callee);
      if (callee.type === "Identifier") {
        if (callee.name !== "Vec2" && callee.name !== "Vec3") throw new CoreFault(`call ${String(callee.name)} is not allowed`);
      } else if (callee.type === "MemberExpression") {
        const name = staticMemberName(callee);
        if (!name || FORBIDDEN_MEMBER_NAMES.has(name)) throw new CoreFault("dynamic method calls are not allowed");
        visitExpression(callee.object, depth + 1);
      } else throw new CoreFault("call target is not allowed");
      expression.arguments.forEach((argument: unknown) => visitExpression(argument, depth + 1));
      return;
    }
    if (expression.type === "NewExpression") {
      const callee = node(expression.callee);
      if (callee.type !== "Identifier" || callee.name !== "Date" || !Array.isArray(expression.arguments) || expression.arguments.length !== 0) throw new CoreFault("only new Date() is allowed");
      return;
    }
    throw new CoreFault(`expression ${expression.type} is not supported`);
  };
  const visitStatement = (statementValue: unknown, depth: number): void => {
    if (depth > MAX_AST_DEPTH || ++count > MAX_AST_NODES) throw new CoreFault("AST budget exceeded");
    const statement = node(statementValue);
    if (statement.type === "VariableDeclaration") {
      for (const declarationValue of statement.declarations as unknown[]) {
        const declaration = node(declarationValue);
        if (node(declaration.id).type !== "Identifier") throw new CoreFault("destructuring is not supported");
        if (declaration.init) visitExpression(declaration.init, depth + 1);
      }
      return;
    }
    if (statement.type === "ExpressionStatement") {
      const expression = node(statement.expression);
      if (expression.type !== "AssignmentExpression" || !ASSIGNMENT_OPERATORS.has(String(expression.operator))) throw new CoreFault("only assignment expression statements are allowed");
      const target = node(expression.left);
      if (target.type === "MemberExpression") {
        const object = node(target.object);
        const name = staticMemberName(target);
        if (object.type !== "Identifier" || object.name !== "value" || !name || !["x", "y", "z", "w"].includes(name)) throw new CoreFault("only value vector components are writable");
      } else if (target.type !== "Identifier") throw new CoreFault("assignment target is not allowed");
      visitExpression(expression.right, depth + 1);
      return;
    }
    if (statement.type === "ReturnStatement") {
      if (statement.argument) visitExpression(statement.argument, depth + 1);
      return;
    }
    throw new CoreFault(`statement ${statement.type} is not supported`);
  };
  root.body.forEach((statement: unknown) => visitStatement(statement, 0));
}

export function compileSceneScriptCore(source: string): { program?: CoreProgram; reason?: string } {
  const lowered = compileBoundedScriptModule(source);
  if (!lowered.module) return { reason: lowered.reason ?? "VM lowering failed" };
  if (!lowered.module.functions.update) return { reason: "export function update(value) was not found" };
  return { program: { body: [], vm: lowered.module } };
  /* Legacy AST compiler retained temporarily as a diagnostic fallback reference.
  try {
    if (source.length === 0 || source.length > 65_536) throw new CoreFault("source length is outside the Core limit");
    const program = parse(source, { ecmaVersion: "latest", sourceType: "module" }) as unknown as AstNode;
    let update: AstNode | undefined;
    for (const statementValue of program.body as unknown[]) {
      const statement = node(statementValue);
      const declaration = statement.type === "ExportNamedDeclaration" && statement.declaration ? node(statement.declaration) : statement;
      if (declaration.type === "FunctionDeclaration" && node(declaration.id).name === "update") update = declaration;
    }
    if (!update) throw new CoreFault("export function update(value) was not found");
    if (!Array.isArray(update.params) || update.params.length !== 1 || node(update.params[0]).type !== "Identifier" || node(update.params[0]).name !== "value") throw new CoreFault("update must accept exactly one value parameter");
    const body = node(update.body);
    if (body.type !== "BlockStatement" || !Array.isArray(body.body)) throw new CoreFault("update body is invalid");
    const compiled = { body: body.body as AstNode[] };
    validateAst(compiled as unknown as AstNode);
    return { program: compiled };
  } catch (error) {
    return { reason: error instanceof Error ? error.message : String(error) };
  }
  */
}

export function recognizeSceneScriptAudioResponse(source: string) {
  if (source.length === 0 || source.length > 65_536) return false;
  try { parse(source, { ecmaVersion: "latest", sourceType: "module" }); } catch { return false; }
  return /engine\.registerAudioBuffers\s*\(\s*engine\.AUDIO_RESOLUTION_16\s*\)/.test(source)
    && /audioBuffer\.average\s*\[\s*scriptProperties\.frequency\s*\]/.test(source)
    && /scriptProperties\.smoothing/.test(source)
    && /scriptProperties\.minvalue/.test(source)
    && /scriptProperties\.maxvalue/.test(source)
    && /smoothValue\s*\+=/.test(source)
    && /export\s+function\s+init\s*\(\s*value\s*\)/.test(source)
    && /typeof\s+value\s*===?\s*["']number["']/.test(source)
    && /initialValue\s*=\s*\([^;]+\)\s*\?\s*value\s*:\s*value\.x/.test(source)
    && /export\s+function\s+update\s*\(\s*\)/.test(source)
    && /return\s+initialValue\s*\*\s*\(\s*smoothValue\s*\*\s*valueDelta\s*\+\s*scriptProperties\.minvalue\s*\)/.test(source);
}

export function recognizeSceneScriptOriginDrag(source: string) {
  if (source.length === 0 || source.length > 65_536) return undefined;
  try { parse(source, { ecmaVersion: "latest", sourceType: "module" }); } catch { return undefined; }
  if (!/export\s+function\s+cursorDown\s*\(/.test(source)
    || !/export\s+function\s+cursorMove\s*\(/.test(source)
    || !/export\s+function\s+cursorUp\s*\(/.test(source)
    || !/thisLayer\.origin\.subtract\s*\(\s*event\.worldPosition\s*\)/.test(source)
    || !/event\.worldPosition\.add\s*\(\s*dragOffset\s*\)/.test(source)) return undefined;
  const gateProperty = /scriptProperties\.(gifMove|isMovable)/.exec(source)?.[1];
  return {
    gateProperty,
    initializesFromPositionProperties: /scriptProperties\.weizhix/.test(source)
      && /scriptProperties\.weizhiy/.test(source)
      && /scriptProperties\.weizhiz/.test(source),
    ignoresPersistentStorage: /\blocalStorage\./.test(source),
  };
}

export function recognizeSceneScriptHoverScale(source: string) {
  if (source.length === 0 || source.length > 65_536) return false;
  try { parse(source, { ecmaVersion: "latest", sourceType: "module" }); } catch { return false; }
  return /import\s+\*\s+as\s+WEMath\s+from\s+["']WEMath["']/.test(source)
    && /export\s+function\s+cursorEnter\s*\(/.test(source)
    && /export\s+function\s+cursorLeave\s*\(/.test(source)
    && /WEMath\.mix\s*\(\s*value\.[xyz]\s*,\s*newScale\.[xyz]\s*,\s*speed\s*\)/.test(source)
    && /WEMath\.mix\s*\(\s*value\.[xyz]\s*,\s*initScale\.[xyz]\s*,\s*speed\s*\)/.test(source)
    && /initScale\.multiply\s*\(\s*scriptProperties\.hoScale\s*\)/.test(source)
    && /scriptProperties\.speed\s*\/\s*100/.test(source);
}

export function recognizeSceneScriptMediaText(source: string) {
  if (source.length === 0 || source.length > 65_536) return undefined;
  try { parse(source, { ecmaVersion: "latest", sourceType: "module" }); } catch { return undefined; }
  const fields = new Set<MediaEntry["field"]>();
  const add = (field: MediaEntry["field"], patterns: RegExp[]) => {
    if (patterns.some((pattern) => pattern.test(source))) fields.add(field);
  };
  add("title", [
    /engine\.nanoMusic\.(?:title|trackTitle)\b/,
    /engine\.mediaPlaybackState\.(?:track|title)\b/,
    /registerMediaPropertiesListener[\s\S]*?\.(?:title|trackTitle)\b/,
  ]);
  add("artist", [
    /engine\.nanoMusic\.artist\b/,
    /engine\.mediaPlaybackState\.artist\b/,
    /registerMediaPropertiesListener[\s\S]*?\.artist\b/,
  ]);
  add("album", [
    /engine\.nanoMusic\.(?:album|albumTitle)\b/,
    /engine\.mediaPlaybackState\.(?:album|albumTitle)\b/,
    /registerMediaPropertiesListener[\s\S]*?\.(?:album|albumTitle)\b/,
  ]);
  add("currentLyric", [
    /engine\.nanoMusic\.(?:currentLyric|lyric)\b/,
    /engine\.mediaPlaybackState\.(?:currentLyric|lyric)\b/,
  ]);
  add("playbackState", [/engine\.nanoMusic\.playbackState\b/]);
  add("positionText", [/engine\.nanoMusic\.positionText\b/]);
  add("durationText", [/engine\.nanoMusic\.durationText\b/]);
  return fields.size === 1 ? [...fields][0] : undefined;
}

function recognizeSceneScriptMediaState(source: string, targetProperty: string): MediaEntry["field"] | undefined {
  if (source.length === 0 || source.length > 65_536) return undefined;
  try { parse(source, { ecmaVersion: "latest", sourceType: "module" }); } catch { return undefined; }
  if (targetProperty === "visible" && /return\s+engine\.nanoMusic\.playing\s*;/.test(source)) return "playing";
  if (["alpha", "opacity"].includes(targetProperty) && /return\s+engine\.nanoMusic\.progress\s*;/.test(source)) return "progress";
  return undefined;
}

function formatMediaTime(seconds: number) {
  const safe = Math.max(0, Math.min(1_000_000, Number.isFinite(seconds) ? seconds : 0));
  const whole = Math.floor(safe);
  const hours = Math.floor(whole / 3_600);
  const minutes = Math.floor(whole % 3_600 / 60);
  const remainder = whole % 60;
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}` : `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function sameMediaLyrics(left: SceneScriptMediaSnapshot["lyrics"], right: SceneScriptMediaSnapshot["lyrics"]) {
  return left.length === right.length && left.every((line, index) => line.timeSeconds === right[index]?.timeSeconds && line.text === right[index]?.text);
}

export function recognizeSceneScriptDoubleClickAudio(source: string) {
  if (source.length === 0 || source.length > 65_536) return undefined;
  try { parse(source, { ecmaVersion: "latest", sourceType: "module" }); } catch { return undefined; }
  if (!/export\s+function\s+cursorClick\s*\(/.test(source)
    || !/Date\.now\s*\(\s*\)/.test(source)
    || !/(?:doubleClickFrameTime|500)/.test(source)) return undefined;
  const calls = [...source.matchAll(/thisScene\.getLayer\s*\(\s*(["'])([^"'\r\n]{1,512})\1\s*\)\.(play|stop)\s*\(/g)];
  const names = new Set(calls.map((match) => match[2]));
  const methods = new Set(calls.map((match) => match[3]));
  return names.size === 1 && methods.has("play") && methods.has("stop") ? [...names][0] : undefined;
}

function cloneValue(value: unknown): unknown {
  return Array.isArray(value) ? value.map(cloneValue) : value;
}

function finiteNumber(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > MAX_ABSOLUTE_NUMBER) throw new CoreFault("numeric result is outside the Core limit");
  return value;
}

function stringValue(value: unknown) {
  const result = String(value);
  if (result.length > MAX_STRING_LENGTH) throw new CoreFault("string result exceeds the Core limit");
  return result;
}

function vectorIndex(name: string) {
  return ({ x: 0, y: 1, z: 2, w: 3 } as Record<string, number>)[name];
}

function executeCore(program: CoreProgram, initialValue: unknown, runtimeSeconds: number, frameTimeSeconds: number, date: Date, scriptProperties: Readonly<Record<string, unknown>>, moduleState: Record<string, unknown>, thisLayer: Readonly<Record<string, unknown>> = {}, input: Readonly<Record<string, unknown>> = {}) {
  if (program.vm) return invokeBoundedScript(program.vm, "update", {
    value: initialValue,
    runtimeSeconds,
    frameTimeSeconds,
    date,
    scriptProperties,
    thisLayer,
    input,
  }, moduleState).value;
  let operations = 0;
  const env = new Map<string, CoreValue>([
    ["value", cloneValue(initialValue) as CoreValue],
    ["engine", { kind: "engine", values: { runtime: runtimeSeconds, frametime: 1 / FIXED_HZ } }],
    ["scriptProperties", { kind: "script-properties", values: scriptProperties }],
    ["Math", { kind: "math" }],
  ]);
  const step = () => { if (++operations > MAX_OPERATIONS_PER_UPDATE) throw new CoreFault("operation budget exceeded"); };
  const propertyName = (member: AstNode): string => {
    const staticName = staticMemberName(member);
    if (staticName !== undefined) return staticName;
    const evaluated = evaluate(member.property);
    if (typeof evaluated !== "string" && typeof evaluated !== "number") throw new CoreFault("member key must be a string or number");
    const name = String(evaluated);
    if (FORBIDDEN_MEMBER_NAMES.has(name)) throw new CoreFault(`member ${name} is forbidden`);
    return name;
  };
  const readMember = (object: CoreValue, name: string): CoreValue => {
    if (FORBIDDEN_MEMBER_NAMES.has(name)) throw new CoreFault(`member ${name} is forbidden`);
    if (Array.isArray(object)) {
      if (name === "length") return object.length;
      const index = Number(name);
      return Number.isInteger(index) && index >= 0 && index < object.length ? object[index] : undefined;
    }
    if (typeof object === "string") return name === "length" ? object.length : undefined;
    if (object && typeof object === "object" && (object.kind === "engine" || object.kind === "script-properties")) {
      const candidate = object.values?.[name];
      return typeof candidate === "number" || typeof candidate === "boolean" || typeof candidate === "string" ? candidate : undefined;
    }
    throw new CoreFault(`member ${name} is not readable`);
  };
  const callMember = (object: CoreValue, name: string, args: CoreValue[]): CoreValue => {
    if (object && typeof object === "object" && !Array.isArray(object) && object.kind === "date") {
      if (!DATE_METHODS.has(name)) throw new CoreFault(`Date.${name} is not allowed`);
      return finiteNumber((object.value[name as keyof Date] as () => number).call(object.value));
    }
    if (object && typeof object === "object" && !Array.isArray(object) && object.kind === "math") {
      if (!MATH_METHODS.has(name)) throw new CoreFault(`Math.${name} is not allowed`);
      const numbers = args.map(finiteNumber);
      return finiteNumber((Math[name as keyof Math] as (...values: number[]) => number)(...numbers));
    }
    if (typeof object === "string" || typeof object === "number") {
      if (!STRING_METHODS.has(name)) throw new CoreFault(`String.${name} is not allowed`);
      const base = typeof object === "string" ? object : String(object);
      if (name === "toString") return base;
      if (name === "slice") return stringValue(base.slice(Number(args[0] ?? 0), args[1] === undefined ? undefined : Number(args[1])));
      if (name === "substring") return stringValue(base.substring(Number(args[0] ?? 0), args[1] === undefined ? undefined : Number(args[1])));
      if (name === "split") return base.split(String(args[0] ?? "")).slice(0, MAX_ARRAY_LENGTH).map(stringValue);
      if (name === "padStart") return stringValue(base.padStart(Math.min(MAX_STRING_LENGTH, Math.max(0, Number(args[0] ?? 0))), String(args[1] ?? " ")));
      if (name === "padEnd") return stringValue(base.padEnd(Math.min(MAX_STRING_LENGTH, Math.max(0, Number(args[0] ?? 0))), String(args[1] ?? " ")));
      if (name === "toUpperCase") return stringValue(base.toUpperCase());
      if (name === "toLowerCase") return stringValue(base.toLowerCase());
      if (name === "trim") return base.trim();
    }
    if (Array.isArray(object)) {
      if (!ARRAY_METHODS.has(name)) throw new CoreFault(`Array.${name} is not allowed`);
      if (name === "join") return stringValue(object.join(String(args[0] ?? ",")));
      if (name === "slice") return object.slice(Number(args[0] ?? 0), args[1] === undefined ? undefined : Number(args[1])).map(cloneValue) as CoreValue[];
    }
    throw new CoreFault(`method ${name} is not callable`);
  };
  const evaluate = (expressionValue: unknown): CoreValue => {
    step();
    const expression = node(expressionValue);
    if (expression.type === "Literal") return expression.value as CoreValue;
    if (expression.type === "Identifier") {
      if (!env.has(String(expression.name))) throw new CoreFault(`identifier ${String(expression.name)} is not available`);
      return env.get(String(expression.name));
    }
    if (expression.type === "ArrayExpression") return (expression.elements as unknown[]).map(evaluate);
    if (expression.type === "NewExpression") return { kind: "date", value: new Date(date.getTime()) };
    if (expression.type === "MemberExpression") return readMember(evaluate(expression.object), propertyName(expression));
    if (expression.type === "CallExpression") {
      const args = (expression.arguments as unknown[]).map(evaluate);
      const callee = node(expression.callee);
      if (callee.type === "Identifier") {
        const length = callee.name === "Vec2" ? 2 : 3;
        return Array.from({ length }, (_, index) => finiteNumber(args[index] ?? 0));
      }
      return callMember(evaluate(callee.object), propertyName(callee), args);
    }
    if (expression.type === "UnaryExpression") {
      const value = evaluate(expression.argument);
      if (expression.operator === "!") return !value;
      return expression.operator === "-" ? -finiteNumber(value) : finiteNumber(value);
    }
    if (expression.type === "LogicalExpression") {
      const left = evaluate(expression.left);
      return expression.operator === "&&" ? (left ? evaluate(expression.right) : left) : (left ? left : evaluate(expression.right));
    }
    if (expression.type === "ConditionalExpression") return evaluate(expression.test) ? evaluate(expression.consequent) : evaluate(expression.alternate);
    if (expression.type === "BinaryExpression") {
      const left = evaluate(expression.left);
      const right = evaluate(expression.right);
      if (expression.operator === "+" && (typeof left === "string" || typeof right === "string")) return stringValue(String(left ?? "") + String(right ?? ""));
      if (expression.operator === "+") return finiteNumber(finiteNumber(left) + finiteNumber(right));
      if (expression.operator === "-") return finiteNumber(finiteNumber(left) - finiteNumber(right));
      if (expression.operator === "*") return finiteNumber(finiteNumber(left) * finiteNumber(right));
      if (expression.operator === "/") return finiteNumber(finiteNumber(left) / finiteNumber(right));
      if (expression.operator === "%") return finiteNumber(finiteNumber(left) % finiteNumber(right));
      if (expression.operator === "<") return (left as any) < (right as any);
      if (expression.operator === "<=") return (left as any) <= (right as any);
      if (expression.operator === ">") return (left as any) > (right as any);
      if (expression.operator === ">=") return (left as any) >= (right as any);
      if (expression.operator === "!=" || expression.operator === "!==") return left !== right;
      return left === right;
    }
    throw new CoreFault(`expression ${expression.type} cannot execute`);
  };
  const assign = (target: AstNode, operator: string, right: CoreValue) => {
    const combine = (left: CoreValue) => operator === "=" ? right
      : operator === "+=" && (typeof left === "string" || typeof right === "string") ? stringValue(String(left ?? "") + String(right ?? ""))
        : operator === "+=" ? finiteNumber(finiteNumber(left) + finiteNumber(right))
          : operator === "-=" ? finiteNumber(finiteNumber(left) - finiteNumber(right))
            : operator === "*=" ? finiteNumber(finiteNumber(left) * finiteNumber(right))
              : finiteNumber(finiteNumber(left) / finiteNumber(right));
    if (target.type === "Identifier") {
      const name = String(target.name);
      if (name !== "value" && !env.has(name)) throw new CoreFault(`assignment to undeclared ${name}`);
      env.set(name, combine(env.get(name)));
      return;
    }
    const name = propertyName(target);
    const index = vectorIndex(name);
    const value = env.get("value");
    if (!Array.isArray(value) || index === undefined || index >= value.length) throw new CoreFault(`value.${name} is not writable`);
    value[index] = combine(value[index]);
  };
  for (const statementValue of program.body) {
    step();
    const statement = node(statementValue);
    if (statement.type === "VariableDeclaration") {
      for (const declarationValue of statement.declarations as unknown[]) {
        const declaration = node(declarationValue);
        env.set(String(node(declaration.id).name), declaration.init ? evaluate(declaration.init) : undefined);
      }
    } else if (statement.type === "ExpressionStatement") {
      const expression = node(statement.expression);
      assign(node(expression.left), String(expression.operator), evaluate(expression.right));
    } else if (statement.type === "ReturnStatement") {
      return statement.argument ? cloneValue(evaluate(statement.argument)) : undefined;
    }
  }
  return cloneValue(env.get("value"));
}

export class SceneScriptCoreRuntime {
  private inventory: SceneScriptInventory = { schemaVersion: 1, bindings: [], truncated: false, summary: { total: 0, translated: 0, coreCandidates: 0, deferred: 0, rejected: 0, capabilities: {} } };
  private readonly entries = new Map<RuntimeProperty<unknown>, RuntimeEntry>();
  private readonly nodeHosts = new Map<string, Record<string, unknown>>();
  private userPropertyValues: Readonly<Record<string, unknown>> = {};
  private activeDrag: InputEntry | undefined;
  private mediaSnapshot = createSceneScriptMediaSnapshot({});
  private readonly clockMode: SceneScriptClockMode;
  private frameSequence = 0;
  private latestRuntimeSeconds = 0;
  private latestFrameTimeSeconds = 1 / FIXED_HZ;
  private latestDate = new Date(0);
  private cursorWorldPosition: [number, number, number] = [0, 0, 0];
  private cursorScreenPosition: [number, number] = [0, 0];
  private pointerButtons = 0;

  constructor(options: { clockMode?: SceneScriptClockMode } = {}) {
    this.clockMode = options.clockMode ?? "fixed-deterministic";
  }

  reset(inventory: SceneScriptInventory, userPropertyValues: Readonly<Record<string, unknown>> = {}) {
    this.entries.clear();
    this.nodeHosts.clear();
    this.inventory = inventory;
    this.userPropertyValues = userPropertyValues;
    this.activeDrag = undefined;
    this.frameSequence = 0;
    this.latestRuntimeSeconds = 0;
    this.latestFrameTimeSeconds = 1 / FIXED_HZ;
    this.latestDate = new Date(0);
    this.cursorWorldPosition = [0, 0, 0];
    this.cursorScreenPosition = [0, 0];
    this.pointerButtons = 0;
  }

  private syncNodeHost(nodeId: string, propertyName: string, value: unknown) {
    const host = this.nodeHosts.get(nodeId) ?? Object.create(null) as Record<string, unknown>;
    const copy = cloneValue(value);
    host[propertyName] = copy;
    if (propertyName === "position" || propertyName === "origin") { host.position = copy; host.origin = copy; }
    if (propertyName === "angles" || propertyName === "rotation") { host.angles = copy; host.rotation = copy; }
    if (propertyName === "alpha" || propertyName === "opacity") { host.alpha = copy; host.opacity = copy; }
    this.nodeHosts.set(nodeId, host);
  }

  private captureNodeProperty(nodeId: string, bindingPaths: readonly string[], property: RuntimeProperty<unknown>) {
    const value = property.kind === "constant" ? property.value : property.defaultValue;
    for (const path of bindingPaths) if (/^[A-Za-z_$][\w$]*$/.test(path)) this.syncNodeHost(nodeId, path, value);
  }

  private layerHost(entry: CoreEntry | MediaEventEntry | InputEventVmEntry) {
    const value = cloneValue(entry.shadowValue);
    const target = entry.binding.targetProperty;
    const host: Record<string, unknown> = {
      ...(cloneValue(this.nodeHosts.get(entry.binding.nodeId) ?? {}) as Record<string, unknown>),
      id: entry.binding.nodeId,
      name: entry.binding.nodeName ?? "",
      [target]: value,
    };
    if (target === "position" || target === "origin") { host.position = value; host.origin = value; }
    if (target === "angles" || target === "rotation") { host.angles = value; host.rotation = value; }
    return host;
  }

  private inputHost() {
    return {
      cursorWorldPosition: this.cursorWorldPosition,
      cursorScreenPosition: this.cursorScreenPosition,
      buttons: this.pointerButtons,
    };
  }

  private applyVmUpdate(entry: CoreEntry | MediaEventEntry | InputEventVmEntry, runtimeSeconds: number, frameTimeSeconds: number, date: Date) {
    const output = executeCore(
      entry.program,
      cloneValue(entry.shadowValue),
      runtimeSeconds,
      frameTimeSeconds,
      date,
      this.effectiveScriptProperties(entry.property),
      entry.moduleState,
      this.layerHost(entry),
      this.inputHost(),
    );
    const batch = validateSceneScriptMutations(this.inventory, [{ bindingId: entry.binding.id, value: output }]);
    if (batch.accepted.length !== 1) throw new CoreFault(batch.rejected[0]?.reason ?? "mutation was rejected");
    entry.shadowValue = cloneValue(batch.accepted[0].value);
    entry.property.defaultValue = cloneValue(batch.accepted[0].value);
    this.syncNodeHost(entry.binding.nodeId, entry.binding.targetProperty, batch.accepted[0].value);
  }

  private dispatchMediaHandler(entry: MediaEventEntry, handler: MediaEventHandler, event: Readonly<Record<string, unknown>>) {
    const fn = entry.program.vm?.functions[handler];
    if (!fn || (entry.handlerFaults[handler] ?? 0) >= 3) return false;
    const before = cloneBoundedModuleState(entry.moduleState);
    const argumentName = fn.parameters[0];
    try {
      invokeBoundedScript(entry.program.vm!, handler, {
        runtimeSeconds: this.latestRuntimeSeconds,
        frameTimeSeconds: this.latestFrameTimeSeconds,
        date: this.latestDate,
        scriptProperties: this.effectiveScriptProperties(entry.property),
        arguments: argumentName ? { [argumentName]: event } : undefined,
        thisLayer: this.layerHost(entry),
        input: this.inputHost(),
      }, entry.moduleState);
      entry.handlerFaults[handler] = 0;
      return true;
    } catch {
      for (const key of Object.keys(entry.moduleState)) delete entry.moduleState[key];
      Object.assign(entry.moduleState, before);
      entry.handlerFaults[handler] = (entry.handlerFaults[handler] ?? 0) + 1;
      return false;
    }
  }

  private dispatchMediaEvents(entry: MediaEventEntry, previous: SceneScriptMediaSnapshot | undefined, current: SceneScriptMediaSnapshot) {
    const initial = previous === undefined;
    let dispatched = false;
    if (initial) dispatched = this.dispatchMediaHandler(entry, "mediaStatusChanged", { enabled: true, source: "nanomusic-current-media" }) || dispatched;
    if (initial || previous.title !== current.title || previous.artist !== current.artist || previous.album !== current.album
      || previous.currentLyric !== current.currentLyric || !sameMediaLyrics(previous.lyrics, current.lyrics)) {
      dispatched = this.dispatchMediaHandler(entry, "mediaPropertiesChanged", {
        title: current.title,
        trackTitle: current.title,
        artist: current.artist,
        album: current.album,
        albumTitle: current.album,
        currentLyric: current.currentLyric,
        lyrics: current.lyrics.slice(0, 128),
        source: "nanomusic-current-media",
      }) || dispatched;
    }
    if (initial || previous.playing !== current.playing) {
      const event = {
        state: current.playing ? 1 : 2,
        playbackState: current.playing ? "playing" : "paused",
        playing: current.playing,
        source: "nanomusic-current-media",
      };
      dispatched = this.dispatchMediaHandler(entry, "mediaPlaybackChanged", event) || dispatched;
      dispatched = this.dispatchMediaHandler(entry, "mediaPlaybackStateChanged", event) || dispatched;
    }
    if (initial || previous.durationSeconds !== current.durationSeconds || Math.abs(previous.positionSeconds - current.positionSeconds) >= 0.1) {
      dispatched = this.dispatchMediaHandler(entry, "mediaTimelineChanged", {
        position: current.positionSeconds,
        duration: current.durationSeconds,
        positionSeconds: current.positionSeconds,
        durationSeconds: current.durationSeconds,
        source: "nanomusic-current-media",
      }) || dispatched;
    }
    return dispatched;
  }

  private dispatchInputHandler(entry: InputEventVmEntry, handler: InputEventHandler | "init", event?: Readonly<Record<string, unknown>>) {
    const fn = entry.program.vm?.functions[handler];
    if (!fn || (entry.handlerFaults[handler] ?? 0) >= 3) return false;
    const before = cloneBoundedModuleState(entry.moduleState);
    const argumentName = fn.parameters[0];
    try {
      invokeBoundedScript(entry.program.vm!, handler, {
        value: handler === "init" ? entry.shadowValue : undefined,
        runtimeSeconds: this.latestRuntimeSeconds,
        frameTimeSeconds: this.latestFrameTimeSeconds,
        date: this.latestDate,
        scriptProperties: this.effectiveScriptProperties(entry.property),
        arguments: argumentName ? { [argumentName]: handler === "init" ? entry.shadowValue : event ?? {} } : undefined,
        thisLayer: this.layerHost(entry),
        input: this.inputHost(),
      }, entry.moduleState);
      entry.handlerFaults[handler] = 0;
      return true;
    } catch {
      for (const key of Object.keys(entry.moduleState)) delete entry.moduleState[key];
      Object.assign(entry.moduleState, before);
      entry.handlerFaults[handler] = (entry.handlerFaults[handler] ?? 0) + 1;
      return false;
    }
  }

  private inputEvent(button = 0) {
    return {
      worldPosition: [...this.cursorWorldPosition],
      screenPosition: [...this.cursorScreenPosition],
      button,
      buttons: this.pointerButtons,
      isPrimary: true,
    };
  }

  private applyInputHandler(entry: InputEventVmEntry, handler: InputEventHandler, button = 0) {
    if (!this.dispatchInputHandler(entry, handler, this.inputEvent(button)) || entry.disabled) return false;
    try {
      const before = JSON.stringify(entry.property.defaultValue);
      this.applyVmUpdate(entry, this.latestRuntimeSeconds, this.latestFrameTimeSeconds, this.latestDate);
      entry.faults = 0;
      return before !== JSON.stringify(entry.property.defaultValue);
    } catch {
      entry.faults += 1;
      if (entry.faults >= 3) entry.disabled = true;
      return false;
    }
  }

  private applyMediaEntry(entry: MediaEntry) {
    const value = entry.field === "playbackState"
      ? this.mediaSnapshot.playing ? "playing" : "paused"
      : entry.field === "positionText"
        ? formatMediaTime(this.mediaSnapshot.positionSeconds)
        : entry.field === "durationText"
          ? formatMediaTime(this.mediaSnapshot.durationSeconds)
          : entry.field === "progress"
            ? this.mediaSnapshot.durationSeconds > 0 ? Math.min(1, this.mediaSnapshot.positionSeconds / this.mediaSnapshot.durationSeconds) : 0
            : this.mediaSnapshot[entry.field];
    const batch = validateSceneScriptMutations(this.inventory, [{ bindingId: entry.binding.id, value }]);
    if (batch.accepted.length !== 1) return false;
    entry.property.defaultValue = cloneValue(batch.accepted[0].value);
    this.syncNodeHost(entry.binding.nodeId, entry.binding.targetProperty, batch.accepted[0].value);
    return true;
  }

  private effectiveScriptProperties(property: Extract<RuntimeProperty<unknown>, { kind: "script" }>) {
    const result = { ...(property.scriptProperties ?? {}) };
    for (const [name, userProperty] of Object.entries(property.scriptPropertyLinks ?? {})) {
      if (Object.prototype.hasOwnProperty.call(this.userPropertyValues, userProperty)) result[name] = this.userPropertyValues[userProperty];
    }
    return result;
  }

  register<T>(nodeId: string, bindingPaths: readonly string[], property: RuntimeProperty<T>): SceneScriptCoreRegistration | undefined {
    this.captureNodeProperty(nodeId, bindingPaths, property as RuntimeProperty<unknown>);
    if (property.kind !== "script" || typeof property.scriptRef !== "string") return undefined;
    const fingerprint = fingerprintSceneScript(property.scriptRef);
    const binding = this.inventory.bindings.find((candidate) => candidate.nodeId === nodeId
      && candidate.sourceFingerprint === fingerprint
      && bindingPaths.includes(candidate.bindingPath));
    if (!binding) return { status: "deferred", reason: "script binding was not found in the scene inventory" };
    if (binding.compatibility === "translated") return { status: "translated", bindingId: binding.id };
    if (binding.compatibility === "rejected") return { status: "rejected", bindingId: binding.id, reason: binding.reasons.join("; ") };
    if (this.entries.size >= MAX_ACTIVE_BINDINGS) return { status: "deferred", bindingId: binding.id, reason: `active Core binding limit ${MAX_ACTIVE_BINDINGS} reached` };
    if (binding.capabilities.includes("script-audio")) {
      if (!recognizeSceneScriptAudioResponse(property.scriptRef)) return { status: "deferred", bindingId: binding.id, reason: "audio script is outside the Audio Response 16 whitelist profile" };
      const initialScalar = typeof property.defaultValue === "number"
        ? property.defaultValue
        : Array.isArray(property.defaultValue) && typeof property.defaultValue[0] === "number"
          ? property.defaultValue[0]
          : undefined;
      if (initialScalar === undefined || !Number.isFinite(initialScalar)) return { status: "deferred", bindingId: binding.id, reason: "audio response requires a numeric or vector binding value" };
      this.entries.set(property as RuntimeProperty<unknown>, {
        mode: "audio-response",
        binding,
        property: property as Extract<RuntimeProperty<unknown>, { kind: "script" }>,
        initialScalar,
        smoothValue: 0,
        lastTick: -1,
        faults: 0,
        disabled: false,
      });
      return { status: "mapped", profile: "audio-response-16", bindingId: binding.id };
    }
    if (binding.capabilities.includes("script-input") && binding.targetProperty === "origin") {
      const drag = recognizeSceneScriptOriginDrag(property.scriptRef);
      if (!drag) return { status: "deferred", bindingId: binding.id, reason: "input script is outside the Origin Drag whitelist profile" };
      if (!Array.isArray(property.defaultValue) || property.defaultValue.length < 3 || !property.defaultValue.every((value) => typeof value === "number" && Number.isFinite(value))) {
        return { status: "deferred", bindingId: binding.id, reason: "origin drag requires a finite Vec3 binding" };
      }
      const entry: InputEntry = {
        mode: "origin-drag",
        binding,
        property: property as Extract<RuntimeProperty<unknown>, { kind: "script" }>,
        gateProperty: drag.gateProperty,
        dragOffset: [0, 0, 0],
        dragging: false,
      };
      this.entries.set(property as RuntimeProperty<unknown>, entry);
      if (drag.initializesFromPositionProperties) {
        const properties = this.effectiveScriptProperties(entry.property);
        const position = [properties.weizhix, properties.weizhiy, properties.weizhiz];
        if (position.every((value) => typeof value === "number" && Number.isFinite(value))) {
          const batch = validateSceneScriptMutations(this.inventory, [{ bindingId: binding.id, value: position }]);
          if (batch.accepted.length === 1) {
            entry.property.defaultValue = cloneValue(batch.accepted[0].value);
            this.syncNodeHost(entry.binding.nodeId, entry.binding.targetProperty, batch.accepted[0].value);
          }
        }
      }
      return {
        status: "mapped",
        profile: "origin-drag",
        bindingId: binding.id,
        reason: drag.ignoresPersistentStorage ? "persistent Wallpaper Engine storage is intentionally ignored" : undefined,
      };
    }
    if (binding.capabilities.includes("script-input") && binding.targetProperty === "scale" && recognizeSceneScriptHoverScale(property.scriptRef)) {
      if (!Array.isArray(property.defaultValue) || property.defaultValue.length < 3 || !property.defaultValue.slice(0, 3).every((value) => typeof value === "number" && Number.isFinite(value))) {
        return { status: "deferred", bindingId: binding.id, reason: "hover scale requires a finite Vec3 binding" };
      }
      this.entries.set(property as RuntimeProperty<unknown>, {
        mode: "hover-scale",
        binding,
        property: property as Extract<RuntimeProperty<unknown>, { kind: "script" }>,
        initialScale: property.defaultValue.slice(0, 3) as [number, number, number],
        hovered: false,
      });
      return { status: "mapped", profile: "hover-scale", bindingId: binding.id, reason: "WEMath.mix mapped to bounded host interpolation" };
    }
    if (binding.capabilities.includes("script-media") && binding.targetProperty === "text") {
      const field = recognizeSceneScriptMediaText(property.scriptRef);
      if (!field) return { status: "deferred", bindingId: binding.id, reason: "media text script is outside the NanoMusic media whitelist profile" };
      const entry: MediaEntry = {
        mode: "media-text",
        binding,
        property: property as Extract<RuntimeProperty<unknown>, { kind: "script" }>,
        field,
      };
      this.entries.set(property as RuntimeProperty<unknown>, entry);
      this.applyMediaEntry(entry);
      return { status: "mapped", profile: "media-text", bindingId: binding.id, reason: `mapped to NanoMusic ${field}` };
    }
    if (binding.capabilities.includes("script-media")) {
      const field = recognizeSceneScriptMediaState(property.scriptRef, binding.targetProperty);
      if (field) {
        const entry: MediaEntry = {
          mode: "media-text",
          binding,
          property: property as Extract<RuntimeProperty<unknown>, { kind: "script" }>,
          field,
        };
        this.entries.set(property as RuntimeProperty<unknown>, entry);
        this.applyMediaEntry(entry);
        return {
          status: "mapped",
          profile: field === "playing" ? "media-playback" : "media-timeline",
          bindingId: binding.id,
          reason: `mapped to NanoMusic ${field}`,
        };
      }
    }
    if (binding.capabilities.includes("script-input")) {
      const layerName = recognizeSceneScriptDoubleClickAudio(property.scriptRef);
      if (layerName) {
        this.entries.set(property as RuntimeProperty<unknown>, {
          mode: "double-click-audio",
          binding,
          property: property as Extract<RuntimeProperty<unknown>, { kind: "script" }>,
          layerName,
          lastClickSeconds: Number.NEGATIVE_INFINITY,
        });
        return { status: "mapped", profile: "double-click-audio", bindingId: binding.id, reason: `mapped to isolated Scene audio layer ${layerName}` };
      }
    }
    const exportedInputHandlers = INPUT_EVENT_HANDLERS.filter((name) => binding.exports.includes(name));
    if (exportedInputHandlers.length > 0 && binding.imports.length === 0 && !binding.capabilities.includes("script-dynamic-scene")) {
      const lowered = compileBoundedScriptModule(property.scriptRef);
      if (!lowered.module) return { status: "deferred", bindingId: binding.id, reason: `input event VM lowering failed: ${lowered.reason ?? "unknown error"}` };
      if (!lowered.module.functions.update) return { status: "deferred", bindingId: binding.id, reason: "input event VM requires export function update" };
      const entry: InputEventVmEntry = {
        mode: "input-event-vm",
        binding,
        property: property as Extract<RuntimeProperty<unknown>, { kind: "script" }>,
        program: { body: [], vm: lowered.module },
        shadowValue: cloneValue(property.defaultValue),
        lastTick: -1,
        faults: 0,
        disabled: false,
        moduleState: createBoundedModuleState(lowered.module),
        handlerFaults: {},
        hovered: false,
        pressed: false,
      };
      this.entries.set(property as RuntimeProperty<unknown>, entry);
      this.dispatchInputHandler(entry, "init");
      try {
        this.applyVmUpdate(entry, this.latestRuntimeSeconds, this.latestFrameTimeSeconds, this.latestDate);
      } catch {
        entry.faults = 1;
      }
      return {
        status: "mapped",
        profile: "input-event-vm",
        bindingId: binding.id,
        reason: `mapped ${exportedInputHandlers.length} bounded input event handler(s) with read-only thisLayer/input hosts`,
      };
    }
    const exportedMediaHandlers = MEDIA_EVENT_HANDLERS.filter((name) => binding.exports.includes(name));
    if (exportedMediaHandlers.length > 0 && binding.imports.length === 0 && !binding.capabilities.includes("script-dynamic-scene")) {
      const lowered = compileBoundedScriptModule(property.scriptRef);
      if (!lowered.module) return { status: "deferred", bindingId: binding.id, reason: `media event VM lowering failed: ${lowered.reason ?? "unknown error"}` };
      if (!lowered.module.functions.update) return { status: "deferred", bindingId: binding.id, reason: "media event VM requires export function update" };
      const entry: MediaEventEntry = {
        mode: "media-event-vm",
        binding,
        property: property as Extract<RuntimeProperty<unknown>, { kind: "script" }>,
        program: { body: [], vm: lowered.module },
        shadowValue: cloneValue(property.defaultValue),
        lastTick: -1,
        faults: 0,
        disabled: false,
        moduleState: createBoundedModuleState(lowered.module),
        handlerFaults: {},
      };
      this.entries.set(property as RuntimeProperty<unknown>, entry);
      this.dispatchMediaEvents(entry, undefined, this.mediaSnapshot);
      try {
        this.applyVmUpdate(entry, this.latestRuntimeSeconds, this.latestFrameTimeSeconds, this.latestDate);
      } catch {
        entry.faults = 1;
      }
      return {
        status: "mapped",
        profile: "media-event-vm",
        bindingId: binding.id,
        reason: `mapped ${exportedMediaHandlers.length} bounded media event handler(s) to NanoMusic current media`,
      };
    }
    if (binding.compatibility !== "core-candidate") return { status: "deferred", bindingId: binding.id, reason: binding.reasons.join("; ") };
    const compiled = compileSceneScriptCore(property.scriptRef);
    if (!compiled.program) return { status: "deferred", bindingId: binding.id, reason: compiled.reason ?? "Core compilation failed" };
    this.entries.set(property as RuntimeProperty<unknown>, {
      mode: "core",
      binding,
      property: property as Extract<RuntimeProperty<unknown>, { kind: "script" }>,
      program: compiled.program,
      shadowValue: cloneValue(property.defaultValue),
      lastTick: -1,
      faults: 0,
      disabled: false,
      moduleState: createBoundedModuleState(compiled.program.vm!),
    });
    return { status: "mapped", profile: "core", bindingId: binding.id };
  }

  advance(runtimeSeconds: number, date = new Date(), audioFrame?: Readonly<SceneAudioFrame>, audioGain = 1, frameTimeSeconds = 1 / FIXED_HZ) {
    const safeRuntime = Math.max(0, Number.isFinite(runtimeSeconds) ? runtimeSeconds : 0);
    const safeFrameTime = Math.min(0.1, Math.max(0, Number.isFinite(frameTimeSeconds) ? frameTimeSeconds : 1 / FIXED_HZ));
    const tick = this.clockMode === "fixed-deterministic" ? Math.floor(safeRuntime * FIXED_HZ + 1e-6) : this.frameSequence++;
    const effectiveRuntime = this.clockMode === "fixed-deterministic" ? tick / FIXED_HZ : safeRuntime;
    const effectiveFrameTime = this.clockMode === "fixed-deterministic" ? 1 / FIXED_HZ : safeFrameTime;
    this.latestRuntimeSeconds = effectiveRuntime;
    this.latestFrameTimeSeconds = effectiveFrameTime;
    this.latestDate = new Date(date.getTime());
    for (const entry of this.entries.values()) {
      if (entry.mode === "origin-drag" || entry.mode === "media-text" || entry.mode === "double-click-audio") continue;
      if (entry.mode === "hover-scale") {
        const properties = this.effectiveScriptProperties(entry.property);
        const hoverScale = Math.min(4, Math.max(0.1, typeof properties.hoScale === "number" && Number.isFinite(properties.hoScale) ? properties.hoScale : 1.5));
        const speed = Math.min(1, Math.max(0.01, (typeof properties.speed === "number" && Number.isFinite(properties.speed) ? properties.speed : 10) / 100));
        const current = entry.property.defaultValue;
        if (!Array.isArray(current) || current.length < 3) continue;
        const target = entry.initialScale.map((value) => value * (entry.hovered ? hoverScale : 1));
        const output = current.slice(0, 3).map((value, index) => Number(value) + (target[index] - Number(value)) * speed);
        const batch = validateSceneScriptMutations(this.inventory, [{ bindingId: entry.binding.id, value: output }]);
        if (batch.accepted.length === 1) {
          entry.property.defaultValue = cloneValue(batch.accepted[0].value);
          this.syncNodeHost(entry.binding.nodeId, entry.binding.targetProperty, batch.accepted[0].value);
        }
        continue;
      }
      if (entry.disabled || entry.lastTick === tick) continue;
      entry.lastTick = tick;
      try {
        let output: unknown;
        if (entry.mode === "audio-response") {
          const properties = this.effectiveScriptProperties(entry.property);
          const frequency = Math.min(15, Math.max(0, Math.floor(typeof properties.frequency === "number" ? properties.frequency : 0)));
          const smoothing = Math.min(100, Math.max(0, typeof properties.smoothing === "number" ? properties.smoothing : 15));
          const minimum = Math.min(10, Math.max(-10, typeof properties.minvalue === "number" ? properties.minvalue : 0.8));
          const maximum = Math.min(10, Math.max(-10, typeof properties.maxvalue === "number" ? properties.maxvalue : 1.2));
          const samples = audioFrame?.left;
          let average = 0;
          if (samples?.length) {
            const start = Math.floor(frequency / 16 * samples.length);
            const end = Math.max(start + 1, Math.floor((frequency + 1) / 16 * samples.length));
            for (let index = start; index < Math.min(samples.length, end); index += 1) average += samples[index];
            average /= Math.max(1, Math.min(samples.length, end) - start);
          }
          average = Math.min(1, Math.max(0, average * Math.min(2, Math.max(0, Number.isFinite(audioGain) ? audioGain : 1))));
          entry.smoothValue += (average - entry.smoothValue) * Math.min(1, effectiveFrameTime * smoothing);
          entry.smoothValue = Math.min(1, Math.max(0, entry.smoothValue));
          const scalar = entry.initialScalar * (entry.smoothValue * (maximum - minimum) + minimum);
          output = entry.binding.targetProperty === "scale" && Array.isArray(entry.property.defaultValue)
            ? entry.property.defaultValue.map(() => scalar)
            : scalar;
        } else {
          this.applyVmUpdate(entry, effectiveRuntime, effectiveFrameTime, date);
          entry.faults = 0;
          continue;
        }
        const batch = validateSceneScriptMutations(this.inventory, [{ bindingId: entry.binding.id, value: output }]);
        if (batch.accepted.length !== 1) throw new CoreFault(batch.rejected[0]?.reason ?? "mutation was rejected");
        entry.property.defaultValue = cloneValue(batch.accepted[0].value);
        this.syncNodeHost(entry.binding.nodeId, entry.binding.targetProperty, batch.accepted[0].value);
        entry.faults = 0;
      } catch {
        entry.faults += 1;
        if (entry.faults >= 3) entry.disabled = true;
      }
    }
  }

  get mappedBindings() {
    return this.entries.size;
  }

  get animatedBindings() {
    return [...this.entries.values()].filter((entry) => entry.mode !== "origin-drag" && entry.mode !== "media-text" && entry.mode !== "double-click-audio").length;
  }

  hasInputBinding(nodeId: string) {
    return [...this.entries.values()].some((entry) => entry.binding.nodeId === nodeId && (entry.mode === "origin-drag"
      || entry.mode === "input-event-vm" && ["cursorDown", "cursorMove", "cursorUp"].some((name) => entry.program.vm?.functions[name])));
  }

  hasHoverBinding(nodeId: string) {
    return [...this.entries.values()].some((entry) => entry.binding.nodeId === nodeId && (entry.mode === "hover-scale"
      || entry.mode === "input-event-vm" && ["cursorEnter", "cursorLeave", "cursorMove"].some((name) => entry.program.vm?.functions[name])));
  }

  hasClickBinding(nodeId: string) {
    return [...this.entries.values()].some((entry) => entry.binding.nodeId === nodeId && (entry.mode === "double-click-audio"
      || entry.mode === "input-event-vm" && entry.program.vm?.functions.cursorClick !== undefined));
  }

  pointerClick(nodeId: string, eventSeconds: number, worldPosition?: readonly [number, number, number], screenPosition?: readonly [number, number]) {
    if (worldPosition) this.cursorWorldPosition = [...worldPosition];
    if (screenPosition) this.cursorScreenPosition = [...screenPosition];
    let inputUpdated = false;
    for (const candidate of this.entries.values()) {
      if (candidate.binding.nodeId !== nodeId) continue;
      if (candidate.mode === "input-event-vm" && candidate.program.vm?.functions.cursorClick) {
        this.applyInputHandler(candidate, "cursorClick");
        inputUpdated = true;
      }
      if (candidate.mode !== "double-click-audio") continue;
      const now = Number.isFinite(eventSeconds) ? Math.max(0, eventSeconds) : 0;
      if (now - candidate.lastClickSeconds <= 0.5) {
        candidate.lastClickSeconds = Number.NEGATIVE_INFINITY;
        return { kind: "toggle-scene-audio" as const, layerName: candidate.layerName };
      }
      candidate.lastClickSeconds = now;
    }
    return inputUpdated ? { kind: "input-updated" as const } : undefined;
  }

  pointerHover(nodeId: string | undefined, worldPosition?: readonly [number, number, number], screenPosition?: readonly [number, number]) {
    if (worldPosition) this.cursorWorldPosition = [...worldPosition];
    if (screenPosition) this.cursorScreenPosition = [...screenPosition];
    let changed = false;
    for (const entry of this.entries.values()) {
      if (entry.mode !== "hover-scale" && entry.mode !== "input-event-vm") continue;
      const hovered = entry.binding.nodeId === nodeId;
      if (entry.hovered === hovered) continue;
      entry.hovered = hovered;
      changed = true;
      if (entry.mode === "input-event-vm") this.applyInputHandler(entry, hovered ? "cursorEnter" : "cursorLeave");
    }
    return changed;
  }

  pointerDown(nodeId: string, worldPosition: readonly [number, number, number], screenPosition?: readonly [number, number], button = 0) {
    this.cursorWorldPosition = [...worldPosition];
    if (screenPosition) this.cursorScreenPosition = [...screenPosition];
    this.pointerButtons = 1;
    let handled = false;
    for (const entry of this.entries.values()) {
      if (entry.binding.nodeId !== nodeId) continue;
      if (entry.mode === "input-event-vm" && ["cursorDown", "cursorMove", "cursorUp"].some((name) => entry.program.vm?.functions[name])) {
        entry.pressed = true;
        if (entry.program.vm?.functions.cursorDown) this.applyInputHandler(entry, "cursorDown", button);
        handled = true;
      }
      if (entry.mode !== "origin-drag") continue;
      const properties = this.effectiveScriptProperties(entry.property);
      if (entry.gateProperty && properties[entry.gateProperty] !== true) continue;
      const origin = entry.property.defaultValue;
      if (!Array.isArray(origin) || origin.length < 3) continue;
      entry.dragOffset = [Number(origin[0]) - worldPosition[0], Number(origin[1]) - worldPosition[1], Number(origin[2]) - worldPosition[2]];
      entry.dragging = true;
      this.activeDrag = entry;
      handled = true;
    }
    return handled;
  }

  pointerMove(worldPosition: readonly [number, number, number], designSize: readonly [number, number], screenPosition?: readonly [number, number]) {
    this.cursorWorldPosition = [...worldPosition];
    if (screenPosition) this.cursorScreenPosition = [...screenPosition];
    let changed = false;
    for (const candidate of this.entries.values()) {
      if (candidate.mode === "input-event-vm" && (candidate.hovered || candidate.pressed) && candidate.program.vm?.functions.cursorMove) {
        changed = this.applyInputHandler(candidate, "cursorMove") || changed;
      }
    }
    const entry = this.activeDrag;
    if (!entry?.dragging) return changed;
    const properties = this.effectiveScriptProperties(entry.property);
    if (entry.gateProperty && properties[entry.gateProperty] !== true) { this.pointerUp(); return changed; }
    const width = Math.max(1, designSize[0]);
    const height = Math.max(1, designSize[1]);
    const value = [
      Math.min(width * 2, Math.max(-width, worldPosition[0] + entry.dragOffset[0])),
      Math.min(height * 2, Math.max(-height, worldPosition[1] + entry.dragOffset[1])),
      Math.min(20_000, Math.max(-20_000, worldPosition[2] + entry.dragOffset[2])),
    ];
    const batch = validateSceneScriptMutations(this.inventory, [{ bindingId: entry.binding.id, value }]);
    if (batch.accepted.length !== 1) return changed;
    entry.property.defaultValue = cloneValue(batch.accepted[0].value);
    this.syncNodeHost(entry.binding.nodeId, entry.binding.targetProperty, batch.accepted[0].value);
    if (entry.property.scriptProperties) {
      entry.property.scriptProperties.weizhix = value[0];
      entry.property.scriptProperties.weizhiy = value[1];
      entry.property.scriptProperties.weizhiz = value[2];
    }
    return true;
  }

  pointerUp(worldPosition?: readonly [number, number, number], screenPosition?: readonly [number, number], button = 0) {
    if (worldPosition) this.cursorWorldPosition = [...worldPosition];
    if (screenPosition) this.cursorScreenPosition = [...screenPosition];
    this.pointerButtons = 0;
    let changed = false;
    for (const entry of this.entries.values()) {
      if (entry.mode !== "input-event-vm" || !entry.pressed) continue;
      entry.pressed = false;
      changed = this.applyInputHandler(entry, "cursorUp", button) || changed;
    }
    if (this.activeDrag) this.activeDrag.dragging = false;
    this.activeDrag = undefined;
    return changed;
  }

  setMediaSnapshot(snapshot: Partial<SceneScriptMediaSnapshot>) {
    const previous = this.mediaSnapshot;
    this.mediaSnapshot = createSceneScriptMediaSnapshot({ ...previous, ...snapshot });
    let changed = false;
    for (const entry of this.entries.values()) {
      if (entry.mode === "media-text") changed = this.applyMediaEntry(entry) || changed;
      if (entry.mode !== "media-event-vm") continue;
      const dispatched = this.dispatchMediaEvents(entry, previous, this.mediaSnapshot);
      if (!dispatched || entry.disabled) continue;
      try {
        const before = cloneValue(entry.property.defaultValue);
        this.applyVmUpdate(entry, this.latestRuntimeSeconds, this.latestFrameTimeSeconds, this.latestDate);
        entry.faults = 0;
        changed = JSON.stringify(before) !== JSON.stringify(entry.property.defaultValue) || changed;
      } catch {
        entry.faults += 1;
        if (entry.faults >= 3) entry.disabled = true;
      }
    }
    return changed;
  }

  isMapped(property: RuntimeProperty<unknown>) {
    return this.entries.has(property);
  }
}
