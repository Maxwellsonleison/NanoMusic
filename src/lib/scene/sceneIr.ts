import type { SceneManifest } from "../visualLibrary";

export type RuntimeProperty<T> =
  | { kind: "constant"; value: T }
  | { kind: "timeline"; defaultValue: T; tracks: unknown[] }
  | { kind: "script"; defaultValue: T; scriptRef?: string }
  | { kind: "user-property"; defaultValue: T; propertyName: string };

export type SceneDiagnostic = { code: string; severity: "warning" | "error"; message: string; nodeId?: string };

export type ImageNodeIR = {
  kind: "image";
  id: string;
  name?: string;
  parentId?: string;
  visible: RuntimeProperty<boolean>;
  position: RuntimeProperty<[number, number, number]>;
  scale: RuntimeProperty<[number, number, number]>;
  rotation: RuntimeProperty<[number, number, number]>;
  opacity: RuntimeProperty<number>;
  color: RuntimeProperty<[number, number, number]>;
  brightness: RuntimeProperty<number>;
  size: [number, number];
  zIndex: number;
  textureId: string;
  blendMode: "normal" | "translucent" | "additive";
  fitMode: "cover" | "contain" | "stretch";
  compatibility: "fully-supported" | "supported-with-effect-fallback" | "base-layer-only";
};

export type UnsupportedNodeIR = { kind: "unsupported"; id: string; name?: string; sourceType: string; reason: string };
export type SceneNodeIR = ImageNodeIR | UnsupportedNodeIR;
export type SceneIR = {
  version?: number;
  designSize: [number, number];
  clearColor: [number, number, number, number];
  nodes: SceneNodeIR[];
  diagnostics: SceneDiagnostic[];
};

type JsonRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is JsonRecord => typeof value === "object" && value !== null && !Array.isArray(value);

function finite(value: unknown, fallback: number) {
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value));
  return Number.isFinite(parsed) ? parsed : fallback;
}

function vector(value: unknown, length: number, fallback: number[]) {
  const source = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.trim().split(/[\s,]+/)
      : [];
  return Array.from({ length }, (_, index) => finite(source[index], fallback[index] ?? 0));
}

function vec3(value: unknown, fallback: [number, number, number]): [number, number, number] {
  return vector(value, 3, fallback) as [number, number, number];
}

function vec2(value: unknown, fallback: [number, number]): [number, number] {
  return vector(value, 2, fallback) as [number, number];
}

function runtimeProperty<T>(value: unknown, fallback: T, decode: (value: unknown, fallback: T) => T): RuntimeProperty<T> {
  if (!isRecord(value)) return { kind: "constant", value: decode(value, fallback) };
  const defaultValue = decode(value.value, fallback);
  if (Array.isArray(value.timeline)) return { kind: "timeline", defaultValue, tracks: value.timeline };
  if (typeof value.script === "string") return { kind: "script", defaultValue, scriptRef: value.script };
  if (typeof value.property === "string") return { kind: "user-property", defaultValue, propertyName: value.property };
  return { kind: "constant", value: defaultValue };
}

function nodeType(object: JsonRecord) {
  if (typeof object.image === "string") return "image";
  if (object.text !== undefined) return "text";
  if (typeof object.particle === "string") return "particle";
  if (typeof object.sound === "string") return "audio";
  return String(object.type ?? "unknown").toLowerCase();
}

export function parseSceneIr(source: unknown, manifest?: SceneManifest): SceneIR {
  const diagnostics: SceneDiagnostic[] = [];
  if (!isRecord(source)) {
    return { designSize: [1920, 1080], clearColor: [0, 0, 0, 1], nodes: [], diagnostics: [{ code: "SceneRootInvalid", severity: "error", message: "Scene root is not an object." }] };
  }
  const general = isRecord(source.general) ? source.general : {};
  const projection = isRecord(general.orthogonalprojection) ? general.orthogonalprojection : {};
  const designSize: [number, number] = [
    Math.max(1, finite(projection.width, 1920)),
    Math.max(1, finite(projection.height, 1080)),
  ];
  const clear = vec3(general.clearcolor, [0, 0, 0]);
  const clearColor: [number, number, number, number] = [clear[0], clear[1], clear[2], general.clearenabled === false ? 0 : 1];
  const dependencyByNode = new Map(manifest?.dependencies.nodes.map((node) => [node.id, node]) ?? []);
  const materialByPath = new Map(manifest?.dependencies.materials.map((material) => [material.path.toLocaleLowerCase(), material]) ?? []);
  const rawObjects = Array.isArray(source.objects) ? source.objects : [];
  const nodes = rawObjects.map((raw, index): SceneNodeIR => {
    const object = isRecord(raw) ? raw : {};
    const sourceType = nodeType(object);
    const id = String(object.id ?? object.name ?? `node-${index}`);
    const name = typeof object.name === "string" ? object.name : undefined;
    if (sourceType !== "image") {
      diagnostics.push({ code: "NodeTypeUnsupported", severity: "warning", nodeId: id, message: `节点 ${name ?? id} 的 ${sourceType} 类型不在 Static Runtime 范围内。` });
      return { kind: "unsupported", id, name, sourceType, reason: "Static runtime only accepts image nodes." };
    }
    const dependency = dependencyByNode.get(id);
    if (dependency?.compatibility === "unsupported") {
      diagnostics.push({ code: "NodeCompositionUnsupported", severity: "warning", nodeId: id, message: `节点 ${name ?? id} 依赖 Composition/全屏 Shader，已隔离。` });
      return { kind: "unsupported", id, name, sourceType, reason: "Composition shader is required." };
    }
    const baseMaterialPath = dependency?.materials.find((path) => !path.toLocaleLowerCase().startsWith("materials/effects/"));
    const baseMaterial = baseMaterialPath ? materialByPath.get(baseMaterialPath.toLocaleLowerCase()) : undefined;
    const textureId = baseMaterial?.textures.find((texture) => !texture.slot.startsWith("node:"))?.path;
    if (!textureId) {
      diagnostics.push({ code: "NodeTextureUnresolved", severity: "warning", nodeId: id, message: `节点 ${name ?? id} 无法解析基础纹理，已隔离。` });
      return { kind: "unsupported", id, name, sourceType, reason: "Base texture could not be resolved." };
    }
    const blend = baseMaterial?.blendMode ?? "normal";
    const blendMode = blend === "additive" ? "additive" : blend === "translucent" ? "translucent" : "normal";
    const compatibility = dependency?.compatibility === "base-layer-only"
      ? "base-layer-only"
      : dependency?.compatibility === "supported-with-effect-fallback"
        ? "supported-with-effect-fallback"
        : "fully-supported";
    if (compatibility !== "fully-supported") {
      diagnostics.push({ code: "NodeEffectFallback", severity: "warning", nodeId: id, message: `节点 ${name ?? id} 将仅渲染基础图片层。` });
    }
    const origin = vec3(isRecord(object.origin) ? object.origin.value : object.origin ?? object.position, [designSize[0] / 2, designSize[1] / 2, 0]);
    const size = vec2(isRecord(object.size) ? object.size.value : object.size, designSize);
    const fit = String(object.fit ?? object.fillmode ?? "stretch").toLowerCase();
    return {
      kind: "image",
      id,
      name,
      parentId: object.parent === undefined || object.parent === null ? undefined : String(object.parent),
      visible: runtimeProperty(object.visible, true, (value, fallback) => typeof value === "boolean" ? value : fallback),
      position: runtimeProperty(object.position ?? object.origin, origin, vec3),
      scale: runtimeProperty(object.scale, [1, 1, 1], vec3),
      rotation: runtimeProperty(object.angles ?? object.rotation, [0, 0, 0], vec3),
      opacity: runtimeProperty(object.alpha ?? object.opacity, 1, (value, fallback) => finite(value, fallback)),
      color: runtimeProperty(object.color, [1, 1, 1], vec3),
      brightness: runtimeProperty(object.brightness, 1, (value, fallback) => finite(value, fallback)),
      size: [Math.max(1, size[0]), Math.max(1, size[1])],
      zIndex: index,
      textureId,
      blendMode,
      fitMode: fit === "cover" ? "cover" : fit === "contain" ? "contain" : "stretch",
      compatibility,
    };
  });
  return { version: typeof source.version === "number" ? source.version : undefined, designSize, clearColor, nodes, diagnostics };
}

export function evaluateProperty<T>(property: RuntimeProperty<T>): T {
  return property.kind === "constant" ? property.value : property.defaultValue;
}
