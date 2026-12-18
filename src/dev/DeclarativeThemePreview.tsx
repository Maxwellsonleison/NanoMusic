import { createRoot } from "react-dom/client";
import { CoexistencePreview } from "./CoexistencePreview";
import { validateThemePackage } from "../../scripts/extensions/format2/validate.ts";
import type {
  InspectedThemePackage,
  ThemeCapability,
} from "../../scripts/extensions/playback/theme.ts";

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
createRoot(document.getElementById("root")!).render(
  <CoexistencePreview pkg={validated} settings={validated.defaults}
    lyricsGranted={grants.includes("lyrics.current")} />,
);
