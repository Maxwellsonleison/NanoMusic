import type { SceneModelScripts } from "./sceneModelScripts.ts";
import { parse } from "acorn";

import { evaluateScriptTimelineBase } from "./sceneIr.ts";
import type { RuntimeProperty } from "./sceneIr.ts";
import type { SceneAudioFrame } from "./sceneAudioBridge.ts";
import { createSceneScriptMediaSnapshot, validateSceneScriptMutations } from "./sceneScriptCompatibility.ts";
import type { SceneScriptMediaSnapshot } from "./sceneScriptCompatibility.ts";
import { fingerprintSceneScript } from "./sceneScriptInventory.ts";
import type { SceneScriptBindingInventory, SceneScriptInventory } from "./sceneScriptInventory.ts";
import { cloneBoundedModuleState, compileBoundedScriptModule, createBoundedModuleState, invokeBoundedScript } from "./sceneScriptVm.ts";
import type { BoundedScriptModule, CompileBoundedScriptOptions, ScriptVmAudioBuffer, ScriptVmHostAction, ScriptVmHostMutation } from "./sceneScriptVm.ts";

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
  lifecycleFaults: number;
};
type MediaEventHandler = "mediaStatusChanged" | "mediaPlaybackChanged" | "mediaPlaybackStateChanged" | "mediaPropertiesChanged" | "mediaTimelineChanged" | "mediaThumbnailChanged";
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
  lifecycleFaults: number;
  mediaUpdatePolicy: "event-handlers" | "snapshot";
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
  handlerFaults: Partial<Record<InputEventHandler, number>>;
  lifecycleFaults: number;
  inputUpdatePolicy: "immediate" | "next-frame" | "handler-mutations-only";
  inputGateProperty?: string;
  ownedMutationConstraint?: "origin-drag-bounds";
  hovered: boolean;
  pressed: boolean;
};
type MediaHostField = "title" | "artist" | "album" | "currentLyric" | "playbackState" | "positionText" | "durationText" | "playing" | "progress";
type RuntimeEntry = CoreEntry | MediaEventEntry | InputEventVmEntry;

type DeterministicEntrySnapshot = {
  shadowValue: unknown;
  defaultValue: unknown;
  scriptProperties?: Record<string, unknown>;
  moduleState: Record<string, unknown>;
  lastTick: number;
  faults: number;
  disabled: boolean;
  lifecycleFaults: number;
  handlerFaults?: Record<string, number | undefined>;
  hovered?: boolean;
  pressed?: boolean;
};

type DeterministicBaseline = {
  nodeHosts: Map<string, Record<string, unknown>>;
  crossLayerOverrides: Map<string, unknown>;
  sharedState: Record<string, unknown>;
  entries: Map<RuntimeProperty<unknown>, DeterministicEntrySnapshot>;
  frameSequence: number;
  runtimeSeconds: number;
  frameTimeSeconds: number;
  date: Date;
  cursorWorldPosition: [number, number, number];
  cursorScreenPosition: [number, number];
  pointerButtons: number;
};

export type SceneScriptClockMode = "fixed-deterministic" | "render-synchronized";

export type SceneScriptCoreRegistration = {
  status: "mapped" | "translated" | "deferred" | "rejected";
  profile?: "model-quickjs-wasm" | "core" | "media-event-vm" | "input-event-vm" | "audio-host-vm" | "origin-drag" | "hover-scale" | "media-text" | "media-playback" | "media-timeline" | "double-click-audio";
  bindingId?: string;
  reason?: string;
  compatibilityDomain?: "wallpaper-standard" | "nanomusic-extension";
  compileSource?: "quickjs-module" | "generic-ast" | "profile-fast-compiler" | "static-translator";
  executionRuntime?: "quickjs-wasm" | "opcode-vm" | "legacy-profile-runtime" | "static-fallback" | "deferred";
};

export type SceneScriptCoverageReport = {
  schemaVersion: 1;
  inventoryBindings: number;
  registeredBindings: number;
  mappedBindings: number;
  quickjsWasmBindings?: number;
  opcodeVmBindings: number;
  profileFastPathBindings: number;
  genericAstBindings: number;
  profileFastCompilerBindings: number;
  legacyRuntimeBindings: number;
  translatedStaticFallback: number;
  deferredBindings: number;
  rejectedBindings: number;
  unreachedBindings: number;
  affectedNodes: number;
  wallpaperStandardMapped: number;
  nanoMusicExtensionMapped: number;
  deferredReasons: Record<string, number>;
};

export type SceneScriptFaultDomain = "lifecycle" | "update" | "media-event" | "input-event" | "input-commit" | "user-properties";

export type SceneScriptRuntimeFault = {
  bindingId: string;
  nodeId: string;
  targetProperty: string;
  domain: SceneScriptFaultDomain;
  handler?: string;
  message: string;
  occurrence: number;
  runtimeSeconds: number;
  disabled: boolean;
};

export type SceneScriptRuntimeHealthReport = {
  schemaVersion: 1;
  status: "healthy" | "degraded" | "isolated";
  activeBindings: number;
  disabledBindings: number;
  isolatedHandlers: number;
  faultedBindings: number;
  totalFaultEvents: number;
  budgets: {
    activeBindings: { used: number; limit: number };
    opcodeCount: { used: number; limit: number };
    moduleStateKeys: { used: number; limit: number };
    sharedStateKeys: { used: number; limit: number };
    sceneQueryLayers: { used: number; limit: number };
  };
  capabilities: {
    audioHostBindings: number;
    sceneAudioActionBindings: number;
    writableLayerBindings: number;
  };
  recentFaults: SceneScriptRuntimeFault[];
};

export function buildSceneScriptCoverageReport(
  inventory: SceneScriptInventory,
  registrations: readonly SceneScriptCoreRegistration[],
): SceneScriptCoverageReport {
  const mapped = registrations.filter((registration) => registration.status === "mapped");
  const vmProfiles = new Set(["core", "media-event-vm", "input-event-vm", "audio-host-vm", "media-text", "media-playback", "media-timeline", "double-click-audio"]);
  const executionRuntime = (registration: SceneScriptCoreRegistration) => registration.executionRuntime
    ?? (registration.profile && vmProfiles.has(registration.profile) ? "opcode-vm" : "legacy-profile-runtime");
  const compileSource = (registration: SceneScriptCoreRegistration) => registration.compileSource
    ?? (registration.profile && ["core", "media-event-vm", "input-event-vm"].includes(registration.profile) ? "generic-ast" : "profile-fast-compiler");
  const reachedBindingIds = new Set(registrations.flatMap((registration) => registration.bindingId ? [registration.bindingId] : []));
  const affectedNodes = new Set(inventory.bindings
    .filter((binding) => mapped.some((registration) => registration.bindingId === binding.id))
    .map((binding) => binding.nodeId));
  const deferredReasons: Record<string, number> = Object.create(null);
  for (const registration of registrations) {
    if (registration.status !== "deferred") continue;
    const reason = registration.reason?.trim() || "unspecified";
    deferredReasons[reason] = (deferredReasons[reason] ?? 0) + 1;
  }
  const unreachedBindings = Math.max(0, inventory.bindings.length - reachedBindingIds.size);
  if (unreachedBindings > 0) deferredReasons["not reached by the bounded runtime"] = unreachedBindings;
  return {
    schemaVersion: 1,
    inventoryBindings: inventory.bindings.length,
    registeredBindings: reachedBindingIds.size,
    mappedBindings: mapped.length,
    ...(mapped.some(registration => registration.executionRuntime === "quickjs-wasm") ? { quickjsWasmBindings: mapped.filter(registration => registration.executionRuntime === "quickjs-wasm").length } : {}),
    opcodeVmBindings: mapped.filter((registration) => executionRuntime(registration) === "opcode-vm").length,
    profileFastPathBindings: mapped.filter((registration) => executionRuntime(registration) === "legacy-profile-runtime").length,
    genericAstBindings: mapped.filter((registration) => compileSource(registration) === "generic-ast").length,
    profileFastCompilerBindings: mapped.filter((registration) => compileSource(registration) === "profile-fast-compiler").length,
    legacyRuntimeBindings: mapped.filter((registration) => executionRuntime(registration) === "legacy-profile-runtime").length,
    translatedStaticFallback: registrations.filter((registration) => registration.status === "translated").length,
    deferredBindings: registrations.filter((registration) => registration.status === "deferred").length + unreachedBindings,
    rejectedBindings: registrations.filter((registration) => registration.status === "rejected").length,
    unreachedBindings,
    affectedNodes: affectedNodes.size,
    wallpaperStandardMapped: mapped.filter((registration) => registration.compatibilityDomain === "wallpaper-standard").length,
    nanoMusicExtensionMapped: mapped.filter((registration) => registration.compatibilityDomain === "nanomusic-extension").length,
    deferredReasons,
  };
}

const FIXED_HZ = 60;
const MAX_ACTIVE_BINDINGS = 128;
const MAX_VM_OPCODES_PER_BINDING = 4_096;
const MAX_VM_STATE_KEYS_PER_BINDING = 64;
const MAX_SHARED_STATE_KEYS = 64;
const MAX_SCENE_QUERY_LAYERS = 64;
const MAX_RECENT_RUNTIME_FAULTS = 32;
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

export function compileSceneScriptCore(source: string, options: CompileBoundedScriptOptions = {}): { program?: CoreProgram; reason?: string } {
  const lowered = compileBoundedScriptModule(source, options);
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

function propertyStatements(program: ReturnType<typeof parse>, source: string, name: string) {
  for (const item of program.body) {
    if (item.type !== "ExportNamedDeclaration" || item.declaration?.type !== "FunctionDeclaration") continue;
    const fn = item.declaration;
    if (fn.id?.name !== name || fn.params.length !== 1 || fn.params[0].type !== "Identifier" || fn.params[0].name !== "value") continue;
    return fn.body.body.map(statement => source.slice(statement.start, statement.end).replace(/[\s;]/g, ""));
  }
  return [];
}

// Repeated copies of the same two slider assignments (one per font variant)
// can exhaust the VM binding budget before the parent group is registered.
function canvasPositionKeys(source: string): readonly [string, string] | undefined {
  if (!source.includes("engine.canvasSize") || source.length > 65_536) return;
  let program: ReturnType<typeof parse>;
  try { program = parse(source, { ecmaVersion: "latest", sourceType: "module" }); } catch { return; }
  const update = propertyStatements(program, source, "update");
  if (update.length === 3 && update[0] === "value.x=scriptProperties.x*engine.canvasSize.x"
    && update[1] === "value.y=scriptProperties.y*engine.canvasSize.y" && update[2] === "returnvalue") return ["x", "y"];
  // Shared hover animation presets expose the resting point independently
  // of the unsupported shared-object writes and mouse transition.
  if (update[0] === "constcanvasWidth=engine.canvasSize.x" && update[1] === "constcanvasHeight=engine.canvasSize.y"
    && update[2] === "shared.animationParams.baseX=scriptProperties.baseX*canvasWidth"
    && update[3] === "shared.animationParams.baseY=scriptProperties.baseY*canvasHeight"
    && update.includes("value.x=baseX") && update.includes("consttargetY=baseY+(shared.mouse?moveDistance:0)")
    && update.at(-1) === "returnvalue") return ["baseX", "baseY"];
}

// Some drag presets also position the layer on every frame, even with
// dragging disabled. Only recognize the straight-line slider assignments
// inside the exported functions, never commented code or pointer handlers.
function hasOriginSliderOffsets(program: ReturnType<typeof parse>, source: string) {
  const statements = (name: string) => propertyStatements(program, source, name);
  const init = statements("init");
  const update = statements("update");
  return init[0] === "weizhi=value" && update[0] === "value=weizhi" && update.at(-1) === "returnvalue"
    && ["x", "y", "z"].every((axis, index) =>
      init[index + 1] === `weizhi${axis}=value.${axis}`
      && update[index + 1] === `value.${axis}=scriptProperties.weizhi${axis}+weizhi${axis}`);
}

export function recognizeSceneScriptOriginDrag(source: string) {
  if (source.length === 0 || source.length > 65_536) return undefined;
  let program: ReturnType<typeof parse>;
  try { program = parse(source, { ecmaVersion: "latest", sourceType: "module" }); } catch { return undefined; }
  if (!/export\s+function\s+cursorDown\s*\(/.test(source)
    || !/export\s+function\s+cursorMove\s*\(/.test(source)
    || !/export\s+function\s+cursorUp\s*\(/.test(source)
    || !/thisLayer\.origin\.subtract\s*\(\s*event\.worldPosition\s*\)/.test(source)
    || !/event\.worldPosition\.add\s*\(\s*dragOffset\s*\)/.test(source)) return undefined;
  const gateProperty = /scriptProperties\.(gifMove|isMovable)/.exec(source)?.[1];
  return {
    gateProperty,
    addsOriginOffsets: hasOriginSliderOffsets(program, source),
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
  const fields = new Set<MediaHostField>();
  const add = (field: MediaHostField, patterns: RegExp[]) => {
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

function recognizeSceneScriptMediaState(source: string, targetProperty: string): MediaHostField | undefined {
  if (source.length === 0 || source.length > 65_536) return undefined;
  try { parse(source, { ecmaVersion: "latest", sourceType: "module" }); } catch { return undefined; }
  if (targetProperty === "visible" && /return\s+engine\.nanoMusic\.playing\s*;/.test(source)) return "playing";
  if (["alpha", "opacity"].includes(targetProperty) && /return\s+engine\.nanoMusic\.progress\s*;/.test(source)) return "progress";
  return undefined;
}

function compileMediaHostBinding(source: string, field: MediaHostField) {
  const listenerRegistration = /\bengine\.registerMedia(?:Properties|Playback|Timeline|Status)[A-Za-z]*Listener\s*\(/.test(source);
  const direct = listenerRegistration ? { reason: "Wallpaper media listener registration requires profile lowering" } : compileBoundedScriptModule(source);
  if (direct.module?.functions.update) return { module: direct.module, compileSource: "generic-ast" as const };
  const canonical = compileBoundedScriptModule(`export function update(value) { return engine.nanoMusic.${field}; }`);
  return canonical.module
    ? { module: canonical.module, compileSource: "profile-fast-compiler" as const, fallbackReason: direct.reason }
    : { reason: canonical.reason ?? direct.reason ?? "media Host VM lowering failed" };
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

function createVmAudioBuffers(audioFrame: Readonly<SceneAudioFrame> | undefined, audioGain: number): Record<string, ScriptVmAudioBuffer> {
  const gain = Math.min(2, Math.max(0, Number.isFinite(audioGain) ? audioGain : 1));
  const sourceLeft = audioFrame?.left;
  const sourceRight = audioFrame?.right;
  const resample = (source: Float32Array | undefined, resolution: 16 | 32 | 64) => {
    const output = new Array<number>(resolution).fill(0);
    if (!source?.length) return output;
    for (let band = 0; band < resolution; band += 1) {
      const start = Math.floor(band / resolution * source.length);
      const end = Math.max(start + 1, Math.floor((band + 1) / resolution * source.length));
      let sum = 0;
      for (let index = start; index < Math.min(source.length, end); index += 1) sum += source[index];
      output[band] = Math.min(1, Math.max(0, sum / Math.max(1, Math.min(source.length, end) - start) * gain));
    }
    return output;
  };
  const result: Record<string, ScriptVmAudioBuffer> = Object.create(null);
  for (const resolution of [16, 32, 64] as const) {
    const left = resample(sourceLeft, resolution);
    const right = resample(sourceRight, resolution);
    result[String(resolution)] = {
      left,
      right,
      average: left.map((value, index) => (value + right[index]) / 2),
    };
  }
  return result;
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

function compileDoubleClickAudioBinding(layerName: string) {
  return compileBoundedScriptModule(`
    let lastClickSeconds = -1;
    export function cursorClick(event) {
      if (lastClickSeconds >= 0 && event.timeSeconds - lastClickSeconds <= 0.5) {
        lastClickSeconds = -1;
        return thisScene.getLayer(${JSON.stringify(layerName)}).toggleAudio();
      }
      lastClickSeconds = event.timeSeconds;
    }
  `, { allowSceneAudioActions: true });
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

function executeCore(program: CoreProgram, initialValue: unknown, runtimeSeconds: number, frameTimeSeconds: number, date: Date, scriptProperties: Readonly<Record<string, unknown>>, moduleState: Record<string, unknown>, thisLayer: Readonly<Record<string, unknown>> = {}, input: Readonly<Record<string, unknown>> = {}, shared: Record<string, unknown> = {}, thisScene: Readonly<Record<string, unknown>> = {}, audioBuffers: Readonly<Record<string, ScriptVmAudioBuffer>> = {}, media: Readonly<Record<string, unknown>> = {}, hostMutationSink?: ScriptVmHostMutation[], canvasSize?: readonly [number, number]) {
  if (program.vm) {
    const result = invokeBoundedScript(program.vm, "update", {
      value: initialValue,
      canvasSize,
      runtimeSeconds,
      frameTimeSeconds,
      date,
      scriptProperties,
      thisLayer,
      input,
      shared,
      thisScene,
      audioBuffers,
      media,
    }, moduleState);
    hostMutationSink?.push(...result.hostMutations);
    return result.value;
  }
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

/** Inspect compiled instructions, including init/input/media callbacks. A
 * stored layer handle or implicit visibility write still needs live layers. */
export function scriptNeedsSceneLayers(module: BoundedScriptModule) {
  return Object.values(module.functions).some(fn => fn.code.some(opcode =>
    (opcode.kind === "load" && opcode.scope === "host" && opcode.name === "thisScene")
    || opcode.kind === "store-scene-layer-member"));
}

// The bundled glow controller averages a fixed prefix of a 16-band buffer.
// Lower its counted loop to bounded reads. Host frame time and slider values
// are already finite numbers, so the VM needs no Number host or local calls.
function lowerGlowEnvelope(source: string) {
  if (!source.includes("engine.registerAudioBuffers(16)") || !source.includes("const breathe =")
    || !source.includes("audioSens") || !source.includes("const attack = peak > env")) return source;
  const loop = /let sum = 0, cnt = 0;\s*for \(let i = 0; i <= (\d+) && i < audio\.average\.length; \+\+i\) \{ sum \+= audio\.average\[i\] \|\| 0; cnt\+\+; \}/;
  const match = loop.exec(source);
  if (!match || Number(match[1]) > 15) return source;
  const bands = Array.from({length: Number(match[1]) + 1}, (_, i) => "audio.average[" + i + "]");
  return source
    .replace("registerAudioBuffers(16)", "registerAudioBuffers(engine.AUDIO_RESOLUTION_16)")
    .replace(loop, "const sum = " + bands.join(" + ") + "; const cnt = " + bands.length + ";")
    .replace(/Number\(p\.(audio_sens|motion_speed)\)/g, "p.$1")
    .replace(/Number\.isFinite\((?:v|engine\.frametime)\) && /g, "")
    .replace("applyUserProperties(engine.userProperties);", "");
}

export class SceneScriptCoreRuntime {
  mobileHostDataEnabled = false;
  private readonly sceneHostRequirements = new WeakMap<BoundedScriptModule, boolean>();
  private inventory: SceneScriptInventory = { schemaVersion: 1, bindings: [], truncated: false, summary: { total: 0, translated: 0, coreCandidates: 0, deferred: 0, rejected: 0, capabilities: {} } };
  private readonly entries = new Map<RuntimeProperty<unknown>, RuntimeEntry>();
  private readonly nodeHosts = new Map<string, Record<string, unknown>>();
  private readonly crossLayerOverrides = new Map<string, unknown>();
  private readonly nodeNames = new Map<string, string>();
  private readonly nodeTypes = new Map<string, string>();
  private readonly firstNodeByName = new Map<string, string>();
  private readonly duplicateLayerNames = new Set<string>();
  private readonly sharedState: Record<string, unknown> = Object.create(null);
  private mediaDial = false;
  private sceneGeneration = 0;
  private userPropertyValues: Readonly<Record<string, unknown>> = {};
  private mediaSnapshot = createSceneScriptMediaSnapshot({});
  private readonly clockMode: SceneScriptClockMode;
  private readonly macSceneCompatibility: boolean;
  private readonly desktopMedia: boolean;
  private modelScripts?: SceneModelScripts;
  useModelScripts(scripts: SceneModelScripts) { this.modelScripts = scripts; }
  private readonly degreeAngleNodeIds = new Set<string>();

  /** New model nodes use the documented SceneScript degree ABI without
   * changing the existing default image/desktop compatibility policy. */
  useDegreeAngles(nodeIds: Iterable<string>) {
    for (const id of nodeIds) this.degreeAngleNodeIds.add(id);
  }
  private thumbnailGeneration?: number;
  private frameSequence = 0;
  private latestRuntimeSeconds = 0;
  private latestFrameTimeSeconds = 1 / FIXED_HZ;
  private latestDate = new Date(0);
  private cursorWorldPosition: [number, number, number] = [0, 0, 0];
  private cursorScreenPosition: [number, number] = [0, 0];
  private pointerButtons = 0;
  private totalFaultEvents = 0;
  private readonly faultCounts = new Map<string, number>();
  private readonly recentFaults: Omit<SceneScriptRuntimeFault, "disabled">[] = [];
  private deterministicBaseline: DeterministicBaseline | undefined;

  constructor(options: { clockMode?: SceneScriptClockMode; macSceneCompatibility?: boolean; desktopMedia?: boolean; mobileHostData?: boolean } = {}) {
    this.macSceneCompatibility = options.macSceneCompatibility === true;
    this.desktopMedia = this.macSceneCompatibility || options.desktopMedia === true;
    this.mobileHostDataEnabled = options.mobileHostData === true;
    this.clockMode = options.clockMode ?? "fixed-deterministic";
  }

  private canvasSize?: readonly [number, number];

  reset(inventory: SceneScriptInventory, userPropertyValues: Readonly<Record<string, unknown>> = {}, canvasSize?: readonly [number, number]) {
    this.canvasSize = canvasSize;
    for (const property of this.entries.keys()) {
      if (property.kind === "script") property.scriptMapped = false;
    }
    this.entries.clear();
    this.modelScripts?.dispose(); this.modelScripts = undefined;
    this.degreeAngleNodeIds.clear();
    this.nodeHosts.clear();
    this.crossLayerOverrides.clear();
    this.nodeNames.clear();
    this.nodeTypes.clear();
    this.firstNodeByName.clear();
    this.duplicateLayerNames.clear();
    this.sceneGeneration += 1;
    this.thumbnailGeneration = undefined;
    for (const key of Object.keys(this.sharedState)) delete this.sharedState[key];
    this.inventory = inventory;
    this.mediaDial = false;
    this.userPropertyValues = userPropertyValues;
    this.frameSequence = 0;
    this.latestRuntimeSeconds = 0;
    this.latestFrameTimeSeconds = 1 / FIXED_HZ;
    this.latestDate = new Date(0);
    this.cursorWorldPosition = [0, 0, 0];
    this.cursorScreenPosition = [0, 0];
    this.pointerButtons = 0;
    this.totalFaultEvents = 0;
    this.faultCounts.clear();
    this.recentFaults.length = 0;
    this.deterministicBaseline = undefined;
  }

  /**
   * Capture the post-registration t=0 script state.  A time-series capture
   * rewinds to this snapshot instead of merely rewinding the scene clock:
   * module locals, ScriptProperties and layer-host mutations are otherwise
   * stateful and make a second t=0 draw differ from the first one.
   */
  captureDeterministicBaseline() {
    const cloneRecord = (value: Readonly<Record<string, unknown>>) => Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, cloneValue(item)]),
    );
    const entries = new Map<RuntimeProperty<unknown>, DeterministicEntrySnapshot>();
    for (const [property, entry] of this.entries) {
      entries.set(property, {
        shadowValue: cloneValue(entry.shadowValue),
        defaultValue: cloneValue(entry.property.defaultValue),
        scriptProperties: entry.property.scriptProperties ? cloneRecord(entry.property.scriptProperties) : undefined,
        moduleState: cloneBoundedModuleState(entry.moduleState),
        lastTick: entry.lastTick,
        faults: entry.faults,
        disabled: entry.disabled,
        lifecycleFaults: entry.lifecycleFaults,
        ...("handlerFaults" in entry ? { handlerFaults: { ...entry.handlerFaults } } : {}),
        ...("hovered" in entry ? { hovered: entry.hovered, pressed: entry.pressed } : {}),
      });
    }
    this.deterministicBaseline = {
      nodeHosts: new Map([...this.nodeHosts].map(([id, host]) => [id, cloneRecord(host)])),
      crossLayerOverrides: new Map([...this.crossLayerOverrides].map(([key, value]) => [key, cloneValue(value)])),
      sharedState: cloneRecord(this.sharedState),
      entries,
      frameSequence: this.frameSequence,
      runtimeSeconds: this.latestRuntimeSeconds,
      frameTimeSeconds: this.latestFrameTimeSeconds,
      date: new Date(this.latestDate.getTime()),
      cursorWorldPosition: [...this.cursorWorldPosition],
      cursorScreenPosition: [...this.cursorScreenPosition],
      pointerButtons: this.pointerButtons,
    };
  }

  /** Restore the baseline recorded by captureDeterministicBaseline(). */
  restoreDeterministicBaseline() {
    const baseline = this.deterministicBaseline;
    this.thumbnailGeneration = undefined;
    if (!baseline) return false;
    const cloneRecord = (value: Readonly<Record<string, unknown>>) => Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, cloneValue(item)]),
    );
    this.nodeHosts.clear();
    for (const [id, host] of baseline.nodeHosts) this.nodeHosts.set(id, cloneRecord(host));
    this.crossLayerOverrides.clear();
    for (const [key, value] of baseline.crossLayerOverrides) this.crossLayerOverrides.set(key, cloneValue(value));
    for (const key of Object.keys(this.sharedState)) delete this.sharedState[key];
    Object.assign(this.sharedState, cloneRecord(baseline.sharedState));
    for (const [property, entry] of this.entries) {
      const snapshot = baseline.entries.get(property);
      if (!snapshot) continue;
      entry.shadowValue = cloneValue(snapshot.shadowValue);
      entry.property.defaultValue = cloneValue(snapshot.defaultValue);
      if (snapshot.scriptProperties) entry.property.scriptProperties = cloneRecord(snapshot.scriptProperties);
      entry.moduleState = cloneBoundedModuleState(snapshot.moduleState);
      entry.lastTick = snapshot.lastTick;
      entry.faults = snapshot.faults;
      entry.disabled = snapshot.disabled;
      entry.lifecycleFaults = snapshot.lifecycleFaults;
      if ("handlerFaults" in entry) entry.handlerFaults = { ...(snapshot.handlerFaults ?? {}) };
      if ("hovered" in entry) {
        entry.hovered = snapshot.hovered ?? false;
        entry.pressed = snapshot.pressed ?? false;
      }
    }
    this.frameSequence = baseline.frameSequence;
    this.latestRuntimeSeconds = baseline.runtimeSeconds;
    this.latestFrameTimeSeconds = baseline.frameTimeSeconds;
    this.latestDate = new Date(baseline.date.getTime());
    this.cursorWorldPosition = [...baseline.cursorWorldPosition];
    this.cursorScreenPosition = [...baseline.cursorScreenPosition];
    this.pointerButtons = baseline.pointerButtons;
    this.totalFaultEvents = 0;
    this.faultCounts.clear();
    this.recentFaults.length = 0;
    return true;
  }

  private recordFault(entry: RuntimeEntry, domain: SceneScriptFaultDomain, error: unknown, handler?: string) {
    const bindingId = entry.binding.id;
    const occurrence = (this.faultCounts.get(bindingId) ?? 0) + 1;
    this.faultCounts.set(bindingId, occurrence);
    this.totalFaultEvents += 1;
    const raw = error instanceof Error ? error.message : String(error);
    const message = (raw || "unknown runtime fault").replace(/\s+/g, " ").slice(0, 512);
    this.recentFaults.push({
      bindingId,
      nodeId: entry.binding.nodeId,
      targetProperty: entry.binding.targetProperty,
      domain,
      handler,
      message,
      occurrence,
      runtimeSeconds: this.latestRuntimeSeconds,
    });
    if (this.recentFaults.length > MAX_RECENT_RUNTIME_FAULTS) this.recentFaults.shift();
  }

  get runtimeHealth(): SceneScriptRuntimeHealthReport {
    if (this.modelScripts) return this.modelScripts.health();
    const entries = [...this.entries.values()];
    const byBinding = new Map(entries.map((entry) => [entry.binding.id, entry]));
    const disabledBindings = entries.filter((entry) => entry.disabled).length;
    const isolatedHandlers = entries.reduce((total, entry) => {
      const handlerFaults = "handlerFaults" in entry ? Object.values(entry.handlerFaults).filter((faults) => (faults ?? 0) >= 3).length : 0;
      return total + handlerFaults + (entry.lifecycleFaults >= 3 ? 1 : 0);
    }, 0);
    const opcodeCount = entries.reduce((total, entry) => total + (entry.program.vm?.opcodeCount ?? 0), 0);
    const moduleStateKeys = entries.reduce((total, entry) => total + Object.keys(entry.moduleState).length, 0);
    const status = disabledBindings > 0 || isolatedHandlers > 0 ? "isolated" : this.totalFaultEvents > 0 ? "degraded" : "healthy";
    return {
      schemaVersion: 1,
      status,
      activeBindings: entries.length,
      disabledBindings,
      isolatedHandlers,
      faultedBindings: this.faultCounts.size,
      totalFaultEvents: this.totalFaultEvents,
      budgets: {
        activeBindings: { used: entries.length, limit: MAX_ACTIVE_BINDINGS },
        opcodeCount: { used: opcodeCount, limit: entries.length * MAX_VM_OPCODES_PER_BINDING },
        moduleStateKeys: { used: moduleStateKeys, limit: entries.length * MAX_VM_STATE_KEYS_PER_BINDING },
        sharedStateKeys: { used: Object.keys(this.sharedState).length, limit: MAX_SHARED_STATE_KEYS },
        sceneQueryLayers: { used: Math.min(this.nodeHosts.size, MAX_SCENE_QUERY_LAYERS), limit: MAX_SCENE_QUERY_LAYERS },
      },
      capabilities: {
        audioHostBindings: entries.filter((entry) => (entry.program.vm?.hostCapabilities.audioBufferResolutions.length ?? 0) > 0).length,
        sceneAudioActionBindings: entries.filter((entry) => entry.program.vm?.hostCapabilities.sceneAudioActions === true).length,
        writableLayerBindings: entries.filter((entry) => (entry.program.vm?.hostCapabilities.writableThisLayerMembers.length ?? 0) > 0).length,
      },
      recentFaults: this.recentFaults.map((fault) => ({ ...fault, disabled: byBinding.get(fault.bindingId)?.disabled === true })),
    };
  }

  registerNodeIdentity(nodeId: string, nodeName?: string, properties: Readonly<Record<string, unknown>> = {}, nodeType = "unknown") {
    const isNew = !this.nodeHosts.has(nodeId);
    if (isNew) this.nodeHosts.set(nodeId, Object.create(null));
    if (nodeName) {
      this.nodeNames.set(nodeId, nodeName);
      const first = this.firstNodeByName.get(nodeName);
      if (!first) this.firstNodeByName.set(nodeName, nodeId);
      else if (first !== nodeId) this.duplicateLayerNames.add(nodeName);
    }
    if (isNew || !this.nodeTypes.has(nodeId)) this.nodeTypes.set(nodeId, nodeType);
    for (const [name, value] of Object.entries(properties).slice(0, 32)) this.syncNodeHost(nodeId, name, value);
  }

  private syncNodeHost(nodeId: string, propertyName: string, value: unknown) {
    const host = this.nodeHosts.get(nodeId) ?? Object.create(null) as Record<string, unknown>;
    const override = this.crossLayerOverrides.get(`${nodeId}:${propertyName}`);
    const copy = cloneValue(override === undefined ? value : override);
    host[propertyName] = copy;
    if (propertyName === "position" || propertyName === "origin") { host.position = copy; host.origin = copy; }
    if (propertyName === "angles" || propertyName === "rotation") {
      const angles = (this.macSceneCompatibility || this.degreeAngleNodeIds.has(nodeId)) && Array.isArray(copy) ? copy.map(component => Number(component) * 180 / Math.PI) : copy;
      host.angles = angles; host.rotation = angles;
    }
    if (propertyName === "alpha" || propertyName === "opacity") { host.alpha = copy; host.opacity = copy; }
    this.nodeHosts.set(nodeId, host);
  }

  sceneLayerPropertyValue<T>(nodeId: string, propertyName: string, fallback: T): T {
    if (this.modelScripts) return this.modelScripts.property(nodeId, propertyName, fallback);
    const value = this.crossLayerOverrides.get(`${nodeId}:${propertyName}`);
    return (value === undefined ? fallback : cloneValue(value)) as T;
  }

  private captureNodeProperty(nodeId: string, bindingPaths: readonly string[], property: RuntimeProperty<unknown>) {
    const value = property.kind === "constant" ? property.value : property.defaultValue;
    for (const path of bindingPaths) if (/^[A-Za-z_$][\w$]*$/.test(path)) this.syncNodeHost(nodeId, path, value);
  }

  private activateEntry<T>(property: Extract<RuntimeProperty<T>, { kind: "script" }>, entry: RuntimeEntry) {
    property.scriptMapped = true;
    entry.shadowValue = this.rotationValue(entry, entry.shadowValue, true);
    this.entries.set(property as RuntimeProperty<unknown>, entry);
  }

  /** Files/IR use radians; SceneScript ILayer angles and update values use degrees. */
  private rotationValue(entry: RuntimeEntry, value: unknown, toScript: boolean): unknown {
    if (!(this.macSceneCompatibility || this.degreeAngleNodeIds.has(entry.binding.nodeId)) || !["angles", "rotation"].includes(entry.binding.targetProperty) || !Array.isArray(value)) return cloneValue(value);
    return value.map(component => Number(component) * (toScript ? 180 / Math.PI : Math.PI / 180));
  }

  private resetTimelineFrameBase(entry: RuntimeEntry, runtimeSeconds: number) {
    if (!entry.property.timeline) return false;
    const frameBase = evaluateScriptTimelineBase(entry.property, runtimeSeconds);
    entry.shadowValue = this.rotationValue(entry, frameBase, true);
    entry.property.defaultValue = cloneValue(frameBase);
    this.syncNodeHost(entry.binding.nodeId, entry.binding.targetProperty, frameBase);
    return true;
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

  private mediaHost() {
    const positionText = formatMediaTime(this.mediaSnapshot.positionSeconds);
    const durationText = formatMediaTime(this.mediaSnapshot.durationSeconds);
    return {
      title: this.mediaSnapshot.title,
      track: this.mediaSnapshot.title,
      trackTitle: this.mediaSnapshot.title,
      artist: this.mediaSnapshot.artist,
      album: this.mediaSnapshot.album,
      albumTitle: this.mediaSnapshot.album,
      currentLyric: this.mediaSnapshot.currentLyric,
      lyric: this.mediaSnapshot.currentLyric,
      lyrics: this.mediaSnapshot.lyrics.slice(0, 128),
      playing: this.mediaSnapshot.playing,
      playbackState: this.mediaSnapshot.playing ? "playing" : "paused",
      state: this.mediaSnapshot.playing ? 1 : 2,
      position: this.mediaSnapshot.positionSeconds,
      positionSeconds: this.mediaSnapshot.positionSeconds,
      duration: this.mediaSnapshot.durationSeconds,
      durationSeconds: this.mediaSnapshot.durationSeconds,
      positionText,
      durationText,
      progress: this.mediaSnapshot.durationSeconds > 0
        ? Math.min(1, this.mediaSnapshot.positionSeconds / this.mediaSnapshot.durationSeconds)
        : 0,
      source: "nanomusic-current-media",
    };
  }

  private sceneHost() {
    const layersByName = Object.create(null) as Record<string, unknown>;
    const layersByIndex: unknown[] = [];
    for (const [nodeId, properties] of [...this.nodeHosts].slice(0, 64)) {
      const name = this.nodeNames.get(nodeId) ?? "";
      const handle = {
        ...(cloneValue(properties) as Record<string, unknown>),
        __vmKind: "layer-handle",
        sceneGeneration: this.sceneGeneration,
        nodeId,
        name,
        type: this.nodeTypes.get(nodeId) ?? "unknown",
        index: layersByIndex.length,
        visible: properties.visible !== false,
        exists: true,
      };
      layersByIndex.push(handle);
      if (name && !Object.prototype.hasOwnProperty.call(layersByName, name)) layersByName[name] = handle;
    }
    return {
      __vmKind: "scene",
      sceneGeneration: this.sceneGeneration,
      layerCount: layersByIndex.length,
      layersByName,
      layersByIndex,
    };
  }

  private sceneHostFor(program: CoreProgram) {
    if (this.mobileHostDataEnabled && program.vm) {
      let needsLayers = this.sceneHostRequirements.get(program.vm);
      if (needsLayers === undefined) {
        needsLayers = scriptNeedsSceneLayers(program.vm);
        this.sceneHostRequirements.set(program.vm, needsLayers);
      }
      if (!needsLayers) {
        // Member validation still sees the real scene generation. No callable
        // path in this module can query/write layers; retain live snapshots
        // for every module that can, without caching mutable scene contents.
        return { __vmKind: "scene", sceneGeneration: this.sceneGeneration };
      }
    }
    return this.sceneHost();
  }

  private dispatchInit(entry: CoreEntry | MediaEventEntry | InputEventVmEntry) {
    const fn = entry.program.vm?.functions.init;
    if (!fn || entry.lifecycleFaults >= 3) return false;
    const argumentName = fn.parameters[0];
    const beforeModuleState = cloneBoundedModuleState(entry.moduleState);
    const beforeSharedState = cloneValue(this.sharedState) as Record<string, unknown>;
    try {
      const result = invokeBoundedScript(entry.program.vm!, "init", {
        value: cloneValue(entry.shadowValue),
        runtimeSeconds: this.latestRuntimeSeconds,
        frameTimeSeconds: this.latestFrameTimeSeconds,
        date: this.latestDate,
        scriptProperties: this.effectiveScriptProperties(entry.property),
        arguments: argumentName ? { [argumentName]: cloneValue(entry.shadowValue) } : undefined,
        thisLayer: this.layerHost(entry),
        canvasSize: this.canvasSize,
        input: this.inputHost(),
        shared: this.sharedState,
        thisScene: this.sceneHost(),
        media: this.mediaHost(),
      }, entry.moduleState);
      if (result.value !== undefined) {
        const batch = validateSceneScriptMutations(this.inventory, [{ bindingId: entry.binding.id, value: result.value }], { particleColors: this.desktopMedia, effectVectorLength: this.desktopMedia && Array.isArray(entry.property.defaultValue) ? entry.property.defaultValue.length : 0 });
        if (batch.accepted.length !== 1) throw new CoreFault(batch.rejected[0]?.reason ?? "init mutation was rejected");
        entry.shadowValue = cloneValue(batch.accepted[0].value);
        entry.property.defaultValue = this.rotationValue(entry, batch.accepted[0].value, false);
        this.syncNodeHost(entry.binding.nodeId, entry.binding.targetProperty, entry.property.defaultValue);
      }
      entry.lifecycleFaults = 0;
      return true;
    } catch (error) {
      for (const key of Object.keys(entry.moduleState)) delete entry.moduleState[key];
      Object.assign(entry.moduleState, beforeModuleState);
      for (const key of Object.keys(this.sharedState)) delete this.sharedState[key];
      Object.assign(this.sharedState, beforeSharedState);
      entry.lifecycleFaults += 1;
      this.recordFault(entry, "lifecycle", error, "init");
      return false;
    }
  }

  get sceneQueryDiagnostics() {
    return {
      duplicateLayerNames: [...this.duplicateLayerNames].sort(),
      truncated: this.nodeHosts.size > 64,
      indexedLayers: Math.min(64, this.nodeHosts.size),
      totalLayers: this.nodeHosts.size,
    };
  }

  private applyVmUpdate(entry: CoreEntry | MediaEventEntry | InputEventVmEntry, runtimeSeconds: number, frameTimeSeconds: number, date: Date, audioBuffers: Readonly<Record<string, ScriptVmAudioBuffer>> = {}) {
    const hostMutations: ScriptVmHostMutation[] = [];
    let output = executeCore(
      entry.program,
      cloneValue(entry.shadowValue),
      runtimeSeconds,
      frameTimeSeconds,
      date,
      this.effectiveScriptProperties(entry.property),
      entry.moduleState,
      this.layerHost(entry),
      this.inputHost(),
      this.sharedState,
      this.sceneHostFor(entry.program),
      audioBuffers,
      this.mediaHost(),
      hostMutations,
      this.canvasSize,
    );
    if (entry.program.vm?.hostCapabilities.audioBufferResolutions.length
      && typeof output === "number" && Array.isArray(entry.shadowValue)) {
      output = entry.shadowValue.map(() => output);
    }
    // SceneScript update handlers may deliberately have no return value, or
    // may read a shared slot before its writer has run for the first time.
    // Wallpaper's property callback contract keeps the current value in that
    // case.  Match the existing init-path behaviour: undefined is a no-op,
    // while explicit invalid values (NaN, Infinity, wrong types) still cross
    // the normal bounded mutation validator and remain hard faults.
    if (output !== undefined) {
      const batch = validateSceneScriptMutations(this.inventory, [{ bindingId: entry.binding.id, value: output }], { particleColors: this.desktopMedia, effectVectorLength: this.desktopMedia && Array.isArray(entry.property.defaultValue) ? entry.property.defaultValue.length : 0 });
      if (batch.accepted.length !== 1) throw new CoreFault(batch.rejected[0]?.reason ?? "mutation was rejected");
      entry.shadowValue = cloneValue(batch.accepted[0].value);
      entry.property.defaultValue = this.rotationValue(entry, batch.accepted[0].value, false);
      this.syncNodeHost(entry.binding.nodeId, entry.binding.targetProperty, entry.property.defaultValue);
    }
    for (const mutation of hostMutations) {
      if (mutation.target !== "sceneLayer") continue;
      if (this.nodeNames.get(mutation.nodeId) !== mutation.layerName || mutation.property !== "visible") {
        throw new CoreFault("cross-layer mutation target changed during execution");
      }
      this.crossLayerOverrides.set(`${mutation.nodeId}:visible`, mutation.value);
      this.syncNodeHost(mutation.nodeId, "visible", mutation.value);
    }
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
        canvasSize: this.canvasSize,
        input: this.inputHost(),
        shared: this.sharedState,
        thisScene: this.sceneHost(),
        media: this.mediaHost(),
      }, entry.moduleState);
      entry.handlerFaults[handler] = 0;
      return true;
    } catch (error) {
      for (const key of Object.keys(entry.moduleState)) delete entry.moduleState[key];
      Object.assign(entry.moduleState, before);
      entry.handlerFaults[handler] = (entry.handlerFaults[handler] ?? 0) + 1;
      this.recordFault(entry, "media-event", error, handler);
      return false;
    }
  }

  /** Called by the desktop frame evaluator with player-owned decoded artwork. */
  setMediaThumbnailSnapshot(snapshot: { generation: number; hasThumbnail: boolean; primaryColor: readonly number[] }) {
    if (!this.desktopMedia || this.thumbnailGeneration === snapshot.generation) return;
    this.thumbnailGeneration = snapshot.generation;
    const event = { hasThumbnail: snapshot.hasThumbnail, primaryColor: snapshot.primaryColor.slice(0, 3), source: "nanomusic-current-media" };
    for (const entry of this.entries.values()) if (entry.mode === "media-event-vm") this.dispatchMediaHandler(entry, "mediaThumbnailChanged", event);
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
        ...(this.desktopMedia ? { albumArtist: current.artist } : {}),
        album: current.album,
        albumTitle: current.album,
        currentLyric: current.currentLyric,
        lyrics: current.lyrics.slice(0, 128),
        source: "nanomusic-current-media",
      }) || dispatched;
    }
    if (initial || previous.playing !== current.playing) {
      const stopped = this.desktopMedia && !current.playing && !current.title && !current.artist && !current.album && current.durationSeconds === 0;
      const event = {
        state: current.playing ? 1 : stopped ? 0 : 2,
        playbackState: current.playing ? "playing" : stopped ? "stopped" : "paused",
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

  private dispatchInputHandler(entry: InputEventVmEntry, handler: InputEventHandler, event?: Readonly<Record<string, unknown>>) {
    const fn = entry.program.vm?.functions[handler];
    if (!fn || (entry.handlerFaults[handler] ?? 0) >= 3) return undefined;
    const before = cloneBoundedModuleState(entry.moduleState);
    const argumentName = fn.parameters[0];
    try {
      const result = invokeBoundedScript(entry.program.vm!, handler, {
        runtimeSeconds: this.latestRuntimeSeconds,
        frameTimeSeconds: this.latestFrameTimeSeconds,
        date: this.latestDate,
        scriptProperties: this.effectiveScriptProperties(entry.property),
        arguments: argumentName ? { [argumentName]: event ?? {} } : undefined,
        thisLayer: this.layerHost(entry),
        canvasSize: this.canvasSize,
        input: this.inputHost(),
        shared: this.sharedState,
        thisScene: this.sceneHost(),
        media: this.mediaHost(),
      }, entry.moduleState);
      entry.handlerFaults[handler] = 0;
      return result;
    } catch (error) {
      for (const key of Object.keys(entry.moduleState)) delete entry.moduleState[key];
      Object.assign(entry.moduleState, before);
      entry.handlerFaults[handler] = (entry.handlerFaults[handler] ?? 0) + 1;
      this.recordFault(entry, "input-event", error, handler);
      return undefined;
    }
  }

  private inputEvent(button = 0, timeSeconds?: number) {
    return {
      worldPosition: [...this.cursorWorldPosition],
      screenPosition: [...this.cursorScreenPosition],
      button,
      buttons: this.pointerButtons,
      isPrimary: true,
      timeSeconds: Number.isFinite(timeSeconds) ? Math.max(0, timeSeconds!) : 0,
    };
  }

  private commitInputHostMutations(entry: InputEventVmEntry, mutations: readonly ScriptVmHostMutation[], designSize?: readonly [number, number]) {
    if (mutations.length === 0) return { ok: true, changed: false };
    const aliases = entry.binding.targetProperty === "origin" ? new Set(["origin", "position"]) : new Set([entry.binding.targetProperty]);
    const candidates = mutations.map((mutation) => {
      if (mutation.target !== "thisLayer" || !aliases.has(mutation.property)) return undefined;
      let value = cloneValue(mutation.value);
      if (entry.ownedMutationConstraint === "origin-drag-bounds") {
        if (!Array.isArray(value) || value.length < 3) return undefined;
        const width = Math.max(1, designSize?.[0] ?? 1);
        const height = Math.max(1, designSize?.[1] ?? 1);
        value = [
          Math.min(width * 2, Math.max(-width, Number(value[0]))),
          Math.min(height * 2, Math.max(-height, Number(value[1]))),
          Math.min(20_000, Math.max(-20_000, Number(value[2]))),
        ];
      }
      return { bindingId: entry.binding.id, value };
    });
    if (candidates.some((candidate) => candidate === undefined)) return { ok: false, changed: false };
    const batch = validateSceneScriptMutations(this.inventory, candidates);
    if (batch.accepted.length !== candidates.length) return { ok: false, changed: false };
    const finalValue = batch.accepted.at(-1)!.value;
    const changed = JSON.stringify(entry.property.defaultValue) !== JSON.stringify(finalValue);
    entry.shadowValue = cloneValue(finalValue);
    entry.property.defaultValue = cloneValue(finalValue);
    this.syncNodeHost(entry.binding.nodeId, entry.binding.targetProperty, finalValue);
    if (entry.ownedMutationConstraint === "origin-drag-bounds" && Array.isArray(finalValue) && entry.property.scriptProperties) {
      entry.property.scriptProperties.weizhix = finalValue[0];
      entry.property.scriptProperties.weizhiy = finalValue[1];
      entry.property.scriptProperties.weizhiz = finalValue[2];
    }
    return { ok: true, changed };
  }

  private applyInputHandler(entry: InputEventVmEntry, handler: InputEventHandler, button = 0, designSize?: readonly [number, number], timeSeconds?: number, actionSink?: ScriptVmHostAction[]) {
    const beforeModuleState = cloneBoundedModuleState(entry.moduleState);
    const beforeSharedState = cloneValue(this.sharedState) as Record<string, unknown>;
    const beforeShadow = cloneValue(entry.shadowValue);
    const beforeProperty = cloneValue(entry.property.defaultValue);
    const result = this.dispatchInputHandler(entry, handler, this.inputEvent(button, timeSeconds));
    if (!result || entry.disabled) return false;
    try {
      const committed = this.commitInputHostMutations(entry, result.hostMutations, designSize);
      if (!committed.ok) throw new CoreFault("input handler attempted a mutation outside its owned binding");
      if (result.hostActions.some((action) => this.nodeTypes.get(action.nodeId) !== "audio" || this.nodeNames.get(action.nodeId) !== action.layerName)) {
        throw new CoreFault("input handler attempted an action outside a current Scene audio layer");
      }
      if (entry.inputUpdatePolicy === "handler-mutations-only" || entry.inputUpdatePolicy === "next-frame" || !entry.program.vm?.functions.update) {
        entry.faults = 0;
        actionSink?.push(...result.hostActions);
        return true;
      }
      const before = JSON.stringify(entry.property.defaultValue);
      this.applyVmUpdate(entry, this.latestRuntimeSeconds, this.latestFrameTimeSeconds, this.latestDate);
      entry.faults = 0;
      actionSink?.push(...result.hostActions);
      return committed.changed || before !== JSON.stringify(entry.property.defaultValue);
    } catch (error) {
      for (const key of Object.keys(entry.moduleState)) delete entry.moduleState[key];
      Object.assign(entry.moduleState, beforeModuleState);
      for (const key of Object.keys(this.sharedState)) delete this.sharedState[key];
      Object.assign(this.sharedState, beforeSharedState);
      entry.shadowValue = beforeShadow;
      entry.property.defaultValue = beforeProperty;
      this.syncNodeHost(entry.binding.nodeId, entry.binding.targetProperty, beforeProperty);
      entry.faults += 1;
      if (entry.faults >= 3) entry.disabled = true;
      this.recordFault(entry, "input-commit", error, handler);
      return false;
    }
  }

  private dispatchUserProperties(entry: CoreEntry | MediaEventEntry | InputEventVmEntry, changedUserProperties: Readonly<Record<string, unknown>>) {
    const fn = entry.program.vm?.functions.applyUserProperties;
    if (!fn || entry.lifecycleFaults >= 3) return false;
    const argumentName = fn.parameters[0];
    try {
      invokeBoundedScript(entry.program.vm!, "applyUserProperties", {
        runtimeSeconds: this.latestRuntimeSeconds,
        frameTimeSeconds: this.latestFrameTimeSeconds,
        date: this.latestDate,
        scriptProperties: this.effectiveScriptProperties(entry.property),
        arguments: argumentName ? { [argumentName]: changedUserProperties } : undefined,
        thisLayer: this.layerHost(entry),
        canvasSize: this.canvasSize,
        input: this.inputHost(),
        shared: this.sharedState,
        thisScene: this.sceneHost(),
        media: this.mediaHost(),
      }, entry.moduleState);
      entry.lifecycleFaults = 0;
      return true;
    } catch (error) {
      entry.lifecycleFaults += 1;
      this.recordFault(entry, "user-properties", error, "applyUserProperties");
      return false;
    }
  }

  private userPropertyEvent(previous: Readonly<Record<string, unknown>>, current: Readonly<Record<string, unknown>>, initial = false) {
    const event = Object.create(null) as Record<string, unknown>;
    for (const name of Object.keys(current).slice(0, 64)) {
      if (!initial && Object.is(previous[name], current[name])) continue;
      event[name] = cloneValue(current[name]);
    }
    return event;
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
    if (this.modelScripts) return this.modelScripts.register(nodeId, bindingPaths, property as RuntimeProperty<unknown>);
    if (property.kind !== "script" || typeof property.scriptRef !== "string") return undefined;
    const fingerprint = fingerprintSceneScript(property.scriptRef);
    const compatibilityDomain = /\bengine\.nanoMusic\b/.test(property.scriptRef)
      ? "nanomusic-extension" as const
      : "wallpaper-standard" as const;
    const binding = this.inventory.bindings.find((candidate) => candidate.nodeId === nodeId
      && candidate.sourceFingerprint === fingerprint
      && bindingPaths.includes(candidate.bindingPath));
    if (!binding) return { status: "deferred", reason: "script binding was not found in the scene inventory" };
    if (binding.compatibility === "translated") return { status: "translated", bindingId: binding.id };
    if (binding.compatibility === "rejected") return { status: "rejected", bindingId: binding.id, reason: binding.reasons.join("; ") };
    if (property.scriptRef.includes("shared.mw6=s") && property.scriptRef.includes("mediaTimelineChanged")
      && property.scriptRef.includes("s.energy") && property.scriptRef.includes("s.spin")) {
      this.mediaDial = true;
      return { status: "translated", bindingId: binding.id, compileSource: "static-translator" };
    }
    if (binding.targetProperty === "origin" && this.canvasSize && Array.isArray(property.defaultValue)) {
      const keys = canvasPositionKeys(property.scriptRef);
      if (keys && keys.every(key => typeof property.scriptProperties?.[key] === "number")) {
        property.canvasOrigin = { keys, size: this.canvasSize };
        return { status: "translated", bindingId: binding.id, compileSource: "static-translator" };
      }
    }
    if (this.entries.size >= MAX_ACTIVE_BINDINGS) return { status: "deferred", bindingId: binding.id, reason: `active Core binding limit ${MAX_ACTIVE_BINDINGS} reached` };
    if (binding.capabilities.includes("script-audio")) {
      if (binding.imports.some(name => name !== "WEMath") || binding.capabilities.includes("script-dynamic-scene")) {
        return { status: "deferred", bindingId: binding.id, reason: "audio Host VM does not allow external imports or dynamic scene writes" };
      }
      const lowered = compileBoundedScriptModule(lowerGlowEnvelope(property.scriptRef), { allowAudioTiming: true, allowVectorInitializers: this.desktopMedia });
      if (!lowered.module) return { status: "deferred", bindingId: binding.id, reason: `audio Host VM lowering failed: ${lowered.reason ?? "unknown error"}` };
      if (!lowered.module.functions.update) return { status: "deferred", bindingId: binding.id, reason: "audio Host VM requires export function update" };
      if (lowered.module.hostCapabilities.audioBufferResolutions.length === 0) {
        return { status: "deferred", bindingId: binding.id, reason: "audio script did not register a supported 16/32/64-band buffer" };
      }
      const entry: CoreEntry = {
        mode: "core",
        binding,
        property: property as Extract<RuntimeProperty<unknown>, { kind: "script" }>,
        program: { body: [], vm: lowered.module },
        shadowValue: cloneValue(property.defaultValue),
        lastTick: -1,
        faults: 0,
        disabled: false,
        moduleState: createBoundedModuleState(lowered.module),
        lifecycleFaults: 0,
      };
      this.activateEntry(property, entry);
      this.dispatchInit(entry);
      this.dispatchUserProperties(entry, this.userPropertyEvent({}, this.userPropertyValues, true));
      return {
        status: "mapped",
        profile: "audio-host-vm",
        bindingId: binding.id,
        compatibilityDomain,
        compileSource: "profile-fast-compiler",
        executionRuntime: "opcode-vm",
        reason: `profile-fast-compiler lowered ${lowered.module.hostCapabilities.audioBufferResolutions.join("/")}-band audio to Opcode VM`,
      };
    }
    if (binding.capabilities.includes("script-input") && binding.targetProperty === "origin") {
      const drag = recognizeSceneScriptOriginDrag(property.scriptRef);
      if (!drag) return { status: "deferred", bindingId: binding.id, reason: "input script is outside the Origin Drag whitelist profile" };
      if (!Array.isArray(property.defaultValue) || property.defaultValue.length < 3 || !property.defaultValue.every((value) => typeof value === "number" && Number.isFinite(value))) {
        return { status: "deferred", bindingId: binding.id, reason: "origin drag requires a finite Vec3 binding" };
      }
      const writablePositionProperties = drag.initializesFromPositionProperties
        ? ["weizhix", "weizhiy", "weizhiz"].filter((name) => Object.prototype.hasOwnProperty.call(property.scriptProperties ?? {}, name))
        : [];
      if (drag.initializesFromPositionProperties && writablePositionProperties.length !== 3) {
        return { status: "deferred", bindingId: binding.id, reason: "origin drag position properties are incomplete" };
      }
      const lowered = compileBoundedScriptModule(property.scriptRef, {
        writableThisLayerMembers: ["origin"],
        writableScriptProperties: writablePositionProperties,
      });
      if (!lowered.module) {
        // Keep input handlers deferred. The offsets can still follow project
        // settings without executing the package script.
        if (drag.addsOriginOffsets) property.originOffsetKeys = writablePositionProperties;
        return { status: "deferred", bindingId: binding.id, reason: `origin-drag VM lowering failed: ${lowered.reason ?? "unknown error"}` };
      }
      if (!lowered.module.functions.cursorDown || !lowered.module.functions.cursorMove || !lowered.module.functions.cursorUp
        || !lowered.module.hostCapabilities.writableThisLayerMembers.includes("origin")) {
        return { status: "deferred", bindingId: binding.id, reason: "origin-drag VM requires down/move/up handlers and the owned origin mutation capability" };
      }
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
        lifecycleFaults: 0,
        inputUpdatePolicy: "handler-mutations-only",
        inputGateProperty: drag.gateProperty,
        ownedMutationConstraint: "origin-drag-bounds",
        hovered: false,
        pressed: false,
      };
      this.activateEntry(property, entry);
      this.dispatchInit(entry);
      this.dispatchUserProperties(entry, this.userPropertyEvent({}, this.userPropertyValues, true));
      if (lowered.module.functions.update) {
        try { this.applyVmUpdate(entry, this.latestRuntimeSeconds, this.latestFrameTimeSeconds, this.latestDate); }
        catch (error) { entry.faults = 1; this.recordFault(entry, "update", error, "registration"); }
      }
      return {
        status: "mapped",
        profile: "origin-drag",
        bindingId: binding.id,
        compatibilityDomain,
        compileSource: "profile-fast-compiler",
        executionRuntime: "opcode-vm",
        reason: drag.ignoresPersistentStorage ? "persistent Wallpaper Engine storage remains intentionally deferred" : "owned origin mutations lowered to the Event VM queue",
      };
    }
    if (binding.capabilities.includes("script-input") && binding.targetProperty === "scale" && recognizeSceneScriptHoverScale(property.scriptRef)) {
      if (!Array.isArray(property.defaultValue) || property.defaultValue.length < 3 || !property.defaultValue.slice(0, 3).every((value) => typeof value === "number" && Number.isFinite(value))) {
        return { status: "deferred", bindingId: binding.id, reason: "hover scale requires a finite Vec3 binding" };
      }
      const lowered = compileBoundedScriptModule(property.scriptRef, { allowVectorInitializers: this.desktopMedia });
      if (!lowered.module) return { status: "deferred", bindingId: binding.id, reason: `hover-scale VM lowering failed: ${lowered.reason ?? "unknown error"}` };
      if (!lowered.module.functions.update || !lowered.module.functions.cursorEnter || !lowered.module.functions.cursorLeave
        || lowered.module.hostCapabilities.weMathBindings.length === 0) {
        return { status: "deferred", bindingId: binding.id, reason: "hover-scale VM requires update, enter/leave handlers, and a bounded WEMath import" };
      }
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
        lifecycleFaults: 0,
        inputUpdatePolicy: "next-frame",
        hovered: false,
        pressed: false,
      };
      this.activateEntry(property, entry);
      this.dispatchInit(entry);
      this.dispatchUserProperties(entry, this.userPropertyEvent({}, this.userPropertyValues, true));
      return { status: "mapped", profile: "hover-scale", bindingId: binding.id, compatibilityDomain, compileSource: "profile-fast-compiler", executionRuntime: "opcode-vm", reason: "WEMath.mix lowered to bounded VM intrinsic" };
    }
    if (binding.capabilities.includes("script-media")) {
      const field = binding.targetProperty === "text"
        ? recognizeSceneScriptMediaText(property.scriptRef)
        : recognizeSceneScriptMediaState(property.scriptRef, binding.targetProperty);
      if (field) {
        const lowered = compileMediaHostBinding(property.scriptRef, field);
        if (!lowered.module) return { status: "deferred", bindingId: binding.id, reason: lowered.reason ?? "media Host VM lowering failed" };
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
          lifecycleFaults: 0,
          mediaUpdatePolicy: "snapshot",
        };
        this.activateEntry(property, entry);
        this.dispatchInit(entry);
        this.dispatchUserProperties(entry, this.userPropertyEvent({}, this.userPropertyValues, true));
        try { this.applyVmUpdate(entry, this.latestRuntimeSeconds, this.latestFrameTimeSeconds, this.latestDate); }
        catch (error) { entry.faults = 1; this.recordFault(entry, "update", error, "registration"); }
        const profile = binding.targetProperty === "text" ? "media-text" : field === "playing" ? "media-playback" : "media-timeline";
        return {
          status: "mapped",
          profile,
          bindingId: binding.id,
          compatibilityDomain,
          compileSource: lowered.compileSource,
          executionRuntime: "opcode-vm",
          reason: lowered.fallbackReason
            ? `profile-fast-compiler lowered Wallpaper media listener to read-only NanoMusic ${field} Host`
            : `generic AST lowered read-only NanoMusic ${field} Host access`,
        };
      }
      if (binding.targetProperty === "text") {
        return { status: "deferred", bindingId: binding.id, reason: "media text script is outside the NanoMusic media whitelist profile" };
      }
    }
    if (binding.capabilities.includes("script-input")) {
      const layerName = recognizeSceneScriptDoubleClickAudio(property.scriptRef);
      if (layerName) {
        const nodeId = this.firstNodeByName.get(layerName);
        if (!nodeId || this.nodeTypes.get(nodeId) !== "audio") {
          return { status: "deferred", bindingId: binding.id, reason: `double-click audio target ${layerName} is not a named Scene audio layer` };
        }
        const lowered = compileDoubleClickAudioBinding(layerName);
        if (!lowered.module?.functions.cursorClick || !lowered.module.hostCapabilities.sceneAudioActions) {
          return { status: "deferred", bindingId: binding.id, reason: `double-click audio VM lowering failed: ${lowered.reason ?? "missing cursorClick action capability"}` };
        }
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
          lifecycleFaults: 0,
          inputUpdatePolicy: "handler-mutations-only",
          hovered: false,
          pressed: false,
        };
        this.activateEntry(property, entry);
        return { status: "mapped", profile: "double-click-audio", bindingId: binding.id, compatibilityDomain, compileSource: "profile-fast-compiler", executionRuntime: "opcode-vm", reason: `double-click state and ${layerName} action lowered to Input Event VM` };
      }
    }
    const exportedInputHandlers = INPUT_EVENT_HANDLERS.filter((name) => binding.exports.includes(name));
    if (exportedInputHandlers.length > 0 && binding.imports.length === 0 && !binding.capabilities.includes("script-dynamic-scene")) {
      const lowered = compileBoundedScriptModule(property.scriptRef, { allowVectorInitializers: this.desktopMedia });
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
        lifecycleFaults: 0,
        inputUpdatePolicy: "immediate",
        hovered: false,
        pressed: false,
      };
      this.activateEntry(property, entry);
      this.dispatchInit(entry);
      this.dispatchUserProperties(entry, this.userPropertyEvent({}, this.userPropertyValues, true));
      try {
        this.applyVmUpdate(entry, this.latestRuntimeSeconds, this.latestFrameTimeSeconds, this.latestDate);
      } catch (error) {
        entry.faults = 1;
        this.recordFault(entry, "update", error, "registration");
      }
      return {
        status: "mapped",
        profile: "input-event-vm",
        bindingId: binding.id,
        compatibilityDomain,
        compileSource: "generic-ast",
        executionRuntime: "opcode-vm",
        reason: `mapped ${exportedInputHandlers.length} bounded input event handler(s) with read-only thisLayer/input hosts`,
      };
    }
    const exportedMediaHandlers = [...MEDIA_EVENT_HANDLERS, ...(this.desktopMedia ? ["mediaThumbnailChanged" as const] : [])].filter((name) => binding.exports.includes(name));
    if (exportedMediaHandlers.length > 0 && binding.imports.length === 0 && !binding.capabilities.includes("script-dynamic-scene")) {
      const lowered = compileBoundedScriptModule(property.scriptRef, { allowVectorInitializers: this.desktopMedia });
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
        lifecycleFaults: 0,
        mediaUpdatePolicy: "event-handlers",
      };
      this.activateEntry(property, entry);
      this.dispatchInit(entry);
      this.dispatchUserProperties(entry, this.userPropertyEvent({}, this.userPropertyValues, true));
      this.dispatchMediaEvents(entry, undefined, this.mediaSnapshot);
      try {
        this.applyVmUpdate(entry, this.latestRuntimeSeconds, this.latestFrameTimeSeconds, this.latestDate);
      } catch (error) {
        entry.faults = 1;
        this.recordFault(entry, "update", error, "registration");
      }
      return {
        status: "mapped",
        profile: "media-event-vm",
        bindingId: binding.id,
        compatibilityDomain,
        compileSource: "generic-ast",
        executionRuntime: "opcode-vm",
        reason: `mapped ${exportedMediaHandlers.length} bounded media event handler(s) to NanoMusic current media`,
      };
    }
    const modelCompatibility = this.degreeAngleNodeIds.has(nodeId);
    if (binding.compatibility !== "core-candidate" && !modelCompatibility) return { status: "deferred", bindingId: binding.id, reason: binding.reasons.join("; ") };
    // The media dial's initializer only forwards to update(). The VM calls
    // update on its first frame and deliberately disallows local calls.
    const source = property.scriptRef.includes("const s=shared.mw6;")
      ? property.scriptRef.replace(/export function init\(\)\s*\{\s*return update\(\);\s*\}\s*$/, "")
      : property.scriptRef;
    const compiled = compileSceneScriptCore(source, {
      allowVectorInitializers: modelCompatibility,
      allowSceneLayerVisibilityWrites: /\bthisScene\.getLayer\s*\([^\r\n)]{1,512}\)\.visible\s*=/.test(property.scriptRef),
    });
    if (!compiled.program) return { status: "deferred", bindingId: binding.id, reason: compiled.reason ?? "Core compilation failed" };
    const entry: CoreEntry = {
      mode: "core",
      binding,
      property: property as Extract<RuntimeProperty<unknown>, { kind: "script" }>,
      program: compiled.program,
      shadowValue: cloneValue(property.defaultValue),
      lastTick: -1,
      faults: 0,
      disabled: false,
      moduleState: createBoundedModuleState(compiled.program.vm!),
      lifecycleFaults: 0,
    };
    this.activateEntry(property, entry);
    this.dispatchInit(entry);
    this.dispatchUserProperties(entry, this.userPropertyEvent({}, this.userPropertyValues, true));
    return { status: "mapped", profile: "core", bindingId: binding.id, compatibilityDomain, compileSource: "generic-ast", executionRuntime: "opcode-vm" };
  }

  advance(runtimeSeconds: number, date = new Date(), audioFrame?: Readonly<SceneAudioFrame>, audioGain = 1, frameTimeSeconds = 1 / FIXED_HZ, absoluteTimeTick = false) {
    const safeRuntime = Math.max(0, Number.isFinite(runtimeSeconds) ? runtimeSeconds : 0);
    const safeFrameTime = Math.min(0.1, Math.max(0, Number.isFinite(frameTimeSeconds) ? frameTimeSeconds : 1 / FIXED_HZ));
    const fixedTick = this.clockMode === "fixed-deterministic" || absoluteTimeTick;
    // Acceptance draws must not advance a frame-counted callback twice
    // at one absolute time. Negative live ticks cannot collide with seeks.
    const tick = fixedTick ? Math.floor(safeRuntime * FIXED_HZ + 1e-6)
      : this.macSceneCompatibility ? -(this.frameSequence++ + 2) : this.frameSequence++;
    const effectiveRuntime = fixedTick ? tick / FIXED_HZ : safeRuntime;
    const effectiveFrameTime = fixedTick ? 1 / FIXED_HZ : safeFrameTime;
    this.latestRuntimeSeconds = effectiveRuntime;
    this.latestFrameTimeSeconds = effectiveFrameTime;
    this.latestDate = new Date(date.getTime());
    const vmAudioBuffers = createVmAudioBuffers(audioFrame, audioGain);
    if (this.mediaDial) {
      const { durationSeconds, positionSeconds, playing } = this.mediaSnapshot;
      const bins = vmAudioBuffers["16"].average;
      const energy = playing && this.userPropertyValues.audio_enabled !== false
        ? Math.min(1, (bins[1] + bins[2]) * 1.5) : 0;
      this.sharedState.mw6 = {
        p: durationSeconds > 0 ? Math.min(1, Math.max(0, positionSeconds / durationSeconds)) : -1,
        energy, spin: (effectiveRuntime * 0.42) % (2 * Math.PI),
      };
    }
    if (this.modelScripts) { this.modelScripts.advance(safeRuntime, safeFrameTime, vmAudioBuffers, {cursorWorldPosition: this.cursorWorldPosition, cursorScreenPosition: this.cursorScreenPosition}, this.userPropertyValues, date); return; }
    for (const entry of this.entries.values()) this.resetTimelineFrameBase(entry, effectiveRuntime);
    for (const entry of this.entries.values()) {
      if (entry.mode === "media-event-vm" && entry.mediaUpdatePolicy === "snapshot") continue;
      if (entry.mode === "input-event-vm" && !entry.program.vm?.functions.update) continue;
      if (entry.disabled || entry.lastTick === tick) continue;
      entry.lastTick = tick;
      try {
        this.applyVmUpdate(entry, effectiveRuntime, effectiveFrameTime, date, vmAudioBuffers);
        entry.faults = 0;
      } catch (error) {
        entry.faults += 1;
        if (entry.faults >= 3) entry.disabled = true;
        this.recordFault(entry, "update", error, "update");
      }
    }
  }

  get mappedBindings() {
    return this.modelScripts?.bindingCount ?? this.entries.size;
  }

  get animatedBindings() {
    return [...this.entries.values()].filter((entry) => !(entry.mode === "media-event-vm" && entry.mediaUpdatePolicy === "snapshot")
      && !(entry.mode === "input-event-vm" && !entry.program.vm?.functions.update)).length;
  }

  hasInputBinding(nodeId: string) {
    if (this.modelScripts) return this.modelScripts.hasHandler(nodeId, ["cursorDown", "cursorMove", "cursorUp"]);
    return [...this.entries.values()].some((entry) => entry.binding.nodeId === nodeId && entry.mode === "input-event-vm"
      && ["cursorDown", "cursorMove", "cursorUp"].some((name) => entry.program.vm?.functions[name]));
  }

  hasHoverBinding(nodeId: string) {
    if (this.modelScripts) return this.modelScripts.hasHandler(nodeId, ["cursorEnter", "cursorLeave", "cursorMove"]);
    return [...this.entries.values()].some((entry) => entry.binding.nodeId === nodeId && entry.mode === "input-event-vm"
      && ["cursorEnter", "cursorLeave", "cursorMove"].some((name) => entry.program.vm?.functions[name]));
  }

  hasClickBinding(nodeId: string) {
    if (this.modelScripts) return this.modelScripts.hasHandler(nodeId, ["cursorClick"]);
    return [...this.entries.values()].some((entry) => entry.binding.nodeId === nodeId
      && entry.mode === "input-event-vm" && entry.program.vm?.functions.cursorClick !== undefined);
  }

  pointerClick(nodeId: string, eventSeconds: number, worldPosition?: readonly [number, number, number], screenPosition?: readonly [number, number]) {
    if (worldPosition) this.cursorWorldPosition = [...worldPosition];
    if (screenPosition) this.cursorScreenPosition = [...screenPosition];
    if (this.modelScripts) return this.modelScripts.input(nodeId, "cursorClick", { position: worldPosition, button: 0 }) ? {kind: "input-updated" as const} : undefined;
    let inputUpdated = false;
    const now = Number.isFinite(eventSeconds) ? Math.max(0, eventSeconds) : 0;
    for (const candidate of this.entries.values()) {
      if (candidate.binding.nodeId !== nodeId) continue;
      if (candidate.mode === "input-event-vm" && candidate.program.vm?.functions.cursorClick) {
        const actions: ScriptVmHostAction[] = [];
        const applied = this.applyInputHandler(candidate, "cursorClick", 0, undefined, now, actions);
        if (actions[0]) return { kind: "toggle-scene-audio" as const, layerName: actions[0].layerName };
        if (candidate.inputUpdatePolicy !== "handler-mutations-only") inputUpdated = applied || inputUpdated;
      }
    }
    return inputUpdated ? { kind: "input-updated" as const } : undefined;
  }

  pointerHover(nodeId: string | undefined, worldPosition?: readonly [number, number, number], screenPosition?: readonly [number, number]) {
    if (worldPosition) this.cursorWorldPosition = [...worldPosition];
    if (screenPosition) this.cursorScreenPosition = [...screenPosition];
    if (this.modelScripts) return this.modelScripts.input(nodeId, "hover", { position: worldPosition });
    let changed = false;
    for (const entry of this.entries.values()) {
      if (entry.mode !== "input-event-vm") continue;
      const hovered = entry.binding.nodeId === nodeId;
      if (entry.hovered === hovered) continue;
      entry.hovered = hovered;
      changed = true;
      const handler = hovered ? "cursorEnter" : "cursorLeave";
      if (entry.program.vm?.functions[handler]) this.applyInputHandler(entry, handler);
    }
    return changed;
  }

  pointerDown(nodeId: string, worldPosition: readonly [number, number, number], screenPosition?: readonly [number, number], button = 0) {
    this.cursorWorldPosition = [...worldPosition];
    if (screenPosition) this.cursorScreenPosition = [...screenPosition];
    this.pointerButtons = 1;
    if (this.modelScripts) return this.modelScripts.input(nodeId, "cursorDown", {position: worldPosition, button});
    let handled = false;
    for (const entry of this.entries.values()) {
      if (entry.binding.nodeId !== nodeId) continue;
      if (entry.mode === "input-event-vm" && ["cursorDown", "cursorMove", "cursorUp"].some((name) => entry.program.vm?.functions[name])) {
        const properties = this.effectiveScriptProperties(entry.property);
        if (entry.inputGateProperty && properties[entry.inputGateProperty] !== true) continue;
        entry.pressed = true;
        if (entry.program.vm?.functions.cursorDown && !this.applyInputHandler(entry, "cursorDown", button)) {
          entry.pressed = false;
          continue;
        }
        handled = true;
      }
    }
    return handled;
  }

  pointerMove(worldPosition: readonly [number, number, number], designSize: readonly [number, number], screenPosition?: readonly [number, number]) {
    this.cursorWorldPosition = [...worldPosition];
    if (screenPosition) this.cursorScreenPosition = [...screenPosition];
    if (this.modelScripts) return this.modelScripts.input(undefined, "cursorMove", {position: worldPosition});
    let changed = false;
    for (const candidate of this.entries.values()) {
      if (candidate.mode === "input-event-vm" && (candidate.hovered || candidate.pressed) && candidate.program.vm?.functions.cursorMove) {
        const properties = this.effectiveScriptProperties(candidate.property);
        if (candidate.inputGateProperty && properties[candidate.inputGateProperty] !== true) {
          if (candidate.pressed) {
            candidate.pressed = false;
            if (candidate.program.vm?.functions.cursorUp) this.applyInputHandler(candidate, "cursorUp");
          }
          continue;
        }
        changed = this.applyInputHandler(candidate, "cursorMove", 0, designSize) || changed;
      }
    }
    return changed;
  }

  pointerUp(worldPosition?: readonly [number, number, number], screenPosition?: readonly [number, number], button = 0) {
    if (worldPosition) this.cursorWorldPosition = [...worldPosition];
    if (screenPosition) this.cursorScreenPosition = [...screenPosition];
    this.pointerButtons = 0;
    if (this.modelScripts) return this.modelScripts.input(undefined, "cursorUp", {position: worldPosition, button});
    let changed = false;
    for (const entry of this.entries.values()) {
      if (entry.mode !== "input-event-vm" || !entry.pressed) continue;
      entry.pressed = false;
      changed = this.applyInputHandler(entry, "cursorUp", button) || changed;
    }
    return changed;
  }

  setMediaSnapshot(snapshot: Partial<SceneScriptMediaSnapshot>) {
    const previous = this.mediaSnapshot;
    this.mediaSnapshot = createSceneScriptMediaSnapshot({ ...previous, ...snapshot });
    let changed = false;
    for (const entry of this.entries.values()) {
      if (entry.mode !== "media-event-vm") continue;
      this.resetTimelineFrameBase(entry, this.latestRuntimeSeconds);
      if (entry.mediaUpdatePolicy === "snapshot") {
        if (entry.disabled) continue;
        try {
          const before = JSON.stringify(entry.property.defaultValue);
          this.applyVmUpdate(entry, this.latestRuntimeSeconds, this.latestFrameTimeSeconds, this.latestDate);
          entry.faults = 0;
          changed = before !== JSON.stringify(entry.property.defaultValue) || changed;
        } catch (error) {
          entry.faults += 1;
          if (entry.faults >= 3) entry.disabled = true;
          this.recordFault(entry, "update", error, "mediaSnapshot");
        }
        continue;
      }
      const dispatched = this.dispatchMediaEvents(entry, previous, this.mediaSnapshot);
      if (!dispatched || entry.disabled) continue;
      try {
        const before = cloneValue(entry.property.defaultValue);
        this.applyVmUpdate(entry, this.latestRuntimeSeconds, this.latestFrameTimeSeconds, this.latestDate);
        entry.faults = 0;
        changed = JSON.stringify(before) !== JSON.stringify(entry.property.defaultValue) || changed;
      } catch (error) {
        entry.faults += 1;
        if (entry.faults >= 3) entry.disabled = true;
        this.recordFault(entry, "update", error, "afterMediaEvent");
      }
    }
    return changed;
  }

  setUserPropertyValues(values: Readonly<Record<string, unknown>>) {
    const previous = this.userPropertyValues;
    const current = { ...values };
    const event = this.userPropertyEvent(previous, current);
    if (Object.keys(event).length === 0) return false;
    this.userPropertyValues = current;
    let changed = false;
    for (const entry of this.entries.values()) {
      if (entry.mode !== "core" && entry.mode !== "media-event-vm" && entry.mode !== "input-event-vm") continue;
      this.resetTimelineFrameBase(entry, this.latestRuntimeSeconds);
      if (!this.dispatchUserProperties(entry, event) || entry.disabled) continue;
      try {
        const before = JSON.stringify(entry.property.defaultValue);
        this.applyVmUpdate(entry, this.latestRuntimeSeconds, this.latestFrameTimeSeconds, this.latestDate);
        entry.faults = 0;
        changed = before !== JSON.stringify(entry.property.defaultValue) || changed;
      } catch (error) {
        entry.faults += 1;
        if (entry.faults >= 3) entry.disabled = true;
        this.recordFault(entry, "update", error, "afterUserProperties");
      }
    }
    return changed;
  }

  isMapped(property: RuntimeProperty<unknown>) {
    return this.modelScripts?.hasProperty(property) ?? this.entries.has(property);
  }
}
