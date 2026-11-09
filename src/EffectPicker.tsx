import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation, type SupportedLanguage } from "./i18n";
import PlayerIcon from "./PlayerIcon";
import type { VisualChoice, VisualPreview } from "./extensions/contracts/visuals";
import { chooseAnimatedPreviews, EFFECT_PREVIEW_ROTATION_MS } from "./lib/effectPreviewPolicy";
import { imageDecodingMode } from "./lib/imageDecodePolicy";

export default function EffectPicker({ open, themes, theme, reduceMotion, previewsActive = true, language, title, onSelect, onClose }: {
  open: boolean;
  themes: readonly VisualChoice[];
  title?: string;
  theme: VisualChoice["id"];
  reduceMotion: boolean;
  previewsActive?: boolean;
  language: SupportedLanguage;
  onSelect: (id: VisualChoice["id"]) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(language);
  const [mounted, setMounted] = useState(open);
  const [query, setQuery] = useState("");
  const [visibleAnimatedIds, setVisibleAnimatedIds] = useState<string[]>([]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [phase, setPhase] = useState(0);
  const [documentVisible, setDocumentVisible] = useState(!document.hidden);
  const [systemReduceMotion, setSystemReduceMotion] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const gridRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const restoreFocusRef = useRef(false);
  const reduceMotionRef = useRef(reduceMotion);
  reduceMotionRef.current = reduceMotion;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const visibleThemes = themes.filter(item => item.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const animatedKey = visibleThemes.filter(item => item.preview?.video).map(item => item.id).join("|");
  const motionEnabled = open && previewsActive && documentVisible && !reduceMotion && !systemReduceMotion;
  const animatedIds = chooseAnimatedPreviews(visibleAnimatedIds, [focusedId, hoveredId, theme], phase, motionEnabled);

  useEffect(() => {
    const visibility = () => setDocumentVisible(!document.hidden);
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const motion = () => setSystemReduceMotion(preference.matches);
    document.addEventListener("visibilitychange", visibility);
    preference.addEventListener("change", motion);
    return () => { document.removeEventListener("visibilitychange", visibility); preference.removeEventListener("change", motion); };
  }, []);

  useEffect(() => {
    const root = gridRef.current;
    if (!open || !root) { setVisibleAnimatedIds([]); return; }
    const inView = new Set<string>();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.animatedEffect!;
        if (entry.isIntersecting && entry.intersectionRatio >= .25) inView.add(id);
        else inView.delete(id);
      }
      const ids = animatedKey.split("|").filter(id => inView.has(id));
      setVisibleAnimatedIds(previous => previous.join("|") === ids.join("|") ? previous : ids);
    }, { root, threshold: .25 });
    root.querySelectorAll("[data-animated-effect]").forEach(element => observer.observe(element));
    return () => observer.disconnect();
  }, [open, animatedKey]);

  useEffect(() => {
    if (!motionEnabled || visibleAnimatedIds.length < 3) return;
    const timer = window.setInterval(() => setPhase(value => value + 1), EFFECT_PREVIEW_ROTATION_MS);
    return () => window.clearInterval(timer);
  }, [motionEnabled, visibleAnimatedIds.length]);

  useEffect(() => {
    if (open) {
      setMounted(true);
      setQuery("");
      setHoveredId(null);
      setFocusedId(null);
      setPhase(0);
      restoreFocusRef.current = false;
      previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      let focusFrame = 0;
      const frame = window.requestAnimationFrame(() => {
        focusFrame = window.requestAnimationFrame(() => {
          const active = gridRef.current?.querySelector<HTMLButtonElement>("[aria-pressed='true']");
          active?.scrollIntoView({ block: "nearest" });
          (active ?? closeRef.current)?.focus({ preventScroll: true });
        });
      });
      return () => { window.cancelAnimationFrame(frame); window.cancelAnimationFrame(focusFrame); };
    }
    const timer = window.setTimeout(() => {
      setMounted(false);
      if (restoreFocusRef.current && previousFocusRef.current?.isConnected) previousFocusRef.current.focus({ preventScroll: true });
    }, reduceMotionRef.current ? 0 : 260);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const escape = (event: globalThis.KeyboardEvent) => {
      const typing = event.target instanceof HTMLElement && event.target.matches("input, textarea, select");
      const toggle = event.key.toLowerCase() === "t" && !typing && !event.metaKey && !event.ctrlKey && !event.altKey;
      if (event.key !== "Escape" && !toggle) return;
      event.preventDefault();
      event.stopPropagation();
      restoreFocusRef.current = true;
      onCloseRef.current();
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, [open]);

  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    const buttons = [...(gridRef.current?.querySelectorAll<HTMLButtonElement>(".effect-choice") ?? [])];
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault();
    const columns = buttons.filter(button => button.offsetTop === buttons[0].offsetTop).length;
    const delta = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" ? -columns : columns;
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : Math.max(0, Math.min(buttons.length - 1, index + delta));
    buttons[next]?.focus({ preventScroll: true });
    buttons[next]?.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "instant" : "smooth" });
  };

  if (!mounted && !open) return null;
  return <section id="effect-picker" className={`effect-picker${open ? "" : " is-closing"}${reduceMotion ? " reduced" : ""}`} role="dialog" aria-labelledby="effect-picker-title" data-no-window-drag inert={!open || undefined}>
    <header className="effect-picker-header">
      <div><h2 id="effect-picker-title">{title ?? t("controls.effects")}</h2><p>{t("effects.count", { count: themes.length })}</p></div>
      <label className="effect-picker-search"><PlayerIcon name="search" /><input type="search" value={query} onChange={event => { setQuery(event.target.value); gridRef.current?.scrollTo({ top: 0 }); }} placeholder={t("effects.search")} aria-label={t("effects.search")} /></label>
      <button ref={closeRef} className="player-control-button effect-picker-close" onClick={() => { restoreFocusRef.current = true; onClose(); }} aria-label={t("effects.close")} title={t("effects.close")}><PlayerIcon name="close" /></button>
    </header>
    <div ref={gridRef} className="effect-picker-scroll" onKeyDown={moveFocus}>
      <div className="effect-picker-grid">
        {visibleThemes.map(item => <button key={item.id} className={`effect-choice${item.id === theme ? " is-selected" : ""}`} aria-label={item.label} aria-pressed={item.id === theme} title={item.label} onPointerEnter={() => setHoveredId(item.id)} onPointerLeave={() => setHoveredId(null)} onFocus={() => setFocusedId(item.id)} onBlur={() => setFocusedId(null)} onClick={() => { onSelect(item.id); restoreFocusRef.current = true; onClose(); }}>
          <EffectThumbnail item={item} animate={animatedIds.includes(item.id)} />
          {item.id === theme && <span className="effect-selected-mark" aria-hidden="true"><PlayerIcon name="check" /></span>}
          <span className="effect-choice-name">{item.label}</span>
        </button>)}
      </div>
      {!visibleThemes.length && <p className="effect-picker-empty" role="status">{t("effects.noMatches")}</p>}
    </div>
  </section>;
}

function EffectThumbnail({ item, animate }: { item: VisualChoice; animate: boolean }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const [inView, setInView] = useState(false);
  const hostRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const observer = new IntersectionObserver(entries => {
      setInView(entries.some(entry => entry.isIntersecting));
    }, { root: host.closest(".effect-picker-scroll"), rootMargin: "180px" });
    observer.observe(host);
    return () => observer.disconnect();
  }, []);
  const preview = item.preview;
  return <span ref={hostRef} className={`effect-thumbnail ${item.thumbnailClass}`} data-animated-effect={preview?.video ? item.id : undefined}>
    {inView && preview?.video && animate ? <AnimatedPreview preview={preview} animate={animate} />
      : inView && preview?.poster && failedUrl !== preview.poster
        ? <PosterImage url={preview.poster} onError={() => setFailedUrl(preview.poster)} />
        : <PlayerIcon name="effects" />}
  </span>;
}

function PosterImage({ url, onError }: { url: string; onError: () => void }) {
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const image = ref.current;
    if (image && image.getAttribute("src") !== url) image.src = url;
    return () => { image?.removeAttribute("src"); };
  }, [url]);
  return <img ref={ref} src={url} alt="" decoding={imageDecodingMode()} onError={onError} />;
}

function AnimatedPreview({ preview, animate }: { preview: VisualPreview; animate: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.defaultMuted = true;
    video.muted = true;
    video.volume = 0;
    if (video.getAttribute("poster") !== preview.poster) video.poster = preview.poster;
    if (animate && !failed) {
      if (video.getAttribute("src") !== preview.video) video.src = preview.video!;
      void video.play().catch(() => undefined);
    }
    else {
      video.pause();
      video.removeAttribute("src");
      video.removeAttribute("poster");
      video.load();
    }
    return () => {
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [animate, failed, preview.video, preview.poster]);
  return <video ref={videoRef} className="effect-built-in-preview" src={animate && !failed ? preview.video : undefined} poster={preview.poster} muted loop playsInline preload="none" disablePictureInPicture controlsList="nodownload noplaybackrate noremoteplayback" aria-hidden="true" onError={() => setFailed(true)} />;
}
