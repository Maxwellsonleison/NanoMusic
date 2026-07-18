use std::{collections::HashSet, fs, path::{Path, PathBuf}, time::{SystemTime, UNIX_EPOCH}};

use encoding_rs::GBK;
use lofty::{file::AudioFile, prelude::{Accessor, TaggedFileExt}, probe::Probe};
use rusqlite::{params, Connection};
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
    pub duration_ms: Option<u64>,
    pub lyric_path: Option<String>,
    pub favorite: bool,
    pub play_count: u32,
    pub progress_ms: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryFolder {
    pub path: String,
    pub available: bool,
}

struct ScannedTrack {
    path: String,
    title: String,
    artist: String,
    album: Option<String>,
    duration_ms: Option<u64>,
    lyric_path: Option<String>,
}

fn database(app: &AppHandle) -> Result<Connection, String> {
    let directory = app.path().app_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let connection = Connection::open(directory.join("library.sqlite3")).map_err(|error| error.to_string())?;
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS library_tracks (
          path TEXT PRIMARY KEY NOT NULL,
          library_root TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL,
          artist TEXT NOT NULL,
          album TEXT,
          duration_ms INTEGER,
          lyric_path TEXT,
          favorite INTEGER NOT NULL DEFAULT 0,
          play_count INTEGER NOT NULL DEFAULT 0,
          progress_ms INTEGER NOT NULL DEFAULT 0,
          last_played_ms INTEGER,
          indexed_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS library_folders (
          path TEXT PRIMARY KEY NOT NULL,
          added_at_ms INTEGER NOT NULL
        );"
    ).map_err(|error| error.to_string())?;
    let _ = connection.execute("ALTER TABLE library_tracks ADD COLUMN progress_ms INTEGER NOT NULL DEFAULT 0", []);
    let _ = connection.execute("ALTER TABLE library_tracks ADD COLUMN library_root TEXT NOT NULL DEFAULT ''", []);
    let _ = connection.execute("ALTER TABLE library_tracks ADD COLUMN lyric_path TEXT", []);
    connection.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_library_tracks_title ON library_tracks(title COLLATE NOCASE);
         CREATE INDEX IF NOT EXISTS idx_library_tracks_root ON library_tracks(library_root);"
    ).map_err(|error| error.to_string())?;
    normalize_legacy_windows_paths(&connection)?;
    Ok(connection)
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
        let mut statement = connection.prepare("SELECT path, added_at_ms FROM library_folders WHERE substr(path, 1, 4)=?1").map_err(|error| error.to_string())?;
        let rows = statement.query_map(params![prefix], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))).map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())?
    };
    for (path, added_at) in folders {
        let normal = path.strip_prefix(prefix).unwrap_or(&path);
        connection.execute("INSERT OR IGNORE INTO library_folders (path, added_at_ms) VALUES (?1, ?2)", params![normal, added_at]).map_err(|error| error.to_string())?;
        connection.execute("DELETE FROM library_folders WHERE path=?1", params![path]).map_err(|error| error.to_string())?;
    }
    let tracks = {
        let mut statement = connection.prepare("SELECT path FROM library_tracks WHERE substr(path, 1, 4)=?1").map_err(|error| error.to_string())?;
        let rows = statement.query_map(params![prefix], |row| row.get::<_, String>(0)).map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())?
    };
    for path in tracks {
        connection.execute("DELETE FROM library_tracks WHERE path=?1", params![path]).map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64
}

fn supported_audio(path: &Path) -> bool {
    matches!(path.extension().and_then(|extension| extension.to_str()).map(|value| value.to_ascii_lowercase()).as_deref(),
        Some("mp3" | "m4a" | "aac" | "flac" | "wav" | "ogg" | "opus" | "ape" | "wv"))
}

fn metadata_from_path(path: &Path) -> (String, String, Option<String>, Option<u64>) {
    let fallback_title = path.file_stem().and_then(|name| name.to_str()).unwrap_or("未知歌曲").to_string();
    let parsed = Probe::open(path).and_then(|probe| probe.read());
    let Ok(tagged_file) = parsed else { return (fallback_title, "未知艺术家".to_string(), None, None); };
    let tag = tagged_file.primary_tag().or_else(|| tagged_file.first_tag());
    let title = tag.and_then(|value| value.title()).map(|value| value.into_owned()).filter(|value| !value.trim().is_empty()).unwrap_or(fallback_title);
    let artist = tag.and_then(|value| value.artist()).map(|value| value.into_owned()).filter(|value| !value.trim().is_empty()).unwrap_or_else(|| "未知艺术家".to_string());
    let album = tag.and_then(|value| value.album()).map(|value| value.into_owned()).filter(|value| !value.trim().is_empty());
    let duration = Some(tagged_file.properties().duration().as_millis() as u64).filter(|value| *value > 0);
    (title, artist, album, duration)
}

fn paired_lyric(path: &Path) -> Option<String> {
    let stem = path.file_stem()?.to_string_lossy();
    let parent = path.parent()?;
    let normalized_stem = lyric_match_key(&stem);
    let mut fuzzy_match = None;
    for entry in fs::read_dir(parent).ok()?.filter_map(Result::ok) {
        let candidate = entry.path();
        if !candidate.is_file() || !candidate.extension().and_then(|value| value.to_str()).is_some_and(|value| value.eq_ignore_ascii_case("lrc")) { continue; }
        let Some(candidate_stem) = candidate.file_stem() else { continue; };
        let candidate_stem = candidate_stem.to_string_lossy();
        if candidate_stem.eq_ignore_ascii_case(&stem) { return Some(normalized_path_string(&candidate)); }
        let normalized_candidate = lyric_match_key(&candidate_stem);
        if normalized_candidate == normalized_stem { return Some(normalized_path_string(&candidate)); }
        // Conservative fallback for files such as "Artist - Song [Live].m4a" and "Song.lrc".
        if normalized_candidate.len() >= 6 && normalized_stem.len() >= 6 && (normalized_candidate.contains(&normalized_stem) || normalized_stem.contains(&normalized_candidate)) {
            let score = normalized_candidate.len().abs_diff(normalized_stem.len());
            let replace = fuzzy_match.as_ref().map(|(best, _)| score < *best).unwrap_or(true);
            if replace { fuzzy_match = Some((score, normalized_path_string(&candidate))); }
        }
    }
    fuzzy_match.map(|(_, path)| path)
}

fn lyric_match_key(value: &str) -> String {
    value.chars().filter(|character| character.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

fn scan_root(root: &Path) -> Vec<ScannedTrack> {
    WalkDir::new(root).follow_links(false).into_iter().filter_map(Result::ok).filter_map(|entry| {
        let path = entry.path();
        if !entry.file_type().is_file() || !supported_audio(path) { return None; }
        let (title, artist, album, duration_ms) = metadata_from_path(path);
        Some(ScannedTrack {
            path: normalized_path_string(path), title, artist, album, duration_ms, lyric_path: paired_lyric(path),
        })
    }).collect()
}

fn sync_root(connection: &mut Connection, root: &Path) -> Result<(), String> {
    let root_path = normalized_path_string(root);
    let scanned = scan_root(root);
    let known = {
        let mut statement = connection.prepare("SELECT path FROM library_tracks WHERE library_root=?1").map_err(|error| error.to_string())?;
        let rows = statement.query_map(params![&root_path], |row| row.get::<_, String>(0)).map_err(|error| error.to_string())?;
        rows.collect::<Result<HashSet<_>, _>>().map_err(|error| error.to_string())?
    };
    let discovered: HashSet<String> = scanned.iter().map(|track| track.path.clone()).collect();
    let transaction = connection.transaction().map_err(|error| error.to_string())?;
    for track in scanned {
        transaction.execute(
            "INSERT INTO library_tracks (path, library_root, title, artist, album, duration_ms, lyric_path, indexed_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(path) DO UPDATE SET library_root=excluded.library_root, title=excluded.title, artist=excluded.artist, album=excluded.album, duration_ms=excluded.duration_ms, lyric_path=excluded.lyric_path, indexed_at_ms=excluded.indexed_at_ms",
            params![track.path, root_path, track.title, track.artist, track.album, track.duration_ms.map(|value| value as i64), track.lyric_path, now_ms()],
        ).map_err(|error| error.to_string())?;
    }
    for path in known.into_iter().filter(|path| !discovered.contains(path)) {
        transaction.execute("DELETE FROM library_tracks WHERE path=?1", params![path]).map_err(|error| error.to_string())?;
    }
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(())
}

fn query_tracks(connection: &Connection) -> Result<Vec<LibraryTrack>, String> {
    let mut statement = connection.prepare(
        "SELECT path, title, artist, album, duration_ms, lyric_path, favorite, play_count, progress_ms
         FROM library_tracks ORDER BY favorite DESC, last_played_ms DESC, title COLLATE NOCASE"
    ).map_err(|error| error.to_string())?;
    let rows = statement.query_map([], |row| Ok(LibraryTrack {
        path: row.get(0)?, title: row.get(1)?, artist: row.get(2)?, album: row.get(3)?,
        duration_ms: row.get::<_, Option<i64>>(4)?.map(|value| value.max(0) as u64), lyric_path: row.get(5)?,
        favorite: row.get::<_, i64>(6)? != 0, play_count: row.get::<_, i64>(7)?.max(0) as u32, progress_ms: row.get::<_, i64>(8)?.max(0) as u64,
    })).map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())
}

fn folder_paths(connection: &Connection) -> Result<Vec<String>, String> {
    let mut statement = connection.prepare("SELECT path FROM library_folders ORDER BY added_at_ms").map_err(|error| error.to_string())?;
    let rows = statement.query_map([], |row| row.get(0)).map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())
}

fn normalized_root(directory: String) -> Result<PathBuf, String> {
    let root = fs::canonicalize(directory).map_err(|_| "选择的路径不是可读取的目录".to_string())?;
    root.is_dir().then_some(PathBuf::from(normalized_path_string(&root))).ok_or_else(|| "选择的路径不是可读取的目录".to_string())
}

fn decode_lyric(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xef, 0xbb, 0xbf]) { return String::from_utf8_lossy(&bytes[3..]).into_owned(); }
    if bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[0xfe, 0xff]) {
        let little_endian = bytes.starts_with(&[0xff, 0xfe]);
        let values: Vec<u16> = bytes[2..].chunks_exact(2).map(|chunk| if little_endian { u16::from_le_bytes([chunk[0], chunk[1]]) } else { u16::from_be_bytes([chunk[0], chunk[1]]) }).collect();
        return String::from_utf16(&values).unwrap_or_else(|_| String::from_utf8_lossy(bytes).into_owned());
    }
    if let Ok(text) = std::str::from_utf8(bytes) { return text.to_string(); }
    let (text, _, _) = GBK.decode(bytes);
    text.into_owned()
}

#[tauri::command]
pub fn list_library(app: AppHandle) -> Result<Vec<LibraryTrack>, String> { query_tracks(&database(&app)?) }

#[tauri::command]
pub fn list_media_directories(app: AppHandle) -> Result<Vec<LibraryFolder>, String> {
    folder_paths(&database(&app)?)?.into_iter().map(|path| Ok(LibraryFolder { available: Path::new(&path).is_dir(), path })).collect()
}

#[tauri::command]
pub fn scan_media_directory(app: AppHandle, directory: String) -> Result<Vec<LibraryTrack>, String> {
    let root = normalized_root(directory)?;
    let root_path = normalized_path_string(&root);
    let mut connection = database(&app)?;
    connection.execute("INSERT OR IGNORE INTO library_folders (path, added_at_ms) VALUES (?1, ?2)", params![root_path, now_ms()]).map_err(|error| error.to_string())?;
    sync_root(&mut connection, &root)?;
    query_tracks(&connection)
}

#[tauri::command]
pub fn sync_media_library(app: AppHandle) -> Result<Vec<LibraryTrack>, String> {
    let mut connection = database(&app)?;
    for root_path in folder_paths(&connection)? {
        let root = PathBuf::from(&root_path);
        if root.is_dir() { sync_root(&mut connection, &root)?; }
        else { connection.execute("DELETE FROM library_tracks WHERE library_root=?1", params![root_path]).map_err(|error| error.to_string())?; }
    }
    query_tracks(&connection)
}

#[tauri::command]
pub fn remove_media_directory(app: AppHandle, directory: String) -> Result<Vec<LibraryTrack>, String> {
    let connection = database(&app)?;
    connection.execute("DELETE FROM library_folders WHERE path=?1", params![&directory]).map_err(|error| error.to_string())?;
    connection.execute("DELETE FROM library_tracks WHERE library_root=?1", params![directory]).map_err(|error| error.to_string())?;
    query_tracks(&connection)
}

#[tauri::command]
pub fn load_track_lyrics(app: AppHandle, path: String) -> Result<Option<String>, String> {
    let connection = database(&app)?;
    let lyric_path: Option<String> = connection.query_row("SELECT lyric_path FROM library_tracks WHERE path=?1", params![path], |row| row.get(0)).unwrap_or(None);
    lyric_path.map(|value| fs::read(value).map(|bytes| decode_lyric(&bytes)).map_err(|error| error.to_string())).transpose()
}

#[tauri::command]
pub fn set_favorite(app: AppHandle, path: String, favorite: bool) -> Result<(), String> {
    database(&app)?.execute("UPDATE library_tracks SET favorite=?2 WHERE path=?1", params![path, favorite as i64]).map_err(|error| error.to_string())?; Ok(())
}

#[tauri::command]
pub fn record_playback(app: AppHandle, path: String) -> Result<(), String> {
    database(&app)?.execute("UPDATE library_tracks SET play_count=play_count+1, last_played_ms=?2 WHERE path=?1", params![path, now_ms()]).map_err(|error| error.to_string())?; Ok(())
}

#[tauri::command]
pub fn save_playback_progress(app: AppHandle, path: String, progress_ms: u64) -> Result<(), String> {
    database(&app)?.execute("UPDATE library_tracks SET progress_ms=?2 WHERE path=?1", params![path, progress_ms.min(i64::MAX as u64) as i64]).map_err(|error| error.to_string())?; Ok(())
}
