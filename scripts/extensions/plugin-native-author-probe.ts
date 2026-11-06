// Loaded by the isolated native acceptance build only.
import { invoke } from "@tauri-apps/api/core";
import { themeManager } from "../../src/extensions/manager/themeManager";

const stages: string[] = [];
const navigation = ".mac-sidebar button, .app-nav button";
const report = (fileName: string, result: Record<string, unknown>) => invoke("write_acceptance_artifact", {
  sceneId: "plugin-renderer", fileName,
  contents: Array.from(new TextEncoder().encode(JSON.stringify({ stages, ...result }, null, 2))),
});
function require(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}
async function until<T>(description: string, read: () => T | false | null | undefined): Promise<T> {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const value = read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 60));
  }
  const notice = document.querySelector('[role="alert"], .lyric-match-toolbar [role="status"]')?.textContent;
  throw Error(`${description}${notice ? ` (${notice})` : ""}`);
}
async function click(selector: string) {
  (await until(selector, () => document.querySelector<HTMLElement>(selector))).click();
}
async function button(selector: string, label: RegExp) {
  const control = await until(String(label), () => Array.from(document.querySelectorAll<HTMLButtonElement>(selector))
    .find(item => !item.matches(":disabled") && label.test(item.textContent?.trim() ?? "")));
  control.click();
}
function fill(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function run() {
  const inputs = await fetch("/renderer-fixtures.json").then(response => response.json()) as {
    identifier: string; music: string; isWindows?: boolean; author: { id: string; sourceId: string; digest: string };
  };
  require(await invoke("plugin:app|identifier") === inputs.identifier, "Unexpected application identity");
  await report("checkpoint.json", { stage: "author-probe-started" });
  await themeManager.initialize();
  require(themeManager.snapshot.state.packages.length === 0, "Expected an empty plugin repository");
  let tracks = await invoke<{ path: string }[]>("list_library");
  if (tracks.length === 0) {
    const imported = inputs.isWindows
      ? await invoke<unknown[]>("scan_media_directory", { directory: inputs.music })
      : (await invoke<{ tracks: unknown[] }>("import_macos_media_paths", {
          paths: [`${inputs.music}/Renderer Continuity.wav`],
        })).tracks;
    require(imported.length === 1, "Expected one generated track");
    tracks = await invoke<{ path: string }[]>("list_library");
  }
  const track = tracks[0];
  require(tracks.length === 1 && track.path.split(/[/\\]/).at(-1) === "Renderer Continuity.wav", "Unexpected track fixture");
  const readLyrics = () => invoke<string | null>("load_track_lyrics", { path: track.path });
  require(await readLyrics() === null, "Fixture track already has lyrics");
  const { id, sourceId, digest } = inputs.author;
  const entry = () => themeManager.snapshot.state.packages.find(item => item.id === id);

  await button(navigation, /插件管理|Plugin Manager/);
  window.dispatchEvent(new Event("nanomusic:audio-imported"));
  await report("checkpoint.json", { stage: "author-management-opened" });
  await button(".theme-manager-toolbar button", /^(导入扩展包|Import package)$/);
  await until("Author package review", () => document.querySelector(".theme-import-review")?.textContent?.includes(id));
  require(!entry(), "Review installed the package before confirmation");
  stages.push("reviewed");
  await button(".theme-import-review button", /^(确认本地导入|Confirm local import)$/);
  await until("Author archive installed", () => entry()?.current === digest);
  require(entry()?.enabled === false, "New source was enabled before authorization");
  stages.push("installed");
  const approval = await until("Source network approval", () => document.querySelector<HTMLInputElement>(".plugin-network-approval input"));
  require(document.querySelector(".plugin-permissions")?.textContent?.includes("lrclib.net"), "Domain approval is missing");
  approval.click();
  await button(".plugin-card-heading button", /^(启用|Enable)$/);
  await until("Source enabled", () => entry()?.enabled);
  stages.push("enabled");

  await button(navigation, /主页|Home/);
  await button("button", /Renderer Continuity/);
  await click(".mini-player");
  await click(".lyric-match-button");
  const source = await until("Lyrics source selector", () => document.querySelector<HTMLSelectElement>(".lyric-source-choice select"));
  source.value = `${id}/${sourceId}`;
  require(source.value === `${id}/${sourceId}`, "Author source is missing from the selector");
  source.dispatchEvent(new Event("change", { bubbles: true }));
  fill(document.querySelector<HTMLInputElement>('.lyric-match-fields input[name="artist"]')!, "Jonathan Coulton");
  fill(document.querySelector<HTMLInputElement>('.lyric-match-fields input[name="title"]')!, "Still Alive");
  fill(document.querySelector<HTMLInputElement>('.lyric-match-fields input[name="album"]')!, "");
  await click(".lyric-match-toolbar .primary-button");
  const candidates = await until("Author search results", () => {
    const list = document.querySelectorAll(".lyric-match-results article");
    return list.length ? list : null;
  });
  const candidateCount = candidates.length;
  require(candidateCount <= 5, "Customized search returned too many candidates");
  stages.push("searched");
  await click(".lyric-match-results article button");
  const line = await until("Lyrics preview", () => document.querySelector(".lyric-source-preview p")?.textContent);
  require(await readLyrics() === null, "Preview wrote to the library");
  stages.push("previewed");
  await click(".lyric-source-preview .primary-button");
  await until("Lyrics dialog closed after applying", () => !document.querySelector(".lyric-match-dialog"));
  const saved = await readLyrics();
  require(saved?.includes(line), "Saved lyrics differ from the preview");
  stages.push("applied");

  await click('.top-actions button[aria-label="主页"], .top-actions button[aria-label="Home"]');
  await button(navigation, /插件管理|Plugin Manager/);
  await button(".plugin-card-heading button", /^(停用|Disable)$/);
  await until("Source disabled", () => entry()?.enabled === false);
  stages.push("disabled");
  await click(".plugin-package .plugin-card-details summary");
  await button(".plugin-uninstall button", /^(卸载扩展|Uninstall extension)$/);
  await until("Source uninstalled", () => !entry());
  require(await readLyrics() === saved, "Uninstall removed saved lyrics");
  stages.push("removed");
  await report("result.json", { passed: true, digest, candidateCount, fixturePackagePicker: true });
}

void run().catch(error => report("result.json", { passed: false, error: error instanceof Error ? error.message : JSON.stringify(error) }));
