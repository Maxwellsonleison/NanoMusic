import test from "node:test";
import assert from "node:assert/strict";
// @ts-ignore standalone native diagnostic parser
import { parseNativeContextAddresses } from "../../scripts/extensions/native-context-addresses.mjs";
const report = "Process 42: 7 zones\nAll zones: 100 nodes malloced - Sizes: 16[100]\nFound:  4 ObjC classes  2 Swift classes  9 C++ classes  1 CFTypes\nActive blocks in all zones that match pattern 'WebCore::WebGL2RenderingContext':\n";
test("native context absence needs a complete type-address section and matching PID", () => {
  assert.deepEqual(parseNativeContextAddresses(report,42),[]);
  assert.deepEqual(parseNativeContextAddresses(report+"0xabc: WebCore::WebGL2RenderingContext (1152 bytes)\n",42),["0xabc"]);
  for(const raw of ["", "heap failed", report.replace("Found:","partial:"), report.replace("Active blocks","Missing"), report+"truncated or unknown data\n"])
    assert.throws(()=>parseNativeContextAddresses(raw,42));
  assert.throws(()=>parseNativeContextAddresses(report,43));
});
