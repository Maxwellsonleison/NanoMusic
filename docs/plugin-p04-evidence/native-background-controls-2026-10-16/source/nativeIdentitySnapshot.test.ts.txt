import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { nativeIdentitySnapshot } from "../../src/dev/nativeIdentitySnapshot.ts";

test("QA baseline retains stable identities without retaining retired DOM owners", () => {
  const module = new URL("../../src/dev/nativeIdentitySnapshot.ts", import.meta.url).href;
  const child = spawnSync(process.execPath, ["--expose-gc", "--experimental-strip-types", "--input-type=module", "-e", `
    import { nativeIdentitySnapshot } from ${JSON.stringify(module)};
    const ids = new WeakMap(); let next = 0;
    const id = (object) => { if(!ids.has(object)) ids.set(object, ++next); return ids.get(object); };
    let witness;
    const baseline = (() => {
      const canvas = {}, root = {}, audio = {};
      witness = [root, canvas, audio].map(object => new WeakRef(object));
      const before = nativeIdentitySnapshot({root, nodes:[root, canvas], main:audio}, id);
      const same = nativeIdentitySnapshot({root, nodes:[root, canvas], main:audio}, id);
      if(JSON.stringify(before) !== JSON.stringify(same)) throw Error("Identity instability");
      const replacement = nativeIdentitySnapshot({root, nodes:[root, {}], main:audio}, id);
      if(replacement.ids[1] === before.ids[1]) throw Error("Replacement canvas missed");
      return before;
    })();
    for(let i=0;i<20;i++) {
      await new Promise(setImmediate); globalThis.gc();
      if(witness.every(ref => ref.deref() === undefined)) break;
    }
    if(witness.some(ref => ref.deref() !== undefined)) throw Error("Baseline retained a retired DOM owner");
    console.log(JSON.stringify(baseline));
  `], {encoding:"utf8", timeout:10000});
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), {root:1, ids:[1,2], main:3});
  assert.deepEqual(nativeIdentitySnapshot({root:null, nodes:[], main:null}, () => { throw Error("Unexpected object"); }), {root:null, ids:[], main:null});
});
