import assert from "node:assert/strict";
import test from "node:test";
import { SceneFontOwner } from "../src/lib/scene/sceneFontOwner.ts";

test("Mac font ownership shares an exact file, releases it, and refuses a cancelled late load", async () => {
  const originalFace = globalThis.FontFace; const originalDocument = globalThis.document;
  const attached = new Set<unknown>(); const requests: FakeFace[] = [];
  class FakeFace {
    readonly family: string; readonly ready: Promise<FakeFace>; finish!: () => void;
    constructor(family: string) { this.family = family; this.ready = new Promise(resolve => this.finish = () => resolve(this)); requests.push(this); }
    load() { return this.ready; }
  }
  globalThis.FontFace = FakeFace as never;
  globalThis.document = { fonts: { add: (face:unknown) => attached.add(face), delete: (face:unknown) => attached.delete(face) } } as never;
  const owner = new SceneFontOwner();
  try {
    const one=owner.load("asset://exact-font", "First"); const two=owner.load("asset://exact-font", "Second");
    assert.equal(one,two); assert.equal(requests.length,1); requests[0].finish();
    assert.equal((await one).family,"First"); assert.equal(attached.size,1);
    owner.clear(); assert.equal(attached.size,0);
    const late=owner.load("asset://new-font", "New"); const refused=assert.rejects(late,{name:"AbortError"});
    owner.clear(); requests[1].finish(); await refused; assert.equal(attached.size,0);
  } finally { owner.clear();globalThis.FontFace=originalFace;globalThis.document=originalDocument; }
});
