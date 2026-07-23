import { useMemo, useState } from "react";
import type { PreparedSceneWallpaper } from "../lib/visualLibrary";
import { sceneCacheFileUrl } from "../lib/visualLibrary";

type Props = { scene: PreparedSceneWallpaper };

function formatName(format: unknown) {
  if (typeof format === "string") return format;
  return JSON.stringify(format);
}

function previewName(path: string) {
  const name = path.split(/[\\/]/).at(-1) ?? path;
  if (name.startsWith("embedded.")) return "Embedded 原图";
  if (name === "display.png") return "显示转换";
  if (name === "r.png") return "R 通道";
  if (name === "g.png") return "G 通道";
  return name;
}

export default function TextureInspector({ scene }: Props) {
  const textures = useMemo(() => scene.manifest.assets.filter((asset) => asset.texture), [scene.manifest.assets]);
  const [selectedPath, setSelectedPath] = useState(textures[0]?.path ?? "");
  const [open, setOpen] = useState(false);
  const [flipY, setFlipY] = useState(false);
  const [colorSpace, setColorSpace] = useState<"srgb" | "linear">("srgb");
  const selected = textures.find((asset) => asset.path === selectedPath) ?? textures[0];
  const relatedMaterials = useMemo(() => selected
    ? scene.manifest.dependencies.materials.filter((material) => material.textures.some((texture) => texture.path.toLocaleLowerCase() === selected.path.toLocaleLowerCase()))
    : [], [scene.manifest.dependencies.materials, selected]);
  const diagnostics = selected
    ? scene.compatibility.warnings.filter((warning) => warning.message.includes(selected.path))
    : [];

  return <div className={`texture-inspector ${open ? "is-open" : ""}`}>
    <button className="texture-inspector-toggle" type="button" onClick={() => setOpen((value) => !value)}>
      {open ? "关闭纹理检查器" : `纹理检查器 (${textures.length})`}
    </button>
    {open && <section className="texture-inspector-panel" aria-label="Texture Inspector">
      <header>
        <strong>Texture Inspector</strong>
        <small>schema {scene.manifest.decoderSchemaVersion} · {scene.manifest.conversionProfile}</small>
      </header>
      {selected ? <>
        <select value={selected.path} onChange={(event) => setSelectedPath(event.target.value)} aria-label="选择 TEX">
          {textures.map((texture) => <option key={texture.path} value={texture.path}>{texture.path}</option>)}
        </select>
        <div className="texture-inspector-facts">
          <span>格式：{formatName(selected.texture?.format)}</span>
          <span>logical：{selected.texture?.width} × {selected.texture?.height}</span>
          <span>storage：{selected.texture?.storageWidth} × {selected.texture?.storageHeight}</span>
          <span>mip：{selected.texture?.mipLevel} / {selected.texture?.mipmapCount ?? 1}</span>
          <span>payload：{selected.texture?.payloadSize.toLocaleString()} bytes</span>
          <span>layout：{selected.texture?.channelLayout}</span>
          <span>颜色：{selected.texture?.colorSpace}</span>
          <span>Alpha：{selected.texture?.alphaMode}</span>
          <span>原点：{selected.texture?.origin}</span>
          <span>LZ4：{selected.texture?.lz4Compressed ? "是" : "否"}</span>
          {selected.texture?.animation && <>
            <span>动画：{selected.texture.animation.version}</span>
            <span>帧：{selected.texture.animation.frames.length} · {selected.texture.animation.totalDuration.toFixed(3)}s</span>
            <span>帧尺寸：{selected.texture.animation.frameWidth} × {selected.texture.animation.frameHeight}</span>
            <span>帧时长：{Math.min(...selected.texture.animation.frames.map((frame) => frame.duration)).toFixed(3)}–{Math.max(...selected.texture.animation.frames.map((frame) => frame.duration)).toFixed(3)}s</span>
          </>}
        </div>
        <div className="texture-inspector-controls">
          <label><input type="checkbox" checked={flipY} onChange={(event) => setFlipY(event.target.checked)} /> Y Flip</label>
          <label>解释为 <select value={colorSpace} onChange={(event) => setColorSpace(event.target.value as "srgb" | "linear")}><option value="srgb">sRGB</option><option value="linear">Linear</option></select></label>
        </div>
        <div className={`texture-inspector-previews color-${colorSpace}`}>
          {selected.debugPreviews.map((preview) => <figure key={preview}>
            <img src={sceneCacheFileUrl(scene.rootDir, preview)} style={{ transform: flipY ? "scaleY(-1)" : undefined }} alt={previewName(preview)} />
            <figcaption>{previewName(preview)}</figcaption>
          </figure>)}
        </div>
        <div className="texture-inspector-dependencies">
          <strong>依赖关系</strong>
          {relatedMaterials.length ? relatedMaterials.map((material) => <div key={material.path}>
            <div>{material.path}</div>
            <small>{material.textures.filter((texture) => texture.path.toLocaleLowerCase() === selected.path.toLocaleLowerCase()).map((texture) => texture.slot).join(", ")}</small>
            {material.shaders.map((shader) => <div className="texture-inspector-shader" key={`${material.path}-${shader.path}`}>{shader.path} · {shader.source} · {shader.role}</div>)}
          </div>) : <small>未发现 material 引用</small>}
        </div>
        <div className="texture-inspector-diagnostics">
          <strong>解码诊断</strong>
          {selected.texture?.animationDiagnostic && <div>TEXS：{selected.texture.animationDiagnostic}</div>}
          {diagnostics.map((diagnostic) => <div key={`${diagnostic.code}-${diagnostic.message}`}>{diagnostic.code}：{diagnostic.message}</div>)}
          {!selected.texture?.animationDiagnostic && diagnostics.length === 0 && <small>无</small>}
        </div>
      </> : <p>清单中没有 TEX。</p>}
    </section>}
  </div>;
}
