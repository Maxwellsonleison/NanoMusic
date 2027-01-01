import type { ImageNodeIR, RuntimeProperty } from "./sceneIr.ts";

// A few scenes embed a Spine export alongside a JS renderer. Read only the
// literal data tables. No project code or bundled JS library runs in the host.
type Bone = {
  name: string; parent?: string; x?: number; y?: number; rotation?: number;
  scaleX?: number; scaleY?: number; inherit?: string;
};
type Frame = { time?: number; x?: number; y?: number; value?: number; curve?: string | number[] };
type Track = { rotate?: Frame[]; translate?: Frame[]; scale?: Frame[] };
type Clip = { bones?: Record<string, Track>; slider?: Record<string, { time?: Frame[] }> };
type Attachment = Omit<Bone, "name"> & {
  type?: string; path?: string; width: number; height: number;
  vertices: number[]; uvs: number[]; triangles: number[];
};
type Rig = {
  bones: Bone[];
  slots: { name: string; attachment?: string; visible?: boolean; bone: string }[];
  skins: { attachments: Record<string, Record<string, Attachment>> }[];
  animations: Record<string, Clip>;
};
type Matrix = { a: number; b: number; c: number; d: number; x: number; y: number };
type Page = { tag: string; w: number; h: number };
type Batch = {
  page: Page; uv: number[]; weights: number[]; indices: number[];
};
const radians = Math.PI / 180;
const identity: Matrix = { a: 1, b: 0, c: 0, d: 1, x: 0, y: 0 };

function sample(keys: Frame[] | undefined, field: "x" | "y" | "value", time: number, base = 0) {
  if (!Array.isArray(keys) || !keys.length || time < (keys[0].time ?? 0)) return base;
  let index = 0;
  while (index + 1 < keys.length && (keys[index + 1].time ?? 0) <= time) index++;
  const a = keys[index], b = keys[index + 1], value = a[field] ?? base;
  if (!b || a.curve === "stepped") return value;
  const t = (time - (a.time ?? 0)) / ((b.time ?? 0) - (a.time ?? 0));
  return value + ((b[field] ?? base) - value) * (Array.isArray(a.curve) ? t * t * (3 - 2 * t) : t);
}

function pose(rig: Rig, clip: Clip, parents: number[], time: number) {
  const layers = [{ clip, time }];
  for (const [name, slider] of Object.entries(clip.slider ?? {})) {
    const sub = rig.animations[name];
    if (sub?.bones) layers.push({ clip: sub, time: sample(slider.time, "value", time) });
  }
  const world: Matrix[] = [];
  for (const [i, bone] of rig.bones.entries()) {
    const parent = world[parents[i]] ?? identity;
    let x = bone.x ?? 0, y = bone.y ?? 0, angle = bone.rotation ?? 0;
    let sx = bone.scaleX ?? 1, sy = bone.scaleY ?? 1;
    for (const layer of layers) {
      const track = layer.clip.bones?.[bone.name];
      if (!track) continue;
      x += sample(track.translate, "x", layer.time);
      y += sample(track.translate, "y", layer.time);
      angle += sample(track.rotate, "value", layer.time);
      sx *= sample(track.scale, "x", layer.time, 1);
      sy *= sample(track.scale, "y", layer.time, 1);
    }
    const cos = Math.cos(angle * radians), sin = Math.sin(angle * radians);
    const p = bone.inherit === "noRotationOrReflection" ? identity : parent;
    world.push({
      a: (p.a * cos + p.b * sin) * sx, b: (p.b * cos - p.a * sin) * sy,
      c: (p.c * cos + p.d * sin) * sx, d: (p.d * cos - p.c * sin) * sy,
      x: parent.a * x + parent.b * y + parent.x, y: parent.c * x + parent.d * y + parent.y,
    });
  }
  return world;
}

function append(batch: Batch, region: number[], attachment: Attachment, bone: number, boneCount: number) {
  const mesh = attachment.type === "mesh";
  const uv = mesh ? attachment.uvs : [0, 0, 0, 1, 1, 1, 1, 0];
  const indices = mesh ? attachment.triangles : [0, 1, 2, 2, 3, 0];
  if (!Array.isArray(uv) || uv.length % 2 || !Array.isArray(indices) || indices.length % 3
    || (mesh && !Array.isArray(attachment.vertices))) throw Error("Invalid attachment mesh");
  const first = batch.uv.length / 2;
  const weighted = mesh && attachment.vertices.length !== uv.length;
  const angle = (attachment.rotation ?? 0) * radians;
  let cursor = 0;
  for (let n = 0; n < uv.length; n += 2) {
    const u = uv[n], v = uv[n + 1];
    batch.uv.push(region[3] + u * (region[5] - region[3]), 1 - (region[4] + v * (region[6] - region[4])));
    if (weighted) {
      const count = attachment.vertices[cursor++];
      if (!Number.isInteger(count) || count < 1 || count > 64) throw Error("Invalid attachment weights");
      batch.weights.push(count);
      for (let j = 0; j < count; j++) {
        const id = attachment.vertices[cursor++];
        if (!Number.isInteger(id) || id < 0 || id >= boneCount) throw Error("Unknown bone");
        batch.weights.push(id, attachment.vertices[cursor++], attachment.vertices[cursor++], attachment.vertices[cursor++]);
      }
    } else if (mesh) {
      batch.weights.push(1, bone, attachment.vertices[n], attachment.vertices[n + 1], 1);
    } else {
      const x = (u - 0.5) * attachment.width * (attachment.scaleX ?? 1);
      const y = (0.5 - v) * attachment.height * (attachment.scaleY ?? 1);
      batch.weights.push(1, bone, (attachment.x ?? 0) + x * Math.cos(angle) - y * Math.sin(angle),
        (attachment.y ?? 0) + y * Math.cos(angle) + x * Math.sin(angle), 1);
    }
  }
  for (const i of indices) {
    if (!Number.isInteger(i) || i < 0 || i >= uv.length / 2) throw Error("Invalid triangle");
  }
  // Spine meshes use clockwise triangles. Keep our generated region quads
  // counterclockwise and reverse the exported triangles for Three's front face.
  for (let j = 0; j < indices.length; j += 3) {
    batch.indices.push(first + indices[j], first + indices[j + (mesh ? 2 : 1)], first + indices[j + (mesh ? 1 : 2)]);
  }
}

export type SpineBatch = {
  uv: number[]; indices: number[];
  update: (seconds: number, positions: Float32Array) => void;
};

function skin(weights: number[], world: Matrix[], positions: Float32Array, unit: number, pivot: number) {
  let cursor = 0;
  for (let i = 0; i < positions.length; i += 3) {
    let x = 0, y = 0;
    const count = weights[cursor++];
    for (let j = 0; j < count; j++) {
      const m = world[weights[cursor++]];
      const vx = weights[cursor++], vy = weights[cursor++], w = weights[cursor++];
      x += (m.a * vx + m.b * vy + m.x) * w;
      y += (m.c * vx + m.d * vy + m.y) * w;
    }
    positions[i] = x * unit;
    positions[i + 1] = (y - pivot) * unit;
  }
}

function constant<T>(value: T): RuntimeProperty<T> { return { kind: "constant", value }; }

export function embeddedSpineLayers(
  script: string, anchor: string, origin: [number, number, number], index: number,
  assets: ReadonlyMap<string, { path: string }>,
): ImageNodeIR[] {
  if (script.length > 3_000_000 || !script.includes("new spine.SkeletonJson(")) return [];
  const unit = /\bvar U=(\d+)\/(\d+)/.exec(script);
  const pivot = /\(v\[i\+1\]-(\d+)\)\*U/.exec(script);
  const clipName = /\bconst clips=\["([^"]+)"\]/.exec(script)?.[1];
  if (!unit || !pivot || !clipName || !(+unit[2] > 0)) return [];
  const scale = Number(unit[1]) / Number(unit[2]), offset = Number(pivot[1]);
  if (!Number.isFinite(scale) || !Number.isFinite(offset)) return [];
  try {
    const literal = (name: string) => JSON.parse(new RegExp("^const " + name + "=(.+);$", "m").exec(script)?.[1] ?? "");
    const rig: Rig = literal("rig"), pages: Page[] = literal("pages");
    const atlas: Record<string, number[]> = literal("atlas");
    const clip = rig.animations[clipName];
    if (!clip || !Array.isArray(rig.bones) || !Array.isArray(rig.slots) || !Array.isArray(pages)
      || rig.bones.length > 1024 || rig.slots.length > 512 || pages.length > 32) return [];
    const bones = new Map(rig.bones.map((b, i) => [b.name, i]));
    const parents = rig.bones.map(b => b.parent ? bones.get(b.parent) ?? -1 : -1);
    const batches: Batch[] = [];
    let budget = 300_000;
    for (const slot of rig.slots) {
      if (!slot.attachment || slot.visible === false) continue;
      const attachment = rig.skins[0].attachments[slot.name]?.[slot.attachment];
      const bone = bones.get(slot.bone);
      if (!attachment || attachment.type === "clipping" || bone === undefined) continue;
      const region = atlas[attachment.path ?? slot.attachment];
      if (!region || region[0] < 0) continue;
      const page = pages[region[0]];
      if (!page || !/^[\w-]+$/.test(page.tag) || !region.every(Number.isFinite)
        || ![page.w, page.h].every(n => Number.isInteger(n) && n > 0 && n <= 16384)) return [];
      let batch = batches.at(-1);
      if (batch?.page !== page) {
        batch = { page, weights: [], uv: [], indices: [] };
        batches.push(batch);
      }
      budget -= (attachment.uvs?.length ?? 8) + (attachment.triangles?.length ?? 6);
      if (budget < 0 || batches.length > 64) return [];
      append(batch, region, attachment, bone, bones.size);
    }
    const sliders = Object.values(clip.slider ?? {});
    if (sliders.length > 32) return [];
    const duration = Math.max(1, ...sliders.map(track => track.time?.at(-1)?.time ?? 0));
    for (const layer of [clip, ...Object.keys(clip.slider ?? {}).map(name => rig.animations[name])]) {
      for (const track of Object.values(layer?.bones ?? {})) {
        for (const keys of [track.rotate, track.translate, track.scale]) {
          if (keys && (!Array.isArray(keys) || keys.some(key => !key ||
            ![key.time, key.value, key.x, key.y].every(n => n === undefined || Number.isFinite(n))))) return [];
        }
      }
    }
    let last = 0, matrices = pose(rig, clip, parents, 0);
    return batches.map(({ page, uv, indices, weights }, order): ImageNodeIR => {
      const asset = assets.get("materials/" + page.tag.toLowerCase() + ".tex");
      if (!asset || !uv.every(Number.isFinite) || !weights.every(Number.isFinite)) throw Error("Missing rig data");
      const spineBatch: SpineBatch = {
        uv, indices,
        update(seconds, positions) {
          if (last !== seconds) {
            matrices = pose(rig, clip, parents, seconds % duration);
            last = seconds;
          }
          skin(weights, matrices, positions, scale, offset);
        },
      };
      return {
        kind: "image", id: anchor + ":spine:" + order, name: page.tag, spineBatch,
        textureId: asset.path, size: [page.w, page.h], fitMode: "stretch",
        position: constant(origin), scale: constant([1, 1, 1]), rotation: constant([0, 0, 0]),
        color: constant([1, 1, 1]), opacity: constant(1), brightness: constant(1),
        visible: constant(true), parallaxDepth: [0, 0], blendMode: "translucent",
        compatibility: "supported-with-effect-fallback", effects: [], zIndex: index + order / 100,
      };
    });
  } catch {
    return [];
  }
}
