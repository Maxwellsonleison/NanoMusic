import { installAcceptanceProbe } from "./themeAcceptanceProbe";
if (import.meta.env.DEV) {
  const probe = installAcceptanceProbe();
  void import("./ThemeAcceptanceHarness").then((module) => module.run(probe));
}
