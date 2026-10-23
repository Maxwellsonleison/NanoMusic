import { canStartSceneRuntime } from "../lib/scene/scenePresentation";
import { invoke } from "@tauri-apps/api/core";
import { startVisualAnimation } from "../lib/macVisualPolicy";
import { Component, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ErrorInfo, ReactNode, RefObject } from "react";
import type { ExternalVisualResource, PreparedSceneWallpaper } from "../lib/visualLibrary";
import { prepareSceneWallpaper, visualFileUrl } from "../lib/visualLibrary";
import type { AnalysisFrame, LyricLine, SceneAudioIntensity } from "../types";
import { createSceneScriptMediaSnapshot } from "../lib/scene/sceneScriptCompatibility";
import TextureInspector from "./TextureInspector";
import StaticSceneCanvas from "./StaticSceneCanvas";
import { SCENE_DIAGNOSTICS_ENABLED } from "../lib/scene/sceneDiagnostics";
import { connectLegacyWebChannel } from "../extensions/runtime/legacyWebChannel";
import { useVisualActive } from "./useVisualActive";

type Props = {
  resource: ExternalVisualResource;
  macVideoPlayback?: boolean;
  analysisRef: RefObject<AnalysisFrame>;
  text: string;
  playing: boolean;
  sceneAudioIntensity: SceneAudioIntensity;
  track: { title: string; artist: string };
  position: number;
  duration: number;
  lyrics: LyricLine[];
  coverUrl?: string;
};

class SceneRuntimeBoundary extends Component<{ cacheKey: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[NanoMusic Scene Runtime]", error, info);
  }

  componentDidUpdate(previous: Readonly<{ cacheKey: string; children: ReactNode }>) {
    if (previous.cacheKey !== this.props.cacheKey && this.state.failed) this.setState({ failed: false });
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function stereoSpectrum(frame: AnalysisFrame) {
  const result = new Array<number>(128).fill(0);
  const source = frame.frequency;
  const usable = Math.max(1, Math.min(source.length, 512));
  for (let band = 0; band < 64; band += 1) {
    const start = Math.floor((band / 64) ** 1.7 * usable);
    const end = Math.max(start + 1, Math.floor(((band + 1) / 64) ** 1.7 * usable));
    let peak = 0;
    for (let index = start; index < Math.min(end, usable); index += 1) peak = Math.max(peak, source[index] ?? 0);
    const value = Math.min(1, peak / 255);
    result[band] = value;
    result[band + 64] = value;
  }
  return result;
}

export default function ExternalVisualTheme({ resource, macVideoPlayback = false, analysisRef, text, playing, sceneAudioIntensity, track, position, duration, lyrics, coverUrl }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const active = useVisualActive();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [webSession,setWebSession] = useState<{resourceId:string;token:string;url:string}>();
  const channelRef = useRef<ReturnType<typeof connectLegacyWebChannel> | undefined>(undefined);
  const mediaRef = useRef<object>({});
  const lastWebMedia = useRef(-Infinity);
  const [webEpoch,setWebEpoch] = useState(0);
  const [webError,setWebError] = useState(false);
  mediaRef.current = { type: "media", playing,
    properties: { title: track.title.slice(0,1024), artist: track.artist.slice(0,1024), albumTitle: "", genre: "", contentType: "music" },
    timeline: { position, duration }, thumbnail: coverUrl && coverUrl.length < 8192 ? coverUrl : undefined };
  useEffect(() => {
    if (resource.kind !== "web" || !active) { setWebSession(undefined); return; }
    setWebError(false);
    let cancelled = false, token: string | undefined;
    const close = () => { if(token) void invoke("close_web_visual_session",{token}).catch(() => undefined); };
    void invoke<{token:string;url:string}>("open_web_visual_session",{resourceId:resource.id}).then(value => {
      token=value.token;if(cancelled){close();return;}setWebSession({...value,resourceId:resource.id});
    }).catch(error => {if(!cancelled)setWebError(true);console.warn("[NanoMusic web visual session]",error);});
    const timer=window.setInterval(() => { if(token) void invoke("renew_web_visual_session",{token}).catch(() => {if(!cancelled){setWebSession(undefined);setWebEpoch(value=>value+1);}}); },20000);
    return () => {cancelled=true;window.clearInterval(timer);close();};
  },[resource.id,resource.kind,active,webEpoch]);
  useEffect(() => {
    const frame=iframeRef.current;if(!frame||!webSession||webSession.resourceId!==resource.id||!active)return;
    const channel=connectLegacyWebChannel(frame,webSession.token,()=>{lastWebMedia.current=performance.now();channel.send(mediaRef.current);});channelRef.current=channel;
    return()=>{channel.dispose();if(channelRef.current===channel)channelRef.current=undefined;};
  },[webSession,resource.id,active]);
  const [preparedScene, setPreparedScene] = useState<PreparedSceneWallpaper>();
  const [sceneError, setSceneError] = useState<string>();
  const [sceneRuntimeNodes, setSceneRuntimeNodes] = useState(0);
  const [sceneRuntimeError, setSceneRuntimeError] = useState<string>();
  const [macVideo, setMacVideo] = useState<{ resourceId: string; sourcePath: string; path: string }>();
  const [macStream, setMacStream] = useState<{ path: string; url: string }>();
  const originalMediaUrl = useMemo(() => resource.kind === "video" ? visualFileUrl(resource.entryPath) : undefined, [resource.entryPath, resource.kind]);
  const macPath = resource.macCompatibleVideoPath ?? (macVideo?.resourceId === resource.id && macVideo.sourcePath === resource.entryPath ? macVideo.path : undefined);
  const mediaUrl = macVideoPlayback && resource.kind === "video"
    ? macStream?.path === macPath ? macStream?.url : undefined
    : originalMediaUrl;
  useEffect(() => {
    if (!macVideoPlayback || resource.kind !== "video" || !macPath) return;
    let cancelled = false;
    void invoke<string>("open_macos_visual_video", { path: macPath }).then(url => {
      if (!cancelled) setMacStream({ path: macPath, url });
    }).catch(error => console.warn("[NanoMusic Mac video stream]", error));
    return () => { cancelled = true; };
  }, [macVideoPlayback, resource.kind, macPath]);
  useEffect(() => {
    if (!macVideoPlayback || resource.kind !== "video" || resource.macCompatibleVideoPath) return;
    let cancelled = false;
    void invoke<string>("prepare_macos_visual_video", { resourceId: resource.id }).then(path => {
      if (!cancelled) setMacVideo({ resourceId: resource.id, sourcePath: resource.entryPath, path });
    }).catch(error => {
      console.warn("[NanoMusic Mac video]", error);
      if (!cancelled) setMacVideo(undefined);
    });
    return () => { cancelled = true; };
  }, [macVideoPlayback, resource.id, resource.entryPath, resource.kind, resource.macCompatibleVideoPath]);
  const scenePreviewUrl = useMemo(() => visualFileUrl(preparedScene?.previewPath), [preparedScene?.previewPath]);
  const scenePreparationFailure = useMemo(() => {
    if (sceneError) return sceneError;
    if (preparedScene?.compatibility.level !== "failed") return undefined;
    return preparedScene.compatibility.warnings.find((warning) => warning.severity === "error")?.message
      ?? "Scene 资源解析失败";
  }, [preparedScene, sceneError]);
  const sceneMedia = useMemo(() => createSceneScriptMediaSnapshot({
    title: track.title,
    artist: track.artist,
    album: "",
    playing,
    positionSeconds: position,
    durationSeconds: duration,
    currentLyric: text,
    lyrics: lyrics.map((line) => ({ timeSeconds: line.time, text: line.text })),
  }), [duration, lyrics, playing, position, text, track.artist, track.title]);

  useEffect(() => {
    if (resource.kind !== "scene") { setPreparedScene(undefined); setSceneError(undefined); setSceneRuntimeNodes(0); setSceneRuntimeError(undefined); return; }
    let cancelled = false;
    setPreparedScene(undefined);
    setSceneError(undefined);
    setSceneRuntimeNodes(0);
    setSceneRuntimeError(undefined);
    void prepareSceneWallpaper(resource.projectDirectory).then((scene) => {
      if (!cancelled) setPreparedScene(scene);
    }).catch((error: unknown) => {
      if (!cancelled) setSceneError(error instanceof Error ? error.message : String(error));
    });
    return () => { cancelled = true; };
  }, [resource.id, resource.kind, resource.projectDirectory]);

  const handleSceneReady = useCallback((renderedNodes: number) => {
    setSceneRuntimeNodes(renderedNodes);
    setSceneRuntimeError(undefined);
  }, []);
  const handleSceneFailure = useCallback((message: string) => {
    setSceneRuntimeNodes(0);
    setSceneRuntimeError(message);
  }, []);

  useEffect(() => {
    if (!macVideoPlayback || resource.kind !== "video") return;
    const video = videoRef.current;
    // Removing a blocked video must stop its decoder immediately, rather than
    // relying on eventual DOM/JavaScript collection after the resource changes.
    return () => { if (video) { video.pause(); video.removeAttribute("src"); video.load(); } };
  }, [macVideoPlayback, resource.kind]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.defaultMuted = true;
    video.muted = true;
    video.volume = 0;
    if ((playing || macVideoPlayback) && active) void video.play().catch(() => undefined);
    else video.pause();
  }, [playing, macVideoPlayback, mediaUrl, active]);

  useEffect(() => {
    if (resource.kind !== "web" || !active) return;
    
    let lastSent = 0;
    const send = (now: number) => {
      if (now - lastSent >= 33) {
        lastSent = now;
        channelRef.current?.send({type:"audio",value:stereoSpectrum(analysisRef.current)});
        if(now-lastWebMedia.current>=250){lastWebMedia.current=now;channelRef.current?.send(mediaRef.current);}
      }
      
    };
    const stopAnimation = startVisualAnimation(send);
    return () => stopAnimation();
  }, [analysisRef, resource.id, resource.kind, active]);

  useEffect(() => {
    if (resource.kind !== "web") return;
    channelRef.current?.send(mediaRef.current);
    lastWebMedia.current=performance.now();
  }, [playing, resource.id, resource.kind, track.artist, track.title]);

  return <div className="external-visual-theme">
    {resource.kind === "video"
      ? <video ref={videoRef} className="external-visual-media" src={mediaUrl} muted loop playsInline preload="auto" aria-hidden="true" />
      : resource.kind === "web"
        ? active && (webSession?.resourceId === resource.id
          ? <iframe ref={iframeRef} className="external-visual-media" src={webSession.url} sandbox="allow-scripts" referrerPolicy="no-referrer" title={resource.title} />
          : <>{resource.previewPath && <img className="external-visual-media" src={visualFileUrl(resource.previewPath)} alt="" />}<div className="scene-visual-placeholder" role="status">{webError ? "网页视觉无法加载，已使用默认画面" : "正在加载网页视觉…"}</div></>)
        : <>
          {scenePreviewUrl
            ? <img className={`external-visual-media scene-visual-preview${sceneRuntimeNodes > 0 ? " is-runtime-covered" : ""}`} src={scenePreviewUrl} alt="" />
            : <div className="scene-visual-placeholder" role="status">{scenePreparationFailure
              ? SCENE_DIAGNOSTICS_ENABLED ? `Scene 加载失败：${scenePreparationFailure}` : "Scene 无法加载，已使用预览回退"
              : "正在解析 Scene 资源…"}</div>}
          {/* Preparation's compatibility label predates the resource graph.
              Let the runtime validate decoded nodes and primary-layer coverage;
              otherwise scenes with safe bases and isolated optional shaders
              remain stuck on their preview without ever trying the renderer. */}
          {preparedScene && canStartSceneRuntime(preparedScene) && <div className={`static-scene-host ${sceneRuntimeNodes > 0 ? "is-ready" : ""}${SCENE_DIAGNOSTICS_ENABLED ? " scene-dev-interactive" : ""}`}>
            <SceneRuntimeBoundary cacheKey={preparedScene.cacheKey}>
              <StaticSceneCanvas scene={preparedScene} analysisRef={analysisRef} playing={playing} continueWhenPaused={macVideoPlayback} audioIntensity={sceneAudioIntensity} media={sceneMedia} mediaArtworkUrl={macVideoPlayback ? coverUrl : undefined} onReady={handleSceneReady} onFailure={handleSceneFailure} />
            </SceneRuntimeBoundary>
          </div>}
        </>}
    {SCENE_DIAGNOSTICS_ENABLED && resource.kind === "scene" && preparedScene && <div className="scene-visual-compatibility">{preparedScene.compatibility.level === "failed" ? "Scene 解析失败" : sceneRuntimeNodes > 0 ? `Scene：${sceneAudioIntensity === "off" ? "时间轴播放" : "音乐响应"} · ${sceneRuntimeNodes} 层 · ${preparedScene.compatibility.warnings.length} 项诊断` : `Scene：预览回退 · ${sceneRuntimeError ?? `${preparedScene.compatibility.warnings.length} 项诊断`}`}</div>}
    {SCENE_DIAGNOSTICS_ENABLED && resource.kind === "scene" && preparedScene && <TextureInspector scene={preparedScene} />}
    <div className="external-visual-shade" />
    <div key={text} className="external-visual-lyric" aria-live="polite">{text}</div>
  </div>;
}
