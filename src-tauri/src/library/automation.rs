//! Trusted main-window adapter only. External IDs are resolved before this boundary.
use super::*;
use serde_json::{json, Value};

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Edit {
    action: String,
    id: Option<i64>,
    revision: Option<i64>,
    title: Option<String>,
    description: Option<String>,
    #[serde(default)]
    paths: Vec<String>,
    before: Option<String>,
}
fn apply(db: &mut Connection, edit: Edit) -> Result<Value, String> {
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| "BUSY")?;
    if edit.paths.len() > 100
        || edit
            .title
            .as_ref()
            .is_some_and(|s| s.trim().is_empty() || s.chars().count() > 60)
        || edit
            .description
            .as_ref()
            .is_some_and(|s| s.chars().count() > 240)
    {
        return Err("INVALID_ARGUMENT".into());
    }
    let mut seen = HashSet::new();
    let mut paths = vec![];
    for p in &edit.paths {
        if !seen.insert(p) {
            continue;
        }
        if !tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM library_tracks WHERE path=?1)",
                [p],
                |r| r.get::<_, bool>(0),
            )
            .map_err(|_| "BUSY")?
        {
            return Err("NOT_FOUND".into());
        }
        paths.push(p.clone());
    }
    let title = edit.title.as_deref().map(str::trim);
    let description = edit.description.as_deref().map(str::trim);
    let id = if edit.action == "create_playlist" {
        tx.execute(
            "INSERT INTO library_playlists(title,description,created_at_ms) VALUES(?1,?2,?3)",
            params![
                title.ok_or("INVALID_ARGUMENT")?,
                description.unwrap_or(""),
                now_ms()
            ],
        )
        .map_err(|_| "BUSY")?;
        tx.last_insert_rowid()
    } else {
        let id = edit.id.ok_or("INVALID_ARGUMENT")?;
        check_playlist_revision(&tx, id, edit.revision.ok_or("INVALID_ARGUMENT")?)?;
        id
    };
    let mut rows=tx.prepare("SELECT track_path FROM library_playlist_tracks WHERE playlist_id=?1 ORDER BY position,track_path").map_err(|_|"BUSY")?;
    let original = rows
        .query_map([id], |r| r.get::<_, String>(0))
        .map_err(|_| "BUSY")?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "BUSY")?;
    drop(rows);
    let mut members = original.clone();
    let mut changed = 0;
    match edit.action.as_str() {
        "create_playlist" | "add_to_playlist" => {
            for p in paths {
                if !members.contains(&p) {
                    members.push(p)
                }
            }
            changed = members.len() - original.len();
        }
        "remove_from_playlist" => {
            members.retain(|p| !seen.contains(p));
            changed = original.len() - members.len();
        }
        "move_playlist_track" => {
            let p = paths.first().ok_or("INVALID_ARGUMENT")?;
            if !members.contains(p) {
                return Err("NOT_FOUND".into());
            }
            if edit.before.as_ref() != Some(p) {
                members.retain(|item| item != p);
                let pos = if let Some(before) = edit.before {
                    members
                        .iter()
                        .position(|other| other == &before)
                        .ok_or("NOT_FOUND")?
                } else {
                    members.len()
                };
                members.insert(pos, p.clone());
                changed = usize::from(members != original);
            }
        }
        "update_playlist" => {
            changed=tx.execute("UPDATE library_playlists SET title=COALESCE(?1,title),description=COALESCE(?2,description) WHERE id=?3 AND (title IS NOT COALESCE(?1,title) OR description IS NOT COALESCE(?2,description))",params![title,description,id]).map_err(|_|"BUSY")?;
        }
        "delete_playlist" => {
            tx.execute(
                "DELETE FROM library_playlist_tracks WHERE playlist_id=?1",
                [id],
            )
            .map_err(|_| "BUSY")?;
            tx.execute("DELETE FROM library_playlists WHERE id=?1", [id])
                .map_err(|_| "BUSY")?;
            tx.commit().map_err(|_| "BUSY")?;
            return Ok(json!({"id":id,"changed":1,"count":0}));
        }
        _ => return Err("INVALID_ARGUMENT".into()),
    }
    if members != original {
        tx.execute(
            "DELETE FROM library_playlist_tracks WHERE playlist_id=?1",
            [id],
        )
        .map_err(|_| "BUSY")?;
        let mut insert=tx.prepare("INSERT INTO library_playlist_tracks(playlist_id,track_path,position) VALUES(?1,?2,?3)").map_err(|_|"BUSY")?;
        for (i, p) in members.iter().enumerate() {
            insert
                .execute(params![id, p, i as i64])
                .map_err(|_| "BUSY")?;
        }
    }
    let revision: i64 = tx
        .query_row(
            "SELECT COALESCE((SELECT revision FROM playlist_versions WHERE id=?1),0)",
            [id],
            |row| row.get(0),
        )
        .map_err(|_| "BUSY")?;
    tx.commit().map_err(|_| "BUSY")?;
    Ok(
        json!({"id":id,"revision":revision,"count":members.len(),"changed":changed,"skipped":edit.paths.len().saturating_sub(changed)}),
    )
}

#[tauri::command]
pub async fn automation_playlist(
    app: AppHandle,
    webview: tauri::Webview,
    edit: Edit,
) -> Result<Value, String> {
    if webview.label() != "main" {
        return Err("DENIED".into());
    }
    tauri::async_runtime::spawn_blocking(move || apply(&mut database(&app)?, edit))
        .await
        .map_err(|_| "OUTCOME_UNKNOWN")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_schema_conflicts_and_rollback() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE library_playlists(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT,description TEXT,cover_path TEXT,created_at_ms INTEGER);
 CREATE TABLE library_tracks(path TEXT PRIMARY KEY);
 CREATE TABLE library_playlist_tracks(playlist_id INTEGER,track_path TEXT,position INTEGER,PRIMARY KEY(playlist_id,track_path));
 INSERT INTO library_tracks VALUES ('a'),('b');
 INSERT INTO library_playlists VALUES(1,'one','test','keep',0);").unwrap();
        db.execute_batch(include_str!("playlist_versions.sql"))
            .unwrap();
        let edit = |rev: i64, paths: &[&str]| Edit {
            action: "add_to_playlist".into(),
            id: Some(1),
            revision: Some(rev),
            paths: paths.iter().map(|p| p.to_string()).collect(),
            ..Default::default()
        };
        let first = apply(&mut db, edit(0, &["a", "a"])).unwrap();
        assert_eq!(first["skipped"], 1);
        assert_eq!(
            apply(&mut db, edit(0, &["b"])).unwrap_err(),
            "REVISION_CONFLICT"
        );
        let v = first["revision"].as_i64().unwrap();
        assert!(apply(&mut db, edit(v, &["b", "missing"])).is_err());
        assert_eq!(apply(&mut db, edit(v, &["a"])).unwrap()["count"], 1);
        db.execute("UPDATE library_playlists SET title='two' WHERE id=1", [])
            .unwrap();
        assert!(check_playlist_revision(&db, 1, v).is_err());
        db.execute_batch(include_str!("playlist_versions.sql"))
            .unwrap();
    }
}
