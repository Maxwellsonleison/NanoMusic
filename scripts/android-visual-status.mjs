/** Host acceptance status only; does not certify rendering from load success. */
export function visualRegressionExitCode(report) {
  const entries = Array.isArray(report.entries) ? report.entries : [];
  const pass = new Set(["PASS"]);
  const review = new Set(["LOADED_REQUIRES_VISUAL_REVIEW", "RENDERED_WITH_LIMITATIONS"]);
  if (entries.some(entry => !pass.has(entry.status) && !review.has(entry.status))) return 1;
  if (!report.complete || !entries.length || entries.length !== report.manifest?.length) return 2;
  return entries.some(entry => review.has(entry.status)) ? 2 : 0;
}
