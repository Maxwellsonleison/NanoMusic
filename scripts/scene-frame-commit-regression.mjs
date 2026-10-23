import { createServer } from "vite";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const argument = name => process.argv[process.argv.indexOf(name) + 1];
const playwright = argument("--playwright");
if (!process.argv.includes("--playwright")) throw Error("--playwright /absolute/path/to/playwright/index.mjs required");
const { chromium } = await import(pathToFileURL(playwright).href);
const server = await createServer({ server: { host: "127.0.0.1", port: 1493, strictPort: true, open: false } });
await server.listen();
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:1493/");
  const report = await page.evaluate(async () => {
    const { runSceneFrameCommitRegression } = await import("/src/dev/sceneFrameCommitRegression.ts");
    return [runSceneFrameCommitRegression(), runSceneFrameCommitRegression(true)];
  });
  if (process.argv.includes("--output")) await writeFile(argument("--output"), JSON.stringify(report, null, 2) + "\n");
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
} finally { await browser.close(); await server.close(); }
