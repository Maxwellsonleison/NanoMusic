pub mod online;
#[cfg(target_os = "macos")]
pub mod macos_import;
#[cfg(target_os = "macos")]
pub mod macos_external;

use std::{
    collections::{HashMap, HashSet},
    fs,
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use encoding_rs::GBK;
use lofty::{
    file::AudioFile,
    picture::PictureType,
    prelude::{Accessor, TaggedFileExt},
    probe::Probe,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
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
    let fallback_title = path
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or("未知歌曲")
        .to_string();
    let kind = media_kind(path).to_string();
    let parsed = Probe::open(path).and_then(|probe| probe.read());
    let filename_meta = filename_metadata(&fallback_title);
    let Ok(tagged_file) = parsed else {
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
             ON CONFLICT(path) DO UPDATE SET library_root=excluded.library_root, title=excluded.title, artist=excluded.artist, album=excluded.album, cover_path=excluded.cover_path, duration_ms=excluded.duration_ms, lyric_path=excluded.lyric_path, lyric_cache=excluded.lyric_cache, quality_label=excluded.quality_label, media_kind=excluded.media_kind, quality_profiled=excluded.quality_profiled, file_size=excluded.file_size, file_modified_ms=excluded.file_modified_ms, indexed_at_ms=excluded.indexed_at_ms",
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
    run_blocking(move || {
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
    .await
}

#[tauri::command]
pub async fn sync_media_library(app: AppHandle) -> Result<Vec<LibraryTrack>, String> {
    run_blocking(move || {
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
    .await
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
    Ok(())
}

#[tauri::command]
pub async fn set_track_cover(
    app: AppHandle,
    path: String,
    cover_source_path: String,
) -> Result<Option<LibraryTrack>, String> {
    let app_for_copy = app.clone();
    let source = PathBuf::from(cover_source_path);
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

#[tauri::command]
pub async fn load_track_lyrics(app: AppHandle, path: String) -> Result<Option<String>, String> {
    run_blocking(move || {
        let connection = database(&app)?;
        let lyric_cache: Option<String> = connection
            .query_row(
                "SELECT lyric_cache FROM library_tracks WHERE path=?1",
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

fn copy_playlist_cover(
    app: &AppHandle,
    source_path: Option<String>,
) -> Result<Option<String>, String> {
    let Some(source_path) = source_path else {
        return Ok(None);
    };
    let source = PathBuf::from(source_path);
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
