import { THEME_SKIN_DEFAULTS } from "../contracts/skinDefaults.ts";
import { prepareThemeMedia } from "../runtime/prepareMedia.ts";
import {
  startVisualAnimation,
  getVisualPolicy,
  subscribeVisualPolicy,
} from "../host/visualScheduling";
import {
  Component,
  useEffect,
  useSyncExternalStore,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type {
  ThemeHostSnapshot,
  ThemeSettings,
  VisualLayer,
} from "../contracts/theme.ts";
import type {
  ThemeLyricsV1,
  ThemeSkinV1,
} from "../contracts/theme.generated.ts";
import { resolveThemeValue as resolve } from "../package/validate.ts";
import { ThemeSession } from "../runtime/themeSession.ts";

const fonts = {
  system: "system-ui, sans-serif",
  sans: "Arial, sans-serif",
  serif: "Georgia, serif",
  mono: "ui-monospace, monospace",
};
const tokenProperties = {
  "surface.base": "--theme-surface-base",
  "surface.raised": "--theme-surface-raised",
  "text.primary": "--theme-text-primary",
  "text.secondary": "--theme-text-secondary",
  "accent.primary": "--theme-accent-primary",
  "border.subtle": "--theme-border-subtle",
} as const;
// Only host-defined properties are mapped. No selector, URL, CSS text or document mutation.
export function themeSkinStyle(
  skin: ThemeSkinV1 | undefined,
  settings: ThemeSettings,
): CSSProperties {
  const style: Record<string, string | number> = {
    backgroundColor: "var(--theme-surface-base, #101018)",
    color: "var(--theme-text-primary, #eeeef5)",
  };
  for (const [token, property] of Object.entries(tokenProperties)) {
    const value =
      skin?.tokens[token as keyof typeof tokenProperties] ??
      THEME_SKIN_DEFAULTS[token as keyof typeof THEME_SKIN_DEFAULTS];
    style[property] = resolve(value, settings);
  }
  style.fontFamily = fonts[skin?.tokens["font.family"] ?? "system"];
  style["--theme-font-scale"] = resolve(
    skin?.tokens["font.scale"] ?? 1,
    settings,
  );
  style["--theme-radius"] =
    `${resolve(skin?.tokens["radius.scale"] ?? 12, settings)}px`;
  style["--theme-spacing"] =
    { compact: 8, normal: 12, relaxed: 16 }[
      skin?.tokens["spacing.scale"] ?? "normal"
    ] + "px";
  return style as CSSProperties;
}

export function DeclarativeLyrics({
  definition,
  settings,
  snapshot,
  reducedMotion = false,
  useHostActiveIndex = false,
}: {
  definition: ThemeLyricsV1;
  useHostActiveIndex?: boolean;
  settings: ThemeSettings;
  snapshot: ThemeHostSnapshot;
  reducedMotion?: boolean;
}) {
  const lyrics = snapshot.lyrics;
  let active = lyrics?.activeIndex ?? null;
  if (lyrics && snapshot.media && !useHostActiveIndex) {
    active = null;
    for (
      let i = 0;
      i < lyrics.lines.length &&
      lyrics.lines[i].startSeconds <= snapshot.media.positionSeconds;
      i++
    )
      active = i;
  }
  const style = definition.style,
    count = style.contextLines ?? 1;
  const lines =
    active === null
      ? []
      : lyrics!.lines.slice(Math.max(0, active - count), active + count + 1);
  const first = Math.max(0, (active ?? 0) - count);
  return (
    <div
      data-template={definition.template}
      style={{
        position: "absolute",
        inset: 0,
        display: "flex",
        flexDirection: "column",
        justifyContent:
          definition.template === "bottom-v1" ? "flex-end" : "center",
        alignItems: "center",
        textAlign: "center",
        padding: "5%",
        boxSizing: "border-box",
        fontFamily: fonts[style.fontFamily ?? "system"],
        fontSize: `clamp(16px, 4vw, ${resolve(style.fontSize ?? 36, settings)}px)`,
        fontWeight: style.fontWeight ?? 600,
        lineHeight: resolve(style.lineHeight ?? 1.4, settings),
        background: `rgba(0,0,0,${resolve(style.backgroundOpacity ?? 0, settings)})`,
      }}
    >
      {lines.map((line, index) => (
        <div
          key={`${lyrics!.revision}/${index + first}`}
          data-current={index + first === active}
          style={{
            maxWidth: "100%",
            overflowWrap: "anywhere",
            whiteSpace: "pre-wrap",
            color: resolve(
              index + first === active
                ? (style.color ?? "#ffffff")
                : (style.contextColor ?? "#b9b9c9"),
              settings,
            ),
            opacity: index + first === active ? 1 : 0.7,
            transition:
              reducedMotion || style.transition === "none"
                ? undefined
                : "color 180ms, opacity 180ms, transform 180ms",
            transform:
              !reducedMotion && style.transition === "slide"
                ? `translateY(${index + first === active ? 0 : index + first < (active ?? 0) ? -4 : 4}px)`
                : undefined,
          }}
        >
          {line.text}
        </div>
      ))}
    </div>
  );
}
function AudioNode({
  layer,
  settings,
  snapshot,
}: {
  layer: Extract<VisualLayer, { type: "waveform" | "spectrum-bars" }>;
  settings: ThemeSettings;
  snapshot: ThemeHostSnapshot;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    // Aggregate allocation is bounded by validation; each backing store <= 1080p.
    const bounds = canvas.getBoundingClientRect(),
      scale = Math.min(
        devicePixelRatio || 1,
        1920 / Math.max(bounds.width, 1),
        1080 / Math.max(bounds.height, 1),
      );
    const width = Math.max(1, Math.floor(bounds.width * scale)),
      height = Math.max(1, Math.floor(bounds.height * scale));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const context = canvas.getContext("2d");
    if (!context) return;
    context.clearRect(0, 0, width, height);
    context.fillStyle = context.strokeStyle = resolve(layer.color, settings);
    const bands = snapshot.audio.bands;
    if (layer.type === "spectrum-bars") {
      const count = layer.bars ?? 32,
        unit = width / count;
      for (let i = 0; i < count; i++) {
        const value = bands[Math.floor((i / count) * 64)] ?? 0;
        const h = Math.max(2, value * height);
        context.fillRect(i * unit + unit * 0.12, height - h, unit * 0.76, h);
      }
    } else {
      context.lineWidth = resolve(layer.lineWidth ?? 2, settings) * scale;
      context.beginPath();
      // v1 waveform is a fixed 64-band envelope, never raw PCM or microphone data.
      for (let i = 0; i < 64; i++) {
        const x = (i / 63) * width,
          y = height / 2 + (i % 2 ? 1 : -1) * (bands[i] ?? 0) * height * 0.45;
        if (i) context.lineTo(x, y);
        else context.moveTo(x, y);
      }
      context.stroke();
    }
  }, [layer, settings, snapshot]);
  return (
    <canvas
      ref={ref}
      style={{ width: "100%", height: "100%" }}
      aria-hidden="true"
    />
  );
}
function VideoNode({
  url,
  playing,
  fit,
  fail,
}: {
  url: string;
  playing: boolean;
  fit: "cover" | "contain";
  fail: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const failureRef = useRef(fail);
  failureRef.current = fail;
  useEffect(() => {
    const video = ref.current!;
    video.muted = true;
    video.defaultMuted = true;
    video.volume = 0;
    if (playing)
      void video.play().catch((error) => {
        if (error?.name !== "AbortError" && video.isConnected)
          failureRef.current();
      });
    else video.pause();
  }, [url, playing]);
  useEffect(() => {
    const video = ref.current!;
    const timer = setTimeout(() => {
      if (video.readyState < 2) failureRef.current();
    }, 5000);
    return () => {
      clearTimeout(timer);
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [url]);
  return (
    <video
      ref={ref}
      src={url}
      muted
      loop
      playsInline
      preload="auto"
      onError={fail}
      style={{ width: "100%", height: "100%", objectFit: fit }}
      aria-hidden="true"
    />
  );
}

function DeclarativeThemeView({
  session,
  visualId,
  skinId,
  lyricsId,
  active = true,
  reducedMotion = false,
  onFailure,
  onReady,
  transparent = false,
  children,
}: {
  session: ThemeSession;
  visualId?: string;
  skinId?: string;
  lyricsId?: string;
  active?: boolean;
  reducedMotion?: boolean;
  onFailure?: (reason: string) => void;
  onReady?: () => void;
  transparent?: boolean;
  children?: ReactNode;
}) {
  const [urls, setUrls] = useState<Record<string, string>>({}),
    [failure, setFailure] = useState<string>(),
    [preparing, setPreparing] = useState(true),
    [snapshot, setSnapshot] = useState<ThemeHostSnapshot>(() =>
      session.readFrame(),
    );
  const [visible, setVisible] = useState(!document.hidden);
  const failureCallback = useRef(onFailure);
  failureCallback.current = onFailure;
  const readyCallback = useRef(onReady);
  readyCallback.current = onReady;
  const pkg = session.package,
    visual = visualId ? pkg.visuals.get(visualId) : undefined;
  const entry = pkg.formatVersion === 1 ? pkg.manifest.contributions.visuals?.find(
    (item) => item.id === visualId,
  ) : undefined;
  const hostActive = useSyncExternalStore(
    subscribeVisualPolicy,
    () => getVisualPolicy()?.active ?? true,
    () => true,
  );
  const running = active && visible && hostActive;
  const settings = session.settings;
  const fail = useRef(() => {
    setFailure("RUNTIME_FAILED");
    failureCallback.current?.("RUNTIME_FAILED");
  });
  fail.current = () => {
    setFailure("RUNTIME_FAILED");
    failureCallback.current?.("RUNTIME_FAILED");
  };
  useEffect(() => {
    const listener = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", listener);
    return () => document.removeEventListener("visibilitychange", listener);
  }, []);
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setPreparing(true);
    const timer = setTimeout(() => {
      cancelled = true;
      controller.abort();
      session.releaseAssets();
      setFailure("PREPARE_TIMEOUT");
      setPreparing(false);
      failureCallback.current?.("PREPARE_TIMEOUT");
    }, 5000);
    setFailure(undefined);
    setUrls({});
    const paths = new Set<string>();
    if (entry?.poster) paths.add(entry.poster);
    visual?.layers.forEach((layer) => {
      if (
        layer.type === "image" ||
        (layer.type === "video" &&
          !reducedMotion &&
          session.has("media.current"))
      )
        paths.add(layer.asset);
    });
    // Sequential preparation respects the instance's eight-request ceiling even for 32 layers.
    void (async () => {
      const values: Record<string, string> = {};
      for (const path of paths) {
        values[path] = await session.asset(path);
        if (cancelled) return;
        await prepareThemeMedia(
          values[path],
          session.package.files.get(path)!.mime,
          controller.signal,
        );
        if (path === entry?.poster && !cancelled)
          setUrls({ [path]: values[path] });
      }
      if (!cancelled) {
        clearTimeout(timer);
        setUrls(values);
        setPreparing(false);
        readyCallback.current?.();
      }
    })().catch((error) => {
      if (!cancelled) {
        clearTimeout(timer);
        setPreparing(false);
        setFailure(error.code ?? "RESOURCE_MISSING");
        failureCallback.current?.(error.code ?? "RESOURCE_MISSING");
      }
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
      session.releaseAssets();
    };
  }, [session, visual, entry, reducedMotion]);
  useEffect(() => {
    let last = -Infinity;
    try {
      if (running) session.resume();
      else session.suspend();
    } catch {
      return;
    }
    const tick = (time: number) => {
      if (time - last >= 1000 / 30) {
        last = time;
        try {
          setSnapshot(session.readFrame());
        } catch {
          setFailure("CANCELLED");
          return;
        }
      }
    };
    return running ? startVisualAnimation(tick) : undefined;
  }, [session, running]);
  const usePoster =
    preparing ||
    failure ||
    (visual?.layers.some((layer) => layer.type === "video") &&
      (reducedMotion || !session.has("media.current")));
  const poster =
    entry?.fallback === "poster" && entry.poster && urls[entry.poster];
  const lyric = lyricsId ? pkg.lyrics.get(lyricsId) : undefined;
  return (
    <div
      data-declarative-theme
      data-fallback={usePoster ? (failure ?? "STATIC_FALLBACK") : undefined}
      style={{
        ...themeSkinStyle(skinId ? pkg.skins.get(skinId) : undefined, settings),
        ...(transparent ? { backgroundColor: "transparent" } : {}),
        position: "relative",
        width: "100%",
        height: "100%",
        isolation: "isolate",
        overflow: "hidden",
        pointerEvents: "none",
        contain: "layout paint style",
      }}
    >
      {usePoster ? (
        poster ? (
          <img
            src={poster}
            alt=""
            style={{ width: "100%", height: "100%", objectFit: "cover" }}
            onError={() => setUrls({})}
          />
        ) : (
          <div
            data-core-fallback
            style={{
              position: "absolute",
              inset: 0,
              background: "linear-gradient(145deg,#17223d,#38254e)",
            }}
          />
        )
      ) : (
        visual?.layers.map((layer) => {
          const [x, y, w, h] = layer.rect ?? [0, 0, 1, 1];
          return (
            <div
              key={layer.id}
              data-node={layer.type}
              style={{
                position: "absolute",
                left: `${x * 100}%`,
                top: `${y * 100}%`,
                width: `${w * 100}%`,
                height: `${h * 100}%`,
                opacity: resolve(layer.opacity ?? 1, settings),
                overflow: "hidden",
              }}
            >
              {layer.type === "solid" ? (
                <div
                  style={{
                    width: "100%",
                    height: "100%",
                    backgroundColor: resolve(layer.color, settings),
                  }}
                />
              ) : layer.type === "image" ? (
                urls[layer.asset] && (
                  <img
                    src={urls[layer.asset]}
                    alt=""
                    onError={() => fail.current()}
                    style={{
                      width: "100%",
                      height: "100%",
                      objectFit: layer.fit ?? "cover",
                    }}
                  />
                )
              ) : layer.type === "video" ? (
                urls[layer.asset] &&
                running && (
                  <VideoNode
                    url={urls[layer.asset]}
                    playing={Boolean(snapshot.media?.playing)}
                    fit={layer.fit ?? "cover"}
                    fail={() => fail.current()}
                  />
                )
              ) : layer.type === "waveform" ||
                layer.type === "spectrum-bars" ? (
                <AudioNode
                  layer={layer}
                  settings={settings}
                  snapshot={
                    reducedMotion
                      ? {
                          ...snapshot,
                          audio: {
                            ...snapshot.audio,
                            bands: Array(64).fill(0),
                          },
                        }
                      : snapshot
                  }
                />
              ) : (
                <DeclarativeLyrics
                  definition={{
                    formatVersion: 1,
                    template: layer.template,
                    style: layer.style,
                  }}
                  settings={settings}
                  snapshot={snapshot}
                  reducedMotion={reducedMotion}
                />
              )}
            </div>
          );
        })
      )}
      {children}
      {lyric && entry?.lyricMode !== "integrated" && (
        <DeclarativeLyrics
          definition={lyric}
          settings={settings}
          snapshot={snapshot}
          reducedMotion={reducedMotion}
        />
      )}
    </div>
  );
}

class ThemeBoundary extends Component<
  {
    identity: string;
    session: ThemeSession;
    children: ReactNode;
    onFailure?: (reason: string) => void;
  },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onFailure?.("RUNTIME_FAILED");
  }
  componentDidUpdate(
    previous: Readonly<{
      identity: string;
      session: ThemeSession;
      children: ReactNode;
    }>,
  ) {
    if (
      (previous.identity !== this.props.identity ||
        previous.session !== this.props.session) &&
      this.state.failed
    )
      this.setState({ failed: false });
  }
  render() {
    return this.state.failed ? (
      <div
        data-core-fallback
        role="status"
        style={{ height: "100%", background: "#17223d", color: "#fff" }}
      >
        主题已停止，使用宿主默认画面
      </div>
    ) : (
      this.props.children
    );
  }
}
export function DeclarativeTheme(
  props: Parameters<typeof DeclarativeThemeView>[0],
) {
  return (
    <ThemeBoundary
      session={props.session}
      onFailure={props.onFailure}
      identity={`${props.session.package.digest}/${props.visualId}/${props.skinId}/${props.lyricsId}`}
    >
      <DeclarativeThemeView {...props} />
    </ThemeBoundary>
  );
}
