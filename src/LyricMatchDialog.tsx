import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { LocalTrack } from "./BrowseViews";
import { listenForPluginQueryExpiry, pluginCapabilities, pluginSourceScope, queryHasCurrentScope, themeManager, type PluginQuery } from "./extensions/manager/themeManager";
import limits from "./extensions/contracts/plugin-api2-limits.json";
import { useTranslation, type TranslationKey } from "./i18n";
import { downloadOnlineLyrics, loadDesktopTrackLyrics, searchMoreOnlineLyrics, searchOnlineLyrics, type OnlineLyricCandidate } from "./lib/desktopLibrary";
import { parseLrc } from "./lib/lyrics";
import { runtimePlatform } from "./lib/platform";
import type { LyricLine } from "./types";

type SourceCandidate = Pick<OnlineLyricCandidate, "id" | "title" | "artist" | "album" | "durationMs"> & { source: "plugin" };
type Candidate = OnlineLyricCandidate | SourceCandidate;

const sourceErrorKeys = new Map<string, TranslationKey>([
  ["BUSY", "lyrics.match.busy"],
  ["CANCELLED", "lyrics.match.cancelled"],
  ["TIMEOUT", "lyrics.match.timeout"],
  ["RESOURCE_LIMIT", "lyrics.match.resourceLimit"],
  ["INVALID_RESULT", "lyrics.match.invalidResult"],
  ["RUNTIME_FAILED", "lyrics.match.runtimeFailed"],
  ["INTEGRITY_ERROR", "lyrics.match.integrity"],
  ["PERMISSION_DENIED", "lyrics.match.permission"],
  ["SOURCE_UNAVAILABLE", "lyrics.match.offline"],
  ["AUTH_REQUIRED", "lyrics.match.signIn"],
  ["REVISION_CONFLICT", "lyrics.match.revision"],
]);

function formatDuration(value?: number) {
  if (!value) return "";
  return `${Math.floor(value / 60000)}:${String(Math.floor(value / 1000) % 60).padStart(2, "0")}`;
}

function errorText(error: unknown) {
  return typeof error === "object" && error && "message" in error ? String(error.message) : String(error);
}

export default function LyricMatchDialog({ track, language, onClose, onSaved }: {
  track: LocalTrack;
  language: string;
  onClose: () => void;
  onSaved: (lyrics: LyricLine[]) => void;
}) {
  const { t } = useTranslation(language);
  const snapshot = useSyncExternalStore(themeManager.subscribe, () => themeManager.snapshot);
  const sources = snapshot.state.safeMode || snapshot.readOnly ? [] : snapshot.state.packages.flatMap(entry => {
    if (!entry.enabled || entry.quarantined || entry.sourceRetry || !entry.current) return [];
    const manifest = snapshot.reports[entry.current]?.plugin;
    if (!pluginCapabilities(snapshot).audioSources
      && manifest?.contributions.some(item => item.type === "source.download")) return [];
    return (manifest?.contributions ?? []).flatMap(item => item.type === "source.lyrics" ? [{
      key: `${entry.id}/${item.id}`,
      package: entry.id,
      id: item.id,
      name: item.name[language] ?? item.name.en ?? Object.values(item.name)[0] ?? item.id,
    }] : []);
  });
  const [sourceKey, setSourceKey] = useState("");
  const source = sources.find(item => item.key === sourceKey);
  const scope = pluginSourceScope(snapshot, source?.package);
  const [artist, setArtist] = useState(track.artist);
  const [title, setTitle] = useState(track.title);
  const [album, setAlbum] = useState(track.album ?? "");
  const [results, setResults] = useState<Candidate[]>([]);
  const [busy, setBusy] = useState<"search" | "preview" | "apply">();
  const [primarySource, setPrimarySource] = useState<OnlineLyricCandidate["source"]>();
  const [searchedMore, setSearchedMore] = useState(false);
  const [preview, setPreview] = useState<{ id: string; lyrics: LyricLine[] }>();
  const [message, setMessage] = useState("");
  const query = useRef<PluginQuery | undefined>(undefined);
  const cancellation = useRef<Promise<void>>(Promise.resolve());
  const sequence = useRef(0);

  function cancelQuery() {
    const token = query.current?.id;
    query.current = undefined;
    if (token) {
      cancellation.current = themeManager.sourceRequest<void>("sourceCancel", { query: token }).catch(() => undefined);
    }
    return cancellation.current;
  }

  useEffect(() => () => {
    sequence.current += 1;
    cancelQuery();
  }, []);

  function resetResults() {
    sequence.current += 1;
    const stopped = cancelQuery();
    setResults([]);
    setPreview(undefined);
    setBusy(undefined);
    setMessage("");
    return stopped;
  }

  useEffect(() => listenForPluginQueryExpiry(token => {
    if (query.current?.id !== token) return;
    query.current = undefined;
    resetResults();
    setMessage(t("lyrics.match.expired"));
  }), [t]);

  useEffect(() => {
    if (sourceKey && !source) {
      resetResults();
      setSourceKey("");
      setMessage(t("lyrics.match.unavailable"));
    } else if (query.current && !queryHasCurrentScope(query.current)) {
      resetResults();
      setMessage(t("lyrics.match.changed"));
    }
  }, [snapshot, sourceKey, Boolean(source), t]);

  async function run(operation: "search" | "preview" | "apply", work: (current: () => boolean) => Promise<void>, activeQuery?: PluginQuery) {
    const id = ++sequence.current;
    const current = () => sequence.current === id && (!activeQuery || queryHasCurrentScope(activeQuery));
    setBusy(operation);
    setMessage("");
    try {
      await work(current);
    } catch (error) {
      if (current()) {
        const code = activeQuery && typeof error === "object" && error && "code" in error ? error.code : undefined;
        const key = typeof code === "string" ? sourceErrorKeys.get(code) : undefined;
        setMessage(key ? t(key) : errorText(error));
      }
    } finally {
      if (sequence.current === id) setBusy(undefined);
    }
  }

  function search() {
    const active = source && scope && track.nativePath
      ? { id: crypto.randomUUID(), packageId: source.package, scope } : undefined;
    if (sourceKey && !active) return;
    const stopped = resetResults();
    setSearchedMore(false);
    return run("search", async current => {
      let candidates: Candidate[];
      if (source && active) {
        await stopped;
        if (!current()) return;
        query.current = active;
        const response = await themeManager.sourceRequest<Omit<SourceCandidate, "source">[]>("sourceSearch", {
          query: active.id, package: source.package, source: source.id, path: track.nativePath, artist, title, album,
        });
        candidates = response.map(item => ({ ...item, source: "plugin" }));
      } else {
        const result = await searchOnlineLyrics(artist, title, album);
        if (current()) setPrimarySource(result.source);
        candidates = result.candidates;
      }
      if (current()) {
        setResults(candidates);
        if (!candidates.length) setMessage(t("lyrics.match.noResults"));
      }
    }, active);
  }

  function searchMore() {
    setSearchedMore(true);
    return run("search", async current => {
      const candidates = await searchMoreOnlineLyrics(artist, title, album);
      if (!current()) return;
      setResults(existing => [...candidates, ...existing]);
      if (!candidates.length) setMessage(t("lyrics.match.noMore"));
    });
  }

  function selectCandidate(candidate: Candidate) {
    if (candidate.source === "plugin") {
      const active = query.current;
      if (!active || !queryHasCurrentScope(active)) return;
      return run("preview", async current => {
        const result = await themeManager.sourceRequest<{ previewId: string; content: string }>("sourceFetch", {
          query: active.id, candidate: candidate.id,
        });
        const lyrics = parseLrc(result.content);
        if (current()) setPreview({ id: result.previewId, lyrics });
      }, active);
    }
    const path = track.nativePath;
    if (!path) return;
    return run("apply", async current => {
      await downloadOnlineLyrics(path, candidate.source, candidate.id);
      const content = await loadDesktopTrackLyrics(path);
      const lyrics = content ? parseLrc(content) : [];
      if (!lyrics.length) throw new Error(t("lyrics.match.noTimeline"));
      if (current()) { onSaved(lyrics); onClose(); }
    });
  }

  function apply() {
    const active = query.current;
    if (!preview || !active || !queryHasCurrentScope(active)) return;
    return run("apply", async current => {
      await themeManager.sourceRequest("sourceApply", { query: active.id, preview: preview.id });
      if (current()) {
        query.current = undefined;
        onSaved(preview.lyrics);
        onClose();
      }
    }, active);
  }

  const android = runtimePlatform() === "android";
  const resultStatus = results.length
    ? [
        t("lyrics.match.count", { count: results.length }),
        source && t("lyrics.match.ttl", { minutes: limits.queryTtlSecs / 60 }),
      ].filter(Boolean).join(" · ")
    : t("lyrics.match.instructions");
  return <div className={`lyric-match-backdrop${android ? " lyric-match-screen" : ""}`} role="presentation"
    onMouseDown={event => { if (event.target === event.currentTarget && (!busy || source && busy !== "apply")) onClose(); }}>
    <section className="lyric-match-dialog" role="dialog" aria-modal="true" aria-label={t("lyrics.match.title")}>
      <header><div><p className="section-kicker">{t(source ? "lyrics.match.source" : "lyrics.match.online")}</p><h2>{t("lyrics.match.title")}</h2>
        <p>{t(source ? "lyrics.match.sourceHint" : "lyrics.match.builtinHint")}</p></div>
        <button onClick={onClose} disabled={Boolean(busy && (!source || busy === "apply"))} aria-label={t("common.close")}>×</button></header>
      <div className="lyric-match-fields">
        <label><span>{t("lyrics.match.artist")}</span><input name="artist" value={artist} onChange={event => { resetResults(); setArtist(event.target.value); }} placeholder={t("lyrics.match.optional")} /></label>
        <label><span>{t("lyrics.match.track")}</span><input name="title" value={title} onChange={event => { resetResults(); setTitle(event.target.value); }} placeholder={t("lyrics.match.optional")} autoFocus={!android} /></label>
        <label><span>{t("lyrics.match.album")}</span><input name="album" value={album} onChange={event => { resetResults(); setAlbum(event.target.value); }} placeholder={t("lyrics.match.optional")} /></label>
      </div>
      <div className="lyric-match-toolbar">
        {Boolean(sources.length && track.nativePath) && <label className="lyric-source-choice">{t("lyrics.match.source")}
          <select value={source?.key ?? ""} onChange={event => { resetResults(); setSourceKey(event.target.value); }}>
            <option value="">{t("lyrics.match.builtin")}</option>
            {sources.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
          </select>
        </label>}
        <span role="status">{message || resultStatus}</span>
        {!source && results.length > 0 && primarySource === "netease" && !searchedMore && <button className="text-button lyric-search-more" onClick={() => { void searchMore(); }} disabled={Boolean(busy)}>{t("lyrics.match.more")}</button>}
        <button className="primary-button" onClick={() => { if (android && document.activeElement instanceof HTMLElement) document.activeElement.blur(); void search(); }}
          disabled={Boolean(busy || sourceKey && !scope) || ![artist, title, album].some(value => value.trim())}>{t(busy === "search" ? "lyrics.match.searching" : "lyrics.match.search")}</button>
      </div>
      <div className="lyric-match-results">
        {preview ? <section className="lyric-source-preview" aria-label={t("lyrics.match.preview")}>
          <header><strong>{t("lyrics.match.lineCount", { count: preview.lyrics.length })}</strong><div>
            <button className="secondary-button" onClick={() => setPreview(undefined)}>{t("lyrics.match.back")}</button>
            <button className="primary-button" onClick={() => { void apply(); }} disabled={Boolean(busy)}>{t("lyrics.match.apply")}</button>
          </div></header>
          {preview.lyrics.slice(0, 120).map((line, index) => <p key={index}>{line.text}</p>)}
        </section> : results.map(candidate => <article key={`${candidate.source}-${candidate.id}`}>
          <div><strong>{candidate.title}</strong><span>{candidate.artist || t("track.unknownArtist")}{candidate.album ? ` · ${candidate.album}` : ""}{candidate.durationMs ? ` · ${formatDuration(candidate.durationMs)}` : ""}</span></div>
          <button className="secondary-button" onClick={() => { void selectCandidate(candidate); }} disabled={Boolean(busy)}>
            {t(candidate.source === "plugin" ? "lyrics.match.preview" : "lyrics.match.download")}
          </button>
        </article>)}
        {!results.length && !message && <p className="lyric-match-empty">{t("lyrics.match.empty")}</p>}
      </div>
      {busy && <div className="lyric-match-loading"><div>
        <span>{t(busy === "search" ? "lyrics.match.searching" : busy === "preview" ? "lyrics.match.loadingPreview" : "lyrics.match.saving")}</span>
        {source && busy !== "apply" && <button className="secondary-button" onClick={resetResults}>{t("lyrics.match.cancelRequest")}</button>}
      </div></div>}
    </section>
  </div>;
}
