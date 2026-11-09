import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { WeakControlWitness } from "../../src/dev/nativeControlWitness.ts";
test("control witness deduplicates identities and refuses strong metadata references", () => {
  const registry = new WeakControlWitness(), object = {};
  assert.equal(registry.remember(object, { kind: "context" }), registry.remember(object, { kind: "other" }));
  assert.deepEqual(registry.snapshot(() => ({ lost: false })), [{ id: 1, kind: "context", alive: true, lost: false }]);
  assert.throws(() => registry.remember({}, { invalid: object } as any), /primitive/);
});
test("a real GC can collect an object while its control witness remains registered", () => {
  const module = new URL("../../src/dev/nativeControlWitness.ts", import.meta.url).href;
  const child = spawnSync(process.execPath, ["--expose-gc", "--experimental-strip-types", "--input-type=module", "-e", `
    import { WeakControlWitness } from ${JSON.stringify(module)};
    const registry = new WeakControlWitness();
    (() => { const retired = {}; registry.remember(retired, { kind: "retired-context" }); })();
    let result;
    for(let i=0;i<20;i++) { await new Promise(setImmediate); globalThis.gc(); result=registry.snapshot(()=>({})); if(!result[0].alive)break; }
    if(result[0].alive) throw Error("QA registry retained the target");
    console.log(JSON.stringify(result));
  `], { encoding: "utf8", timeout: 10000 });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(JSON.parse(child.stdout)[0].alive, false);
});
