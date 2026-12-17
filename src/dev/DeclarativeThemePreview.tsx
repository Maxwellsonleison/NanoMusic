import { createRoot } from "react-dom/client";
import { CoexistencePreview } from "./CoexistencePreview";
import { validateThemePackage } from "../extensions/package/validate.ts";
import type {
  InspectedThemePackage,
  ThemeCapability,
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
const {
  report,
  grants,
}: { report: InspectedThemePackage; grants: ThemeCapability[] } = await (
  await fetch(base + "package")
).json();
const validated = validateThemePackage(report);
if (!validated.coexistence)
  throw Error("INCOMPATIBLE: format 1 is inspection-only");
instance = (await rpc({ op: "activate" })).instance;
window.addEventListener("pagehide", () => {
  void rpc({ op: "revoke" }, true).catch(() => undefined);
}, { once: true });
createRoot(document.getElementById("root")!).render(
  <CoexistencePreview pkg={validated.coexistence} settings={validated.defaults}
    lyricsGranted={grants.includes("lyrics.current")} />,
);
