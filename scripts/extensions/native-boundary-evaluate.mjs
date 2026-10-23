// Offline evidence review only. No GC, cache relief, UI or product mutation.
import { NATIVE_LIFECYCLE_CHECKS, NATIVE_RELEASE_CHECKS } from "./native-coexistence-evaluate.mjs";
const all = (value, keys) => !!value && keys.every(key => value[key] === true);
export function evaluateNativeBoundary(soak, receipts, inventory, plan) {
  const missing = [], require = (condition, reason) => { if (!condition) missing.push(reason); };
  const assets = inventory?.assets ?? [], expected = inventory?.webLoad;
  require(assets.length === 128 && new Set(assets.map(a => a.sha256)).size === 128 && assets.every(a => /^[0-9a-f]{64}$/.test(a.sha256) && a.width === 1024 && a.height === 1024 && a.bytes > 0), "128 unique owned input images");
  require(expected?.uniqueImages === 128 && expected?.repeatImages === 32 && expected?.nominalUniqueRgbaBytes === 536870912, "frozen unique/repeat fixture dimensions");
  require(soak?.elapsedMs >= plan.durationMs && soak?.wallElapsedMs >= plan.durationMs, "full natural duration");
  require(soak?.errors?.length === 0 && soak?.inspectorConnectedDuringNaturalRun === false, "natural run without errors or Inspector");
  const samples = soak?.samples ?? [], rotations = soak?.rotations ?? [], recovery = soak?.recovery ?? [];
  require(samples.length >= plan.durationMs / plan.sampleEveryMs + 1 && samples.every(s => all(s.checks, NATIVE_LIFECYCLE_CHECKS) && s.measureEntries === 0), "sampled playback/background/control lifecycle");
  require(samples.some(s => s.boundary?.contributions === 64 && s.boundary.effectLayers === 32 && s.boundary.particles === 2048), "validated active maximum contribution/layer/particle definition");
  require(receipts?.effectDraws?.some(r => r.completeFrames2048 > 0 && r.maximumArcs === 2048 && r.maximumWidth > 0 && r.maximumHeight > 0 && r.maximumWidth <= 1920 && r.maximumHeight <= 1080), "actual 2048-particle draws within canvas limits");
  require(rotations.length === plan.rotations.length && rotations.every((r, i) => r.background === plan.rotations[i].background && r.scheduledAtMs === plan.rotations[i].atMs && all(r.released?.checks, NATIVE_RELEASE_CHECKS)), "scheduled background rotations and release");
  require(all(soak?.afterRelease?.checks, NATIVE_RELEASE_CHECKS), "final managed-resource release");
  require(recovery.length === plan.recoveryMs / 60000 + 1 && recovery.at(-1)?.elapsedMs >= plan.recoveryMs && recovery.every(r => all(r.checks, NATIVE_LIFECYCLE_CHECKS) && r.measureEntries === 0), "full recovery with preserved playback");
  require(receipts?.hostPreflight?.decoded >= 128 && receipts.hostPreflight.decodeFailures === 0, "actual native package preflight decodes");
  const history = receipts?.history ?? [], frames = [];
  for (let i = 0; i < rotations.length; i++) {
    if (rotations[i].background !== "external-web") continue;
    const start = rotations[i].at, end = rotations[i + 1]?.at ?? soak?.endedAt;
    const rows = history.filter(r => r.at >= start && r.at <= end);
    const complete = rows.find(r => r.phase === "natural-retirement-3" && r.loaded === 160 && r.failed === 0 && r.unique === 128 && r.nominalUniqueRgbaBytes === 536870912 && r.attachedImages === 1);
    require(!!complete, `web rotation ${i + 1}: complete unique/repeat/30s observation`);
    if (!complete) continue;
    const owned = rows.filter(r => r.frameId === complete.frameId);
    require(owned.some(r => r.phase === "first-complete" && r.loaded === 128 && r.unique === 128 && r.failed === 0) && owned.some(r => r.phase === "repeat-complete" && r.loaded === 160 && r.unique === 128 && r.failed === 0), `web rotation ${i + 1}: matching frame receipts`);
    frames.push({ frameId: complete.frameId, rotation: i + 1, loaded: complete.loaded, unique: complete.unique, nominalUniqueRgbaBytes: complete.nominalUniqueRgbaBytes });
  }
  require(frames.length === 2 && new Set(frames.map(f => f.frameId)).size === 2, "two independent complete external web frames");
  return { status: missing.length ? "failed or missing boundary evidence" : "passed within explicit owned boundary fixture", missing,
    scope: "Format2 contribution/layer/particle limits, package preflight and real external web unique/repeat resource receipts; native managed release and recovery",
    samples: samples.length, frames, thresholdsChanged: false, releaseAcceptance: "pending",
    pending: ["Browser decoded-cache eviction/residency is not proved by nominal RGBA or weak DOM witnesses", "All worst-case CPU/video/byte combinations", "Ordinary full-product timing and precise GPU memory", "VoiceOver and Windows"] };
}
