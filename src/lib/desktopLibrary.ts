import type { EndReason, ListeningSession } from "./listeningTracker";
import type { YearTrack } from "./listeningYear";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { requireDesktopFileAccess } from "./platform.ts";

export type DesktopLibraryTrack = {
  path: string;
  title: string;
  artist: string;
  album?: string;
  coverPath?: string;
  durationMs?: number;
  lyricPath?: string;
  favorite: boolean;
  playCount: number;
  progressMs: number;
  lastPlayedMs?: number;
  addedAtMs?: number;
  favoriteAtMs?: number;
  qualityLabel?: "hq" | "hires";
  mediaKind: "audio" | "video";
  externalOpenedAtMs?: number;
  available?: boolean;
};

export type DesktopLibraryFolder = { path: string; available: boolean };
export type DesktopPlaylist = { revision: number; id: number; title: string; description: string; coverPath?: string; trackCount: number };
export type DesktopArtistProfile = { artist: string; imagePath?: string; source?: "lastfm" | "fanart" | "deezer" };
export type OnlineLyricCandidate = { id: string; coverId: string; coverUrl?: string; source: "netease" | "qq"; title: string; artist: string; album: string; durationMs?: number };
export type OnlineLyricSearchResult = { source: "netease" | "qq"; candidates: OnlineLyricCandidate[] };
export type DesktopPlaybackStats = {
  totalPlays: number;
  totalListeningTimeMs: number;
  estimatedListeningTimeMs: number;
  uniqueTracks: number;
  uniqueArtists: number;
  dailyTrend: { dayKey: number; plays: number; listeningTimeMs: number }[];
  topTracks: { path: string; title: string; artist: string; coverPath?: string; plays: number; listeningTimeMs: number }[];
  topArtists: { artist: string; plays: number; listeningTimeMs: number }[];
};

export async function listDesktopLibrary() {
  return invoke<DesktopLibraryTrack[]>("list_library");
}

export async function listDesktopLibraryFolders() {
  return invoke<DesktopLibraryFolder[]>("list_media_directories");
}

export async function listDesktopPlaylists() {
  return invoke<DesktopPlaylist[]>("list_playlists");
}

export async function choosePlaylistCover(title?: string, filterName?: string) {
  requireDesktopFileAccess();
  const selected = await open({ multiple: false, directory: false, title, filters: [{ name: filterName ?? "图片", extensions: ["jpg", "jpeg", "png", "gif", "bmp"] }] });
  return !selected || Array.isArray(selected) ? undefined : selected;
}

export async function createDesktopPlaylist(title: string, description: string, coverSourcePath: string | undefined, trackPaths: string[]) {
  return invoke<DesktopPlaylist[]>("create_playlist", { title, description, coverSourcePath, trackPaths });
}

export async function updateDesktopPlaylist(playlistId: number, revision: number, title: string, description: string, coverSourcePath?: string) {
  return invoke<DesktopPlaylist[]>("update_playlist", { playlistId, revision, title, description, coverSourcePath });
}

export async function replaceDesktopPlaylistTracks(playlistId: number, revision: number, trackPaths: string[]) {
  return invoke<DesktopPlaylist[]>("replace_playlist_tracks", { playlistId, revision, trackPaths });
}

export async function deleteDesktopPlaylist(playlistId: number, revision: number) {
  return invoke<DesktopPlaylist[]>("delete_playlist", { playlistId, revision });
}

export async function getDesktopPlaylistTracks(playlistId: number) {
  return invoke<DesktopLibraryTrack[]>("get_playlist_tracks", { playlistId });
}

export async function getDailyRecommendations() {
  return invoke<DesktopLibraryTrack[]>("get_daily_recommendations");
}

export async function chooseAndScanDesktopDirectory(title?: string) {
  requireDesktopFileAccess();
  const directory = await open({ multiple: false, directory: true, title });
  if (!directory || Array.isArray(directory)) return null;
  return invoke<DesktopLibraryTrack[]>("scan_media_directory", { directory });
}

export async function syncDesktopLibrary() {
  return invoke<DesktopLibraryTrack[]>("sync_media_library");
}

export async function removeDesktopLibraryFolder(directory: string) {
  return invoke<DesktopLibraryTrack[]>("remove_media_directory", { directory });
}

export async function removeUnavailableDesktopTrack(path: string) {
  return invoke<DesktopPlaylist[]>("remove_unavailable_library_track", { path });
}

export async function revealDesktopTrack(path: string) {
  await invoke("reveal_library_track", { path });
}

export async function setDesktopTrackCover(path: string, coverSourcePath: string) {
  return invoke<DesktopLibraryTrack | null>("set_track_cover", { path, coverSourcePath });
}

export async function isDesktopTrackAccessible(path: string) {
  return invoke<boolean>("is_media_track_accessible", { path });
}

export async function loadDesktopTrackLyrics(path: string) {
  return invoke<string | null>("load_track_lyrics", { path });
}

export async function searchOnlineLyrics(artist: string, title: string, album: string) {
  return invoke<OnlineLyricSearchResult>("search_online_lyrics", { artist, title, album });
}

export async function searchMoreOnlineLyrics(artist: string, title: string, album: string) {
  return invoke<OnlineLyricCandidate[]>("search_more_online_lyrics", { artist, title, album });
}

export async function downloadOnlineLyrics(path: string, source: OnlineLyricCandidate["source"], songId: string) {
  return invoke<string>("download_online_lyrics", { path, source, songId });
}
export async function downloadOnlineCover(path: string, source: OnlineLyricCandidate["source"], coverId: string) { return invoke<DesktopLibraryTrack | null>("download_online_cover", { path, source, coverId }); }

export function completeTrackMetadata(path: string, online: boolean) {
  return invoke<{ metadata: boolean; cover: boolean; unresolved: boolean; skipped: boolean; networkError: boolean }>(
    "complete_track_metadata", { path, online },
  );
}

// Playback and home cards share the local checks and cached MusicBrainz fallback.
export async function enrichDesktopTrackMetadata(path: string, allowOnline: boolean) {
  return invoke<DesktopLibraryTrack | null>("enrich_track_metadata", { path, allowOnline });
}

export async function enrichDesktopArtistImage(artist: string, lastFmApiKey?: string, fanartApiKey?: string) {
  return invoke<DesktopArtistProfile>("enrich_artist_image", { artist, lastFmApiKey, fanartApiKey });
}

export function desktopMediaUrl(path: string) {
  return convertFileSrc(path);
}

export async function persistDesktopFavorite(path: string, favorite: boolean) {
  await invoke("set_favorite", { path, favorite });
}

// Serialize starts, checkpoints and endings without blocking media events.
let pendingWrites = Promise.resolve();
function enqueueWrite(write: () => Promise<void>) {
  pendingWrites = pendingWrites.then(write).catch(error => console.warn("Unable to persist listening history", error));
  return pendingWrites;
}
export function drainListeningWrites() { return pendingWrites; }
export function recordDesktopPlayback(path: string, session: ListeningSession) {
  return enqueueWrite(() => invoke("record_playback", { path, session }));
}
export function finishDesktopPlayback(sessionId: string, endMs: number, reason: EndReason) {
  return enqueueWrite(() => invoke("finish_playback", { sessionId, endMs, reason }));
}

export function getListeningYear(range: { startMs: number; endMs: number }) {
  return invoke<YearTrack[]>("get_listening_year", range);
}

export async function getDesktopPlaybackStats(startMs: number, endMs: number, dayBoundaries: number[]) {
  return invoke<DesktopPlaybackStats>("get_playback_stats", { startMs, endMs, dayBoundaries });
}

export async function recordDesktopListeningSegment(path: string, startMs: number, endMs: number, sessionId?: string) {
  await enqueueWrite(() => invoke("record_listening_segment", { path, startMs, endMs, sessionId }));
  window.dispatchEvent(new Event("nanomusic:listening-updated"));
}
