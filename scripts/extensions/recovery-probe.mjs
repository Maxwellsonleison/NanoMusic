// Shared by the embedded fixture and the unmodified Windows candidate via WebDriver.
export async function probeRecovery(request, stage) {
  if (!["first", "resume", "restart"].includes(stage)) throw Error("Recovery launch plan mismatch");
  const before = await request({ op: "snapshot" });
  const { revision, safeMode, packages } = before.state;
  const archived = packages.find(p => before.reports[p.current]?.archivedFormat === 2);
  if (!archived || archived.enabled || !packages.some(p => p.api2 && p.quarantined && !p.enabled))
    throw Error("Missing isolated fixture or quarantine");
  const target = { revision, id: archived.id, digest: archived.current };
  const retired = [];
  for (const command of [
    { op: "configure", ...target, grants: [], settings: {} },
    { op: "activate", ...target, settings: {} },
    { op: "preset", ...target, preset: "default" },
    { op: "openPlayback", ...target, slot: "effect" },
    { op: "playbackResult", instance: "expired", outcome: "failed", stable: false },
  ]) {
    try {
      await request(command);
    } catch (error) {
      // Reject at the IPC decoder. A repository-level rejection still means
      // the retired command was exposed by this build.
      if (typeof error === "string" && error.includes("unknown variant")) retired.push(command.op);
    }
  }
  let rejected;
  try {
    await request({ op: "toggle", id: archived.id, revision, enabled: true });
  } catch (error) {
    rejected = error.code;
  }
  if (!rejected) throw Error("Archived playback toggle accepted");
  const after = safeMode && stage === "resume"
    ? await request({ op: "safe", revision, enabled: false })
    : await request({ op: "snapshot" });
  return { stage, before, after, rejected, retired };
}
