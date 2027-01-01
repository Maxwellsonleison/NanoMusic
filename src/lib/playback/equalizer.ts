export type Band = {
  type: "peaking" | "lowshelf" | "highshelf";
  enabled: boolean;
  frequency: number;
  gain: number;
  q: number; // remembered when switching to a shelf, ignored for shelves
};
export type Preset = {
  version: 1;
  id: string;
  name: string;
  preamp: number;
  bands: readonly Band[];
};
export type EqSettings = {
  enabled: boolean;
  analysis: "pre" | "post";
  preset: Preset;
  saved: readonly Preset[];
  packages?: readonly InstalledPack[];
};
export type PresetPack = {
  format: "nanomusic.audio-preset";
  schema: 1;
  id: string;
  revision: number;
  name: string;
  author: string;
  presets: readonly Preset[];
};
export type InstalledPack = { manifest: PresetPack; enabled: boolean };
export const maxPackBytes = 65536;

const centers = [31, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
function factory(id: string, name: string, preamp: number, gains: number[]): Preset {
  return { version: 1, id, name, preamp, bands: centers.map((frequency, i) => ({
    frequency, gain: gains[i] ?? 0, q: 1.4, enabled: true,
    type: i === 0 ? "lowshelf" : i === centers.length - 1 ? "highshelf" : "peaking",
  })) };
}
export const flat = factory("flat", "Flat", 0, []);
export const builtins = [
  flat,
  factory("voice", "Vocal clarity", -4, [-2, -1, -1, -1.5, 0, 1, 2.5, 1.5, .5, 0]),
  factory("bass", "Deep bass", -6, [4, 4, 2, 0, -1, 0, 0, .5, .5, 0]),
  factory("warm", "Warm", -4, [1, 1.5, 2, 1.5, .5, 0, -.5, -1, -1.5, -2]),
  factory("air", "Air", -4, [0, 0, 0, -.5, -.5, 0, .5, 1, 2, 2.5]),
];
export const defaults: EqSettings = { enabled: false, analysis: "pre", preset: flat, saved: [] };

const exact = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const between = (n: unknown, min: number, max: number) => typeof n === "number" && Number.isFinite(n) && min <= n && n <= max;

export function validPreset(value: unknown): value is Preset {
  return exact(value, ["version", "id", "name", "preamp", "bands"]) && value.version === 1 &&
    typeof value.id === "string" && value.id.length > 0 && value.id.length <= 80 &&
    typeof value.name === "string" && !!value.name.trim() && value.name.length <= 40 &&
    between(value.preamp, -24, 0) && Array.isArray(value.bands) && value.bands.length === centers.length &&
    Array.from(value.bands).every(b => exact(b, ["type", "enabled", "frequency", "gain", "q"]) &&
      (b.type === "peaking" || b.type === "lowshelf" || b.type === "highshelf") && typeof b.enabled === "boolean" &&
      between(b.frequency, 20, 20000) && between(b.gain, -12, 12) && between(b.q, .1, 12));
}

const label = (value: unknown) => typeof value === "string" && value.trim().length > 0 &&
  value.length <= 40 && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value);

export function validPack(pack: unknown): pack is PresetPack {
  if (!exact(pack, ["format", "schema", "id", "revision", "name", "author", "presets"]) ||
      pack.format !== "nanomusic.audio-preset" || pack.schema !== 1 || typeof pack.id !== "string" ||
      !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/.test(pack.id) || pack.id.length > 36 ||
      !Number.isInteger(pack.revision) || !between(pack.revision, 1, 999999) ||
      !label(pack.name) || !label(pack.author) || !Array.isArray(pack.presets) ||
      !between(pack.presets.length, 1, 16)) return false;
  const ids = new Set<string>();
  for (const p of pack.presets) {
    if (!validPreset(p) || !label(p.name) || !/^[a-z][a-z0-9-]{0,23}$/.test(p.id) || ids.has(p.id)) return false;
    ids.add(p.id);
  }
  return true;
}

export const packKey = (pack: PresetPack) => "pack:" + pack.id + ":" + pack.revision + ":";
export function packChoices(packages: EqSettings["packages"]) {
  return (packages ?? []).flatMap(({ manifest, enabled }) => enabled ?
    manifest.presets.map(p => ({ ...p, id: packKey(manifest) + p.id })) : []);
}

export function validSettings(value: unknown): value is EqSettings {
  const keys = ["enabled", "analysis", "preset", "saved"];
  if (value && typeof value === "object" && Object.hasOwn(value, "packages")) keys.push("packages");
  if (!exact(value, keys) || typeof value.enabled !== "boolean" ||
      (value.analysis !== "pre" && value.analysis !== "post") || !validPreset(value.preset) || !Array.isArray(value.saved)) return false;
  const ids = new Set<string>();
  for (const saved of value.saved) {
    if (!validPreset(saved) || !saved.id.startsWith("user-") || ids.has(saved.id)) return false;
    ids.add(saved.id);
  }
  const { id } = value.preset;
  if ("packages" in value) {
    if (!Array.isArray(value.packages) || value.packages.length > 32) return false;
    const installed = new Set<string>();
    for (const p of value.packages) {
      if (!exact(p, ["manifest", "enabled"]) || typeof p.enabled !== "boolean" ||
          !validPack(p.manifest) || installed.has(p.manifest.id)) return false;
      installed.add(p.manifest.id);
    }
    if (id.startsWith("pack:")) {
      const match = packChoices(value.packages).find(p => p.id === id);
      return !!match && JSON.stringify(match) === JSON.stringify(value.preset);
    }
  }
  return id === "custom" || ids.has(id) || builtins.some(p => p.id === id);
}

export function compatible(preset: Preset, rate: number) {
  return preset.bands.every(b => !b.enabled || b.frequency < rate / 2);
}

// RBJ biquads evaluated on the unit circle. Shelf slope S = 1.
// Sample the *cascade*, including narrow peaks at the exact center frequencies.
function response(band: Band, rate: number) {
  const { frequency, gain, type, q } = band;
  const w = 2 * Math.PI * frequency / rate;
  const A = 10 ** (gain / 40), c = Math.cos(w), s = Math.sin(w);
  const k = s / (2 * q);
  const sign = type === "highshelf" ? 1 : -1;
  const p = A + 1, m = A - 1, t = Math.sqrt(2 * A) * s;
  const [b0, b1, b2, a0, a1, a2] = type === "peaking"
    ? [1 + k * A, -2 * c, 1 - k * A, 1 + k / A, -2 * c, 1 - k / A]
    : [A * (p + sign * m * c + t), -2 * A * (sign * m + p * c), A * (p + sign * m * c - t),
       p - sign * m * c + t, 2 * (sign * m - p * c), p - sign * m * c - t];
  return (cos: number, sin: number) => 10 * Math.log10(
    (((b0 + b2) * cos + b1) ** 2 + ((b0 - b2) * sin) ** 2) /
    (((a0 + a2) * cos + a1) ** 2 + ((a0 - a2) * sin) ** 2));
}

export function measureCurve(preset: Preset, rate: number) {
  const active = preset.bands.filter(b => b.enabled && b.gain !== 0);
  const filters = active.map(b => response(b, rate));
  const top = Math.min(20000, rate / 2);
  const points = Array.from({ length: 385 }, (_, i) => 20 * (top / 20) ** (i / 384));
  points.push(...active.map(b => b.frequency));
  const db = (frequency: number) => {
    const w = 2 * Math.PI * frequency / rate;
    const c = Math.cos(w), s = Math.sin(w);
    return filters.reduce((sum, filter) => sum + filter(c, s), 0);
  };
  const curve = points.sort((a, b) => a - b).map(frequency => ({ frequency, gain: db(frequency) }));
  const peak = Math.max(0, db(0), db(rate / 2), ...curve.map(point => point.gain));
  const recommended = peak > .001 ? -Math.ceil((peak + 1 - 1e-6) * 10) / 10 : 0;
  return { curve, peak, recommended };
}
