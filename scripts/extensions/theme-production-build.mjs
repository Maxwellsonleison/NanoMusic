// Isolated build: normal product entry/config and import.meta.env flags stay intact.
import { build, preview } from "vite";
import { createHash } from "node:crypto";
import { writeFile, readdir, readFile } from "node:fs/promises";
import path from "node:path";
export async function productionFixture(temp, output) {
  const outDir = path.join(temp, "production-dist");
  const audit = {
    mode: "production",
    nativeProfile: "ordinary debug",
    transport:
      "Tauri dev launcher with ordinary debug host and static loopback preview; not an embedded/signed product app",
    environmentOverrides: "No import.meta.env.DEV/PROD or NODE_ENV overrides",
    reactModules: [],
    files: {},
  };
  await build({
    mode: "production",
    plugins: [
      {
        name: "p4-explicit-production-fixture",
        transformIndexHtml: {
          order: "pre",
          handler: (html) =>
            html.replace(
              "/src/dev/ThemeAcceptanceBootstrap.ts",
              "/src/dev/ThemeProductionAcceptanceBootstrap.ts",
            ),
        },
        generateBundle() {
          const modules = [...this.getModuleIds()].map(id => id.replaceAll("\\", "/"));
          const retired = modules.filter(id => /\/(dev\/playback\/|extensions\/manager\/themeManager\.ts|extensions\/format[12]\/)/.test(id));
          if (retired.length) throw Error("Unexpected host acceptance dependencies: " + retired.join(", "));
          audit.reactModules = modules
            .filter((id) => /node_modules\/react(?:-dom)?\//.test(id))
            .map((id) => id.slice(id.indexOf("node_modules/")));
          if (
            audit.reactModules.some((id) =>
              /development|react-refresh/.test(id),
            ) ||
            !audit.reactModules.some((id) =>
              id.endsWith("react-dom-client.production.js"),
            ) ||
            !audit.reactModules.some((id) => id.endsWith("react.production.js"))
          )
            throw Error("Production React module audit failed");
        },
      },
    ],
    build: {
      outDir,
      emptyOutDir: true,
      rollupOptions: {
        input: path.resolve("scripts/extensions/theme-acceptance.html"),
      },
    },
  });
  async function inventory(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) await inventory(file);
      else {
        const contents = await readFile(file);
        audit.files[path.relative(outDir, file)] = {
          bytes: contents.length,
          sha256: createHash("sha256").update(contents).digest("hex"),
        };
      }
    }
  }
  await inventory(outDir);
  await writeFile(
    path.join(output, "production-build.json"),
    JSON.stringify(audit, null, 2),
  );
  const server = await preview({
    mode: "production",
    build: { outDir },
    preview: { host: "127.0.0.1", port: 1472, strictPort: true },
  });
  return {
    close: () =>
      new Promise((resolve, reject) =>
        server.httpServer.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
