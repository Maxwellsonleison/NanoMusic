import { useEffect, useState, useSyncExternalStore } from "react";
import { prepareSceneWallpaper, type ExternalVisualResource, type PreparedSceneWallpaper } from "../lib/visualLibrary";
import { SCENE_DIAGNOSTICS_ENABLED } from "../lib/scene/sceneDiagnostics";
import { sceneProjectPreferences, scenePropertyLabel } from "../lib/scene/sceneProjectPreferences";

const defaultProperties: ReturnType<typeof sceneProjectPreferences.snapshot> = { values: {}, loaded: true };

export function useSceneProjectPreferences(cacheKey: string) {
  const snapshot = useSyncExternalStore(
    listener => SCENE_DIAGNOSTICS_ENABLED ? sceneProjectPreferences.subscribe(cacheKey, listener) : () => {},
    () => SCENE_DIAGNOSTICS_ENABLED ? sceneProjectPreferences.snapshot(cacheKey) : defaultProperties,
    () => SCENE_DIAGNOSTICS_ENABLED ? sceneProjectPreferences.snapshot(cacheKey) : defaultProperties,
  );
  useEffect(() => { if (SCENE_DIAGNOSTICS_ENABLED) void sceneProjectPreferences.load(cacheKey); }, [cacheKey]);
  return snapshot;
}

function ScenePropertyFields({ scene, language }: { scene: PreparedSceneWallpaper; language: string }) {
  const state = useSceneProjectPreferences(scene.cacheKey);
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  const properties = Object.entries(scene.projectProperties ?? {})
    .filter(([, definition]) => definition.type === "bool" || (definition.type === "combo" && definition.options?.length))
    .sort(([, left], [, right]) => (left.order ?? left.index ?? 0) - (right.order ?? right.index ?? 0));
  return <section className="settings-group"><h2>{text("Scene 项目属性", "Scene Project Properties")}</h2>
    <p className="settings-note">{text("此场景的属性会自动保存，切换页面或重新启动后继续生效。", "Properties are saved for this scene and retained across pages and restarts.")}</p>
    {state.error && <p role="alert">{state.error}</p>}
    {!state.loaded ? <p role="status">{text("正在读取场景设置…", "Loading scene settings…")}</p> : properties.length ? <details className="scene-project-properties">
      <summary>{text(`调整项目属性（${properties.length} 项）`, `Adjust Project Properties (${properties.length})`)}</summary>
      {properties.map(([name, definition]) => {
        const value = Object.hasOwn(state.values, name) ? state.values[name] : definition.value;
        return <label className="setting-row" key={name}><span><strong>{scenePropertyLabel(definition.text ?? name)}</strong></span>
          {definition.type === "bool" ? <input type="checkbox" checked={Boolean(value)} onChange={event => sceneProjectPreferences.update(scene.cacheKey, name, event.target.checked)} />
            : <select value={String(value ?? "")} onChange={event => {
              const option = definition.options?.find(option => String(option.value) === event.target.value);
              if (option) {
                const value = option.value;
                sceneProjectPreferences.update(scene.cacheKey, name,
                  typeof value === "number" || typeof value === "boolean" ? value : String(value));
              }
            }}>{definition.options?.map(option => <option key={String(option.value)} value={String(option.value)}>{scenePropertyLabel(option.label ?? option.value).replace(/\n/g, " ")}</option>)}</select>}
        </label>;
      })}
      <button className="secondary-button" onClick={() => sceneProjectPreferences.reset(scene.cacheKey)}>{text("恢复项目默认值", "Restore Project Defaults")}</button>
    </details> : <p>{text("此 Scene 没有可调整的项目属性。", "This scene has no adjustable project properties.")}</p>}
  </section>;
}

export default function SceneProjectSettings({ resource, language }: { resource?: ExternalVisualResource; language: string }) {
  const [prepared, setPrepared] = useState<{ id: string; scene: PreparedSceneWallpaper }>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!SCENE_DIAGNOSTICS_ENABLED || resource?.kind !== "scene") return;
    let disposed = false;
    setError("");
    void prepareSceneWallpaper(resource.projectDirectory).then(scene => {
      if (!disposed) setPrepared({ id: resource.id, scene });
    }).catch(error => { if (!disposed) setError(String(error)); });
    return () => { disposed = true; };
  }, [resource?.id, resource?.projectDirectory, resource?.kind]);
  if (!SCENE_DIAGNOSTICS_ENABLED || resource?.kind !== "scene") return null;
  if (error) return <p role="alert">{error}</p>;
  return prepared?.id === resource.id ? <ScenePropertyFields key={prepared.scene.cacheKey} scene={prepared.scene} language={language} />
    : <p role="status">{language === "en" ? "Preparing scene properties…" : "正在读取 Scene 项目属性…"}</p>;
}
