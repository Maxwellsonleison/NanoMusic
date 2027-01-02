import { useWallpaperVideo } from "./useWallpaperVideo";
import { invoke } from "@tauri-apps/api/core";
import { startVisualAnimation } from "../lib/macVisualPolicy";
import { Component, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ErrorInfo, ReactNode } from "react";
import type { ExternalVisualResource, PreparedSceneWallpaper } from "../lib/visualLibrary";
import { prepareSceneWallpaper, visualFileUrl } from "../lib/visualLibrary";
import type { AnalysisFrame } from "../types";
import type { VisualAdapterFrame } from "../extensions/contracts/visuals";
import { createSceneScriptMediaSnapshot } from "../lib/scene/sceneScriptCompatibility";
import TextureInspector from "./TextureInspector";
import StaticSceneCanvas from "./StaticSceneCanvas";
import { SCENE_DIAGNOSTICS_ENABLED } from "../lib/scene/sceneDiagnostics";
import { connectLegacyWebChannel } from "../extensions/runtime/legacyWebChannel";
import { emptyLegacyWebArtwork, legacyWebLyrics, loadLegacyWebArtwork } from "../extensions/runtime/legacyWebMedia";
import { useVisualActive } from "./useVisualActive";
import { unsupportedSceneModelLayers } from "../lib/scene/sceneModelSupport";

type Props = Omit<VisualAdapterFrame, "lyricIndex" | "macVideoPlayback"> & {
  resource: ExternalVisualResource;
  macVideoPlayback?: boolean;
};

class SceneRuntimeBoundary extends Component<{ cacheKey: string; children: ReactNode; onFailure?: (message: string) => void }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[NanoMusic Scene Runtime]", error, info);
    this.props.onFailure?.(error.message);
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

export default function ExternalVisualTheme({ resource, macVideoPlayback = false, independentWallpaperPlayback = false, analysisRef, text, playing, sceneAudioIntensity, track, trackId, position, duration, lyrics, lyricOffset = 0, coverUrl, onPointerActivity }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const active = useVisualActive();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const onPointerActivityRef = useRef(onPointerActivity);
  onPointerActivityRef.current = onPointerActivity;
  const [webSession,setWebSession] = useState<{resourceId:string;token:string;url:string}>();
  const channelRef = useRef<ReturnType<typeof connectLegacyWebChannel> | undefined>(undefined);
  const lastWebMedia = useRef(-Infinity);
  const lastWebContent = useRef<{ lyrics?: object; artwork?: object; trackId?: string }>({});
  const [webLyricsToken, setWebLyricsToken] = useState<string>();
  const [webArtwork, setWebArtwork] = useState<{ url: string; artwork: typeof emptyLegacyWebArtwork }>();
  const [webEpoch,setWebEpoch] = useState(0);
  const [webError,setWebError] = useState(false);
  const webActive = resource.kind === "web" && active;
  const webLyricLines = useMemo(() => webActive && trackId ? legacyWebLyrics(lyrics) : undefined, [webActive, trackId, lyrics]);
  const webLyrics = useMemo(() => ({ type: "lyrics", lines: webLyricLines ?? [], offset: lyricOffset }), [trackId, webLyricLines, lyricOffset]);
  const artwork = webArtwork?.url === coverUrl ? webArtwork?.artwork ?? emptyLegacyWebArtwork : emptyLegacyWebArtwork;
  const media = {
    type: "media", playing, hasTrack: Boolean(trackId),
    properties: {
      title: track.title.slice(0, 1024), artist: track.artist.slice(0, 1024),
      albumTitle: track.album?.slice(0, 1024) ?? "", subTitle: "", albumArtist: "", genres: "", genre: "", contentType: "music",
    },
    timeline: { position, duration },
  };
  const latestWebMedia = useRef({ media, trackId, lyrics: webLyrics, artwork });
  latestWebMedia.current = { media, trackId, lyrics: webLyrics, artwork };

  const sendWebMedia = useCallback(() => {
    const channel = channelRef.current;
    if (!channel?.connected) return;
    const snapshot = latestWebMedia.current;
    channel.send({ ...snapshot.media, trackChanged: lastWebContent.current.trackId !== snapshot.trackId });
    lastWebContent.current.trackId = snapshot.trackId;
    if (lastWebContent.current.artwork !== snapshot.artwork) {
      channel.send({ type: "artwork", value: snapshot.artwork });
      lastWebContent.current.artwork = snapshot.artwork;
    }
    if (channel.rendersLyrics && lastWebContent.current.lyrics !== snapshot.lyrics) {
      channel.send(snapshot.lyrics);
      lastWebContent.current.lyrics = snapshot.lyrics;
    }
    lastWebMedia.current = performance.now();
  }, []);

  useEffect(() => {
    setWebArtwork(undefined);
    if (!webActive || !coverUrl) return;
    return loadLegacyWebArtwork(coverUrl, artwork => setWebArtwork({ url: coverUrl, artwork }));
  }, [webActive, coverUrl]);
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
    const channel = connectLegacyWebChannel(frame, webSession.token, () => {
      if (channel.rendersLyrics) setWebLyricsToken(webSession.token);
      sendWebMedia();
    }, () => onPointerActivityRef.current?.());
    channelRef.current = channel;
    lastWebContent.current = {};
    return () => {
      channel.dispose();
      if (channelRef.current === channel) channelRef.current = undefined;
    };
  }, [webSession, resource.id, active, sendWebMedia]);
  const [preparedScene, setPreparedScene] = useState<PreparedSceneWallpaper>();
  const [sceneError, setSceneError] = useState<string>();
  const [sceneRuntimeNodes, setSceneRuntimeNodes] = useState(0);
  const [loadedModels, setLoadedModels] = useState(0);
  const [sceneRuntimeError, setSceneRuntimeError] = useState<string>();
  const [retryEpoch, setRetryEpoch] = useState(0);
  const [videoLoaded, setVideoLoaded] = useState(false);
  const [videoError, setVideoError] = useState<string>();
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
  const scenePreviewUrl = useMemo(() => visualFileUrl(preparedScene?.previewPath || resource.previewPath), [preparedScene?.previewPath, resource.previewPath]);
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
    if (resource.kind !== "scene") { setPreparedScene(undefined); setSceneError(undefined); setSceneRuntimeNodes(0); setLoadedModels(0); setSceneRuntimeError(undefined); return; }
    let cancelled = false;
    setPreparedScene(undefined);
    setSceneError(undefined);
    setSceneRuntimeNodes(0); setLoadedModels(0);
    setSceneRuntimeError(undefined);
    void prepareSceneWallpaper(resource.projectDirectory).then((scene) => {
      if (!cancelled) setPreparedScene(scene);
    }).catch((error: unknown) => {
      if (!cancelled) setSceneError(error instanceof Error ? error.message : String(error));
    });
    return () => { cancelled = true; };
  }, [resource.id, resource.kind, resource.projectDirectory, retryEpoch]);

  const handleSceneReady = useCallback((renderedNodes: number, models = 0) => {
    setLoadedModels(models);
    setSceneRuntimeNodes(renderedNodes);
    setSceneRuntimeError(undefined);
  }, []);
  const handleSceneFailure = useCallback((message: string) => {
    setSceneRuntimeNodes(0); setLoadedModels(0);
    setSceneRuntimeError(message);
  }, []);

  useEffect(() => {
    if (!independentWallpaperPlayback || resource.kind !== "scene" || sceneRuntimeNodes > 0 || sceneError || sceneRuntimeError || scenePreparationFailure) return;
    const timer = window.setTimeout(() => setSceneRuntimeError(preparedScene ? "场景画面创建超时，请重试或切换其他效果" : "场景资源准备超时，请重试或切换其他效果"), preparedScene ? 30000 : 120000);
    return () => window.clearTimeout(timer);
  }, [independentWallpaperPlayback, resource.id, resource.kind, sceneRuntimeNodes, sceneError, sceneRuntimeError, scenePreparationFailure, preparedScene, retryEpoch]);

  useWallpaperVideo(videoRef, mediaUrl, `${resource.id}:${retryEpoch}`);

  useEffect(() => { setVideoLoaded(false); setVideoError(undefined); }, [resource.id, retryEpoch]);

  useEffect(() => {
    if (resource.kind !== "web" || !active) return;
    
    let lastSent = 0;
    const send = (now: number) => {
      if (now - lastSent >= 33) {
        lastSent = now;
        channelRef.current?.send({type:"audio",value:stereoSpectrum(analysisRef.current)});
        if (now - lastWebMedia.current >= 250) sendWebMedia();
      }
      
    };
    const stopAnimation = startVisualAnimation(send);
    return () => stopAnimation();
  }, [analysisRef, resource.id, resource.kind, active, sendWebMedia]);

  const pausedPosition = playing ? undefined : position;
  useEffect(() => {
    if (webActive) sendWebMedia();
  }, [webActive, playing, trackId, track.artist, track.title, track.album, duration, pausedPosition, artwork, webLyrics, sendWebMedia]);

  const failure = resource.kind === "scene" ? scenePreparationFailure || sceneRuntimeError : videoError;
  const missingModels = independentWallpaperPlayback && resource.kind === "scene" ? unsupportedSceneModelLayers(preparedScene?.scene) : [];
  const limitation = missingModels.length > loadedModels ? `此场景含 ${missingModels.length} 个尚未支持的 3D 模型，当前仅显示可用图层` : undefined;
  const ready = resource.kind === "scene" ? sceneRuntimeNodes > 0 : resource.kind === "video" ? videoLoaded : Boolean(webSession);
  const showSceneCanvas = sceneRuntimeNodes > 0;
  return <div className="external-visual-theme" data-resource-id={resource.id} data-visual-state={failure || (resource.kind === "web" && webError) ? "failed" : ready ? limitation ? "limited" : "ready" : "loading"} data-visual-error={failure} data-visual-limitation={limitation}>
    {resource.kind === "video"
      ? <video key={`${resource.id}:${retryEpoch}`} ref={videoRef} className="external-visual-media" src={mediaUrl} muted loop playsInline preload="auto" aria-hidden="true"
          poster={independentWallpaperPlayback ? (visualFileUrl(resource.previewPath) || "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=") : undefined}
          onLoadedData={() => setVideoLoaded(true)}
          onError={() => setVideoError(videoRef.current?.error?.message || "视频无法解码或读取")} />
      : resource.kind === "web"
        ? active && (webSession?.resourceId === resource.id
          ? <iframe ref={iframeRef} className="external-visual-media" src={webSession.url} sandbox="allow-scripts" referrerPolicy="no-referrer" tabIndex={-1} title={resource.title} />
          : <>{resource.previewPath && <img className="external-visual-media" src={visualFileUrl(resource.previewPath)} alt="" />}<div className="scene-visual-placeholder" role="status">{webError ? "网页视觉无法加载，已使用默认画面" : "正在加载网页视觉…"}</div></>)
        : <>
          {!independentWallpaperPlayback && (scenePreviewUrl
            ? <img className={`external-visual-media scene-visual-preview${showSceneCanvas ? " is-runtime-covered" : ""}`} src={scenePreviewUrl} alt="" />
            : <div className="scene-visual-placeholder" role="status">{scenePreparationFailure
              ? SCENE_DIAGNOSTICS_ENABLED ? `Scene 加载失败：${scenePreparationFailure}` : "Scene 无法加载，已使用预览回退"
              : "正在解析 Scene 资源…"}</div>)}
          {/* Preparation's compatibility label predates the resource graph.
              Let the runtime validate decoded nodes and primary-layer coverage;
              otherwise scenes with safe bases and isolated optional shaders
              remain stuck on their preview without ever trying the renderer. */}
          {preparedScene?.scene && preparedScene.compatibility.level !== "failed" && <div className={`static-scene-host ${showSceneCanvas ? "is-ready" : ""}${SCENE_DIAGNOSTICS_ENABLED ? " scene-dev-interactive" : ""}${independentWallpaperPlayback && missingModels.length ? " scene-model-interactive" : ""}`}>
            <SceneRuntimeBoundary cacheKey={preparedScene.cacheKey} onFailure={independentWallpaperPlayback ? handleSceneFailure : undefined}>
              <StaticSceneCanvas scene={preparedScene} analysisRef={analysisRef} playing={playing} macMediaCompatibility={macVideoPlayback} mobileMediaCompatibility={independentWallpaperPlayback} audioIntensity={sceneAudioIntensity} media={sceneMedia} mediaArtworkUrl={coverUrl} onReady={handleSceneReady} onFailure={handleSceneFailure} />
            </SceneRuntimeBoundary>
          </div>}
          {independentWallpaperPlayback && sceneRuntimeNodes === 0 && <div className="mobile-visual-status" role="status">{failure ? "此场景暂时无法播放" : preparedScene ? "正在创建场景画面…" : "正在准备场景资源…"}{failure && <button onClick={() => { setSceneRuntimeError(undefined); setRetryEpoch(n => n + 1); }}>重试</button>}</div>}
          {ready && limitation && <div className="mobile-visual-status mobile-visual-limitation" role="status">{limitation}</div>}
        </>}
    {independentWallpaperPlayback && resource.kind === "video" && videoError && <div className="mobile-visual-status" role="status">视频暂时无法播放<button onClick={() => setRetryEpoch(n => n + 1)}>重试</button></div>}
    {SCENE_DIAGNOSTICS_ENABLED && resource.kind === "scene" && preparedScene && <div className="scene-visual-compatibility">{preparedScene.compatibility.level === "failed" ? "Scene 解析失败" : sceneRuntimeNodes > 0 ? `Scene：${sceneAudioIntensity === "off" ? "时间轴播放" : "音乐响应"} · ${sceneRuntimeNodes} 层 · ${preparedScene.compatibility.warnings.length} 项诊断` : `Scene：预览回退 · ${sceneRuntimeError ?? `${preparedScene.compatibility.warnings.length} 项诊断`}`}</div>}
    {SCENE_DIAGNOSTICS_ENABLED && resource.kind === "scene" && preparedScene && <TextureInspector scene={preparedScene} />}
    <div className="external-visual-shade" />
    {!(webActive && webLyricsToken && webLyricsToken === webSession?.token && webLyricLines?.length) &&
      <div key={text} className="external-visual-lyric" aria-live="polite">{text}</div>}
  </div>;
}
