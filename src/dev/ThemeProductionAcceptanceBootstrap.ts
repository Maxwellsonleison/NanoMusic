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
              "production frontend fixture via loopback with debug theme-tools host",
          },
          null,
          2,
        ),
      ),
    ],
  });
  const module = await import("./ThemeAcceptanceHarness");
  await module.run(probe);
}
void start();
