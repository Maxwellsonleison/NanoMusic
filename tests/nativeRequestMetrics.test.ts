import test from "node:test";
import assert from "node:assert/strict";
import { NativeRequestAccounting } from "../src/lib/nativeRequestAccounting.ts";
import { requestWindowMetrics } from "../scripts/android-request-metrics.mjs";

test("window accounting includes carry-in, rejects and unresolved requests despite ring eviction", () => {
  const ledger = new NativeRequestAccounting(2);
  const carry = ledger.begin("state", 0), start = ledger.snapshot(10);
  const rejected = ledger.begin("seek", 11); ledger.settle(rejected, "rejected", 12);
  ledger.settle(carry, "resolved", 13); ledger.begin("state", 14);
  const result = requestWindowMetrics(start, ledger.snapshot(11000));
  assert.equal(result.status, "OBSERVED");
  assert.deepEqual([result.sent, result.resolved, result.rejected, result.pendingAtStart, result.pendingAtEnd], [2, 1, 1, 1, 1]);
  assert.equal(result.pendingOver10s, 1);
  assert.equal(result.actualTransportTimeouts, "NOT_VERIFIED");
});

test("old APKs and counter resets cannot silently produce zero rejected/timeout assertions", () => {
  assert.equal(requestWindowMetrics(undefined, undefined).status, "NOT_VERIFIED");
  const start = new NativeRequestAccounting().snapshot(0), end = new NativeRequestAccounting().snapshot(1);
  assert.equal(requestWindowMetrics(start, end).status, "NOT_VERIFIED");
  assert.equal(requestWindowMetrics(start, { ...start, sent: 1 }).status, "NOT_VERIFIED");
});
