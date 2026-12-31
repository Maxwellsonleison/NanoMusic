use super::{ledger::*, *};
use crate::extensions::worker::WorkerPool;
use rusqlite::Connection;
use std::{fs, io::Write, path::PathBuf, time::Instant};

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("nano-audio-{}", nonce().unwrap()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
    fn database(&self) -> Connection {
        let db = Connection::open(self.0.join("ledger.sqlite")).unwrap();
        db.pragma_update(None, "foreign_keys", "ON").unwrap();
        initialize(&db).unwrap();
        recover_interrupted_transfers(&db).unwrap();
        recover_publications(&db).unwrap();
        db
    }

    fn install_package(&self, repo: &mut Repository, files: &[(&str, &[u8])]) -> String {
        let archive = self.0.join("transfer.nmplugin");
        let mut zip = zip::ZipWriter::new(fs::File::create(&archive).unwrap());
        for (name, bytes) in files {
            zip.start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
        let staged = repo.inspect(&archive).unwrap();
        repo.install(repo.state.revision, staged["ticket"].as_str().unwrap())
            .unwrap();
        staged["report"]["digest"].as_str().unwrap().into()
    }

    fn plan(&self, count: usize) -> Confirmation {
        Confirmation {
            query_id: "query".into(),
            query_instance: "query-instance".into(),
            replacement_for: None,
            package_id: "com.example.audio".into(),
            package_digest: "digest".into(),
            package_epoch: 4,
            package_version: "1.0.0".into(),
            source_id: "audio".into(),
            source_data_version: 1,
            directory: Directory::capture(&self.0).unwrap(),
            items: (0..count)
                .map(|index| ApprovedItem {
                    media_id: format!("track-{index}"),
                    title: format!("Song {index}"),
                    artist: "Artist".into(),
                    source_data: json!({"id":index}),
                    quality: Quality {
                        id: "standard".into(),
                        label: "Standard".into(),
                        format: Format::M4a,
                    },
                    filename: None,
                })
                .collect(),
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[cfg(any(debug_assertions, feature = "plugin-updates"))]
pub(in crate::extensions::repository) fn queue_test_downloads(repo: &mut Repository, id: &str) -> String {
    let fixture = Fixture::new();
    let mut plan = fixture.plan(64);
    plan.package_id = id.to_owned();
    let mut batch = |name: &str| {
        let proof = propose(&repo.db, &plan).unwrap();
        confirm(&mut repo.db, name, &proof, |_| true).unwrap()
    };
    batch("before");
    batch("after").remove(0)
}

#[test]
fn source_locator_rejects_direct_urls_independent_of_case_and_leading_space() {
    let mut item = Item {
        media_id: "track".into(),
        title: "Track".into(),
        artist: String::new(),
        source_data: json!({"id": "track"}),
        qualities: vec![Quality {
            id: "original".into(),
            label: "Original".into(),
            format: Format::M4a,
        }],
    };
    assert!(item.validate());
    item.source_data = json!({"track": "  HTTPs://example.org/audio.m4a"});
    assert!(!item.validate());
}

#[test]
fn confirmation_consumption_and_all_tasks_share_the_transaction() {
    let fixture = Fixture::new();
    let mut db = fixture.database();
    let proof = propose(&db, &fixture.plan(2)).unwrap();
    db.execute_batch(
        "CREATE TRIGGER reject_second BEFORE INSERT ON audio_tasks WHEN NEW.position=1
         BEGIN SELECT RAISE(ABORT,'injected failure'); END;",
    )
    .unwrap();
    assert!(confirm(&mut db, "batch", &proof, |_| true).is_err());
    assert_eq!(list(&db, 0, |_| None).unwrap(), json!([]));
    db.execute_batch("DROP TRIGGER reject_second").unwrap();
    let denied = confirm(&mut db, "batch", &proof, |_| false).unwrap_err();
    assert_eq!(denied.code, "CANCELLED");
    let ids = confirm(&mut db, "batch", &proof, |plan| plan.package_epoch == 4).unwrap();
    assert_eq!(ids.len(), 2);
    assert_eq!(
        ids,
        confirm(&mut db, "batch", &proof, |_| panic!(
            "replay must not authorize again"
        ))
        .unwrap()
    );
    let other = propose(&db, &fixture.plan(1)).unwrap();
    assert_eq!(
        confirm(&mut db, "batch", &other, |_| true)
            .unwrap_err()
            .code,
        "REVISION_CONFLICT"
    );
    assert_eq!(
        confirm(&mut db, "another", &proof, |_| true)
            .unwrap_err()
            .code,
        "REVIEW_EXPIRED"
    );
    assert_eq!(list(&db, 0, |_| None).unwrap().as_array().unwrap().len(), 2);
}

#[test]
fn invalid_reviews_never_create_tasks_and_can_be_replaced() {
    let fixture = Fixture::new();
    let mut db = fixture.database();
    let target = fixture.0.join("target");
    let original = fixture.0.join("original");
    fs::create_dir(&target).unwrap();
    let mut plan = fixture.plan(1);
    plan.directory = Directory::capture(&target).unwrap();

    let expired = propose(&db, &plan).unwrap();
    db.execute("UPDATE audio_confirmations SET expires=0 WHERE proof=?1", [&expired]).unwrap();
    assert_eq!(confirm(&mut db, "expired", &expired, |_| true).unwrap_err().code, "REVIEW_EXPIRED");
    assert_eq!(list(&db, 0, |_| None).unwrap(), json!([]));

    let changed = propose(&db, &plan).unwrap();
    fs::rename(&target, &original).unwrap();
    fs::create_dir(&target).unwrap();
    assert_eq!(confirm(&mut db, "changed", &changed, |_| true).unwrap_err().code, "RESTART_REQUIRED");
    fs::remove_dir(&target).unwrap();
    fs::rename(&original, &target).unwrap();
    assert_eq!(confirm(&mut db, "changed", &changed, |_| true).unwrap_err().code, "REVIEW_EXPIRED");
    assert_eq!(list(&db, 0, |_| None).unwrap(), json!([]));

    let current = propose(&db, &plan).unwrap();
    fs::rename(&target, &original).unwrap();
    assert_eq!(confirm(&mut db, "current", &current, |_| true).unwrap_err().code, "INVALID_REFERENCE");
    fs::rename(&original, &target).unwrap();
    let ids = confirm(&mut db, "current", &current, |_| true).unwrap();
    assert_eq!(ids.len(), 1);
    assert_eq!(confirm(&mut db, "current", &current, |_| false).unwrap(), ids);
}

fn validator(etag: &str, total: u64) -> Validator {
    Validator {
        stream_key: "stable-stream".into(),
        etag: etag.into(),
        resource: "fixture".into(),
        total,
    }
}

fn paused_file(db: &Connection, id: &str) -> (PathBuf, PathBuf) {
    let current = claim(db, id).unwrap();
    begin_transfer(db, &current, &validator("\"test\"", 100)).unwrap();
    let mut writer = super::file::Writer::open(&current, 100).unwrap();
    writer.write(b"verified prefix").unwrap();
    let partial = writer.checkpoint().unwrap();
    checkpoint_bytes(db, id, current.attempt, writer.bytes, Some(&partial)).unwrap();
    drop(writer);
    pause(db, id).unwrap();
    finish_stop(db, id, current.attempt).unwrap();
    current.spec.paths().unwrap()
}

// Recreate the previous on-disk layout using real confirmed task records.
fn inline_specs(db: &Connection) {
    db.execute_batch(
        "CREATE TABLE old_tasks AS
           SELECT id,operation_id,package_id,position,spec,state,reason,attempt,downloaded,total,
                  validator,retries,refreshes,publication,partial
           FROM audio_tasks JOIN audio_task_specs USING(queue_seq) ORDER BY queue_seq;
         DROP TABLE audio_task_specs;
         DROP TABLE audio_tasks;
         ALTER TABLE old_tasks RENAME TO audio_tasks;
         CREATE INDEX audio_tasks_package_state ON audio_tasks(package_id,state);"
    ).unwrap();
}

#[test]
fn split_ledger_preserves_order_receipts_and_verified_partial_across_reopen() {
    let fixture = Fixture::new();
    let mut db = fixture.database();
    let proof = propose(&db, &fixture.plan(3)).unwrap();
    let ids = confirm(&mut db, "migration", &proof, |_| true).unwrap();
    let (path, _) = paused_file(&db, &ids[0]);
    let before = task(&db, &ids[0]).unwrap();
    inline_specs(&db);
    db.execute("UPDATE audio_tasks SET rowid=41 WHERE id=?1", [&ids[1]]).unwrap();
    initialize(&db).unwrap();
    assert_eq!(queued_heads(&db).unwrap(), vec![ids[2].clone()]);
    assert_eq!(list(&db, 0, |_| None).unwrap()[0]["id"], ids[1]);
    drop(db);

    let mut db = fixture.database();
    assert_eq!(confirm(&mut db, "migration", &proof, |_| false).unwrap(), ids);
    let restored = task(&db, &ids[0]).unwrap();
    assert_eq!(restored.state, State::Paused);
    assert_eq!(restored.reason.as_deref(), Some("USER_PAUSED"));
    assert_eq!(restored.validator, before.validator);
    assert_eq!(restored.attempt, before.attempt);
    assert_eq!(restored.downloaded, before.downloaded);
    assert_eq!(restored.partial.as_ref().unwrap().hash, before.partial.unwrap().hash);
    assert_eq!(super::file::Writer::open(&restored, 100).unwrap().bytes, before.downloaded);
    assert_eq!(fs::read(path).unwrap(), b"verified prefix");
}

#[test]
fn split_ledger_rolls_back_failed_copy_and_missing_specs_cannot_hide_tasks() {
    let fixture = Fixture::new();
    let mut db = fixture.database();
    let plan = fixture.plan(2);
    let proof = propose(&db, &plan).unwrap();
    let ids = confirm(&mut db, "rollback", &proof, |_| true).unwrap();
    inline_specs(&db);
    let spec: String = db.query_row("SELECT spec FROM audio_tasks WHERE id=?1",
        [&ids[1]], |row| row.get(0)).unwrap();
    db.execute_batch("ALTER TABLE audio_tasks DROP COLUMN partial").unwrap();
    db.execute("UPDATE audio_tasks SET spec=NULL WHERE id=?1", [&ids[1]]).unwrap();
    assert!(initialize(&db).is_err());
    assert!(db.column_exists(None, "audio_tasks", "spec").unwrap());
    assert!(!db.column_exists(None, "audio_tasks", "partial").unwrap());
    assert!(!db.table_exists(None, "audio_task_specs").unwrap());
    assert_eq!(db.execute("UPDATE audio_tasks SET spec=?1 WHERE id=?2", [&spec, &ids[1]]).unwrap(), 1);
    initialize(&db).unwrap();
    assert!(task(&db, &ids[1]).unwrap().partial.is_none());
    db.execute("DELETE FROM audio_task_specs WHERE queue_seq=(SELECT queue_seq FROM audio_tasks WHERE id=?1)", [&ids[0]]).unwrap();
    assert!(visit_unfinished(&db, &plan.package_id, |_| {}).is_err());
    assert!(list(&db, 0, |_| None).is_err());
}

#[test]
fn discard_recovers_a_staged_file_and_preserves_confirm_receipts_and_output() {
    let fixture = Fixture::new();
    let mut db = fixture.database();
    let proof = propose(&db, &fixture.plan(4)).unwrap();
    let ids = confirm(&mut db, "discard-test", &proof, |_| true).unwrap();
    assert!(prepare_discard(&db, &ids[3]).is_err()); // Queued.
    let mut files = Vec::new();
    for (index, id) in ids[..3].iter().enumerate() {
        let (part, output) = paused_file(&db, id);
        let staged = part.with_extension("discard");
        fs::write(&output, b"user-owned output").unwrap();
        assert!(prepare_discard(&db, id).unwrap().is_some());
        assert!(prepare_discard(&db, id).is_err()); // Already claimed.
        match index {
            1 => fs::rename(&part, &staged).unwrap(),
            2 => fs::remove_file(&part).unwrap(),
            _ => {}
        }
        files.push((part, staged, output));
    }
    drop(db);

    let mut db = fixture.database();
    recover_discards(&mut db).unwrap();
    let remaining: i64 = db.query_row("SELECT COUNT(*) FROM audio_task_specs", [], |r| r.get(0)).unwrap();
    assert_eq!(remaining, 1);
    for (part, staged, output) in files {
        assert!(!part.exists());
        assert!(!staged.exists());
        assert_eq!(fs::read(&output).unwrap(), b"user-owned output");
    }
    assert!(prepare_discard(&db, &ids[0]).unwrap().is_none());
    assert_eq!(list(&db, 0, |_| None).unwrap().as_array().unwrap().len(), 1);
    assert_eq!(
        confirm(&mut db, "discard-test", &proof, |_| panic!(
            "discard must retain the receipt"
        ))
        .unwrap(),
        ids
    );
}

#[test]
fn discard_preserves_changed_files_and_can_remove_only_the_record() {
    let fixture = Fixture::new();
    let mut db = fixture.database();
    let proof = propose(&db, &fixture.plan(1)).unwrap();
    let id = confirm(&mut db, "discard-conflict", &proof, |_| true)
        .unwrap()
        .remove(0);
    let (part, _) = paused_file(&db, &id);
    let staged = part.with_extension("discard");
    assert!(forget_discard(&mut db, &id).is_err());
    fs::write(&staged, b"foreign staging file").unwrap();
    let pending = prepare_discard(&db, &id).unwrap().unwrap();
    let outcome = super::file::discard_partial(&pending);
    assert_eq!(
        settle_discard(&mut db, &id, outcome).unwrap_err().code,
        "DISCARD_BLOCKED"
    );
    assert_eq!(fs::read(&staged).unwrap(), b"foreign staging file");
    fs::remove_file(&staged).unwrap();
    assert_eq!(fs::read(&part).unwrap(), b"verified prefix");

    let original = part.with_extension("original");
    fs::rename(&part, &original).unwrap();
    fs::write(&part, b"verified prefix").unwrap();
    let current = task(&db, &id).unwrap();
    assert_eq!(
        super::file::Writer::open(&current, 100).err().unwrap().code,
        "RESTART_REQUIRED",
    );
    let pending = prepare_discard(&db, &id).unwrap().unwrap();
    let outcome = super::file::discard_partial(&pending);
    assert_eq!(
        settle_discard(&mut db, &id, outcome).unwrap_err().code,
        "DISCARD_BLOCKED"
    );
    assert_eq!(fs::read(&part).unwrap(), b"verified prefix");
    fs::remove_file(&part).unwrap();
    fs::rename(original, &part).unwrap();

    // Modify the bytes without replacing the inode. Identity alone is insufficient.
    fs::write(&part, b"changed payload").unwrap();
    let pending = prepare_discard(&db, &id).unwrap().unwrap();
    let outcome = super::file::discard_partial(&pending);
    assert_eq!(
        settle_discard(&mut db, &id, outcome).unwrap_err().code,
        "DISCARD_BLOCKED"
    );
    forget_discard(&mut db, &id).unwrap();
    assert_eq!(fs::read(&part).unwrap(), b"changed payload");
    assert_eq!(list(&db, 0, |_| None).unwrap(), json!([]));
}

#[test]
fn temporary_media_failure_can_resume_after_restart_and_publish_once() {
    let fixture = Fixture::new();
    let mut db = fixture.database();
    let proof = propose(&db, &fixture.plan(1)).unwrap();
    let id = confirm(&mut db, "temporary", &proof, |_| true).unwrap().remove(0);
    let first = claim(&db, &id).unwrap();
    let (part, output) = first.spec.paths().unwrap();
    for _ in 0..limits().download_retries {
        consume_retry(&db, &first).unwrap();
        clear_retry_wait(&db, &first).unwrap();
    }
    assert!(consume_retry(&db, &first).is_err());
    fail(&db, &id, first.attempt, "MEDIA_TEMPORARY").unwrap();
    drop(db);

    let db = fixture.database();
    let paused = task(&db, &id).unwrap();
    assert_eq!(paused.state, State::Paused);
    assert_eq!(paused.reason.as_deref(), Some("MEDIA_TEMPORARY"));
    assert_eq!(paused.downloaded, 0);
    assert!(!part.exists() && !output.exists());
    continue_task(&db, &id).unwrap();
    let data = b"verified media bytes";
    let resumed = journal_verified_audio(&db, &id, data);
    assert_eq!(resumed.attempt, first.attempt + 1);
    assert_eq!(resumed.retries, 0);
    assert!(fail(&db, &id, first.attempt, "MEDIA_TEMPORARY").is_err());
    drop(db);

    // Restart before publication must not create a file without confirmation.
    let db = fixture.database();
    let pending = task(&db, &id).unwrap();
    assert_eq!(pending.state, State::Paused);
    assert_eq!(pending.reason.as_deref(), Some("PUBLICATION_PENDING"));
    assert!(!output.exists());
    resume_publication(&db, &id).unwrap();
    assert_eq!(task(&db, &id).unwrap().state, State::Completed);
    assert_eq!(fs::read(output).unwrap(), data);
    assert!(resume_publication(&db, &id).is_err());
    assert!(continue_task(&db, &id).is_err());
}

#[test]
fn transfer_retry_wait_is_scoped_to_the_current_attempt() {
    let fixture = Fixture::new();
    let mut db = fixture.database();
    let proof = propose(&db, &fixture.plan(1)).unwrap();
    let ids = confirm(&mut db, "retry-wait", &proof, |_| true).unwrap();
    let id = ids[0].as_str();
    let attempt = claim(&db, id).unwrap();
    consume_retry(&db, &attempt).unwrap();
    assert_eq!(task(&db, id).unwrap().reason.as_deref(), Some("MEDIA_RETRY_WAIT"));
    clear_retry_wait(&db, &attempt).unwrap();
    assert!(task(&db, id).unwrap().reason.is_none());

    consume_retry(&db, &attempt).unwrap();
    assert!(consume_retry(&db, &attempt).is_err());
    pause(&db, id).unwrap();
    assert!(clear_retry_wait(&db, &attempt).is_err());
    finish_stop(&db, id, attempt.attempt).unwrap();
    assert_eq!(task(&db, id).unwrap().reason.as_deref(), Some("USER_PAUSED"));

    continue_task(&db, id).unwrap();
    let next = claim(&db, id).unwrap();
    consume_retry(&db, &next).unwrap();
    assert!(clear_retry_wait(&db, &attempt).is_err());
    assert_eq!(task(&db, id).unwrap().reason.as_deref(), Some("MEDIA_RETRY_WAIT"));
    drop(db);

    let db = fixture.database();
    let resumed = task(&db, id).unwrap();
    assert_eq!(resumed.state, State::Paused);
    assert_eq!(resumed.reason.as_deref(), Some("APP_RESTART"));
    assert_eq!(resumed.retries, 1);
}

#[test]
fn revocation_restart_and_continue_keep_transfer_identity_and_budgets() {
    let fixture = Fixture::new();
    let mut db = fixture.database();
    let plan = fixture.plan(4);
    let proof = propose(&db, &plan).unwrap();
    let ids = confirm(&mut db, "batch", &proof, |_| true).unwrap();
    for id in &ids[..3] {
        claim(&db, id).unwrap();
    }
    assert!(claim(&db, &ids[3]).is_err());
    let current = task(&db, &ids[0]).unwrap();
    let signature = validator("\"version-one\"", 100);
    begin_transfer(&db, &current, &signature).unwrap();
    checkpoint_bytes(&db, &ids[0], current.attempt, 25, None).unwrap();
    consume_retry(&db, &current).unwrap();
    consume_refresh(&db, &current).unwrap();
    begin_transfer(&db, &task(&db, &ids[0]).unwrap(), &signature).unwrap();
    revoke(&db, &plan.package_id, "SOURCE_REVOKED").unwrap();
    assert_eq!(task(&db, &ids[0]).unwrap().state, State::Stopping);
    assert_eq!(task(&db, &ids[3]).unwrap().state, State::Paused);
    assert!(continue_task(&db, &ids[0]).is_err());
    finish_stop(&db, &ids[0], current.attempt).unwrap();
    drop(db);

    let db = fixture.database();
    assert_eq!(task(&db, &ids[1]).unwrap().state, State::Paused);
    assert_eq!(task(&db, &ids[1]).unwrap().reason.as_deref(), Some("SOURCE_REVOKED"));
    continue_task(&db, &ids[0]).unwrap();
    let current = claim(&db, &ids[0]).unwrap();
    assert_eq!(
        (current.downloaded, current.retries, current.refreshes),
        (25, 0, 1)
    );
    assert_eq!(current.validator.as_ref(), Some(&signature));
    assert_eq!(
        begin_transfer(&db, &current, &validator("\"different\"", 100))
            .unwrap_err()
            .code,
        "RESTART_REQUIRED"
    );
    begin_transfer(&db, &current, &signature).unwrap();
    pause(&db, &ids[0]).unwrap();
    assert!(finish_stop(&db, &ids[0], current.attempt - 1).is_err());
    finish_stop(&db, &ids[0], current.attempt).unwrap();
}

#[tokio::test]
#[ignore = "requires a built NanoMusic worker executable"]
async fn busy_source_batch_does_not_block_another_source() {
    use crate::extensions::{commands::RepoHandle, worker::{Invocation, Sources}};
    use std::{sync::Arc, time::Duration};

    let fixture = Fixture::new();
    let mut repo = Repository::open(&fixture.0.join("repo.sqlite")).unwrap();
    let worker = std::env::var_os("NANOMUSIC_WORKER_TEST_EXE").unwrap();
    let package = "com.example.nanomusic.audio-demo";
    let batch = fixture.plan(65);
    repo.sources.use_test_worker(WorkerPool::with_executable(worker.clone().into()));
    let mut manifest: Value = serde_json::from_slice(include_bytes!(
        "../../../../../examples/plugins/audio-demo/manifest.json"
    )).unwrap();
    for id in [batch.package_id.as_str(), package] {
        manifest["id"] = json!(id);
        let digest = fixture.install_package(&mut repo, &[
            ("manifest.json", &serde_json::to_vec(&manifest).unwrap()),
            ("icon.png", include_bytes!("../../../../../examples/plugins/audio-demo/icon.png")),
            ("LICENSE.txt", include_bytes!("../../../../../examples/plugins/audio-demo/LICENSE.txt")),
            ("source.js", include_bytes!("../../../../../examples/plugins/audio-demo/source.js")),
        ]);
        let (call, commit) = repo.prepare_source_enable(
            repo.state.revision, id, &digest,
            vec!["interactive-examples.mdn.mozilla.net".into()], vec![],
        ).unwrap().split();
        repo.finish_source_enable(commit, call.wait().await).unwrap();
    }

    let proof = propose(&repo.db, &batch).unwrap();
    let waiting = confirm(&mut repo.db, "busy-batch", &proof, |_| true).unwrap();
    let mut ready = fixture.plan(1);
    ready.package_id = package.into();
    ready.source_id = "demo".into();
    ready.items[0].media_id = "t-rex-roar".into();
    ready.items[0].source_data = json!({"id":"t-rex-roar"});
    ready.items[0].quality.id = "original".into();
    ready.items[0].quality.format = Format::Mp3;
    let proof = propose(&repo.db, &ready).unwrap();
    let ready_id = confirm(&mut repo.db, "other-source", &proof, |_| true).unwrap().remove(0);

    let pool = WorkerPool::with_executable(worker.into());
    let (spawned, _release) = pool.gate_next_spawn();
    repo.sources.use_test_worker(pool);
    let busy = repo.sources.start(Invocation {
        package_id: batch.package_id.clone(),
        package_epoch: batch.package_epoch,
        host_api_minor: 0,
        script: Arc::new(include_bytes!("../../../../../examples/plugins/audio-demo/source.js").to_vec()),
        sources: Sources { audio: true, lyrics: false },
        operation: Operation::Ready,
        input: Value::Null,
        settings: json!({}),
        network: None,
    }).unwrap();
    tokio::time::timeout(Duration::from_secs(3), spawned).await.unwrap().unwrap();

    let (mut work, pending) = repo.dispatch_audio().unwrap();
    assert!(pending);
    assert_eq!(work.len(), 1);
    assert_eq!(task(&repo.db, &ready_id).unwrap().state, State::Preparing);
    assert!(waiting.iter().all(|id| task(&repo.db, id).unwrap().state == State::Queued));
    assert!(repo.sources.busy(&batch.package_id));
    let stop = repo.pause_audio(&ready_id).unwrap().unwrap();
    repo.sources.revoke(&batch.package_id).unwrap().wait().await.unwrap();
    assert_eq!(busy.wait().await, Err(Fault::Cancelled));

    let store = RepoHandle::new(repo);
    driver::run(store.clone(), work.pop().unwrap(), drop).await;
    stop.wait().await.unwrap();
    store.run(move |repo| {
        let task = task(&repo.db, &ready_id)?;
        assert_eq!(task.state, State::Paused);
        assert_eq!(task.reason.as_deref(), Some("USER_PAUSED"));
        Ok(())
    }).await.unwrap();
}

#[test]
fn publication_recovery_checks_the_file_and_never_overwrites_a_conflict() {
    let fixture = Fixture::new();
    let data = b"verified media bytes";
    let mut ids = Vec::new();
    for index in 0..6 {
        let mut db = fixture.database();
        let proof = propose(&db, &fixture.plan(1)).unwrap();
        let id = confirm(&mut db, &format!("batch-{index}"), &proof, |_| true).unwrap().remove(0);
        let current = journal_verified_audio(&db, &id, data);
        let (part, output) = current.spec.paths().unwrap();
        match index {
            0 => {
                publish_file(&current, || false).unwrap(); // crash after publication
            }
            1 => {
                fs::write(&output, data).unwrap(); // matching bytes in a user's file
                assert!(publish(&db, &current).is_err());
                assert_eq!(fs::read(output).unwrap(), data);
                assert_eq!(fs::read(part).unwrap(), data);
            }
            2 => {} // crash before publication
            3 => {
                fs::rename(&part, part.with_extension("saved")).unwrap();
                fs::write(&part, data).unwrap(); // matching bytes in a replaced temporary file
                assert!(publish_file(&current, || false).is_err());
            }
            4 => {
                publish_file(&current, || false).unwrap();
                fs::remove_file(part).unwrap(); // crash after cleanup, before the ledger commit
            }
            5 => {
                publish_file(&current, || false).unwrap();
                db.execute("UPDATE audio_tasks SET partial=NULL WHERE id=?1", [&id]).unwrap();
            }
            _ => unreachable!(),
        }
        ids.push(id);
    }
    let db = fixture.database();
    assert_eq!(task(&db, &ids[0]).unwrap().state, State::Completed);
    assert_eq!(task(&db, &ids[1]).unwrap().state, State::Attention);
    assert_eq!(task(&db, &ids[2]).unwrap().state, State::Paused);
    assert_eq!(task(&db, &ids[3]).unwrap().state, State::Attention);
    let legacy = task(&db, &ids[5]).unwrap();
    assert_eq!(legacy.state, State::Attention);
    let (part, output) = legacy.spec.paths().unwrap();
    assert_eq!(fs::read(part).unwrap(), data);
    assert_eq!(fs::read(output).unwrap(), data);
    let completed = task(&db, &ids[4]).unwrap();
    assert_eq!(completed.state, State::Completed);
    let (_, completed_path) = completed.spec.paths().unwrap();
    let artifact = completed.publication_artifact().unwrap();
    let verified = super::verify_import(&completed_path, &artifact).unwrap();
    fs::rename(&completed_path, completed_path.with_extension("saved")).unwrap();
    fs::write(&completed_path, data).unwrap();
    assert_eq!(verified.check_path().unwrap_err().code, "INTEGRITY_ERROR");
    assert_eq!(super::verify_import(&completed_path, &artifact).unwrap_err().code, "INTEGRITY_ERROR");
    let (part, output) = task(&db, &ids[2]).unwrap().spec.paths().unwrap();
    assert!(!output.exists());
    resume_publication(&db, &ids[2]).unwrap();
    assert_eq!(fs::read(output).unwrap(), data);
    assert!(!part.exists());
}

#[tokio::test]
#[ignore = "requires a built NanoMusic worker executable"]
async fn startup_quarantine_preserves_package_revocation_in_the_download_ledger() {
    let fixture = Fixture::new();
    let path = fixture.0.join("repo.sqlite");
    let mut repo = Repository::open(&path).unwrap();
    let worker = std::env::var_os("NANOMUSIC_WORKER_TEST_EXE").unwrap();
    repo.sources.use_test_worker(WorkerPool::with_executable(worker.into()));
    let mut manifest: Value = serde_json::from_slice(include_bytes!(
        "../../../../../examples/plugins/audio-demo/manifest.json"
    )).unwrap();
    let theme: Value = serde_json::from_slice(include_bytes!(
        "../../../../../examples/plugins/harbor/manifest.json"
    )).unwrap();
    manifest["contributions"].as_array_mut().unwrap().push(theme["contributions"][0].clone());
    let id = manifest["id"].as_str().unwrap();
    let digest = fixture.install_package(&mut repo, &[
        ("manifest.json", &serde_json::to_vec(&manifest).unwrap()),
        ("icon.png", include_bytes!("../../../../../examples/plugins/audio-demo/icon.png")),
        ("LICENSE.txt", include_bytes!("../../../../../examples/plugins/audio-demo/LICENSE.txt")),
        ("source.js", include_bytes!("../../../../../examples/plugins/audio-demo/source.js")),
    ]);
    let (call, commit) = repo.prepare_source_enable(
        repo.state.revision, id, &digest, vec!["interactive-examples.mdn.mozilla.net".into()], vec![],
    ).unwrap().split();
    repo.finish_source_enable(commit, call.wait().await).unwrap();
    repo.select(repo.state.revision, json!({
        "schemaVersion":2, "skin":{"packageId":id,"id":"harbor","kind":"skin"},
        "effect":null,"lyrics":null,"enabled":{"skin":true,"effect":true,"lyrics":true},"preset":null
    })).unwrap();

    let mut plan = fixture.plan(3);
    let healthy_proof = propose(&repo.db, &plan).unwrap();
    let healthy = confirm(&mut repo.db, "healthy", &healthy_proof, |_| true).unwrap().remove(0);
    plan.package_id = id.into();
    let proof = propose(&repo.db, &plan).unwrap();
    let affected = confirm(&mut repo.db, "affected", &proof, |_| true).unwrap();
    let transfer = claim(&repo.db, &affected[0]).unwrap();
    begin_transfer(&repo.db, &transfer, &validator("\"restart-fixture\"", 100)).unwrap();
    checkpoint_bytes(&repo.db, &transfer.spec.id, transfer.attempt, 25, None).unwrap();
    pause(&repo.db, &affected[2]).unwrap();
    let revision = repo.state.revision;
    let generation = repo.state.generation;
    let epoch = repo.state.packages[0].source_epoch;
    repo.db.execute(
        "UPDATE files SET body=zeroblob(length(body)) WHERE digest=?1 AND path='source.js'",
        [&digest],
    ).unwrap();
    repo.db.execute_batch(
        "CREATE TRIGGER fail_startup_state BEFORE UPDATE ON state
         BEGIN SELECT RAISE(ABORT, 'fixture startup failure'); END;",
    ).unwrap();
    drop(repo);

    assert!(Repository::open_for_app(&path).is_err());
    let db = Connection::open(&path).unwrap();
    assert_eq!(task(&db, &affected[0]).unwrap().state, State::Transferring);
    assert_eq!(task(&db, &affected[1]).unwrap().state, State::Queued);
    db.execute_batch("DROP TRIGGER fail_startup_state").unwrap();
    drop(db);

    let reopened = Repository::open_for_app(&path).unwrap();
    let entry = &reopened.state.packages[0];
    assert!(entry.quarantined && !entry.enabled);
    assert!(entry.source_epoch > epoch);
    assert_eq!(reopened.state.revision, revision + 1);
    assert_eq!(reopened.state.generation, generation);
    for task_id in &affected[..2] {
        let paused = task(&reopened.db, task_id).unwrap();
        assert_eq!(paused.state, State::Paused);
        assert_eq!(paused.reason.as_deref(), Some("SOURCE_REVOKED"));
    }
    assert_eq!(task(&reopened.db, &affected[0]).unwrap().downloaded, 25);
    assert_eq!(task(&reopened.db, &affected[2]).unwrap().reason.as_deref(), Some("USER_PAUSED"));
    assert_eq!(task(&reopened.db, &healthy).unwrap().reason.as_deref(), Some("APP_RESTART"));
}

#[tokio::test]
#[ignore = "requires a built NanoMusic worker executable"]
async fn reimport_repairs_exact_corrupt_package_without_reauthorizing_its_source() {
    let fixture = Fixture::new();
    let mut repo = Repository::open(&fixture.0.join("repo.sqlite")).unwrap();
    let worker = std::env::var_os("NANOMUSIC_WORKER_TEST_EXE").unwrap();
    repo.sources.use_test_worker(WorkerPool::with_executable(worker.into()));
    let mut manifest: Value = serde_json::from_slice(include_bytes!(
        "../../../../../examples/plugins/audio-demo/manifest.json"
    )).unwrap();
    manifest["permissions"]["required"] = json!(["network.request", "settings.own"]);
    manifest["settings"]["fields"] = json!([{
        "id":"compact","type":"boolean","label":{"en":"Compact"},"default":false,
    }]);
    let id = manifest["id"].as_str().unwrap();
    let digest = fixture.install_package(&mut repo, &[
        ("manifest.json", &serde_json::to_vec(&manifest).unwrap()),
        ("icon.png", include_bytes!("../../../../../examples/plugins/audio-demo/icon.png")),
        ("LICENSE.txt", include_bytes!("../../../../../examples/plugins/audio-demo/LICENSE.txt")),
        ("source.js", include_bytes!("../../../../../examples/plugins/audio-demo/source.js")),
    ]);
    let settings = json!({"compact":true});
    repo.configure_source(repo.state.revision, id, &digest, settings.clone()).unwrap();
    let domains = vec!["interactive-examples.mdn.mozilla.net".into()];
    let (call, commit) = repo.prepare_source_enable(
        repo.state.revision, id, &digest, domains.clone(), vec![],
    ).unwrap().split();
    repo.finish_source_enable(commit, call.wait().await).unwrap();

    let path = fixture.0.join("transfer.nmplugin");
    let revision = repo.state.revision;
    let healthy = repo.inspect(&path).unwrap();
    assert_eq!(healthy["repair"], false);
    repo.install(revision, healthy["ticket"].as_str().unwrap()).unwrap();
    assert_eq!(repo.state.revision, revision);
    assert_eq!(repo.state.packages[0].versions[0].grants, domains);
    let mut plan = fixture.plan(1);
    plan.package_id = id.into();
    let proof = propose(&repo.db, &plan).unwrap();
    let task_id = confirm(&mut repo.db, "repair-package", &proof, |_| true).unwrap().remove(0);
    let authority = repo.state.packages[0].source_epoch;
    repo.db.execute("UPDATE versions SET report='null' WHERE digest=?1", [&digest]).unwrap();
    repo.refresh_snapshot().unwrap();
    assert!(repo.state.packages[0].quarantined);

    let staged = repo.inspect(&path).unwrap();
    assert_eq!(staged["repair"], true);
    let revision = repo.state.revision;
    repo.db.execute_batch(
        "CREATE TEMP TRIGGER fail_repair BEFORE INSERT ON files WHEN NEW.path='source.js'
         BEGIN SELECT RAISE(ABORT, 'fixture repair failure'); END;",
    ).unwrap();
    assert!(repo.install(revision, staged["ticket"].as_str().unwrap()).is_err());
    assert_eq!(repo.state.revision, revision);
    assert!(repo.state.packages[0].quarantined);
    assert!(repo.snapshot()["reports"].get(&digest).is_none());
    repo.db.execute_batch("DROP TRIGGER fail_repair").unwrap();

    let staged = repo.inspect(&path).unwrap();
    let repaired = repo.install(revision, staged["ticket"].as_str().unwrap()).unwrap();
    assert!(repaired["reports"][&digest].is_object());
    let entry = &repo.state.packages[0];
    assert!(!entry.enabled && !entry.quarantined);
    assert!(entry.source_epoch > authority);
    assert!(entry.versions[0].grants.is_empty());
    assert!(entry.versions[0].media_grants.is_empty());
    assert_eq!(entry.versions[0].settings, settings);
    assert_eq!(task(&repo.db, &task_id).unwrap().state, State::Paused);
    assert_eq!(task(&repo.db, &task_id).unwrap().reason.as_deref(), Some("SOURCE_REVOKED"));
    assert!(repo.prepare_source_enable(repo.state.revision, id, &digest, vec![], vec![]).is_err());
    let (call, commit) = repo.prepare_source_enable(
        repo.state.revision, id, &digest, domains, vec![],
    ).unwrap().split();
    repo.finish_source_enable(commit, call.wait().await).unwrap();
    assert_eq!(task(&repo.db, &task_id).unwrap().state, State::Paused);
}

fn journal_verified_audio(db: &Connection, id: &str, data: &[u8]) -> Task {
    let current = claim(db, id).unwrap();
    let bytes = data.len() as u64;
    begin_transfer(db, &current, &validator("\"content\"", bytes)).unwrap();
    let mut writer = super::file::Writer::open(&current, bytes).unwrap();
    writer.write(data).unwrap();
    let partial = writer.checkpoint().unwrap();
    checkpoint_bytes(db, id, current.attempt, bytes, Some(&partial)).unwrap();
    let current = task(db, id).unwrap();
    let artifact = Publication { bytes, hash: partial.hash, file_id: Some(partial.file_id) };
    prepare_publication(db, &current, &artifact).unwrap();
    task(db, id).unwrap()
}

#[test]
#[cfg(unix)]
fn publication_stays_pending_when_the_directory_cannot_be_synced() {
    use std::os::unix::fs::PermissionsExt;

    let fixture = Fixture::new();
    let directory = fixture.0.join("downloads");
    fs::create_dir(&directory).unwrap();
    let mut plan = fixture.plan(1);
    plan.directory = Directory::capture(&directory).unwrap();
    let mut db = fixture.database();
    let proof = propose(&db, &plan).unwrap();
    let id = confirm(&mut db, "directory-sync", &proof, |_| true).unwrap().remove(0);
    let bytes = b"verified media bytes";
    let journal = journal_verified_audio(&db, &id, bytes);
    let (part, output) = journal.spec.paths().unwrap();

    // Search and write by name still work, but opening the directory to sync
    // metadata requires read permission.
    fs::set_permissions(&directory, fs::Permissions::from_mode(0o300)).unwrap();
    if fs::File::open(&directory).is_ok() {
        fs::set_permissions(&directory, fs::Permissions::from_mode(0o700)).unwrap();
        return; // A privileged runner cannot reproduce this permission failure.
    }
    let result = publish(&db, &journal);
    recover_publication(&db, &task(&db, &id).unwrap()).unwrap();
    let pending = task(&db, &id).unwrap();
    fs::set_permissions(&directory, fs::Permissions::from_mode(0o700)).unwrap();

    assert_eq!(result.unwrap_err().code, "PUBLICATION_PENDING");
    assert_eq!(pending.state, State::Paused);
    assert_eq!(pending.reason.as_deref(), Some("PUBLICATION_PENDING"));
    assert_eq!(fs::read(&part).unwrap(), bytes);
    assert_eq!(fs::read(&output).unwrap(), bytes);
    resume_publication(&db, &id).unwrap();
    assert_eq!(task(&db, &id).unwrap().state, State::Completed);
    assert_eq!(fs::read(output).unwrap(), bytes);
    assert!(!part.exists());
}

#[test]
fn download_volume_check_preserves_an_existing_review() {
    let fixture = Fixture::new();
    let mut db = fixture.database();
    let mut plan = fixture.plan(1);
    let original = propose(&db, &plan).unwrap();
    if let Some(path) = std::env::var_os("NANOMUSIC_UNSUPPORTED_PUBLICATION_TEST_DIR") {
        plan.directory = Directory::capture(Path::new(&path)).unwrap();
        let error = propose(&db, &plan).unwrap_err();
        assert_eq!(error.code, "UNSUPPORTED_DOWNLOAD_VOLUME");
        let tasks: i64 = db.query_row("SELECT COUNT(*) FROM audio_tasks", [], |row| row.get(0)).unwrap();
        assert_eq!(tasks, 0);
    }
    assert_eq!(confirm(&mut db, "review-volume", &original, |_| true).unwrap().len(), 1);
}

#[tokio::test]
async fn publication_conflicts_can_retry_or_remove_only_the_record() {
    use crate::extensions::commands::RepoHandle;

    let fixture = Fixture::new();
    let mut repo = Repository::open(&fixture.0.join("repo.sqlite")).unwrap();
    let proof = propose(&repo.db, &fixture.plan(2)).unwrap();
    let ids = confirm(&mut repo.db, "publication-conflict", &proof, |_| true).unwrap();
    let data = b"verified media";
    let user_file = b"user media";
    let conflicts = ids.iter().map(|id| {
        let journal = journal_verified_audio(&repo.db, id, data);
        let (part, output) = journal.spec.paths().unwrap();
        fs::write(&output, user_file).unwrap();
        recover_publication(&repo.db, &journal).unwrap();
        assert_eq!(task(&repo.db, id).unwrap().reason.as_deref(), Some("PUBLICATION_CONFLICT"));
        (part, output)
    }).collect::<Vec<_>>();
    assert!(repo.state.packages.is_empty());
    let store = RepoHandle::new(repo);

    let (part, output) = &conflicts[0];
    assert_eq!(
        driver::continue_task(store.clone(), ids[0].clone(), drop).await.unwrap_err().code,
        "PUBLICATION_CONFLICT",
    );
    assert_eq!(fs::read(output).unwrap(), user_file);
    assert_eq!(fs::read(part).unwrap(), data);
    let moved = output.with_extension("user-backup");
    fs::rename(output, &moved).unwrap();
    driver::continue_task(store.clone(), ids[0].clone(), drop).await.unwrap();
    assert_eq!(fs::read(output).unwrap(), data);
    assert_eq!(fs::read(moved).unwrap(), user_file);
    assert!(!part.exists());

    let (part, output) = &conflicts[1];
    // A same-byte replacement must not be reused or deleted by either action.
    fs::rename(part, part.with_extension("original-part")).unwrap();
    fs::write(part, data).unwrap();
    assert_eq!(
        driver::continue_task(store.clone(), ids[1].clone(), drop).await.unwrap_err().code,
        "INTEGRITY_ERROR",
    );
    assert!(driver::discard(store.clone(), ids[1].clone(), false).await.is_err());
    driver::discard(store.clone(), ids[1].clone(), true).await.unwrap();
    driver::discard(store.clone(), ids[1].clone(), true).await.unwrap();
    assert_eq!(fs::read(part).unwrap(), data);
    assert_eq!(fs::read(output).unwrap(), user_file);

    store.run(move |repo| {
        assert_eq!(task(&repo.db, &ids[0])?.state, State::Completed);
        assert!(task(&repo.db, &ids[1]).is_err());
        assert_eq!(
            confirm(&mut repo.db, "publication-conflict", &proof, |_| panic!("must reuse receipt"))?,
            ids,
        );
        Ok(())
    }).await.unwrap();
}

#[tokio::test]
async fn startup_recovers_audio_journals_after_host_exit_without_holding_the_repository() {
    use crate::extensions::commands::RepoHandle;
    use std::time::Duration;

    const CHILD_FIXTURE: &str = "NANOMUSIC_AUDIO_PUBLICATION_CRASH_FIXTURE";
    const DATA: &[u8] = b"verified media bytes";
    if let Some(path) = std::env::var_os(CHILD_FIXTURE) {
        let fixture = Fixture(path.into());
        let mut repo = Repository::open(&fixture.0.join("repo.sqlite")).unwrap();
        let proof = propose(&repo.db, &fixture.plan(4)).unwrap();
        let ids = confirm(&mut repo.db, "publication-crash", &proof, |_| true).unwrap();
        let (discarded, user_file) = paused_file(&repo.db, &ids[3]);
        fs::write(&user_file, b"keep user output").unwrap();
        assert!(prepare_discard(&repo.db, &ids[3]).unwrap().is_some());
        fs::rename(&discarded, discarded.with_extension("discard")).unwrap();
        for (index, id) in ids[..3].iter().enumerate() {
            let current = journal_verified_audio(&repo.db, id, DATA);
            if index == 2 {
                continue; // Full part saved, with no final link yet.
            }
            let (part, _) = publish_file(&current, || false).unwrap();
            if index == 1 {
                fs::remove_file(part).unwrap();
            }
        }
        fs::write(fixture.0.join("proof"), proof).unwrap();
        // Exit with the repository open and file operations awaiting ledger settlement.
        std::process::exit(71);
    }
    let fixture = Fixture::new();
    let module = module_path!().split_once("::").unwrap().1;
    let name = format!(
        "{module}::startup_recovers_audio_journals_after_host_exit_without_holding_the_repository"
    );
    let result = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", &name])
        .env(CHILD_FIXTURE, &fixture.0)
        .output()
        .unwrap();
    assert_eq!(
        result.status.code(),
        Some(71),
        "{}",
        String::from_utf8_lossy(&result.stdout)
    );
    let proof = fs::read_to_string(fixture.0.join("proof")).unwrap();
    let mut repo = Repository::open_for_app(&fixture.0.join("repo.sqlite")).unwrap();
    let ids = confirm(&mut repo.db, "publication-crash", &proof, |_| {
        panic!("a committed batch must return its existing receipt")
    })
    .unwrap();
    assert_eq!(ids.len(), 4);
    let discarded = task(&repo.db, &ids[3]).unwrap().spec.paths().unwrap();
    let mut recovery = repo.prepare_audio_startup_recovery().unwrap();
    assert_eq!(recovery.publications.len(), 3);
    let (started, observed) = tokio::sync::oneshot::channel();
    let (release, gate) = std::sync::mpsc::channel();
    recovery.publications[0].before_io = Some(Box::new(move || {
        started.send(()).unwrap();
        gate.recv_timeout(Duration::from_secs(8)).unwrap();
    }));
    let store = RepoHandle::new(repo);
    let running = tokio::spawn(recovery.run(store.clone(), drop));
    tokio::time::timeout(Duration::from_secs(3), observed)
        .await
        .unwrap()
        .unwrap();
    let awaiting = ids[0].clone();
    tokio::time::timeout(
        Duration::from_secs(3),
        store.clone().run(move |repo| {
            assert_eq!(task(&repo.db, &awaiting)?.state, State::Publishing);
            assert!(repo.audio_import_target(&awaiting).is_err());
            assert_eq!(repo.continue_audio(&awaiting).err().unwrap().code, "BUSY");
            Ok(repo.snapshot())
        }),
    )
    .await
    .expect("startup file verification held the repository lock")
    .unwrap();
    release.send(()).unwrap();
    running.await.unwrap();
    store
        .run(move |repo| {
            for id in &ids[..2] {
                let current = task(&repo.db, id)?;
                assert_eq!(current.state, State::Completed);
                let (part, output) = current.spec.paths()?;
                assert!(!part.exists());
                assert_eq!(fs::read(&output).unwrap(), DATA);
                let (_, artifact) = repo.audio_import_target(id)?;
                super::verify_import(&output, &artifact)?;
            }
            let pending = task(&repo.db, &ids[2])?;
            assert_eq!(pending.state, State::Paused);
            assert_eq!(pending.reason.as_deref(), Some("PUBLICATION_PENDING"));
            let (part, output) = pending.spec.paths()?;
            assert_eq!(fs::read(part).unwrap(), DATA);
            assert!(!output.exists());
            assert!(task(&repo.db, &ids[3]).is_err());
            Ok(())
        })
        .await
        .unwrap();
    assert!(!discarded.0.with_extension("discard").exists());
    assert_eq!(fs::read(discarded.1).unwrap(), b"keep user output");
}

#[tokio::test]
async fn publication_resume_releases_repository_and_waits_for_cancelled_io() {
    use crate::extensions::commands::RepoHandle;
    use std::time::Duration;

    let fixture = Fixture::new();
    let mut repo = Repository::open(&fixture.0.join("repo.sqlite")).unwrap();
    let proof = propose(&repo.db, &fixture.plan(1)).unwrap();
    let id = confirm(&mut repo.db, "publication-resume", &proof, |_| true)
        .unwrap()
        .remove(0);
    let journal = journal_verified_audio(&repo.db, &id, b"verified media bytes");
    let first_attempt = journal.attempt;
    let (_, output) = journal.spec.paths().unwrap();
    recover_publication(&repo.db, &journal).unwrap();
    let mut work = repo.continue_audio(&id).unwrap().unwrap();
    let (started, observed) = tokio::sync::oneshot::channel();
    let (release, gate) = std::sync::mpsc::channel();
    work.before_io = Some(Box::new(move || {
        started.send(()).unwrap();
        gate.recv_timeout(Duration::from_secs(5)).unwrap();
    }));
    let store = RepoHandle::new(repo);
    let running = tokio::spawn(driver::continue_publication(store.clone(), work, drop));
    tokio::time::timeout(Duration::from_secs(2), observed)
        .await
        .unwrap()
        .unwrap();
    let paused_id = id.clone();
    let stop = tokio::time::timeout(
        Duration::from_secs(2),
        store.clone().run(move |repo| {
            assert_eq!(task(&repo.db, &paused_id)?.state, State::Publishing);
            assert_eq!(
                settle_publication(&repo.db, &journal, PublicationOutcome::Complete)
                    .unwrap_err()
                    .code,
                "CANCELLED"
            );
            assert_eq!(repo.continue_audio(&paused_id).err().unwrap().code, "BUSY");
            repo.pause_audio(&paused_id)
        }),
    )
    .await
    .expect("file verification held the repository lock")
    .unwrap()
    .unwrap();
    assert!(!running.is_finished());
    assert!(!output.exists());
    release.send(()).unwrap();
    stop.wait().await.unwrap();
    assert_eq!(running.await.unwrap().unwrap_err().code, "CANCELLED");
    assert!(!output.exists());
    let observed_id = id.clone();
    store
        .clone()
        .run(move |repo| {
            let current = task(&repo.db, &observed_id)?;
            assert_eq!(current.state, State::Paused);
            assert_eq!(current.reason.as_deref(), Some("PUBLICATION_PENDING"));
            assert!(current.attempt > first_attempt);
            Ok(())
        })
        .await
        .unwrap();
    assert!(
        driver::continue_batch(store.clone(), vec![id.clone(), id.clone()], drop)
            .await
            .is_err()
    );
    let outcomes = driver::continue_batch(store, vec!["missing".into(), id.clone()], drop)
        .await
        .unwrap();
    assert_eq!(outcomes[0]["accepted"], false);
    assert_eq!(outcomes[1], json!({"id":id,"accepted":true}));
    assert_eq!(fs::read(output).unwrap(), b"verified media bytes");
}

#[test]
fn replaced_download_directory_is_not_used_for_publication_recovery() {
    let fixture = Fixture::new();
    let directory = fixture.0.join("downloads");
    let moved = fixture.0.join("original");
    fs::create_dir(&directory).unwrap();
    let mut plan = fixture.plan(1);
    plan.directory = Directory::capture(&directory).unwrap();
    let mut db = fixture.database();
    let proof = propose(&db, &plan).unwrap();
    let id = confirm(&mut db, "directory-test", &proof, |_| true).unwrap().remove(0);
    let data = b"verified media bytes";
    let current = journal_verified_audio(&db, &id, data);
    let (part, output) = current.spec.paths().unwrap();

    fs::rename(&directory, &moved).unwrap();
    assert_eq!(plan.directory.checked().unwrap_err().code, "INVALID_REFERENCE");
    recover_publication(&db, &task(&db, &id).unwrap()).unwrap();
    assert_eq!(task(&db, &id).unwrap().reason.as_deref(), Some("PUBLICATION_PENDING"));
    db.execute("UPDATE audio_tasks SET state='publishing' WHERE id=?1", [&id]).unwrap();
    fs::create_dir(&directory).unwrap();
    #[cfg(windows)]
    {
        use std::os::windows::{fs::{MetadataExt, OpenOptionsExt}, io::AsRawHandle};
        use windows_sys::Win32::{
            Foundation::FILETIME,
            Storage::FileSystem::{SetFileTime, FILE_FLAG_BACKUP_SEMANTICS, FILE_WRITE_ATTRIBUTES},
        };
        let created = fs::metadata(&moved).unwrap().creation_time();
        let timestamp = FILETIME { dwLowDateTime: created as u32, dwHighDateTime: (created >> 32) as u32 };
        let replacement = fs::OpenOptions::new()
            .access_mode(FILE_WRITE_ATTRIBUTES)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(&directory)
            .unwrap();
        // Match the old identity field while keeping a different directory handle.
        let success = unsafe {
            SetFileTime(replacement.as_raw_handle(), &timestamp, std::ptr::null(), std::ptr::null())
        };
        assert_ne!(success, 0);
        assert_eq!(fs::metadata(&directory).unwrap().creation_time(), created);
    }
    fs::write(&output, data).unwrap();
    assert_eq!(plan.directory.checked().unwrap_err().code, "RESTART_REQUIRED");
    recover_publications(&db).unwrap();
    let paused = task(&db, &id).unwrap();
    assert_eq!(paused.state, State::Paused);
    assert_eq!(paused.reason.as_deref(), Some("RESTART_REQUIRED"));
    assert_eq!(paused.downloaded, data.len() as u64);
    assert_eq!(fs::read(output).unwrap(), data);
    assert_eq!(fs::read(moved.join(part.file_name().unwrap())).unwrap(), data);
}

#[test]
#[cfg(windows)]
fn legacy_windows_directory_records_are_read_only_for_completed_media() {
    let fixture = Fixture::new();
    let mut plan = fixture.plan(1);
    let mut db = fixture.database();
    let proof = propose(&db, &plan).unwrap();
    let id = confirm(&mut db, "old-directory-test", &proof, |_| true).unwrap().remove(0);
    let mut spec = task(&db, &id).unwrap().spec;
    let (_, original) = spec.paths().unwrap();
    let mut legacy = serde_json::to_value(&plan.directory).unwrap();
    legacy["identity"] = json!("133700000000000000");
    plan.directory = serde_json::from_value(legacy).unwrap();
    spec.directory = plan.directory;
    assert!(spec.paths().is_err());
    assert_eq!(spec.completed_path().unwrap(), original);
}

#[test]
#[cfg(unix)]
fn publication_verification_refuses_symlinks_to_matching_bytes() {
    let fixture = Fixture::new();
    let file = fixture.0.join("original");
    let link = fixture.0.join("link");
    let data = b"verified media bytes";
    fs::write(&file, data).unwrap();
    std::os::unix::fs::symlink(&file, &link).unwrap();
    let artifact = Publication { bytes: data.len() as u64, hash: blake3::hash(data).to_hex().to_string(), file_id: None };
    assert!(super::verify_import(&file, &artifact).is_ok());
    assert_eq!(super::verify_import(&link, &artifact).unwrap_err().code, "INTEGRITY_ERROR");
}

#[tokio::test]
#[ignore = "requires NANOMUSIC_WORKER_TEST_EXE pointing to the built desktop binary"]
async fn package_resolve_review_and_confirm_preserve_host_authority() {
    let fixture = Fixture::new();
    let mut manifest: Value = serde_json::from_str(include_str!(
        "../../../../../examples/plugins/lrclib/manifest.json"
    ))
    .unwrap();
    manifest["id"] = json!("com.example.audio");
    manifest["permissions"]["required"] = json!(["network.request"]);
    manifest["networkDomains"] = json!(["media.example.net"]);
    manifest["contributions"] = json!([{
        "type":"source.download","id":"audio","name":{"en":"Audio"},"dataVersion":2,
        "readableDataVersions":[1],"formats":["m4a"],
    }]);
    let manifest = serde_json::to_vec(&manifest).unwrap();
    let path = fixture.0.join("fixture.nmplugin");
    let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
    let script = br#"({
        activate() { return true; },
        "download.resolve"({cursor}) {
            const make = id => ({
                mediaId: "media-" + id, title: "Track " + id, sourceData: {id},
                qualities: [{id: "normal", label: "Normal", format: "m4a"}]
            });
            return cursor ? {items: [make(1), make(2)], nextCursor: null}
                : {items: [make(1)], nextCursor: "more"};
        },
        "download.prepare"({mediaId,qualityId,format,sourceData}) {
            return { mediaId, qualityId: sourceData.id === 2 ? "other" : qualityId,
                format, streamKey: "stable-" + mediaId, url: "https://media.example.net/audio.m4a" };
        },
        "download.refresh"() { return null; }
    })"#;
    for (name, bytes) in [
        ("manifest.json", manifest.as_slice()),
        ("source.js", script.as_slice()),
        (
            "icon.png",
            include_bytes!("../../../../../examples/plugins/lrclib/icon.png"),
        ),
        (
            "LICENSE.txt",
            include_bytes!("../../../../../examples/plugins/lrclib/LICENSE.txt"),
        ),
    ] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.finish().unwrap();
    let mut repo = Repository::open(&fixture.0.join("repo.sqlite")).unwrap();
    let worker = std::env::var_os("NANOMUSIC_WORKER_TEST_EXE").unwrap();
    repo.sources
        .use_test_worker(WorkerPool::with_executable(worker.into()));
    let staged = repo.inspect(&path).unwrap();
    repo.install(repo.state.revision, staged["ticket"].as_str().unwrap())
        .unwrap();
    let id = "com.example.audio";
    let (call, commit) = repo
        .prepare_source_enable(
            repo.state.revision,
            id,
            staged["report"]["digest"].as_str().unwrap(),
            vec!["media.example.net".into()],
            vec![],
        )
        .unwrap()
        .split();
    repo.finish_source_enable(commit, call.wait().await)
        .unwrap();
    let query = "11111111-1111-4111-a111-111111111111";
    let resolve = repo
        .prepare_audio_resolve(query.into(), id.into(), "audio".into(), "test media".into())
        .unwrap();
    let first = repo
        .finish_audio_resolve(resolve.commit, resolve.call.wait().await)
        .unwrap();
    assert_eq!(first["hasMore"], true);
    let resolve = repo.prepare_audio_next(query).unwrap();
    let second = repo
        .finish_audio_resolve(resolve.commit, resolve.call.wait().await)
        .unwrap();
    assert_eq!(second["items"].as_array().unwrap().len(), 2);
    assert!(second["items"][0].get("sourceData").is_none());
    let choose = || {
        second["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| Selection {
                item_id: item["id"].as_str().unwrap().into(),
                quality_id: "normal".into(),
                filename: None,
            })
            .collect()
    };
    let review = || repo
        .propose_audio_batch(query, choose(), &fixture.0)
        .unwrap();
    let original = review();
    let mut latest = review();
    for _ in 0..20 {
        latest = review();
    }
    let original = original["proof"].as_str().unwrap();
    let dismissed = latest["proof"].as_str().unwrap();
    assert_eq!(repo.confirm_audio_batch("superseded", original).unwrap_err().code, "REVIEW_EXPIRED");
    let pending: i64 = repo.db.query_row("SELECT count(*) FROM audio_confirmations", [], |row| row.get(0)).unwrap();
    assert_eq!(pending, 1);
    repo.db.execute_batch(
        "CREATE TEMP TRIGGER fail_audio_review BEFORE INSERT ON audio_confirmations
         BEGIN SELECT RAISE(ABORT, 'fixture review write failed'); END;",
    ).unwrap();
    assert!(repo.propose_audio_batch(query, choose(), &fixture.0).is_err());
    repo.db.execute_batch("DROP TRIGGER fail_audio_review;").unwrap();
    let stored: String = repo.db.query_row("SELECT proof FROM audio_confirmations", [], |row| row.get(0)).unwrap();
    assert_eq!(stored, dismissed);
    repo.dismiss_audio_review(original).unwrap();
    repo.dismiss_audio_review(dismissed).unwrap();
    repo.dismiss_audio_review(dismissed).unwrap();
    assert_eq!(repo.confirm_audio_batch("dismissed", dismissed).unwrap_err().code, "REVIEW_EXPIRED");

    let confirmed = repo.propose_audio_batch(query, choose(), &fixture.0).unwrap();
    let proof = confirmed["proof"].as_str().unwrap();
    let ids = repo.confirm_audio_batch("confirmed", proof).unwrap();
    assert_eq!(ids.as_array().unwrap().len(), 2);
    let abandoned = repo.propose_audio_batch(query, choose(), &fixture.0).unwrap();
    let abandoned_proof = abandoned["proof"].as_str().unwrap();
    let abandoned_plan: String = repo.db.query_row(
        "SELECT plan FROM audio_confirmations WHERE proof=?1",
        [abandoned_proof],
        |row| row.get(0),
    ).unwrap();
    let deadline = Instant::now();
    let (old, stale) = QueryLifetime::ending_at(query, QueryKind::Audio, deadline);
    let (lifetime, expiry) = QueryLifetime::ending_at(query, QueryKind::Audio, deadline);
    drop(old);
    repo.audio_query.as_mut().unwrap().lifetime = lifetime;
    assert_eq!(stale.expire(&mut repo), None);
    assert_eq!(expiry.wait().await.unwrap().expire(&mut repo).as_deref(), Some(query));
    assert!(repo.audio_query.is_none());
    let pending: i64 = repo.db.query_row("SELECT count(*) FROM audio_confirmations", [], |row| row.get(0)).unwrap();
    assert_eq!(pending, 0);
    assert_eq!(repo.confirm_audio_batch("confirmed", proof).unwrap(), ids);
    for index in 0..64 {
        let token = format!("{index:08x}-1234-4567-8abc-0123456789ab");
        assert!(repo.cancel_audio_query(&token).is_none());
    }
    let reused = repo.prepare_audio_resolve(query.into(), id.into(), "audio".into(), "other media".into()).unwrap();
    repo.finish_audio_resolve(reused.commit, reused.call.wait().await).unwrap();
    // A stale row left behind by failed cleanup cannot authorize the new query.
    repo.db.execute(
        "INSERT INTO audio_confirmations(proof,expires,plan) VALUES(?1,?2,?3)",
        rusqlite::params![abandoned_proof, i64::MAX, abandoned_plan],
    ).unwrap();
    assert_eq!(repo.confirm_audio_batch("stale-proof", abandoned_proof).unwrap_err().code, "CANCELLED");
    assert!(repo.cancel_audio_query(query).is_none());
    let first_id = ids[0].as_str().unwrap();
    let stale_query = "22222222-2222-4222-a222-222222222222";
    let stale = repo
        .prepare_audio_resolve(stale_query.into(), id.into(), "audio".into(), "other media".into())
        .unwrap();
    let late_result = stale.call.wait().await;
    assert!(late_result.is_ok());
    let prepared = repo.prepare_audio_transfer(first_id).unwrap();
    assert!(repo.cancel_audio_query(stale_query).is_none());
    assert_eq!(repo.finish_audio_resolve(stale.commit, late_result).unwrap_err().code, "CANCELLED");
    let stream = repo
        .finish_audio_transfer(prepared.commit, prepared.call.wait().await)
        .unwrap();
    assert_eq!(stream.stream_key, "stable-media-1");
    assert_eq!(stream.url, "https://media.example.net/audio.m4a");
    ledger::pause(&repo.db, first_id).unwrap();
    ledger::finish_stop(&repo.db, first_id, 1).unwrap();

    let second_id = ids[1].as_str().unwrap();
    let prepared = repo.prepare_audio_transfer(second_id).unwrap();
    let result = repo.finish_audio_transfer(prepared.commit, prepared.call.wait().await);
    assert_eq!(result.err().unwrap().code, "INVALID_RESULT");
    assert_eq!(
        ledger::task(&repo.db, second_id).unwrap().state,
        State::Paused
    );
    let old_locator = json!({"id":"media-1","tag":"prefix https://example.org/expired"});
    repo.db.execute(
        "UPDATE audio_task_specs SET spec=json_set(spec,'$.item.sourceData',json(?2)) WHERE queue_seq=(SELECT queue_seq FROM audio_tasks WHERE id=?1)",
        rusqlite::params![first_id, old_locator.to_string()],
    ).unwrap();
    assert_eq!(repo.continue_audio(first_id).err().unwrap().code, "INCOMPATIBLE");
    let stale = ledger::task(&repo.db, first_id).unwrap();
    assert_eq!(stale.state, State::Paused);
    assert_eq!(stale.reason.as_deref(), Some("INCOMPATIBLE"));
    assert_eq!(stale.spec.item.source_data, old_locator);
    let recovery = repo.prepare_audio_recovery(
        first_id, "33333333-3333-4333-a333-333333333333".into(), "original media".into(),
    ).unwrap();
    let recovered = repo.finish_audio_resolve(recovery.commit, recovery.call.wait().await).unwrap();
    assert_eq!(recovered["items"].as_array().unwrap().len(), 1);
    assert_eq!(ledger::task(&repo.db, first_id).unwrap().spec.item.source_data, old_locator);
    repo.toggle(repo.state.revision, id, false).unwrap();
    assert_eq!(repo.confirm_audio_batch("confirmed", proof).unwrap(), ids);
    assert!(repo
        .confirm_audio_batch("revoked", abandoned_proof)
        .is_err());
    assert!(repo
        .audio_tasks(0)
        .unwrap()
        .as_array()
        .unwrap()
        .iter()
        .all(|task| task["state"] == "paused"));
}

#[tokio::test]
#[ignore = "requires a built NanoMusic worker executable"]
async fn background_audio_fault_publishes_source_state_and_keeps_the_static_theme() {
    use crate::extensions::commands::RepoHandle;

    let fixture = Fixture::new();
    let mut repo = Repository::open(&fixture.0.join("repo.sqlite")).unwrap();
    let worker = std::env::var_os("NANOMUSIC_WORKER_TEST_EXE").unwrap();
    repo.sources.use_test_worker(WorkerPool::with_executable(worker.into()));
    let mut manifest: Value = serde_json::from_str(include_str!(
        "../../../../../examples/plugins/harbor/manifest.json"
    )).unwrap();
    let package = "com.example.audio";
    let domains = vec!["media.example.net".into()];
    manifest["id"] = json!(package);
    manifest["permissions"]["required"] = json!(["network.request"]);
    manifest["networkDomains"] = json!(domains);
    manifest["entry"] = json!("source.js");
    manifest["contributions"].as_array_mut().unwrap().push(json!({
        "type":"source.download","id":"audio","name":{"en":"Audio"},"dataVersion":1,
        "readableDataVersions":[],"formats":["m4a"],
    }));
    let digest = fixture.install_package(&mut repo, &[
        ("manifest.json", &serde_json::to_vec(&manifest).unwrap()),
        ("icon.png", include_bytes!("../../../../../examples/plugins/harbor/icon.png")),
        ("LICENSE.txt", include_bytes!("../../../../../examples/plugins/harbor/LICENSE.txt")),
        ("source.js", br#"({
            activate() { return true; },
            "download.resolve"() {
                return { items: [0, 1].map(id => ({
                    mediaId: "track-" + id, title: "Track " + id, sourceData: { id },
                    qualities: [{ id: "standard", label: "Standard", format: "m4a" }]
                })) };
            },
            "download.prepare"({ sourceData }) {
                if (sourceData.id === 0) throw "AUTH_REQUIRED";
                throw new Error("fixture failure");
            },
            "download.refresh"() { return null; }
        })"#),
    ]);
    let (call, commit) = repo.prepare_source_enable(
        repo.state.revision, package, &digest, domains.clone(), vec![],
    ).unwrap().split();
    repo.finish_source_enable(commit, call.wait().await).unwrap();
    let selection = json!({
        "schemaVersion":2, "skin":{"packageId":package,"id":"harbor","kind":"skin"},
        "effect":null,"lyrics":null,"enabled":{"skin":true,"effect":true,"lyrics":true},"preset":null
    });
    repo.select(repo.state.revision, selection.clone()).unwrap();
    let query = "11111111-1111-4111-a111-111111111111";
    let resolve = repo.prepare_audio_resolve(
        query.into(), package.into(), "audio".into(), "test media".into(),
    ).unwrap();
    let page = repo.finish_audio_resolve(resolve.commit, resolve.call.wait().await).unwrap();
    let selected = page["items"].as_array().unwrap().iter().map(|item| Selection {
        item_id: item["id"].as_str().unwrap().into(),
        quality_id: "standard".into(),
        filename: None,
    }).collect();
    let review = repo.propose_audio_batch(query, selected, &fixture.0).unwrap();
    let ids = repo.confirm_audio_batch("faults", review["proof"].as_str().unwrap()).unwrap();
    let sign_in = ids[0].as_str().unwrap().to_owned();
    let failure = ids[1].as_str().unwrap().to_owned();
    let initial_revision = repo.state.revision;
    let store = RepoHandle::new(repo);

    let (mut work, _) = store.clone().run(Repository::dispatch_audio).await.unwrap();
    assert_eq!(work.len(), 1);
    driver::run(store.clone(), work.pop().unwrap(), |_| {
        panic!("a login requirement is a task failure and must not change source state");
    }).await;
    store.clone().run(move |repo| {
        let task = ledger::task(&repo.db, &sign_in)?;
        assert_eq!(task.state, State::Paused);
        assert_eq!(task.reason.as_deref(), Some("AUTH_REQUIRED"));
        assert_eq!(repo.state.revision, initial_revision);
        assert_eq!(repo.state.packages[0].failures, 0);
        Ok(())
    }).await.unwrap();

    let (mut work, _) = store.clone().run(Repository::dispatch_audio).await.unwrap();
    assert_eq!(work.len(), 1);
    let (publish, observed) = tokio::sync::oneshot::channel();
    driver::run(store.clone(), work.pop().unwrap(), move |snapshot| {
        publish.send(snapshot).unwrap();
    }).await;
    let snapshot = observed.await.unwrap();
    assert_eq!(snapshot["state"]["packages"][0]["sourceRetry"], true);
    assert_eq!(snapshot["state"]["packages"][0]["enabled"], true);
    assert!(snapshot["state"]["packages"][0]["lastError"].is_string());
    assert_eq!(snapshot["state"]["desired"], selection);
    assert_eq!(snapshot["runtime"]["stopping"], json!([]));

    let paused_id = failure.clone();
    let (call, commit) = store.clone().run(move |repo| {
        assert_eq!(ledger::task(&repo.db, &paused_id)?.state, State::Paused);
        assert!(repo.interface_image(package, &digest, Some("harbor")).is_ok());
        Ok(repo.prepare_source_enable(
            repo.state.revision, package, &digest, domains, vec![],
        )?.split())
    }).await.unwrap();
    let result = call.wait().await;
    assert!(result.is_ok(), "{result:?}");
    let retried = store.clone().run(move |repo| repo.finish_source_enable(commit, result)).await.unwrap();
    assert_eq!(retried["state"]["packages"][0]["enabled"], true);
    assert!(retried["state"]["packages"][0]["sourceRetry"].is_null());
    assert_eq!(
        retried["state"]["packages"][0]["lastError"],
        snapshot["state"]["packages"][0]["lastError"],
    );
    let resolve = store.clone().run(move |repo| repo.prepare_audio_resolve(
        "22222222-2222-4222-a222-222222222222".into(),
        package.into(), "audio".into(), "test media".into(),
    )).await.unwrap();
    let result = resolve.call.wait().await;
    let root = fixture.0.clone();
    store.run(move |repo| {
        let page = repo.finish_audio_resolve(resolve.commit, result)?;
        assert_eq!(page["items"].as_array().unwrap().len(), 2);
        assert!(repo.state.packages[0].last_error.is_none());
        assert_eq!(repo.state.desired, selection);
        assert_eq!(ledger::task(&repo.db, &failure)?.state, State::Paused);

        let query = "22222222-2222-4222-a222-222222222222";
        let selection = Selection {
            item_id: page["items"][0]["id"].as_str().unwrap().into(),
            quality_id: "standard".into(),
            filename: None,
        };
        let review = repo.propose_audio_batch(query, vec![selection], &root)?;
        let proof = review["proof"].as_str().unwrap();
        ledger::continue_task(&repo.db, &failure)?;
        let entry = &repo.state.packages[0];
        let digest = entry.current.clone().unwrap();
        let epoch = entry.source_epoch;
        repo.db.execute(
            "UPDATE files SET body=zeroblob(length(body)) WHERE digest=?1 AND path='source.js'",
            [&digest],
        ).unwrap();
        let (work, pending) = repo.dispatch_audio()?;
        assert!(work.is_empty() && !pending);
        let entry = &repo.state.packages[0];
        assert!(entry.quarantined && !entry.enabled);
        assert!(entry.source_epoch > epoch);
        assert!(repo.audio_query.is_none());
        assert!(repo.confirm_audio_batch("after-corruption", proof).is_err());
        assert_eq!(
            repo.interface_image(package, &digest, Some("harbor")).unwrap_err().code,
            "PERMISSION_DENIED",
        );
        let paused = ledger::task(&repo.db, &failure)?;
        assert_eq!(paused.state, State::Paused);
        assert_eq!(paused.reason.as_deref(), Some("SOURCE_REVOKED"));
        let reopened = Repository::open(&root.join("repo.sqlite"))?;
        assert!(reopened.state.packages[0].quarantined);
        Ok(())
    }).await.unwrap();
}

#[tokio::test]
#[ignore = "requires a built NanoMusic executable and direct access to Bilibili public audio"]
async fn live_bilibili_package_resolves_and_publishes_m4a() {
    use crate::extensions::{commands::RepoHandle, plugin::MediaDelivery};

    let fixture = Fixture::new();
    let mut repo = Repository::open(&fixture.0.join("repo.sqlite")).unwrap();
    let worker = std::env::var_os("NANOMUSIC_WORKER_TEST_EXE").unwrap();
    repo.sources
        .use_test_worker(WorkerPool::with_executable(worker.into()));
    let staged = repo.inspect_bundled(&crate::extensions::package::bundled_packages()[0].report.digest).unwrap();
    let digest = staged["report"]["digest"].as_str().unwrap().to_owned();
    repo.install(repo.state.revision, staged["ticket"].as_str().unwrap()).unwrap();
    let package = crate::extensions::package::BUNDLED_BILIBILI_ID;
    let domains = ["api.bilibili.com", "b23.tv", "www.bilibili.com"]
        .map(str::to_owned)
        .to_vec();
    let denied = repo
        .prepare_source_enable(
            repo.state.revision,
            package,
            &digest,
            domains.clone(),
            vec![],
        )
        .err()
        .unwrap();
    assert_eq!(denied.code, "PERMISSION_DENIED");
    let (call, commit) = repo
        .prepare_source_enable(
            repo.state.revision,
            package,
            &digest,
            domains,
            vec![MediaDelivery {
                domain: "bilivideo.com".into(),
                referer_origin: "https://www.bilibili.com/".into(),
            }],
        )
        .unwrap()
        .split();
    repo.finish_source_enable(commit, call.wait().await)
        .unwrap();
    let mut title = None;
    let mut page = Value::Null;
    let mut query = String::new();
    for (index, input) in [
        "https://www.bilibili.com/video/BV1GJ411x7h7/?p=1",
        "av80433022",
        "https://b23.tv/BV1GJ411x7h7?p=1",
    ]
    .into_iter()
    .enumerate()
    {
        query = format!("11111111-1111-4111-a111-{index:012}");
        let resolve = repo
            .prepare_audio_resolve(
                query.clone(),
                package.into(),
                "bilibili".into(),
                input.into(),
            )
            .unwrap();
        page = repo
            .finish_audio_resolve(resolve.commit, resolve.call.wait().await)
            .unwrap();
        let items = page["items"].as_array().unwrap();
        assert_eq!(items.len(), 1, "{input}");
        let found = items[0]["title"].as_str().unwrap();
        assert_eq!(
            title.get_or_insert_with(|| found.to_owned()).as_str(),
            found
        );
    }
    let item = &page["items"][0];
    let qualities = item["qualities"].as_array().unwrap();
    assert!(qualities.iter().all(|quality| quality["format"] == "m4a"));
    assert!(item.get("sourceData").is_none());
    let review = repo
        .propose_audio_batch(
            &query,
            vec![Selection {
                item_id: item["id"].as_str().unwrap().into(),
                quality_id: qualities.last().unwrap()["id"].as_str().unwrap().into(),
                filename: None,
            }],
            &fixture.0,
        )
        .unwrap();
    let ids = repo
        .confirm_audio_batch("bilibili-live", review["proof"].as_str().unwrap())
        .unwrap();
    let id = ids[0].as_str().unwrap().to_owned();
    let (part, output) = ledger::task(&repo.db, &id).unwrap().spec.paths().unwrap();
    let store = RepoHandle::new(repo);
    let (mut jobs, _) = store.clone().run(Repository::dispatch_audio).await.unwrap();
    driver::run(store.clone(), jobs.pop().unwrap(), drop).await;
    let (task, verified) = store
        .run(move |repo| {
            let task = ledger::task(&repo.db, &id)?;
            let verified = repo.audio_import_target(&id);
            Ok((task, verified))
        })
        .await
        .unwrap();
    assert_eq!(task.state, State::Completed, "{:?}", task.reason);
    assert_eq!(
        output.extension().and_then(|extension| extension.to_str()),
        Some("m4a")
    );
    assert_eq!(fs::metadata(&output).unwrap().len(), task.downloaded);
    assert!(!part.exists());
    let (path, publication) = verified.unwrap();
    assert_eq!(path, output);
    verify_import(&path, &publication).unwrap();
}

#[tokio::test]
#[ignore = "requires a built NanoMusic executable and direct access to the public MDN audio fixture"]
async fn live_driver_pauses_real_io_and_resumes_verified_prefix() {
    use crate::extensions::commands::RepoHandle;
    use std::sync::Arc;
    use tokio::sync::Notify;

    let fixture = Fixture::new();
    let mut repo = Repository::open(&fixture.0.join("repo.sqlite")).unwrap();
    let worker = std::env::var_os("NANOMUSIC_WORKER_TEST_EXE").unwrap();
    repo.sources
        .use_test_worker(WorkerPool::with_executable(worker.into()));
    let package = "com.example.nanomusic.audio-demo";
    let domain = "interactive-examples.mdn.mozilla.net";
    let digest = fixture.install_package(
        &mut repo,
        &[
            (
                "manifest.json",
                include_bytes!("../../../../../examples/plugins/audio-demo/manifest.json"),
            ),
            (
                "source.js",
                include_bytes!("../../../../../examples/plugins/audio-demo/source.js"),
            ),
            (
                "icon.png",
                include_bytes!("../../../../../examples/plugins/audio-demo/icon.png"),
            ),
            (
                "LICENSE.txt",
                include_bytes!("../../../../../examples/plugins/audio-demo/LICENSE.txt"),
            ),
        ],
    );
    let (call, commit) = repo
        .prepare_source_enable(
            repo.state.revision,
            package,
            &digest,
            vec![domain.into()],
            vec![],
        )
        .unwrap()
        .split();
    repo.finish_source_enable(commit, call.wait().await)
        .unwrap();
    assert!(repo.state.packages[0].enabled);

    let query = "11111111-1111-4111-a111-111111111111";
    let resolve = repo
        .prepare_audio_resolve(
            query.into(),
            package.into(),
            "demo".into(),
            "t-rex-roar".into(),
        )
        .unwrap();
    let page = repo
        .finish_audio_resolve(resolve.commit, resolve.call.wait().await)
        .unwrap();
    let review = repo
        .propose_audio_batch(
            query,
            vec![Selection {
                item_id: page["items"][0]["id"].as_str().unwrap().into(),
                quality_id: "original".into(),
                filename: None,
            }],
            &fixture.0,
        )
        .unwrap();
    let ids = repo
        .confirm_audio_batch("real-download", review["proof"].as_str().unwrap())
        .unwrap();
    let id = ids[0].as_str().unwrap().to_owned();
    let (part, output) = ledger::task(&repo.db, &id).unwrap().spec.paths().unwrap();
    let store = RepoHandle::new(repo);
    let (mut jobs, _) = store.clone().run(Repository::dispatch_audio).await.unwrap();
    let mut job = jobs.pop().unwrap();
    let first_write = Arc::new(Notify::new());
    job.pause_after_chunk = Some(first_write.clone());
    let running = tokio::spawn(driver::run(store.clone(), job, drop));
    tokio::time::timeout(Duration::from_secs(12), first_write.notified())
        .await
        .unwrap();
    let pause_id = id.clone();
    let stop = store
        .clone()
        .run(move |repo| {
            let stop = repo.pause_audio(&pause_id)?;
            assert_eq!(repo.snapshot()["runtime"]["stopping"], json!([]));
            Ok(stop)
        })
        .await
        .unwrap()
        .unwrap();
    stop.wait().await.unwrap();
    running.await.unwrap();
    let stopped_bytes = fs::metadata(&part).unwrap().len();
    assert!((1..=1024).contains(&stopped_bytes));
    assert!(!output.exists());
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(fs::metadata(&part).unwrap().len(), stopped_bytes);

    let resume_id = id.clone();
    store
        .clone()
        .run(move |repo| {
            let task = ledger::task(&repo.db, &resume_id)?;
            assert_eq!(task.state, State::Paused);
            assert_eq!(task.downloaded, stopped_bytes);
            assert!(task.validator.unwrap().is_strong());
            repo.continue_audio(&resume_id)
        })
        .await
        .unwrap();
    let (mut jobs, _) = store.clone().run(Repository::dispatch_audio).await.unwrap();
    let mut job = jobs.pop().unwrap();
    let second_write = Arc::new(Notify::new());
    job.pause_after_chunk = Some(second_write.clone());
    let (publish, observed) = tokio::sync::oneshot::channel();
    let running = tokio::spawn(driver::run(store.clone(), job, move |snapshot| {
        publish.send(snapshot).unwrap();
    }));
    tokio::time::timeout(Duration::from_secs(12), second_write.notified())
        .await
        .unwrap();
    let stops = store
        .clone()
        .run(move |repo| {
            let stopping = repo.toggle(repo.state.revision, package, false)?;
            assert_eq!(stopping["runtime"]["stopping"], json!([package]));
            assert_eq!(stopping["state"]["packages"][0]["enabled"], false);
            let digest = repo.state.packages[0].current.clone().unwrap();
            let error = repo
                .prepare_source_enable(
                    repo.state.revision,
                    package,
                    &digest,
                    vec![domain.into()],
                    vec![],
                )
                .err()
                .expect("revoked download is still releasing resources");
            assert_eq!(error.code, "BUSY");
            assert_eq!(repo.remove(repo.state.revision, package).unwrap_err().code, "BUSY");
            Ok(repo.audio_runs.stop_package(Some(package)))
        })
        .await
        .unwrap();
    for stop in stops {
        stop.wait().await.unwrap();
    }
    running.await.unwrap();
    let cleaned = observed.await.unwrap();
    assert_eq!(cleaned["runtime"]["stopping"], json!([]));
    assert_eq!(cleaned["state"]["packages"][0]["enabled"], false);
    let revoked_bytes = fs::metadata(&part).unwrap().len();
    assert!(revoked_bytes > stopped_bytes);
    assert!(!output.exists());
    let resume_id = id.clone();
    let archive = fixture.0.join("transfer.nmplugin");
    let (call, commit) = store
        .clone()
        .run(move |repo| {
            assert_eq!(repo.snapshot()["runtime"]["stopping"], json!([]));
            let task = ledger::task(&repo.db, &resume_id)?;
            assert_eq!(task.reason.as_deref(), Some("SOURCE_REVOKED"));
            assert_eq!(task.downloaded, revoked_bytes);
            repo.remove(repo.state.revision, package)?;
            assert_eq!(ledger::task(&repo.db, &resume_id)?.downloaded, revoked_bytes);
            assert_eq!(repo.continue_audio(&resume_id).err().unwrap().code, "INCOMPATIBLE");
            let stage = repo.inspect(&archive)?;
            let digest = stage["report"]["digest"].as_str().unwrap();
            repo.install(repo.state.revision, stage["ticket"].as_str().unwrap())?;
            let version = &repo.state.packages[0].versions[0];
            assert!(version.grants.is_empty());
            assert!(version.media_grants.is_empty());
            Ok(repo
                .prepare_source_enable(
                    repo.state.revision,
                    package,
                    digest,
                    vec![domain.into()],
                    vec![],
                )?
                .split())
        })
        .await
        .unwrap();
    let result = call.wait().await;
    let resume_id = id.clone();
    store
        .clone()
        .run(move |repo| {
            repo.finish_source_enable(commit, result)?;
            repo.continue_audio(&resume_id)
        })
        .await
        .unwrap();
    let (mut jobs, _) = store.clone().run(Repository::dispatch_audio).await.unwrap();
    driver::run(store.clone(), jobs.pop().unwrap(), drop).await;
    let task = store
        .run(move |repo| {
            repo.toggle(repo.state.revision, package, false)?;
            repo.remove(repo.state.revision, package)?;
            assert!(repo.audio_import_target(&id).is_ok());
            ledger::task(&repo.db, &id)
        })
        .await
        .unwrap();
    assert_eq!(task.state, State::Completed, "{:?}", task.reason);
    assert_eq!(task.downloaded, fs::metadata(&output).unwrap().len());
    assert!(!part.exists());
}

#[test]
#[cfg(any(debug_assertions, all(feature = "plugin-audio", feature = "plugin-updates")))]
fn review_checks_every_unfinished_task_and_blocks_stale_authority_before_stop() {
    let fixture = Fixture::new();
    let mut repo = Repository::open(&fixture.0.join("repo.sqlite")).unwrap();
    let mut manifest: Value = serde_json::from_str(include_str!(
        "../../../../../examples/plugins/audio-demo/manifest.json"
    )).unwrap();
    let id = "com.example.audio";
    manifest["id"] = json!(id);
    manifest["contributions"][0]["id"] = json!("audio");
    let install = |repo: &mut Repository, manifest: &Value| fixture.install_package(repo, &[
        ("manifest.json", &serde_json::to_vec(manifest).unwrap()),
        ("icon.png", include_bytes!("../../../../../examples/plugins/audio-demo/icon.png")),
        ("LICENSE.txt", include_bytes!("../../../../../examples/plugins/audio-demo/LICENSE.txt")),
        ("source.js", include_bytes!("../../../../../examples/plugins/audio-demo/source.js")),
    ]);
    install(&mut repo, &manifest);
    manifest["version"] = json!("2.0.0");
    manifest["contributions"][0]["dataVersion"] = json!(2);
    manifest["contributions"][0]["readableDataVersions"] = json!([1]);
    let candidate = install(&mut repo, &manifest);
    let revision = repo.state.revision;
    let preview = |repo: &Repository| repo.preview_update_settings(revision, id, &candidate).unwrap();
    let add = |repo: &mut Repository, operation: &str, plan: &Confirmation| {
        let proof = propose(&repo.db, plan).unwrap();
        confirm(&mut repo.db, operation, &proof, |_| true).unwrap()
    };
    let mut plan = fixture.plan(1);
    plan.source_id = "removed".into();
    let removed = add(&mut repo, "removed", &plan);
    repo.db.execute("UPDATE audio_tasks SET state='paused', reason='SOURCE_UPDATING' WHERE id=?1", [&removed[0]]).unwrap();
    let visible = repo.audio_tasks(0).unwrap();
    assert_eq!(visible[0]["compatibility"], "missingSource");
    assert_eq!(visible[0]["sourceDigest"], json!(repo.state.packages[0].current));
    assert_ne!(visible[0]["sourceDigest"], candidate);
    assert_eq!(repo.audio_replacement_target(&removed[0]).err().unwrap().field, "source");
    assert_eq!(repo.prepare_audio_recovery(&removed[0], nonce().unwrap(), "input".into()).err().unwrap().code, "INCOMPATIBLE");
    let stale = preview(&repo);
    plan.source_id = "audio".into();
    let paused = add(&mut repo, "unsupported-format", &plan);
    repo.db.execute("UPDATE audio_tasks SET state='paused', reason='SOURCE_UPDATING' WHERE id=?1", [&paused[0]]).unwrap();
    assert_eq!(repo.audio_tasks(0).unwrap()[0]["compatibility"], "reparse");
    assert!(repo.audio_replacement_target(&paused[0]).is_ok());
    plan.items[0].quality.format = Format::Mp3;
    plan.source_data_version = 3;
    add(&mut repo, "unsupported-version", &plan);
    plan.source_data_version = 1;
    let excluded = add(&mut repo, "completed", &plan);
    repo.db.execute("UPDATE audio_tasks SET state='completed' WHERE id=?1", [&excluded[0]]).unwrap();
    let pending = add(&mut repo, "publish", &plan);
    repo.db.execute("UPDATE audio_tasks SET state='paused', publication=?1 WHERE id=?2",
        [r#"{"bytes":3,"hash":"abc"}"#, &pending[0]]).unwrap();
    assert!(repo.audio_replacement_target(&pending[0]).is_err());
    let changed = add(&mut repo, "changed-target", &plan);
    repo.db.execute(
        "UPDATE audio_tasks SET state='paused', reason='RESTART_REQUIRED', publication=?1 WHERE id=?2",
        [r#"{"bytes":3,"hash":"abc"}"#, &changed[0]],
    ).unwrap();
    assert!(repo.audio_replacement_target(&changed[0]).is_ok());
    assert_eq!(repo.audio_tasks(0).unwrap()[0]["compatibility"], "reparse");
    for index in 0..65 {
        add(&mut repo, &format!("compatible-{index}"), &plan);
    }
    let writes = repo.db.total_changes();
    let review = preview(&repo);
    assert_eq!(review.tasks.active, 66);
    assert_eq!(review.tasks.resumable, 65);
    assert_eq!(review.tasks.reparse, 3);
    assert_eq!(review.tasks.missing_source, 1);
    assert!(review.tasks.missing_source_ids.contains("removed"));
    assert!(!serde_json::to_string(&review).unwrap().contains("sourceData"));
    let stale = repo.begin_update(revision, id, &candidate, &stale.review_id,
        vec!["interactive-examples.mdn.mozilla.net".into()], vec![], Default::default());
    assert_eq!(stale.err().unwrap().code, "REVISION_CONFLICT");
    assert_eq!(repo.db.total_changes(), writes);
    assert_eq!(repo.state.revision, revision);
    assert!(repo.state.plugin_updates.is_empty());
    assert_eq!(repo.audio_tasks(0).unwrap()[0]["state"], "queued");
}

#[cfg(all(any(debug_assertions, feature = "plugin-updates"), any(debug_assertions, feature = "plugin-audio")))]
mod contention;

#[test]
fn clean_filenames_preserve_titles_deduplicate_and_clear_completed_preserves_paused() {
    let fixture = Fixture::new();
    let long_title = "【任然歌曲全集】最神秘的歌者任然 最高音质 144首音乐合集 · 001. 任然-飞鸟和蝉";
    assert_eq!(ledger::sanitize_filename_stem(long_title), long_title);
    assert_eq!(ledger::sanitize_filename_stem("任然/飞鸟:和*蝉?"), "任然 飞鸟 和 蝉");
    assert_eq!(ledger::sanitize_filename_stem("CON"), "_CON");
    assert_eq!(ledger::sanitize_filename_stem("   ...   "), "Audio");

    let mut used = std::collections::HashSet::new();
    let first = ledger::allocate_unique_filename(&fixture.0, "任然-飞鸟和蝉", "m4a", &mut used);
    assert_eq!(first, "任然-飞鸟和蝉");
    fs::write(fixture.0.join("任然-飞鸟和蝉.m4a"), b"audio").unwrap();
    let second = ledger::allocate_unique_filename(&fixture.0, "任然-飞鸟和蝉", "m4a", &mut used);
    assert_eq!(second, "任然-飞鸟和蝉 (2)");

    let mut db = fixture.database();
    let mut plan = fixture.plan(2);
    plan.items[0].filename = Some("任然-飞鸟和蝉".into());
    let proof = propose(&db, &plan).unwrap();
    let ids = confirm(&mut db, "clean-names", &proof, |_| true).unwrap();
    let first_task = task(&db, &ids[0]).unwrap();
    let (_, first_output) = first_task.spec.paths().unwrap();
    assert_eq!(
        first_output.file_name().and_then(|name| name.to_str()),
        Some("任然-飞鸟和蝉.m4a")
    );
    db.execute("UPDATE audio_tasks SET state='completed' WHERE id=?1", [&ids[0]]).unwrap();
    db.execute("UPDATE audio_tasks SET state='paused' WHERE id=?1", [&ids[1]]).unwrap();
    assert_eq!(ledger::clear_completed(&mut db, None).unwrap(), 1);
    assert!(task(&db, &ids[0]).is_err());
    assert_eq!(task(&db, &ids[1]).unwrap().state, State::Paused);
}
