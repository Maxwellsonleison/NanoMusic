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
export type DesktopPlaylist = { id: number; title: string; description: string; coverPath?: string; trackCount: number };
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

export async function updateDesktopPlaylist(playlistId: number, title: string, description: string, coverSourcePath?: string) {
  return invoke<DesktopPlaylist[]>("update_playlist", { playlistId, title, description, coverSourcePath });
}

export async function replaceDesktopPlaylistTracks(playlistId: number, trackPaths: string[]) {
  return invoke<DesktopPlaylist[]>("replace_playlist_tracks", { playlistId, trackPaths });
}

export async function deleteDesktopPlaylist(playlistId: number) {
  return invoke<DesktopPlaylist[]>("delete_playlist", { playlistId });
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

// Performs one silent, cached MusicBrainz/Cover Art Archive lookup only for a
// selected track that has no local cover. A low-confidence/no-result match is null.
export async function enrichDesktopTrackMetadata(path: string) {
  return invoke<DesktopLibraryTrack | null>("enrich_track_metadata", { path });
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

export async function recordDesktopPlayback(path: string) {
  await invoke("record_playback", { path });
}

export async function getDesktopPlaybackStats(startMs: number, endMs: number, dayBoundaries: number[]) {
  return invoke<DesktopPlaybackStats>("get_playback_stats", { startMs, endMs, dayBoundaries });
}

export async function recordDesktopListeningSegment(path: string, startMs: number, endMs: number) {
  await invoke("record_listening_segment", { path, startMs, endMs });
  window.dispatchEvent(new Event("nanomusic:listening-updated"));
}
