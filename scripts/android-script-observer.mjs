// Serialized into the physical WebView by the acceptance sampler. No GPU work,
// scene state, scheduling, arguments or return values are replaced.
export function observeSceneScripts(runtime, now = () => performance.now(), capacity = 240) {
  const core = runtime.scriptCore;
  if (!core || typeof core.advance !== 'function' || typeof runtime.getSceneScriptHealth !== 'function') {
    throw Error('Real SceneScriptCore observation unavailable');
  }
  if (!Number.isInteger(capacity) || capacity < 1) throw Error('Invalid script sample capacity');
  const original = core.advance;
  let calls = 0, totalMs = 0, dropped = 0, recent = [];
  const wrapper = function (...args) {
    const started = now();
    try { return original.apply(this, args); }
    finally {
      const at = now(), durationMs = at - started;
      calls++; totalMs += durationMs;
      recent.push({ at, durationMs });
      if (recent.length > capacity) { recent.shift(); dropped++; }
    }
  };
  core.advance = wrapper;
  return {
    drain() {
      const result = { scope: 'CPU time inside actual SceneScriptCore.advance; observer overhead included; not GPU time',
        calls, totalMs, dropped, recent, health: runtime.getSceneScriptHealth(),
        independentModelCount: runtime.modelRuntime?.count ?? 0 };
      recent = [];
      return result;
    },
    stop() { if (core.advance === wrapper) core.advance = original; },
  };
}
