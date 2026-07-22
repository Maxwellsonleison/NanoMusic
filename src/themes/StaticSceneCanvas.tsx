import { useEffect, useRef, useState } from "react";
import type { PreparedSceneWallpaper } from "../lib/visualLibrary";
import { sceneCacheFileUrl } from "../lib/visualLibrary";
import { parseSceneIr } from "../lib/scene/sceneIr";
import { SceneRuntime } from "../lib/scene/sceneRuntime";

type Props = {
  scene: PreparedSceneWallpaper;
  onReady: (renderedNodes: number) => void;
  onFailure: (message: string) => void;
};

export default function StaticSceneCanvas({ scene, onReady, onFailure }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const runtimeRef = useRef<SceneRuntime | null>(null);
  const [debug, setDebug] = useState(false);
  const [summary, setSummary] = useState("");

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !scene.scene) {
      onFailure("scene.json 未进入运行时");
      return;
    }
    const runtime = new SceneRuntime(canvas);
    runtimeRef.current = runtime;
    const ir = parseSceneIr(scene.scene, scene.manifest);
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
      setSummary(`${result.renderedNodes} 层 · ${result.diagnostics.length} 项节点诊断`);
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
    };
  }, [onFailure, onReady, scene]);

  useEffect(() => runtimeRef.current?.setDebug(debug), [debug]);

  return <div className="static-scene-runtime">
    <canvas ref={canvasRef} className="external-visual-media static-scene-canvas" aria-label="Static Scene Runtime" />
    {import.meta.env.DEV && <button type="button" className="scene-debug-toggle" onClick={() => setDebug((value) => !value)}>{debug ? "关闭节点边框" : "显示节点边框"} · {summary || "加载中"}</button>}
  </div>;
}
