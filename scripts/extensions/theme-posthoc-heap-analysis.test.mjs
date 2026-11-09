import assert from "node:assert/strict";
import { analyze } from "./theme-posthoc-heap-analysis.mjs";
const s = {
  version: 3,
  type: "Inspector",
  nodes: [
    0, 0, 0, 0, 1, 10, 1, 0, 2, 20, 2, 0, 3, 30, 1, 0, 4, 40, 1, 0, 5, 5, 3, 0,
    6, 6, 1, 0, 7, 7, 2, 0, 8, 8, 2, 0,
  ],
  nodeClassNames: ["<root>", "Object", "Array", "string"],
  edges: [
    0, 1, 0, 0, 0, 4, 0, 0, 1, 2, 1, 0, 1, 8, 1, 1, 1, 7, 1, 2, 1, 5, 1, 3, 1,
    6, 1, 4, 2, 3, 2, 0, 4, 3, 1, 5,
  ],
  edgeTypes: ["Internal", "Property", "Index", "Variable"],
  edgeNames: ["samples", "phases", "errors", "arm", "plan", "shared"],
};
const result = analyze(s);
assert.equal(result.qa.length, 1);
assert.equal(result.qa[0].report.reportedDominatedBytes, 56);
assert.equal(result.qa[0].report.reportedDominatedNodes, 6);
assert.equal(result.rootReachableNodes, 9);
assert.equal(result.qa[0].report.path.foundRoot, true);
assert.equal(
  result.qa[0].fields.find((f) => f.field === "samples").reportedDominatedBytes,
  20,
);
assert.throws(() => analyze({ ...s, version: 2 }));
assert.throws(() => analyze({ ...s, edges: [...s.edges, 0, 99, 0, 0] }));
console.log(
  JSON.stringify(
    {
      sharedChildNotChargedToQa: true,
      rootReachability: true,
      unknownFormatRejected: true,
      missingNodeRejected: true,
      result,
    },
    null,
    2,
  ),
);

const disconnected = analyze({ ...s, nodes: [...s.nodes, 9, 99, 1, 0] });
assert.equal(disconnected.unreachableReportedNodes, 1);
assert.equal(disconnected.unreachableReportedBytes, 99);
assert.equal(disconnected.qa[0].report.reportedDominatedBytes, 56);
console.log(
  "Unconnected exported nodes are counted separately, never declared dead",
);
