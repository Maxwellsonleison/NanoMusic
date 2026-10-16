import { createServer } from "vite";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { inspectTheme, NativeThemeClient, root } from "./native-client.mjs";
const [command, input, ...args] = process.argv.slice(2);
if (!["check", "preview"].includes(command) || !input) {
  console.error(
    "Usage: npm run theme:check -- <directory|archive.nmtheme>\n       npm run theme:preview -- <directory|archive.nmtheme> [--deny=audio.analysis,lyrics.current] [--port=1430]",
  );
  process.exit(2);
}
let client;
try {
  const { report, pkg } = await inspectTheme(input);
  console.log(
    JSON.stringify(
      {
        id: pkg.manifest.id,
        version: pkg.manifest.version,
        schemaVersion: pkg.coexistence ? 2 : 1,
        activation: pkg.coexistence
          ? "coexistence"
          : "legacy-inspection-only; migration required",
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
    if (!pkg.coexistence)
      throw Object.assign(
        Error(
          "Format 1 is inspection-only; publish format 2 before preview/activation",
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
    client = new NativeThemeClient(input);
    const preflight = await client.request({
      op: "open",
      digest: pkg.digest,
      grants,
    });
    await client.request({ op: "revoke", session: preflight.session });
    const instances = new Map();
    let revocations = 0;
    let origin,
      inflight = 0;
    const server = await createServer({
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
          name: "theme-preview-authority",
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
              // Counts only, on the existing random, origin-checked dev route.
              if (req.method === "GET" && action === "status") {
                res.setHeader("Content-Type", "application/json");
                res.end(
                  JSON.stringify({ instances: instances.size, revocations }),
                );
                return;
              }
              if (req.method === "GET" && action === "package") {
                res.setHeader("Content-Type", "application/json");
                res.end(JSON.stringify({ report, grants }));
                return;
              }
              if (
                req.method !== "POST" ||
                action !== "rpc" ||
                req.headers.origin !== origin ||
                !req.headers["content-type"]?.startsWith("application/json")
              ) {
                res.statusCode = 403;
                res.end("Denied");
                return;
              }
              if (inflight >= 8) {
                res.statusCode = 429;
                res.end("Session unavailable");
                return;
              }
              inflight++;
              try {
                let body = "";
                for await (const chunk of req) {
                  body += chunk.toString("utf8");
                  if (Buffer.byteLength(body) > 65536)
                    throw Error("Message byte limit");
                }
                const message = JSON.parse(body);
                if (
                  !["activate", "asset", "read", "settings", "revoke"].includes(
                    message.op,
                  ) ||
                  Object.hasOwn(message, "token") ||
                  Object.hasOwn(message, "session")
                )
                  throw Error("Operation denied");
                let result;
                if (message.op === "activate") {
                  for (const [key, value] of instances)
                    if (value.expires <= Date.now()) instances.delete(key);
                  if (instances.size >= 8) throw Error("Instance limit");
                  const { session } = await client.request({
                    op: "open",
                    digest: pkg.digest,
                    grants,
                  });
                  const instance = randomBytes(32).toString("hex");
                  instances.set(instance, {
                    session,
                    expires: Date.now() + 600000,
                  });
                  result = { instance };
                } else {
                  const instance = req.headers["x-theme-instance"],
                    owned = instances.get(instance);
                  if (!owned || owned.expires <= Date.now())
                    throw Error("Unknown or expired instance");
                  result = await client.request({
                    ...message,
                    session: owned.session,
                  });
                  if (message.op === "revoke") {
                    instances.delete(instance);
                    revocations++;
                  }
                }
                res.setHeader("Content-Type", "application/json");
                res.end(JSON.stringify({ result }));
              } catch (error) {
                res.statusCode = 400;
                res.setHeader("Content-Type", "application/json");
                res.end(
                  JSON.stringify({
                    error: {
                      code: error.code ?? "PERMISSION_DENIED",
                      field: error.field ?? "request",
                      message: error.message,
                    },
                  }),
                );
              } finally {
                inflight--;
              }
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
      client.close();
      await server.close();
      process.exit(0);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  }
} catch (error) {
  client?.close();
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
