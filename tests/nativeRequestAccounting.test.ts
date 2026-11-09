import test from "node:test";
import assert from "node:assert/strict";
import { NativeRequestAccounting } from "../src/lib/nativeRequestAccounting.ts";

test("a rejected or permanently pending request cannot disappear from bridge totals", () => {
  const ledger = new NativeRequestAccounting();
  const first = ledger.begin("state", 0), failed = ledger.begin("play", 5);
  ledger.begin("state", 10);
  assert.equal(ledger.settle(first, "resolved", 20), true);
  assert.equal(ledger.settle(failed, "rejected", 30, new Error("session closed")), true);
  const result = ledger.snapshot(11000);
  assert.deepEqual([result.sent, result.resolved, result.rejected, result.pendingCount], [3, 1, 1, 1]);
  assert.equal(result.pendingOver10s, 1);
  assert.equal(result.oldestPendingAgeMs, 10990);
  assert.equal(result.transportTimeouts, "NOT_VERIFIED");
  assert.equal(ledger.settle(first, "resolved", 12000), false);
  assert.equal(ledger.snapshot(12000).resolved, 1);
});

test("bounded event eviction preserves totals and pending requests; snapshots do not mutate accounting", () => {
  const ledger = new NativeRequestAccounting(2), pending = ledger.begin("seek", 0);
  for (let i = 0; i < 100; i++) ledger.settle(ledger.begin("state", i), "resolved", i + 1);
  const result = ledger.snapshot(501);
  assert.equal(result.sent, result.resolved + result.rejected + result.pendingCount);
  assert.equal(result.pending[0].id, pending);
  assert.equal(result.pendingOver500ms, 1);
  assert.equal(result.events.length, 2);
  assert.equal(result.droppedEvents, 199);
  result.pending[0].action = "changed";
  result.events[0].action = "changed";
  assert.equal(ledger.snapshot(501).pending[0].action, "seek");
  assert.notEqual(ledger.snapshot(501).events[0].action, "changed");
  ledger.settle(pending, "resolved", 600);
  assert.equal(ledger.snapshot(601).pendingCount, 0);
});
