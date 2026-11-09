//! Finder imports are intentionally compiled only on macOS. A file drop must
//! never register or scan its parent directory.
use super::*;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MacImportResult {
    tracks: Vec<LibraryTrack>,
    imported_count: usize,
    skipped_paths: Vec<String>,
}

fn plan_paths(paths: Vec<String>) -> (Vec<PathBuf>, Vec<PathBuf>, Vec<String>) {
    let mut directories = Vec::new();
    let mut files = Vec::new();
    let mut skipped = Vec::new();
    for source in paths {
        match fs::canonicalize(&source) {
            Ok(path) if path.is_dir() => directories.push(path),
            Ok(path) if path.is_file() && supported_media(&path) => files.push(path),
            _ => skipped.push(source),
        }
    }
    directories.sort();
    directories.dedup();
    let roots: Vec<_> = directories
        .iter()
        .filter(|path| {
            !directories
                .iter()
                .any(|parent| parent != *path && path.starts_with(parent))
        })
        .cloned()
        .collect();
    files.sort();
    files.dedup();
    files.retain(|path| !roots.iter().any(|root| path.starts_with(root)));
    (roots, files, skipped)
}

#[tauri::command]
pub async fn import_macos_media_paths(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<MacImportResult, String> {
    run_blocking(move || {
        let (directories, files, mut skipped_paths) = plan_paths(paths);
        let mut connection = database(&app)?;
        let cache = cover_cache_directory(&app)?;
        let scope = app.asset_protocol_scope();
        let mut imported = HashSet::new();
        for root in directories {
            let root_path = normalized_path_string(&root);
            // Recursive access is limited to the folder explicitly dropped by the user.
            scope
                .allow_directory(&root, true)
                .map_err(|error| error.to_string())?;
            if sync_root(&mut connection, &root, &cache).is_err() {
                skipped_paths.push(root_path);
                continue;
            }
            connection
                .execute(
                    "INSERT OR IGNORE INTO library_folders (path, added_at_ms) VALUES (?1, ?2)",
                    params![root_path, now_ms()],
                )
                .map_err(|error| error.to_string())?;
            for track in query_tracks(&connection)? {
                if Path::new(&track.path).starts_with(&root) {
                    imported.insert(track.path);
                }
            }
        }
        for path in files {
            if import_file(&connection, &path, &cache).is_err() {
                skipped_paths.push(normalized_path_string(&path));
                continue;
            }
            scope.allow_file(&path).map_err(|error| error.to_string())?;
            if let Some(lyric) = paired_lyric(&path) {
                let _ = scope.allow_file(lyric);
            }
            imported.insert(normalized_path_string(&path));
        }
        Ok(MacImportResult {
            tracks: query_tracks(&connection)?,
            imported_count: imported.len(),
            skipped_paths,
        })
    })
    .await
}

#[tauri::command]
pub async fn sync_macos_media_library(app: AppHandle) -> Result<Vec<LibraryTrack>, String> {
    // Keep the established folder scanner, and refresh individually imported
    // files without broadening their scope to the surrounding directory.
    sync_media_library(app.clone()).await?;
    run_blocking(move || {
        let connection = database(&app)?;
        let cache = cover_cache_directory(&app)?;
        let standalone: Vec<String> = {
            let mut statement = connection
                .prepare("SELECT path FROM library_tracks WHERE library_root='' ")
                .map_err(|error| error.to_string())?;
            let rows = statement
                .query_map([], |row| row.get(0))
                .map_err(|error| error.to_string())?;
            rows.collect::<Result<_, _>>()
                .map_err(|error| error.to_string())?
        };
        for source in standalone {
            let path = PathBuf::from(&source);
            // Offline removable volumes are preserved for a later retry.
            if path.is_file() {
                import_file(&connection, &path, &cache)?;
            }
        }
        query_tracks(&connection)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> PathBuf {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "nanomusic-mac-import-{}-{}-{}",
            std::process::id(),
            now_ms(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        fs::create_dir_all(path.join("nested")).unwrap();
        path
    }
    #[test]
    fn file_drop_does_not_import_neighbors_or_register_parent() {
        let root = fixture();
        let file = root.join("单曲.wav");
        fs::write(&file, []).unwrap();
        fs::write(root.join("neighbor.wav"), []).unwrap();
        let (directories, files, skipped) = plan_paths(vec![
            file.to_string_lossy().into_owned(),
            file.to_string_lossy().into_owned(),
            root.join("missing.wav").to_string_lossy().into_owned(),
        ]);
        assert!(directories.is_empty());
        assert_eq!(files, vec![fs::canonicalize(file).unwrap()]);
        assert_eq!(skipped.len(), 1);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn nested_and_repeated_drops_are_deduplicated_and_non_media_rejected() {
        let root = fixture();
        let file = root.join("nested/曲目.WAV");
        fs::write(&file, []).unwrap();
        let text = root.join("notes.txt");
        fs::write(&text, []).unwrap();
        let (directories, files, skipped) = plan_paths(vec![
            root.to_string_lossy().into_owned(),
            root.join("nested").to_string_lossy().into_owned(),
            file.to_string_lossy().into_owned(),
            text.to_string_lossy().into_owned(),
        ]);
        assert_eq!(directories.len(), 1);
        assert!(files.is_empty());
        assert_eq!(skipped.len(), 1);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn completed_download_import_receipt_is_atomic_and_deduplicates() {
        use crate::extensions::repository::audio::{verify_import, Publication};

        let root = fixture();
        let path = root.join("Audio.wav");
        let sample_rate = 8_000u32;
        let data_size = 2 * sample_rate;
        let mut wav = b"RIFF".to_vec();
        wav.extend((36 + data_size).to_le_bytes());
        wav.extend(b"WAVEfmt ");
        wav.extend(16u32.to_le_bytes()); // PCM format block size
        wav.extend(1u16.to_le_bytes()); // PCM
        wav.extend(1u16.to_le_bytes()); // mono
        wav.extend(sample_rate.to_le_bytes());
        wav.extend((2 * sample_rate).to_le_bytes());
        wav.extend(2u16.to_le_bytes()); // frame size
        wav.extend(16u16.to_le_bytes()); // bits per sample
        wav.extend(b"data");
        wav.extend(data_size.to_le_bytes());
        wav.resize(44 + data_size as usize, 0);
        fs::write(&path, &wav).unwrap();
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE library_tracks(path TEXT PRIMARY KEY,library_root TEXT NOT NULL DEFAULT '',title TEXT,artist TEXT,album TEXT,cover_path TEXT,duration_ms INTEGER,lyric_path TEXT,lyric_cache TEXT,quality_label TEXT,media_kind TEXT,quality_profiled INTEGER,file_size INTEGER,file_modified_ms INTEGER,indexed_at_ms INTEGER,added_at_ms INTEGER,favorite INTEGER DEFAULT 0,play_count INTEGER DEFAULT 0,progress_ms INTEGER DEFAULT 0)").unwrap();
        let artifact = Publication {
            bytes: wav.len() as u64, hash: blake3::hash(&wav).to_hex().to_string(), file_id: None,
        };
        let prepare = || DownloadImport::prepare(verify_import(&path, &artifact)?, &root);
        assert!(commit_download_import(&mut db, "task", "operation", prepare, |tx, prepared| {
            prepared.write(tx, |_| Err(extension_fault("PERMISSION_DENIED", "library", "scope denied")))
        }).is_err());
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM library_tracks", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        let original = root.join("original.wav");
        let swapped = commit_download_import(&mut db, "task", "operation", || {
            let verified = verify_import(&path, &artifact)?;
            fs::rename(&path, &original).unwrap();
            fs::write(&path, vec![0; wav.len()]).unwrap();
            let prepared = DownloadImport::prepare(verified, &root)?;
            assert_eq!(prepared.metadata.duration_ms, Some(1_000));
            Ok(prepared)
        }, |tx, prepared| prepared.write(tx, |_| panic!("a replacement cannot receive access")));
        assert_eq!(swapped.unwrap_err().code, "INTEGRITY_ERROR");
        fs::remove_file(&path).unwrap();
        fs::rename(&original, &path).unwrap();
        let swapped = commit_download_import(&mut db, "task", "operation", prepare, |tx, prepared| {
            prepared.write(tx, |_| {
                fs::rename(&path, &original).unwrap();
                fs::write(&path, vec![0; wav.len()]).unwrap();
                Ok(())
            })
        });
        assert_eq!(swapped.unwrap_err().code, "INTEGRITY_ERROR");
        assert_eq!(db.query_row("SELECT COUNT(*) FROM library_tracks", [], |row| row.get::<_, i64>(0)).unwrap(), 0);
        assert!(download_import_receipt(&db, "task", "operation").unwrap().is_none());
        fs::remove_file(&path).unwrap();
        fs::rename(&original, &path).unwrap();

        let result = commit_download_import(&mut db, "task", "operation", prepare,
            |tx, prepared| prepared.write(tx, |_| Ok(()))).unwrap();
        db.execute("UPDATE library_tracks SET favorite=1", [])
            .unwrap();
        fs::remove_file(&path).unwrap();
        let replay = commit_download_import::<DownloadImport>(
            &mut db, "task", "operation", || panic!("receipt replay must skip file checks"),
            |_, _| panic!("receipt replay must skip granting access"),
        ).unwrap();
        assert_eq!(result, replay);
        assert_eq!(
            commit_download_import::<DownloadImport>(
                &mut db, "another task", "operation", || panic!("a reused ID must fail before preparation"),
                |_, _| panic!("a reused ID must fail before granting access"),
            ).unwrap_err().code,
            "REVISION_CONFLICT",
        );
        assert_eq!(commit_download_import::<DownloadImport>(
            &mut db, "task", "another operation",
            || Err(extension_fault("INTEGRITY_ERROR", "task", "file missing")),
            |_, _| panic!("a new import must verify the file"),
        ).unwrap_err().code, "INTEGRITY_ERROR");
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM audio_import_operations", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            1
        );
        assert_eq!(
            db.query_row("SELECT favorite FROM library_tracks", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn download_import_rechecks_a_receipt_committed_during_preparation() {
        let root = fixture();
        let database = root.join("receipts.sqlite");
        let mut db = Connection::open(&database).unwrap();
        let path = commit_download_import::<DownloadImport>(&mut db, "task", "operation", || {
            let concurrent = Connection::open(&database).unwrap();
            concurrent.execute(
                "INSERT INTO audio_import_operations(operation_id,task_id,path) VALUES('operation','task','original.mp3')",
                [],
            ).unwrap();
            Err(extension_fault("INTEGRITY_ERROR", "task", "file moved after the other request"))
        }, |_, _| panic!("the already committed import must not grant access again")).unwrap();
        assert_eq!(path, "original.mp3");
        drop(db);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn repeated_file_import_preserves_user_data_and_folder_membership() {
        let root = fixture();
        let path = root.join("Artist - Song.wav");
        fs::write(&path, []).unwrap();
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch("CREATE TABLE library_tracks(path TEXT PRIMARY KEY,library_root TEXT NOT NULL DEFAULT '',title TEXT,artist TEXT,album TEXT,cover_path TEXT,duration_ms INTEGER,lyric_path TEXT,lyric_cache TEXT,quality_label TEXT,media_kind TEXT,quality_profiled INTEGER,file_size INTEGER,file_modified_ms INTEGER,indexed_at_ms INTEGER,added_at_ms INTEGER,favorite INTEGER DEFAULT 0,play_count INTEGER DEFAULT 0,progress_ms INTEGER DEFAULT 0)").unwrap();
        import_file(&connection, &path, &root).unwrap();
        connection.execute("UPDATE library_tracks SET library_root='retained-folder',favorite=1,play_count=12,progress_ms=3456,added_at_ms=123,cover_path='custom-cover'", []).unwrap();
        import_file(&connection, &path, &root).unwrap();
        let data: (String,i64,i64,i64,i64,String) = connection.query_row("SELECT library_root,favorite,play_count,progress_ms,added_at_ms,cover_path FROM library_tracks", [], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?,row.get(5)?))).unwrap();
        assert_eq!(
            data,
            (
                "retained-folder".into(),
                1,
                12,
                3456,
                123,
                "custom-cover".into()
            )
        );
        assert!(path.exists());
        fs::remove_dir_all(root).unwrap();
    }
}
