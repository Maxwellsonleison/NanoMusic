import { migrateThemeSettings, validateThemeSettings } from "../package/validate.ts";
import { ThemeSession } from "../runtime/themeSession.ts";
import { prepareThemeMedia } from "../runtime/prepareMedia.ts";
import { legacyGrants } from "./pluginSnapshot.ts";
import type { ThemeManager } from "./themeManager.ts";

type Host = Pick<ThemeManager, "snapshot" | "package" | "request" | "beginLegacy" | "backend">;

// These operations run inside a single manager transaction. In particular, a
// trial must finish before its instance is released by the queued close.
export async function activateLegacy(host: Host, id: string, digest: string, reset: boolean) {
  const p = host.snapshot.state.packages.find((p) => p.id === id)!;
  const next = host.package(digest),
    v = p.versions.find((v) => v.digest === digest)!;
  if (!next.coexistence)
    throw new Error(
      "INCOMPATIBLE: format 1 is retained for migration; activation is disabled",
    );
  let settings = v.settings;
  // Only a new candidate migrates forward. Previous approved versions retain their own snapshot.
  if (p.current && p.candidate === digest && !v.prepared) {
    const old = p.versions.find((v) => v.digest === p.current)!;
    settings = reset
      ? next.defaults
      : migrateThemeSettings(next, old.settingsVersion, old.settings);
  }
  await host.request("configure", {
    id,
    digest,
    grants: v.grants,
    settings: validateThemeSettings(next, settings),
  });
  const opened = await host.beginLegacy(id, digest, true);
  const session = new ThemeSession(
    next,
    legacyGrants(v),
    host.backend(opened.instance),
  );
  session.restoreSettings(settings);
  const abort = new AbortController(),
    timer = setTimeout(() => abort.abort(), 5000);
  try {
    for (const file of next.files.values()) {
      if (
        session.has("assets.read-own") &&
        /^(image|video)\//.test(file.mime) &&
        (!file.mime.startsWith("video/") || session.has("media.current"))
      ) {
        const url = await session.asset(file.path);
        await prepareThemeMedia(url, file.mime, abort.signal);
        session.releaseAssets();
      }
    }
    await host.request("finish", {
      instance: opened.instance,
      success: true,
      error: "",
    });
  } catch (error) {
    await host.request("finish", {
      instance: opened.instance,
      success: false,
      error: "PREPARE_FAILED",
    });
    throw error;
  } finally {
    clearTimeout(timer);
    await session.dispose();
  }
}

export async function openLegacy(host: Host, id: string, digest: string, slot?: "effect" | "lyrics") {
  if (!host.package(digest).coexistence)
    throw new Error("INCOMPATIBLE: legacy format cannot activate");
  const result = await host.beginLegacy(id, digest, false, slot);
  const p = host.snapshot.state.packages.find((p) => p.id === id)!,
    v = p.versions.find((v) => v.digest === digest)!;
  const session = new ThemeSession(
    host.package(digest),
    legacyGrants(v),
    host.backend(result.instance),
  );
  session.restoreSettings(result.settings);
  return { session, instance: result.instance };
}
