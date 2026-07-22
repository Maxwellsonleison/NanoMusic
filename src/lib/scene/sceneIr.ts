export type RuntimeProperty<T> =
  | { kind: "constant"; value: T }
  | { kind: "timeline"; defaultValue: T; tracks: unknown[] }
  | { kind: "script"; defaultValue: T; scriptRef?: string }
  | { kind: "user-property"; defaultValue: T; propertyName: string };

export type SceneDiagnostic = { code: string; severity: "warning" | "error"; message: string };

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
  zIndex: number;
  textureId?: string;
  blendMode: "normal" | "translucent" | "additive";
};

export type UnsupportedNodeIR = { kind: "unsupported"; id: string; sourceType: string; reason: string };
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

function readRuntimeProperty<T>(value: unknown, fallback: T): RuntimeProperty<T> {
  if (!isRecord(value)) return { kind: "constant", value: (value as T | undefined) ?? fallback };
  const defaultValue = (value.value as T | undefined) ?? fallback;
  if (Array.isArray(value.timeline)) return { kind: "timeline", defaultValue, tracks: value.timeline };
  if (typeof value.script === "string") return { kind: "script", defaultValue, scriptRef: value.script };
  if (typeof value.property === "string") return { kind: "user-property", defaultValue, propertyName: value.property };
  return { kind: "constant", value: defaultValue };
}

function vec3(value: unknown, fallback: [number, number, number]): [number, number, number] {
  if (!Array.isArray(value)) return fallback;
  return [Number(value[0]) || 0, Number(value[1]) || 0, Number(value[2]) || 0];
}

function vec2(value: unknown, fallback: [number, number]): [number, number] {
  if (!Array.isArray(value)) return fallback;
  return [Number(value[0]) || 0, Number(value[1]) || 0];
}

export function parseSceneIr(source: unknown): SceneIR {
  const diagnostics: SceneDiagnostic[] = [];
  if (!isRecord(source)) return { designSize: [1920, 1080], clearColor: [0, 0, 0, 1], nodes: [], diagnostics: [{ code: "SceneRootInvalid", severity: "error", message: "Scene root is not an object." }] };
  const rawObjects = Array.isArray(source.objects) ? source.objects : [];
  const nodes = rawObjects.map((raw, index): SceneNodeIR => {
    const object = isRecord(raw) ? raw : {};
    const sourceType = String(object.type ?? "unknown").toLowerCase();
    const id = String(object.id ?? object.name ?? `node-${index}`);
    if (!["image", "sprite"].includes(sourceType)) {
      diagnostics.push({ code: "NodeTypeUnsupported", severity: "warning", message: `Node ${id} uses unsupported type ${sourceType}.` });
      return { kind: "unsupported", id, sourceType, reason: "Static runtime only accepts image nodes." };
    }
    const blend = String(object.blendmode ?? object.blend ?? "normal").toLowerCase();
    const blendMode = blend === "additive" ? "additive" : blend === "translucent" ? "translucent" : "normal";
    return {
      kind: "image", id, name: typeof object.name === "string" ? object.name : undefined, parentId: typeof object.parent === "string" ? object.parent : undefined,
      visible: readRuntimeProperty(object.visible, true), position: readRuntimeProperty(vec3(object.position, [0, 0, 0]), [0, 0, 0]), scale: readRuntimeProperty(vec3(object.scale, [1, 1, 1]), [1, 1, 1]),
      rotation: readRuntimeProperty(vec3(object.rotation, [0, 0, 0]), [0, 0, 0]), opacity: readRuntimeProperty(object.alpha ?? object.opacity, 1), color: readRuntimeProperty(vec3(object.color, [1, 1, 1]), [1, 1, 1]),
      zIndex: Number(object.z ?? object.zindex) || index, textureId: typeof object.texture === "string" ? object.texture : undefined, blendMode,
    };
  });
  return { version: typeof source.version === "number" ? source.version : undefined, designSize: vec2(source.resolution, [1920, 1080]), clearColor: [0, 0, 0, 1], nodes, diagnostics };
}

export function evaluateProperty<T>(property: RuntimeProperty<T>): T {
  return property.kind === "constant" ? property.value : property.defaultValue;
}
