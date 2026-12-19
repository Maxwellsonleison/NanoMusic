import { selectHostLayers } from "../../src/dev/hostFixture";
import { captureRelease, hostLayers, matchesLayers } from "../../src/dev/hostLayerProbe";
import { themeManager } from "../../src/extensions/manager/themeManager";

// Each checkpoint also waits for fresh background frames and advancing audio.
export async function exerciseHostLayers(verify: (name: string, ready: () => boolean) => Promise<void>) {
  const selection = JSON.stringify(themeManager.selection);
  const evidence: Record<string, unknown>[] = [];
  async function sample(name: string, effect: boolean, lyrics: boolean, skin: boolean) {
    await verify(name, () => {
      const text = document.querySelector(lyrics ? '[data-plugin-lyrics] [data-current="true"]' : ".lyric-gather");
      return matchesLayers(hostLayers(), effect, lyrics)
        && !!text?.textContent?.includes("Renderer continuity")
        && document.querySelectorAll(".lyric-gather").length === Number(!lyrics)
        && !!document.querySelector('[data-theme-control="pause"]') === skin
        && !!document.querySelector("[data-plugin-controls-active]") === skin;
    }).catch(error => {
      throw Error(String(error) + " " + JSON.stringify({
        ...hostLayers(), hostLyrics: document.querySelectorAll(".lyric-gather").length,
        controls: document.querySelectorAll("[data-theme-control]").length,
      }));
    });
    if (themeManager.snapshot.state.packages.length || JSON.stringify(themeManager.selection) !== selection)
      throw Error("Host presentation changed repository state");
    evidence.push({ name, ...hostLayers(), skin, hostLyrics: !lyrics });
  }

  await sample("wave", false, false, false);
  selectHostLayers(["skin", "effect", "lyrics"]);
  await sample("combined", true, true, true);
  const canvas = document.querySelector<HTMLCanvasElement>("[data-plugin-effect] canvas")!;
  const lyricLayer = document.querySelector("[data-plugin-lyrics]");
  canvas.dispatchEvent(new Event("contextlost"));
  await sample("effect-failed", false, true, true);
  if (canvas.isConnected || canvas.width || canvas.height || document.querySelector("[data-plugin-lyrics]") !== lyricLayer)
    throw Error("Failed effect retained a buffer or remounted lyrics");
  selectHostLayers(["skin", "effect", "lyrics"]);
  await sample("retry", true, true, true);
  selectHostLayers(["effect"]);
  await sample("lyrics-returned", true, false, false);
  if (lyricLayer?.isConnected) throw Error("Lyric layer not retired");
  const released = captureRelease();
  selectHostLayers([]);
  await sample("released", false, false, false);
  released();
  return evidence;
}
