import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, copyFileSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync,
  rmSync, writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const [output, tool, ...extra] = process.argv.slice(2);
if (!["darwin", "win32"].includes(process.platform) || !output || extra.length || path.extname(output) !== ".zip") {
  throw Error("Usage on macOS or Windows: export-plugin-sdk.mjs <new-sdk.zip> [plugin-sdk-executable]");
}
const archive = path.resolve(output);
if (existsSync(archive)) throw Error(`SDK archive already exists: ${archive}`);
const executableName = process.platform === "win32" ? "plugin_sdk.exe" : "plugin_sdk";
const executable = path.resolve(tool ?? path.join(
  process.env.CARGO_TARGET_DIR ?? path.join(root, "src-tauri/target"), "release", executableName,
));
const samples = ["harbor", "lrclib", "audio-demo", "bilibili-audio"];
const contracts = "src/extensions/contracts";
const documents = [
  "docs/Plugin_SDK_Quickstart.md", "docs/Plugin_API2_Development_Contract.md", "examples/plugins/README.md",
];
const contractFiles = [
  "plugin.ts", "plugin3.generated.ts", "pluginApi2.generated.ts", "plugin-api2-limits.json",
  "limits.json", "schemas/plugin3.schema.json", "schemas/pluginApi2.schema.json",
].map(file => path.posix.join(contracts, file));
const publicFiles = new Set([...documents, ...contractFiles]);
const work = mkdtempSync(path.join(path.dirname(archive), ".nanomusic-sdk-"));
try {
  const bundle = path.join(work, "NanoMusic-Plugin-SDK");
  const packagedTool = path.join(bundle, executableName);
  mkdirSync(path.join(bundle, "packages"), { recursive: true });
  copyFileSync(executable, packagedTool);
  if (process.platform !== "win32") chmodSync(packagedTool, 0o755);
  for (const file of publicFiles) {
    const destination = path.join(bundle, file);
    mkdirSync(path.dirname(destination), { recursive: true });
    if (!documents.includes(file)) {
      copyFileSync(path.join(root, file), destination);
      continue;
    }
    // The exported guide links only to documents and schemas available to authors.
    const markdown = readFileSync(path.join(root, file), "utf8").replace(
      /\[([^\]]+)\]\(([^)]+)\)/g, (link, label, href) => {
        if (/^https?:\/\//.test(href) || href.startsWith("#")) return link;
        const local = path.posix.normalize(path.posix.join(path.posix.dirname(file), href.split("#")[0]));
        return publicFiles.has(local) ? link : label;
      },
    );
    writeFileSync(destination, markdown);
  }
  writeFileSync(path.join(bundle, "README.md"), [
    "# NanoMusic 插件 SDK 预览",
    "",
    "[作者上手指南](docs/Plugin_SDK_Quickstart.md) · [API 2.x 契约](docs/Plugin_API2_Development_Contract.md)",
    "",
  ].join("\n"));
  for (const name of samples) {
    const source = path.join("examples", "plugins", name);
    cpSync(path.join(root, source), path.join(bundle, source), { recursive: true });
    const packagePath = path.join("packages", `${name}.nmplugin`);
    const options = { cwd: bundle, encoding: "utf8", timeout: 30000 };
    const packed = JSON.parse(execFileSync(packagedTool, ["plugin-pack", source, packagePath], options));
    const checked = JSON.parse(execFileSync(packagedTool, ["plugin-check", packagePath, "--ready"], options));
    if (packed.digest !== checked.digest) throw Error(`Digest mismatch for ${name}`);
  }
  const temporary = path.join(work, "sdk.zip");
  execFileSync("tar", ["-a", "-cf", temporary, "-C", work, path.basename(bundle)], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    stdio: ["ignore", "inherit", "inherit"],
    timeout: 60000,
  });
  const sha256 = createHash("sha256").update(readFileSync(temporary)).digest("hex");
  linkSync(temporary, archive);
  console.log(archive);
  console.log(`${sha256}  ${path.basename(archive)}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
