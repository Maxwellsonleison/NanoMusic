use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

pub fn migrate(db: &mut Connection) -> rusqlite::Result<()> {
    let ready = |c: &Connection| {
        c.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='annual_archives')",
        [], |r| r.get::<_, bool>(0))
    };
    if ready(db)? {
        return Ok(());
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if !ready(&tx)? {
        tx.execute_batch(include_str!("listening_history.sql"))?;
    }
    tx.commit()
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub started_ms: i64,
    pub source: String,
    pub repeat_mode: String,
    pub utc_offset_min: i64,
    pub duration_ms: Option<i64>,
}

pub fn track_id(db: &Connection, path: &str) -> rusqlite::Result<Option<i64>> {
    db.execute("INSERT INTO history_tracks(live_path,original_path,title,artist,album,cover_path,file_size,file_modified_ms)
        SELECT path,path,title,artist,album,cover_path,file_size,file_modified_ms FROM library_tracks WHERE path=?1
        ON CONFLICT(live_path) DO UPDATE SET cover_path=COALESCE(history_tracks.cover_path,excluded.cover_path),
        album=COALESCE(NULLIF(history_tracks.album,''),excluded.album)
        WHERE history_tracks.cover_path IS NULL OR history_tracks.album IS NULL", [path])?;
    db.query_row(
        "SELECT id FROM history_tracks WHERE live_path=?1",
        [path],
        |r| r.get(0),
    )
    .optional()
}

pub fn start(
    db: &Connection,
    path: &str,
    at: i64,
    session: Option<&Session>,
) -> rusqlite::Result<bool> {
    if let Some(s) = session {
        if s.id.is_empty()
            || s.id.len() > 128
            || s.source.len() > 48
            || s.repeat_mode.len() > 16
            || s.started_ms < 0
            || !(-840..=840).contains(&s.utc_offset_min)
        {
            return Err(rusqlite::Error::InvalidQuery);
        }
    }
    let Some(key) = track_id(db, path)? else {
        return Ok(false);
    };
    let added = db.execute("INSERT INTO play_history(track_path,history_id,played_at_ms,session_id,source,repeat_mode,utc_offset_min,track_duration_ms)
        SELECT path,?2,?3,?4,?5,?6,?7,COALESCE(?8,duration_ms) FROM library_tracks WHERE path=?1
        ON CONFLICT(session_id) DO NOTHING", params![path,key,at,session.map(|s|&s.id),session.map(|s|&s.source),
        session.map(|s|&s.repeat_mode),session.map(|s|s.utc_offset_min),session.and_then(|s|s.duration_ms).filter(|d|*d>0)])?;
    if added > 0 {
        db.execute(
            "UPDATE library_tracks SET play_count=play_count+1,
            last_played_ms=MAX(COALESCE(last_played_ms,0),?2) WHERE path=?1",
            params![path, at],
        )?;
    }
    Ok(added > 0)
}

pub fn checkpoint(
    db: &Connection,
    path: &str,
    from: i64,
    end: i64,
    session: Option<&str>,
) -> rusqlite::Result<bool> {
    // A late flush for a removed or moved file still belongs to its original play.
    let key: Option<i64> = match session {
        Some(id) => db
            .query_row(
                "SELECT history_id FROM play_history WHERE session_id=?1",
                [id],
                |r| r.get(0),
            )
            .optional()?,
        None => track_id(db, path)?,
    };
    let Some(key) = key else { return Ok(false) };
    let updated=db.execute("UPDATE listening_segments SET end_ms=?3 WHERE id=(
        SELECT id FROM listening_segments WHERE history_id=?1 AND end_ms=?2 AND session_id IS ?4 ORDER BY id DESC LIMIT 1)",
        params![key,from,end,session])?;
    if updated == 0 {
        db.execute("INSERT INTO listening_segments(track_path,history_id,start_ms,end_ms,session_id) VALUES(?1,?2,?3,?4,?5)",
            params![path,key,from,end,session])?;
    }
    Ok(true)
}

pub fn finish(db: &Connection, id: &str, at: i64, reason: &str) -> rusqlite::Result<()> {
    if !matches!(reason, "ended" | "skip" | "error" | "removed" | "closed") {
        return Err(rusqlite::Error::InvalidQuery);
    }
    db.execute("UPDATE play_history SET ended_at_ms=?2,end_reason=?3 WHERE session_id=?1 AND end_reason IS NULL",params![id,at,reason])?;
    Ok(())
}

#[derive(serde::Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Archive {
    Pending,
    Read {
        year: i32,
    },
    Save {
        year: i32,
        start: i64,
        end: i64,
        summary: serde_json::Value,
    },
}

// Only duplicate files from NanoMusic's own image cache. Missing artwork is
// optional and never prevents a year's statistics from being committed.
fn freeze_covers(
    db: &Connection,
    root: &std::path::Path,
    year: i32,
    songs: &mut [serde_json::Value],
) -> rusqlite::Result<()> {
    let Ok(cache) = root.canonicalize() else {
        return Ok(());
    };
    let dir = root.join("annual").join(year.to_string());
    if std::fs::create_dir_all(&dir).is_err() {
        return Ok(());
    }
    let mut lookup = db.prepare("SELECT cover_path FROM history_catalog WHERE id=?1")?;
    for song in songs {
        let Some(id) = song["historyId"].as_i64() else {
            continue;
        };
        let Some(file) = lookup
            .query_row([id], |r| r.get::<_, Option<String>>(0))
            .optional()?
            .flatten()
        else {
            continue;
        };
        let Ok(src) = std::path::Path::new(&file).canonicalize() else {
            continue;
        };
        if !src.starts_with(&cache) || !src.is_file() {
            continue;
        }
        let Some(ext) = src.extension().and_then(|x| x.to_str()) else {
            continue;
        };
        if !matches!(
            ext.to_lowercase().as_str(),
            "jpg" | "jpeg" | "png" | "webp" | "gif" | "avif"
        ) {
            continue;
        }
        let dest = dir.join(format!("{id}.{ext}"));
        if std::fs::copy(src, &dest).is_ok() {
            song["coverPath"] = serde_json::json!(dest);
        }
    }
    Ok(())
}

pub fn archive(
    db: &mut Connection,
    root: &std::path::Path,
    now: i64,
    request: Archive,
) -> rusqlite::Result<serde_json::Value> {
    use serde_json::json;
    match request {
        Archive::Pending => {
            let first:Option<i64>=db.query_row("SELECT MIN(t) FROM (SELECT MIN(played_at_ms) t FROM play_history UNION ALL SELECT MIN(start_ms) FROM listening_segments)",[],|r|r.get(0))?;
            let saved = db
                .prepare("SELECT year FROM annual_archives")?
                .query_map([], |r| r.get::<_, i32>(0))?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(json!({"first":first,"saved":saved}))
        }
        Archive::Read { year } => {
            let raw: Option<String> = db
                .query_row(
                    "SELECT summary FROM annual_archives WHERE year=?1 AND version=1",
                    [year],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(raw) = raw else {
                return Ok(serde_json::Value::Null);
            };
            let mut summary: serde_json::Value =
                serde_json::from_str(&raw).map_err(|_| rusqlite::Error::InvalidQuery)?;
            let mut link = db.prepare("SELECT path FROM history_catalog WHERE id=?1")?;
            for song in summary["songs"]
                .as_array_mut()
                .ok_or(rusqlite::Error::InvalidQuery)?
            {
                let id = song["historyId"]
                    .as_i64()
                    .ok_or(rusqlite::Error::InvalidQuery)?;
                let path = link
                    .query_row([id], |r| r.get::<_, String>(0))
                    .optional()?
                    .unwrap_or_else(|| format!("nanomusic-history:{id}"));
                song["path"] = json!(path);
            }
            Ok(summary)
        }
        Archive::Save {
            year,
            start,
            end,
            mut summary,
        } => {
            // The webview selects local Jan 1 boundaries. Allow all civil UTC offsets.
            let valid: bool = db.query_row(
                "SELECT ABS(?2 - unixepoch(printf('%04d-01-01',?1))*1000)<=50400000
                 AND ABS(?3 - unixepoch(printf('%04d-01-01',?1+1))*1000)<=50400000",
                params![year, start, end],
                |r| r.get(0),
            )?;
            if !(1971..=9998).contains(&year) || !valid || end > now {
                return Err(rusqlite::Error::InvalidQuery);
            }
            let songs = summary["songs"]
                .as_array_mut()
                .ok_or(rusqlite::Error::InvalidQuery)?;
            if songs.is_empty() || songs.iter().any(|s| s["historyId"].as_i64().is_none()) {
                return Err(rusqlite::Error::InvalidQuery);
            }
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM annual_archives WHERE year=?1)",
                [year],
                |r| r.get::<_, bool>(0),
            )? {
                return Ok(json!(false));
            }
            freeze_covers(&tx, root, year, songs)?;
            tx.execute("INSERT INTO annual_archives(year,version,created_ms,start_ms,end_ms,summary) VALUES(?1,1,?2,?3,?4,?5)",
                params![year,now,start,end,summary.to_string()])?;
            tx.commit()?;
            Ok(json!(true))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::playback_stats::{listening_year, query};
    use serde_json::json;
    fn fixture() -> Connection {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch("PRAGMA foreign_keys=ON;
          CREATE TABLE library_tracks(path TEXT PRIMARY KEY,title TEXT,artist TEXT,album TEXT,cover_path TEXT,file_size INTEGER,file_modified_ms INTEGER,duration_ms INTEGER,play_count INTEGER DEFAULT 0,last_played_ms INTEGER);
          CREATE TABLE play_history(id INTEGER PRIMARY KEY,track_path TEXT REFERENCES library_tracks(path) ON DELETE CASCADE,played_at_ms INTEGER,duration_ms INTEGER);
          CREATE TABLE listening_segments(id INTEGER PRIMARY KEY,track_path TEXT REFERENCES library_tracks(path) ON DELETE CASCADE,start_ms INTEGER,end_ms INTEGER);
          INSERT INTO library_tracks VALUES('a','First','artist','album',NULL,123,456,4000,1,100);
          INSERT INTO play_history VALUES(51,'a',100,1000);
          INSERT INTO listening_segments VALUES(62,'a',200,300);").unwrap();
        migrate(&mut db).unwrap();
        db
    }
    #[test]
    fn legacy_rows_survive_migration_removal_and_filename_reuse() {
        let mut db = fixture();
        migrate(&mut db).unwrap();
        db.execute("DELETE FROM library_tracks", []).unwrap();
        db.execute("INSERT INTO library_tracks(path,title,artist,file_size,file_modified_ms) VALUES('a','New','artist',321,456)",[]).unwrap();
        start(&db, "a", 400, None).unwrap();
        let tracks = serde_json::to_value(listening_year(&db, 0, 500).unwrap()).unwrap();
        assert_eq!(tracks[1]["title"], "New");
        assert_eq!(tracks[0]["title"], "First");
        assert_eq!(tracks[0]["plays"], json!([[100, 1000]]));
        assert_eq!(tracks[0]["segments"], json!([[200, 300]]));
        let stats = query(&db, 0, 500, &[0, 500]).unwrap();
        assert_eq!(
            (
                stats.total_plays,
                stats.unique_tracks,
                stats.total_listening_time_ms
            ),
            (2, 2, 1100)
        );
        assert_eq!(
            db.query_row(
                "SELECT id FROM play_history WHERE played_at_ms=100",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            51
        );
    }
    #[test]
    fn rescan_replacing_an_existing_path_does_not_steal_previous_plays() {
        let db = fixture();
        db.execute(
            "UPDATE library_tracks SET file_size=2027,title='Replacement' WHERE path='a'",
            [],
        )
        .unwrap();
        start(&db, "a", 400, None).unwrap();
        let tracks = serde_json::to_value(listening_year(&db, 0, 500).unwrap()).unwrap();
        assert_eq!(tracks[0]["path"], "nanomusic-history:1");
        assert_eq!(tracks[1]["title"], "Replacement");
    }

    #[test]
    fn same_file_reconnects_and_moving_it_keeps_the_identity() {
        let db = fixture();
        db.execute_batch("DELETE FROM library_tracks;
         INSERT INTO library_tracks(path,title,artist,file_size,file_modified_ms) VALUES('a','First','artist',123,456);
         UPDATE library_tracks SET path='moved' WHERE path='a';").unwrap();
        let rows = serde_json::to_value(listening_year(&db, 0, 500).unwrap()).unwrap();
        assert_eq!(rows[0]["path"], "moved");
        assert_eq!(rows[0]["historyId"], 1);
    }
    #[test]
    fn sessions_keep_boundaries_and_last_checkpoint_after_removal() {
        let db = fixture();
        for (id, at) in [("s1", 400), ("s2", 1400)] {
            let session = Session {
                id: id.into(),
                started_ms: at,
                source: "search".into(),
                repeat_mode: "single".into(),
                utc_offset_min: 480,
                duration_ms: None,
            };
            assert!(start(&db, "a", at, Some(&session)).unwrap());
            assert!(!start(&db, "a", at, Some(&session)).unwrap());
            checkpoint(&db, "a", at, at + 1000, Some(id)).unwrap();
        }
        finish(&db, "s1", 1400, "skip").unwrap();
        db.execute("DELETE FROM library_tracks", []).unwrap();
        checkpoint(&db, "a", 2400, 3000, Some("s2")).unwrap();
        finish(&db, "s2", 3000, "removed").unwrap();
        let rows=db.prepare("SELECT listened_ms,completion_ratio,skipped,source,repeat_mode,utc_offset_min FROM playback_sessions ORDER BY session_id").unwrap()
            .query_map([],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,f64>(1)?,r.get::<_,bool>(2)?,r.get::<_,String>(3)?,r.get::<_,String>(4)?,r.get::<_,i64>(5)?))).unwrap().collect::<Result<Vec<_>,_>>().unwrap();
        assert_eq!(
            rows,
            [
                (1000, 0.25, true, "search".into(), "single".into(), 480),
                (1600, 0.4, false, "search".into(), "single".into(), 480)
            ]
        );
    }
    #[test]
    fn archive_is_write_once_preserves_artwork_and_only_refreshes_the_link() {
        let mut db = fixture();
        let root = std::env::temp_dir().join(format!("nm-cover-test-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let cover = root.join("cover.jpg");
        std::fs::write(&cover, b"cached").unwrap();
        db.execute(
            "UPDATE history_tracks SET cover_path=?1",
            [cover.to_str().unwrap()],
        )
        .unwrap();
        let save = |plays| Archive::Save {
            year: 2024,
            start: 1704067200000,
            end: 1735689600000,
            summary: json!({"songs":[{"historyId":1,"path":"a","plays":plays}]}),
        };
        assert!(archive(&mut db, &root, 1735689599999, save(1)).is_err());
        assert_eq!(
            archive(&mut db, &root, 1735689600000, save(1)).unwrap(),
            true
        );
        std::fs::remove_file(&cover).unwrap();
        db.execute("DELETE FROM library_tracks", []).unwrap();
        assert_eq!(
            archive(&mut db, &root, 1735689601000, save(3)).unwrap(),
            false
        );
        let snapshot =
            archive(&mut db, &root, 1735689601000, Archive::Read { year: 2024 }).unwrap();
        assert_eq!(snapshot["songs"][0]["plays"], 1);
        assert_eq!(snapshot["songs"][0]["path"], "nanomusic-history:1");
        assert_eq!(
            std::fs::read(snapshot["songs"][0]["coverPath"].as_str().unwrap()).unwrap(),
            b"cached"
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
