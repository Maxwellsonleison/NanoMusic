use super::{harbor_archive, local_repo, Temp};
use crate::extensions::repository::{restore_playback_copy, Repository};
use rusqlite::Connection;
use serde_json::{json, Value};

fn read_state(db: &Connection) -> Value {
    let raw: String = db
        .query_row("SELECT body FROM state", [], |r| r.get(0))
        .unwrap();
    serde_json::from_str(&raw).unwrap()
}

// The same frozen database records feed the native restart rehearsal. Never
// import a retired package or add a writable mode to the application.
pub(super) fn seed(path: &std::path::Path) -> Value {
    drop(Repository::open(path).unwrap());
    let mut db = Connection::open(path).unwrap();
    let tx = db.transaction().unwrap();
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../tests/extensions/archived-reports.json"
    )).unwrap();
    let mut state = read_state(&tx);
    assert!(state["packages"].as_array().unwrap().is_empty());
    state["packages"] = json!([fixture["entry"]]);
    state["desired"] = fixture["desired"].clone();
    for report in fixture["reports"].as_array().unwrap() {
        let digest = report["digest"].as_str().unwrap();
        tx.execute("INSERT INTO versions VALUES(?1, ?2)", rusqlite::params![digest, report.to_string()]).unwrap();
        for file in report["files"].as_array().unwrap() {
            tx.execute("INSERT INTO files VALUES(?1, ?2, ?3)", rusqlite::params![
                digest, file["path"].as_str().unwrap(), file["text"].as_str().unwrap().as_bytes()
            ]).unwrap();
        }
    }
    tx.execute("UPDATE state SET body=?1", [state.to_string()]).unwrap();
    tx.commit().unwrap();
    state
}

#[test]
fn playback_archive_is_atomic_idempotent_and_restores_only_into_a_safe_copy() {
    let temp = Temp::new();
    let path = temp.0.join("repo/state.sqlite");
    let output = temp.0.join("restored.sqlite");
    let before = seed(&path);
    let entry = &before["packages"][0];
    let id = entry["id"].as_str().unwrap().to_string();
    let old = entry["previous"].as_str().unwrap().to_string();
    let current = entry["current"].as_str().unwrap().to_string();
    let candidate = entry["candidate"].as_str().unwrap().to_string();
    let selected = before["desired"].clone();
    let db = Connection::open(&path).unwrap();
    db.execute_batch("CREATE TRIGGER reject_archive BEFORE UPDATE ON state BEGIN SELECT RAISE(ABORT, 'disk full'); END;").unwrap();
    assert!(Repository::open(&path).is_err());
    assert_eq!(read_state(&db), before);
    assert!(!db.table_exists(None, "playback_archive").unwrap());
    db.execute_batch("DROP TRIGGER reject_archive").unwrap();
    let mut repo = Repository::open(&path).unwrap();
    let snapshot = repo.snapshot();
    for (digest, format) in [(&old, 1), (&current, 2), (&candidate, 2)] {
        assert_eq!(
            snapshot["reports"][digest],
            json!({"digest":digest,"files":[],"archivedFormat":format})
        );
    }
    let p = &snapshot["state"]["packages"][0];
    assert_eq!(p["enabled"], false);
    assert_eq!(p["versions"].as_array().unwrap().len(), 3);
    assert!(p["versions"]
        .as_array()
        .unwrap()
        .iter()
        .all(|v| v["settings"] == json!({}) && v["grants"] == json!([])));
    assert_eq!(repo.state.desired["enabled"], selected["enabled"]);
    for key in ["effect", "lyrics", "skin", "preset"] {
        assert!(repo.state.desired[key].is_null());
    }
    let rev = repo.state.revision;
    assert_eq!(rev, before["revision"].as_u64().unwrap() + 1);
    assert!(repo.toggle(rev, &id, true).is_err());
    assert!(repo.toggle(rev, &id, false).is_err());
    assert!(repo.remove_with_settings(rev, &id, true).is_err());
    let mut manual = selected.clone();
    manual["preset"] = Value::Null;
    assert!(repo.select(rev, manual).is_err());
    assert_eq!(repo.state.revision, rev);
    drop(repo);
    let backup: String = db
        .query_row("SELECT body FROM playback_archive", [], |r| r.get(0))
        .unwrap();
    assert!(backup.contains("#123456") && !backup.contains("grants"));
    let state = read_state(&db);
    assert_eq!(
        Repository::open(&path).unwrap().state.revision,
        rev
    );
    assert_eq!(read_state(&db), state);
    assert!(restore_playback_copy(&path, &path).is_err());
    db.execute("UPDATE playback_archive SET body='{}'", [])
        .unwrap();
    assert!(restore_playback_copy(&path, &output).is_err());
    assert!(!output.exists());
    db.execute("UPDATE playback_archive SET body=?1", [backup])
        .unwrap();
    for conflict in [
        "UPDATE state SET body=json_set(body,'$.packages[0].versions[0].digest','other')",
        "UPDATE state SET body=json_set(body,'$.desired.skin',json_object('packageId','dev.new','kind','skin','id','harbor'))",
    ] {
        db.execute(conflict, []).unwrap();
        assert!(restore_playback_copy(&path, &output).is_err());
        assert!(!output.exists());
        db.execute("UPDATE state SET body=?1", [state.to_string()]).unwrap();
    }
    db.execute(
        "UPDATE state SET body=json_set(body,'$.packages[0].versions[0].settings',json('{}'))",
        [],
    )
    .unwrap();
    let source = read_state(&db);
    restore_playback_copy(&path, &output).unwrap();
    assert!(restore_playback_copy(&path, &output).is_err());
    assert_eq!(read_state(&db), source);
    let recovered = read_state(&Connection::open(&output).unwrap());
    assert_eq!(recovered["safeMode"], true);
    assert_eq!(recovered["desired"], selected);
    let restored = &recovered["packages"][0];
    assert_eq!(restored["enabled"], false);
    for key in ["previous", "current", "candidate"] {
        assert_eq!(restored[key], entry[key]);
    }
    for (v, saved) in restored["versions"].as_array().unwrap().iter()
        .zip(entry["versions"].as_array().unwrap()) {
        assert_eq!(v["settings"], saved["settings"]);
        assert_eq!(v["grants"], json!([]));
    }
    // An ordinary app rearchives the offline rollback copy on first open.
    let reopened = Repository::open(&output).unwrap();
    assert!(reopened.state.safe_mode && reopened.state.desired["skin"].is_null());
    db.execute(
        "UPDATE files SET body=zeroblob(length(body)) WHERE digest=?1 AND path='skin.json'",
        [&current],
    )
    .unwrap();
    let corrupt = temp.0.join("damaged.sqlite");
    assert!(restore_playback_copy(&path, &corrupt).is_err());
    assert!(!corrupt.exists());
    let mut repo = Repository::open(&path).unwrap();
    assert!(repo.toggle(rev, &id, true).is_err());
    repo.remove(rev, &id).unwrap();
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM playback_archive", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn playback_archive_preserves_interface_theme_and_interrupted_recovery() {
    let temp = Temp::new();
    let path = temp.0.join("repo/state.sqlite");
    seed(&path);
    let mut repo = local_repo(&temp);
    let manifest: Value = serde_json::from_str(include_str!(
        "../../../../examples/plugins/harbor/manifest.json"
    ))
    .unwrap();
    let id = manifest["id"].as_str().unwrap();
    let theme = install_local_plugin(&mut repo, &harbor_archive(&temp, &manifest));
    repo.toggle(repo.state.revision, id, true).unwrap();
    let mut selection = repo.state.desired.clone();
    selection["skin"] = json!({"kind":"skin","packageId":id,"id":"harbor"});
    repo.select(repo.state.revision, selection.clone()).unwrap();
    let original: Value = serde_json::from_str(include_str!("../../../../tests/extensions/archived-reports.json")).unwrap();
    for key in ["effect", "lyrics"] {
        selection[key] = original["desired"][key].clone();
    }
    repo.state.desired = selection.clone();
    // A failed shutdown must preserve an existing historical marker.
    repo.state.recovery = Some(json!({"phase": "active"}));
    let db = Connection::open(&path).unwrap();
    db.execute("UPDATE state SET body=?1 WHERE id=1", [serde_json::to_string(&repo.state).unwrap()]).unwrap();
    db.execute_batch("CREATE TRIGGER reject_shutdown BEFORE UPDATE ON state
        BEGIN SELECT RAISE(ABORT, 'disk full'); END;").unwrap();
    assert!(repo.shutdown().is_err());
    assert!(read_state(&db)["recovery"].is_object());
    drop(repo);
    assert!(Repository::open(&path).is_err());
    assert!(read_state(&db)["recovery"].is_object());
    assert_eq!(read_state(&db)["desired"], selection);
    db.execute_batch("DROP TRIGGER reject_shutdown").unwrap();
    drop(db);
    let mut repo = Repository::open(&path).unwrap();
    assert!(repo.state.safe_mode);
    assert!(repo.state.recovery.is_none());
    assert_eq!(repo.state.desired["skin"], selection["skin"]);
    assert!(repo.state.desired["lyrics"].is_null());
    assert!(repo.state.desired["effect"].is_null());
    assert!(repo.snapshot()["runtime"].get("instances").is_none());
    repo.safe(repo.state.revision, false).unwrap();
    assert!(repo.snapshot()["reports"][&theme]["plugin"].is_object());
    let mut cleared = repo.state.desired.clone();
    cleared["skin"] = Value::Null;
    repo.select(repo.state.revision, cleared).unwrap();
    selection["effect"] = Value::Null;
    selection["lyrics"] = Value::Null;
    repo.select(repo.state.revision, selection).unwrap();
}

fn install_local_plugin(repo: &mut Repository, archive: &std::path::Path) -> String {
    let stage = repo.inspect(archive).unwrap();
    repo.install(repo.state.revision, stage["ticket"].as_str().unwrap())
        .unwrap();
    stage["report"]["digest"].as_str().unwrap().into()
}

#[test]
fn playback_archive_never_rewrites_future_selections_or_loads_damaged_reports() {
    let temp = Temp::new();
    let path = temp.0.join("repo/state.sqlite");
    let original = seed(&path);
    let digest = original["packages"][0]["current"].as_str().unwrap();
    let id = original["packages"][0]["id"].as_str().unwrap();
    let db = Connection::open(&path).unwrap();
    let future = json!({"schemaVersion":99,"effect":{"packageId":id},"private":"retain"});
    db.execute(
        "UPDATE state SET body=json_set(body,'$.desired',json(?1))",
        [future.to_string()],
    )
    .unwrap();
    db.execute("UPDATE versions SET report='corrupt'", [])
        .unwrap();
    let mut repo = Repository::open(&path).unwrap();
    assert_eq!(repo.snapshot()["reports"][digest]["archivedFormat"], 2);
    assert_eq!(repo.state.desired, future);
    repo.remove(repo.state.revision, id).unwrap();
    assert_eq!(repo.state.desired, future);
}

#[test]
fn generic_interruption_markers_enter_safe_mode_once_without_reviving_sessions() {
    for field in ["journal", "recovery"] {
        let temp = Temp::new();
        let path = temp.0.join("repo/state.sqlite");
        drop(local_repo(&temp));
        let db = Connection::open(&path).unwrap();
        let mut state = read_state(&db);
        state[field] = json!({"phase":"active","instances":[{"foreign":true}]});
        db.execute("UPDATE state SET body=?1", [state.to_string()])
            .unwrap();
        let mut repo = Repository::open(&path).unwrap();
        assert!(repo.state.safe_mode);
        assert!(repo.state.recovery.is_none() && repo.state.journal.is_none());
        assert!(repo.snapshot()["runtime"].get("instances").is_none());
        assert!(repo.snapshot()["runtime"].get("playbackEpochs").is_none());
        repo.safe(repo.state.revision, false).unwrap();
        assert!(repo.snapshot()["runtime"].get("playbackEpochs").is_none());
        drop(repo);
        assert!(!Repository::open(&path).unwrap().state.safe_mode);
    }
}

#[test]
fn archive_reasserts_read_only_state_without_replacing_the_first_backup() {
    let temp = Temp::new();
    let path = temp.0.join("repo/state.sqlite");
    let original = seed(&path);
    drop(Repository::open(&path).unwrap());
    let db = Connection::open(&path).unwrap();
    let backup = || -> String {
        db.query_row("SELECT body FROM playback_archive", [], |row| row.get(0))
            .unwrap()
    };
    let first = backup();
    let mut stale = original.clone();
    stale["packages"][0]["versions"][0]["settings"] = json!({"changed":true});
    db.execute("UPDATE state SET body=?1", [stale.to_string()])
        .unwrap();
    let repo = Repository::open(&path).unwrap();
    assert!(!repo.state.packages[0].enabled);
    assert!(repo.state.packages[0].versions[0].grants.is_empty());
    assert!(repo.state.desired["effect"].is_null());
    assert!(repo.state.desired["lyrics"].is_null());
    assert_eq!(backup(), first);
    drop(repo);
    let output = temp.0.join("copy.sqlite");
    restore_playback_copy(&path, &output).unwrap();
    let copy = read_state(&Connection::open(output).unwrap());
    assert_eq!(copy["desired"], original["desired"]);
    assert_eq!(
        copy["packages"][0]["versions"][0]["settings"],
        original["packages"][0]["versions"][0]["settings"]
    );
}

#[test]
fn cached_archive_labels_never_authorize_restore_or_block_removal() {
    let temp = Temp::new();
    let path = temp.0.join("repo/state.sqlite");
    let original = seed(&path);
    let digest = original["packages"][0]["current"].as_str().unwrap();
    let id = original["packages"][0]["id"].as_str().unwrap();
    let repo = Repository::open(&path).unwrap();
    let db = Connection::open(&path).unwrap();
    db.execute("UPDATE files SET body=x'00' WHERE path='manifest.json'", [])
        .unwrap();
    assert_eq!(repo.snapshot()["reports"][digest]["archivedFormat"], 2);
    let output = temp.0.join("invalid.sqlite");
    assert!(restore_playback_copy(&path, &output).is_err());
    assert!(!output.exists());
    drop(repo);
    let mut repo = Repository::open(&path).unwrap();
    assert!(repo.snapshot()["reports"][digest].is_null());
    repo.remove(repo.state.revision, id).unwrap();
    assert!(repo.state.packages.is_empty());
}

#[test]
fn removing_interface_theme_preserves_unknown_or_damaged_choices() {
    for schema in [1, 2, 99] {
        let temp = Temp::new();
        let manifest: Value = serde_json::from_str(include_str!(
            "../../../../examples/plugins/harbor/manifest.json"
        ))
        .unwrap();
        let mut repo = local_repo(&temp);
        let id = manifest["id"].as_str().unwrap();
        install_local_plugin(&mut repo, &harbor_archive(&temp, &manifest));
        let choice =
            json!({"schemaVersion":schema, "skin":{"packageId":id,"id":"harbor"}, "preserve":true});
        repo.state.desired = choice.clone();
        repo.remove(repo.state.revision, id).unwrap();
        assert_eq!(repo.state.desired, choice);
    }
}
