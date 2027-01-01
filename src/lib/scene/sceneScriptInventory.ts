import { recognizeDynamicTextBinding } from "./sceneDynamicText.ts";

export type SceneScriptCapability =
  | "script-static-value"
  | "script-core"
  | "script-audio"
  | "script-input"
  | "script-user-properties"
  | "script-media"
  | "script-dynamic-scene"
  | "script-unsupported";

export type SceneScriptCompatibility = "translated" | "core-candidate" | "deferred" | "rejected";

export type SceneScriptBindingInventory = {
  id: string;
  nodeId: string;
  nodeName?: string;
  bindingPath: string;
  targetProperty: string;
  sourceLength: number;
  sourceFingerprint: string;
  scriptPropertyNames: string[];
  exports: string[];
  imports: string[];
  hostReferences: string[];
  apiCalls: string[];
  propertyWrites: string[];
  forbiddenIdentifiers: string[];
  capabilities: SceneScriptCapability[];
  compatibility: SceneScriptCompatibility;
  reasons: string[];
};

export type SceneScriptInventory = {
  schemaVersion: 1;
  bindings: SceneScriptBindingInventory[];
  truncated: boolean;
  summary: {
    total: number;
    translated: number;
    coreCandidates: number;
    deferred: number;
    rejected: number;
    capabilities: Partial<Record<SceneScriptCapability, number>>;
  };
};

type JsonRecord = Record<string, unknown>;
type RawBinding = { nodeId: string; nodeName?: string; bindingPath: string; source: string; scriptProperties: unknown };

const MAX_BINDINGS = 256;
const MAX_SOURCE_LENGTH = 65_536;
const MAX_TOTAL_SOURCE_LENGTH = 2_097_152;
const FORBIDDEN_IDENTIFIERS = [
  "eval", "Function", "fetch", "XMLHttpRequest", "WebSocket", "window", "document", "navigator",
  "Worker", "SharedWorker", "importScripts", "globalThis", "Deno", "process", "require", "__TAURI__",
] as const;
const CORE_HOST_REFERENCES = new Set([
  "engine.frametime", "engine.runtime", "engine.timeOfDay", "engine.screenResolution", "engine.canvasSize",
  "engine.userProperties", "thisLayer.origin", "thisLayer.angles", "thisLayer.scale", "thisLayer.visible",
  "thisLayer.parallaxDepth", "thisLayer.name", "input.cursorScreenPosition", "input.cursorWorldPosition",
  "thisScene.getLayer",
  "thisScene.getLayerCount",
]);

const isRecord = (value: unknown): value is JsonRecord => typeof value === "object" && value !== null && !Array.isArray(value);
const uniqueSorted = (values: Iterable<string>) => [...new Set(values)].sort((left, right) => left.localeCompare(right));

export function fingerprintSceneScript(source: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function maskLiteralsAndComments(source: string) {
  let result = "";
  let state: "code" | "single" | "double" | "template" | "line-comment" | "block-comment" = "code";
  let escaped = false;
  let templateExpressionDepth = 0;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    const next = source[index + 1];
    if (state === "code") {
      if (templateExpressionDepth > 0 && character === "{") { templateExpressionDepth += 1; result += character; continue; }
      if (templateExpressionDepth > 0 && character === "}") {
        templateExpressionDepth -= 1;
        result += " ";
        if (templateExpressionDepth === 0) state = "template";
        continue;
      }
      if (character === "/" && next === "/") { result += "  "; index += 1; state = "line-comment"; continue; }
      if (character === "/" && next === "*") { result += "  "; index += 1; state = "block-comment"; continue; }
      if (character === "'") state = "single";
      else if (character === '"') state = "double";
      else if (character === "`") state = "template";
      result += state === "code" ? character : " ";
      continue;
    }
    if (state === "line-comment") {
      if (character === "\n" || character === "\r") { state = "code"; result += character; } else result += " ";
      continue;
    }
    if (state === "block-comment") {
      if (character === "*" && next === "/") { result += "  "; index += 1; state = "code"; }
      else result += character === "\n" || character === "\r" ? character : " ";
      continue;
    }
    if (state === "template" && character === "$" && next === "{") {
      result += "  ";
      index += 1;
      templateExpressionDepth = 1;
      state = "code";
      continue;
    }
    result += character === "\n" || character === "\r" ? character : " ";
    if (escaped) { escaped = false; continue; }
    if (character === "\\") { escaped = true; continue; }
    if ((state === "single" && character === "'") || (state === "double" && character === '"') || (state === "template" && character === "`")) state = "code";
  }
  return result;
}

function collectBindings(source: unknown) {
  if (!isRecord(source) || !Array.isArray(source.objects)) return { bindings: [] as RawBinding[], truncated: false };
  const bindings: RawBinding[] = [];
  let totalSourceLength = 0;
  let truncated = false;
  source.objects.forEach((rawObject, objectIndex) => {
    if (!isRecord(rawObject) || truncated) return;
    const nodeId = String(rawObject.id ?? rawObject.name ?? `node-${objectIndex}`);
    const nodeName = typeof rawObject.name === "string" ? rawObject.name : undefined;
    const visit = (value: unknown, path: string, depth: number) => {
      if (truncated || depth > 16 || !isRecord(value)) return;
      if (typeof value.script === "string") {
        if (bindings.length >= MAX_BINDINGS || totalSourceLength + value.script.length > MAX_TOTAL_SOURCE_LENGTH) { truncated = true; return; }
        bindings.push({ nodeId, nodeName, bindingPath: path || "unknown", source: value.script, scriptProperties: value.scriptproperties });
        totalSourceLength += value.script.length;
      }
      for (const [key, child] of Object.entries(value)) {
        if (key === "script" || key === "scriptproperties") continue;
        if (Array.isArray(child)) child.forEach((item, index) => visit(item, path ? `${path}.${key}[${index}]` : `${key}[${index}]`, depth + 1));
        else if (isRecord(child)) visit(child, path ? `${path}.${key}` : key, depth + 1);
      }
    };
    for (const [key, value] of Object.entries(rawObject)) {
      if (Array.isArray(value)) value.forEach((item, index) => visit(item, `${key}[${index}]`, 1));
      else if (isRecord(value)) visit(value, key, 1);
    }
  });
  return { bindings, truncated };
}

function scanBinding(binding: RawBinding, index: number): SceneScriptBindingInventory {
  const source = binding.source;
  const code = maskLiteralsAndComments(source);
  const exports = uniqueSorted([
    ...[...code.matchAll(/\bexport\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)].map((match) => match[1]),
    ...[...code.matchAll(/\bexport\s+(?:const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)].map((match) => match[1]),
  ]);
  const imports = uniqueSorted([
    ...[...source.matchAll(/\bimport\s+(?:[^;\n]*?\s+from\s+)?["']([^"']{1,512})["']/g)].map((match) => match[1]),
    ...[...source.matchAll(/\bimport\s*\(\s*["']([^"']{1,512})["']\s*\)/g)].map((match) => match[1]),
  ]);
  const hostReferences = uniqueSorted([...code.matchAll(/\b(engine|thisScene|thisLayer|thisObject|input|shared)\.([A-Za-z_$][\w$]*)/g)].map((match) => `${match[1]}.${match[2]}`));
  const apiCalls = uniqueSorted([...code.matchAll(/\b(engine|thisScene|thisLayer|thisObject|input|shared)\.([A-Za-z_$][\w$]*)\s*\(/g)].map((match) => `${match[1]}.${match[2]}`));
  const propertyWrites = uniqueSorted([...code.matchAll(/\b(thisScene|thisLayer|thisObject|shared)\.([A-Za-z_$][\w$]*)\s*(?:=|\+=|-=|\*=|\/=|\+\+|--)/g)].map((match) => `${match[1]}.${match[2]}`));
  const forbiddenIdentifiers = FORBIDDEN_IDENTIFIERS.filter((identifier) => new RegExp(`\\b${identifier.replace(/\$/g, "\\$")}\\b`).test(code));
  const capabilities = new Set<SceneScriptCapability>();
  const exportedEvents = new Set(exports);
  const hasHostPrefix = (prefix: string) => hostReferences.some((reference) => reference.startsWith(prefix));
  if (exportedEvents.has("update") || exportedEvents.has("init") || exportedEvents.has("destroy") || hostReferences.length > 0) capabilities.add("script-core");
  if (apiCalls.includes("engine.registerAudioBuffers") || /\bAUDIO_RESOLUTION_(?:16|32|64)\b/.test(code)) capabilities.add("script-audio");
  if ([...exportedEvents].some((name) => /^cursor(?:Enter|Leave|Move|Down|Up|Click)$/.test(name)) || hasHostPrefix("input.")) capabilities.add("script-input");
  if (exportedEvents.has("applyUserProperties") || hostReferences.includes("engine.userProperties") || /\bscriptProperties\b/.test(code)) capabilities.add("script-user-properties");
  if (/\b(?:media(?:Properties|PlaybackState)?|registerMedia[A-Za-z]*|track|album|artist|playback|timeline|lyric|nanoMusic)\b/i.test(code) && hasHostPrefix("engine.")) capabilities.add("script-media");
  if (propertyWrites.some((write) => write.startsWith("thisScene.")) || /\b(?:createLayer|setParent|createObject|createParticleSystem)\b/.test(code)) capabilities.add("script-dynamic-scene");
  // Declarative date/time translation produces text and is only valid for a
  // text binding. Date-driven rotation scripts can read the same clock APIs
  // but must remain executable Core candidates.
  const translated = binding.bindingPath.replace(/\[\d+\]/g, "").split(".").at(-1) === "text"
    && recognizeDynamicTextBinding(source, binding.scriptProperties) !== undefined;
  if (translated || (hostReferences.length === 0 && imports.length === 0 && exportedEvents.has("update"))) capabilities.add("script-static-value");
  const deferredReferences = hostReferences.filter((reference) => !CORE_HOST_REFERENCES.has(reference) && !reference.startsWith("shared."));
  if (forbiddenIdentifiers.length > 0 || source.length > MAX_SOURCE_LENGTH) capabilities.add("script-unsupported");
  // WEMath namespace bindings are VM intrinsics. No external module
  // lookup is performed; the compiler checks the import form.
  const externalImports = imports.filter(name => name !== "WEMath");
  const reasons: string[] = [];
  let compatibility: SceneScriptCompatibility;
  if (source.length > MAX_SOURCE_LENGTH) reasons.push(`source exceeds ${MAX_SOURCE_LENGTH} characters`);
  if (forbiddenIdentifiers.length > 0) reasons.push(`forbidden identifiers: ${forbiddenIdentifiers.join(", ")}`);
  if (source.length > MAX_SOURCE_LENGTH || forbiddenIdentifiers.length > 0) compatibility = "rejected";
  else if (translated) { compatibility = "translated"; reasons.push("mapped to a declarative dynamic-text binding"); }
  else if (externalImports.length > 0 || deferredReferences.length > 0 || [...capabilities].some((capability) => ["script-audio", "script-input", "script-media", "script-dynamic-scene"].includes(capability))) {
    compatibility = "deferred";
    if (externalImports.length > 0) reasons.push(`module resolver required: ${externalImports.join(", ")}`);
    if (deferredReferences.length > 0) reasons.push(`host APIs deferred: ${deferredReferences.join(", ")}`);
  } else { compatibility = "core-candidate"; reasons.push("eligible for the bounded SceneScript Core whitelist"); }
  const propertyNames = isRecord(binding.scriptProperties) ? Object.keys(binding.scriptProperties).slice(0, 128).sort() : [];
  const targetProperty = binding.bindingPath.replace(/\[\d+\]/g, "").split(".").filter(Boolean).at(-1) ?? "unknown";
  return {
    id: `${binding.nodeId}:${index}:${fingerprintSceneScript(source)}`,
    nodeId: binding.nodeId,
    nodeName: binding.nodeName,
    bindingPath: binding.bindingPath,
    targetProperty,
    sourceLength: source.length,
    sourceFingerprint: fingerprintSceneScript(source),
    scriptPropertyNames: propertyNames,
    exports,
    imports,
    hostReferences,
    apiCalls,
    propertyWrites,
    forbiddenIdentifiers: [...forbiddenIdentifiers],
    capabilities: uniqueSorted(capabilities) as SceneScriptCapability[],
    compatibility,
    reasons,
  };
}

export function scanSceneScriptInventory(source: unknown): SceneScriptInventory {
  const collected = collectBindings(source);
  const bindings = collected.bindings.map(scanBinding);
  const capabilities: Partial<Record<SceneScriptCapability, number>> = {};
  for (const binding of bindings) for (const capability of binding.capabilities) capabilities[capability] = (capabilities[capability] ?? 0) + 1;
  return {
    schemaVersion: 1,
    bindings,
    truncated: collected.truncated,
    summary: {
      total: bindings.length,
      translated: bindings.filter((binding) => binding.compatibility === "translated").length,
      coreCandidates: bindings.filter((binding) => binding.compatibility === "core-candidate").length,
      deferred: bindings.filter((binding) => binding.compatibility === "deferred").length,
      rejected: bindings.filter((binding) => binding.compatibility === "rejected").length,
      capabilities,
    },
  };
}
