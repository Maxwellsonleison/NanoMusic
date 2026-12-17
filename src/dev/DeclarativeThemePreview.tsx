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
const {
  report,
  grants,
}: { report: InspectedThemePackage; grants: ThemeCapability[] } = await (
  await fetch(base + "package")
).json();
const validated = validateThemePackage(report);
if (!validated.coexistence)
  throw Error("INCOMPATIBLE: format 1 is inspection-only");
createRoot(document.getElementById("root")!).render(
  <CoexistencePreview pkg={validated.coexistence} settings={validated.defaults}
    lyricsGranted={grants.includes("lyrics.current")} />,
);
