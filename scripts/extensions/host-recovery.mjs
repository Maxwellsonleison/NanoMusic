import { getIdentifier } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { probeRecovery } from "./recovery-probe.mjs";

async function probe() {
  const id = await getIdentifier();
  if (!id.startsWith("com.nanomusic.recovery.") || id !== import.meta.env.VITE_RECOVERY_ID)
    throw Error("Unexpected desktop identifier");
  const plan = await fetch("/boot.json", { cache: "no-store" }).then(response => response.json());
  if (plan.id !== id) throw Error("Recovery launch plan mismatch");
  const result = await probeRecovery(request => invoke("theme_repository", { request }), plan.stage);
  return { id, ...result,
    platform: navigator.platform, userAgent: navigator.userAgent };
}

probe().catch(error => ({ failure: error?.message ?? String(error) })).then(value =>
  invoke("write_acceptance_artifact", {
    sceneId: "host-recovery", fileName: "receipt.json",
    contents: Array.from(new TextEncoder().encode(JSON.stringify(value))),
  }),
);
