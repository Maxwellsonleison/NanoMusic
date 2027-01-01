import { compatible, validPreset, type EqSettings, type Preset } from "./equalizer.ts";

export type EffectStatus = "pending" | "bypass" | "flat" | "active" | "incompatible" | "failed" | "video";

const fade = .018;
type Path = { gain: GainNode; from: number; target: number; start: number };
type Bank = Path & { input: GainNode; filters: BiquadFilterNode[]; preset: Preset };

// Complementary linear ramps, including when a previous transition is interrupted.
function mix(path: Path, target: number, now: number, immediate: boolean) {
  const param = path.gain.gain;
  const fraction = Math.min(1, Math.max(0, (now - path.start) / fade));
  const value = immediate ? target : path.from + (path.target - path.from) * fraction;
  if (!immediate && typeof param.cancelAndHoldAtTime === "function") {
    param.cancelAndHoldAtTime(now);
  } else {
    param.cancelScheduledValues(now);
  }
  param.setValueAtTime(value, now);
  if (value !== target) param.linearRampToValueAtTime(target, now + fade);
  path.from = value;
  path.target = target;
  path.start = now;
}

function tune(bank: Bank, preset: Preset, now: number, initial: boolean) {
  const set = (param: AudioParam, value: number) => {
    if (initial) param.value = value;
    else {
      param.cancelScheduledValues(now);
      param.setTargetAtTime(value, now, .012);
    }
  };
  if (initial || bank.preset.preamp !== preset.preamp) set(bank.input.gain, 10 ** (preset.preamp / 20));
  bank.filters.forEach((filter, i) => {
    const band = preset.bands[i], old = bank.preset.bands[i];
    if (initial) filter.type = band.type;
    if (!band.enabled) return;
    if (initial || band.frequency !== old.frequency) set(filter.frequency, band.frequency);
    if (initial || band.gain !== old.gain) set(filter.gain, band.gain);
    if (band.type === "peaking" && (initial || band.q !== old.q)) set(filter.Q, band.q);
  });
  bank.preset = preset;
}

// Scale into the WaveShaper domain before the curve. Unity up to ±0.9,
// then a soft knee approaching ±0.98. No lookahead or oversampling delay.
const protection = new Float32Array(8193);
for (let i = 0; i < protection.length; i++) {
  const x = (i - 4096) / 1024;
  protection[i] = Math.abs(x) <= .9 ? x : Math.sign(x) * (.9 + .08 * Math.tanh((Math.abs(x) - .9) / .08));
}

export class WebEffects {
  private readonly context: BaseAudioContext;
  private readonly pre: AnalyserNode;
  private post?: AnalyserNode;
  private dry?: Path;
  private bank?: Bank;
  private retiring = new Set<Bank>();
  private cleanup?: ReturnType<typeof setTimeout>;
  private analysis: EqSettings["analysis"] = "pre";

  constructor(context: BaseAudioContext, pre: AnalyserNode) {
    this.context = context;
    this.pre = pre;
    // Keep a single connection to the destination for the full session.
    // Enabling the first effect must never briefly duplicate the direct output.
    try {
      const post = context.createAnalyser();
      post.fftSize = pre.fftSize;
      post.smoothingTimeConstant = pre.smoothingTimeConstant;
      const gain = context.createGain();
      pre.connect(gain).connect(post).connect(context.destination);
      this.post = post;
      this.dry = { gain, start: 0, from: 1, target: 1 };
    } catch {
      pre.disconnect();
      pre.connect(context.destination);
    }
  }

  get analyser() { return this.analysis === "post" && this.post ? this.post : this.pre; }

  private createBank(preset: Preset): Bank {
    if (!this.post) throw new Error("Effect routing unavailable");
    const ctx = this.context;
    const input = ctx.createGain(), gain = ctx.createGain();
    gain.gain.value = 0;
    const filters = preset.bands.map(() => ctx.createBiquadFilter());
    const bank = { input, gain, filters, preset, start: 0, from: 0, target: 0 };
    tune(bank, preset, ctx.currentTime, true);
    let tail: AudioNode = input;
    filters.forEach((filter, i) => {
      if (preset.bands[i].enabled) tail = tail.connect(filter);
    });
    const scale = ctx.createGain(), guard = ctx.createWaveShaper();
    scale.gain.value = .25;
    guard.curve = protection;
    tail.connect(scale).connect(guard).connect(gain);
    gain.connect(this.post);
    this.pre.connect(input);
    return bank;
  }

  private disconnect(bank: Bank) {
    this.pre.disconnect(bank.input);
    bank.input.disconnect();
    bank.gain.disconnect();
  }

  private collect = () => {
    this.cleanup = undefined;
    for (const bank of this.retiring) {
      if (this.context.currentTime >= bank.start + fade) {
        this.disconnect(bank);
        this.retiring.delete(bank);
      }
    }
    if (this.retiring.size && this.context.state === "running") this.cleanup = setTimeout(this.collect, 32);
  };

  private transition(next: Bank | undefined, immediate: boolean) {
    if (this.bank) this.retiring.add(this.bank);
    this.bank = next;
    // Leave one render quantum for all ramps to start on the same sample.
    const now = this.context.currentTime + (immediate ? 0 : 128 / this.context.sampleRate);
    if (this.dry) mix(this.dry, next ? 0 : 1, now, immediate);
    if (next) mix(next, 1, now, immediate);
    for (const bank of this.retiring) {
      if (immediate || bank.target === 0 && (this.context.currentTime >= bank.start + fade || bank.from < 1e-5)) {
        this.disconnect(bank);
        this.retiring.delete(bank);
      } else mix(bank, 0, now, false);
    }
    if (this.retiring.size && !this.cleanup) this.cleanup = setTimeout(this.collect, 32);
  }

  apply(settings: EqSettings, reset = false): EffectStatus {
    this.analysis = settings.analysis;
    const { preset, enabled } = settings;
    try {
      const status = !enabled ? "bypass"
        : !validPreset(preset) || !compatible(preset, this.context.sampleRate) ? "incompatible"
        : !preset.preamp && !preset.bands.some(b => b.enabled && b.gain) ? "flat" : "active";
      if (status !== "active") {
        if (this.bank || reset) this.transition(undefined, reset);
      } else if (!reset && this.bank && this.bank.preset.bands === preset.bands &&
          this.bank.preset.preamp === preset.preamp) {
        // Naming a preset or switching the visual tap never touches the audible graph.
        this.bank.preset = preset;
        return status;
      } else if (!reset && this.bank && preset.id === "custom" && this.bank.preset.bands.every((old, i) =>
        old.type === preset.bands[i].type && old.enabled === preset.bands[i].enabled)) {
        tune(this.bank, preset, this.context.currentTime, false);
      } else {
        this.transition(this.createBank(preset), reset);
      }
      return status;
    } catch {
      this.transition(undefined, true);
      return "failed";
    }
  }

  release() {
    this.transition(undefined, true);
    clearTimeout(this.cleanup);
    this.pre.disconnect();
    this.dry?.gain.disconnect();
    this.post?.disconnect();
  }
}
