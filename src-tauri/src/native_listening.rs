//! Native journal import is atomic and replay-safe. The Android reader supplies
//! app-private rows; the desktop listening path never calls this module.
use rusqlite::{params, Connection};
use crate::listening_history::{self, Session};
use serde::Serialize;

pub const MAX_BATCH: usize = 256;
pub const MAX_SEGMENT_MS: i64 = 615_000;

#[derive(Debug, Clone)]
pub struct Entry {
    pub id: String,
    pub kind: i64, // 0: actual play event, 1: listening interval, 2: session end
    pub path: String,
    pub start: i64,
    pub end: i64,
    pub closed: bool,
    pub session_id: Option<String>,
    pub session: Option<Session>,
    pub reason: Option<String>,
}

#[derive(Debug)]
pub struct Acknowledgement {
    pub id: String,
    pub end: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackUpdate {
    pub path: String,
    pub play_count: i64,
    pub last_played_ms: Option<i64>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub imported_plays: usize,
    pub interval_updates: usize,
    pub listening_ms: i64,
    pub ignored_removed_tracks: usize,
    pub tracks: Vec<TrackUpdate>,
    #[serde(skip)]
    pub acknowledgements: Vec<Acknowledgement>,
}

pub fn import(connection: &mut Connection, entries: &[Entry]) -> Result<ImportResult, String> {
    if entries.len() > MAX_BATCH { return Err("Native journal batch exceeds limit".into()); }
    // Acquire the writer reservation before reading replay receipts. Two
    // deferred readers cannot both upgrade their shared lock: SQLite returns
    // BUSY immediately in that case, even with a configured busy timeout.
    // This maintenance transaction is separate from playback/PCM ownership.
    let transaction = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    transaction.execute_batch("CREATE TABLE IF NOT EXISTS android_listening_receipts (
        id TEXT PRIMARY KEY NOT NULL, kind INTEGER NOT NULL, track_path TEXT NOT NULL,
        start_ms INTEGER NOT NULL, imported_end_ms INTEGER NOT NULL
    )").map_err(|e| e.to_string())?;
    let mut result = ImportResult::default();
    let mut changed = std::collections::BTreeSet::new();
    for entry in entries {
        if entry.id.is_empty() || entry.id.len() > 128
            || !entry.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b':')
            || entry.path.is_empty() || entry.path.len() > 4096 || entry.start < 0
            || entry.end < entry.start || entry.end - entry.start > MAX_SEGMENT_MS
            || !matches!(entry.kind, 0..=2)
            || entry.kind != 1 && (!entry.closed || entry.end != entry.start) {
            return Err("Invalid native listening journal row".into());
        }
        let previous: Option<(i64, String, i64, i64)> = transaction.query_row(
            "SELECT kind,track_path,start_ms,imported_end_ms FROM android_listening_receipts WHERE id=?1",
            params![entry.id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        ).optional().map_err(|e| e.to_string())?;
        if previous.as_ref().is_some_and(|(kind, path, start, _)|
            *kind != entry.kind || path != &entry.path || *start != entry.start) {
            return Err("Native journal identity changed during replay".into());
        }
        let from = previous.as_ref().map_or(entry.start, |p| p.3);
        let end = from.max(entry.end);
        let exists: bool = transaction.query_row("SELECT EXISTS(SELECT 1 FROM library_tracks WHERE path=?1)",
            params![entry.path], |r| r.get(0)).map_err(|e| e.to_string())?;
        if entry.kind == 2 {
            if let (Some(id),Some(reason))=(&entry.session_id,&entry.reason) {
                listening_history::finish(&transaction,id,entry.start,reason).map_err(|e|e.to_string())?;
            }
        } else if !exists && (entry.kind == 0 || entry.session_id.is_none()) {
            result.ignored_removed_tracks += 1;
        } else if entry.kind == 0 && previous.is_none() {
            if listening_history::start(&transaction,&entry.path,entry.start,entry.session.as_ref()).map_err(|e|e.to_string())? {
                result.imported_plays += 1;
                changed.insert(entry.path.clone());
            }
        } else if entry.kind == 1 && end > from {
            if listening_history::checkpoint(&transaction,&entry.path,from,end,entry.session_id.as_deref()).map_err(|e|e.to_string())? {
                result.interval_updates += 1;
                result.listening_ms += end - from;
                if exists { changed.insert(entry.path.clone()); }
            } else {
                result.ignored_removed_tracks += 1;
            }
        }
        transaction.execute("INSERT INTO android_listening_receipts(id,kind,track_path,start_ms,imported_end_ms)
            VALUES(?1,?2,?3,?4,?5) ON CONFLICT(id) DO UPDATE SET imported_end_ms=MAX(imported_end_ms,excluded.imported_end_ms)",
            params![entry.id, entry.kind, entry.path, entry.start, end]).map_err(|e| e.to_string())?;
        if entry.closed { result.acknowledgements.push(Acknowledgement { id: entry.id.clone(), end }); }
    }
    for path in changed {
        result.tracks.push(transaction.query_row("SELECT path,play_count,last_played_ms FROM library_tracks WHERE path=?1",
            params![path], |r| Ok(TrackUpdate { path: r.get(0)?, play_count: r.get(1)?, last_played_ms: r.get(2)? }))
            .map_err(|e| e.to_string())?);
    }
    transaction.commit().map_err(|e| e.to_string())?;
    Ok(result)
}

use rusqlite::OptionalExtension;

#[cfg(target_os = "android")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    journal_state: &'static str,
    imported: ImportResult,
    pending_rows: Option<i64>,
    has_more: bool,
    skipped_ms: Option<i64>,
    skipped_intervals: Option<i64>,
    capacity_rejections: Option<i64>,
    io_failures: Option<i64>,
    cleanup_error: Option<String>,
    clock_adjustments: Option<i64>,
    last_clock_adjustment_ms: Option<i64>,
    last_clock_adjustment_at_ms: Option<i64>,
    last_gap_reason_code: Option<i64>,
}

#[cfg(target_os = "android")]
pub fn sync(app: tauri::AppHandle) -> Result<SyncResult, String> {
    use std::time::Duration;
    use tauri::Manager;
    let path = app.path().app_data_dir().map_err(|e| e.to_string())?
        .join("databases/native-listening.sqlite3");
    let empty = |state| SyncResult { journal_state: state, imported: ImportResult::default(),
        pending_rows: None, has_more: false, skipped_ms: None, skipped_intervals: None,
        capacity_rejections: None, io_failures: None, cleanup_error: None,
        clock_adjustments: None, last_clock_adjustment_ms: None,
        last_clock_adjustment_at_ms: None, last_gap_reason_code: None };
    if !path.exists() { return Ok(empty("NOT_CREATED")); }
    let mut journal = Connection::open_with_flags(path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(|e| e.to_string())?;
    journal.busy_timeout(Duration::from_millis(100)).map_err(|e| e.to_string())?;
    let version: i64 = journal.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(|e| e.to_string())?;
    if version == 0 { return Ok(empty("INITIALIZING")); }
    if !matches!(version,1|2) { return Err("Unsupported native listening journal schema; records preserved".into()); }
    // End this read before opening the library write transaction. Never hold
    // the native writer's database while waiting for a library lock.
    let entries = {
        // Version 1 rows may still be pending when the Android service upgrades.
        let columns = if version == 1 { "NULL,NULL,NULL,NULL,NULL,NULL" }
            else { "session_id,source,repeat_mode,utc_offset_min,duration_ms,end_reason" };
        let mut statement = journal.prepare(&format!("SELECT id,kind,path,start_ms,end_ms,closed,{columns}
            FROM journal_events ORDER BY seq LIMIT ?1")).map_err(|e| e.to_string())?;
        let rows = statement.query_map(params![MAX_BATCH as i64], |r| {
            let kind:i64=r.get(1)?;
            let start=r.get(3)?;
            let session_id:Option<String>=r.get(6)?;
            let session=match (kind,session_id.clone()) {
                (0,Some(id)) => Some(Session { id, started_ms:start,source:r.get(7)?,repeat_mode:r.get(8)?,
                    utc_offset_min:r.get(9)?,duration_ms:r.get(10)? }),
                _=>None,
            };
            Ok(Entry { id:r.get(0)?, kind, path:r.get(2)?, start, end:r.get(4)?,closed:r.get(5)?,
                session_id,session,reason:r.get(11)? })
        }).map_err(|e| e.to_string())?;
        let entries = rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
        entries
    };
    let imported = import(&mut crate::library::database(&app)?, &entries)?;
    // Commit the library and replay receipts first. A crash before/during
    // cleanup leaves rows safely replayable; an active row is never removed.
    let cleanup = (|| -> Result<(), String> {
        let transaction = journal.transaction().map_err(|e| e.to_string())?;
        for acknowledgement in &imported.acknowledgements {
            transaction.execute("DELETE FROM journal_events WHERE id=?1 AND closed=1 AND end_ms<=?2",
                params![acknowledgement.id, acknowledgement.end]).map_err(|e| e.to_string())?;
        }
        transaction.commit().map_err(|e| e.to_string())
    })();
    let pending = journal.query_row("SELECT COUNT(*) FROM journal_events", [], |r| r.get::<_, i64>(0)).ok();
    let meta = |key| journal.query_row("SELECT value FROM journal_meta WHERE key=?1", params![key], |r| r.get::<_, i64>(0)).ok();
    let progress = !imported.acknowledgements.is_empty() || imported.imported_plays > 0 || imported.interval_updates > 0;
    Ok(SyncResult { journal_state: "OBSERVED", has_more: pending.is_some_and(|n| n >= MAX_BATCH as i64) && progress && cleanup.is_ok(),
        pending_rows: pending, skipped_ms: meta("skipped_ms"), skipped_intervals: meta("skipped_intervals"),
        capacity_rejections: meta("capacity_rejections"), io_failures: meta("io_failures"),
        cleanup_error: cleanup.err(), clock_adjustments: meta("clock_adjustments"),
        last_clock_adjustment_ms: meta("last_clock_adjustment_ms"),
        last_clock_adjustment_at_ms: meta("last_clock_adjustment_at_ms"),
        last_gap_reason_code: meta("last_gap_reason_code"), imported })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn database() -> Connection {
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch("PRAGMA foreign_keys=ON;
            CREATE TABLE library_tracks(path TEXT PRIMARY KEY,title TEXT DEFAULT 'Title',artist TEXT DEFAULT 'Artist',album TEXT,cover_path TEXT,file_size INTEGER,file_modified_ms INTEGER,duration_ms INTEGER,play_count INTEGER NOT NULL DEFAULT 0,last_played_ms INTEGER);
            CREATE TABLE play_history(id INTEGER PRIMARY KEY,track_path TEXT REFERENCES library_tracks(path) ON DELETE CASCADE,played_at_ms INTEGER,duration_ms INTEGER);
            CREATE TABLE listening_segments(id INTEGER PRIMARY KEY,track_path TEXT REFERENCES library_tracks(path) ON DELETE CASCADE,start_ms INTEGER,end_ms INTEGER);
            INSERT INTO library_tracks(path) VALUES('track');").unwrap();
        listening_history::migrate(&mut c).unwrap(); c
    }
    fn entry(id: &str, kind: i64, start: i64, end: i64, closed: bool) -> Entry {
        Entry { id: id.into(), kind, path: "track".into(), start, end, closed, session:None,session_id:None,reason:None }
    }
    fn duration(c: &Connection) -> i64 {
        c.query_row("SELECT COALESCE(SUM(end_ms-start_ms),0) FROM listening_segments", [], |r| r.get(0)).unwrap()
    }
    #[test]
    fn active_extension_closed_replay_and_rotation_are_exactly_once() {
        let mut c = database();
        let first = vec![entry("play:1", 0, 1000, 1000, true), entry("segment:1", 1, 1000, 6000, false)];
        let r = import(&mut c, &first).unwrap(); assert_eq!((r.imported_plays, r.listening_ms), (1, 5000));
        assert_eq!(r.acknowledgements.len(), 1);
        assert_eq!(import(&mut c, &first).unwrap().listening_ms, 0);
        assert_eq!(import(&mut c, &[entry("segment:1", 1, 1000, 11000, true), entry("segment:2", 1, 11000, 16000, true)]).unwrap().listening_ms, 10000);
        assert_eq!(duration(&c), 15000);
        import(&mut c, &first).unwrap(); assert_eq!(duration(&c), 15000);
        assert_eq!(c.query_row("SELECT COUNT(*) FROM listening_segments", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
        assert_eq!(c.query_row("SELECT play_count FROM library_tracks", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
    }
    #[test]
    fn session_end_replay_and_detached_final_checkpoint() {
        let mut c=database();
        let mut play=entry("play:7",0,1000,1000,true);
        play.session=Some(Session{id:play.id.clone(),started_ms:1000,source:"favorites".into(),repeat_mode:"single".into(),duration_ms:Some(5000),utc_offset_min:480});
        let mut interval=entry("segment:7",1,1000,3000,false);
        interval.session_id=Some(play.id.clone());
        import(&mut c,&[play,interval.clone()]).unwrap();
        c.execute("DELETE FROM library_tracks",[]).unwrap();
        interval.end=6000;
        interval.closed=true;
        let mut finish=entry("end:play:7",2,6000,6000,true);
        finish.session_id=interval.session_id.clone();
        finish.reason=Some("ended".into());
        let batch=[interval,finish];
        assert_eq!(import(&mut c,&batch).unwrap().listening_ms,3000);
        assert_eq!(import(&mut c,&batch).unwrap().listening_ms,0);
        assert_eq!(c.query_row("SELECT listened_ms FROM playback_sessions WHERE completion_ratio=1 AND end_reason='ended'",[],|r|r.get::<_,i64>(0)).unwrap(),5000);
    }
    #[test]
    fn import_failure_rolls_back_receipts_counts_and_intervals_together() {
        let mut c = database(); c.execute_batch("CREATE TRIGGER fail_history BEFORE INSERT ON play_history BEGIN SELECT RAISE(ABORT,'controlled failure'); END;").unwrap();
        let rows = vec![entry("play:1", 0, 1000, 1000, true), entry("segment:1", 1, 1000, 5000, true)];
        assert!(import(&mut c, &rows).is_err()); assert_eq!(duration(&c), 0);
        assert_eq!(c.query_row("SELECT play_count FROM library_tracks", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        c.execute_batch("DROP TRIGGER fail_history").unwrap(); assert_eq!(import(&mut c, &rows).unwrap().imported_plays, 1);
    }
    #[test]
    fn removed_tracks_are_not_resurrected_and_receipts_survive_reimport() {
        let mut c = database(); c.execute("DELETE FROM library_tracks", []).unwrap();
        let rows = [entry("play:1", 0, 1000, 1000, true), entry("segment:1", 1, 1000, 5000, true)];
        assert_eq!(import(&mut c, &rows).unwrap().ignored_removed_tracks, 2);
        c.execute("INSERT INTO library_tracks(path) VALUES('track')", []).unwrap();
        let r = import(&mut c, &rows).unwrap(); assert_eq!((r.imported_plays, r.listening_ms), (0, 0)); assert_eq!(duration(&c), 0);
    }
    #[test]
    fn changed_identity_and_invalid_spans_cannot_partially_commit() {
        let mut c = database(); import(&mut c, &[entry("segment:1", 1, 1000, 5000, false)]).unwrap();
        assert!(import(&mut c, &[entry("play:2", 0, 10000, 10000, true), entry("segment:1", 1, 2000, 6000, true)]).is_err());
        assert_eq!(c.query_row("SELECT play_count FROM library_tracks", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        assert!(import(&mut c, &[entry("segment:3", 1, 0, MAX_SEGMENT_MS + 1, true)]).is_err());
        assert_eq!(duration(&c), 4000);
    }

    #[test]
    fn competing_writer_waits_before_reading_replay_receipts() {
        use std::{sync::mpsc, time::{Duration, SystemTime, UNIX_EPOCH}};
        let path = std::env::temp_dir().join(format!("nano-listening-lock-{}-{}.sqlite3",
            std::process::id(), SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()));
        let source = database();
        source.execute("VACUUM INTO ?1", params![path.to_str().unwrap()]).unwrap();
        let mut owner = Connection::open(&path).unwrap();
        import(&mut owner, &[]).unwrap();
        let held = owner.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).unwrap();
        let (ready_tx, ready_rx) = mpsc::channel();
        let (result_tx, result_rx) = mpsc::channel();
        let worker_path = path.clone();
        let worker = std::thread::spawn(move || {
            let mut connection = Connection::open(worker_path).unwrap();
            connection.busy_timeout(Duration::from_secs(2)).unwrap();
            ready_tx.send(()).unwrap();
            result_tx.send(import(&mut connection, &[
                entry("play:concurrent", 0, 1000, 1000, true),
                entry("segment:concurrent", 1, 1000, 6000, false),
            ])).unwrap();
        });
        ready_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        let early = result_rx.recv_timeout(Duration::from_millis(75));
        held.commit().unwrap();
        let returned_early = early.is_ok();
        let result = early.unwrap_or_else(|_| result_rx.recv_timeout(Duration::from_secs(2)).unwrap());
        worker.join().unwrap();
        let persisted = duration(&owner);
        drop(owner); drop(source);
        std::fs::remove_file(path).unwrap();
        assert!(!returned_early, "An existing writer must be waited for before reading receipts: {result:?}");
        let result = result.unwrap();
        assert_eq!((result.imported_plays, result.listening_ms, persisted), (1, 5000, 5000));
    }
}
