// Explicit native QA entry. Never imported by normal application startup.
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import EffectPicker from "../EffectPicker";
import StaticSceneCanvas from "../themes/StaticSceneCanvas";
import { prepareSceneWallpaper, visualFileUrl } from "../lib/visualLibrary";
import type { ExternalVisualResource } from "../lib/visualLibrary";
import { createSceneScriptMediaSnapshot } from "../lib/scene/sceneScriptCompatibility";
import { builtInEffectPreviews } from "../lib/builtInEffectPreviews";
import "../styles.css";
import "../macos.css";

declare const __SCENE_PANEL_PROBE__: { directory: string; cycles: number };
const config = __SCENE_PANEL_PROBE__;
const root = createRoot(document.getElementById("root")!);
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const report: { phases: unknown[]; errors: string[] } = { phases: [], errors: [] };
let beats = 0;
setInterval(() => beats++, 100);
async function stage(name: string) {
  report.phases.push({ name, at: Date.now(), beats, images: document.images.length,
    completeImages: [...document.images].filter(image => image.complete && image.naturalWidth > 0).length,
    cards: document.querySelectorAll(".effect-choice").length,
    videos: [...document.querySelectorAll("video")].map(video => ({ source: Boolean(video.getAttribute("src")), time: video.currentTime, paused: video.paused, muted: video.muted })) });
  await invoke("write_acceptance_artifact", { sceneId: "panel-lifecycle", fileName: "state.json",
    contents: Array.from(new TextEncoder().encode(JSON.stringify(report))) });
}
async function run() {
  const resources = await invoke<ExternalVisualResource[]>("scan_visual_directory", { directory: config.directory, kinds: ["scene", "video", "web"] });
  const themes = resources.map(item => ({ id: item.id, label: item.title, detail: item.kind,
    thumbnailClass: "external", preview: item.previewPath ? { poster: visualFileUrl(item.previewPath)! } : undefined }));
  const media = createSceneScriptMediaSnapshot({ title: "", artist: "", playing: false, positionSeconds: 0, durationSeconds: 0 });
  await stage("baseline");
  for (let cycle = 0; cycle < config.cycles; cycle++) {
    const sid = ["3240433477", "2816220722", "3359032591", "3457847349"][cycle % 4];
    const scene = await prepareSceneWallpaper(`${config.directory}/${sid}`);
    await stage(`loading-${cycle}-${sid}`);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error(`Scene ${sid} timed out`)), 45000);
      const ready = () => { clearTimeout(timer); resolve(); };
      root.render(<div style={{ position: "absolute", inset: 0 }}><StaticSceneCanvas key={cycle} scene={scene}
        analysisRef={{ current: { frequency: new Uint8Array(512) } } as never}
        playing={false} macMediaCompatibility audioIntensity="off" media={media} onReady={ready}
        onFailure={message => { clearTimeout(timer); reject(Error(message)); }} /></div>);
    });
    await delay(400);
    root.render(<EffectPicker open themes={themes} theme={themes[0].id} reduceMotion language="zh-CN"
      onSelect={() => undefined} onClose={() => undefined} />);
    await delay(400);
    await stage(`panel-${cycle}`);
    const grid = document.querySelector<HTMLElement>(".effect-picker-scroll")!;
    for (let top = 0; top < grid.scrollHeight; top += 600) { grid.scrollTop = top; await delay(60); }
    await delay(400);
    await stage(`scrolled-${cycle}`);
    root.render(null);
    await delay(800);
    await stage(`released-${cycle}`);
  }
  const builtins = Object.entries(builtInEffectPreviews).map(([id, preview]) => ({ id, label: id, detail: id, thumbnailClass: id, preview }));
  for (let cycle = 0; cycle < 3; cycle++) {
    root.render(<EffectPicker open themes={builtins} theme="wave" reduceMotion={false} language="zh-CN"
      onSelect={() => undefined} onClose={() => undefined} />);
    await delay(1500);
    const videos = [...document.querySelectorAll("video")];
    if (!videos.length || videos.length > 2 || videos.some(video => !video.muted || video.paused || video.currentTime <= 0)) throw Error("Animated preview decoder budget/playback failed");
    await stage(`animated-${cycle}`);
    root.render(null);
    await delay(500);
    await stage(`animated-released-${cycle}`);
  }
  await stage("complete");
}
run().catch(async error => { report.errors.push(String(error)); await stage("failed"); })
  .finally(() => setTimeout(() => getCurrentWindow().close(), 2000));
