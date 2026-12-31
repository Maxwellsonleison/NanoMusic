-- Executed once inside an IMMEDIATE transaction. Keep legacy row IDs, intervals
-- and estimates intact. Only the live link is nullable, never the history key.
CREATE TABLE history_tracks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    live_path TEXT UNIQUE,
    original_path TEXT NOT NULL,
    title TEXT NOT NULL, artist TEXT NOT NULL, album TEXT, cover_path TEXT,
    file_size INTEGER, file_modified_ms INTEGER
);
CREATE INDEX history_original ON history_tracks(original_path);
INSERT INTO history_tracks(live_path,original_path,title,artist,album,cover_path,file_size,file_modified_ms)
SELECT t.path,p.path,COALESCE(t.title,p.path),COALESCE(t.artist,''),t.album,t.cover_path,t.file_size,t.file_modified_ms
FROM (SELECT track_path AS path FROM play_history UNION SELECT track_path FROM listening_segments) p
LEFT JOIN library_tracks t ON t.path=p.path;

CREATE TABLE history_plays_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT, track_path TEXT NOT NULL,
    history_id INTEGER NOT NULL REFERENCES history_tracks(id),
    played_at_ms INTEGER NOT NULL, duration_ms INTEGER NOT NULL DEFAULT 0,
    session_id TEXT UNIQUE, source TEXT, repeat_mode TEXT, utc_offset_min INTEGER,
    track_duration_ms INTEGER, ended_at_ms INTEGER, end_reason TEXT
);
INSERT INTO history_plays_new(id,track_path,history_id,played_at_ms,duration_ms)
SELECT p.id,p.track_path,h.id,p.played_at_ms,p.duration_ms FROM play_history p
JOIN history_tracks h ON h.original_path=p.track_path;
CREATE TABLE history_segments_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT, track_path TEXT NOT NULL,
    history_id INTEGER NOT NULL REFERENCES history_tracks(id),
    start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, session_id TEXT
);
INSERT INTO history_segments_new(id,track_path,history_id,start_ms,end_ms)
SELECT s.id,s.track_path,h.id,s.start_ms,s.end_ms FROM listening_segments s
JOIN history_tracks h ON h.original_path=s.track_path;
DROP TABLE play_history;
DROP TABLE listening_segments;
ALTER TABLE history_plays_new RENAME TO play_history;
ALTER TABLE history_segments_new RENAME TO listening_segments;
CREATE INDEX play_history_time ON play_history(played_at_ms);
CREATE INDEX idx_play_history_track_path ON play_history(track_path);
CREATE INDEX listening_segments_time ON listening_segments(end_ms);
CREATE INDEX history_checkpoint ON listening_segments(history_id,end_ms,session_id);
CREATE INDEX history_session ON listening_segments(session_id);

CREATE TRIGGER history_detach BEFORE DELETE ON library_tracks BEGIN
    UPDATE history_tracks SET live_path=NULL,cover_path=COALESCE(OLD.cover_path,cover_path)
        WHERE live_path=OLD.path;
END;
-- Folder rescan can replace the recording in place without a DELETE.
CREATE TRIGGER history_replace BEFORE UPDATE OF file_size,file_modified_ms ON library_tracks
WHEN NEW.path=OLD.path AND (NEW.file_size<>OLD.file_size OR NEW.file_modified_ms<>OLD.file_modified_ms)
    AND (NEW.title<>OLD.title OR NEW.artist<>OLD.artist) BEGIN
    UPDATE history_tracks SET live_path=NULL WHERE live_path=OLD.path;
END;
CREATE TRIGGER history_move AFTER UPDATE OF path ON library_tracks WHEN NEW.path<>OLD.path BEGIN
    UPDATE history_tracks SET live_path=NEW.path,original_path=NEW.path WHERE live_path=OLD.path;
END;
-- A reused filename alone is insufficient evidence to reconnect old plays.
CREATE TRIGGER history_reconnect AFTER INSERT ON library_tracks BEGIN
    UPDATE history_tracks SET live_path=NEW.path WHERE id=(
      SELECT id FROM history_tracks WHERE original_path=NEW.path AND live_path IS NULL
      AND file_size=NEW.file_size AND file_modified_ms=NEW.file_modified_ms
      AND title=NEW.title AND artist=NEW.artist ORDER BY id DESC LIMIT 1);
END;
CREATE VIEW history_catalog AS SELECT h.id,h.original_path,
    COALESCE(h.live_path,'nanomusic-history:'||h.id) AS path,
    h.title,h.artist,h.album,COALESCE(t.cover_path,h.cover_path) AS cover_path
    FROM history_tracks h LEFT JOIN library_tracks t ON t.path=h.live_path;

-- Legacy starts have no session ID. NULL means unobserved, not zero.
CREATE VIEW playback_sessions AS
    SELECT p.*, COALESCE(s.ms,0) AS listened_ms,
      CASE WHEN p.track_duration_ms>0 THEN MIN(1.0,1.0*COALESCE(s.ms,0)/p.track_duration_ms) END AS completion_ratio,
      CASE WHEN p.end_reason IS NOT NULL THEN p.end_reason='skip' END AS skipped
    FROM play_history p LEFT JOIN (
      SELECT session_id,SUM(end_ms-start_ms) AS ms FROM listening_segments
      WHERE session_id IS NOT NULL GROUP BY session_id
    ) s ON s.session_id=p.session_id WHERE p.session_id IS NOT NULL;

CREATE TABLE annual_archives (
    year INTEGER PRIMARY KEY, version INTEGER NOT NULL, created_ms INTEGER NOT NULL,
    start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, summary TEXT NOT NULL
);
