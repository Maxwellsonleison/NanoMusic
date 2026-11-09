import test from 'node:test';
import assert from 'node:assert/strict';
import { observeSceneScripts } from '../scripts/android-script-observer.mjs';

test('script observation preserves receiver, arguments, results and faults; bounded samples retain totals', () => {
  let clock = 0;
  const core = { advance(value: number) { assert.equal(this, core); clock += 3; if (value < 0) throw Error('real fault'); return value * 2; } };
  const original = core.advance;
  const runtime = { scriptCore: core, getSceneScriptHealth: () => ({ status: 'healthy', activeBindings: 1 }) };
  const observer = observeSceneScripts(runtime, () => clock, 2);
  assert.equal(core.advance(4), 8);
  assert.throws(() => core.advance(-1), /real fault/);
  assert.equal(core.advance(7), 14);
  const sample = observer.drain();
  assert.equal(sample.calls, 3); assert.equal(sample.totalMs, 9); assert.equal(sample.dropped, 1);
  assert.deepEqual(sample.recent.map(s => s.durationMs), [3, 3]);
  assert.equal(sample.health.activeBindings, 1); assert.equal(sample.independentModelCount, 0);
  assert.equal(observer.drain().recent.length, 0);
  observer.stop(); assert.equal(core.advance, original);
});

test('cleanup cannot overwrite a newer owner and missing script health is never an implicit PASS', () => {
  const runtime = { scriptCore: { advance() {} }, getSceneScriptHealth: () => ({ status: 'isolated' }) };
  const observer = observeSceneScripts(runtime);
  assert.equal(observer.drain().health.status, 'isolated');
  const next = () => {}; runtime.scriptCore.advance = next;
  observer.stop(); assert.equal(runtime.scriptCore.advance, next);
  assert.throws(() => observeSceneScripts({ scriptCore: runtime.scriptCore }), /unavailable/);
});
