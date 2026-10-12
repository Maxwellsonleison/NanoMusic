export type SceneMediaTexture = "$mediaThumbnail" | "$mediaPreviousThumbnail";

export type SceneTextureReference = { path: string; slot: string; systemTexture?: SceneMediaTexture };

export function sceneMediaTexture(value: string): SceneMediaTexture | undefined {
  return value === "$mediaThumbnail" || value === "$mediaPreviousThumbnail" ? value : undefined;
}

/** Keep the authored fallback and its graph lifetime edge. A host texture
 * replaces only the sampler value when that texture is actually available. */
export function bindSceneMediaSamplers(
  textures: readonly SceneTextureReference[],
  overrides: readonly SceneTextureReference[] | undefined,
  enabled: boolean,
): SceneTextureReference[] {
  if (!enabled) return [...textures];
  return textures.map(texture => {
    const slot = /\[(\d+)\]$/.exec(texture.slot)?.[1];
    const override = overrides && [...overrides].reverse().find(candidate => /\[(\d+)\]$/.exec(candidate.slot)?.[1] === slot);
    const systemTexture = override && sceneMediaTexture(override.path);
    return systemTexture ? { ...texture, systemTexture } : texture;
  });
}

/** At most one 1024px canvas per current/previous cover is retained on GPU. */
export function sceneMediaTextureSize(width: number, height: number): [number, number] {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return [1, 1];
  const scale = Math.min(1, 1024 / Math.max(width, height));
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

/** Recognise only the complete, standard thumbnail animation callback. This
 * adapter reads its timeline; it never executes code from the scene package. */
export function isMediaThumbnailAnimation(script: unknown): boolean {
  if (typeof script !== "string" || script.length > 4096) return false;
  const body = script.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, "")
    .replace(/^\s*(['"])use strict\1;?/, "")
    .replace(/export\s+(?:let|const|var)\s+__workshopId\s*=\s*(['"])[^'"]*\1\s*;/, "").trim();
  return /^export\s+function\s+mediaThumbnailChanged\(event\)\s*\{\s*if\s*\(event\.hasThumbnail\)\s*\{\s*(?:var|let|const)\s+(\w+)\s*=\s*thisObject\.getAnimation\(\);\s*\1\.stop\(\);\s*\1\.play\(\);\s*\}\s*\}$/.test(body);
}

/** Scalar c0 curves are serialised separately from vector component curves.
 * Convert the audited Mac event contract to the existing timeline IR. */
export function normalizeMediaThumbnailAnimation(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const value = raw as Record<string, unknown>;
  if (!isMediaThumbnailAnimation(value.script) || !value.animation || typeof value.animation !== "object") return raw;
  const animation = value.animation as Record<string, unknown>;
  if (!Array.isArray(animation.c0)) return raw;
  const options = (animation.options ?? {}) as Record<string, unknown>;
  const fps = Math.min(240, Math.max(1, Number(options.fps) || 30));
  const keyframes = animation.c0.slice(0, 1024).flatMap(frame => {
    if (!frame || typeof frame !== "object" || !Number.isFinite(frame.frame) || frame.frame < 0 || !Number.isFinite(frame.value)) return [];
    return [{ time: frame.frame / fps, value: frame.value,
      easing: frame.front?.enabled || frame.back?.enabled ? "smooth" : "linear" }];
  });
  if (!keyframes.length) return raw;
  return { ...value, animation: { keyframes, loop: false } };
}

/** Bounded representative artwork colour; native dominant-colour selection remains unverified. */
export function sceneMediaRepresentativeColor(pixels: ArrayLike<number>): [number, number, number] {
  const sum = [0, 0, 0]; let alpha = 0;
  for (let offset = 0; offset + 3 < Math.min(pixels.length, 4096); offset += 4) {
    const weight = Math.max(0, Math.min(255, Number(pixels[offset + 3]) || 0));
    alpha += weight;
    for (let channel = 0; channel < 3; channel++) sum[channel] += Math.max(0, Math.min(255, Number(pixels[offset + channel]) || 0)) * weight;
  }
  return (alpha ? sum.map(value => value / (alpha * 255)) : [1, 1, 1]) as [number, number, number];
}
