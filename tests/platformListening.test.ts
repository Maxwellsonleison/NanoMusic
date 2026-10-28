import test from 'node:test';
import assert from 'node:assert/strict';
import { platformOwnsListeningHistory, startPlatformListeningSync } from '../src/lib/platformListening.ts';

function environment(userAgent: string, invoke: () => Promise<unknown>) {
  const old = ['window', 'document', 'navigator'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const window = Object.assign(new EventTarget(), { __TAURI_INTERNALS__: { invoke } });
  const document = Object.assign(new EventTarget(), { hidden: false });
  for (const [key, value] of Object.entries({ window, document, navigator: { userAgent } })) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  return { window, document, restore() { for (const [key, descriptor] of old) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
  } } };
}

test('desktop keeps its existing listening owner and starts no Android maintenance IPC', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let requests = 0;
  const env = environment('Macintosh; Mac OS X', async () => { requests++; });
  try {
    assert.equal(platformOwnsListeningHistory(), false);
    const stop = startPlatformListeningSync(() => {}, () => {}, 'en');
    t.mock.timers.tick(60000); stop(); assert.equal(requests, 0);
  } finally { env.restore(); }
});

test('Android maintenance is single-flight, stops scheduling when hidden, and ignores a disposed callback', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let requests = 0, changes = 0, resolve: (value: unknown) => void = () => {};
  const env = environment('Android 16', () => { requests++; return new Promise(r => { resolve = r; }); });
  let stop = () => {};
  try {
    assert.equal(platformOwnsListeningHistory(), true);
    stop = startPlatformListeningSync(() => { changes++; }, () => assert.fail('Unexpected sync issue'), 'zh-CN');
    t.mock.timers.tick(0); assert.equal(requests, 1);
    env.window.dispatchEvent(new Event('nanomusic:native-playback-started'));
    t.mock.timers.tick(0); assert.equal(requests, 1, 'An in-flight import must not overlap a new import');
    env.document.hidden = true; env.document.dispatchEvent(new Event('visibilitychange'));
    resolve({ journalState: 'OBSERVED', imported: { importedPlays: 1, intervalUpdates: 1, listeningMs: 5000, tracks: [] }, hasMore: false,
      pendingRows: 1, skippedMs: 0, skippedIntervals: 0, capacityRejections: 0, ioFailures: 0, cleanupError: null });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(changes, 1); t.mock.timers.tick(60000); assert.equal(requests, 1);
    env.document.hidden = false; env.document.dispatchEvent(new Event('visibilitychange'));
    t.mock.timers.tick(0); assert.equal(requests, 2);
    stop(); resolve({ journalState: 'OBSERVED', imported: { importedPlays: 1, intervalUpdates: 0, listeningMs: 0, tracks: [] }, hasMore: false });
    await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(changes, 1);
  } finally { stop(); env.restore(); }
});
