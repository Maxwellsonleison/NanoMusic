import { emptySnapshot } from "../../src/extensions/manager/pluginSnapshot.ts";

let sequence = 0;
export function testSnapshot() {
  const snapshot = emptySnapshot();
  snapshot.runtime.sessionId = "fixture";
  snapshot.runtime.sequence = ++sequence;
  return snapshot;
}
