//! Android's native reader fills only durations the shared parser cannot read.
//! No estimated durations, tag replacement, media copies or playback work.
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, fs, path::Path};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProbeFile {
    path: String,
    expected_bytes: i64,
    expected_modified_ms: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProbeRow {
    path: String,
    bytes: i64,
    modified_ms: i64,
    duration_ms: Option<i64>,
    error: Option<String>,
    release_error: Option<String>,
}

fn unchanged_owned_file(root: &Path, file: &ProbeFile) -> bool {
    let Ok(path) = fs::canonicalize(&file.path) else {
        return false;
    };
    let Ok(metadata) = fs::metadata(&path) else {
        return false;
    };
    path.starts_with(root)
        && metadata.is_file()
        && super::supported_audio(&path)
        && file.expected_bytes > 0
        && file.expected_modified_ms > 0
        && i64::try_from(metadata.len()).ok() == Some(file.expected_bytes)
        && super::file_modified_ms(&metadata) == file.expected_modified_ms
}

fn missing_files(connection: &Connection, root: &Path) -> Result<Vec<ProbeFile>, String> {
    let mut statement = connection
        .prepare(
            "SELECT path, file_size, file_modified_ms FROM library_tracks
        WHERE library_root=?1 AND media_kind='audio' AND (duration_ms IS NULL OR duration_ms<=0)
        AND file_size>0 AND file_modified_ms>0
        ORDER BY path",
        )
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(params![super::normalized_path_string(root)], |row| {
            Ok(ProbeFile {
                path: row.get(0)?,
                expected_bytes: row.get(1)?,
                expected_modified_ms: row.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.filter_map(|row| match row {
        Ok(file) if unchanged_owned_file(root, &file) => Some(Ok(file)),
        Ok(_) => None,
        Err(error) => Some(Err(error.to_string())),
    })
    .collect()
}

fn apply_rows(
    connection: &mut Connection,
    root: &Path,
    requested: &[ProbeFile],
    rows: &[ProbeRow],
) -> Result<usize, String> {
    let expected: HashSet<_> = requested.iter().map(|file| file.path.as_str()).collect();
    let actual: HashSet<_> = rows.iter().map(|row| row.path.as_str()).collect();
    if rows.len() != requested.len() || actual.len() != rows.len() || actual != expected {
        return Err("Native duration response does not match the requested files".into());
    }
    // Native reads happen before this short writer reservation, never inside it.
    let transaction = connection
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let mut applied = 0;
    for row in rows {
        let file = requested
            .iter()
            .find(|file| file.path == row.path)
            .expect("validated response set");
        let Some(duration) = row.duration_ms.filter(|duration| *duration > 0) else {
            continue;
        };
        if row.error.is_some()
            || row.release_error.is_some()
            || row.bytes != file.expected_bytes
            || row.modified_ms != file.expected_modified_ms
            || !unchanged_owned_file(root, file)
        {
            continue;
        }
        applied += transaction
            .execute(
                "UPDATE library_tracks SET duration_ms=?1
            WHERE path=?2 AND library_root=?3 AND media_kind='audio'
            AND (duration_ms IS NULL OR duration_ms<=0) AND file_size=?4 AND file_modified_ms=?5",
                params![
                    duration,
                    file.path,
                    super::normalized_path_string(root),
                    file.expected_bytes,
                    file.expected_modified_ms
                ],
            )
            .map_err(|e| e.to_string())?;
    }
    transaction.commit().map_err(|e| e.to_string())?;
    Ok(applied)
}

#[cfg(target_os = "android")]
pub(super) async fn complete(
    app: tauri::AppHandle,
    tracks: Vec<super::LibraryTrack>,
) -> Result<Vec<super::LibraryTrack>, String> {
    use tauri::Manager;
    if !tracks
        .iter()
        .any(|track| track.media_kind == "audio" && track.duration_ms.unwrap_or(0) == 0)
    {
        return Ok(tracks);
    }
    // Auto-sync and user import may overlap. Bound native requests independently
    // of the playback bridge and never keep a database connection across await.
    static READ: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = READ.lock().await;
    let root = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("files/imported-music");
    if !root.is_dir() {
        return Ok(tracks);
    }
    let root = fs::canonicalize(root).map_err(|e| e.to_string())?;
    let source_app = app.clone();
    let source_root = root.clone();
    let files =
        super::run_blocking(move || missing_files(&super::database(&source_app)?, &source_root))
            .await?;
    // Another serialized scan may have filled these after our initial snapshot.
    if files.is_empty() {
        return super::run_blocking(move || super::query_tracks(&super::database(&app)?)).await;
    }
    #[derive(Deserialize)]
    struct Batch {
        rows: Vec<ProbeRow>,
    }
    for chunk in files.chunks(16) {
        let response = crate::android::read_duration_batch(
            &app,
            serde_json::to_value(chunk).map_err(|e| e.to_string())?,
        )
        .await?;
        let batch: Batch = serde_json::from_value(response)
            .map_err(|e| format!("Invalid native duration response: {e}"))?;
        let write_app = app.clone();
        let write_root = root.clone();
        let requested = chunk.to_vec();
        super::run_blocking(move || {
            apply_rows(
                &mut super::database(&write_app)?,
                &write_root,
                &requested,
                &batch.rows,
            )
        })
        .await?;
    }
    super::run_blocking(move || super::query_tracks(&super::database(&app)?)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (std::path::PathBuf, Connection, ProbeFile) {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let root = std::env::temp_dir().join(format!(
            "nanomusic-duration-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        fs::create_dir_all(&root).unwrap();
        let root = fs::canonicalize(root).unwrap();
        let path = root.join("real.m4a");
        fs::write(&path, b"test media fingerprint").unwrap();
        let metadata = fs::metadata(&path).unwrap();
        let file = ProbeFile {
            path: super::super::normalized_path_string(&path),
            expected_bytes: metadata.len() as i64,
            expected_modified_ms: super::super::file_modified_ms(&metadata),
        };
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE library_tracks(path TEXT PRIMARY KEY,library_root TEXT,media_kind TEXT,duration_ms INTEGER,file_size INTEGER,file_modified_ms INTEGER,favorite INTEGER,play_count INTEGER,progress_ms INTEGER);").unwrap();
        c.execute(
            "INSERT INTO library_tracks VALUES(?1,?2,'audio',NULL,?3,?4,1,7,8123)",
            params![
                file.path,
                super::super::normalized_path_string(&root),
                file.expected_bytes,
                file.expected_modified_ms
            ],
        )
        .unwrap();
        (root, c, file)
    }
    fn positive(file: &ProbeFile) -> ProbeRow {
        ProbeRow {
            path: file.path.clone(),
            bytes: file.expected_bytes,
            modified_ms: file.expected_modified_ms,
            duration_ms: Some(268123),
            error: None,
            release_error: None,
        }
    }
    #[test]
    fn fills_missing_only_and_preserves_user_fields_and_valid_parser_value() {
        let (root, mut c, file) = fixture();
        assert_eq!(missing_files(&c, &root).unwrap().len(), 1);
        assert_eq!(
            apply_rows(&mut c, &root, &[file.clone()], &[positive(&file)]).unwrap(),
            1
        );
        assert_eq!(
            c.query_row(
                "SELECT duration_ms,favorite,play_count,progress_ms FROM library_tracks",
                [],
                |r| Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?
                ))
            )
            .unwrap(),
            (268123, 1, 7, 8123)
        );
        assert!(missing_files(&c, &root).unwrap().is_empty());
        let mut alternative = positive(&file);
        alternative.duration_ms = Some(999);
        assert_eq!(
            apply_rows(&mut c, &root, &[file], &[alternative]).unwrap(),
            0
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn null_zero_negative_and_native_errors_stay_unknown() {
        let (root, mut c, file) = fixture();
        for duration in [None, Some(0), Some(-1)] {
            let mut row = positive(&file);
            row.duration_ms = duration;
            assert_eq!(
                apply_rows(&mut c, &root, &[file.clone()], &[row]).unwrap(),
                0
            );
        }
        let mut row = positive(&file);
        row.error = Some("actual reader failure".into());
        assert_eq!(
            apply_rows(&mut c, &root, &[file.clone()], &[row]).unwrap(),
            0
        );
        let mut row = positive(&file);
        row.release_error = Some("release failure".into());
        assert_eq!(apply_rows(&mut c, &root, &[file], &[row]).unwrap(), 0);
        assert_eq!(
            c.query_row("SELECT duration_ms FROM library_tracks", [], |r| r
                .get::<_, Option<i64>>(0))
                .unwrap(),
            None
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn changed_file_and_changed_database_fingerprints_reject_stale_metadata() {
        let (root, mut c, file) = fixture();
        let mut wrong = positive(&file);
        wrong.bytes += 1;
        assert_eq!(
            apply_rows(&mut c, &root, &[file.clone()], &[wrong]).unwrap(),
            0
        );
        c.execute(
            "UPDATE library_tracks SET file_modified_ms=file_modified_ms+1",
            [],
        )
        .unwrap();
        assert_eq!(
            apply_rows(&mut c, &root, &[file.clone()], &[positive(&file)]).unwrap(),
            0
        );
        fs::write(&file.path, b"different contents and length").unwrap();
        assert_eq!(
            apply_rows(&mut c, &root, &[file.clone()], &[positive(&file)]).unwrap(),
            0
        );
        assert!(missing_files(&c, &root).unwrap().is_empty());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn foreign_duplicate_and_incomplete_responses_never_commit() {
        let (root, mut c, file) = fixture();
        let mut foreign = positive(&file);
        foreign.path.push_str("-other");
        assert!(apply_rows(&mut c, &root, &[file.clone()], &[foreign]).is_err());
        assert!(apply_rows(&mut c, &root, &[file.clone()], &[]).is_err());
        assert!(apply_rows(
            &mut c,
            &root,
            &[file.clone()],
            &[positive(&file), positive(&file)]
        )
        .is_err());
        assert_eq!(
            c.query_row("SELECT duration_ms FROM library_tracks", [], |r| r
                .get::<_, Option<i64>>(0))
                .unwrap(),
            None
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn directory_boundary_and_symlink_escape_are_not_native_sources() {
        let (root, mut c, file) = fixture();
        let sibling = root.with_extension("outside");
        fs::create_dir_all(&sibling).unwrap();
        let outside = sibling.join("outside.m4a");
        fs::write(&outside, b"test media fingerprint").unwrap();
        let mut foreign = file.clone();
        foreign.path = outside.to_string_lossy().into();
        assert!(!unchanged_owned_file(&root, &foreign));
        #[cfg(unix)]
        {
            let link = root.join("escape.m4a");
            std::os::unix::fs::symlink(&outside, &link).unwrap();
            foreign.path = link.to_string_lossy().into();
            assert!(!unchanged_owned_file(&root, &foreign));
        }
        c.execute("UPDATE library_tracks SET media_kind='video'", [])
            .unwrap();
        assert_eq!(
            apply_rows(&mut c, &root, &[file.clone()], &[positive(&file)]).unwrap(),
            0
        );
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(sibling).unwrap();
    }
}
