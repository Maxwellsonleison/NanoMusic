import { defaults, flat, packKey, validPack, validSettings, type EqSettings, type PresetPack } from "./equalizer.ts";
import type { EffectStatus } from "./webEffects.ts";

type Snapshot = {
  settings: EqSettings;
  status: EffectStatus;
  rate?: number;
  revision: number;
  canUndo: boolean;
  storageError: boolean;
  ready: boolean;
  installing?: boolean;
};

export class EqualizerStore {
  private state: Snapshot = { settings: defaults, status: "pending", revision: 0, canUndo: false, ready: false, storageError: false };
  private listeners = new Set<() => void>();
  private history: EqSettings[] = [];
  private group?: object;
  private render: (settings: EqSettings) => EffectStatus;
  private persist?: (settings: EqSettings) => void;
  private savePacks?: (settings: EqSettings) => Promise<void>;

  constructor(render: (settings: EqSettings) => EffectStatus) { this.render = render; }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(patch: Partial<Snapshot>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(notify => notify());
  }

  route(status: EffectStatus, rate?: number) {
    if (status !== this.state.status || rate !== this.state.rate) this.publish({ status, rate });
  }

  connect(read: () => Promise<unknown>, write: (settings: EqSettings) => Promise<void>) {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      timer = undefined;
      void write(this.state.settings).then(() => {
        if (!disposed && this.state.storageError) this.publish({ storageError: false });
      }).catch(() => { if (!disposed) this.publish({ storageError: true }); });
    };
    this.persist = () => {
      clearTimeout(timer);
      timer = setTimeout(flush, 180);
    };
    this.savePacks = settings => {
      clearTimeout(timer);
      timer = undefined;
      return write(settings);
    };
    void read().then(saved => {
      if (disposed) return;
      if (saved === undefined) this.publish({ ready: true });
      else if (validSettings(saved)) this.publish({ settings: saved, status: this.render(saved), ready: true });
      else this.publish({ ready: true, storageError: true });
    }).catch(() => { if (!disposed) this.publish({ ready: true, storageError: true }); });
    return () => {
      disposed = true;
      this.persist = undefined;
      this.savePacks = undefined;
      if (timer) { clearTimeout(timer); flush(); }
    };
  }

  async manage(action: "install" | "enable" | "disable" | "remove", id: string, candidate?: PresetPack) {
    if (!this.state.ready || !this.savePacks || this.state.installing) return "busy";
    const { settings } = this.state;
    const entries = settings.packages ?? [];
    const old = entries.find(p => p.manifest.id === id);
    const selected = !!old && settings.preset.id.startsWith(packKey(old.manifest));
    let packages = entries.filter(p => p.manifest.id !== id);
    if (action === "install") {
      if (!validPack(candidate) || candidate.id !== id) return "invalid";
      if (selected) return "active";
      if (old && old.manifest.revision >= candidate.revision) return "revision";
      if (packages.length >= 32) return "limit";
      packages = [...packages, { manifest: candidate, enabled: false }];
    } else if (!old) return "missing";
    else if (action !== "remove") packages = [...packages, { ...old, enabled: action === "enable" }];
    const reset = selected && (action === "remove" || action === "disable");
    const next = { ...settings, packages, preset: reset ? flat : settings.preset };
    if (!validSettings(next)) return "invalid";
    this.publish({ installing: true });
    try {
      await this.savePacks(next);
    } catch {
      this.publish({ installing: false, storageError: true });
      return "storage";
    }
    // An undo must never revive a removed contribution or a previous revision.
    this.history.length = 0;
    this.group = undefined;
    this.publish({ settings: next, canUndo: false, installing: false, storageError: false,
      status: reset ? this.render(next) : this.state.status, revision: this.state.revision + 1 });
    return "ok";
  }

  change(patch: Partial<Omit<EqSettings, "packages">>, group?: object) {
    const settings = { ...this.state.settings, ...patch };
    if (!this.state.ready || this.state.installing || !validSettings(settings)) return false;
    if (!group || this.group !== group) {
      this.history.push(this.state.settings);
      if (this.history.length > 40) this.history.shift();
    }
    this.group = group;
    this.commit(settings);
    return true;
  }

  undo() {
    if (this.state.installing) return;
    const previous = this.history.pop();
    this.group = undefined;
    if (previous) this.commit(previous);
  }

  private commit(settings: EqSettings) {
    const status = this.render(settings);
    this.publish({ settings, status, revision: this.state.revision + 1, canUndo: this.history.length > 0 });
    this.persist?.(settings);
  }
}
