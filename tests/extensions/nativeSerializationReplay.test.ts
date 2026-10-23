import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createSerializationReplay } from "../../src/dev/nativeSerializationReplay.ts";

test("fresh encoding and preencoded replay send identical bytes without mutating frozen scalar records", () => {
  const records = [{ samples: [{ count: 2, text: "歌词🌧", retired: false }] }, { samples: [{ count: 0, text: "", retired: true }] }];
  const hashes = records.map(record => createHash("sha256").update(JSON.stringify(record, null, 2)).digest("hex"));
  const replay = createSerializationReplay(records, hashes);
  for (let i = 0; i < records.length; i++) {
    const fresh = replay.bytes(i, "S"), preencoded = replay.bytes(i, "P");
    assert.deepEqual(fresh, preencoded); assert.notEqual(fresh, preencoded);
    assert.equal(replay.bytes(i, "P"), preencoded); assert.equal(Object.isFrozen(preencoded), true);
    assert.equal(createHash("sha256").update(Buffer.from(fresh)).digest("hex"), replay.sha256(i));
    assert.equal(Object.isFrozen(records[i]!.samples[0]), true);
    fresh[0] = 0; assert.notEqual(fresh[0], replay.bytes(i, "P")[0]);
  }
  assert.throws(() => replay.bytes(2, "P"));
  assert.throws(() => createSerializationReplay([], []));
});
