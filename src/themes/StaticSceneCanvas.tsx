import { useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import type { PreparedSceneWallpaper } from "../lib/visualLibrary";
import { sceneCacheFileUrl } from "../lib/visualLibrary";
import { parseSceneIr } from "../lib/scene/sceneIr";
import { SceneRuntime } from "../lib/scene/sceneRuntime";
import { SceneAudioBridge } from "../lib/scene/sceneAudioBridge";
import { SCENE_AUDIO_INTENSITY_SCALE } from "../types";
import type { AnalysisFrame, SceneAudioIntensity } from "../types";
import type { SceneScriptMediaSnapshot } from "../lib/scene/sceneScriptCompatibility";
import type { SceneScriptCoverageReport, SceneScriptRuntimeHealthReport } from "../lib/scene/sceneScriptCore";
import SceneScriptInspector from "./SceneScriptInspector";

type Props = {
  scene: PreparedSceneWallpaper;
  analysisRef: RefObject<AnalysisFrame>;
  playing: boolean;
  audioIntensity: SceneAudioIntensity;
  media: SceneScriptMediaSnapshot;
  onReady: (renderedNodes: number) => void;
  onFailure: (message: string) => void;
};

export default function StaticSceneCanvas({ scene, analysisRef, playing, audioIntensity, media, onReady, onFailure }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const runtimeRef = useRef<SceneRuntime | null>(null);
  const audioBridgeRef = useRef<SceneAudioBridge | null>(null);
  const [debug, setDebug] = useState(false);
  const [summary, setSummary] = useState("");
  const [scriptInspector, setScriptInspector] = useState<{ coverage: SceneScriptCoverageReport; health: SceneScriptRuntimeHealthReport } | null>(null);
  const [propertyState, setPropertyState] = useState<{ cacheKey: string; values: Record<string, unknown> }>(() => ({ cacheKey: scene.cacheKey, values: {} }));
  const propertyOverrides = propertyState.cacheKey === scene.cacheKey ? propertyState.values : {};
  const effectiveProjectProperties = useMemo(() => Object.fromEntries(
    Object.entries(scene.projectProperties ?? {}).flatMap(([name, definition]) => {
      if (!definition || typeof definition !== "object") return [];
      return [[name, {
        ...definition,
        value: Object.prototype.hasOwnProperty.call(propertyOverrides, name) ? propertyOverrides[name] : definition.value,
      }]];
    }),
  ), [propertyOverrides, scene.projectProperties]);
  const booleanProperties = useMemo(() => Object.entries(effectiveProjectProperties)
    .filter(([, definition]) => definition.type === "bool" && typeof definition.value === "boolean")
    .sort(([, left], [, right]) => (left.order ?? left.index ?? 0) - (right.order ?? right.index ?? 0)), [effectiveProjectProperties]);
  const effectiveUserPropertyValues = useMemo(() => Object.fromEntries(Object.entries(effectiveProjectProperties).map(([name, definition]) => [name, definition.value])), [effectiveProjectProperties]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !scene.scene) {
      onFailure("scene.json 未进入运行时");
      return;
    }
    const runtime = new SceneRuntime(canvas, { enableParticles: true });
    setScriptInspector(null);
    const audioBridge = new SceneAudioBridge();
    audioBridgeRef.current = audioBridge;
    runtime.setAudioIntensity(SCENE_AUDIO_INTENSITY_SCALE[audioIntensity]);
    runtime.setAudioProvider((deltaSeconds) => audioBridge.update(analysisRef.current, deltaSeconds, true));
    runtime.setMediaSnapshot(media);
    runtime.setPlaying(playing);
    runtimeRef.current = runtime;
    const ir = parseSceneIr(scene.scene, scene.manifest, scene.particlePresets, effectiveProjectProperties);
    const artifacts = new Map<string, { id: string; url: string; channelUrl?: string; colorSpace: string }>();
    for (const asset of scene.manifest.assets) {
      if (!asset.texture) {
        if (/\.(?:mp3|ogg|wav|m4a|aac|flac|mdl)$/i.test(asset.path)) {
          const url = sceneCacheFileUrl(scene.rootDir, asset.path);
          if (url) artifacts.set(asset.path.toLocaleLowerCase(), { id: asset.path, url, colorSpace: "linear" });
        }
        continue;
      }
      const display = asset.debugPreviews.find((path) => /(?:display\.png|embedded\.(?:png|jpe?g|gif))$/i.test(path));
      if (!display) continue;
      const url = sceneCacheFileUrl(scene.rootDir, display);
      const rawR = asset.debugPreviews.find((path) => /(?:^|[\\/])r\.png$/i.test(path));
      const channelUrl = rawR ? sceneCacheFileUrl(scene.rootDir, rawR) : undefined;
      if (url) artifacts.set(asset.path.toLocaleLowerCase(), { id: asset.path, url, channelUrl, colorSpace: asset.texture.colorSpace });
    }
    for (const node of ir.nodes) {
      if (node.kind !== "image" || !node.rasterText?.fontPath) continue;
      const fontUrl = sceneCacheFileUrl(scene.rootDir, node.rasterText.fontPath);
      if (fontUrl) artifacts.set(node.rasterText.fontPath.toLocaleLowerCase(), { id: node.rasterText.fontPath, url: fontUrl, colorSpace: "linear" });
    }
    let disposed = false;
    void runtime.load(ir, artifacts).then((result) => {
      if (disposed) return;
      setScriptInspector({ coverage: result.scriptCoverage, health: result.scriptHealth });
      const scriptSummary = result.scriptCoverage.inventoryBindings > 0
        ? ` · 脚本 ${result.scriptCoverage.mappedBindings}/${result.scriptCoverage.inventoryBindings}`
        : "";
      if (result.renderedNodes === 0) {
        onFailure("没有可渲染的静态图片图层");
        return;
      }
      if (!result.hasPrimaryLayer) {
        if (result.overlayOnly) {
          setSummary(`预览回退 · ${result.renderedParticleNodes} 粒子效果${scriptSummary} · ${result.diagnostics.length} 项诊断`);
          onReady(result.renderedParticleNodes);
          return;
        }
        runtime.setPlaying(false);
        const primaryFailure = result.diagnostics.find((diagnostic) => diagnostic.code.startsWith("Primary"));
        onFailure(primaryFailure?.message ?? "关键背景层不可渲染，已保持完整预览回退");
        return;
      }
      requestAnimationFrame(() => {
        if (disposed) return;
        if (!runtime.hasUsableContext()) {
          runtime.setPlaying(false);
          onFailure("WebGL 上下文不可用，已保持 Scene 预览图回退");
          return;
        }
        setSummary(`${result.renderedImageNodes} 图片 · ${result.renderedParticleNodes} 粒子层${scriptSummary} · ${result.diagnostics.length} 项节点诊断`);
        onReady(result.renderedNodes);
      });
    }).catch((error: unknown) => {
      if (!disposed) onFailure(error instanceof Error ? error.message : String(error));
    });
    const observer = new ResizeObserver(([entry]) => {
      if (entry) runtime.resize(entry.contentRect.width, entry.contentRect.height);
    });
    const healthTimer = import.meta.env.DEV ? window.setInterval(() => {
      if (disposed) return;
      setScriptInspector((current) => current ? { ...current, health: runtime.getSceneScriptHealth() } : current);
    }, 750) : undefined;
    observer.observe(canvas);
    return () => {
      disposed = true;
      if (healthTimer !== undefined) window.clearInterval(healthTimer);
      observer.disconnect();
      runtime.dispose();
      runtimeRef.current = null;
      audioBridgeRef.current = null;
    };
  }, [analysisRef, effectiveProjectProperties, onFailure, onReady, scene]);

  useEffect(() => runtimeRef.current?.setDebug(debug), [debug]);
  useEffect(() => {
    if (!playing) audioBridgeRef.current?.reset();
    runtimeRef.current?.setPlaying(playing);
  }, [playing]);
  useEffect(() => {
    if (audioIntensity === "off") audioBridgeRef.current?.reset();
    runtimeRef.current?.setAudioIntensity(SCENE_AUDIO_INTENSITY_SCALE[audioIntensity]);
  }, [audioIntensity]);
  useEffect(() => runtimeRef.current?.setMediaSnapshot(media), [media]);
  useEffect(() => runtimeRef.current?.setUserPropertyValues(effectiveUserPropertyValues), [effectiveUserPropertyValues]);

  return <div className="static-scene-runtime">
    <canvas ref={canvasRef} className="external-visual-media static-scene-canvas" aria-label="Static Scene Runtime" />
    {import.meta.env.DEV && <div className="scene-dev-tools">
      <button type="button" onClick={() => setDebug((value) => !value)}>{debug ? "关闭节点边框" : "显示节点边框"} · {summary || "加载中"}</button>
      {booleanProperties.map(([name, definition]) => <button key={name} type="button" onClick={() => setPropertyState((current) => ({
        cacheKey: scene.cacheKey,
        values: { ...(current.cacheKey === scene.cacheKey ? current.values : {}), [name]: !definition.value },
      }))}>
        {definition.text ?? name}：{definition.value ? "开" : "关"}
      </button>)}
    </div>}
    {import.meta.env.DEV && scriptInspector && <SceneScriptInspector
      source={scene.cacheKey}
      coverage={scriptInspector.coverage}
      health={scriptInspector.health}
    />}
  </div>;
}
