use crate::library::{PlaybackDailyTrend, PlaybackStats, PlaybackTopArtist, PlaybackTopTrack};
use rusqlite::{params, Connection};

// Interval overlap counts real listening across midnight and period boundaries.
// Existing duration_ms values are legacy estimates; preserve and expose them.
const EVENTS: &str = "WITH events AS (
    SELECT track_path, 1 AS plays, duration_ms AS time_ms, duration_ms AS estimate_ms
    FROM play_history WHERE played_at_ms >= ?1 AND played_at_ms < ?2
    UNION ALL
    SELECT track_path, 0, MIN(end_ms, ?2) - MAX(start_ms, ?1), 0
    FROM listening_segments WHERE start_ms < ?2 AND end_ms > ?1
) ";

pub fn record_segment(
    connection: &mut Connection,
    path: &str,
    start: i64,
    end: i64,
) -> Result<(), String> {
    if start < 0 || end <= start || end - start > 15000 {
        return Err("Invalid listening interval".into());
    }
    let transaction = connection.transaction().map_err(|e| e.to_string())?;
    // A queued checkpoint may arrive after a file record was removed or relinked.
    // Never recreate orphaned history for its old path.
    let exists: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM library_tracks WHERE path=?1)",
            params![path],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !exists {
        return Ok(());
    }
    // Merge consecutive checkpoints. An uninterrupted song needs one row,
    // rather than accumulating a row every five seconds for years of listening.
    let updated = transaction.execute(
        "UPDATE listening_segments SET end_ms=?3 WHERE id=(
            SELECT id FROM listening_segments WHERE track_path=?1 AND end_ms=?2 ORDER BY id DESC LIMIT 1)",
        params![path,start,end],
    ).map_err(|e| e.to_string())?;
    if updated == 0 {
        transaction
            .execute(
                "INSERT INTO listening_segments(track_path,start_ms,end_ms) VALUES(?1,?2,?3)",
                params![path, start, end],
            )
            .map_err(|e| e.to_string())?;
    }
    transaction.commit().map_err(|e| e.to_string())
}

fn totals(
    connection: &Connection,
    start: i64,
    end: i64,
) -> Result<(i64, i64, i64, i64, i64), String> {
    connection
        .query_row(
            &format!(
                "{EVENTS}
        SELECT COALESCE(SUM(plays),0), COALESCE(SUM(time_ms),0),
        COUNT(DISTINCT track_path), COUNT(DISTINCT track.artist), COALESCE(SUM(estimate_ms),0)
        FROM events JOIN library_tracks track ON track.path=events.track_path"
            ),
            params![start, end],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .map_err(|e| e.to_string())
}

pub fn query(
    connection: &Connection,
    start: i64,
    end: i64,
    days: &[i64],
) -> Result<PlaybackStats, String> {
    if start < 0
        || end <= start
        || days.len() < 2
        || days.len() > 32
        || days.first() != Some(&start)
        || days.last() != Some(&end)
        || days
            .windows(2)
            .any(|pair| pair[1] <= pair[0] || pair[1] - pair[0] > 90000000)
    {
        return Err("Invalid review period".into());
    }
    // A single read transaction keeps daily totals and rankings consistent while
    // playback records arrive in another database connection.
    let transaction = connection
        .unchecked_transaction()
        .map_err(|e| e.to_string())?;
    let (
        total_plays,
        total_listening_time_ms,
        unique_tracks,
        unique_artists,
        estimated_listening_time_ms,
    ) = totals(&transaction, start, end)?;
    let daily_trend = days
        .windows(2)
        .map(|pair| {
            let (plays, listening_time_ms, _, _, _) = totals(&transaction, pair[0], pair[1])?;
            Ok(PlaybackDailyTrend {
                day_key: pair[0],
                plays,
                listening_time_ms,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    let top_tracks = {
        let mut statement = transaction.prepare(&format!("{EVENTS}
            SELECT track.path,track.title,track.artist,track.cover_path,SUM(plays),SUM(time_ms)
            FROM events JOIN library_tracks track ON track.path=events.track_path
            GROUP BY track.path ORDER BY SUM(plays) DESC,SUM(time_ms) DESC,track.title COLLATE NOCASE"))
            .map_err(|e| e.to_string())?;
        let rows = statement
            .query_map(params![start, end], |r| {
                Ok(PlaybackTopTrack {
                    path: r.get(0)?,
                    title: r.get(1)?,
                    artist: r.get(2)?,
                    cover_path: r.get(3)?,
                    plays: r.get(4)?,
                    listening_time_ms: r.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    let top_artists = {
        let mut statement = transaction.prepare(&format!("{EVENTS}
            SELECT track.artist,SUM(plays),SUM(time_ms)
            FROM events JOIN library_tracks track ON track.path=events.track_path
            GROUP BY track.artist ORDER BY SUM(plays) DESC,SUM(time_ms) DESC,track.artist COLLATE NOCASE"))
            .map_err(|e| e.to_string())?;
        let rows = statement
            .query_map(params![start, end], |r| {
                Ok(PlaybackTopArtist {
                    artist: r.get(0)?,
                    plays: r.get(1)?,
                    listening_time_ms: r.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    transaction.commit().map_err(|e| e.to_string())?;
    Ok(PlaybackStats {
        total_plays,
        total_listening_time_ms,
        estimated_listening_time_ms,
        unique_tracks,
        unique_artists,
        daily_trend,
        top_tracks,
        top_artists,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE library_tracks(path TEXT,title TEXT,artist TEXT,cover_path TEXT);
            CREATE TABLE play_history(track_path TEXT,played_at_ms INTEGER,duration_ms INTEGER);
            CREATE TABLE listening_segments(id INTEGER PRIMARY KEY,track_path TEXT,start_ms INTEGER,end_ms INTEGER);
            INSERT INTO library_tracks VALUES ('a','A','Artist',NULL),('b','B','Other',NULL);
            INSERT INTO play_history VALUES ('a',100,180000),('b',200,0);
            INSERT INTO listening_segments(track_path,start_ms,end_ms) VALUES ('b',900,1100),('b',1900,2100);").unwrap();
        c
    }
    #[test]
    fn actual_time_and_legacy_estimates_are_separate_and_additive() {
        let s = query(&fixture(), 0, 2000, &[0, 1000, 2000]).unwrap();
        assert_eq!(s.total_plays, 2);
        assert_eq!(s.total_listening_time_ms, 180300);
        assert_eq!(s.estimated_listening_time_ms, 180000);
        assert_eq!(s.daily_trend[0].listening_time_ms, 180100);
        assert_eq!(s.daily_trend[1].listening_time_ms, 200);
        assert_eq!(
            s.daily_trend
                .iter()
                .map(|d| d.listening_time_ms)
                .sum::<i64>(),
            s.total_listening_time_ms
        );
        assert_eq!(s.unique_tracks, 2);
        assert_eq!(s.top_tracks[1].listening_time_ms, 300);
    }
    #[test]
    fn continuation_in_another_day_has_time_without_an_extra_play() {
        let s = query(&fixture(), 1000, 2000, &[1000, 2000]).unwrap();
        assert_eq!(s.total_plays, 0);
        assert_eq!(s.total_listening_time_ms, 200);
        assert_eq!(s.unique_tracks, 1);
        assert_eq!(s.estimated_listening_time_ms, 0);
    }
    #[test]
    fn uses_supplied_local_midnights_and_exclusive_end() {
        let c = fixture();
        c.execute("INSERT INTO play_history VALUES ('b',2000,0)", [])
            .unwrap();
        let s = query(&c, 100, 2000, &[100, 500, 2000]).unwrap();
        assert_eq!(s.total_plays, 2);
        assert_eq!(
            s.daily_trend.iter().map(|d| d.day_key).collect::<Vec<_>>(),
            vec![100, 500]
        );
        assert_eq!(s.daily_trend[0].plays, 2);
        assert!(query(&c, 0, 2000, &[0, 2000, 1000]).is_err());
    }
    #[test]
    fn checkpoints_merge_but_paused_gaps_stay_excluded() {
        let mut c = fixture();
        record_segment(&mut c, "b", 2100, 2400).unwrap();
        record_segment(&mut c, "b", 2400, 3000).unwrap();
        record_segment(&mut c, "b", 3500, 4000).unwrap();
        let count: i64 = c
            .query_row("SELECT COUNT(*) FROM listening_segments", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 3);
        let s = query(&c, 1000, 5000, &[1000, 2000, 5000]).unwrap();
        assert_eq!(s.total_listening_time_ms, 1700);
        assert!(record_segment(&mut c, "b", 5000, 30000).is_err());
    }
    #[test]
    fn late_checkpoint_does_not_recreate_removed_file_history() {
        let mut c = fixture();
        c.execute("DELETE FROM library_tracks WHERE path='b'", [])
            .unwrap();
        c.execute("DELETE FROM listening_segments WHERE track_path='b'", [])
            .unwrap();
        record_segment(&mut c, "b", 2100, 2400).unwrap();
        let count: i64 = c
            .query_row(
                "SELECT COUNT(*) FROM listening_segments WHERE track_path='b'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);
    }
}
