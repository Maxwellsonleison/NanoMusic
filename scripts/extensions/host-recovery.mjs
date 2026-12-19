import { getIdentifier } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";

const request = request => invoke("theme_repository", { request });
async function probe() {
  const id = await getIdentifier();
  if (!id.startsWith("com.nanomusic.recovery.") || id !== import.meta.env.VITE_RECOVERY_ID)
    throw Error("Unexpected desktop identifier");
  const plan = await fetch("/boot.json", { cache: "no-store" }).then(response => response.json());
  if (plan.id !== id || !["first", "resume", "restart"].includes(plan.stage))
    throw Error("Recovery launch plan mismatch");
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
  const after = safeMode && plan.stage === "resume"
    ? await request({ op: "safe", revision, enabled: false })
    : await request({ op: "snapshot" });
  return { id, stage: plan.stage, before, after, rejected, retired,
    platform: navigator.platform, userAgent: navigator.userAgent };
}

probe().catch(error => ({ failure: error?.message ?? String(error) })).then(value =>
  invoke("write_acceptance_artifact", {
    sceneId: "host-recovery", fileName: "receipt.json",
    contents: Array.from(new TextEncoder().encode(JSON.stringify(value))),
  }),
);
