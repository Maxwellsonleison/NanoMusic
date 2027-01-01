import { useSceneProjectPreferences } from "./SceneProjectSettings";
import { captureSceneDiagnosticHooks } from "../lib/scene/sceneDiagnosticHooks";
import { useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { PreparedSceneWallpaper } from "../lib/visualLibrary";
import { sceneCacheFileUrl } from "../lib/visualLibrary";
import { parseSceneIr } from "../lib/scene/sceneIr";
import { preferredSceneRenderBackend, SceneRuntime } from "../lib/scene/sceneRuntime";
import type { TextureArtifact } from "../lib/scene/sceneRuntime";
import { SceneAudioBridge } from "../lib/scene/sceneAudioBridge";
import { SCENE_AUDIO_INTENSITY_SCALE } from "../types";
import type { AnalysisFrame, SceneAudioIntensity } from "../types";
import type { SceneScriptMediaSnapshot } from "../lib/scene/sceneScriptCompatibility";
import type { SceneScriptCoverageReport, SceneScriptRuntimeHealthReport } from "../lib/scene/sceneScriptCore";
import SceneScriptInspector from "./SceneScriptInspector";
import ScenePassInspector from "./ScenePassInspector";
import { compileRenderGraph } from "../lib/scene/sceneRenderGraph";
import { readNativeMaterialShaderWitnesses } from "../lib/scene/sceneNativeMaterialWitness";
import { isScenePackageFontPath } from "../lib/scene/sceneScriptCompatibility";
import { SCENE_DIAGNOSTICS_ENABLED } from "../lib/scene/sceneDiagnostics";
import { runtimePlatform } from "../lib/platform";

const traceNodeIds = new Set(String(import.meta.env.VITE_NANOMUSIC_SCENE_TRACE_NODES ?? "").split(",").filter(Boolean));

type Props = {
  scene: PreparedSceneWallpaper;
  analysisRef: RefObject<AnalysisFrame>;
  playing: boolean;
  macMediaCompatibility?: boolean;
  mobileMediaCompatibility?: boolean;
  audioIntensity: SceneAudioIntensity;
  media: SceneScriptMediaSnapshot;
  mediaArtworkUrl?: string;
  onReady: (renderedNodes: number, loadedModels?: number) => void;
  onFailure: (message: string) => void;
};

export default function StaticSceneCanvas({ scene, analysisRef, playing, macMediaCompatibility = false, mobileMediaCompatibility = false, audioIntensity, media, mediaArtworkUrl, onReady, onFailure }: Props) {
  const isWindows = runtimePlatform() === "windows";
  const enableModels3D = mobileMediaCompatibility || isWindows;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const runtimeRef = useRef<SceneRuntime | null>(null);
  const audioBridgeRef = useRef<SceneAudioBridge | null>(null);
  const musicPlayingRef = useRef(playing);
  musicPlayingRef.current = playing;
  const [debug, setDebug] = useState(false);
  const [summary, setSummary] = useState("");
  const [scriptInspector, setScriptInspector] = useState<{ coverage: SceneScriptCoverageReport; health: SceneScriptRuntimeHealthReport } | null>(null);
  const [passRuntime, setPassRuntime] = useState<{ executionPaths: { graphExecutor: number; legacyRuntime: number; isolated: number; preview: number }; diagnostics: import("../lib/scene/sceneIr").SceneDiagnostic[] } | null>(null);
  const { values: propertyOverrides, loaded: propertiesReady } = useSceneProjectPreferences(scene.cacheKey);
  const effectiveProjectProperties = useMemo(() => Object.fromEntries(
    Object.entries(scene.projectProperties ?? {}).flatMap(([name, definition]) => {
      if (!definition || typeof definition !== "object") return [];
      return [[name, {
        ...definition,
        value: Object.prototype.hasOwnProperty.call(propertyOverrides, name) ? propertyOverrides[name] : definition.value,
      }]];
    }),
  ), [propertyOverrides, scene.projectProperties]);
  const effectiveUserPropertyValues = useMemo(() => Object.fromEntries(Object.entries(effectiveProjectProperties).map(([name, definition]) => [name, definition.value])), [effectiveProjectProperties]);
  const ir = useMemo(() => scene.scene ? parseSceneIr(
    scene.scene, scene.manifest, scene.particlePresets, effectiveProjectProperties, { desktopParticleBindings: macMediaCompatibility || isWindows, standaloneModels: enableModels3D },
  ) : undefined, [effectiveProjectProperties, scene.manifest, scene.particlePresets, scene.scene, macMediaCompatibility, isWindows, enableModels3D]);
  const renderGraph = useMemo(() => ir ? compileRenderGraph(ir, scene.manifest, {
    mediaTextures: macMediaCompatibility || isWindows,
    // A hidden mask may still feed a visible layer through a virtual sampler.
    hiddenCompositionProducers: macMediaCompatibility || mobileMediaCompatibility || isWindows,
    identityProjectCopies: macMediaCompatibility, logicalLayerAliases: macMediaCompatibility,
    // Android candidate, with an explicit same-APK diagnostic control.
    // Desktop compilation remains on its original ordering and allocations.
    captureTargetPairs: mobileMediaCompatibility && (!SCENE_DIAGNOSTICS_ENABLED || (globalThis as Record<string, unknown>).__nmMobileCapturePairs !== false),
    baseTargetPairs: mobileMediaCompatibility && (!SCENE_DIAGNOSTICS_ENABLED || (globalThis as Record<string, unknown>).__nmMobileBasePairs !== false),
    deferIndependentBases: mobileMediaCompatibility && (!SCENE_DIAGNOSTICS_ENABLED || (globalThis as Record<string, unknown>).__nmMobileDeferredBases !== false),
  }) : undefined, [ir, scene.manifest, macMediaCompatibility, mobileMediaCompatibility, isWindows]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!propertiesReady) return;
    if (!canvas || !ir || !renderGraph) {
      onFailure("scene.json 未进入运行时");
      return;
    }
    // The unified resource graph is the production path. Keep the legacy
    // renderer reachable only as an explicit diagnostic override; defaulting
    // to it made live playback diverge from the graph acceptance captures and
    // hid custom audio shaders behind opaque fallback layers.
    const preferredBackend = preferredSceneRenderBackend(
      SCENE_DIAGNOSTICS_ENABLED ? globalThis.localStorage?.getItem("nanomusic.scene-render-backend") : undefined,
    );
    const runtime = new SceneRuntime(canvas, {
      macMediaCompatibility: macMediaCompatibility,
      mobileMediaCompatibility: mobileMediaCompatibility,
      enableModels3D,
      onModelFailure: onFailure,
      modelShaderUrls: path => (scene.assetRoots ?? []).filter(root => root.available).map(root => sceneCacheFileUrl(root.path, path)).filter((url): url is string => Boolean(url)),
      enableParticles: true,
      renderBackend: preferredBackend,
      nativeMaterialShaderWitnesses: SCENE_DIAGNOSTICS_ENABLED ? readNativeMaterialShaderWitnesses() : undefined,
    });
    let releaseDiagnosticHooks: (() => void) | undefined;
    if (SCENE_DIAGNOSTICS_ENABLED) {
      (window as unknown as Record<string, unknown>).__nanomusicSetRenderBackend = (id: string) => {
        const accepted = runtime.setRenderBackend(id === "resource-graph" ? "resource-graph" : "legacy-node-pipeline");
        console.info(`[scene] render backend -> ${runtime.renderBackend} (requested ${id}, accepted: ${accepted})`);
        return runtime.renderBackend;
      };
      (window as unknown as Record<string, unknown>).__nanomusicSetPuppetPlaybackMode = (mode: string) => {
        const resolved = mode === "atlas-only" || mode === "pose-only" ? mode : "full";
        runtime.setPuppetPlaybackMode(resolved);
        console.info(`[scene] puppet playback -> ${runtime.puppetPlaybackModeSnapshot} (requested ${mode})`);
        return runtime.puppetPlaybackModeSnapshot;
      };
      (window as unknown as Record<string, unknown>).__nanomusicGraphBackendStatus = () => runtime.graphBackendStatus();
      (window as unknown as Record<string, unknown>).__nanomusicSceneFrameSnapshot = () => runtime.sceneFrameSnapshot;
      // Geometry-only, one-shot state witness for diagnosing parented Puppet
      // details (eyes, hair ornaments, etc.).  It performs no capture/readback
      // and is deliberately available regardless of the active backend.
      (window as unknown as Record<string, unknown>).__nanomusicSceneTrace = (modelsOnly = false) => modelsOnly ? runtime.getModelTraceSnapshot() : runtime.getTraceSnapshot();
      (window as unknown as Record<string, unknown>).__nanomusicRefreshModelProbes = () => runtime.requestModelProbes();
      (window as unknown as Record<string, unknown>).__nanomusicSetGraphPhysicalAliases = (enabled: boolean) => runtime.setGraphPhysicalAliases(enabled);
      (window as unknown as Record<string, unknown>).__nanomusicCompareGraphAliases = () => runtime.compareGraphAliases();
      (window as unknown as Record<string, unknown>).__nanomusicProfilePassCompletion = (iterations?: number, passIds?: readonly string[]) => runtime.profileMobilePassCompletion(iterations, passIds);
      (window as unknown as Record<string, unknown>).__nanomusicProfilePassSensitivity = (passIds: readonly string[], repeats?: number, iterations?: number) => runtime.profileMobilePassSensitivity(passIds, repeats, iterations);
      (window as unknown as Record<string, unknown>).__nanomusicSetMobileRenderOptimizations = (demand: boolean) => runtime.setMobileRenderOptimizations(demand);
      (window as unknown as Record<string, unknown>).__nanomusicSetMobileTargetResidency = (enabled: boolean) => runtime.setMobileTargetResidency(enabled);
      (window as unknown as Record<string, unknown>).__nanomusicBeginTargetWindow = () => runtime.beginMobileTargetWindow();
      (window as unknown as Record<string, unknown>).__nanomusicSetSceneUserProperties = (values: Readonly<Record<string, unknown>>) => runtime.patchUserPropertyValues(values);
      // Deterministic cursor input for native-vs-Nano camera-parallax forensics.
      // Calling without finite coordinates clears the injected test pointer.
      (window as unknown as Record<string, unknown>).__nanomusicSetScenePointerForTest = (x?: number, y?: number) => runtime.setPointerForTest(x, y);
      (window as unknown as Record<string, unknown>).__nanomusicSetGraphPassProfiling = (enabled: boolean) => {
        runtime.setGraphPassProfiling(Boolean(enabled));
        console.info(`[scene] graph pass profiling -> ${Boolean(enabled)}`);
        return Boolean(enabled);
      };
      // Compact 16×16 pass probes are opt-in: unlike full PNG dumps they retain
      // no image artifacts, but still reveal which pass first loses alpha or
      // turns a visible overlay black. Kept as a dev-console hook so normal
      // playback never performs synchronous readback.
      (window as unknown as Record<string, unknown>).__nanomusicSetGraphPassProbes = (enabled: boolean) => {
        runtime.setGraphPassProbeRecording(Boolean(enabled));
        console.info(`[scene] graph pass probes -> ${Boolean(enabled)}`);
        return Boolean(enabled);
      };
      /**
       * One-shot, node-filtered graph pass evidence for live diagnosis.  The
       * normal capture path intentionally keeps pass PNGs off, and a 16x16
       * probe is not adequate for a thin or perspective-warped overlay such as
       * an audio visualizer.  Limit the synchronous readback to explicitly
       * requested nodes, then immediately disable it again.
       */
      (window as unknown as Record<string, unknown>).__nanomusicDownloadGraphPassEvidence = (nodeIds: string | readonly string[], settleMs = 180) => {
        const selected = (Array.isArray(nodeIds) ? nodeIds : [nodeIds]).map(String).filter(Boolean);
        if (runtime.renderBackend !== "resource-graph") {
          throw new Error("请先切换到 resource-graph 后再抓取 graph pass 证据。");
        }
        if (selected.length === 0) throw new Error("请提供至少一个节点 id。");
        runtime.setGraphPassDumpRecording(true, undefined, selected);
        return new Promise<Array<{ resourceId: string; width: number; height: number }>>((resolve) => {
          window.setTimeout(() => {
            // `frameDumps` may contain targets written by the frame that was in
            // flight when diagnostic recording was enabled. Never turn that
            // implementation detail into a surprise all-scene download: this
            // helper is explicitly a selected-node witness.
            const evidence = runtime.dumpGraphPassTargets().filter((dump) => (
              selected.some((nodeId) => dump.resourceId.startsWith(`node:${nodeId}:`))
              // The base capture and effect results are the semantic boundaries
              // of a node. Copy/tint/opacity are ordinary alias stages here and
              // add noise without helping identify a capture or shader defect.
              && (dump.resourceId === `node:${dump.resourceId.split(":")[1]}:base`
                || /:effect:\d+:pass:\d+:\d+:result$/.test(dump.resourceId))
            ));
            // dumpGraphPassTargets intentionally reads frameDumps only while
            // recording is live.  Disabling first would instead inspect pooled
            // WebGL targets after later passes have reused them, fabricating
            // identical images for unrelated passes.
            runtime.setGraphPassDumpRecording(false);
            const exported: Array<{ resourceId: string; width: number; height: number }> = [];
            for (const dump of evidence) {
              const canvas = document.createElement("canvas");
              canvas.width = dump.width;
              canvas.height = dump.height;
              const context = canvas.getContext("2d");
              if (!context) continue;
              // WebGL readback is bottom-up while Canvas ImageData is top-down.
              const topDown = new Uint8ClampedArray(dump.pixels.length);
              const stride = dump.width * 4;
              for (let row = 0; row < dump.height; row += 1) {
                topDown.set(dump.pixels.subarray((dump.height - 1 - row) * stride, (dump.height - row) * stride), row * stride);
              }
              context.putImageData(new ImageData(topDown, dump.width, dump.height), 0, 0);
              const link = document.createElement("a");
              link.href = canvas.toDataURL("image/png");
              link.download = `graph-pass-${dump.resourceId.replace(/[^a-z0-9._-]+/gi, "_")}.png`;
              link.click();
              exported.push({ resourceId: dump.resourceId, width: dump.width, height: dump.height });
            }
            console.info("[scene] graph pass evidence exported", exported);
            resolve(exported);
          }, Math.max(32, Number.isFinite(settleMs) ? settleMs : 180));
        });
      };
      /**
       * Exports a deliberately narrow compositing witness for one graph layer:
       * the node-local base/effect outputs, scene accumulator immediately
       * before and after its final-composite pass, and the final scene target.
       * It distinguishes a missing draw from a later overwrite without enabling
       * a full-scene pass dump.
       */
      (window as unknown as Record<string, unknown>).__nanomusicDownloadGraphCompositeEvidence = (nodeId: string | number, settleMs = 180) => {
        if (runtime.renderBackend !== "resource-graph") {
          throw new Error("请先切换到 resource-graph 后再抓取 graph 合成证据。");
        }
        const selected = String(nodeId);
        const witness = runtime.graphCompositeWitness(selected);
        if (!witness) throw new Error(`未找到节点 ${selected} 的 final-composite pass。`);
        const exactResources = [witness.sceneInput, witness.sceneOutput, witness.presentScene]
          .filter((resourceId): resourceId is string => Boolean(resourceId))
          .map((resourceId) => `=${resourceId}`);
        runtime.setGraphPassDumpRecording(true, exactResources, [selected]);
        return new Promise<Array<{ resourceId: string; width: number; height: number }>>((resolve) => {
          window.setTimeout(() => {
            const wanted = new Set([
              ...[witness.sceneInput, witness.sceneOutput, witness.presentScene].filter((resourceId): resourceId is string => Boolean(resourceId)),
            ]);
            const evidence = runtime.dumpGraphPassTargets().filter((dump) => (
              wanted.has(dump.resourceId)
              || (dump.resourceId.startsWith(`node:${selected}:`)
                && (dump.resourceId === `node:${selected}:base`
                  || /:effect:\d+:pass:\d+:\d+:result$/.test(dump.resourceId)))
            ));
            runtime.setGraphPassDumpRecording(false);
            const exported: Array<{ resourceId: string; width: number; height: number }> = [];
            for (const dump of evidence) {
              const canvas = document.createElement("canvas");
              canvas.width = dump.width;
              canvas.height = dump.height;
              const context = canvas.getContext("2d");
              if (!context) continue;
              const topDown = new Uint8ClampedArray(dump.pixels.length);
              const stride = dump.width * 4;
              for (let row = 0; row < dump.height; row += 1) {
                topDown.set(dump.pixels.subarray((dump.height - 1 - row) * stride, (dump.height - row) * stride), row * stride);
              }
              context.putImageData(new ImageData(topDown, dump.width, dump.height), 0, 0);
              const link = document.createElement("a");
              link.href = canvas.toDataURL("image/png");
              link.download = `graph-composite-${dump.resourceId.replace(/[^a-z0-9._-]+/gi, "_")}.png`;
              link.click();
              exported.push({ resourceId: dump.resourceId, width: dump.width, height: dump.height });
            }
            console.info("[scene] graph composite evidence exported", { witness, exported });
            resolve(exported);
          }, Math.max(32, Number.isFinite(settleMs) ? settleMs : 180));
        });
      };
      /**
       * One-off downstream SceneColor trace. This is intentionally separate
       * from normal capture: it exports only the accumulator versions following
       * one selected composite node, allowing a visual binary search for a
       * later overwrite without retaining every graph target.
       */
      (window as unknown as Record<string, unknown>).__nanomusicDownloadGraphSceneTrace = (nodeId: string | number, settleMs = 180) => {
        if (runtime.renderBackend !== "resource-graph") {
          throw new Error("请先切换到 resource-graph 后再抓取 SceneColor 链路。");
        }
        const trace = runtime.graphSceneAccumulatorTrace(String(nodeId));
        if (!trace) throw new Error(`未找到节点 ${nodeId} 的 SceneColor 链路。`);
        runtime.setGraphPassDumpRecording(true, trace.resources.map((resourceId) => `=${resourceId}`));
        return new Promise<Array<{ resourceId: string; width: number; height: number }>>((resolve) => {
          window.setTimeout(() => {
            const wanted = new Set(trace.resources);
            const evidence = runtime.dumpGraphPassTargets().filter((dump) => wanted.has(dump.resourceId));
            runtime.setGraphPassDumpRecording(false);
            const exported: Array<{ resourceId: string; width: number; height: number }> = [];
            for (const dump of evidence) {
              const canvas = document.createElement("canvas");
              canvas.width = dump.width;
              canvas.height = dump.height;
              const context = canvas.getContext("2d");
              if (!context) continue;
              const topDown = new Uint8ClampedArray(dump.pixels.length);
              const stride = dump.width * 4;
              for (let row = 0; row < dump.height; row += 1) {
                topDown.set(dump.pixels.subarray((dump.height - 1 - row) * stride, (dump.height - row) * stride), row * stride);
              }
              context.putImageData(new ImageData(topDown, dump.width, dump.height), 0, 0);
              const link = document.createElement("a");
              link.href = canvas.toDataURL("image/png");
              link.download = `graph-scene-trace-${dump.resourceId.replace(/[^a-z0-9._-]+/gi, "_")}.png`;
              link.click();
              exported.push({ resourceId: dump.resourceId, width: dump.width, height: dump.height });
            }
            console.info("[scene] graph SceneColor trace exported", { trace, exported });
            resolve(exported);
          }, Math.max(32, Number.isFinite(settleMs) ? settleMs : 180));
        });
      };
      releaseDiagnosticHooks = captureSceneDiagnosticHooks(window as unknown as Record<string, unknown>);
    }
    setScriptInspector(null);
    setPassRuntime(null);
    const audioBridge = new SceneAudioBridge();
    audioBridgeRef.current = audioBridge;
    runtime.setAudioIntensity(SCENE_AUDIO_INTENSITY_SCALE[audioIntensity]);
    runtime.setAudioProvider((deltaSeconds) => audioBridge.update(analysisRef.current, deltaSeconds, musicPlayingRef.current));
    runtime.setMediaSnapshot(media);
    runtime.setMediaArtwork(mediaArtworkUrl);
    runtime.setPlaying(true);
    runtimeRef.current = runtime;
    // The SceneRuntime starts with a 1×1 backing store.  ResizeObserver is
    // asynchronous and a texture-heavy Scene can finish its first frame before
    // the initial notification in WebView2, leaving an otherwise valid graph
    // rendered through the wrong camera viewport.  Seed the measured canvas
    // size synchronously, then keep observing subsequent layout changes.
    runtime.resize(Math.max(1, canvas.clientWidth), Math.max(1, canvas.clientHeight));
    const artifacts = new Map<string, TextureArtifact>();
    const incompatibleFontPaths = new Set(scene.manifest.assets
      .filter((asset) => asset.fontWebCompatible === false)
      .map((asset) => asset.path.toLocaleLowerCase()));
    const modelMaterialPaths = new Set(ir.nodes.flatMap(node => node.kind === "model" ? node.materials.map(material => material.path.toLowerCase()) : []));
    const modelCameraPaths = new Set(ir.modelScene?.cameras.flatMap(camera => camera.path ? [camera.path.toLowerCase()] : []) ?? []);
    for (const asset of scene.manifest.assets) {
      if (!asset.texture) {
        const supportedMedia = /\.(?:mp3|ogg|wav|m4a|aac|flac|mdl)$/i.test(asset.path);
        const loadablePackageFont = isScenePackageFontPath(asset.path) && asset.fontWebCompatible !== false;
        if ((ir.modelScene && asset.kind === "json") || supportedMedia || loadablePackageFont || modelMaterialPaths.has(asset.path.toLowerCase()) || modelCameraPaths.has(asset.path.toLowerCase())) {
          const url = sceneCacheFileUrl(scene.rootDir, asset.resolvedPath ?? asset.path);
          if (url) artifacts.set(asset.path.toLocaleLowerCase(), { id: asset.path, url, colorSpace: "linear" });
        }
        continue;
      }
      const rawR = asset.debugPreviews.find((path) => /(?:^|[\\/])r\.png$/i.test(path));
      const rawG = asset.debugPreviews.find((path) => /(?:^|[\\/])g\.png$/i.test(path));
      const display = asset.debugPreviews.find((path) => /(?:display\.png|embedded\.(?:png|jpe?g|gif))$/i.test(path));
      // A display preview is only an inspection image.  Preserve an authored
      // R-only TEX as a particle alpha mask; treating its greyscale preview
      // as an opaque colour sprite creates visible square matrices.  Keep
      // this metadata-driven so every scene follows the same contract.
      const channelFallback = asset.texture.channelLayout === "r" || (!display && rawR !== undefined);
      const video = asset.texture.embeddedMime === "video/mp4"
        ? asset.debugPreviews.find((path) => /(?:embedded\.mp4|(?:wk-hevc-v1|avc-size-v1)-[a-f0-9]+\.(?:mov|mp4))$/i.test(path)) : undefined;
      const preview = video ?? (channelFallback ? (rawR ?? display) : (display ?? rawR));
      if (!preview) continue;
      const url = sceneCacheFileUrl(scene.rootDir, preview);
      const channelUrl = rawR ? sceneCacheFileUrl(scene.rootDir, rawR) : undefined;
      const channelGUrl = rawG ? sceneCacheFileUrl(scene.rootDir, rawG) : undefined;
      if (url) artifacts.set(asset.path.toLocaleLowerCase(), {
        id: asset.path,
        url,
        channelUrl,
        channelGUrl,
        channelLayout: asset.texture.channelLayout,
        textureFormat: typeof asset.texture.format === "string" ? asset.texture.format : undefined,
        mediaKind: video ? "video" : undefined,
        channelFallback,
        colorSpace: asset.texture.colorSpace,
      });
    }
    // Generic WPE effect programs load their declared package stages through
    // the same app-owned cache URL mechanism as textures. Shader selection is
    // driven later by RenderPassIR.sourceShaderPaths, never by an effect name.
    for (const material of scene.manifest.dependencies.materials) {
      for (const shader of material.shaders) {
        if (shader.source !== "package" && !(shader.source === "external" && shader.resolvedPath)) continue;
        const url = sceneCacheFileUrl(scene.rootDir, shader.resolvedPath ?? shader.path);
        if (url) {
          const artifact = { id: shader.path, url, colorSpace: "linear" };
          artifacts.set(shader.path.toLocaleLowerCase(), artifact);
          if (shader.resolvedPath) artifacts.set(shader.resolvedPath.toLocaleLowerCase(), artifact);
        }
      }
    }
    for (const node of ir.nodes) {
      if (node.kind !== "image" || !isScenePackageFontPath(node.rasterText?.fontPath)) continue;
      const fontKey = node.rasterText.fontPath.toLocaleLowerCase();
      if (incompatibleFontPaths.has(fontKey)) continue;
      // Manifest assets may resolve a font that is not archived in the scene
      // package (for example, a locally installed Wallpaper Engine font).  Do
      // not overwrite that resolved absolute URL with a cache-relative guess:
      // the latter turns a valid external font into a repeated 404.
      if (artifacts.has(fontKey)) continue;
      const fontUrl = sceneCacheFileUrl(scene.rootDir, node.rasterText.fontPath);
      if (fontUrl) artifacts.set(fontKey, { id: node.rasterText.fontPath, url: fontUrl, colorSpace: "linear" });
    }
    let disposed = false;
    const writeTrace = () => {
      if (!SCENE_DIAGNOSTICS_ENABLED || disposed) return;
      const rect = canvas.getBoundingClientRect();
      const style = getComputedStyle(canvas);
      const host = canvas.closest(".static-scene-host");
      const hostStyle = host ? getComputedStyle(host) : undefined;
      const stack = document.elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        .slice(0, 12)
        .map((element) => `${element.tagName.toLowerCase()}.${[...element.classList].join(".")}`);
      let canvasThumbnail: string | undefined;
      let canvasThumbnailError: string | undefined;
      try {
        const thumbnail = document.createElement("canvas");
        thumbnail.width = 320;
        thumbnail.height = Math.max(1, Math.round(320 * canvas.height / Math.max(1, canvas.width)));
        const context = thumbnail.getContext("2d");
        if (!context) throw new Error("2d canvas context unavailable");
        context.drawImage(canvas, 0, 0, thumbnail.width, thumbnail.height);
        canvasThumbnail = thumbnail.toDataURL("image/png");
      } catch (error) {
        canvasThumbnailError = String(error);
      }
      const trace = {
        cacheKey: scene.cacheKey,
        ...runtime.getTraceSnapshot(),
        graphFailure: runtime.graphBackendStatus()?.effectFailure,
        graphFailures: runtime.graphBackendStatus()?.effectFailures,
        graphMemory: runtime.graphBackendStatus()?.gpuMemory,
        graphPasses: runtime.graphBackendStatus()?.passStates?.filter((pass) => !traceNodeIds.size
          || [...traceNodeIds].some((id) => String(pass.passId).startsWith(`pass:${id}:`))),
        domComposite: {
          viewport: { width: window.innerWidth, height: window.innerHeight, devicePixelRatio: window.devicePixelRatio },
          bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          ancestors: (() => {
            const ancestors = [];
            let element: Element | null = canvas;
            while (element && ancestors.length < 8) {
              const computed = getComputedStyle(element);
              const bounds = element.getBoundingClientRect();
              ancestors.push({ tag: element.tagName, classes: element.className, width: bounds.width, height: bounds.height,
                cssHeight: computed.height, transform: computed.transform, position: computed.position });
              element = element.parentElement;
            }
            return ancestors;
          })(),
          canvas: { opacity: style.opacity, zIndex: style.zIndex, visibility: style.visibility, display: style.display },
          host: hostStyle ? { opacity: hostStyle.opacity, zIndex: hostStyle.zIndex, visibility: hostStyle.visibility, display: hostStyle.display } : undefined,
          stack,
          canvasThumbnail,
          canvasThumbnailError,
        },
      };
      // The Rust command enforces an app-owned destination and a payload cap.
      // Console output is retained for a live developer terminal; the file is
      // the authoritative artifact when the WebView console is unavailable.
      console.info("[SceneRuntimeTrace]", trace);
      void invoke("write_scene_trace", { trace }).catch((error: unknown) => console.warn("[SceneRuntimeTrace] write failed", error));
    };
    void runtime.load(ir, artifacts, renderGraph, scene.gpuMemory).then((result) => {
      if (disposed) return;
      if (SCENE_DIAGNOSTICS_ENABLED) {
        setScriptInspector({ coverage: result.scriptCoverage, health: result.scriptHealth });
        setPassRuntime({ executionPaths: result.executionPaths, diagnostics: result.diagnostics });
      }
      const scriptSummary = SCENE_DIAGNOSTICS_ENABLED && result.scriptCoverage.inventoryBindings > 0
        ? ` · 脚本 ${result.scriptCoverage.mappedBindings}/${result.scriptCoverage.inventoryBindings}`
        : "";
      if (result.renderedNodes === 0) {
        onFailure("没有可渲染的静态图片图层");
        return;
      }
      if (!result.hasPrimaryLayer) {
        if (result.overlayOnly) {
          if (SCENE_DIAGNOSTICS_ENABLED) setSummary(`预览回退 · ${result.renderedParticleNodes} 粒子效果${scriptSummary} · ${result.diagnostics.length} 项诊断`);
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
        if (SCENE_DIAGNOSTICS_ENABLED) setSummary(`${result.renderedImageNodes} 图片 · ${result.renderedParticleNodes} 粒子层${scriptSummary} · ${result.diagnostics.length} 项节点诊断`);
        onReady(result.renderedNodes, result.loadedModelNodes);
        // The trace performs deliberate readback/visibility probes.  Let the
        // just-presented FinalComposite settle first; otherwise development
        // diagnostics can compete with the first visible GPU frame.
        window.setTimeout(writeTrace, 2_500);
      });
    }).catch((error: unknown) => {
      if (!disposed) onFailure(error instanceof Error ? error.message : String(error));
    });
    const useDevicePixels = runtimePlatform() === "windows" && "devicePixelContentBoxSize" in ResizeObserverEntry.prototype;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const physical = useDevicePixels && entry.devicePixelContentBoxSize?.[0];
      if (physical) {
        // Fractional CSS layout can round down one pixel short of the actual
        // compositor surface (e.g. at Windows 150% display scaling).
        const dpr = window.devicePixelRatio || 1;
        runtime.resize(physical.inlineSize / dpr, physical.blockSize / dpr);
      } else {
        runtime.resize(entry.contentRect.width, entry.contentRect.height);
      }
    });
    const healthTimer = SCENE_DIAGNOSTICS_ENABLED ? window.setInterval(() => {
      if (disposed) return;
      setScriptInspector((current) => current ? { ...current, health: runtime.getSceneScriptHealth() } : current);
    }, 750) : undefined;
    // A trace contains per-Puppet off-screen comparisons and is therefore a
    // diagnostic workload, not a frame-loop activity.  Five seconds still
    // gives an actionable live log while avoiding self-induced presentation
    // races in a newly loaded Scene.
    const traceTimer = SCENE_DIAGNOSTICS_ENABLED ? window.setInterval(writeTrace, 5_000) : undefined;
    observer.observe(canvas, { box: useDevicePixels ? "device-pixel-content-box" : "content-box" });
    return () => {
      disposed = true;
      releaseDiagnosticHooks?.();
      if (healthTimer !== undefined) window.clearInterval(healthTimer);
      if (traceTimer !== undefined) window.clearInterval(traceTimer);
      observer.disconnect();
      runtime.dispose();
      runtimeRef.current = null;
      audioBridgeRef.current = null;
    };
  }, [propertiesReady, analysisRef, macMediaCompatibility, mobileMediaCompatibility, enableModels3D, ir, onFailure, onReady, renderGraph, scene]);

  useEffect(() => runtimeRef.current?.setDebug(debug), [debug]);
  useEffect(() => {
    if (audioIntensity === "off") audioBridgeRef.current?.reset();
    runtimeRef.current?.setAudioIntensity(SCENE_AUDIO_INTENSITY_SCALE[audioIntensity]);
  }, [audioIntensity]);
  useEffect(() => runtimeRef.current?.setMediaSnapshot(media), [media]);
  useEffect(() => runtimeRef.current?.setMediaArtwork(mediaArtworkUrl), [mediaArtworkUrl]);
  useEffect(() => runtimeRef.current?.setUserPropertyValues(effectiveUserPropertyValues), [effectiveUserPropertyValues]);

  return <div className="static-scene-runtime">
    <canvas ref={canvasRef} className="external-visual-media static-scene-canvas" aria-label="Static Scene Runtime" />
    {SCENE_DIAGNOSTICS_ENABLED && <div className="scene-dev-tools">
      <button type="button" onClick={() => setDebug((value) => !value)}>{debug ? "关闭节点边框" : "显示节点边框"} · {summary || "加载中"}</button>
    </div>}
    {SCENE_DIAGNOSTICS_ENABLED && scriptInspector && <SceneScriptInspector
      source={scene.cacheKey}
      coverage={scriptInspector.coverage}
      health={scriptInspector.health}
    />}
    {SCENE_DIAGNOSTICS_ENABLED && renderGraph && <ScenePassInspector graph={renderGraph} runtime={passRuntime} />}
  </div>;
}
