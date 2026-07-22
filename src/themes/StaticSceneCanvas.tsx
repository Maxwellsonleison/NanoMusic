import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { PreparedSceneWallpaper } from "../lib/visualLibrary";
import { sceneCacheFileUrl } from "../lib/visualLibrary";
import { parseSceneIr } from "../lib/scene/sceneIr";
import { SceneRuntime } from "../lib/scene/sceneRuntime";
import { SceneAudioBridge } from "../lib/scene/sceneAudioBridge";
import { SCENE_AUDIO_INTENSITY_SCALE } from "../types";
import type { AnalysisFrame, SceneAudioIntensity } from "../types";

type Props = {
  scene: PreparedSceneWallpaper;
  analysisRef: RefObject<AnalysisFrame>;
  playing: boolean;
  audioIntensity: SceneAudioIntensity;
  onReady: (renderedNodes: number) => void;
  onFailure: (message: string) => void;
};

export default function StaticSceneCanvas({ scene, analysisRef, playing, audioIntensity, onReady, onFailure }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const runtimeRef = useRef<SceneRuntime | null>(null);
  const audioBridgeRef = useRef<SceneAudioBridge | null>(null);
  const [debug, setDebug] = useState(false);
  const [summary, setSummary] = useState("");

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !scene.scene) {
      onFailure("scene.json 未进入运行时");
      return;
    }
    const runtime = new SceneRuntime(canvas);
    const audioBridge = new SceneAudioBridge();
    audioBridgeRef.current = audioBridge;
    runtime.setAudioIntensity(SCENE_AUDIO_INTENSITY_SCALE[audioIntensity]);
    runtime.setAudioProvider((deltaSeconds) => audioBridge.update(analysisRef.current, deltaSeconds, true));
    runtime.setPlaying(playing);
    runtimeRef.current = runtime;
    const ir = parseSceneIr(scene.scene, scene.manifest, scene.particlePresets);
    const artifacts = new Map<string, { id: string; url: string; colorSpace: string }>();
    for (const asset of scene.manifest.assets) {
      if (!asset.texture) continue;
      const display = asset.debugPreviews.find((path) => /(?:display\.png|embedded\.(?:png|jpe?g|gif))$/i.test(path));
      if (!display) continue;
      const url = sceneCacheFileUrl(scene.rootDir, display);
      if (url) artifacts.set(asset.path.toLocaleLowerCase(), { id: asset.path, url, colorSpace: asset.texture.colorSpace });
    }
    let disposed = false;
    void runtime.load(ir, artifacts).then((result) => {
      if (disposed) return;
      if (result.renderedNodes === 0) {
        onFailure("没有可渲染的静态图片图层");
        return;
      }
      if (!result.hasPrimaryLayer) {
        if (result.overlayOnly) {
          setSummary(`预览回退 · ${result.renderedParticleNodes} 粒子效果 · ${result.diagnostics.length} 项诊断`);
          onReady(result.renderedParticleNodes);
          return;
        }
        runtime.setPlaying(false);
        onFailure("关键背景层需要 Composition Shader，已保持完整预览回退");
        return;
      }
      setSummary(`${result.renderedImageNodes} 图片 · ${result.renderedParticleNodes} 粒子 · ${result.diagnostics.length} 项节点诊断`);
      onReady(result.renderedNodes);
    }).catch((error: unknown) => {
      if (!disposed) onFailure(error instanceof Error ? error.message : String(error));
    });
    const observer = new ResizeObserver(([entry]) => {
      if (entry) runtime.resize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(canvas);
    return () => {
      disposed = true;
      observer.disconnect();
      runtime.dispose();
      runtimeRef.current = null;
      audioBridgeRef.current = null;
    };
  }, [analysisRef, onFailure, onReady, scene]);

  useEffect(() => runtimeRef.current?.setDebug(debug), [debug]);
  useEffect(() => {
    if (!playing) audioBridgeRef.current?.reset();
    runtimeRef.current?.setPlaying(playing);
  }, [playing]);
  useEffect(() => {
    if (audioIntensity === "off") audioBridgeRef.current?.reset();
    runtimeRef.current?.setAudioIntensity(SCENE_AUDIO_INTENSITY_SCALE[audioIntensity]);
  }, [audioIntensity]);

  return <div className="static-scene-runtime">
    <canvas ref={canvasRef} className="external-visual-media static-scene-canvas" aria-label="Static Scene Runtime" />
    {import.meta.env.DEV && <button type="button" className="scene-debug-toggle" onClick={() => setDebug((value) => !value)}>{debug ? "关闭节点边框" : "显示节点边框"} · {summary || "加载中"}</button>}
  </div>;
}
