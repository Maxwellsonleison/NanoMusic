use super::{
    approve, changed_example, example, harbor_archive, install_local, local_repo, select_playback,
    Temp,
};
use crate::extensions::repository::{restore_playback_copy, PlaybackSlot, Repository};
use rusqlite::Connection;
use serde_json::{json, Value};

fn read_state(db: &Connection) -> Value {
    let raw: String = db
        .query_row("SELECT body FROM state", [], |r| r.get(0))
        .unwrap();
    serde_json::from_str(&raw).unwrap()
}

#[test]
fn playback_archive_is_atomic_idempotent_and_restores_only_into_a_safe_copy() {
    let temp = Temp::new();
    let path = temp.0.join("repo/state.sqlite");
    let output = temp.0.join("restored.sqlite");
    let mut repo = local_repo(&temp);
    let old = install_local(&mut repo, &changed_example(&temp, "1.0.0"));
    approve(&mut repo, &old);
    let current = install_local(&mut repo, &changed_example(&temp, "2.0.0"));
    approve(&mut repo, &current);
    let id = repo.state.packages[0].id.clone();
    repo.configure(
        repo.state.revision,
        &id,
        &current,
        vec!["settings.own".into(), "lyrics.current".into()],
        json!({"accent":"#123456"}),
    )
    .unwrap();
    repo.preset(repo.state.revision, &id, &current, "default")
        .unwrap();
    let candidate = install_local(&mut repo, &changed_example(&temp, "3.0.0"));
    let mut selected = repo.state.desired.clone();
    selected["enabled"]["effect"] = json!(false);
    repo.select(repo.state.revision, selected.clone()).unwrap();
    let before = serde_json::to_value(&repo.state).unwrap();
    drop(repo);

    let db = Connection::open(&path).unwrap();
    db.execute_batch("CREATE TRIGGER reject_archive BEFORE UPDATE ON state BEGIN SELECT RAISE(ABORT, 'disk full'); END;").unwrap();
    assert!(Repository::open_mode(&path, true).is_err());
    assert_eq!(read_state(&db), before);
    assert!(!db.table_exists(None, "playback_archive").unwrap());
    db.execute_batch("DROP TRIGGER reject_archive").unwrap();
    let mut repo = Repository::open_mode(&path, true).unwrap();
    let snapshot = repo.snapshot();
    for digest in [&old, &current, &candidate] {
        assert_eq!(
            snapshot["reports"][digest],
            json!({"digest":digest,"files":[],"archivedFormat":2})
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
    assert!(repo
        .configure(rev, &id, &current, vec![], json!({}))
        .is_err());
    assert!(repo.activate(rev, &id, &current, json!({})).is_err());
    assert!(repo.preset(rev, &id, &current, "default").is_err());
    assert!(repo
        .open_playback(rev, &id, &current, PlaybackSlot::Lyrics)
        .is_err());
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
        Repository::open_mode(&path, true).unwrap().state.revision,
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
    let recovered = Repository::open_mode(&output, false).unwrap();
    assert!(recovered.state.safe_mode);
    assert_eq!(recovered.state.desired, selected);
    let restored = &recovered.state.packages[0];
    assert!(!restored.enabled);
    assert_eq!(restored.previous.as_ref(), Some(&old));
    assert_eq!(restored.candidate.as_ref(), Some(&candidate));
    assert_eq!(restored.current.as_ref(), Some(&current));
    for (v, saved) in restored
        .versions
        .iter()
        .zip(before["packages"][0]["versions"].as_array().unwrap())
    {
        assert_eq!(v.settings, saved["settings"]);
        assert!(v.grants.is_empty());
    }
    db.execute(
        "UPDATE files SET body=zeroblob(length(body)) WHERE digest=?1 AND path='skin.json'",
        [&current],
    )
    .unwrap();
    let corrupt = temp.0.join("damaged.sqlite");
    assert!(restore_playback_copy(&path, &corrupt).is_err());
    assert!(!corrupt.exists());
    let mut repo = Repository::open_mode(&path, false).unwrap();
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
    let mut repo = local_repo(&temp);
    let digest = install_local(&mut repo, &example("coexistence-minimal"));
    approve(&mut repo, &digest);
    let old = repo.state.packages[0].id.clone();
    select_playback(&mut repo, &old);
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
    let opened = repo.open_playback(repo.state.revision, &old, &digest, PlaybackSlot::Effect)
        .unwrap();
    let token = opened["instance"].as_str().unwrap();
    let db = Connection::open(&path).unwrap();
    db.execute_batch("CREATE TRIGGER reject_shutdown BEFORE UPDATE ON state
        BEGIN SELECT RAISE(ABORT, 'disk full'); END;").unwrap();
    assert!(repo.shutdown().is_err());
    assert!(read_state(&db)["recovery"].is_object());
    drop(repo);
    assert!(Repository::open_mode(&path, true).is_err());
    assert!(read_state(&db)["recovery"].is_object());
    assert_eq!(read_state(&db)["desired"], selection);
    db.execute_batch("DROP TRIGGER reject_shutdown").unwrap();
    drop(db);
    let mut repo = Repository::open_mode(&path, true).unwrap();
    assert!(repo.state.safe_mode);
    assert!(repo.state.recovery.is_none());
    assert!(repo.playback_result(token, crate::extensions::repository::PlaybackOutcome::Failed, false).is_err());
    assert_eq!(repo.state.desired["skin"], selection["skin"]);
    assert!(repo.state.desired["lyrics"].is_null());
    assert!(repo.state.desired["effect"].is_null());
    assert_eq!(repo.snapshot()["runtime"]["instances"], 0);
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
    let mut repo = local_repo(&temp);
    let digest = install_local(&mut repo, &example("coexistence-minimal"));
    let id = repo.state.packages[0].id.clone();
    drop(repo);
    let db = Connection::open(&path).unwrap();
    let future = json!({"schemaVersion":99,"effect":{"packageId":id},"private":"retain"});
    db.execute(
        "UPDATE state SET body=json_set(body,'$.desired',json(?1))",
        [future.to_string()],
    )
    .unwrap();
    db.execute("UPDATE versions SET report='corrupt'", [])
        .unwrap();
    let mut repo = Repository::open_mode(&path, true).unwrap();
    assert_eq!(repo.snapshot()["reports"][&digest]["archivedFormat"], 2);
    assert_eq!(repo.state.desired, future);
    repo.remove(repo.state.revision, &id).unwrap();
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
        assert_eq!(repo.snapshot()["runtime"]["instances"], 0);
        assert_eq!(repo.snapshot()["runtime"]["playbackEpochs"], json!({}));
        repo.safe(repo.state.revision, false).unwrap();
        assert_eq!(repo.snapshot()["runtime"]["playbackEpochs"], json!({}));
        drop(repo);
        assert!(!Repository::open(&path).unwrap().state.safe_mode);
    }
}

#[test]
fn archive_reasserts_read_only_state_without_replacing_the_first_backup() {
    let temp = Temp::new();
    let path = temp.0.join("repo/state.sqlite");
    let mut repo = local_repo(&temp);
    let digest = install_local(&mut repo, &example("coexistence-minimal"));
    approve(&mut repo, &digest);
    let id = repo.state.packages[0].id.clone();
    select_playback(&mut repo, &id);
    let original = serde_json::to_value(&repo.state).unwrap();
    drop(repo);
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
    let mut repo = local_repo(&temp);
    let digest = install_local(&mut repo, &example("coexistence-minimal"));
    let id = repo.state.packages[0].id.clone();
    drop(repo);
    let repo = Repository::open(&path).unwrap();
    let db = Connection::open(&path).unwrap();
    db.execute("UPDATE files SET body=x'00' WHERE path='manifest.json'", [])
        .unwrap();
    assert_eq!(repo.snapshot()["reports"][&digest]["archivedFormat"], 2);
    let output = temp.0.join("invalid.sqlite");
    assert!(restore_playback_copy(&path, &output).is_err());
    assert!(!output.exists());
    drop(repo);
    let mut repo = Repository::open(&path).unwrap();
    assert!(repo.snapshot()["reports"][&digest].is_null());
    repo.remove(repo.state.revision, &id).unwrap();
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
