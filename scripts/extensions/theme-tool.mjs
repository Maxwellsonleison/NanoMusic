import { createServer } from "vite";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { inspectTheme, root } from "./native-client.mjs";
const [command, input, ...args] = process.argv.slice(2);
if (!["check", "preview"].includes(command) || !input) {
  console.error(
    "Usage: npm run theme:check -- <directory|archive.nmtheme>\n       npm run theme:preview -- <directory|archive.nmtheme> [--deny=audio.analysis,lyrics.current] [--port=1430]",
  );
  process.exit(2);
}
try {
  const { report, pkg } = await inspectTheme(input);
  console.log(
    JSON.stringify(
      {
        id: pkg.manifest.id,
        version: pkg.manifest.version,
        schemaVersion: pkg.manifest.schemaVersion,
        activation: pkg.manifest.schemaVersion === 2
          ? "developer-preview-only"
          : "legacy-inspection-only",
        digest: pkg.digest,
        files: report.files.length,
        estimatedRenderBytes: pkg.estimatedRenderBytes,
        capabilities: pkg.manifest.capabilities,
      },
      null,
      2,
    ),
  );
  if (command === "preview") {
    if (pkg.manifest.schemaVersion !== 2)
      throw Object.assign(
        Error(
          "Format 1 is inspection-only. The developer preview requires format 2.",
        ),
        { code: "INCOMPATIBLE", field: "format" },
      );
    const denied = (
      args.find((a) => a.startsWith("--deny="))?.slice(7) ?? ""
    ).split(",");
    const grants = [
      ...pkg.manifest.capabilities.required,
      ...pkg.manifest.capabilities.optional,
    ].filter((c) => !denied.includes(c));
    const secret = randomBytes(32).toString("hex"),
      prefix = `/${secret}/`;
    if (pkg.manifest.capabilities.required.some(cap => !grants.includes(cap)))
      throw Object.assign(Error("Missing required preview permission"), {
        code: "PERMISSION_DENIED", field: "capabilities",
      });
    const payload = JSON.stringify({ report, grants });
    let origin;
    const server = await createServer({
      mode: "playback-fixtures",
      root,
      configFile: root + "/vite.config.ts",
      server: {
        host: "127.0.0.1",
        port: Number(
          args.find((a) => a.startsWith("--port="))?.slice(7) ?? 1430,
        ),
        strictPort: true,
        cors: false,
        hmr: false,
      },
      plugins: [
        {
          name: "theme-preview-inventory",
          configureServer(server) {
            server.middlewares.use(async (req, res, next) => {
              const pathname = req.url?.split("?")[0] ?? "";
              if (!pathname.startsWith(prefix)) {
                next();
                return;
              }
              res.setHeader("Cache-Control", "no-store");
              res.setHeader("X-Content-Type-Options", "nosniff");
              if (
                req.headers.host !== new URL(origin).host ||
                (req.headers.origin && req.headers.origin !== origin) ||
                req.headers["sec-fetch-site"] === "cross-site"
              ) {
                res.statusCode = 403;
                res.end("Origin denied");
                return;
              }
              const action = pathname.slice(prefix.length);
              if (req.method === "GET" && action === "") {
                res.setHeader("Content-Type", "text/html");
                res.setHeader(
                  "Content-Security-Policy",
                  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src blob: data:; media-src blob:; connect-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'none'",
                );
                res.end(
                  await server.transformIndexHtml(
                    req.url,
                    await readFile(
                      root + "/scripts/extensions/theme-preview.html",
                      "utf8",
                    ),
                  ),
                );
                return;
              }
              if (req.method === "GET" && action === "package") {
                res.setHeader("Content-Type", "application/json");
                res.end(payload);
                return;
              }
              // A preview is a read-only inspection snapshot. No per-page state.
              res.writeHead(404).end();
            });
          },
        },
      ],
    });
    await server.listen();
    origin = `http://127.0.0.1:${server.config.server.port}`;
    console.log(
      `Theme developer preview (no installation): ${origin}${prefix}`,
    );
    const stop = async () => {
      await server.close();
      process.exit(0);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  }
} catch (error) {
  console.error(
    JSON.stringify(
      {
        code: error.code ?? "INVALID_PACKAGE",
        field: error.field ?? "package",
        message: error.message,
      },
      null,
      2,
    ),
  );
  process.exitCode = 1;
}
