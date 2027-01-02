-- Existing playlists start at revision zero. Keep the original tables readable by older clients.
CREATE TABLE IF NOT EXISTS playlist_versions (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS playlist_meta_version AFTER UPDATE ON library_playlists
WHEN OLD.title IS NOT NEW.title OR OLD.description IS NOT NEW.description OR OLD.cover_path IS NOT NEW.cover_path
BEGIN
  INSERT INTO playlist_versions VALUES(NEW.id, 1) ON CONFLICT(id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER IF NOT EXISTS playlist_drop_version AFTER DELETE ON library_playlists
BEGIN DELETE FROM playlist_versions WHERE id=OLD.id; END;
CREATE TRIGGER IF NOT EXISTS playlist_members_insert AFTER INSERT ON library_playlist_tracks
BEGIN
  INSERT INTO playlist_versions VALUES(NEW.playlist_id, 1) ON CONFLICT(id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER IF NOT EXISTS playlist_members_delete AFTER DELETE ON library_playlist_tracks
BEGIN
  INSERT INTO playlist_versions VALUES(OLD.playlist_id, 1) ON CONFLICT(id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER IF NOT EXISTS playlist_members_update AFTER UPDATE ON library_playlist_tracks
BEGIN
  INSERT INTO playlist_versions VALUES(NEW.playlist_id, 1) ON CONFLICT(id) DO UPDATE SET revision=revision+1;
END;
