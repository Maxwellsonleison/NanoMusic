import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent, MouseEvent } from "react";
import OceanGridTheme from "./themes/OceanGridTheme";
import ParticlesTheme from "./themes/ParticlesTheme";
import SpatialLyricsTheme from "./themes/SpatialLyricsTheme";
import WaveTheme from "./themes/WaveTheme";
import BrowseViews from "./BrowseViews";
import type { AppPage, LocalTrack } from "./BrowseViews";
import { demoLyrics, lyricIndexAt, parseLrc } from "./lib/lyrics";
import { readPreference, writePreference } from "./lib/preferences";
import type { AnalysisFrame, LyricLine, ThemeId } from "./types";

const themes: Array<{ id: ThemeId; label: string; detail: string }> = [
  { id: "spatial", label: "空间歌词", detail: "Three.js" },
  { id: "ocean", label: "海浪网格", detail: "Canvas" },
  { id: "wave", label: "波形", detail: "Canvas" },
  { id: "particles", label: "粒子", detail: "Canvas" },
];

const createFrame = (): AnalysisFrame => ({
  frequency: new Uint8Array(128),
  timeDomain: new Uint8Array(128),
  energy: 0,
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

export default function App() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const objectUrlsRef = useRef<string[]>([]);
  const demoStartedRef = useRef(performance.now());
  const analysisRef = useRef<AnalysisFrame>(createFrame());
  const audioInputRef = useRef<HTMLInputElement>(null);
  const lyricInputRef = useRef<HTMLInputElement>(null);
  const hideTimerRef = useRef<number | null>(null);
  const moveTrackRef = useRef<(direction: -1 | 1, naturalEnd?: boolean) => void>(() => undefined);

  const [theme, setTheme] = useState<ThemeId>("spatial");
  const [lyrics, setLyrics] = useState<LyricLine[]>(demoLyrics);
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
  const [activeTrackId, setActiveTrackId] = useState<string>();
  const [reduceMotion, setReduceMotion] = useState(false);
  const [hideDelay, setHideDelay] = useState<number | null>(3000);
  const [queue, setQueue] = useState<string[]>([]);
  const [queueOpen, setQueueOpen] = useState(false);
  const [loopMode, setLoopMode] = useState<LoopMode>("all");
  const [preferencesReady, setPreferencesReady] = useState(false);

  const ensureAudioGraph = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!audioContextRef.current) {
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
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

  useEffect(() => {
    const audio = new Audio();
    audio.preload = "metadata";
    audioRef.current = audio;
    const onPlay = () => { setPlaying(true); setNotice("正在播放 · 移动鼠标或轻触画面可呼出控件"); };
    const onPause = () => setPlaying(false);
    const onMetadata = () => setDuration(audio.duration || 0);
    const onEnded = () => moveTrackRef.current(1, true);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("loadedmetadata", onMetadata);
    audio.addEventListener("ended", onEnded);
    return () => {
      audio.pause();
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("loadedmetadata", onMetadata);
      audio.removeEventListener("ended", onEnded);
      audioContextRef.current?.close();
      objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    const restore = async () => {
      try {
        const [savedTheme, savedReduceMotion, savedHideDelay, savedLoopMode] = await Promise.all([
          readPreference<ThemeId>("theme"), readPreference<boolean>("reduceMotion"), readPreference<number | null>("hideDelay"), readPreference<LoopMode>("loopMode"),
        ]);
        if (disposed) return;
        if (savedTheme) setTheme(savedTheme);
        if (typeof savedReduceMotion === "boolean") setReduceMotion(savedReduceMotion);
        if (savedHideDelay === null || typeof savedHideDelay === "number") setHideDelay(savedHideDelay);
        if (savedLoopMode) setLoopMode(savedLoopMode);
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
    ]);
  }, [hideDelay, loopMode, preferencesReady, reduceMotion, theme]);

  useEffect(() => {
    let animation = 0;
    let lastUiUpdate = 0;
    const tick = (now: number) => {
      const analyser = analyserRef.current;
      if (analyser) {
        analyser.getByteFrequencyData(analysisRef.current.frequency);
        analyser.getByteTimeDomainData(analysisRef.current.timeDomain);
        let total = 0;
        for (let index = 1; index < 12; index += 1) total += analysisRef.current.frequency[index] ?? 0;
        const target = total / 11 / 255;
        analysisRef.current.energy += (target - analysisRef.current.energy) * 0.14;
      } else {
        analysisRef.current.energy *= 0.92;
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

  const loadAudio = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file || !audioRef.current) return;
    const url = URL.createObjectURL(file);
    objectUrlsRef.current.push(url);
    audioRef.current.src = url;
    audioRef.current.load();
    const meta = fileNameToMeta(file.name);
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

  const startTrack = async (selected: LocalTrack) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.src = selected.url;
    audio.load();
    setTrack({ title: selected.title, artist: selected.artist });
    setActiveTrackId(selected.id);
    setHasAudio(true);
    setPosition(0);
    setPage("player");
    ensureAudioGraph();
    try { await audio.play(); } catch { setNotice("音频已选中，点击播放按钮继续"); }
  };

  const playTrack = (selected: LocalTrack) => {
    const nextQueue = library.some((item) => item.id === selected.id) ? library : [...library, selected];
    setQueue(nextQueue.map((item) => item.id));
    void startTrack(selected);
  };

  const toggleFavorite = (id: string) => {
    setLibrary((items) => items.map((item) => item.id === id ? { ...item, favorite: !item.favorite } : item));
  };

  const loadLyrics = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseLrc(String(reader.result ?? ""));
      if (parsed.length) {
        setLyrics(parsed);
        setNotice(`已加载 ${parsed.length} 行歌词：${file.name}`);
      } else {
        setNotice("没有识别到有效 LRC 时间标签，仍在使用演示歌词");
      }
    };
    reader.readAsText(file);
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
  const currentLyric = lyrics[lyricIndex]?.text ?? "";
  const progress = duration ? Math.min(position / duration, 1) : 0;
  const effectiveTheme = reduceMotion ? "wave" : theme;
  const showTheme = () => {
    if (effectiveTheme === "spatial") return <SpatialLyricsTheme analysisRef={analysisRef} lyrics={lyrics} lyricIndex={lyricIndex} />;
    if (effectiveTheme === "ocean") return <OceanGridTheme analysisRef={analysisRef} />;
    if (effectiveTheme === "wave") return <WaveTheme analysisRef={analysisRef} />;
    return <ParticlesTheme analysisRef={analysisRef} />;
  };

  return (
    <main className="player-shell" onPointerMove={revealControls} onPointerDown={revealControls}>
      {page === "player" ? <>
        <div className="ambient ambient-one" /><div className="ambient ambient-two" />
        <section className="visual-layer">{showTheme()}</section>
        {effectiveTheme !== "spatial" && <div className="lyric-overlay" aria-live="polite">{currentLyric}</div>}

        <header className={`topbar ${controlsVisible ? "" : "is-hidden"}`}>
          <div className="track-meta">
            <span className="eyebrow">NANOMUSIC · DEMO PLAYER</span>
            <h1>{track.title}</h1>
            <p>{track.artist}</p>
          </div>
          <div className="top-actions">
            <button className="outline-button" onClick={() => setPage("home")}>缩小到主页</button>
            <button className="outline-button" onClick={() => setQueueOpen((open) => !open)}>队列 {queueTracks.length}</button>
            <button className="outline-button" onClick={() => audioInputRef.current?.click()}>选择音频</button>
            <button className="outline-button" onClick={() => lyricInputRef.current?.click()}>选择 LRC</button>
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
        <BrowseViews page={page} library={library} currentTrackId={activeTrackId} playing={playing} theme={theme} reduceMotion={reduceMotion} hideDelay={hideDelay} onNavigate={setPage} onImport={() => audioInputRef.current?.click()} onPlayTrack={(selected) => { void playTrack(selected); }} onToggleFavorite={toggleFavorite} onTheme={(nextTheme) => { setTheme(nextTheme); setReduceMotion(false); }} onReduceMotion={setReduceMotion} onHideDelay={setHideDelay} />
        {hasAudio && <button className="mini-player" onClick={() => setPage("player")}><CoverDot /><span><strong>{track.title}</strong><small>{track.artist}</small></span><span className="mini-state">{playing ? "❚❚" : "▶"}</span></button>}
      </>}

      <input ref={audioInputRef} className="file-input" type="file" accept="audio/*" onChange={loadAudio} />
      <input ref={lyricInputRef} className="file-input" type="file" accept=".lrc,.txt,text/plain" onChange={loadLyrics} />
    </main>
  );
}

function CoverDot() { return <span className="mini-cover">♫</span>; }
