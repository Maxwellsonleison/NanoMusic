import { readPreference, writePreference } from "../preferences.ts";

export type ScenePropertyValues = Record<string, string | boolean | number>;
export function scenePropertyLabel(value: unknown): string {
  return String(value ?? "").replace(/<br\s*\/?\s*>/gi, "\n").replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").trim();
}
type Snapshot = { values: ScenePropertyValues; loaded: boolean; error?: string };

function propertyValues(value: unknown): ScenePropertyValues {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([, item]) =>
    typeof item === "string" || typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item))));
}

/** One shared, persisted selection per Scene, independent of player mounts. */
export class SceneProjectPreferences {
  private entries = new Map<string, {
    snapshot: Snapshot; listeners: Set<() => void>; loading?: Promise<void>;
    writes: Promise<void>; dirty: boolean; reset: boolean;
  }>();
  private read: (key: string) => Promise<unknown>;
  private write: (key: string, value: ScenePropertyValues) => Promise<void>;
  constructor(read = readPreference<unknown>, write = writePreference<ScenePropertyValues>) {
    this.read = read;
    this.write = write;
  }
  private entry(key: string) {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { snapshot: { values: {}, loaded: false }, listeners: new Set(), writes: Promise.resolve(), dirty: false, reset: false };
      this.entries.set(key, entry);
    }
    return entry;
  }
  snapshot = (key: string) => this.entry(key).snapshot;
  subscribe(key: string, listener: () => void) {
    const entry = this.entry(key);
    entry.listeners.add(listener);
    return () => { entry.listeners.delete(listener); };
  }
  private publish(key: string, snapshot: Snapshot) {
    const entry = this.entry(key);
    entry.snapshot = snapshot;
    entry.listeners.forEach(listener => listener());
  }
  load(key: string): Promise<void> {
    const entry = this.entry(key);
    return entry.loading ??= this.read(`sceneProjectProperties:${key}`).then(saved => {
      this.publish(key, { loaded: true, values: { ...(entry.reset ? {} : propertyValues(saved)), ...entry.snapshot.values } });
      if (entry.dirty) this.persist(key);
    }).catch(error => this.publish(key, { ...entry.snapshot, loaded: true, error: String(error) }));
  }
  private persist(key: string) {
    const entry = this.entry(key), values = entry.snapshot.values;
    entry.writes = entry.writes.then(() => this.write(`sceneProjectProperties:${key}`, values))
      .catch(error => this.publish(key, { ...entry.snapshot, error: String(error) }));
  }
  update(key: string, name: string, value: string | boolean | number) {
    const entry = this.entry(key);
    this.publish(key, { ...entry.snapshot, error: undefined, values: { ...entry.snapshot.values, [name]: value } });
    entry.dirty = true;
    if (entry.snapshot.loaded) this.persist(key);
    else void this.load(key);
  }
  reset(key: string) {
    const entry = this.entry(key);
    entry.reset = entry.dirty = true;
    this.publish(key, { ...entry.snapshot, error: undefined, values: {} });
    if (entry.snapshot.loaded) this.persist(key);
    else void this.load(key);
  }
  async settled(key: string) { await this.load(key); await this.entry(key).writes; }
}

export const sceneProjectPreferences = new SceneProjectPreferences();
