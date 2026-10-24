// Explicit fixture entry built only by --production. Never imported by App/main.
import { installAcceptanceProbe } from "./themeAcceptanceProbe";
const probe = installAcceptanceProbe();
async function start() {
  if (!import.meta.env.PROD || import.meta.env.DEV)
    throw Error(
      "Production acceptance requires unchanged Vite production flags",
    );
  const [{ version }, { invoke }] = await Promise.all([
    import("react"),
    import("@tauri-apps/api/core"),
  ]);
  await invoke("write_acceptance_artifact", {
    sceneId: "theme-p4",
    fileName: "production-runtime.json",
    contents: [
      ...new TextEncoder().encode(
        JSON.stringify(
          {
            at: Date.now(),
            production: import.meta.env.PROD,
            development: import.meta.env.DEV,
            reactVersion: version,
            initialMeasureCount: performance.getEntriesByType("measure").length,
            transport:
              "static production bundle via loopback; optimized native host",
          },
          null,
          2,
        ),
      ),
    ],
  });
  const module = await import("./ThemeAcceptanceHarness");
  if (import.meta.env.VITE_THEME_P4_COMPONENT_TIMING === "1")
    await module.runComponentTiming(probe);
  else await module.run(probe);
}
void start();
