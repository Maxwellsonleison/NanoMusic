//! macOS document opens are buffered until the frontend subscribes. Individual
//! files keep their identity and history; opening one never imports its folder.
use super::*;
use std::sync::Mutex;
use std::os::unix::fs::MetadataExt;
use tauri::{Emitter, State};

#[derive(Default)]
pub struct PendingOpens(pub Mutex<Vec<Vec<String>>>);

pub fn enqueue(app: &AppHandle, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    if let Ok(mut pending) = app.state::<PendingOpens>().0.lock() {
        pending.push(paths);
    }
    let _ = app.emit_to("main", "nanomusic://open-local-media", ());
}
#[tauri::command]
pub fn take_macos_media_opens(state: State<'_, PendingOpens>) -> Result<Vec<Vec<String>>, String> {
    Ok(std::mem::take(
        &mut *state.0.lock().map_err(|e| e.to_string())?,
    ))
}

pub fn local_path(source: &str) -> Result<PathBuf, String> {
    let source = source.trim();
    let source = if source.starts_with('"') && source.ends_with('"') && source.len() >= 2 {
        &source[1..source.len() - 1]
    } else {
        source
    };
    if source.starts_with("file:") {
        return tauri::Url::parse(source)
            .map_err(|e| e.to_string())?
            .to_file_path()
            .map_err(|_| "Only local file URLs are supported".into());
    }
    if source.contains("://") || source.is_empty() {
        return Err("Enter a local music path".into());
    }
    if let Some(relative) = source.strip_prefix("~/") {
        return dirs::home_dir()
            .map(|home| home.join(relative))
            .ok_or_else(|| "Home directory is unavailable".into());
    }
    Ok(PathBuf::from(source))
}
fn identity(path: &Path) -> Result<(String, i64, i64), String> {
    let metadata = fs::metadata(path).map_err(|e| e.to_string())?;
    Ok((
        format!("{}:{}", metadata.dev(), metadata.ino()),
        metadata.len() as i64,
        file_modified_ms(&metadata),
    ))
}

fn relocate(connection: &mut Connection, old: &str, path: &Path) -> Result<(), String> {
    let new = normalized_path_string(path);
    if old == new {
        return Ok(());
    }
    if connection
        .query_row(
            "SELECT COUNT(*) FROM library_tracks WHERE path=?1",
            params![&new],
            |r| r.get::<_, i64>(0),
        )
        .map_err(|e| e.to_string())?
        > 0
    {
        return Err("所选文件已在音乐库中，请选择原歌曲的新位置".into());
    }
    let tx = connection.transaction().map_err(|e| e.to_string())?;
    tx.execute_batch("PRAGMA defer_foreign_keys=ON")
        .map_err(|e| e.to_string())?;
    // Preserve the record and every dependent playlist/statistics row.
    let changed = tx.execute("UPDATE library_tracks SET path=?2,library_root='' WHERE path=?1 AND external_opened_at_ms IS NOT NULL", params![old,&new]).map_err(|e|e.to_string())?;
    if changed == 0 {
        return Err("未找到外部打开记录".into());
    }
    for table in [
        "library_playlist_tracks",
        "daily_recommendations",
        "play_history",
        "listening_segments",
    ] {
        tx.execute(
            &format!("UPDATE {table} SET track_path=?2 WHERE track_path=?1"),
            params![old, &new],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenResult {
    tracks: Vec<LibraryTrack>,
    opened_paths: Vec<String>,
    relocated_paths: HashMap<String, String>,
    skipped_paths: Vec<String>,
}

fn open_files(
    connection: &mut Connection,
    sources: Vec<String>,
    cache: &Path,
) -> Result<OpenResult, String> {
    let mut opened_paths = Vec::new();
    let mut relocated_paths = HashMap::new();
    let mut skipped_paths = Vec::new();
    for source in sources {
        let result = (|| -> Result<String, String> {
            let path = fs::canonicalize(local_path(&source)?).map_err(|e| e.to_string())?;
            if !path.is_file() || !supported_media(&path) || fs::File::open(&path).is_err() {
                return Err("Unsupported or unreadable media".into());
            }
            let key = normalized_path_string(&path);
            let (file_identity, size, modified) = identity(&path)?;
            let target_exists: bool = connection
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM library_tracks WHERE path=?1)",
                    params![&key],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !target_exists {
                let old: Option<String> = connection.query_row("SELECT path FROM library_tracks WHERE file_identity=?1 AND file_size=?2 AND file_modified_ms=?3 AND external_opened_at_ms IS NOT NULL LIMIT 1", params![&file_identity,size,modified], |r|r.get(0)).optional().map_err(|e|e.to_string())?;
                if let Some(old) = old.filter(|old| !Path::new(old).exists()) {
                    relocate(connection, &old, &path)?;
                    relocated_paths.insert(old, key.clone());
                }
            }
            macos_import::import_file(connection, &path, cache)?;
            connection.execute("UPDATE library_tracks SET external_opened_at_ms=?2,file_identity=?3 WHERE path=?1",params![&key,now_ms(),file_identity]).map_err(|e|e.to_string())?;
            Ok(key)
        })();
        match result {
            Ok(path) => {
                if !opened_paths.contains(&path) {
                    opened_paths.push(path);
                }
            }
            Err(_) => skipped_paths.push(source),
        }
    }
    Ok(OpenResult {
        tracks: query_tracks(connection)?,
        opened_paths,
        relocated_paths,
        skipped_paths,
    })
}
fn grant(app: &AppHandle, tracks: &[LibraryTrack]) -> Result<(), String> {
    for track in tracks
        .iter()
        .filter(|t| t.external_opened_at_ms.is_some() && t.available)
    {
        app.asset_protocol_scope()
            .allow_file(&track.path)
            .map_err(|e| e.to_string())?;
        if let Some(lyric) = paired_lyric(Path::new(&track.path)) {
            let _ = app.asset_protocol_scope().allow_file(lyric);
        }
    }
    Ok(())
}
#[tauri::command]
pub async fn open_macos_media_files(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<OpenResult, String> {
    run_blocking(move || {
        let result = open_files(&mut database(&app)?, paths, &cover_cache_directory(&app)?)?;
        grant(&app, &result.tracks)?;
        Ok(result)
    })
    .await
}
#[tauri::command]
pub async fn relocate_macos_media_file(
    app: AppHandle,
    old_path: String,
    new_path: String,
) -> Result<OpenResult, String> {
    run_blocking(move || {
        let path = fs::canonicalize(local_path(&new_path)?).map_err(|e| e.to_string())?;
        if !path.is_file() || !supported_media(&path) || fs::File::open(&path).is_err() {
            return Err("请选择可读取的音乐文件".into());
        }
        let mut connection = database(&app)?;
        relocate(&mut connection, &old_path, &path)?;
        macos_import::import_file(&connection, &path, &cover_cache_directory(&app)?)?;
        let (file_identity, _, _) = identity(&path)?;
        let key = normalized_path_string(&path);
        connection
            .execute(
                "UPDATE library_tracks SET file_identity=?2 WHERE path=?1",
                params![&key, file_identity],
            )
            .map_err(|e| e.to_string())?;
        let result = OpenResult {
            tracks: query_tracks(&connection)?,
            opened_paths: Vec::new(),
            relocated_paths: HashMap::from([(old_path, key)]),
            skipped_paths: Vec::new(),
        };
        grant(&app, &result.tracks)?;
        Ok(result)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (PathBuf, Connection) {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let root = std::env::temp_dir().join(format!(
            "nanomusic-open-{}-{}-{}",
            std::process::id(),
            now_ms(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        fs::create_dir_all(&root).unwrap();
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE library_tracks(path TEXT PRIMARY KEY,library_root TEXT DEFAULT '',title TEXT,artist TEXT,album TEXT,cover_path TEXT,duration_ms INTEGER,lyric_path TEXT,lyric_cache TEXT,quality_label TEXT,media_kind TEXT,quality_profiled INTEGER,file_size INTEGER,file_modified_ms INTEGER,indexed_at_ms INTEGER,added_at_ms INTEGER,favorite INTEGER DEFAULT 0,play_count INTEGER DEFAULT 0,progress_ms INTEGER DEFAULT 0,favorite_at_ms INTEGER,last_played_ms INTEGER,external_opened_at_ms INTEGER,file_identity TEXT);
            CREATE TABLE library_playlist_tracks(playlist_id INTEGER,track_path TEXT REFERENCES library_tracks(path),position INTEGER);
            CREATE TABLE daily_recommendations(day_key INTEGER,track_path TEXT REFERENCES library_tracks(path));
            CREATE TABLE play_history(track_path TEXT REFERENCES library_tracks(path),played_at_ms INTEGER,duration_ms INTEGER);
            CREATE TABLE listening_segments(track_path TEXT REFERENCES library_tracks(path),start_ms INTEGER,end_ms INTEGER);
            PRAGMA foreign_keys=ON;").unwrap();
        (root, c)
    }
    #[test]
    fn open_is_persistent_ordered_deduplicated_and_never_imports_neighbors() {
        let (root, mut c) = fixture();
        let a = root.join("a.wav");
        let b = root.join("b.wav");
        fs::write(&a, []).unwrap();
        fs::write(&b, []).unwrap();
        let sources = vec![
            a.to_string_lossy().into_owned(),
            tauri::Url::from_file_path(&a).unwrap().into(),
            root.to_string_lossy().into_owned(),
            "https://example.com/a.mp3".into(),
        ];
        let r = open_files(&mut c, sources, &root).unwrap();
        assert_eq!(r.opened_paths.len(), 1);
        assert_eq!(r.tracks.len(), 1);
        assert_eq!(r.skipped_paths.len(), 2);
        assert_eq!(r.tracks[0].play_count, 0);
        assert!(r.tracks[0].external_opened_at_ms.is_some());
        fs::rename(&a, root.join("moved.wav")).unwrap();
        assert!(!query_tracks(&c).unwrap()[0].available);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn moved_file_reopen_preserves_favorites_playlists_and_listening_history() {
        let (root, mut c) = fixture();
        let old = root.join("Artist - old.wav");
        fs::write(&old, [1, 2, 3]).unwrap();
        let r = open_files(&mut c, vec![old.to_string_lossy().into_owned()], &root).unwrap();
        let old = r.opened_paths[0].clone();
        c.execute(
            "UPDATE library_tracks SET favorite=1,play_count=7 WHERE path=?1",
            params![&old],
        )
        .unwrap();
        for table in [
            "library_playlist_tracks",
            "daily_recommendations",
            "play_history",
            "listening_segments",
        ] {
            let sql = match table {
                "library_playlist_tracks" => "INSERT INTO library_playlist_tracks VALUES(1,?1,0)",
                "daily_recommendations" => "INSERT INTO daily_recommendations VALUES(1,?1)",
                "play_history" => "INSERT INTO play_history VALUES(?1,1,0)",
                _ => "INSERT INTO listening_segments VALUES(?1,1,20)",
            };
            c.execute(sql, params![&old]).unwrap();
        }
        let new = root.join("Artist - moved.wav");
        fs::rename(&old, &new).unwrap();
        let r = open_files(&mut c, vec![new.to_string_lossy().into_owned()], &root).unwrap();
        assert_eq!(r.tracks.len(), 1);
        assert!(r.tracks[0].favorite);
        assert_eq!(r.tracks[0].play_count, 7);
        assert!(r.tracks[0].available);
        assert_eq!(r.relocated_paths.len(), 1);
        for table in [
            "library_playlist_tracks",
            "daily_recommendations",
            "play_history",
            "listening_segments",
        ] {
            let key: String = c
                .query_row(&format!("SELECT track_path FROM {table}"), [], |r| r.get(0))
                .unwrap();
            assert_eq!(key, r.opened_paths[0]);
        }
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn queue_drains_once_and_local_paths_keep_spaces_and_unicode() {
        let pending = PendingOpens::default();
        pending
            .0
            .lock()
            .unwrap()
            .push(vec!["/tmp/歌曲 #1.wav".into()]);
        let first = std::mem::take(&mut *pending.0.lock().unwrap());
        assert_eq!(first.len(), 1);
        assert!(pending.0.lock().unwrap().is_empty());
        assert_eq!(
            local_path("file:///tmp/%E6%AD%8C%E6%9B%B2%20%231.wav").unwrap(),
            PathBuf::from("/tmp/歌曲 #1.wav")
        );
        assert!(local_path("https://example.com/a.mp3").is_err());
    }
    #[test]
    fn folder_refresh_keeps_missing_externally_opened_records() {
        let (root, mut c) = fixture();
        let file = root.join("original.wav");
        fs::write(&file, []).unwrap();
        let r = open_files(&mut c, vec![file.to_string_lossy().into_owned()], &root).unwrap();
        c.execute(
            "UPDATE library_tracks SET library_root=?1",
            params![normalized_path_string(&root)],
        )
        .unwrap();
        fs::rename(file, root.join("original.unavailable")).unwrap();
        sync_root(&mut c, &root, &root).unwrap();
        let retained = query_tracks(&c).unwrap();
        assert_eq!(retained.len(), 1);
        assert_eq!(retained[0].path, r.opened_paths[0]);
        assert!(!retained[0].available);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn manual_relink_keeps_history_and_rejects_an_existing_target() {
        let (root, mut c) = fixture();
        let original = root.join("original.wav");
        let other = root.join("other.wav");
        let copied = root.join("copied.wav");
        fs::write(&original, [1, 2, 3]).unwrap();
        fs::write(&other, [4, 5, 6]).unwrap();
        let r = open_files(
            &mut c,
            vec![
                original.to_string_lossy().into_owned(),
                other.to_string_lossy().into_owned(),
            ],
            &root,
        )
        .unwrap();
        let old = &r.opened_paths[0];
        c.execute(
            "UPDATE library_tracks SET favorite=1,play_count=3 WHERE path=?1",
            params![old],
        )
        .unwrap();
        assert!(relocate(&mut c, old, &fs::canonicalize(&other).unwrap()).is_err());
        fs::copy(&original, &copied).unwrap();
        fs::rename(original, root.join("original.unavailable")).unwrap();
        relocate(&mut c, old, &fs::canonicalize(&copied).unwrap()).unwrap();
        let retained = query_tracks(&c).unwrap();
        let moved = retained
            .iter()
            .find(|t| t.path.ends_with("copied.wav"))
            .unwrap();
        assert!(moved.favorite && moved.available);
        assert_eq!(moved.play_count, 3);
        assert_eq!(retained.len(), 2);
        fs::remove_dir_all(root).unwrap();
    }
}
