import test from "node:test";
import assert from "node:assert/strict";
import { visualRegressionExitCode } from "../scripts/android-visual-status.mjs";

const report = (...statuses: string[]) => ({ complete: true, manifest: statuses.map((_, i) => ({ id: String(i) })), entries: statuses.map(status => ({ status })) });

test("actual model pixel failure cannot exit successfully after completing every entry", () => {
  assert.equal(visualRegressionExitCode(report("PASS", "FAIL_MODEL_PIXELS", "PASS")), 1);
});
test("loaded webpages require manual review even when capture completes", () => {
  assert.equal(visualRegressionExitCode(report("PASS", "LOADED_REQUIRES_VISUAL_REVIEW")), 2);
});
test("limited rendering does not certify full support", () => {
  assert.equal(visualRegressionExitCode(report("RENDERED_WITH_LIMITATIONS")), 2);
});
test("partial or empty captures do not exit as a complete pass", () => {
  assert.equal(visualRegressionExitCode({ ...report("PASS"), complete: false }), 2);
  assert.equal(visualRegressionExitCode(report()), 2);
});
test("unknown or missing statuses fail closed before review status", () => {
  assert.equal(visualRegressionExitCode(report("LOADED_REQUIRES_VISUAL_REVIEW", "NEW_UNKNOWN_STATUS")), 1);
  assert.equal(visualRegressionExitCode({ complete: true, manifest: [{}], entries: [{}] }), 1);
});
test("a nonempty completed all-pass capture exits successfully", () => {
  assert.equal(visualRegressionExitCode(report("PASS", "PASS")), 0);
});
