#[cfg(target_os = "macos")]
pub mod macos_import;
#[cfg(target_os = "macos")]
pub mod macos_external;
#[cfg(any(target_os = "android", test))]
mod android_duration;

#[cfg(any(target_os = "macos", target_os = "windows"))]
use crate::extensions::{
    package::{fault as extension_fault, Result as ExtensionResult, ThemeFault},
    repository::audio::VerifiedImport,
};
use std::{
    collections::{HashMap, HashSet},
    fs,
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use encoding_rs::GBK;
use lofty::{
    file::AudioFile,
    picture::PictureType,
    prelude::{Accessor, TaggedFileExt},
    probe::Probe,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use walkdir::WalkDir;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryTrack {
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub cover_path: Option<String>,
    pub duration_ms: Option<u64>,
    pub lyric_path: Option<String>,
    pub favorite: bool,
    pub play_count: u32,
    pub progress_ms: u64,
    pub last_played_ms: Option<i64>,
    pub added_at_ms: Option<i64>,
    pub favorite_at_ms: Option<i64>,
    pub quality_label: Option<String>,
    pub media_kind: String,
    pub external_opened_at_ms: Option<i64>,
    pub available: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryFolder {
    pub path: String,
    pub available: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryPlaylist {
    pub id: i64,
    pub title: String,
    pub description: String,
    pub cover_path: Option<String>,
    pub track_count: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistProfile {
    pub artist: String,
    pub image_path: Option<String>,
    pub source: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackStats {
    pub total_plays: i64,
    pub total_listening_time_ms: i64,
    pub estimated_listening_time_ms: i64,
    pub unique_tracks: i64,
    pub unique_artists: i64,
    pub daily_trend: Vec<PlaybackDailyTrend>,
    pub top_tracks: Vec<PlaybackTopTrack>,
    pub top_artists: Vec<PlaybackTopArtist>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackDailyTrend {
    pub day_key: i64,
    pub plays: i64,
    pub listening_time_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackTopTrack {
    pub path: String,
    pub title: String,
    pub artist: String,
    pub cover_path: Option<String>,
    pub plays: i64,
    pub listening_time_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackTopArtist {
    pub artist: String,
    pub plays: i64,
    pub listening_time_ms: i64,
}

struct ScannedTrack {
    path: String,
    file_size: i64,
    file_modified_ms: i64,
    metadata: Option<TrackMetadata>,
}

struct TrackMetadata {
    title: String,
    artist: String,
    album: Option<String>,
    duration_ms: Option<u64>,
    lyric_path: Option<String>,
    lyric_cache: Option<String>,
    cover_path: Option<String>,
    quality_label: Option<String>,
    media_kind: String,
}

pub(crate) fn database(app: &AppHandle) -> Result<Connection, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let connection =
        Connection::open(directory.join("library.sqlite3")).map_err(|error| error.to_string())?;
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS library_tracks (
          path TEXT PRIMARY KEY NOT NULL,
          library_root TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL,
          artist TEXT NOT NULL,
          album TEXT,
          cover_path TEXT,
          duration_ms INTEGER,
          lyric_path TEXT,
          lyric_cache TEXT,
          metadata_lookup_attempted_ms INTEGER,
          external_provider TEXT,
          external_recording_id TEXT,
          external_release_id TEXT,
          file_size INTEGER,
          file_modified_ms INTEGER,
          favorite INTEGER NOT NULL DEFAULT 0,
          favorite_at_ms INTEGER,
          play_count INTEGER NOT NULL DEFAULT 0,
          progress_ms INTEGER NOT NULL DEFAULT 0,
          last_played_ms INTEGER,
          quality_label TEXT,
          media_kind TEXT NOT NULL DEFAULT 'audio',
          quality_profiled INTEGER NOT NULL DEFAULT 0,
          indexed_at_ms INTEGER NOT NULL,
          added_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS library_folders (
          path TEXT PRIMARY KEY NOT NULL,
          added_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS library_playlists (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          cover_path TEXT,
          created_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS library_playlist_tracks (
          playlist_id INTEGER NOT NULL REFERENCES library_playlists(id) ON DELETE CASCADE,
          track_path TEXT NOT NULL REFERENCES library_tracks(path) ON DELETE CASCADE,
          position INTEGER NOT NULL,
          PRIMARY KEY (playlist_id, track_path)
        );
        CREATE TABLE IF NOT EXISTS artist_images (
          artist TEXT PRIMARY KEY NOT NULL,
          image_path TEXT,
          lookup_attempted_ms INTEGER NOT NULL,
          lookup_context TEXT,
          source TEXT
        );
        CREATE TABLE IF NOT EXISTS daily_recommendations (
          day_key INTEGER NOT NULL,
          track_path TEXT NOT NULL REFERENCES library_tracks(path) ON DELETE CASCADE,
          position INTEGER NOT NULL,
          PRIMARY KEY (day_key, track_path)
        );
        CREATE TABLE IF NOT EXISTS play_history (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          track_path TEXT NOT NULL REFERENCES library_tracks(path) ON DELETE CASCADE,
          played_at_ms INTEGER NOT NULL,
          duration_ms INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS play_history_time ON play_history(played_at_ms);
        CREATE TABLE IF NOT EXISTS listening_segments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          track_path TEXT NOT NULL REFERENCES library_tracks(path) ON DELETE CASCADE,
          start_ms INTEGER NOT NULL,
          end_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS listening_segments_time ON listening_segments(end_ms);
        CREATE TABLE IF NOT EXISTS visual_libraries (
          path TEXT PRIMARY KEY NOT NULL,
          provider TEXT NOT NULL DEFAULT 'wallpaper-engine',
          added_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS scene_asset_roots (
          path TEXT PRIMARY KEY NOT NULL,
          added_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS visual_resources (
          id TEXT PRIMARY KEY NOT NULL,
          library_root TEXT NOT NULL,
          project_directory TEXT NOT NULL,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          entry_file TEXT NOT NULL,
          preview_file TEXT,
          supports_audio INTEGER NOT NULL DEFAULT 0,
          modified_ms INTEGER NOT NULL DEFAULT 0,
          indexed_at_ms INTEGER NOT NULL
        );",
        )
        .map_err(|error| error.to_string())?;
    let _ = connection.execute("ALTER TABLE library_tracks ADD COLUMN external_opened_at_ms INTEGER", []);
    let _ = connection.execute("ALTER TABLE library_tracks ADD COLUMN file_identity TEXT", []);
    let _ = connection.execute(
        "ALTER TABLE library_tracks ADD COLUMN progress_ms INTEGER NOT NULL DEFAULT 0",
        [],
    );
    let _ = connection.execute(
        "ALTER TABLE library_tracks ADD COLUMN library_root TEXT NOT NULL DEFAULT ''",
        [],
    );
    let _ = connection.execute("ALTER TABLE library_tracks ADD COLUMN lyric_path TEXT", []);
    let _ = connection.execute("ALTER TABLE library_tracks ADD COLUMN lyric_cache TEXT", []);
    let _ = connection.execute("ALTER TABLE library_tracks ADD COLUMN plugin_lyric TEXT", []);
    let _ = connection.execute("ALTER TABLE library_tracks ADD COLUMN cover_path TEXT", []);
    let _ = connection.execute(
        "ALTER TABLE library_tracks ADD COLUMN file_size INTEGER",
        [],
    );
    let _ = connection.execute(
        "ALTER TABLE library_tracks ADD COLUMN file_modified_ms INTEGER",
        [],
    );
    let _ = connection.execute(
        "ALTER TABLE library_tracks ADD COLUMN metadata_lookup_attempted_ms INTEGER",
        [],
    );
    let _ = connection.execute(
        "ALTER TABLE library_tracks ADD COLUMN external_provider TEXT",
        [],
    );
    let _ = connection.execute(
        "ALTER TABLE library_tracks ADD COLUMN external_recording_id TEXT",
        [],
    );
    let _ = connection.execute(
        "ALTER TABLE library_tracks ADD COLUMN external_release_id TEXT",
        [],
    );
    let _ = connection.execute(
        "ALTER TABLE library_tracks ADD COLUMN quality_label TEXT",
        [],
    );
    let _ = connection.execute(
        "ALTER TABLE library_tracks ADD COLUMN media_kind TEXT NOT NULL DEFAULT 'audio'",
        [],
    );
    let _ = connection.execute(
        "ALTER TABLE library_tracks ADD COLUMN quality_profiled INTEGER NOT NULL DEFAULT 0",
        [],
    );
    let _ = connection.execute(
        "ALTER TABLE library_tracks ADD COLUMN added_at_ms INTEGER",
        [],
    );
    let _ = connection.execute(
        "ALTER TABLE library_tracks ADD COLUMN favorite_at_ms INTEGER",
        [],
    );
    let _ = connection.execute(
        "ALTER TABLE artist_images ADD COLUMN lookup_context TEXT",
        [],
    );
    let _ = connection.execute("ALTER TABLE artist_images ADD COLUMN source TEXT", []);
    // Older databases did not preserve an import timestamp. Their SQLite rowid
    // reflects insertion order, which gives existing libraries a stable baseline;
    // newly scanned tracks receive an actual timestamp below.
    connection
        .execute(
            "UPDATE library_tracks SET added_at_ms=rowid WHERE added_at_ms IS NULL",
            [],
        )
        .map_err(|error| error.to_string())?;
    connection.execute("UPDATE library_tracks SET favorite_at_ms=rowid WHERE favorite=1 AND favorite_at_ms IS NULL", []).map_err(|error| error.to_string())?;
    connection
        .execute(
            "UPDATE library_tracks SET favorite_at_ms=NULL WHERE favorite=0",
            [],
        )
        .map_err(|error| error.to_string())?;
    connection.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_library_tracks_title ON library_tracks(title COLLATE NOCASE);
         CREATE INDEX IF NOT EXISTS idx_library_tracks_added_at ON library_tracks(added_at_ms);
         CREATE INDEX IF NOT EXISTS idx_library_tracks_root ON library_tracks(library_root);
         CREATE INDEX IF NOT EXISTS idx_library_tracks_album_cover ON library_tracks(artist, album, cover_path);
         CREATE INDEX IF NOT EXISTS idx_visual_resources_root ON visual_resources(library_root);
         CREATE INDEX IF NOT EXISTS idx_visual_resources_title ON visual_resources(title COLLATE NOCASE);
         CREATE INDEX IF NOT EXISTS idx_play_history_track_path ON play_history(track_path);
         CREATE INDEX IF NOT EXISTS idx_play_history_played_at ON play_history(played_at_ms);"
    ).map_err(|error| error.to_string())?;
    normalize_legacy_windows_paths(&connection)?;
    Ok(connection)
}

fn cover_cache_directory(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("cover-cache");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory)
}

fn playlist_cover_cache_directory(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("playlist-covers");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory)
}

fn normalized_path_string(path: &Path) -> String {
    let value = path.to_string_lossy();
    value.strip_prefix("\\\\?\\").unwrap_or(&value).to_string()
}

// Rust canonicalize() may return \\?\ paths while earlier releases stored normal Win32 paths.
// Rebuild extended-path records from the configured folders so each file has one stable key.
fn normalize_legacy_windows_paths(connection: &Connection) -> Result<(), String> {
    let prefix = "\\\\?\\";
    let folders = {
        let mut statement = connection
            .prepare("SELECT path, added_at_ms FROM library_folders WHERE substr(path, 1, 4)=?1")
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![prefix], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };
    for (path, added_at) in folders {
        let normal = path.strip_prefix(prefix).unwrap_or(&path);
        connection
            .execute(
                "INSERT OR IGNORE INTO library_folders (path, added_at_ms) VALUES (?1, ?2)",
                params![normal, added_at],
            )
            .map_err(|error| error.to_string())?;
        connection
            .execute("DELETE FROM library_folders WHERE path=?1", params![path])
            .map_err(|error| error.to_string())?;
    }
    let tracks = {
        let mut statement = connection
            .prepare("SELECT path FROM library_tracks WHERE substr(path, 1, 4)=?1")
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![prefix], |row| row.get::<_, String>(0))
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };
    for path in tracks {
        connection
            .execute("DELETE FROM library_tracks WHERE path=?1", params![path])
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

async fn run_blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|error| format!("后台媒体任务异常结束：{error}"))?
}

fn supported_audio(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|extension| extension.to_str())
            .map(|value| value.to_ascii_lowercase())
            .as_deref(),
        Some("mp3" | "m4a" | "aac" | "flac" | "wav" | "ogg" | "opus" | "ape" | "wv" | "aiff" | "aif")
    )
}

fn supported_video(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|extension| extension.to_str())
            .map(|value| value.to_ascii_lowercase())
            .as_deref(),
        Some("mp4" | "m4v" | "mkv" | "webm" | "mov" | "avi")
    )
}

fn supported_media(path: &Path) -> bool {
    supported_audio(path) || supported_video(path)
}

fn media_kind(path: &Path) -> &'static str {
    if supported_video(path) {
        "video"
    } else {
        "audio"
    }
}

// Only classify formats that are unambiguously lossless by container. We intentionally do
// not infer quality from a title, bitrate estimate, or an "OST" filename.
fn is_lossless_container(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|extension| extension.to_str())
            .map(|value| value.to_ascii_lowercase())
            .as_deref(),
        Some("flac" | "wav" | "ape" | "wv")
    )
}

fn quality_label(path: &Path, sample_rate: Option<u32>, bit_depth: Option<u8>) -> Option<String> {
    if !is_lossless_container(path) {
        return None;
    }
    Some(
        if sample_rate.is_some_and(|value| value >= 96_000)
            || bit_depth.is_some_and(|value| value >= 24)
        {
            "hires"
        } else {
            "hq"
        }
        .to_string(),
    )
}

fn cache_cover(
    tag: Option<&lofty::tag::Tag>,
    cache_directory: &Path,
    source_path: &Path,
    source_size: i64,
    source_modified_ms: i64,
) -> Option<String> {
    let tag = tag?;
    let picture = tag
        .get_picture_type(PictureType::CoverFront)
        .or_else(|| tag.pictures().first())?;
    if picture.data().len() < 64 {
        return None;
    }
    let extension = picture.mime_type()?.ext()?;
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    source_path.hash(&mut hasher);
    source_size.hash(&mut hasher);
    source_modified_ms.hash(&mut hasher);
    picture.data().len().hash(&mut hasher);
    let cached_path = cache_directory.join(format!("{:016x}.{extension}", hasher.finish()));
    if !cached_path.is_file() {
        fs::create_dir_all(cache_directory).ok()?;
        fs::write(&cached_path, picture.data()).ok()?;
    }
    Some(normalized_path_string(&cached_path))
}

fn lyric_cache_for_path(lyric_path: Option<&String>) -> Option<String> {
    lyric_path.map(|value| {
        fs::read(value)
            .map(|bytes| decode_lyric(&bytes))
            .unwrap_or_default()
    })
}

fn metadata_from_path(
    path: &Path,
    cache_directory: &Path,
    source_size: i64,
    source_modified_ms: i64,
) -> TrackMetadata {
    track_metadata(
        path, cache_directory, source_size, source_modified_ms,
        Probe::open(path).and_then(Probe::read).ok(),
    )
}

fn track_metadata(
    path: &Path,
    cache_directory: &Path,
    source_size: i64,
    source_modified_ms: i64,
    parsed: Option<lofty::file::TaggedFile>,
) -> TrackMetadata {
    let fallback_title = path
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or("未知歌曲")
        .to_string();
    let kind = media_kind(path).to_string();
    let filename_meta = filename_metadata(&fallback_title);
    let Some(tagged_file) = parsed else {
        let lyric_path = (kind == "audio").then(|| paired_lyric(path)).flatten();
        return TrackMetadata {
            title: filename_meta.1,
            artist: filename_meta.0,
            album: None,
            duration_ms: None,
            lyric_cache: lyric_cache_for_path(lyric_path.as_ref()),
            lyric_path,
            cover_path: None,
            quality_label: None,
            media_kind: kind,
        };
    };
    let tag = tagged_file
        .primary_tag()
        .or_else(|| tagged_file.first_tag());
    let title = tag
        .and_then(|value| value.title())
        .map(|value| value.into_owned())
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(filename_meta.1);
    let artist = tag
        .and_then(|value| value.artist())
        .map(|value| value.into_owned())
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(filename_meta.0);
    let album = tag
        .and_then(|value| value.album())
        .map(|value| value.into_owned())
        .filter(|value| !value.trim().is_empty());
    let duration =
        Some(tagged_file.properties().duration().as_millis() as u64).filter(|value| *value > 0);
    let cover_path = cache_cover(tag, cache_directory, path, source_size, source_modified_ms);
    let lyric_path = (kind == "audio").then(|| paired_lyric(path)).flatten();
    let quality_label = (kind == "audio")
        .then(|| {
            quality_label(
                path,
                tagged_file.properties().sample_rate(),
                tagged_file.properties().bit_depth(),
            )
        })
        .flatten();
    TrackMetadata {
        title,
        artist,
        album,
        duration_ms: duration,
        lyric_cache: lyric_cache_for_path(lyric_path.as_ref()),
        lyric_path,
        cover_path,
        quality_label,
        media_kind: kind,
    }
}

// A conservative filename fallback makes a bare "Artist - Title.mp3" usable for
// metadata matching without treating an arbitrary filename as a verified tag.
fn filename_metadata(stem: &str) -> (String, String) {
    let parts: Vec<_> = stem
        .split(" - ")
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect();
    if parts.len() >= 2 {
        (parts[0].to_string(), parts[1..].join(" - "))
    } else {
        ("未知艺术家".to_string(), stem.to_string())
    }
}

fn paired_lyric(path: &Path) -> Option<String> {
    let stem = path.file_stem()?.to_string_lossy();
    let parent = path.parent()?;
    let normalized_stem = lyric_match_key(&stem);
    let mut fuzzy_match = None;
    for entry in fs::read_dir(parent).ok()?.filter_map(Result::ok) {
        let candidate = entry.path();
        if !candidate.is_file()
            || !candidate
                .extension()
                .and_then(|value| value.to_str())
                .is_some_and(|value| value.eq_ignore_ascii_case("lrc"))
        {
            continue;
        }
        let Some(candidate_stem) = candidate.file_stem() else {
            continue;
        };
        let candidate_stem = candidate_stem.to_string_lossy();
        if candidate_stem.eq_ignore_ascii_case(&stem) {
            return Some(normalized_path_string(&candidate));
        }
        let normalized_candidate = lyric_match_key(&candidate_stem);
        if normalized_candidate == normalized_stem {
            return Some(normalized_path_string(&candidate));
        }
        // Conservative fallback for files such as "Artist - Song [Live].m4a" and "Song.lrc".
        if normalized_candidate.len() >= 6
            && normalized_stem.len() >= 6
            && (normalized_candidate.contains(&normalized_stem)
                || normalized_stem.contains(&normalized_candidate))
        {
            let score = normalized_candidate.len().abs_diff(normalized_stem.len());
            let replace = fuzzy_match
                .as_ref()
                .map(|(best, _)| score < *best)
                .unwrap_or(true);
            if replace {
                fuzzy_match = Some((score, normalized_path_string(&candidate)));
            }
        }
    }
    fuzzy_match.map(|(_, path)| path)
}

fn lyric_match_key(value: &str) -> String {
    value
        .chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn file_modified_ms(metadata: &fs::Metadata) -> i64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn scan_root(
    root: &Path,
    known: &HashMap<String, (i64, i64, bool, bool)>,
    cache_directory: &Path,
) -> Vec<ScannedTrack> {
    WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let path = entry.path();
            if !entry.file_type().is_file() || !supported_media(path) {
                return None;
            }
            let filesystem_metadata = fs::metadata(path).ok()?;
            let path_string = normalized_path_string(path);
            let file_size = filesystem_metadata.len() as i64;
            let modified_ms = file_modified_ms(&filesystem_metadata);
            let unchanged = known.get(&path_string).is_some_and(
                |(known_size, known_modified, lyrics_cached, quality_profiled)| {
                    *known_size == file_size
                        && *known_modified == modified_ms
                        && *lyrics_cached
                        && *quality_profiled
                },
            );
            let metadata = (!unchanged)
                .then(|| metadata_from_path(path, cache_directory, file_size, modified_ms));
            Some(ScannedTrack {
                path: path_string,
                file_size,
                file_modified_ms: modified_ms,
                metadata,
            })
        })
        .collect()
}

fn sync_root(
    connection: &mut Connection,
    root: &Path,
    cache_directory: &Path,
) -> Result<(), String> {
    let root_path = normalized_path_string(root);
    let known = {
        let mut statement = connection.prepare("SELECT path, file_size, file_modified_ms, lyric_path, lyric_cache, quality_profiled FROM library_tracks WHERE library_root=?1").map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![&root_path], |row| {
                let lyric_path = row.get::<_, Option<String>>(3)?;
                let lyric_cache = row.get::<_, Option<String>>(4)?;
                Ok((
                    row.get::<_, String>(0)?,
                    (
                        row.get::<_, Option<i64>>(1)?.unwrap_or(-1),
                        row.get::<_, Option<i64>>(2)?.unwrap_or(-1),
                        lyric_path.is_none() || lyric_cache.is_some(),
                        row.get::<_, i64>(5)? != 0,
                    ),
                ))
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<HashMap<_, _>, _>>()
            .map_err(|error| error.to_string())?
    };
    let scanned = scan_root(root, &known, cache_directory);
    let discovered: HashSet<String> = scanned.iter().map(|track| track.path.clone()).collect();
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    for track in scanned {
        let Some(metadata) = track.metadata else {
            continue;
        };
        transaction.execute(
            "INSERT INTO library_tracks (path, library_root, title, artist, album, cover_path, duration_ms, lyric_path, lyric_cache, quality_label, media_kind, quality_profiled, file_size, file_modified_ms, indexed_at_ms, added_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 1, ?12, ?13, ?14, ?15)
             ON CONFLICT(path) DO UPDATE SET library_root=excluded.library_root, title=excluded.title, artist=excluded.artist, album=excluded.album, cover_path=excluded.cover_path, duration_ms=excluded.duration_ms, lyric_path=excluded.lyric_path, lyric_cache=excluded.lyric_cache, plugin_lyric=CASE WHEN library_tracks.file_size=excluded.file_size AND library_tracks.file_modified_ms=excluded.file_modified_ms THEN library_tracks.plugin_lyric ELSE NULL END, quality_label=excluded.quality_label, media_kind=excluded.media_kind, quality_profiled=excluded.quality_profiled, file_size=excluded.file_size, file_modified_ms=excluded.file_modified_ms, indexed_at_ms=excluded.indexed_at_ms",
            params![track.path, root_path, metadata.title, metadata.artist, metadata.album, metadata.cover_path, metadata.duration_ms.map(|value| value as i64), metadata.lyric_path, metadata.lyric_cache, metadata.quality_label, metadata.media_kind, track.file_size, track.file_modified_ms, now_ms(), now_ms()],
        ).map_err(|error| error.to_string())?;
    }
    for path in known.into_keys().filter(|path| !discovered.contains(path)) {
        transaction
            .execute("DELETE FROM library_tracks WHERE path=?1 AND external_opened_at_ms IS NULL", params![path])
            .map_err(|error| error.to_string())?;
    }
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(())
}

fn query_tracks(connection: &Connection) -> Result<Vec<LibraryTrack>, String> {
    let mut statement = connection.prepare(
        "SELECT track.path, track.title, track.artist, track.album,
                CASE WHEN track.album IS NOT NULL AND trim(track.album) <> '' THEN COALESCE(track.cover_path, (
                  SELECT shared.cover_path FROM library_tracks AS shared
                  WHERE shared.artist = track.artist AND shared.album = track.album AND shared.cover_path IS NOT NULL
                  LIMIT 1
                )) ELSE track.cover_path END AS resolved_cover_path,
                track.duration_ms, track.lyric_path, track.favorite, track.play_count, track.progress_ms, track.last_played_ms, track.added_at_ms, track.favorite_at_ms, track.quality_label, track.media_kind, track.external_opened_at_ms
         FROM library_tracks AS track ORDER BY track.title COLLATE NOCASE, track.artist COLLATE NOCASE, track.path COLLATE NOCASE"
    ).map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok(LibraryTrack {
                path: row.get(0)?,
                title: row.get(1)?,
                artist: row.get(2)?,
                album: row.get(3)?,
                cover_path: row.get(4)?,
                duration_ms: row
                    .get::<_, Option<i64>>(5)?
                    .map(|value| value.max(0) as u64),
                lyric_path: row.get(6)?,
                favorite: row.get::<_, i64>(7)? != 0,
                play_count: row.get::<_, i64>(8)?.max(0) as u32,
                progress_ms: row.get::<_, i64>(9)?.max(0) as u64,
                last_played_ms: row.get(10)?,
                added_at_ms: row.get(11)?,
                favorite_at_ms: row.get(12)?,
                quality_label: row.get(13)?,
                media_kind: row.get(14)?,
                external_opened_at_ms: row.get(15)?,
                available: row.get::<_, Option<i64>>(15)?.is_none() || is_media_track_accessible(row.get(0)?),
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())
}

fn folder_paths(connection: &Connection) -> Result<Vec<String>, String> {
    let mut statement = connection
        .prepare("SELECT path FROM library_folders ORDER BY added_at_ms")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| row.get(0))
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())
}

fn normalized_root(directory: String) -> Result<PathBuf, String> {
    let root = fs::canonicalize(directory).map_err(|_| "选择的路径不是可读取的目录".to_string())?;
    root.is_dir()
        .then_some(PathBuf::from(normalized_path_string(&root)))
        .ok_or_else(|| "选择的路径不是可读取的目录".to_string())
}

fn decode_lyric(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    if bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[0xfe, 0xff]) {
        let little_endian = bytes.starts_with(&[0xff, 0xfe]);
        let values: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|chunk| {
                if little_endian {
                    u16::from_le_bytes([chunk[0], chunk[1]])
                } else {
                    u16::from_be_bytes([chunk[0], chunk[1]])
                }
            })
            .collect();
        return String::from_utf16(&values)
            .unwrap_or_else(|_| String::from_utf8_lossy(bytes).into_owned());
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.to_string();
    }
    let (text, _, _) = GBK.decode(bytes);
    text.into_owned()
}

#[tauri::command]
pub fn list_library(app: AppHandle) -> Result<Vec<LibraryTrack>, String> {
    let tracks = query_tracks(&database(&app)?)?;
    #[cfg(target_os = "macos")]
    for track in &tracks {
        if track.external_opened_at_ms.is_some() && track.available { let _ = app.asset_protocol_scope().allow_file(&track.path); }
    }
    Ok(tracks)
}

#[tauri::command]
pub fn list_media_directories(app: AppHandle) -> Result<Vec<LibraryFolder>, String> {
    folder_paths(&database(&app)?)?
        .into_iter()
        .map(|path| {
            Ok(LibraryFolder {
                available: Path::new(&path).is_dir(),
                path,
            })
        })
        .collect()
}

#[tauri::command]
pub async fn scan_media_directory(
    app: AppHandle,
    directory: String,
) -> Result<Vec<LibraryTrack>, String> {
    #[cfg(target_os = "android")]
    let native_app = app.clone();
    let result = run_blocking(move || {
        let root = normalized_root(directory)?;
        let root_path = normalized_path_string(&root);
        let mut connection = database(&app)?;
        connection
            .execute(
                "INSERT OR IGNORE INTO library_folders (path, added_at_ms) VALUES (?1, ?2)",
                params![root_path, now_ms()],
            )
            .map_err(|error| error.to_string())?;
        sync_root(&mut connection, &root, &cover_cache_directory(&app)?)?;
        query_tracks(&connection)
    })
    .await;
    #[cfg(target_os = "android")]
    { android_duration::complete(native_app, result?).await }
    #[cfg(not(target_os = "android"))]
    { result }
}

#[tauri::command]
pub async fn sync_media_library(app: AppHandle) -> Result<Vec<LibraryTrack>, String> {
    #[cfg(target_os = "android")]
    let native_app = app.clone();
    let result = run_blocking(move || {
        let mut connection = database(&app)?;
        let cache_directory = cover_cache_directory(&app)?;
        for root_path in folder_paths(&connection)? {
            let root = PathBuf::from(&root_path);
            if root.is_dir() {
                sync_root(&mut connection, &root, &cache_directory)?;
            } else {
                connection
                    .execute(
                        "DELETE FROM library_tracks WHERE library_root=?1 AND external_opened_at_ms IS NULL",
                        params![root_path],
                    )
                    .map_err(|error| error.to_string())?;
            }
        }
        query_tracks(&connection)
    })
    .await;
    #[cfg(target_os = "android")]
    { android_duration::complete(native_app, result?).await }
    #[cfg(not(target_os = "android"))]
    { result }
}

#[tauri::command]
pub fn remove_media_directory(
    app: AppHandle,
    directory: String,
) -> Result<Vec<LibraryTrack>, String> {
    let connection = database(&app)?;
    connection
        .execute(
            "DELETE FROM library_folders WHERE path=?1",
            params![&directory],
        )
        .map_err(|error| error.to_string())?;
    connection
        .execute(
            "DELETE FROM library_tracks WHERE library_root=?1",
            params![directory],
        )
        .map_err(|error| error.to_string())?;
    query_tracks(&connection)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnlineLyricCandidate {
    pub id: String,
    pub cover_id: String,
    pub cover_url: Option<String>,
    pub source: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnlineLyricSearchResult {
    pub source: String,
    pub candidates: Vec<OnlineLyricCandidate>,
}

#[tauri::command]
pub fn remove_unavailable_library_track(
    app: AppHandle,
    path: String,
) -> Result<Vec<LibraryPlaylist>, String> {
    let mut connection = database(&app)?;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;

    // Foreign-key enforcement may not be enabled on databases created by older
    // app versions, so remove every dependent record explicitly.
    transaction
        .execute(
            "DELETE FROM library_playlist_tracks WHERE track_path=?1",
            params![&path],
        )
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "DELETE FROM daily_recommendations WHERE track_path=?1",
            params![&path],
        )
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "DELETE FROM play_history WHERE track_path=?1",
            params![&path],
        )
        .map_err(|error| error.to_string())?;
    transaction.execute("DELETE FROM listening_segments WHERE track_path=?1", params![&path]).map_err(|error| error.to_string())?;
    transaction
        .execute("DELETE FROM library_tracks WHERE path=?1", params![path])
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;
    query_playlists(&connection)
}

#[tauri::command]
pub fn is_media_track_accessible(path: String) -> bool {
    Path::new(&path).is_file() && fs::File::open(path).is_ok()
}

#[tauri::command]
pub fn reveal_library_track(path: String) -> Result<(), String> {
    if !Path::new(&path).is_file() {
        return Err("歌曲文件不存在".to_string());
    }
    #[cfg(target_os = "windows")]
    std::process::Command::new("explorer")
        .args(["/select,", &path])
        .spawn()
        .map_err(|error| format!("无法打开文件位置：{error}"))?;
    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .args(["-R", &path])
        .spawn()
        .map_err(|error| format!("无法打开 Finder：{error}"))?;
    #[cfg(target_os = "linux")]
    std::process::Command::new("xdg-open")
        .arg(Path::new(&path).parent().unwrap_or(Path::new(".")))
        .spawn()
        .map_err(|error| format!("无法打开文件位置：{error}"))?;
    #[cfg(desktop)]
    { Ok(()) }
    #[cfg(mobile)]
    { Err("Revealing files in a desktop file manager is unavailable on mobile".into()) }
}

#[tauri::command]
pub async fn set_track_cover(
    app: AppHandle,
    path: String,
    cover_source_path: String,
) -> Result<Option<LibraryTrack>, String> {
    let app_for_copy = app.clone();
    let source = PathBuf::from(cover_source_path);
    #[cfg(target_os = "android")]
    let source = android_cover_pick(&app, source)?;
    let cached_cover = run_blocking(move || {
        if !source.is_file() {
            return Err("封面图片不存在".to_string());
        }
        let bytes = fs::read(&source).map_err(|error| error.to_string())?;
        let extension = source
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or("jpg")
            .to_ascii_lowercase();
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        source.to_string_lossy().hash(&mut hasher);
        bytes.hash(&mut hasher);
        let destination = cover_cache_directory(&app_for_copy)?
            .join(format!("manual-{:016x}.{extension}", hasher.finish()));
        if !destination.exists() {
            fs::write(&destination, bytes).map_err(|error| error.to_string())?;
        }
        Ok(normalized_path_string(&destination))
    })
    .await?;
    run_blocking(move || {
        let connection = database(&app)?;
        connection
            .execute(
                "UPDATE library_tracks SET cover_path=?2 WHERE path=?1",
                params![&path, &cached_cover],
            )
            .map_err(|error| error.to_string())?;
        Ok(query_tracks(&connection)?
            .into_iter()
            .find(|track| track.path == path))
    })
    .await
}

#[cfg(target_os = "macos")]
fn import_file(connection: &Connection, path: &Path, cache: &Path) -> Result<(), String> {
    let filesystem = fs::metadata(path).map_err(|error| error.to_string())?;
    let size = filesystem.len() as i64;
    let modified = file_modified_ms(&filesystem);
    let metadata = metadata_from_path(path, cache, size, modified);
    write_imported_file(connection, &normalized_path_string(path), metadata, size, modified)
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn write_imported_file(
    connection: &Connection,
    path: &str,
    metadata: TrackMetadata,
    size: i64,
    modified: i64,
) -> Result<(), String> {
    connection.execute(
        "INSERT INTO library_tracks (path, library_root, title, artist, album, cover_path, duration_ms, lyric_path, lyric_cache, quality_label, media_kind, quality_profiled, file_size, file_modified_ms, indexed_at_ms, added_at_ms)
         VALUES (?1, '', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1, ?11, ?12, ?13, ?13)
         ON CONFLICT(path) DO UPDATE SET title=excluded.title, artist=excluded.artist, album=excluded.album, cover_path=COALESCE(library_tracks.cover_path, excluded.cover_path), duration_ms=excluded.duration_ms, lyric_path=excluded.lyric_path, lyric_cache=excluded.lyric_cache, quality_label=excluded.quality_label, media_kind=excluded.media_kind, quality_profiled=1, file_size=excluded.file_size, file_modified_ms=excluded.file_modified_ms, indexed_at_ms=excluded.indexed_at_ms",
        params![path, metadata.title, metadata.artist, metadata.album, metadata.cover_path, metadata.duration_ms.map(|value| value as i64), metadata.lyric_path, metadata.lyric_cache, metadata.quality_label, metadata.media_kind, size, modified, now_ms()],
    ).map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
struct DownloadImport {
    target: VerifiedImport,
    size: i64,
    modified: i64,
    metadata: TrackMetadata,
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
impl DownloadImport {
    fn prepare(mut target: VerifiedImport, cache: &Path) -> ExtensionResult<Self> {
        if !supported_media(target.path()) {
            return Err(extension_fault("INTEGRITY_ERROR", "task", "已下载文件不可用"));
        }
        let size = target.metadata().len() as i64;
        let modified = file_modified_ms(target.metadata());
        let parsed = Probe::new(target.file()).guess_file_type().ok()
            .and_then(|probe| probe.read().ok());
        let metadata = track_metadata(target.path(), cache, size, modified, parsed);
        Ok(Self { target, size, modified, metadata })
    }

    fn write(
        self,
        transaction: &Connection,
        grant_file: impl FnOnce(&Path) -> ExtensionResult<()>,
    ) -> ExtensionResult<String> {
        self.target.check_path()?;
        let normalized = normalized_path_string(self.target.path());
        let already_present: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM library_tracks WHERE path=?1)", [&normalized], |row| row.get(0),
        ).map_err(download_import_storage)?;
        if !already_present {
            write_imported_file(transaction, &normalized, self.metadata, self.size, self.modified)
                .map_err(download_import_storage)?;
        }
        self.target.check_path()?;
        grant_file(self.target.path())?;
        self.target.check_path()?;
        Ok(normalized)
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) fn import_downloaded_audio(
    app: &AppHandle,
    task_id: &str,
    operation_id: &str,
    verified_target: impl FnOnce() -> ExtensionResult<VerifiedImport>,
) -> ExtensionResult<String> {
    let mut db = database(app).map_err(download_import_storage)?;
    commit_download_import(
        &mut db, task_id, operation_id,
        || {
            let target = verified_target()?;
            let cache = cover_cache_directory(app).map_err(download_import_storage)?;
            DownloadImport::prepare(target, &cache)
        },
        |transaction, prepared| prepared.write(transaction, |path| {
            app.asset_protocol_scope().allow_file(path).map_err(download_import_storage)
        }),
    )
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn download_import_storage(error: impl std::fmt::Display) -> ThemeFault {
    extension_fault("STORAGE_FAILED", "library", error.to_string())
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn download_import_receipt(db: &Connection, task_id: &str, operation_id: &str) -> ExtensionResult<Option<String>> {
    let existing: Option<(String, String)> = db.query_row(
        "SELECT task_id,path FROM audio_import_operations WHERE operation_id=?1",
        [operation_id], |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional().map_err(download_import_storage)?;
    if let Some((known_task, known_path)) = existing {
        if known_task != task_id {
            return Err(extension_fault("REVISION_CONFLICT", "operation", "入库操作已用于另一项任务"));
        }
        return Ok(Some(known_path));
    }
    Ok(None)
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn commit_download_import<T>(
    db: &mut Connection,
    task_id: &str,
    operation_id: &str,
    prepare: impl FnOnce() -> ExtensionResult<T>,
    write: impl FnOnce(&Connection, T) -> ExtensionResult<String>,
) -> ExtensionResult<String> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS audio_import_operations (
        operation_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, path TEXT NOT NULL
    )").map_err(download_import_storage)?;
    if let Some(path) = download_import_receipt(db, task_id, operation_id)? {
        return Ok(path);
    }
    let prepared = match prepare() {
        Ok(target) => target,
        Err(error) => return download_import_receipt(db, task_id, operation_id)?.ok_or(error),
    };
    let transaction = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(download_import_storage)?;
    // Another request may have recorded the receipt while this file was verified.
    if let Some(path) = download_import_receipt(&transaction, task_id, operation_id)? {
        return Ok(path);
    }
    let normalized = write(&transaction, prepared)?;
    transaction.execute(
        "INSERT INTO audio_import_operations(operation_id,task_id,path) VALUES(?1,?2,?3)",
        params![operation_id, task_id, normalized],
    ).map_err(download_import_storage)?;
    transaction.commit().map_err(download_import_storage)?;
    Ok(normalized)
}

#[tauri::command]
pub async fn load_track_lyrics(app: AppHandle, path: String) -> Result<Option<String>, String> {
    run_blocking(move || {
        let connection = database(&app)?;
        let lyric_cache: Option<String> = connection
            .query_row(
                "SELECT COALESCE(plugin_lyric, lyric_cache) FROM library_tracks WHERE path=?1",
                params![path],
                |row| row.get(0),
            )
            .unwrap_or(None);
        if lyric_cache.is_some() {
            return Ok(lyric_cache);
        }
        // One-off files selected from the system picker may not have been added
        // to the library database. They still support a same-name LRC beside the media.
        let lyric_path = paired_lyric(Path::new(&path));
        Ok(lyric_path
            .and_then(|candidate| fs::read(candidate).ok())
            .map(|bytes| decode_lyric(&bytes)))
    })
    .await
}

// Source plugins never receive this local target or the current lyric revision.
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) mod plugin_lyrics {
    use super::*;
    use rusqlite::{OptionalExtension, TransactionBehavior};

    pub struct Target {
        path: String,
        revision: blake3::Hash,
    }

    impl Target {
        pub fn capture(db: &Connection, path: String) -> Result<Self, String> {
            if path.len() > 8192 {
                return Err("曲目路径过长".into());
            }
            let revision = revision(db, &path)?;
            Ok(Self { path, revision })
        }

        pub fn apply(&self, mut db: Connection, lyric: &str) -> Result<(), String> {
            let transaction = db.transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|error| error.to_string())?;
            if revision(&transaction, &self.path)? != self.revision {
                return Err("曲目或歌词已更改，请重新搜索".into());
            }
            transaction.execute(
                "UPDATE library_tracks SET plugin_lyric=?1 WHERE path=?2",
                params![lyric, self.path],
            ).map_err(|error| error.to_string())?;
            transaction.commit().map_err(|error| error.to_string())
        }
    }

    fn revision(db: &Connection, path: &str) -> Result<blake3::Hash, String> {
        let row: Option<(Option<String>, Option<String>, Option<String>)> = db.query_row(
            "SELECT lyric_path, lyric_cache, plugin_lyric FROM library_tracks WHERE path=?1",
            [path],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        ).optional().map_err(|error| error.to_string())?;
        let row = row.ok_or_else(|| "请先将这首歌加入音乐库".to_owned())?;
        let unavailable = |_| "曲目文件已不可用".to_owned();
        let canonical = fs::canonicalize(path).map_err(unavailable)?;
        let mut options = fs::OpenOptions::new();
        options.read(true);
        #[cfg(target_os = "macos")]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::fs::OpenOptionsExt;
            use windows_sys::Win32::Storage::FileSystem::FILE_READ_ATTRIBUTES;
            options.access_mode(FILE_READ_ATTRIBUTES);
        }
        let file = options.open(&canonical).map_err(unavailable)?;
        let metadata = file.metadata().map_err(unavailable)?;
        if !metadata.is_file() {
            return Err("曲目文件已不可用".into());
        }
        let identity = crate::desktop::native_file_identity(&file).map_err(unavailable)?;
        let sidecar = paired_lyric(&canonical).map(|sidecar| {
            use std::io::Read;
            let mut bytes = Vec::new();
            let max = crate::extensions::worker::limits().lyrics_bytes;
            fs::File::open(&sidecar).and_then(|file| file.take((max + 1) as u64).read_to_end(&mut bytes))
                .map_err(|_| "现有歌词文件无法读取".to_owned())?;
            if bytes.len() > max { return Err("现有歌词文件超出大小限制".to_owned()); }
            Ok((sidecar, blake3::hash(&bytes).to_hex().to_string()))
        }).transpose()?;
        let fingerprint = serde_json::to_vec(&(
            canonical, identity, metadata.len(), metadata.modified().ok(), row, sidecar,
        )).map_err(|error| error.to_string())?;
        Ok(blake3::hash(&fingerprint))
    }
}

#[derive(Deserialize)]
struct NeteaseSearchResponse {
    result: Option<NeteaseSearchResult>,
}

#[derive(Deserialize)]
struct NeteaseSearchResult {
    songs: Option<Vec<NeteaseSong>>,
}

#[derive(Deserialize)]
struct NeteaseSong {
    id: i64,
    name: String,
    artists: Option<Vec<NeteaseArtist>>,
    album: Option<NeteaseAlbum>,
    #[serde(rename = "duration")]
    duration_ms: Option<u64>,
}

#[derive(Deserialize)]
struct NeteaseArtist {
    name: String,
}

#[derive(Deserialize)]
struct NeteaseAlbum {
    name: String,
    #[serde(rename = "picUrl")]
    pic_url: Option<String>,
}

#[derive(Deserialize)]
struct NeteaseLyricResponse {
    lrc: Option<NeteaseLyricBody>,
}

#[derive(Deserialize)]
struct NeteaseLyricBody {
    lyric: Option<String>,
}

#[derive(Deserialize)]
struct QqSearchResponse {
    data: Option<QqSearchData>,
}

#[derive(Deserialize)]
struct QqSearchData {
    song: Option<QqSongPage>,
}

#[derive(Deserialize)]
struct QqSongPage {
    list: Option<Vec<QqSong>>,
}

#[derive(Deserialize)]
struct QqSong {
    mid: String,
    name: String,
    singer: Option<Vec<QqSinger>>,
    album: Option<QqAlbum>,
    interval: Option<u64>,
}

#[derive(Deserialize)]
struct QqSinger {
    name: String,
}

#[derive(Deserialize)]
struct QqAlbum {
    name: String,
    mid: String,
}

#[derive(Deserialize)]
struct QqLyricResponse {
    code: Option<i64>,
    lyric: Option<String>,
}

fn netease_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (compatible; NanoMusic/0.1)")
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|error| error.to_string())
}

fn qq_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (compatible; NanoMusic/0.1)")
        .default_headers({
            let mut headers = reqwest::header::HeaderMap::new();
            headers.insert(
                reqwest::header::REFERER,
                reqwest::header::HeaderValue::from_static("https://y.qq.com/"),
            );
            headers
        })
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|error| error.to_string())
}

async fn search_netease_lyrics(terms: &str) -> Result<Vec<OnlineLyricCandidate>, String> {
    let response = netease_client()?
        .get("https://music.163.com/api/search/get/web")
        .query(&[
            ("s", terms),
            ("type", "1"),
            ("offset", "0"),
            ("total", "true"),
            ("limit", "30"),
        ])
        .send()
        .await
        .map_err(|error| format!("网易云歌词搜索请求失败：{error}"))?
        .error_for_status()
        .map_err(|error| format!("网易云歌词搜索服务不可用：{error}"))?
        .json::<NeteaseSearchResponse>()
        .await
        .map_err(|error| format!("网易云歌词搜索结果无法解析：{error}"))?;
    Ok(response
        .result
        .and_then(|result| result.songs)
        .unwrap_or_default()
        .into_iter()
        .map(|song| {
            let album = song.album;
            OnlineLyricCandidate {
                id: song.id.to_string(),
                cover_id: song.id.to_string(),
                cover_url: album.as_ref().and_then(|album| album.pic_url.clone()),
                source: "netease".to_string(),
                title: song.name,
                artist: song
                    .artists
                    .unwrap_or_default()
                    .into_iter()
                    .map(|artist| artist.name)
                    .collect::<Vec<_>>()
                    .join(" / "),
                album: album.map(|album| album.name).unwrap_or_default(),
                duration_ms: song.duration_ms,
            }
        })
        .collect())
}

async fn search_qq_lyrics(terms: &str) -> Result<Vec<OnlineLyricCandidate>, String> {
    let response = qq_client()?
        .get("https://c.y.qq.com/soso/fcgi-bin/client_search_cp")
        .query(&[
            ("p", "1"),
            ("n", "30"),
            ("w", terms),
            ("format", "json"),
            ("new_json", "1"),
            ("platform", "yqq.json"),
            ("needNewCode", "0"),
        ])
        .send()
        .await
        .map_err(|error| format!("QQ 音乐歌词搜索请求失败：{error}"))?
        .error_for_status()
        .map_err(|error| format!("QQ 音乐歌词搜索服务不可用：{error}"))?
        .json::<QqSearchResponse>()
        .await
        .map_err(|error| format!("QQ 音乐歌词搜索结果无法解析：{error}"))?;
    Ok(response
        .data
        .and_then(|data| data.song)
        .and_then(|page| page.list)
        .unwrap_or_default()
        .into_iter()
        .map(|song| {
            let album = song.album;
            OnlineLyricCandidate {
                id: song.mid,
                cover_id: album
                    .as_ref()
                    .map(|album| album.mid.clone())
                    .unwrap_or_default(),
                cover_url: album.as_ref().map(|album| {
                    format!(
                        "https://y.gtimg.cn/music/photo_new/T002R300x300M000{}.jpg",
                        album.mid
                    )
                }),
                source: "qq".to_string(),
                title: song.name,
                artist: song
                    .singer
                    .unwrap_or_default()
                    .into_iter()
                    .map(|artist| artist.name)
                    .collect::<Vec<_>>()
                    .join(" / "),
                album: album.map(|album| album.name).unwrap_or_default(),
                duration_ms: song.interval.map(|seconds| seconds * 1000),
            }
        })
        .collect())
}

/// Searches only when the user explicitly opens the lyric matcher and presses Search.
#[tauri::command]
pub async fn search_online_lyrics(
    artist: String,
    title: String,
    album: String,
) -> Result<OnlineLyricSearchResult, String> {
    let terms = [artist.trim(), title.trim(), album.trim()]
        .into_iter()
        .filter(|value| !value.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if terms.is_empty() {
        return Err("请输入歌曲名、艺术家或专辑名后再搜索".to_string());
    }
    match search_netease_lyrics(&terms).await {
        Ok(candidates) if !candidates.is_empty() => Ok(OnlineLyricSearchResult {
            source: "netease".to_string(),
            candidates,
        }),
        // QQ is deliberately a fallback: use it only when NetEase is unavailable or empty.
        Ok(_) | Err(_) => Ok(OnlineLyricSearchResult {
            source: "qq".to_string(),
            candidates: search_qq_lyrics(&terms).await?,
        }),
    }
}

#[tauri::command]
pub async fn search_more_online_lyrics(
    artist: String,
    title: String,
    album: String,
) -> Result<Vec<OnlineLyricCandidate>, String> {
    let terms = [artist.trim(), title.trim(), album.trim()]
        .into_iter()
        .filter(|value| !value.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if terms.is_empty() {
        return Err("请输入歌曲名、艺术家或专辑名后再搜索".to_string());
    }
    search_qq_lyrics(&terms).await
}

/// Downloads a selected candidate and pairs it with the local media filename.
#[tauri::command]
pub async fn download_online_lyrics(
    app: AppHandle,
    path: String,
    source: String,
    song_id: String,
) -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
        let root = app.path().app_data_dir().map_err(|e| e.to_string())?.join("files/imported-music")
            .canonicalize().map_err(|e| e.to_string())?;
        let file = PathBuf::from(&path).canonicalize().map_err(|e| e.to_string())?;
        if !file.is_file() || !file.starts_with(root) { return Err("只能为已导入的音乐保存歌词".into()); }
    }
    let lyric = if source == "netease" {
        netease_client()?
            .get("https://music.163.com/api/song/lyric")
            .query(&[
                ("id", song_id.as_str()),
                ("lv", "-1"),
                ("kv", "-1"),
                ("tv", "-1"),
            ])
            .send()
            .await
            .map_err(|error| format!("歌词下载请求失败：{error}"))?
            .error_for_status()
            .map_err(|error| format!("歌词下载服务不可用：{error}"))?
            .json::<NeteaseLyricResponse>()
            .await
            .map_err(|error| format!("歌词内容无法解析：{error}"))?
            .lrc
            .and_then(|body| body.lyric)
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "该歌曲没有可下载的逐行歌词".to_string())?
    } else if source == "qq" {
        let response = qq_client()?
            .get("https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg")
            .query(&[
                ("songmid", song_id.as_str()),
                ("g_tk", "5381"),
                ("format", "json"),
                ("nobase64", "1"),
                ("platform", "yqq.json"),
                ("needNewCode", "0"),
            ])
            .send()
            .await
            .map_err(|error| format!("QQ 音乐歌词下载请求失败：{error}"))?
            .error_for_status()
            .map_err(|error| format!("QQ 音乐歌词下载服务不可用：{error}"))?
            .json::<QqLyricResponse>()
            .await
            .map_err(|error| format!("QQ 音乐歌词内容无法解析：{error}"))?;
        if response.code.unwrap_or_default() != 0 {
            return Err("QQ 音乐未返回可下载歌词".to_string());
        }
        response
            .lyric
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "该歌曲没有可下载的逐行歌词".to_string())?
    } else {
        return Err("不支持的歌词来源".to_string());
    };
    if !lyric.contains('[') {
        return Err("该歌曲没有可用的 LRC 时间轴歌词".to_string());
    }
    let media_path = PathBuf::from(&path);
    let lyric_path = media_path.with_extension("lrc");
    fs::write(&lyric_path, &lyric).map_err(|error| format!("无法写入歌词文件：{error}"))?;
    let lyric_path_string = normalized_path_string(&lyric_path);
    let cached_lyric_path = lyric_path_string.clone();
    run_blocking(move || {
        let connection = database(&app)?;
        connection
            .execute(
                "UPDATE library_tracks SET lyric_path=?1, lyric_cache=?2, plugin_lyric=NULL WHERE path=?3",
                params![cached_lyric_path, lyric, path],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
    })
    .await?;
    Ok(lyric_path_string)
}

#[tauri::command]
pub async fn download_online_cover(
    app: AppHandle,
    path: String,
    source: String,
    cover_id: String,
) -> Result<Option<LibraryTrack>, String> {
    let url = if source == "qq" {
        if cover_id.is_empty() {
            return Err("QQ 音乐未提供专辑封面".to_string());
        }
        format!("https://y.gtimg.cn/music/photo_new/T002R500x500M000{cover_id}.jpg")
    } else if source == "netease" {
        let detail: NeteaseDetailResponse = netease_client()?
            .get("https://music.163.com/api/song/detail/")
            .query(&[
                ("id", cover_id.as_str()),
                ("ids", format!("[{}]", cover_id).as_str()),
            ])
            .send()
            .await
            .map_err(|error| format!("网易云封面请求失败：{error}"))?
            .error_for_status()
            .map_err(|error| error.to_string())?
            .json()
            .await
            .map_err(|error| format!("网易云封面结果无法解析：{error}"))?;
        detail
            .songs
            .into_iter()
            .next()
            .and_then(|song| song.album.and_then(|album| album.pic_url))
            .ok_or_else(|| "网易云未提供专辑封面".to_string())?
    } else {
        return Err("不支持的封面来源".to_string());
    };
    let response = reqwest::Client::new()
        .get(&url)
        .send()
        .await
        .map_err(|error| format!("封面下载失败：{error}"))?
        .error_for_status()
        .map_err(|error| error.to_string())?;
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("封面读取失败：{error}"))?;
    if bytes.is_empty() {
        return Err("下载的封面为空".to_string());
    }
    let cover_path = online_cover_cache_path(
        &app,
        &format!("{source}-{cover_id}"),
        content_type.as_deref(),
        &bytes,
    )?;
    fs::write(&cover_path, &bytes).map_err(|error| format!("无法保存封面：{error}"))?;
    let cover_path = normalized_path_string(&cover_path);
    run_blocking(move || {
        let connection = database(&app)?;
        connection
            .execute(
                "UPDATE library_tracks SET cover_path=?2 WHERE path=?1",
                params![&path, &cover_path],
            )
            .map_err(|error| error.to_string())?;
        Ok(query_tracks(&connection)?
            .into_iter()
            .find(|track| track.path == path))
    })
    .await
}

#[derive(Deserialize)]
struct NeteaseDetailResponse {
    songs: Vec<NeteaseDetailSong>,
}
#[derive(Deserialize)]
struct NeteaseDetailSong {
    album: Option<NeteaseDetailAlbum>,
}
#[derive(Deserialize)]
struct NeteaseDetailAlbum {
    #[serde(rename = "picUrl")]
    pic_url: Option<String>,
}

#[derive(Deserialize)]
struct MusicBrainzSearch {
    recordings: Vec<MusicBrainzRecording>,
}

#[derive(Deserialize)]
struct MusicBrainzRecording {
    id: String,
    title: String,
    score: Option<u8>,
    #[serde(rename = "artist-credit")]
    artist_credit: Option<Vec<MusicBrainzArtistCredit>>,
    releases: Option<Vec<MusicBrainzRelease>>,
}

#[derive(Deserialize)]
struct MusicBrainzArtistCredit {
    name: Option<String>,
    artist: Option<MusicBrainzArtist>,
}

#[derive(Deserialize)]
struct MusicBrainzArtist {
    name: String,
}

#[derive(Deserialize)]
struct MusicBrainzRelease {
    id: String,
    title: String,
}

struct OnlineCandidate {
    recording_id: String,
    release_id: Option<String>,
    album: Option<String>,
}

fn online_key(value: &str) -> String {
    value
        .chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn known_artist(value: &str) -> bool {
    !value.trim().is_empty() && value != "未知艺术家"
}

fn artist_name(recording: &MusicBrainzRecording) -> Option<String> {
    let names: Vec<_> = recording
        .artist_credit
        .as_ref()?
        .iter()
        .filter_map(|credit| {
            credit
                .name
                .clone()
                .or_else(|| credit.artist.as_ref().map(|artist| artist.name.clone()))
        })
        .collect();
    (!names.is_empty()).then(|| names.join(" / "))
}

fn high_confidence_candidate(
    title: &str,
    artist: &str,
    recording: &MusicBrainzRecording,
) -> Option<OnlineCandidate> {
    // Do not bind a title-only result: remasters and same-name Chinese songs are common.
    if !known_artist(artist)
        || online_key(title) != online_key(&recording.title)
        || recording.score.unwrap_or(0) < 90
    {
        return None;
    }
    let remote_artist = artist_name(recording)?;
    let local_artist = online_key(artist);
    let remote_artist_key = online_key(&remote_artist);
    if local_artist != remote_artist_key
        && !remote_artist_key.contains(&local_artist)
        && !local_artist.contains(&remote_artist_key)
    {
        return None;
    }
    let release = recording
        .releases
        .as_ref()
        .and_then(|releases| releases.first());
    Some(OnlineCandidate {
        recording_id: recording.id.clone(),
        release_id: release.map(|value| value.id.clone()),
        album: release.map(|value| value.title.clone()),
    })
}

async fn lookup_musicbrainz(
    client: &reqwest::Client,
    title: &str,
    artist: &str,
) -> Option<OnlineCandidate> {
    let mut url = reqwest::Url::parse("https://musicbrainz.org/ws/2/recording/").ok()?;
    let query = format!(
        "recording:\"{}\" AND artist:\"{}\"",
        title.replace('"', ""),
        artist.replace('"', "")
    );
    url.query_pairs_mut()
        .append_pair("query", &query)
        .append_pair("fmt", "json")
        .append_pair("limit", "5");
    let response = client
        .get(url)
        .header(
            reqwest::header::USER_AGENT,
            "NanoMusic/0.1 (local metadata enrichment)",
        )
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let found: MusicBrainzSearch = response.json().await.ok()?;
    found
        .recordings
        .iter()
        .find_map(|recording| high_confidence_candidate(title, artist, recording))
}

fn online_cover_cache_path(
    app: &AppHandle,
    release_id: &str,
    content_type: Option<&str>,
    bytes: &[u8],
) -> Result<PathBuf, String> {
    let extension = match content_type.unwrap_or_default() {
        value if value.contains("png") => "png",
        value if value.contains("webp") => "webp",
        _ => "jpg",
    };
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    release_id.hash(&mut hasher);
    bytes.len().hash(&mut hasher);
    Ok(cover_cache_directory(app)?.join(format!("online-{:016x}.{extension}", hasher.finish())))
}

async fn download_cover(
    client: &reqwest::Client,
    app: &AppHandle,
    release_id: &str,
) -> Option<String> {
    let response = client
        .get(format!(
            "https://coverartarchive.org/release/{release_id}/front-250"
        ))
        .header(
            reqwest::header::USER_AGENT,
            "NanoMusic/0.1 (local metadata enrichment)",
        )
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let bytes = response.bytes().await.ok()?;
    if bytes.len() < 64 || bytes.len() > 10 * 1024 * 1024 {
        return None;
    }
    let app = app.clone();
    let release_id = release_id.to_string();
    run_blocking(move || {
        let path = online_cover_cache_path(&app, &release_id, content_type.as_deref(), &bytes)?;
        if !path.is_file() {
            fs::write(&path, &bytes).map_err(|error| error.to_string())?;
        }
        Ok(normalized_path_string(&path))
    })
    .await
    .ok()
}

#[derive(Deserialize)]
struct DeezerArtistSearch {
    data: Vec<DeezerArtist>,
}
#[derive(Deserialize)]
struct DeezerArtist {
    name: String,
    picture_medium: Option<String>,
    picture_big: Option<String>,
}

#[derive(Deserialize)]
struct LastFmArtistResponse {
    artist: LastFmArtist,
}
#[derive(Deserialize)]
struct LastFmArtist {
    image: Vec<LastFmImage>,
}
#[derive(Deserialize)]
struct LastFmImage {
    #[serde(rename = "#text")]
    url: String,
    size: String,
}

#[derive(Deserialize)]
struct MusicBrainzArtistSearch {
    artists: Vec<MusicBrainzArtistProfile>,
}
#[derive(Deserialize)]
struct MusicBrainzArtistProfile {
    id: String,
    name: String,
    aliases: Option<Vec<MusicBrainzArtistAlias>>,
}
#[derive(Deserialize)]
struct MusicBrainzArtistAlias {
    name: String,
}

#[derive(Deserialize)]
struct FanartArtistImages {
    artistthumb: Option<Vec<FanartImage>>,
    artistbackground: Option<Vec<FanartImage>>,
}
#[derive(Deserialize)]
struct FanartImage {
    url: String,
}

fn artist_cache_directory(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("artist-cache");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory)
}

fn primary_artist_name(value: &str) -> &str {
    value
        .split(['/', '&', ';', ','])
        .next()
        .unwrap_or(value)
        .trim()
}

fn artist_aliases(value: &str) -> Vec<String> {
    let primary = primary_artist_name(value).trim();
    let mut aliases = vec![primary.to_string()];
    let base = primary
        .split(['(', '（', '[', '【'])
        .next()
        .unwrap_or(primary)
        .trim();
    if !base.is_empty() {
        aliases.push(base.to_string());
    }
    for (open, close) in [("(", ")"), ("（", "）"), ("[", "]"), ("【", "】")] {
        if let Some(start) = primary.find(open) {
            let content = &primary[start + open.len()..];
            if let Some(end) = content.find(close) {
                let alias = content[..end].trim();
                if !alias.is_empty() {
                    aliases.push(alias.to_string());
                }
            }
        }
    }
    aliases.sort_by_key(|alias| std::cmp::Reverse(alias.chars().count()));
    aliases.dedup_by(|left, right| online_key(left) == online_key(right));
    aliases
}

fn name_matches_artist_alias(name: &str, aliases: &[String]) -> bool {
    let key = online_key(name);
    aliases.iter().any(|alias| online_key(alias) == key)
}

async fn lookup_lastfm_artist_photo(
    client: &reqwest::Client,
    aliases: &[String],
    api_key: &str,
) -> Option<String> {
    if api_key.trim().is_empty() {
        return None;
    }
    for artist in aliases {
        let mut url = reqwest::Url::parse("https://ws.audioscrobbler.com/2.0/").ok()?;
        url.query_pairs_mut()
            .append_pair("method", "artist.getinfo")
            .append_pair("artist", artist)
            .append_pair("api_key", api_key.trim())
            .append_pair("autocorrect", "1")
            .append_pair("format", "json");
        let response = client
            .get(url)
            .header(
                reqwest::header::USER_AGENT,
                "NanoMusic/0.1 (artist image cache)",
            )
            .send()
            .await
            .ok()?;
        if !response.status().is_success() {
            continue;
        }
        let Ok(result) = response.json::<LastFmArtistResponse>().await else {
            continue;
        };
        if let Some(image) = result.artist.image.into_iter().rev().find(|image| {
            !image.url.trim().is_empty()
                && matches!(image.size.as_str(), "mega" | "extralarge" | "large")
        }) {
            return Some(image.url);
        }
    }
    None
}

fn throttle_musicbrainz_request() {
    static LAST_REQUEST: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();
    let guard = LAST_REQUEST.get_or_init(|| Mutex::new(None));
    let mut last = guard.lock().expect("musicbrainz throttle lock poisoned");
    if let Some(previous) = *last {
        let elapsed = previous.elapsed();
        if elapsed < Duration::from_millis(1100) {
            std::thread::sleep(Duration::from_millis(1100) - elapsed);
        }
    }
    *last = Some(Instant::now());
}

async fn lookup_fanart_artist_photo(
    client: &reqwest::Client,
    aliases: &[String],
    api_key: &str,
) -> Option<String> {
    if api_key.trim().is_empty() {
        return None;
    }
    let mut mbid = None;
    for artist in aliases {
        run_blocking(|| {
            throttle_musicbrainz_request();
            Ok(())
        })
        .await
        .ok()?;
        let mut url = reqwest::Url::parse("https://musicbrainz.org/ws/2/artist/").ok()?;
        url.query_pairs_mut()
            .append_pair("query", &format!("artist:\"{}\"", artist.replace('"', "")))
            .append_pair("fmt", "json")
            .append_pair("limit", "5");
        let response = client
            .get(url)
            .header(
                reqwest::header::USER_AGENT,
                "NanoMusic/0.1 (https://github.com/NanoMusic)",
            )
            .send()
            .await
            .ok()?;
        if !response.status().is_success() {
            continue;
        }
        let Ok(result) = response.json::<MusicBrainzArtistSearch>().await else {
            continue;
        };
        if let Some(found) = result.artists.into_iter().find(|candidate| {
            name_matches_artist_alias(&candidate.name, aliases)
                || candidate.aliases.as_ref().is_some_and(|items| {
                    items
                        .iter()
                        .any(|alias| name_matches_artist_alias(&alias.name, aliases))
                })
        }) {
            mbid = Some(found.id);
            break;
        }
    }
    let mbid = mbid?;
    let url = format!(
        "https://webservice.fanart.tv/v3.2/music/{mbid}?api_key={}",
        api_key.trim()
    );
    let response = client
        .get(url)
        .header(
            reqwest::header::USER_AGENT,
            "NanoMusic/0.1 (artist image cache)",
        )
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let result: FanartArtistImages = response.json().await.ok()?;
    result
        .artistthumb
        .into_iter()
        .flatten()
        .chain(result.artistbackground.into_iter().flatten())
        .find_map(|image| (!image.url.trim().is_empty()).then_some(image.url))
}

async fn lookup_deezer_artist_photo(
    client: &reqwest::Client,
    aliases: &[String],
) -> Option<String> {
    for artist in aliases {
        let mut url = reqwest::Url::parse("https://api.deezer.com/search/artist").ok()?;
        url.query_pairs_mut()
            .append_pair("q", artist)
            .append_pair("limit", "5");
        let response = client
            .get(url)
            .header(
                reqwest::header::USER_AGENT,
                "NanoMusic/0.1 (artist image cache)",
            )
            .send()
            .await
            .ok()?;
        if !response.status().is_success() {
            continue;
        }
        let Ok(results) = response.json::<DeezerArtistSearch>().await else {
            continue;
        };
        if let Some(image) = results
            .data
            .into_iter()
            .find(|candidate| name_matches_artist_alias(&candidate.name, aliases))
            .and_then(|candidate| candidate.picture_big.or(candidate.picture_medium))
            .filter(|url| !url.contains("/artist//"))
        {
            return Some(image);
        }
    }
    None
}

fn artist_lookup_context(lastfm_api_key: Option<&str>, fanart_api_key: Option<&str>) -> String {
    let digest = |value: Option<&str>| {
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        value.unwrap_or_default().trim().hash(&mut hasher);
        format!("{:016x}", hasher.finish())
    };
    format!(
        "artist-v3:{}:{}",
        digest(lastfm_api_key),
        digest(fanart_api_key)
    )
}

async fn download_artist_photo(
    client: &reqwest::Client,
    app: &AppHandle,
    artist: &str,
    url: String,
) -> Option<String> {
    let response = client
        .get(url)
        .header(
            reqwest::header::USER_AGENT,
            "NanoMusic/0.1 (artist image cache)",
        )
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let bytes = response.bytes().await.ok()?;
    // Deezer may return a tiny generic silhouette for artists without a portrait.
    // Rejecting it is preferable to presenting a false "photo" in the artist card.
    if bytes.len() < 16 * 1024 || bytes.len() > 5 * 1024 * 1024 {
        return None;
    }
    let app = app.clone();
    let artist = artist.to_string();
    run_blocking(move || {
        let extension = if content_type.contains("png") {
            "png"
        } else if content_type.contains("webp") {
            "webp"
        } else {
            "jpg"
        };
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        artist.hash(&mut hasher);
        bytes.len().hash(&mut hasher);
        let path = artist_cache_directory(&app)?
            .join(format!("artist-{:016x}.{extension}", hasher.finish()));
        if !path.is_file() {
            fs::write(&path, &bytes).map_err(|error| error.to_string())?;
        }
        Ok(normalized_path_string(&path))
    })
    .await
    .ok()
}

#[tauri::command]
pub async fn enrich_artist_image(
    app: AppHandle,
    artist: String,
    last_fm_api_key: Option<String>,
    fanart_api_key: Option<String>,
) -> Result<ArtistProfile, String> {
    let artist = artist.trim().to_string();
    if !known_artist(&artist) {
        return Ok(ArtistProfile {
            artist,
            image_path: None,
            source: None,
        });
    }
    let context = artist_lookup_context(last_fm_api_key.as_deref(), fanart_api_key.as_deref());
    let query_artist = artist.clone();
    let query_app = app.clone();
    let cached: Option<(Option<String>, i64, Option<String>, Option<String>)> = run_blocking(move || {
        let connection = database(&query_app)?;
        connection.query_row("SELECT image_path, lookup_attempted_ms, lookup_context, source FROM artist_images WHERE artist=?1", params![query_artist], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))).optional().map_err(|error| error.to_string())
    }).await?;
    if let Some((image_path, attempted, cached_context, source)) = cached {
        if cached_context.as_deref() == Some(&context)
            && (image_path.is_some() || now_ms().saturating_sub(attempted) < 7 * 86_400_000)
        {
            return Ok(ArtistProfile {
                artist,
                image_path,
                source,
            });
        }
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|error| error.to_string())?;
    let aliases = artist_aliases(&artist);
    let photo = if let Some(url) = lookup_lastfm_artist_photo(
        &client,
        &aliases,
        last_fm_api_key.as_deref().unwrap_or_default(),
    )
    .await
    {
        Some((url, "lastfm"))
    } else if let Some(url) = lookup_fanart_artist_photo(
        &client,
        &aliases,
        fanart_api_key.as_deref().unwrap_or_default(),
    )
    .await
    {
        Some((url, "fanart"))
    } else {
        lookup_deezer_artist_photo(&client, &aliases)
            .await
            .map(|url| (url, "deezer"))
    };
    let (image_path, source) = match photo {
        Some((url, source)) => {
            let image_path = download_artist_photo(&client, &app, &artist, url).await;
            let source = image_path.as_ref().map(|_| source.to_string());
            (image_path, source)
        }
        None => (None, None),
    };
    let store_artist = artist.clone();
    let store_path = image_path.clone();
    let store_context = context;
    let store_source = source.clone();
    run_blocking(move || {
        let connection = database(&app)?;
        connection.execute("INSERT INTO artist_images (artist, image_path, lookup_attempted_ms, lookup_context, source) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(artist) DO UPDATE SET image_path=excluded.image_path, lookup_attempted_ms=excluded.lookup_attempted_ms, lookup_context=excluded.lookup_context, source=excluded.source", params![store_artist, store_path, now_ms(), store_context, store_source]).map_err(|error| error.to_string())?;
        Ok(())
    }).await?;
    Ok(ArtistProfile {
        artist,
        image_path,
        source,
    })
}

// This is intentionally per-track and only called when playback selects a song
// that has no local cover. It never walks the existing library or prompts users.
#[tauri::command]
pub async fn enrich_track_metadata(
    app: AppHandle,
    path: String,
) -> Result<Option<LibraryTrack>, String> {
    let lookup_app = app.clone();
    let lookup_path = path.clone();
    let (title, artist, _album, cover_path, last_attempt): (String, String, Option<String>, Option<String>, Option<i64>) = run_blocking(move || {
        let connection = database(&lookup_app)?;
        connection.query_row("SELECT title, artist, album, cover_path, metadata_lookup_attempted_ms FROM library_tracks WHERE path=?1", params![lookup_path], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?))).map_err(|_| "歌曲不在本地媒体库中".to_string())
    }).await?;
    if cover_path.is_some() || !known_artist(&artist) {
        return Ok(None);
    }
    // A no-result lookup is cached for a week, so repeat playback never causes a request storm.
    if last_attempt.is_some_and(|value| now_ms().saturating_sub(value) < 7 * 86_400_000) {
        return Ok(None);
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|error| error.to_string())?;
    let candidate = lookup_musicbrainz(&client, &title, &artist).await;
    let cover = match candidate
        .as_ref()
        .and_then(|value| value.release_id.as_deref())
    {
        Some(release_id) => download_cover(&client, &app, release_id).await,
        None => None,
    };
    run_blocking(move || {
        let connection = database(&app)?;
        if let Some(candidate) = candidate {
            connection.execute(
                "UPDATE library_tracks SET album=COALESCE(NULLIF(trim(album), ''), ?2), cover_path=COALESCE(cover_path, ?3), metadata_lookup_attempted_ms=?4, external_provider='musicbrainz', external_recording_id=?5, external_release_id=?6 WHERE path=?1",
                params![&path, candidate.album, cover, now_ms(), candidate.recording_id, candidate.release_id],
            ).map_err(|error| error.to_string())?;
        } else {
            connection.execute("UPDATE library_tracks SET metadata_lookup_attempted_ms=?2 WHERE path=?1", params![&path, now_ms()]).map_err(|error| error.to_string())?;
        }
        Ok(query_tracks(&connection)?.into_iter().find(|track| track.path == path))
    }).await
}

#[tauri::command]
pub fn set_favorite(app: AppHandle, path: String, favorite: bool) -> Result<(), String> {
    database(&app)?
        .execute(
            "UPDATE library_tracks
         SET favorite=?2,
             favorite_at_ms=CASE
               WHEN ?2=0 THEN NULL
               WHEN favorite=0 THEN ?3
               ELSE favorite_at_ms
             END
         WHERE path=?1",
            params![path, favorite as i64, now_ms()],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn record_playback(app: AppHandle, path: String) -> Result<(), String> {
    let mut connection = database(&app)?;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    let now = now_ms();
    let updated = transaction
        .execute(
            "UPDATE library_tracks SET play_count=play_count+1, last_played_ms=?2 WHERE path=?1",
            params![path, now],
        )
        .map_err(|error| error.to_string())?;
    if updated == 0 { return Ok(()); }
    // Old rows retain their duration estimate; new plays get actual time from
    // listening_segments, never the full song length at the moment of selection.
    transaction.execute(
        "INSERT INTO play_history (track_path, played_at_ms, duration_ms) VALUES (?1, ?2, 0)",
        params![path, now],
    ).map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn record_listening_segment(app: AppHandle, path: String, start_ms: i64, end_ms: i64) -> Result<(), String> {
    crate::playback_stats::record_segment(&mut database(&app)?, &path, start_ms, end_ms)
}

#[tauri::command]
pub fn get_playback_stats(app: AppHandle, start_ms: i64, end_ms: i64, day_boundaries: Vec<i64>) -> Result<PlaybackStats, String> {
    crate::playback_stats::query(&database(&app)?, start_ms, end_ms, &day_boundaries)
}

fn query_playlists(connection: &Connection) -> Result<Vec<LibraryPlaylist>, String> {
    let mut statement = connection.prepare(
        "SELECT playlist.id, playlist.title, playlist.description, playlist.cover_path, COUNT(playlist_track.track_path)
         FROM library_playlists AS playlist
         LEFT JOIN library_playlist_tracks AS playlist_track ON playlist_track.playlist_id = playlist.id
         GROUP BY playlist.id
         ORDER BY playlist.created_at_ms DESC"
    ).map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok(LibraryPlaylist {
                id: row.get(0)?,
                title: row.get(1)?,
                description: row.get(2)?,
                cover_path: row.get(3)?,
                track_count: row.get::<_, i64>(4)?.max(0) as u32,
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "android")]
fn android_cover_pick(app: &AppHandle, source: PathBuf) -> Result<PathBuf, String> {
    let root = app.path().app_cache_dir().map_err(|error| error.to_string())?
        .join("playlist-cover-picks").canonicalize().map_err(|error| error.to_string())?;
    let source = source.canonicalize().map_err(|error| error.to_string())?;
    if !source.starts_with(root) {
        return Err("选择的封面不在 Android 应用缓存目录中".to_string());
    }
    Ok(source)
}

fn copy_playlist_cover(
    app: &AppHandle,
    source_path: Option<String>,
) -> Result<Option<String>, String> {
    let Some(source_path) = source_path else {
        return Ok(None);
    };
    let source = PathBuf::from(source_path);
    #[cfg(target_os = "android")]
    let source = android_cover_pick(app, source)?;
    if !source.is_file() {
        return Err("选择的歌单封面文件不可读取".to_string());
    }
    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .filter(|value| matches!(value.as_str(), "jpg" | "jpeg" | "png" | "gif" | "bmp"))
        .ok_or_else(|| "歌单封面仅支持 JPG、PNG、GIF 或 BMP 图片".to_string())?;
    let size = fs::metadata(&source)
        .map_err(|error| error.to_string())?
        .len();
    if size > 20 * 1024 * 1024 {
        return Err("歌单封面不能超过 20 MB".to_string());
    }
    let destination = playlist_cover_cache_directory(app)?
        .join(format!("playlist-{}-{size}.{extension}", now_ms()));
    fs::copy(source, &destination).map_err(|error| error.to_string())?;
    Ok(Some(normalized_path_string(&destination)))
}

#[tauri::command]
pub fn list_playlists(app: AppHandle) -> Result<Vec<LibraryPlaylist>, String> {
    query_playlists(&database(&app)?)
}

#[tauri::command]
pub fn create_playlist(
    app: AppHandle,
    title: String,
    description: String,
    cover_source_path: Option<String>,
    track_paths: Vec<String>,
) -> Result<Vec<LibraryPlaylist>, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("请填写歌单名称".to_string());
    }
    if title.chars().count() > 60 {
        return Err("歌单名称不能超过 60 个字符".to_string());
    }
    if description.chars().count() > 240 {
        return Err("歌单描述不能超过 240 个字符".to_string());
    }
    let cover_path = copy_playlist_cover(&app, cover_source_path)?;
    let mut connection = database(&app)?;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    transaction.execute("INSERT INTO library_playlists (title, description, cover_path, created_at_ms) VALUES (?1, ?2, ?3, ?4)", params![title, description.trim(), cover_path, now_ms()]).map_err(|error| error.to_string())?;
    let playlist_id = transaction.last_insert_rowid();
    for (position, path) in track_paths.into_iter().enumerate() {
        transaction.execute("INSERT OR IGNORE INTO library_playlist_tracks (playlist_id, track_path, position) SELECT ?1, path, ?2 FROM library_tracks WHERE path=?3", params![playlist_id, position as i64, path]).map_err(|error| error.to_string())?;
    }
    transaction.commit().map_err(|error| error.to_string())?;
    query_playlists(&connection)
}

#[tauri::command]
pub fn update_playlist(
    app: AppHandle,
    playlist_id: i64,
    title: String,
    description: String,
    cover_source_path: Option<String>,
) -> Result<Vec<LibraryPlaylist>, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("请填写歌单名称".to_string());
    }
    if title.chars().count() > 60 {
        return Err("歌单名称不能超过 60 个字符".to_string());
    }
    if description.chars().count() > 240 {
        return Err("歌单描述不能超过 240 个字符".to_string());
    }
    let new_cover_path = copy_playlist_cover(&app, cover_source_path)?;
    let connection = database(&app)?;
    let changed = connection.execute(
        "UPDATE library_playlists SET title=?2, description=?3, cover_path=COALESCE(?4, cover_path) WHERE id=?1",
        params![playlist_id, title, description.trim(), new_cover_path],
    ).map_err(|error| error.to_string())?;
    if changed == 0 {
        return Err("未找到要编辑的歌单".to_string());
    }
    query_playlists(&connection)
}

#[tauri::command]
pub fn replace_playlist_tracks(
    app: AppHandle,
    playlist_id: i64,
    track_paths: Vec<String>,
) -> Result<Vec<LibraryPlaylist>, String> {
    let mut connection = database(&app)?;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    let exists: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM library_playlists WHERE id=?1)",
            params![playlist_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if !exists {
        return Err("未找到要编辑的歌单".to_string());
    }
    transaction
        .execute(
            "DELETE FROM library_playlist_tracks WHERE playlist_id=?1",
            params![playlist_id],
        )
        .map_err(|error| error.to_string())?;
    let mut seen = HashSet::new();
    for (position, path) in track_paths.into_iter().enumerate() {
        if !seen.insert(path.clone()) {
            continue;
        }
        transaction.execute(
            "INSERT OR IGNORE INTO library_playlist_tracks (playlist_id, track_path, position) SELECT ?1, path, ?2 FROM library_tracks WHERE path=?3",
            params![playlist_id, position as i64, path],
        ).map_err(|error| error.to_string())?;
    }
    transaction.commit().map_err(|error| error.to_string())?;
    query_playlists(&connection)
}

#[tauri::command]
pub fn delete_playlist(app: AppHandle, playlist_id: i64) -> Result<Vec<LibraryPlaylist>, String> {
    let mut connection = database(&app)?;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "DELETE FROM library_playlist_tracks WHERE playlist_id=?1",
            params![playlist_id],
        )
        .map_err(|error| error.to_string())?;
    let changed = transaction
        .execute(
            "DELETE FROM library_playlists WHERE id=?1",
            params![playlist_id],
        )
        .map_err(|error| error.to_string())?;
    if changed == 0 {
        return Err("未找到要删除的歌单".to_string());
    }
    transaction.commit().map_err(|error| error.to_string())?;
    query_playlists(&connection)
}

#[tauri::command]
pub fn get_playlist_tracks(app: AppHandle, playlist_id: i64) -> Result<Vec<LibraryTrack>, String> {
    let connection = database(&app)?;
    let mut statement = connection.prepare(
        "SELECT track.path, track.title, track.artist, track.album,
                CASE WHEN track.album IS NOT NULL AND trim(track.album) <> '' THEN COALESCE(track.cover_path, (
                  SELECT shared.cover_path FROM library_tracks AS shared
                  WHERE shared.artist = track.artist AND shared.album = track.album AND shared.cover_path IS NOT NULL
                  LIMIT 1
                )) ELSE track.cover_path END,
                track.duration_ms, track.lyric_path, track.favorite, track.play_count, track.progress_ms, track.last_played_ms, track.added_at_ms, track.favorite_at_ms, track.quality_label, track.media_kind, track.external_opened_at_ms
         FROM library_playlist_tracks AS member
         JOIN library_tracks AS track ON track.path = member.track_path
         WHERE member.playlist_id = ?1 ORDER BY member.position"
    ).map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![playlist_id], |row| {
            Ok(LibraryTrack {
                path: row.get(0)?,
                title: row.get(1)?,
                artist: row.get(2)?,
                album: row.get(3)?,
                cover_path: row.get(4)?,
                duration_ms: row
                    .get::<_, Option<i64>>(5)?
                    .map(|value| value.max(0) as u64),
                lyric_path: row.get(6)?,
                favorite: row.get::<_, i64>(7)? != 0,
                play_count: row.get::<_, i64>(8)?.max(0) as u32,
                progress_ms: row.get::<_, i64>(9)?.max(0) as u64,
                last_played_ms: row.get(10)?,
                added_at_ms: row.get(11)?,
                favorite_at_ms: row.get(12)?,
                quality_label: row.get(13)?,
                media_kind: row.get(14)?,
                external_opened_at_ms: row.get(15)?,
                available: row.get::<_, Option<i64>>(15)?.is_none() || is_media_track_accessible(row.get(0)?),
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())
}

fn tracks_in_order(
    connection: &Connection,
    paths: Vec<String>,
) -> Result<Vec<LibraryTrack>, String> {
    let mut tracks: HashMap<String, LibraryTrack> = query_tracks(connection)?
        .into_iter()
        .map(|track| (track.path.clone(), track))
        .collect();
    Ok(paths
        .into_iter()
        .filter_map(|path| tracks.remove(&path))
        .collect())
}

#[tauri::command]
pub fn get_daily_recommendations(app: AppHandle) -> Result<Vec<LibraryTrack>, String> {
    let connection = database(&app)?;
    let total: i64 = connection
        .query_row("SELECT COUNT(*) FROM library_tracks", [], |row| row.get(0))
        .map_err(|error| error.to_string())?;
    if total <= 10 {
        return Ok(Vec::new());
    }
    let day_key = now_ms() / 86_400_000;
    let mut paths = {
        let mut statement = connection
            .prepare(
                "SELECT track_path FROM daily_recommendations WHERE day_key=?1 ORDER BY position",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![day_key], |row| row.get::<_, String>(0))
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };
    if paths.is_empty() {
        let previous_key = day_key - 1;
        if total < 20 {
            let mut statement = connection
                .prepare("SELECT path FROM library_tracks ORDER BY path COLLATE NOCASE")
                .map_err(|error| error.to_string())?;
            let all = statement
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(|error| error.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| error.to_string())?;
            let start = ((day_key.rem_euclid(total)) * 10).rem_euclid(total) as usize;
            paths = (0..10)
                .map(|offset| all[(start + offset) % all.len()].clone())
                .collect();
        } else {
            let mut statement = connection.prepare(
                "SELECT path FROM library_tracks WHERE path NOT IN (SELECT track_path FROM daily_recommendations WHERE day_key=?1) ORDER BY RANDOM() LIMIT 10"
            ).map_err(|error| error.to_string())?;
            paths = statement
                .query_map(params![previous_key], |row| row.get::<_, String>(0))
                .map_err(|error| error.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| error.to_string())?;
        }
        let transaction = connection
            .unchecked_transaction()
            .map_err(|error| error.to_string())?;
        transaction
            .execute(
                "DELETE FROM daily_recommendations WHERE day_key < ?1",
                params![day_key - 2],
            )
            .map_err(|error| error.to_string())?;
        for (position, path) in paths.iter().enumerate() {
            transaction.execute("INSERT OR REPLACE INTO daily_recommendations (day_key, track_path, position) VALUES (?1, ?2, ?3)", params![day_key, path, position as i64]).map_err(|error| error.to_string())?;
        }
        transaction.commit().map_err(|error| error.to_string())?;
    }
    tracks_in_order(&connection, paths)
}
