import { createRoot } from "react-dom/client";
import { CoexistencePreview } from "./CoexistencePreview";
import { useEffect, useState, useRef } from "react";
import {
  ThemeSession,
  type ThemeAssetBackend,
} from "../extensions/runtime/themeSession.ts";
import { validateThemePackage } from "../extensions/package/validate.ts";
import type {
  InspectedThemePackage,
  ThemeCapability,
  ThemeHostSnapshot,
} from "../extensions/contracts/theme.ts";

if (!import.meta.env.DEV)
  throw Error("Developer preview is disabled in production");
const base = location.pathname;
let instance: string | undefined;
async function rpc(message: object, keepalive = false) {
  const response = await fetch(base + "rpc", {
    method: "POST",
    keepalive,
    headers: {
      "Content-Type": "application/json",
      ...(instance ? { "X-Theme-Instance": instance } : {}),
    },
    body: JSON.stringify(message),
  });
  const value = await response.json();
  if (value.error) throw Object.assign(Error(value.error.message), value.error);
  return value.result;
}
const backend: ThemeAssetBackend = {
  async readAsset(path, signal) {
    const asset = await rpc({ op: "asset", path });
    const bytes = new Uint8Array(asset.size);
    for (let offset = 0; offset < asset.size; offset += 1048576) {
      if (signal.aborted) throw Error("Cancelled");
      const result = await rpc({
        op: "read",
        handle: asset.handle,
        offset,
        length: Math.min(1048576, asset.size - offset),
      });
      const chunk = Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0));
      if (chunk.length !== Math.min(1048576, asset.size - offset))
        throw Error("Truncated asset");
      bytes.set(chunk, offset);
    }
    return bytes;
  },
  async writeSettings(value) {
    await rpc({ op: "settings", value });
  },
  async revoke() {
    await rpc({ op: "revoke" }, true);
  },
};
const {
  report,
  grants,
}: { report: InspectedThemePackage; grants: ThemeCapability[] } = await (
  await fetch(base + "package")
).json();
const validated = validateThemePackage(report);
instance = (await rpc({ op: "activate" })).instance;
const session = new ThemeSession(validated, grants, backend);
(
  window as unknown as { __themePreview: { session: ThemeSession } }
).__themePreview = { session };
if (!validated.coexistence)
  throw Error("INCOMPATIBLE: format 1 is inspection-only");
createRoot(document.getElementById("root")!).render(
  <CoexistencePreview session={session} />,
);
