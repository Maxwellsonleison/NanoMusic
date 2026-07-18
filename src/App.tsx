import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, MouseEvent } from "react";
import SpatialLyricsTheme from "./themes/SpatialLyricsTheme";
import OceanGridTheme from "./themes/OceanGridTheme";
import ParticlesTheme from "./themes/ParticlesTheme";
import WaveTheme from "./themes/WaveTheme";
import BrowseViews from "./BrowseViews";
import type { AppPage, LocalTrack } from "./BrowseViews";
import { demoLyrics, lyricIndexAt, parseLrc } from "./lib/lyrics";
import { readPreference, writePreference } from "./lib/preferences";
import { chooseDesktopAudio, isTauriRuntime } from "./lib/nativeDialog";
import { chooseAndScanDesktopDirectory, desktopMediaUrl, listDesktopLibrary, listDesktopLibraryFolders, loadDesktopTrackLyrics, persistDesktopFavorite, recordDesktopPlayback, removeDesktopLibraryFolder, saveDesktopPlaybackProgress, syncDesktopLibrary } from "./lib/desktopLibrary";
import type { DesktopLibraryFolder } from "./lib/desktopLibrary";
import type { AnalysisFrame, LyricLine, ThemeId } from "./types";

const themes: Array<{ id: ThemeId; label: string; detail: string }> = [
  { id: "spatial", label: "空间歌词", detail: "Three.js" },
  { id: "ocean", label: "海浪网格", detail: "Canvas" },
  { id: "wave", label: "波形", detail: "Canvas" },
  { id: "particles", label: "粒子", detail: "Canvas" },
];

const createFrame = (): AnalysisFrame => ({
  frequency: new Uint8Array(1024),
  timeDomain: new Uint8Array(1024),
  energy: 0,
  bass: 0,
  mid: 0,
  treble: 0,
  beat: 0,
});

type LoopMode = "order" | "all" | "single" | "shuffle";

const loopLabels: Record<LoopMode, string> = {
  order: "顺序播放",
  all: "全部循环",
  single: "单曲循环",
  shuffle: "随机播放",
};

function readableTime(value: number) {
  if (!Number.isFinite(value)) return "00:00";
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
}

function fileNameToMeta(name: string) {
  const plain = name.replace(/\.[^.]+$/, "");
  const parts = plain.split(/\s+-\s+/);
  return parts.length > 1
    ? { artist: parts[0], title: parts.slice(1).join(" - ") }
    : { artist: "未知艺术家", title: plain };
}

function operationError(error: unknown, fallback: string) {
  const detail = error instanceof Error ? error.message : String(error ?? "");
  return detail && detail !== "undefined" ? `${fallback}：${detail}` : fallback;
}

export default function App() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const objectUrlsRef = useRef<string[]>([]);
  const demoStartedRef = useRef(performance.now());
  const analysisRef = useRef<AnalysisFrame>(createFrame());
  const audioInputRef = useRef<HTMLInputElement>(null);
  const hideTimerRef = useRef<number | null>(null);
  const moveTrackRef = useRef<(direction: -1 | 1, naturalEnd?: boolean) => void>(() => undefined);
  const saveProgressRef = useRef<() => void>(() => undefined);
  const clearProgressRef = useRef<() => void>(() => undefined);
  const pendingResumeRef = useRef<number | null>(null);
  const lyricRequestRef = useRef(0);
  const playbackRequestRef = useRef(0);

  const [theme, setTheme] = useState<ThemeId>("spatial");
  const [lyrics, setLyrics] = useState<LyricLine[]>(demoLyrics);
  const [lyricState, setLyricState] = useState<"ready" | "loading" | "missing">("ready");
  const [lyricOffset, setLyricOffset] = useState(0);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [hasAudio, setHasAudio] = useState(false);
  const [track, setTrack] = useState({ title: "未加载音频 · 演示模式", artist: "NanoMusic Demo" });
  const [controlsVisible, setControlsVisible] = useState(true);
  const [notice, setNotice] = useState("选择本地音频和 LRC，体验四个独立视觉主题");
  const [page, setPage] = useState<AppPage>("home");
  const [library, setLibrary] = useState<LocalTrack[]>([]);
  const [libraryFolders, setLibraryFolders] = useState<DesktopLibraryFolder[]>([]);
  const [libraryStatus, setLibraryStatus] = useState("");
  const [activeTrackId, setActiveTrackId] = useState<string>();
  const [reduceMotion, setReduceMotion] = useState(false);
  const [hideDelay, setHideDelay] = useState<number | null>(3000);
  const [queue, setQueue] = useState<string[]>([]);
  const [queueOpen, setQueueOpen] = useState(false);
  const [loopMode, setLoopMode] = useState<LoopMode>("all");
  const [rememberProgress, setRememberProgress] = useState(true);
  const [preferencesReady, setPreferencesReady] = useState(false);

  const ensureAudioGraph = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!audioContextRef.current) {
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.82;
      const source = context.createMediaElementSource(audio);
      source.connect(analyser);
      analyser.connect(context.destination);
      audioContextRef.current = context;
      analyserRef.current = analyser;
      sourceRef.current = source;
      analysisRef.current = {
        frequency: new Uint8Array(analyser.frequencyBinCount),
        timeDomain: new Uint8Array(analyser.frequencyBinCount),
        energy: 0,
        bass: 0,
        mid: 0,
        treble: 0,
        beat: 0,
      };
    }
    void audioContextRef.current.resume();
  }, []);

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    if (playing && hideDelay) {
      hideTimerRef.current = window.setTimeout(() => setControlsVisible(false), hideDelay);
    }
  }, [hideDelay, playing]);

  const saveActiveProgress = useCallback(() => {
    const audio = audioRef.current;
    const active = library.find((item) => item.id === activeTrackId);
    if (!audio || !active?.nativePath || !rememberProgress || !isTauriRuntime()) return;
    const progressMs = Math.max(0, Math.round(audio.currentTime * 1000));
    void saveDesktopPlaybackProgress(active.nativePath, progressMs);
    setLibrary((items) => items.map((item) => item.id === active.id && item.progressMs !== progressMs ? { ...item, progressMs } : item));
  }, [activeTrackId, library, rememberProgress]);

  const clearActiveProgress = useCallback(() => {
    const active = library.find((item) => item.id === activeTrackId);
    if (!active?.nativePath || !isTauriRuntime()) return;
    void saveDesktopPlaybackProgress(active.nativePath, 0);
    setLibrary((items) => items.map((item) => item.id === active.id && item.progressMs !== 0 ? { ...item, progressMs: 0 } : item));
  }, [activeTrackId, library]);

  useEffect(() => { saveProgressRef.current = saveActiveProgress; }, [saveActiveProgress]);
  useEffect(() => { clearProgressRef.current = clearActiveProgress; }, [clearActiveProgress]);

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => saveProgressRef.current(), 5000);
    return () => window.clearInterval(timer);
  }, [playing]);

  useEffect(() => {
    const audio = new Audio();
    audio.crossOrigin = "anonymous";
    audio.preload = "metadata";
    audioRef.current = audio;
    const onPlay = () => { setPlaying(true); setNotice("正在播放 · 移动鼠标或轻触画面可呼出控件"); };
    const onPause = () => { saveProgressRef.current(); setPlaying(false); };
    const onMetadata = () => {
      setDuration(audio.duration || 0);
      const resumeMs = pendingResumeRef.current;
      if (resumeMs && Number.isFinite(resumeMs) && audio.duration) {
        audio.currentTime = Math.min(resumeMs / 1000, Math.max(0, audio.duration - 0.25));
        setPosition(audio.currentTime);
      }
      pendingResumeRef.current = null;
    };
    const onEnded = () => { clearProgressRef.current(); moveTrackRef.current(1, true); };
    const onSeeking = () => setPosition(audio.currentTime);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("loadedmetadata", onMetadata);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("seeking", onSeeking);
    audio.addEventListener("seeked", onSeeking);
    return () => {
      saveProgressRef.current();
      audio.pause();
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("loadedmetadata", onMetadata);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("seeking", onSeeking);
      audio.removeEventListener("seeked", onSeeking);
      audioContextRef.current?.close();
      objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  const applyDesktopLibrary = (records: Awaited<ReturnType<typeof listDesktopLibrary>>) => {
    const items: LocalTrack[] = records.map((item) => ({
      id: item.path,
      nativePath: item.path,
      title: item.title,
      artist: item.artist,
      album: item.album,
      url: desktopMediaUrl(item.path),
      favorite: item.favorite,
      duration: item.durationMs ? item.durationMs / 1000 : undefined,
      progressMs: item.progressMs,
      lyricPath: item.lyricPath,
    }));
    setLibrary(items);
    setQueue(items.map((item) => item.id));
    return items;
  };

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void Promise.all([listDesktopLibrary(), listDesktopLibraryFolders()]).then(([records, folders]) => {
      const items = applyDesktopLibrary(records);
      setLibraryFolders(folders);
      if (items.length) setNotice(`已恢复 ${items.length} 首本地音乐`);
    }).catch(() => setNotice("无法读取本地媒体库，请重新选择音乐目录"));
  }, []);

  useEffect(() => {
    let disposed = false;
    const restore = async () => {
      try {
        const [savedTheme, savedReduceMotion, savedHideDelay, savedLoopMode, savedRememberProgress] = await Promise.all([
          readPreference<ThemeId>("theme"), readPreference<boolean>("reduceMotion"), readPreference<number | null>("hideDelay"), readPreference<LoopMode>("loopMode"), readPreference<boolean>("rememberProgress"),
        ]);
        if (disposed) return;
        if (savedTheme) setTheme(savedTheme);
        if (typeof savedReduceMotion === "boolean") setReduceMotion(savedReduceMotion);
        if (savedHideDelay === null || typeof savedHideDelay === "number") setHideDelay(savedHideDelay);
        if (savedLoopMode) setLoopMode(savedLoopMode);
        if (typeof savedRememberProgress === "boolean") setRememberProgress(savedRememberProgress);
      } catch {
        setNotice("浏览器偏好存储不可用，设置只在本次会话生效");
      } finally {
        if (!disposed) setPreferencesReady(true);
      }
    };
    void restore();
    return () => { disposed = true; };
  }, []);

  useEffect(() => {
    if (!preferencesReady) return;
    void Promise.all([
      writePreference("theme", theme),
      writePreference("reduceMotion", reduceMotion),
      writePreference("hideDelay", hideDelay),
      writePreference("loopMode", loopMode),
      writePreference("rememberProgress", rememberProgress),
    ]);
  }, [hideDelay, loopMode, preferencesReady, reduceMotion, rememberProgress, theme]);

  useEffect(() => {
    let animation = 0;
    let lastUiUpdate = 0;
    const tick = (now: number) => {
      const analyser = analyserRef.current;
      if (analyser) {
        analyser.getByteFrequencyData(analysisRef.current.frequency);
        analyser.getByteTimeDomainData(analysisRef.current.timeDomain);
        analyser.getByteTimeDomainData(analysisRef.current.timeDomain);
        const averageBand = (start: number, end: number) => {
          let total = 0;
          const last = Math.min(analysisRef.current.frequency.length, end);
          for (let index = start; index < last; index += 1) total += analysisRef.current.frequency[index] ?? 0;
          return last > start ? total / (last - start) / 255 : 0;
        };
        const bassRaw = averageBand(1, 10);
        const midRaw = averageBand(10, 46);
        const trebleRaw = averageBand(46, 112);
        const frame = analysisRef.current;
        const transient = Math.max(0, bassRaw - frame.bass * 0.88);
        frame.bass += (bassRaw - frame.bass) * 0.22;
        frame.mid += (midRaw - frame.mid) * 0.16;
        frame.treble += (trebleRaw - frame.treble) * 0.12;
        frame.energy += (((bassRaw * 0.56) + (midRaw * 0.3) + (trebleRaw * 0.14)) - frame.energy) * 0.15;
        frame.beat = Math.max(frame.beat * 0.83, Math.min(1, transient * 3.8));
      } else {
        analysisRef.current.energy *= 0.92;
        analysisRef.current.bass *= 0.88;
        analysisRef.current.mid *= 0.9;
        analysisRef.current.treble *= 0.92;
        analysisRef.current.beat *= 0.78;
      }
      if (now - lastUiUpdate > 100) {
        lastUiUpdate = now;
        const audio = audioRef.current;
        setPosition(audio && hasAudio ? audio.currentTime : (now - demoStartedRef.current) / 1000);
      }
      animation = requestAnimationFrame(tick);
    };
    animation = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animation);
  }, [hasAudio]);

  useEffect(() => {
    if (!playing) {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      setControlsVisible(true);
      return;
    }
    revealControls();
  }, [playing, revealControls]);

  const addAudioSource = (url: string, name: string) => {
    if (!audioRef.current) return;
    saveProgressRef.current();
    pendingResumeRef.current = null;
    audioRef.current.src = url;
    audioRef.current.load();
    const meta = fileNameToMeta(name);
    const localTrack: LocalTrack = { id: crypto.randomUUID(), ...meta, url, favorite: false };
    setLibrary((items) => {
      const next = [...items, localTrack];
      setQueue(next.map((item) => item.id));
      return next;
    });
    setActiveTrackId(localTrack.id);
    setTrack(meta);
    setHasAudio(true);
    setPosition(0);
    setNotice("音频已加载，点击播放开始体验特效");
    setPage("player");
    revealControls();
  };

  const loadAudio = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    objectUrlsRef.current.push(url);
    addAudioSource(url, file.name);
    event.target.value = "";
  };

  const chooseAudio = async () => {
    if (!isTauriRuntime()) {
      audioInputRef.current?.click();
      return;
    }
    try {
      const selected = await chooseDesktopAudio();
      if (selected) addAudioSource(selected.url, selected.name);
    } catch {
      setNotice("无法打开系统文件选择器，请检查 Tauri 对话框权限");
    }
  };

  const importMusic = async () => {
    if (!isTauriRuntime()) {
      await chooseAudio();
      return;
    }
    try {
      setLibraryStatus("正在扫描所选文件夹，请稍候…");
      const records = await chooseAndScanDesktopDirectory();
      if (!records) { setLibraryStatus("未选择文件夹"); return; }
      applyDesktopLibrary(records);
      setLibraryFolders(await listDesktopLibraryFolders());
      setPage("list");
      setNotice(`音乐目录已索引，共 ${records.length} 首歌曲`);
      setLibraryStatus(`扫描完成：当前媒体库共 ${records.length} 首歌曲`);
    } catch (error) {
      const message = operationError(error, "无法扫描音乐目录，请确认目录权限和文件格式");
      setNotice(message);
      setLibraryStatus(message);
    }
  };

  const syncLibrary = async (quiet = false) => {
    if (!isTauriRuntime()) return;
    try {
      if (!quiet) setLibraryStatus("正在扫描已添加的歌曲库文件夹，请稍候…");
      const [records, folders] = await Promise.all([syncDesktopLibrary(), listDesktopLibraryFolders()]);
      applyDesktopLibrary(records);
      setLibraryFolders(folders);
      if (!quiet) setNotice(`歌曲库已同步，共 ${records.length} 首歌曲`);
      if (!quiet) setLibraryStatus(`扫描完成：当前媒体库共 ${records.length} 首歌曲`);
    } catch (error) {
      const message = operationError(error, "歌曲库同步失败，请检查文件夹权限");
      setNotice(message);
      setLibraryStatus(message);
    }
  };

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const initial = window.setTimeout(() => { void syncLibrary(true); }, 3000);
    const timer = window.setInterval(() => { void syncLibrary(true); }, 5 * 60_000);
    return () => { window.clearTimeout(initial); window.clearInterval(timer); };
  }, []);

  const removeLibraryFolder = async (directory: string) => {
    if (!isTauriRuntime()) return;
    try {
      setLibraryStatus("正在移除歌曲库文件夹…");
      const records = await removeDesktopLibraryFolder(directory);
      applyDesktopLibrary(records);
      setLibraryFolders(await listDesktopLibraryFolders());
      setNotice("已移除歌曲库文件夹及其中歌曲");
      setLibraryStatus(`已移除，当前媒体库共 ${records.length} 首歌曲`);
    } catch (error) {
      const message = operationError(error, "无法移除歌曲库文件夹");
      setNotice(message);
      setLibraryStatus(message);
    }
  };

  const loadMatchedLyrics = async (selected: LocalTrack, request: number) => {
    if (!selected.nativePath || !isTauriRuntime()) return;
    try {
      const source = await loadDesktopTrackLyrics(selected.nativePath);
      const parsed = source ? parseLrc(source) : [];
      if (request !== lyricRequestRef.current) return;
      if (parsed.length) {
        setLyrics(parsed);
        setLyricOffset(0);
        setLyricState("ready");
        setNotice(`已自动匹配同名歌词 · ${parsed.length} 行`);
      } else {
        setLyrics([]);
        setLyricState("missing");
        setNotice("未找到可用的同名 LRC 歌词");
      }
    } catch {
      if (request !== lyricRequestRef.current) return;
      setLyrics([]);
      setLyricState("missing");
      setNotice("歌词读取失败，请重新扫描歌曲库");
    }
  };

  const startTrack = async (selected: LocalTrack) => {
    const audio = audioRef.current;
    if (!audio) return;
    const playbackRequest = ++playbackRequestRef.current;
    const lyricRequest = ++lyricRequestRef.current;
    saveProgressRef.current();
    setLyrics([]);
    setLyricOffset(0);
    setLyricState(selected.nativePath ? "loading" : "missing");
    pendingResumeRef.current = selected.nativePath && rememberProgress ? selected.progressMs ?? null : null;
    audio.src = selected.url;
    audio.load();
    setTrack({ title: selected.title, artist: selected.artist });
    setActiveTrackId(selected.id);
    setHasAudio(true);
    setPosition(0);
    setPage("player");
    void loadMatchedLyrics(selected, lyricRequest);
    if (selected.nativePath && isTauriRuntime()) void recordDesktopPlayback(selected.nativePath);
    ensureAudioGraph();
    try { await audio.play(); } catch { if (playbackRequest === playbackRequestRef.current) setNotice("音频已选中，点击播放按钮继续"); }
  };

  const playTrack = (selected: LocalTrack) => {
    const nextQueue = library.some((item) => item.id === selected.id) ? library : [...library, selected];
    setQueue(nextQueue.map((item) => item.id));
    void startTrack(selected);
  };

  const toggleFavorite = (id: string) => {
    setLibrary((items) => items.map((item) => {
      if (item.id !== id) return item;
      const next = { ...item, favorite: !item.favorite };
      if (next.nativePath && isTauriRuntime()) void persistDesktopFavorite(next.nativePath, next.favorite);
      return next;
    }));
  };

  const togglePlay = async () => {
    const audio = audioRef.current;
    if (!audio || !hasAudio) {
      setNotice("请先选择一个本地音频文件");
      revealControls();
      return;
    }
    ensureAudioGraph();
    if (audio.paused) {
      try { await audio.play(); } catch { setNotice("浏览器阻止播放，请再次点击播放按钮"); }
    } else {
      audio.pause();
    }
  };

  const seek = (event: MouseEvent<HTMLDivElement>) => {
    const audio = audioRef.current;
    if (!audio || !hasAudio || !duration) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    audio.currentTime = Math.max(0, Math.min(duration, ((event.clientX - bounds.left) / bounds.width) * duration));
    setPosition(audio.currentTime);
    revealControls();
  };

  const queueTracks = queue.map((id) => library.find((item) => item.id === id)).filter((item): item is LocalTrack => Boolean(item));

  const moveTrack = (direction: -1 | 1, naturalEnd = false) => {
    const audio = audioRef.current;
    if (!audio || !activeTrackId || !queueTracks.length) return;
    const currentIndex = queueTracks.findIndex((item) => item.id === activeTrackId);
    if (currentIndex < 0) return;
    if (direction === -1 && !naturalEnd && audio.currentTime > 3) {
      audio.currentTime = 0;
      setPosition(0);
      return;
    }
    if (naturalEnd && loopMode === "single") {
      audio.currentTime = 0;
      void audio.play();
      return;
    }
    let nextIndex = currentIndex + direction;
    if (loopMode === "shuffle" && queueTracks.length > 1) {
      do { nextIndex = Math.floor(Math.random() * queueTracks.length); } while (nextIndex === currentIndex);
    }
    if (nextIndex < 0 || nextIndex >= queueTracks.length) {
      if (loopMode === "all" || loopMode === "shuffle") nextIndex = nextIndex < 0 ? queueTracks.length - 1 : 0;
      else {
        audio.pause();
        setNotice(naturalEnd ? "队列播放完成" : "已经是队列边界");
        return;
      }
    }
    void startTrack(queueTracks[nextIndex]);
  };

  useEffect(() => { moveTrackRef.current = moveTrack; });

  const currentTime = hasAudio ? position + lyricOffset : position % (demoLyrics.length * 3.8);
  const lyricIndex = lyricIndexAt(lyrics, currentTime);
  const currentLyric = lyrics[lyricIndex]?.text ?? (hasAudio ? lyricState === "loading" ? "歌词加载中…" : lyricState === "missing" ? "未找到同名歌词" : "" : "");
  const progress = duration ? Math.min(position / duration, 1) : 0;
  const effectiveTheme = reduceMotion ? "wave" : theme;
  const showTheme = () => {
    if (effectiveTheme === "spatial") return <SpatialLyricsTheme analysisRef={analysisRef} lyrics={lyrics} lyricIndex={lyricIndex} />;
    if (effectiveTheme === "ocean") return <OceanGridTheme analysisRef={analysisRef} playing={playing} />;
    if (effectiveTheme === "wave") return <WaveTheme analysisRef={analysisRef} playing={playing} />;
    return <ParticlesTheme analysisRef={analysisRef} playing={playing} />;
  };

  return (
    <main className="player-shell" onPointerMove={revealControls} onPointerDown={revealControls}>
      {page === "player" ? <>
        <div className="ambient ambient-one" /><div className="ambient ambient-two" />
        <section className="visual-layer">{showTheme()}</section>
        {effectiveTheme !== "spatial" && <LyricGather key={currentLyric} text={currentLyric} />}

        <header className={`topbar ${controlsVisible ? "" : "is-hidden"}`}>
          <div className="track-meta">
            <span className="eyebrow">NANOMUSIC · DEMO PLAYER</span>
            <h1>{track.title}</h1>
            <p>{track.artist}</p>
          </div>
          <div className="top-actions">
            <button className="outline-button" onClick={() => setPage("home")}>缩小到主页</button>
            <button className="outline-button" onClick={() => setQueueOpen((open) => !open)}>队列 {queueTracks.length}</button>
          </div>
        </header>

        <aside className={`theme-dock ${controlsVisible ? "" : "is-hidden"}`} aria-label="视觉主题">
          {themes.map((item) => (
            <button key={item.id} className={theme === item.id ? "theme-button active" : "theme-button"} onClick={() => { setTheme(item.id); setReduceMotion(false); setNotice(`已切换至${item.label}特效`); }}>
              <span>{item.label}</span><small>{item.detail}</small>
            </button>
          ))}
        </aside>

        {queueOpen && <aside className="queue-drawer" aria-label="播放队列">
          <header><span>播放队列</span><button onClick={() => setQueueOpen(false)} aria-label="关闭队列">×</button></header>
          <p>{queueTracks.length} 首歌曲 · {loopLabels[loopMode]}</p>
          <div className="queue-list">{queueTracks.map((item, index) => <button key={item.id} className={item.id === activeTrackId ? "queue-item active" : "queue-item"} onClick={() => { void startTrack(item); setQueueOpen(false); }}><span>{item.id === activeTrackId && playing ? "▮▮" : index + 1}</span><span><strong>{item.title}</strong><small>{item.artist}</small></span></button>)}</div>
          {!queueTracks.length && <div className="queue-empty">从歌曲列表选择音乐后会出现在这里。</div>}
        </aside>}

        <p className={`notice ${controlsVisible ? "" : "is-hidden"}`}>{notice}</p>
        <section className={`controls ${controlsVisible ? "" : "is-hidden"}`} aria-label="播放控制">
          <button className="icon-button" title="上一首" onClick={() => moveTrack(-1)} disabled={library.length < 2}>⏮</button>
          <button className="play-button" onClick={togglePlay} aria-label={playing ? "暂停" : "播放"}>{playing ? "❚❚" : "▶"}</button>
          <button className="icon-button" title="下一首" onClick={() => moveTrack(1)} disabled={library.length < 2}>⏭</button>
          <div className="progress-wrap" role="slider" aria-valuemin={0} aria-valuemax={duration} aria-valuenow={position} onClick={seek}>
            <div className="progress-track"><div className="progress-fill" style={{ width: `${progress * 100}%` }} /><div className="progress-thumb" style={{ left: `${progress * 100}%` }} /></div>
          </div>
          <button className="offset-button" onClick={() => { setLyricOffset((value) => Number((value + 0.5).toFixed(1))); revealControls(); }} onContextMenu={(event) => { event.preventDefault(); setLyricOffset((value) => Number((value - 0.5).toFixed(1))); }}>
            偏移 {lyricOffset > 0 ? "+" : ""}{lyricOffset.toFixed(1)}s
          </button>
          <button className="offset-button" onClick={() => { const order: LoopMode[] = ["order", "all", "single", "shuffle"]; const next = order[(order.indexOf(loopMode) + 1) % order.length]; setLoopMode(next); setNotice(`已切换为${loopLabels[next]}`); }} title={loopLabels[loopMode]}>{loopMode === "order" ? "顺序" : loopMode === "all" ? "循环" : loopMode === "single" ? "单曲" : "随机"}</button>
          <span className="time-box">{readableTime(position)} / {readableTime(duration)}</span>
        </section>
      </> : <>
        <BrowseViews page={page} library={library} currentTrackId={activeTrackId} playing={playing} theme={theme} reduceMotion={reduceMotion} hideDelay={hideDelay} rememberProgress={rememberProgress} libraryFolders={libraryFolders} libraryStatus={libraryStatus} onNavigate={setPage} onImport={() => { void importMusic(); }} onPlayTrack={(selected) => { void playTrack(selected); }} onToggleFavorite={toggleFavorite} onTheme={(nextTheme) => { setTheme(nextTheme); setReduceMotion(false); }} onReduceMotion={setReduceMotion} onHideDelay={setHideDelay} onRememberProgress={setRememberProgress} onAddLibraryFolder={() => { void importMusic(); }} onSyncLibrary={() => { void syncLibrary(); }} onRemoveLibraryFolder={(directory) => { void removeLibraryFolder(directory); }} />
        {hasAudio && <button className="mini-player" onClick={() => setPage("player")}><CoverDot /><span><strong>{track.title}</strong><small>{track.artist}</small></span><span className="mini-state">{playing ? "❚❚" : "▶"}</span></button>}
      </>}

      <input ref={audioInputRef} className="file-input" type="file" accept="audio/*" onChange={loadAudio} />
    </main>
  );
}

function CoverDot() { return <span className="mini-cover">♫</span>; }

function LyricGather({ text }: { text: string }) {
  const characters = useMemo(() => [...text].map((character, index) => {
    if (character === " ") return { character, index, space: true, tx: 0, ty: 0, rotation: 0 };
    const angle = Math.random() * Math.PI * 2;
    const distance = 120 + Math.random() * 180;
    return { character, index, space: false, tx: Math.cos(angle) * distance, ty: Math.sin(angle) * distance, rotation: (Math.random() - 0.5) * 90 };
  }), [text]);
  if (!text) return null;
  return <div className="lyric-overlay lyric-gather" aria-live="polite">{characters.map((item) => item.space ? <span key={item.index}> </span> : <span key={item.index} className="lyric-char" style={{ "--tx": `${item.tx}px`, "--ty": `${item.ty}px`, "--rot": `${item.rotation}deg`, animationDelay: `${item.index * 0.03}s` } as React.CSSProperties}>{item.character}</span>)}</div>;
}
