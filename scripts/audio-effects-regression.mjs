// node scripts/audio-effects-regression.mjs [--playwright <module>] [--live]
import { createServer } from "vite";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import assert from "node:assert/strict";

const at = process.argv.indexOf("--playwright");
const { chromium } = await import(at < 0 ? "playwright" : pathToFileURL(resolve(process.argv[at + 1])).href);
const server = await createServer({ configFile: false, root: resolve("src/lib/playback"),
  optimizeDeps: { noDiscovery: true }, server: { watch: null, port: 0, host: "127.0.0.1" }, logLevel: "error" });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true, args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage();
  await page.route("**/audio-test", route => route.fulfill({ contentType: "text/html", body: "<title>Audio regression</title>" }));
  await page.goto(server.resolvedUrls.local[0] + "audio-test");
  console.log(browser.version());
  const results = await page.evaluate(async () => {
    const { WebEffects } = await import("/webEffects.ts");
    const { flat, builtins, defaults, measureCurve } = await import("/equalizer.ts");
    const rms = data => Math.sqrt(data.reduce((sum, n) => sum + n * n, 0) / data.length);
    const max = data => data.reduce((peak, n) => Math.max(peak, Math.abs(n)), 0);
    const preset = (patch, count = 1) => ({ ...flat, id: "custom", bands: flat.bands.map((b, i) =>
      i < count ? { ...b, type: "peaking", frequency: 1000, ...patch } : b) });
    const settings = preset => ({ ...defaults, enabled: true, preset });
    const results = [];
    for (const rate of [44100, 48000, 96000]) {
      const render = async (setting, frequency = 1000, amplitude = .05, stress = false) => {
        const ctx = new OfflineAudioContext(2, rate, rate);
        const buffer = ctx.createBuffer(2, rate, rate);
        const input = buffer.getChannelData(0);
        for (let i = 0; i < rate; i++) input[i] = frequency ? amplitude * Math.sin(2 * Math.PI * frequency * i / rate) : +(i === 0) * amplitude;
        const reference = input.slice();
        buffer.copyToChannel(input.map(n => -n), 1);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        const graph = new WebEffects(ctx, source.connect(ctx.createAnalyser()));
        if (stress === "fault") ctx.createBiquadFilter = () => { throw new Error("unavailable"); };
        const status = graph.apply(setting, true);
        source.start();
        const steps = stress && stress !== "fault" ? Array.from({ length: 40 }, (_, i) => ctx.suspend(.1 + i * .012).then(() => {
          const change = stress === "drag" ? settings(preset({ frequency: 60 + i * 20, gain: 6 - .25 * i, q: .5 + i * .1 }))
            : i % 3 ? settings(builtins[1 + i % 4]) : defaults;
          graph.apply(i === 39 ? defaults : change);
          return ctx.resume();
        })) : [];
        const output = await ctx.startRendering();
        await Promise.all(steps);
        const left = output.getChannelData(0), right = output.getChannelData(1);
        const diff = left.map((n, i) => n - reference[i]);
        const gain = 20 * Math.log10(rms(left.subarray(rate / 2)) / rms(reference.subarray(rate / 2)));
        graph.release();
        return { status, gain, rms: rms(diff), delta: max(diff), after: max(diff.subarray(Math.floor(rate * .7))),
          peak: max(left), first: left.findIndex(n => n !== 0),
          stereo: max(left.map((n, i) => n + right[i])), step: max(left.map((n, i) => i ? n - left[i - 1] : 0)) };
      };
      const bypass = await render({ ...defaults, preset: builtins[2] }, 1000, 1);
      const direct = await render(settings(flat), 1000, 1);
      const cut = await render(settings(preset({ gain: -9 })));
      const boost = await render(settings(preset({ gain: 6 })));
      const adjacent = await render(settings(preset({ gain: 6 })), 2000);
      const low = await render(settings(preset({ type: "lowshelf", gain: 8 })), 100);
      const high = await render(settings(preset({ type: "highshelf", gain: -8 })), 10000);
      const overload = await render(settings(preset({ gain: 12 }, 3)), 1000, 1);
      const silent = await render(settings(builtins[1]), 1000, 0, true);
      const impulse = await render(settings(builtins[2]), 0);
      const stress = await render(defaults, 100, .2, true);
      const drag = await render(defaults, 100, .2, "drag");
      const fault = await render(settings(builtins[2]), 1000, .2, "fault");
      if (fault.status !== "failed") throw new Error("Missing bypass reason");
      let errorDb = 0;
      for (const p of builtins.slice(1)) {
        const points = measureCurve(p, rate).curve;
        for (const f of [60, 400, 1000, 3500, 9000, 17000]) {
          const point = points.reduce((a, b) => Math.abs(f - a.frequency) < Math.abs(f - b.frequency) ? a : b);
          const measured = await render(settings(p), point.frequency);
          errorDb = Math.max(errorDb, Math.abs(point.gain + p.preamp - measured.gain));
        }
      }
      results.push({ rate, bypass: bypass.delta, flat: direct.delta, rms: Math.max(bypass.rms, direct.rms),
        boost: boost.gain, cut: cut.gain, adjacent: adjacent.gain, low: low.gain, high: high.gain, stereo: boost.stereo,
        overload: overload.peak, silent: silent.peak, delaySamples: impulse.first, stressPeak: stress.peak, stressStep: stress.step,
        dragStep: drag.step, fault: fault.delta, returned: Math.max(stress.after, drag.after), errorDb });
    }
    return results;
  });
  console.log(JSON.stringify(results));
  for (const r of results) {
    assert.ok(Object.values(r).every(Number.isFinite));
    assert.ok(r.bypass === 0 && r.flat === 0 && r.silent === 0 && r.delaySamples === 0);
    assert.ok(r.fault === 0 && r.returned === 0 && r.dragStep < .02);
    assert.ok(Math.abs(r.boost - 6) < .05 && Math.abs(r.cut + 9) < .05 && r.adjacent > 0 && r.adjacent < 3);
    assert.ok(Math.abs(r.low - 8) < .05 && Math.abs(r.high + 8) < .05 && r.errorDb < .1);
    assert.ok(r.stereo < .00001 && r.overload <= .981 && r.overload >= .95 && r.stressPeak < .25 && r.stressStep < .02);
  }

  if (process.argv.includes("--live")) {
    const root = await browser.newBrowserCDPSession();
    const client = await page.context().newCDPSession(page);
    await client.send("Performance.enable");
    const sample = async () => {
      const processes = (await root.send("SystemInfo.getProcessInfo")).processInfo;
      const metrics = (await client.send("Performance.getMetrics")).metrics;
      return { time: performance.now(), cpu: new Map(processes.map(p => [p.id, p.cpuTime])),
        heap: metrics.find(m => m.name === "JSHeapUsedSize").value / 1048576 };
    };
    await page.evaluate(async () => {
      const { WebEffects } = await import("/webEffects.ts");
      const { builtins, defaults } = await import("/equalizer.ts");
      const ctx = new AudioContext(), osc = ctx.createOscillator();
      osc.frequency.value = 1000;
      const amp = ctx.createGain();
      amp.gain.value = .04;
      const pre = osc.connect(amp).connect(ctx.createAnalyser());
      const graph = new WebEffects(ctx, pre);
      osc.start();
      await ctx.resume();
      window.switchEq = enabled => {
        graph.apply({ ...defaults, enabled, analysis: "post", preset: { ...builtins[1], preamp: -12 } });
        ctx.playbackStats?.resetLatency();
      };
      window.report = () => {
        const level = analyser => {
          const v = new Float32Array(2048);
          analyser.getFloatTimeDomainData(v);
          return Math.max(...v);
        };
        return { pre: level(pre), post: level(graph.analyser), rate: ctx.sampleRate, baseMs: ctx.baseLatency * 1000,
          outputMs: ctx.outputLatency * 1000, underruns: ctx.playbackStats?.underrunEvents ?? null };
      };
    });
    for (const enabled of [false, true, false, true, false, true]) {
      await page.evaluate(value => window.switchEq(value), enabled);
      await page.waitForTimeout(300);
      const start = await sample();
      await page.waitForTimeout(4000);
      const end = await sample();
      const report = await page.evaluate(() => window.report());
      // Ignore processes that exited between samples instead of subtracting
      // their entire lifetime from this interval.
      let seconds = 0;
      for (const [id, time] of end.cpu) if (start.cpu.has(id)) seconds += time - start.cpu.get(id);
      console.log({ enabled, ...report, cpuPct: seconds * 1e5 / (end.time - start.time), heapMiB: end.heap });
      assert.ok(report.pre > .039 && (enabled ? report.post > .009 && report.post < .02 : Math.abs(report.post - report.pre) < .0001));
      assert.ok(report.underruns === null || report.underruns === 0);
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
