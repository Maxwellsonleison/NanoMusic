use super::*;
use crate::extensions::worker::WorkerPool;
use serde_json::json;
use std::{fs, io::Write, path::PathBuf};

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let directory = std::env::temp_dir().join(format!("nano-update-{}", nonce().unwrap()));
        fs::create_dir(&directory).unwrap();
        Self(directory)
    }

    fn open(&self) -> Repository {
        Repository::open(&self.0.join("repo.sqlite")).unwrap()
    }

    fn inspect(&self, repo: &mut Repository, manifest: &Value, script: Option<&str>) -> Result<Value> {
        let path = self.0.join("version.nmplugin");
        let mut archive = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        let text = serde_json::to_vec(manifest).unwrap();
        let mut files = vec![
            ("manifest.json", text.as_slice()),
            (
                "icon.png",
                include_bytes!("../../../../../examples/plugins/harbor/icon.png"),
            ),
            (
                "LICENSE.txt",
                include_bytes!("../../../../../examples/plugins/harbor/LICENSE.txt"),
            ),
        ];
        if let Some(script) = script {
            files.push(("source.js", script.as_bytes()));
        }
        for (name, bytes) in files {
            archive
                .start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            archive.write_all(bytes).unwrap();
        }
        archive.finish().unwrap();
        repo.inspect(&path)
    }

    fn install(&self, repo: &mut Repository, manifest: &Value, script: Option<&str>) -> String {
        let review = self.inspect(repo, manifest, script).unwrap();
        repo.install(repo.state.revision, review["ticket"].as_str().unwrap())
            .unwrap();
        review["report"]["digest"].as_str().unwrap().into()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[cfg(any(debug_assertions, feature = "plugin-updates"))]
fn harbor() -> Value {
    serde_json::from_str(include_str!(
        "../../../../../examples/plugins/harbor/manifest.json"
    ))
    .unwrap()
}

fn entry<'a>(repo: &'a Repository, id: &str) -> &'a Entry {
    repo.state
        .packages
        .iter()
        .find(|entry| entry.id == id)
        .unwrap()
}

#[test]
#[cfg(any(debug_assertions, feature = "plugin-updates"))]
fn restart_recovers_one_version_at_each_update_boundary() {
    const CHILD_DIRECTORY: &str = "NANOMUSIC_UPDATE_CRASH_FIXTURE";
    const CHILD_PHASE: &str = "NANOMUSIC_UPDATE_CRASH_PHASE";
    if let Some(directory) = std::env::var_os(CHILD_DIRECTORY) {
        let fixture = Fixture(directory.into());
        let phase = serde_json::from_str(&std::env::var(CHILD_PHASE).unwrap()).unwrap();
        write_update_boundary(&fixture, phase);
        // Exit without dropping the repository or closing SQLite cleanly.
        std::process::exit(71);
    }
    let module = module_path!().split_once("::").unwrap().1;
    let name = format!("{module}::restart_recovers_one_version_at_each_update_boundary");
    for phase in [
        Phase::Stopping,
        Phase::Configured,
        Phase::Checking,
        Phase::Committed,
        Phase::Published,
        Phase::RestorePending,
    ] {
        let fixture = Fixture::new();
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", &name])
            .env(CHILD_DIRECTORY, &fixture.0)
            .env(CHILD_PHASE, serde_json::to_string(&phase).unwrap())
            .output()
            .unwrap();
        assert_eq!(
            result.status.code(),
            Some(71),
            "{}{}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
        let receipt: Value =
            serde_json::from_slice(&fs::read(fixture.0.join("receipt.json")).unwrap()).unwrap();
        let id = receipt["id"].as_str().unwrap();
        let old = receipt["old"].as_str().unwrap();
        let candidate = receipt["candidate"].as_str().unwrap();
        let generation = receipt["generation"].as_u64().unwrap();
        let old_epoch = receipt["oldEpoch"].as_u64().unwrap();
        let selection = &receipt["selection"];
        let mut repo = fixture.open();
        for token in repo.pending_update_recovery() {
            assert!(repo.start_update_recovery(&token).unwrap().is_none());
        }
        assert!(repo.state.plugin_updates.is_empty());
        assert_eq!(&repo.state.desired, selection);
        assert_eq!(repo.state.generation, generation);
        assert!(entry(&repo, "com.example.second-theme").enabled);
        let active = entry(&repo, id);
        let expected = if phase == Phase::Published {
            candidate
        } else {
            old
        };
        assert_eq!(active.current.as_deref(), Some(expected), "{phase:?}");
        assert!(active.enabled, "{phase:?}");
        assert!(active.source_epoch > old_epoch);
        assert!(!active.source_retry);
    }
}

#[cfg(any(debug_assertions, feature = "plugin-updates"))]
fn write_update_boundary(fixture: &Fixture, phase: Phase) {
    let mut repo = fixture.open();
    let mut manifest = harbor();
    let id = manifest["id"].as_str().unwrap().to_owned();
    let old = fixture.install(&mut repo, &manifest, None);
    repo.toggle(repo.state.revision, &id, true).unwrap();
    let selection = json!({
        "schemaVersion": 2, "skin": {"packageId": id, "id": "harbor", "kind": "skin"},
        "effect": null, "lyrics": null, "enabled": {"skin": true, "effect": true, "lyrics": true}, "preset": null
    });
    repo.select(repo.state.revision, selection.clone()).unwrap();

    // An independent enabled plugin remains available throughout maintenance.
    manifest["id"] = json!("com.example.second-theme");
    fixture.install(&mut repo, &manifest, None);
    repo.toggle(repo.state.revision, "com.example.second-theme", true)
        .unwrap();
    manifest["id"] = json!(id);
    manifest["version"] = json!("2.0.0");
    let candidate = fixture.install(&mut repo, &manifest, None);
    assert_eq!(entry(&repo, &id).current.as_ref(), Some(&old));
    assert!(entry(&repo, &id).enabled);
    let generation = repo.state.generation;
    let old_epoch = entry(&repo, &id).source_epoch;
    let stop = repo
        .begin_update(
            repo.state.revision,
            &id,
            &candidate,
            &repo.preview_update_settings(repo.state.revision, &id, &candidate).unwrap().review_id,
            vec![],
            vec![],
            Default::default(),
        )
        .unwrap();
    let token = stop.token;
    assert!(!entry(&repo, &id).enabled);
    assert!(repo.toggle(repo.state.revision, &id, true).is_err());
    assert_eq!(repo.toggle(repo.state.revision, &id, false).unwrap_err().code, "BUSY");
    assert!(repo.remove(repo.state.revision, &id).is_err());
    assert!(entry(&repo, "com.example.second-theme").enabled);
    if matches!(
        phase,
        Phase::Configured | Phase::Checking | Phase::Committed | Phase::Published
    ) {
        repo.prepare_update_configuration(&token).unwrap();
    }
    if matches!(phase, Phase::Checking | Phase::Committed | Phase::Published) {
        assert!(repo.check_update_candidate(&token).unwrap().is_none());
    }
    if matches!(phase, Phase::Committed | Phase::Published) {
        repo.commit_update(&token, Ok(Value::Null)).unwrap();
        assert_eq!(entry(&repo, &id).current.as_ref(), Some(&candidate));
        assert!(!entry(&repo, &id).enabled);
    }
    if phase == Phase::Published {
        repo.publish_update(&token).unwrap();
    }
    if phase == Phase::RestorePending {
        repo.abort_update(&token, "injected candidate failure")
            .unwrap();
    }
    fs::write(fixture.0.join("receipt.json"), serde_json::to_vec(&json!({
        "id": id, "old": old, "candidate": candidate, "generation": generation, "oldEpoch": old_epoch, "selection": selection,
    })).unwrap()).unwrap();
    // Do not close the database before the subprocess exits.
    std::mem::forget(repo);
}

#[tokio::test]
#[ignore = "requires a built NanoMusic worker executable"]
async fn restart_recovers_executable_update_and_keeps_downloads_paused() {
    use crate::extensions::commands::{snapshot_with_update_recovery, RepoHandle};
    const CHILD_DIRECTORY: &str = "NANOMUSIC_EXECUTABLE_UPDATE_CRASH_FIXTURE";
    const CHILD_PHASE: &str = "NANOMUSIC_EXECUTABLE_UPDATE_CRASH_PHASE";
    let ordinary_build = std::env::var_os("NANOMUSIC_ORDINARY_UPDATE_TEST_EXE");
    let worker = PathBuf::from(
        std::env::var_os("NANOMUSIC_WORKER_TEST_EXE").expect("path to NanoMusic worker"),
    );
    if let Some(directory) = std::env::var_os(CHILD_DIRECTORY) {
        let fixture = Fixture(directory.into());
        let phase = serde_json::from_str(&std::env::var(CHILD_PHASE).unwrap()).unwrap();
        crash_executable_update(&fixture, phase, worker).await;
    }
    let module = module_path!().split_once("::").unwrap().1;
    let name = format!("{module}::restart_recovers_executable_update_and_keeps_downloads_paused");
    for phase in [
        Phase::Stopping,
        Phase::Configured,
        Phase::Checking,
        Phase::Committed,
        Phase::Published,
        Phase::RestorePending,
        Phase::Restoring,
    ] {
        let fixture = Fixture::new();
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", &name, "--include-ignored"])
            .env(CHILD_DIRECTORY, &fixture.0)
            .env(CHILD_PHASE, serde_json::to_string(&phase).unwrap())
            .output()
            .unwrap();
        assert_eq!(
            result.status.code(),
            Some(71),
            "{phase:?}: {}{}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
        let receipt: Value =
            serde_json::from_slice(&fs::read(fixture.0.join("receipt.json")).unwrap()).unwrap();
        if matches!(phase, Phase::Checking | Phase::Restoring) {
            let pid = u32::try_from(receipt["workerPid"].as_u64().unwrap()).unwrap();
            wait_for_crashed_hosts_worker(pid).await;
        }
        if let Some(executable) = ordinary_build.as_ref().filter(|_| phase == Phase::RestorePending) {
            let test = format!("{module}::ordinary_build_preserves_pending_audio_recovery");
            let checked = std::process::Command::new(executable)
                .args(["--exact", &test, "--include-ignored"])
                .env("NANOMUSIC_ORDINARY_UPDATE_FIXTURE", &fixture.0)
                .output().unwrap();
            assert!(checked.status.success() && String::from_utf8_lossy(&checked.stdout).contains("1 passed"),
                "{}{}", String::from_utf8_lossy(&checked.stdout), String::from_utf8_lossy(&checked.stderr));
        }
        let mut repo = fixture.open();
        repo.sources
            .use_test_worker(WorkerPool::with_executable(worker.clone()));
        let store = RepoHandle::new(repo);
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let initial = snapshot_with_update_recovery(store.clone(), move |snapshot| {
            tx.send(snapshot).unwrap();
        }).await.unwrap();
        let mut latest = initial.clone();
        while let Some(snapshot) = rx.recv().await {
            assert!(snapshot["runtime"]["sequence"].as_u64() > latest["runtime"]["sequence"].as_u64());
            latest = snapshot;
        }
        if initial["runtime"]["updating"] != json!([]) {
            assert_eq!(latest["runtime"]["updating"], json!([]));
        }
        store
            .clone()
            .run(move |repo| {
                let id = receipt["id"].as_str().unwrap();
                let published = phase == Phase::Published;
                let active = entry(repo, id);
                let digest = receipt[if published { "candidate" } else { "old" }]
                    .as_str()
                    .unwrap();
                assert_eq!(active.current.as_deref(), Some(digest), "{phase:?}");
                if published {
                    assert_eq!(active.previous.as_deref(), receipt["old"].as_str());
                    assert!(active.candidate.is_none());
                } else {
                    let staged = receipt["candidate"].as_str().unwrap();
                    assert_eq!(active.candidate.as_deref(), Some(staged));
                    assert!(repo.update_version(id, staged)?.grants.is_empty());
                }
                assert_eq!(active.enabled, phase != Phase::Restoring, "{phase:?}");
                assert_eq!(active.source_retry, phase == Phase::Restoring, "{phase:?}");
                assert!(active.source_epoch > receipt["oldEpoch"].as_u64().unwrap());
                assert!(repo.state.plugin_updates.is_empty());
                assert!(!repo.sources.busy(id));
                let current = repo.update_version(id, digest)?;
                let settings = if published {
                    json!({"ready":true})
                } else {
                    json!({"prior":true})
                };
                assert_eq!(current.settings, settings);
                let domains = if published {
                    "new.example.org"
                } else {
                    "interactive-examples.mdn.mozilla.net"
                };
                assert_eq!(current.grants, [domains]);
                let tasks = repo.audio_tasks(0)?;
                let task = &tasks.as_array().unwrap()[0];
                assert_eq!(task["id"], receipt["task"]);
                assert_eq!(task["state"], "paused");
                assert_eq!(task["reason"], "SOURCE_UPDATING");
                assert!(!super::super::audio::ledger::has_queued(&repo.db)?);
                Ok(())
            })
            .await
            .unwrap();
    }
}

#[cfg(not(any(debug_assertions, feature = "plugin-audio")))]
#[tokio::test]
#[ignore = "requires an update journal created by the candidate build regression"]
async fn ordinary_build_preserves_pending_audio_recovery() {
    use crate::extensions::commands::{snapshot_with_update_recovery, RepoHandle};

    let directory = PathBuf::from(std::env::var_os("NANOMUSIC_ORDINARY_UPDATE_FIXTURE").unwrap());
    let receipt: Value = serde_json::from_slice(&fs::read(directory.join("receipt.json")).unwrap()).unwrap();
    let mut repo = Repository::open(&directory.join("repo.sqlite")).unwrap();
    let id = receipt["id"].as_str().unwrap();
    let update = &repo.state.plugin_updates[id];
    assert_eq!(update.phase, Phase::RestorePending);
    assert!(!entry(&repo, id).enabled && !entry(&repo, id).source_retry);
    assert!(repo.pending_update_recovery().is_empty());
    let snapshot = repo.snapshot();
    assert_eq!(snapshot["runtime"]["deferredRecovery"], json!([id]));
    let token = Token { package: id.into(), operation_id: update.operation_id.clone() };
    assert!(repo.start_update_recovery(&token).unwrap().is_none());
    let store = RepoHandle::new(repo);
    snapshot_with_update_recovery(store.clone(), |_| panic!("deferred recovery must not run")).await.unwrap();
    store.run(move |repo| {
        let mut next = repo.snapshot();
        assert!(next["runtime"]["sequence"].as_u64() > snapshot["runtime"]["sequence"].as_u64());
        next["runtime"]["sequence"] = snapshot["runtime"]["sequence"].clone();
        assert_eq!(next, snapshot);
        assert_eq!(repo.state.plugin_updates[&token.package].phase, Phase::RestorePending);
        assert_eq!(repo.audio_tasks(0)?[0]["reason"], "SOURCE_UPDATING");

        // Exercise the explicit user choice on a copy. The candidate process
        // subsequently opens the original journal and verifies automatic recovery.
        let copy = Fixture::new();
        let path = copy.0.join("repo.sqlite");
        repo.db.execute("VACUUM INTO ?1", [path.to_str().unwrap()]).unwrap();
        let mut ordinary = copy.open();
        let id = &token.package;
        let revision = ordinary.state.revision;
        let epoch = entry(&ordinary, id).source_epoch;
        assert_eq!(ordinary.remove(revision, id).unwrap_err().code, "BUSY");
        assert_eq!(ordinary.toggle(revision - 1, id, false).unwrap_err().code, "REVISION_CONFLICT");
        ordinary.toggle(revision, id, false)?;
        assert!(ordinary.state.plugin_updates.is_empty());
        assert!(ordinary.pending_update_recovery().is_empty());
        assert!(!entry(&ordinary, id).enabled);
        assert!(entry(&ordinary, id).source_epoch > epoch);
        assert_eq!(entry(&ordinary, id).current.as_deref(), receipt["old"].as_str());
        assert_eq!(ordinary.start_update_recovery(&token).err().unwrap().code, "CANCELLED");
        drop(ordinary);

        let mut ordinary = copy.open();
        assert!(ordinary.state.plugin_updates.is_empty());
        assert!(!entry(&ordinary, id).enabled);
        ordinary.remove_with_settings(ordinary.state.revision, id, true)?;
        assert!(ordinary.state.packages.is_empty());
        let saved: String = ordinary.db.query_row("SELECT body FROM saved_settings WHERE package=?1", [id], |row| row.get(0)).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&saved).unwrap(), json!({"prior":true}));
        let tasks = ordinary.audio_tasks(0)?;
        assert_eq!(tasks[0]["id"], receipt["task"]);
        assert_eq!(tasks[0]["state"], "paused");
        assert_eq!(tasks[0]["reason"], "SOURCE_UPDATING");
        Ok(())
    }).await.unwrap();
}

async fn crash_executable_update(fixture: &Fixture, phase: Phase, worker: PathBuf) -> ! {
    let mut repo = fixture.open();
    let base_script = include_str!("../../../../../examples/plugins/audio-demo/source.js");
    let mut manifest: Value = serde_json::from_str(include_str!(
        "../../../../../examples/plugins/audio-demo/manifest.json"
    ))
    .unwrap();
    let id = manifest["id"].as_str().unwrap().to_owned();
    let old_domains = vec!["interactive-examples.mdn.mozilla.net".into()];
    let new_domains = vec!["new.example.org".into()];
    manifest["permissions"]["required"] = json!(["network.request", "settings.own"]);
    manifest["settings"] = json!({
        "version":1,"fields":[{"id":"prior","label":{"en":"Ready"},"type":"boolean","default":false}]
    });
    let old_script = base_script.replace(
        "activate() { return true; }",
        "activate({settings}) { return settings.prior === true; }",
    );
    assert_ne!(old_script, base_script);
    repo.sources
        .use_test_worker(WorkerPool::with_executable(worker.clone()));
    let old = fixture.install(&mut repo, &manifest, Some(&old_script));
    repo.configure_source(repo.state.revision, &id, &old, json!({"prior":true}))
        .unwrap();
    let (call, commit) = repo
        .prepare_source_enable(repo.state.revision, &id, &old, old_domains, vec![])
        .unwrap()
        .split();
    let ready = call.wait().await;
    assert!(ready.is_ok(), "{ready:?}");
    repo.finish_source_enable(commit, ready).unwrap();
    let old_epoch = entry(&repo, &id).source_epoch;
    let query = "11111111-1111-4111-a111-111111111111";
    let resolve = repo
        .prepare_audio_resolve(query.into(), id.clone(), "demo".into(), "t-rex-roar".into())
        .unwrap();
    let items = repo
        .finish_audio_resolve(resolve.commit, resolve.call.wait().await)
        .unwrap();
    let plan = repo
        .propose_audio_batch(
            query,
            serde_json::from_value(json!([{
                "itemId":items["items"][0]["id"],"qualityId":"original"
            }]))
            .unwrap(),
            &fixture.0,
        )
        .unwrap();
    let tasks = repo
        .confirm_audio_batch("crash-update", plan["proof"].as_str().unwrap())
        .unwrap();
    assert_eq!(repo.audio_tasks(0).unwrap()[0]["state"], "queued");

    manifest["version"] = json!("2.0.0");
    manifest["networkDomains"] = json!(new_domains);
    manifest["settings"] = json!({
        "version":2,"fields":[{"id":"ready","label":{"en":"Ready"},"type":"boolean","default":false}],
        "migrations":[{"fromVersion":1,"rename":[{"from":"prior","to":"ready"}]}]
    });
    let rolling_back = matches!(phase, Phase::RestorePending | Phase::Restoring);
    let script = if rolling_back {
        old_script.replace("settings.prior === true", "false")
    } else {
        old_script.replace("settings.prior", "settings.ready")
    };
    let candidate = fixture.install(&mut repo, &manifest, Some(&script));
    let stop = repo
        .begin_update(
            repo.state.revision,
            &id,
            &candidate,
            &repo.preview_update_settings(repo.state.revision, &id, &candidate).unwrap().review_id,
            new_domains,
            vec![],
            Map::new(),
        )
        .unwrap();
    let token = stop.token.clone();
    let mut worker_pid = None;
    if phase != Phase::Stopping {
        stop.wait().await.unwrap();
        repo.prepare_update_configuration(&token).unwrap();
        if phase != Phase::Configured {
            if phase == Phase::Checking {
                let (spawned, gate) = gate_update_worker(&mut repo, &worker);
                let call = repo.check_update_candidate(&token).unwrap().unwrap();
                worker_pid = Some(await_update_worker(spawned).await);
                assert!(repo.sources.busy(&id));
                // Keep the call and gate alive until the host process exits.
                std::mem::forget((call, gate));
            } else {
                let call = repo.check_update_candidate(&token).unwrap().unwrap();
                let ready = call.wait().await;
                if rolling_back {
                    let error = repo.commit_update(&token, ready).unwrap_err();
                    repo.abort_update(&token, &error.message).unwrap();
                    if phase == Phase::Restoring {
                        let (spawned, gate) = gate_update_worker(&mut repo, &worker);
                        let recovery = repo.start_update_recovery(&token).unwrap().unwrap();
                        worker_pid = Some(await_update_worker(spawned).await);
                        assert!(repo.sources.busy(&id));
                        std::mem::forget((recovery, gate));
                    }
                } else {
                    repo.commit_update(&token, ready).unwrap();
                    if phase == Phase::Published {
                        repo.publish_update(&token).unwrap();
                    }
                }
            }
        }
    }
    assert_eq!(repo.state.plugin_updates[&id].phase, phase);
    fs::write(fixture.0.join("receipt.json"), serde_json::to_vec(&json!({
        "id":id,"old":old,"candidate":candidate,"oldEpoch":old_epoch,"task":tasks[0],"workerPid":worker_pid,
    })).unwrap()).unwrap();
    // No destructors run. The operating system closes the worker's host pipe.
    std::process::exit(71);
}

fn gate_update_worker(
    repo: &mut Repository,
    worker: &std::path::Path,
) -> (
    tokio::sync::oneshot::Receiver<u32>,
    tokio::sync::oneshot::Sender<()>,
) {
    let pool = WorkerPool::with_executable(worker.to_owned());
    let gate = pool.gate_next_spawn();
    repo.sources.use_test_worker(pool);
    gate
}

async fn await_update_worker(spawned: tokio::sync::oneshot::Receiver<u32>) -> u32 {
    tokio::time::timeout(std::time::Duration::from_secs(5), spawned)
        .await
        .unwrap()
        .unwrap()
}

#[cfg(target_os = "macos")]
async fn wait_for_crashed_hosts_worker(pid: u32) {
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let status = std::process::Command::new("/bin/ps")
                .args(["-p", &pid.to_string(), "-o", "state="])
                .output()
                .unwrap();
            if !status.status.success()
                || String::from_utf8_lossy(&status.stdout)
                    .trim_start()
                    .starts_with('Z')
            {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("worker stayed alive after its host exited");
}

#[cfg(target_os = "windows")]
async fn wait_for_crashed_hosts_worker(pid: u32) {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, ERROR_INVALID_PARAMETER, WAIT_OBJECT_0},
        System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
    };
    let process = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
    if process.is_null() {
        assert_eq!(
            std::io::Error::last_os_error().raw_os_error(),
            Some(ERROR_INVALID_PARAMETER as i32),
            "could not inspect the crashed host's worker",
        );
        return;
    }
    let status = unsafe { WaitForSingleObject(process, 5000) };
    unsafe { CloseHandle(process) };
    assert_eq!(
        status, WAIT_OBJECT_0,
        "worker stayed alive after its host exited"
    );
}

#[test]
#[cfg(any(debug_assertions, feature = "plugin-updates"))]
fn successful_update_preserves_disabled_intent_and_candidate_can_be_discarded() {
    let fixture = Fixture::new();
    let mut repo = fixture.open();
    let mut manifest = harbor();
    let id = manifest["id"].as_str().unwrap().to_owned();
    let old = fixture.install(&mut repo, &manifest, None);
    manifest["version"] = json!("2.0.0");
    let candidate = fixture.install(&mut repo, &manifest, None);
    repo.discard_update(repo.state.revision, &id, &candidate)
        .unwrap();
    assert_eq!(entry(&repo, &id).current.as_ref(), Some(&old));
    assert!(!entry(&repo, &id).enabled);
    assert!(repo.report(&candidate).is_err());
    let candidate = fixture.install(&mut repo, &manifest, None);
    let stop = repo
        .begin_update(
            repo.state.revision,
            &id,
            &candidate,
            &repo.preview_update_settings(repo.state.revision, &id, &candidate).unwrap().review_id,
            vec![],
            vec![],
            Default::default(),
        )
        .unwrap();
    let token = stop.token;
    repo.prepare_update_configuration(&token).unwrap();
    assert!(repo.check_update_candidate(&token).unwrap().is_none());
    repo.commit_update(&token, Ok(Value::Null)).unwrap();
    repo.publish_update(&token).unwrap();
    repo.finish_published_update(&token).unwrap();
    assert_eq!(entry(&repo, &id).current.as_ref(), Some(&candidate));
    assert_eq!(entry(&repo, &id).previous.as_ref(), Some(&old));
    assert!(!entry(&repo, &id).enabled);
    manifest["version"] = json!("3.0.0");
    let pending = fixture.install(&mut repo, &manifest, None);
    repo.remove(repo.state.revision, &id).unwrap();
    for digest in [&old, &candidate, &pending] {
        assert!(repo.report(digest).is_err());
        let files: i64 = repo.db.query_row(
            "SELECT COUNT(*) FROM files WHERE digest=?1", [digest], |row| row.get(0),
        ).unwrap();
        assert_eq!(files, 0);
    }
}

#[test]
fn uninstall_retries_preserve_reinstalled_package_and_restore_only_opt_in_settings() {
    let fixture = Fixture::new();
    let mut repo = fixture.open();
    let mut manifest: Value = serde_json::from_str(include_str!(
        "../../../../../examples/plugins/lrclib/manifest.json"
    )).unwrap();
    let script = include_str!("../../../../../examples/plugins/lrclib/source.js");
    manifest["permissions"]["required"] = json!(["network.request", "settings.own"]);
    manifest["settings"] = json!({
        "version": 1,
        "fields": [{"id":"compact","label":{"en":"Compact"},"type":"boolean","default":false}],
    });
    let id = manifest["id"].as_str().unwrap();
    let original = fixture.install(&mut repo, &manifest, Some(script));
    repo.configure_source(repo.state.revision, id, &original, json!({"compact":true})).unwrap();
    let removal_revision = repo.state.revision;
    let removed = repo.remove_with_settings(removal_revision, id, true).unwrap();
    assert_eq!(repo.remove_with_settings(removal_revision, id, true).unwrap()["state"], removed["state"]);
    drop(repo);

    let mut repo = fixture.open();
    assert_eq!(fixture.install(&mut repo, &manifest, Some(script)), original);
    assert_eq!(repo.remove(removal_revision, id).unwrap_err().code, "REVISION_CONFLICT");
    let restored = entry(&repo, id);
    assert!(!restored.enabled);
    assert_eq!(restored.versions[0].settings, json!({"compact":true}));
    assert!(restored.versions[0].grants.is_empty());
    assert!(restored.versions[0].media_grants.is_empty());

    repo.remove(repo.state.revision, id).unwrap();
    fixture.install(&mut repo, &manifest, Some(script));
    assert_eq!(entry(&repo, id).versions[0].settings, json!({"compact":false}));
}

#[tokio::test]
#[cfg(any(debug_assertions, feature = "plugin-updates"))]
#[ignore = "requires a built NanoMusic worker executable"]
async fn lyrics_only_update_does_not_change_download_mode() {
    let fixture = Fixture::new();
    let mut repo = fixture.open();
    let worker = std::env::var_os("NANOMUSIC_WORKER_TEST_EXE").expect("path to NanoMusic worker");
    repo.sources.use_test_worker(WorkerPool::with_executable(worker.into()));
    let mut manifest: Value = serde_json::from_str(include_str!(
        "../../../../../examples/plugins/lrclib/manifest.json"
    )).unwrap();
    let script = include_str!("../../../../../examples/plugins/lrclib/source.js");
    let id = manifest["id"].as_str().unwrap().to_owned();
    let domains = vec!["lrclib.net".to_owned()];
    let mode = repo.snapshot()["runtime"]["pluginCapabilities"]["downloadMode"].clone();
    let old = fixture.install(&mut repo, &manifest, Some(script));
    let (call, approval) = repo.prepare_source_enable(
        repo.state.revision, &id, &old, domains.clone(), vec![],
    ).unwrap().split();
    repo.finish_source_enable(approval, call.wait().await).unwrap();
    assert!(entry(&repo, &id).enabled);
    manifest["version"] = json!("2.0.0");
    let candidate = fixture.install(&mut repo, &manifest, Some(script));
    let stop = repo.begin_update(
        repo.state.revision, &id, &candidate, &repo.preview_update_settings(repo.state.revision, &id, &candidate).unwrap().review_id, domains, vec![], Map::new(),
    ).unwrap();
    let token = stop.token.clone();
    stop.wait().await.unwrap();
    repo.prepare_update_configuration(&token).unwrap();
    let call = repo.check_update_candidate(&token).unwrap().unwrap();
    repo.commit_update(&token, call.wait().await).unwrap();
    repo.publish_update(&token).unwrap();
    repo.finish_published_update(&token).unwrap();
    assert_eq!(entry(&repo, &id).current.as_ref(), Some(&candidate));
    assert!(entry(&repo, &id).enabled);
    assert_eq!(repo.snapshot()["runtime"]["pluginCapabilities"]["downloadMode"], mode);
}

#[tokio::test]
#[ignore = "requires a built NanoMusic worker executable"]
async fn safe_mode_defers_update_recovery_and_fences_late_results() {
    let fixture = Fixture::new();
    let worker = std::env::var_os("NANOMUSIC_WORKER_TEST_EXE").expect("path to NanoMusic worker");
    let mut repo = fixture.open();
    repo.sources.use_test_worker(WorkerPool::with_executable(worker.clone().into()));
    let mut manifest: Value = serde_json::from_str(include_str!(
        "../../../../../examples/plugins/lrclib/manifest.json"
    )).unwrap();
    let script = include_str!("../../../../../examples/plugins/lrclib/source.js");
    let id = manifest["id"].as_str().unwrap().to_owned();
    let original = fixture.install(&mut repo, &manifest, Some(script));
    let original_domains = vec!["lrclib.net".into()];
    let (call, enable) = repo.prepare_source_enable(
        repo.state.revision, &id, &original, original_domains.clone(), vec![],
    ).unwrap().split();
    repo.finish_source_enable(enable, call.wait().await).unwrap();
    manifest["version"] = json!("2.0.0");
    manifest["networkDomains"] = json!(["next.example.org"]);
    let candidate = fixture.install(&mut repo, &manifest, Some(script));
    let stop = repo.begin_update(
        repo.state.revision, &id, &candidate, &repo.preview_update_settings(repo.state.revision, &id, &candidate).unwrap().review_id, vec!["next.example.org".into()], vec![], Map::new(),
    ).unwrap();
    let token = stop.token.clone();
    stop.wait().await.unwrap();
    repo.abort_update(&token, "candidate rejected").unwrap();

    let interrupted = repo.start_update_recovery(&token).unwrap().unwrap();
    repo.safe(repo.state.revision, true).unwrap();
    assert_eq!(repo.pending_update_recovery().len(), 1);
    assert_eq!(repo.start_update_recovery(&token).err().unwrap().code, "BUSY");
    assert_eq!(repo.safe(repo.state.revision, false).unwrap_err().code, "BUSY");
    let interrupted_result = interrupted.call.wait().await;
    assert_eq!(interrupted_result, Err(Fault::Cancelled));
    drop(repo);

    let mut repo = fixture.open();
    repo.sources.use_test_worker(WorkerPool::with_executable(worker.into()));
    assert!(repo.state.safe_mode);
    assert_eq!(repo.pending_update_recovery().len(), 1);
    assert!(!entry(&repo, &id).enabled);
    repo.safe(repo.state.revision, false).unwrap();
    let resumed = repo.start_update_recovery(&token).unwrap().unwrap();
    assert_ne!(interrupted.epoch, resumed.epoch);
    assert_eq!(
        repo.finish_update_recovery(&token, interrupted.epoch, interrupted_result).unwrap_err().code,
        "CANCELLED",
    );
    assert!(!entry(&repo, &id).enabled);
    let result = resumed.call.wait().await;
    assert!(result.is_ok(), "{result:?}");
    repo.finish_update_recovery(&token, resumed.epoch, result).unwrap();
    let active = entry(&repo, &id);
    assert!(active.enabled);
    assert!(!active.source_retry);
    assert_eq!(active.current.as_deref(), Some(original.as_str()));
    assert_eq!(repo.update_version(&id, &original).unwrap().grants, original_domains);
    assert!(repo.update_version(&id, &candidate).unwrap().grants.is_empty());
}

#[tokio::test]
#[ignore = "requires a built NanoMusic worker executable"]
async fn executable_candidate_failure_restores_previous_source_and_leaves_tasks_paused() {
    let fixture = Fixture::new();
    let mut repo = fixture.open();
    let worker = std::env::var_os("NANOMUSIC_WORKER_TEST_EXE").expect("path to NanoMusic worker");
    repo.sources
        .use_test_worker(WorkerPool::with_executable(worker.into()));
    let mut manifest: Value = serde_json::from_str(include_str!(
        "../../../../../examples/plugins/audio-demo/manifest.json"
    ))
    .unwrap();
    let base_script = include_str!("../../../../../examples/plugins/audio-demo/source.js");
    manifest["permissions"]["required"] = json!(["network.request", "settings.own"]);
    manifest["settings"] = json!({
        "version": 1,
        "fields": [
            {"id":"profile", "label":{"en":"Profile"}, "type":"enum", "default":"raw", "options":["raw","clean"]},
            {"id":"fast", "label":{"en":"Fast"}, "type":"boolean", "default":false},
            {"id":"ceiling", "label":{"en":"Ceiling"}, "type":"number", "default":0, "min":-6, "max":6},
            {"id":"legacy", "label":{"en":"Legacy"}, "type":"boolean", "default":true}
        ]
    });
    let script = base_script.replace(
        "activate() { return true; }",
        "activate({settings}) { return Object.isFrozen(settings) && settings.profile === 'clean'; }",
    ).replace(
        "\"download.resolve\"({ input }) {",
        "\"download.resolve\"({ input }, { settings }) {
            if (!Object.isFrozen(settings) || settings.ceiling !== 5) throw 'SOURCE_UNAVAILABLE';",
    );
    let id = manifest["id"].as_str().unwrap().to_owned();
    let old = fixture.install(&mut repo, &manifest, Some(&script));
    let original = json!({"profile":"clean","fast":true,"ceiling":5,"legacy":false});
    let mut invalid = original.clone();
    invalid["ceiling"] = json!("5");
    assert!(repo
        .configure_source(repo.state.revision, &id, &old, invalid)
        .is_err());
    let revision = repo.state.revision;
    let epoch = repo.state.packages[0].source_epoch;
    repo.configure_source(revision, &id, &old, original.clone())
        .unwrap();
    assert!(repo.state.packages[0].source_epoch > epoch);
    let mut stale = original.clone();
    stale["ceiling"] = json!(-1);
    assert_eq!(
        repo.configure_source(revision, &id, &old, stale).unwrap_err().code,
        "REVISION_CONFLICT",
    );
    let domains = vec!["interactive-examples.mdn.mozilla.net".into()];
    let (call, approval) = repo
        .prepare_source_enable(repo.state.revision, &id, &old, domains.clone(), vec![])
        .unwrap()
        .split();
    let result = call.wait().await;
    assert!(result.is_ok(), "{result:?}");
    repo.finish_source_enable(approval, result).unwrap();
    assert_eq!(
        repo.configure_source(repo.state.revision, &id, &old, original.clone()).unwrap_err().code,
        "BUSY",
    );

    let query = "11111111-1111-4111-a111-111111111111";
    let resolve = repo
        .prepare_audio_resolve(query.into(), id.clone(), "demo".into(), "t-rex-roar".into())
        .unwrap();
    let page = repo
        .finish_audio_resolve(resolve.commit, resolve.call.wait().await)
        .unwrap();
    let plan = repo
        .propose_audio_batch(
            query,
            serde_json::from_value(json!([{
                "itemId": page["items"][0]["id"], "qualityId": "original",
            }]))
            .unwrap(),
            &fixture.0,
        )
        .unwrap();
    repo.confirm_audio_batch("plugin-update-fixture", plan["proof"].as_str().unwrap())
        .unwrap();

    manifest["version"] = json!("2.0.0");
    manifest["networkDomains"] = json!(["new.example.org"]);
    manifest["settings"] = json!({
        "version": 2,
        "fields": [
            {"id":"preset", "label":{"en":"Preset"}, "type":"enum", "default":"raw", "options":["raw","clean"]},
            {"id":"fast", "label":{"en":"Fast"}, "type":"boolean", "default":false},
            {"id":"ceiling", "label":{"en":"Ceiling"}, "type":"number", "default":0, "min":-2, "max":2},
            {"id":"preview", "label":{"en":"Preview"}, "type":"boolean", "default":true}
        ],
        "migrations": [{"fromVersion":1,"rename":[{"from":"profile","to":"preset"}],"remove":["legacy"]}]
    });
    let bad = base_script.replace(
        "activate() { return true; }",
        "activate() { return false; }",
    );
    let candidate = fixture.install(&mut repo, &manifest, Some(&bad));
    assert!(repo
        .begin_update(
            repo.state.revision,
            &id,
            &candidate,
            &repo.preview_update_settings(repo.state.revision, &id, &candidate).unwrap().review_id,
            domains.clone(),
            vec![],
            Default::default()
        )
        .is_err());
    assert!(entry(&repo, &id).enabled);
    assert_eq!(repo.audio_tasks(0).unwrap()[0]["state"], "queued");
    let preview = repo
        .preview_update_settings(repo.state.revision, &id, &candidate)
        .unwrap();
    assert_eq!(preview.settings.conflicts, ["ceiling"]);
    assert_eq!(preview.settings.removed, ["legacy"]);
    assert_eq!(preview.settings.values["preset"], "clean");
    assert_eq!(preview.settings.values["fast"], true);
    assert_eq!(preview.settings.values["preview"], true);
    let new_domains = vec!["new.example.org".into()];
    for (overrides, code) in [
        (json!({}), "SETTINGS_REVIEW_REQUIRED"),
        (json!({"ceiling":3}), "INVALID_PACKAGE"),
        (
            json!({"ceiling":1,"fast":false}),
            "SETTINGS_REVIEW_REQUIRED",
        ),
    ] {
        assert_eq!(
            repo.begin_update(
                repo.state.revision,
                &id,
                &candidate,
                &repo.preview_update_settings(repo.state.revision, &id, &candidate).unwrap().review_id,
                new_domains.clone(),
                vec![],
                overrides.as_object().unwrap().clone()
            )
            .err()
            .unwrap()
            .code,
            code
        );
        assert!(entry(&repo, &id).enabled);
        assert_eq!(repo.audio_tasks(0).unwrap()[0]["state"], "queued");
    }
    let overrides = json!({"ceiling":1}).as_object().unwrap().clone();
    let stop = repo
        .begin_update(
            repo.state.revision,
            &id,
            &candidate,
            &repo.preview_update_settings(repo.state.revision, &id, &candidate).unwrap().review_id,
            new_domains.clone(),
            vec![],
            overrides.clone(),
        )
        .unwrap();
    let token = stop.token.clone();
    stop.wait().await.unwrap();
    assert!(repo.prepare_audio_next(query).is_err());
    assert_eq!(repo.audio_tasks(0).unwrap()[0]["reason"], "SOURCE_UPDATING");
    assert_eq!(
        repo.update_version(&id, &candidate).unwrap().settings["preset"],
        "raw"
    );
    repo.prepare_update_configuration(&token).unwrap();
    assert_eq!(
        repo.update_version(&id, &candidate).unwrap().settings["preset"],
        "clean"
    );
    let candidate_result = repo
        .check_update_candidate(&token)
        .unwrap()
        .unwrap()
        .wait()
        .await;
    assert!(candidate_result.is_err());
    let error = repo.commit_update(&token, candidate_result).unwrap_err();
    repo.abort_update(&token, &error.message).unwrap();
    let recovery = repo.start_update_recovery(&token).unwrap().unwrap();
    let old_result = recovery.call.wait().await;
    assert!(old_result.is_ok());
    repo.finish_update_recovery(&token, recovery.epoch, old_result).unwrap();
    let active = entry(&repo, &id);
    assert_eq!(active.current.as_ref(), Some(&old));
    assert!(active.enabled);
    assert_eq!(
        active
            .versions
            .iter()
            .find(|version| version.digest == old)
            .unwrap()
            .settings,
        original
    );
    assert_eq!(
        active
            .versions
            .iter()
            .find(|version| version.digest == old)
            .unwrap()
            .grants,
        domains
    );
    assert!(active
        .versions
        .iter()
        .find(|version| version.digest == candidate)
        .unwrap()
        .grants
        .is_empty());
    assert_eq!(repo.audio_tasks(0).unwrap()[0]["state"], "paused");

    manifest["version"] = json!("3.0.0");
    manifest["contributions"][0]["dataVersion"] = json!(2);
    let good = base_script
        .replace(
            "activate() { return true; }",
            "activate({settings}) {
            return Object.isFrozen(settings) && settings.preset === 'clean' && settings.fast
                && settings.ceiling === 1 && settings.preview && !Object.hasOwn(settings, 'legacy');
        }",
        )
        .replace(
            "\"download.resolve\"({ input }) {",
            "\"download.resolve\"({ input }, { settings }) {
            if (!Object.isFrozen(settings) || settings.ceiling !== 1) throw 'SOURCE_UNAVAILABLE';
            if (input === 'wrong-link') return { items: [{
                mediaId: 'other-recording', title: 'Different recording', sourceData: { id: 'other' },
                qualities: [original],
            }] };",
        );
    let next = fixture.install(&mut repo, &manifest, Some(&good));
    let review = repo.preview_update_settings(repo.state.revision, &id, &next).unwrap();
    assert_eq!(review.tasks.reparse, 1);
    // A broken newer release cannot invalidate the approval, settings or
    // task impact of the candidate we are about to publish.
    let mut broken = manifest.clone();
    broken["version"] = json!("4.0.0");
    broken["settings"]["migrations"] = json!([]);
    let rejected = fixture.inspect(&mut repo, &broken, Some(&good)).unwrap_err();
    assert_eq!(rejected.field, "settings.migrations");
    assert_eq!(entry(&repo, &id).candidate.as_ref(), Some(&next));
    let stop = repo
        .begin_update(
            repo.state.revision,
            &id,
            &next,
            &review.review_id,
            new_domains,
            vec![],
            overrides,
        )
        .unwrap();
    let token = stop.token.clone();
    stop.wait().await.unwrap();
    repo.prepare_update_configuration(&token).unwrap();
    let readiness = repo
        .check_update_candidate(&token)
        .unwrap()
        .unwrap()
        .wait()
        .await;
    repo.commit_update(&token, readiness).unwrap();
    repo.publish_update(&token).unwrap();
    repo.finish_published_update(&token).unwrap();
    assert_eq!(entry(&repo, &id).current.as_ref(), Some(&next));
    assert!(entry(&repo, &id).enabled);
    let version = entry(&repo, &id)
        .versions
        .iter()
        .find(|version| version.digest == next)
        .unwrap();
    assert_eq!(version.settings_version, 2);
    assert_eq!(
        version.settings,
        json!({"preset":"clean","fast":true,"ceiling":1,"preview":true})
    );
    let resolve = repo
        .prepare_audio_resolve(
            "22222222-2222-4222-a222-222222222222".into(),
            id.clone(),
            "demo".into(),
            "t-rex-roar".into(),
        )
        .unwrap();
    let page = repo
        .finish_audio_resolve(resolve.commit, resolve.call.wait().await)
        .unwrap();
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    let old_task = repo.audio_tasks(0).unwrap()[0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let partial = crate::extensions::repository::audio::ledger::task(&repo.db, &old_task)
        .unwrap()
        .spec
        .paths()
        .unwrap()
        .0;
    fs::write(&partial, b"saved prefix").unwrap();
    repo.db
        .execute(
            "UPDATE audio_tasks SET downloaded=12 WHERE id=?1",
            [&old_task],
        )
        .unwrap();
    let current_query = "22222222-2222-4222-a222-222222222222";
    let selections = |page: &Value| {
        serde_json::from_value(json!([{
            "itemId": page["items"][0]["id"], "qualityId": "original"
        }]))
        .unwrap()
    };
    let current_review = repo
        .propose_audio_batch(current_query, selections(&page), &fixture.0)
        .unwrap();
    let current = repo
        .confirm_audio_batch("current-version", current_review["proof"].as_str().unwrap())
        .unwrap();
    let current_task = current[0].as_str().unwrap().to_owned();
    assert!(repo.pause_audio(&current_task).unwrap().is_none());
    assert_eq!(repo.continue_audio(&old_task).err().unwrap().code, "INCOMPATIBLE");
    assert!(repo.continue_audio(&current_task).unwrap().is_none());
    let old_record = repo
        .audio_tasks(0)
        .unwrap()
        .as_array()
        .unwrap()
        .iter()
        .find(|task| task["id"] == old_task)
        .unwrap()
        .clone();
    assert_eq!(old_record["state"], "paused");
    assert_eq!(old_record["reason"], "INCOMPATIBLE");
    assert_eq!(old_record["downloaded"], 12);
    let mismatched = repo
        .prepare_audio_recovery(
            &old_task,
            "44444444-4444-4444-a444-444444444444".into(),
            "wrong-link".into(),
        )
        .unwrap();
    let mismatched = repo
        .finish_audio_resolve(mismatched.commit, mismatched.call.wait().await)
        .unwrap();
    assert_eq!(mismatched["items"], json!([]));
    let recovery_query = "33333333-3333-4333-a333-333333333333";
    let recovered = repo
        .prepare_audio_recovery(&old_task, recovery_query.into(), "t-rex-roar".into())
        .unwrap();
    let recovered = repo
        .finish_audio_resolve(recovered.commit, recovered.call.wait().await)
        .unwrap();
    let review = repo
        .propose_audio_batch(recovery_query, selections(&recovered), &fixture.0)
        .unwrap();
    let replacement = repo
        .confirm_audio_batch("recovered-version", review["proof"].as_str().unwrap())
        .unwrap();
    assert_ne!(replacement[0], old_task);
    let tasks = repo.audio_tasks(0).unwrap();
    assert_eq!(tasks[0]["id"], replacement[0]);
    assert_eq!(tasks[0]["replacementFor"], old_task);
    assert_eq!(tasks[0]["downloaded"], 0);
    assert_eq!(fs::read(&partial).unwrap(), b"saved prefix");
    assert_eq!(
        tasks
            .as_array()
            .unwrap()
            .iter()
            .find(|task| task["id"] == old_task),
        Some(&old_record)
    );

    // A rename is not a migration. The previous ID remains bound to every
    // original task, including the user-confirmed replacement.
    manifest["version"] = json!("4.0.0");
    manifest["contributions"][0]["id"] = json!("renamed");
    let renamed = fixture.install(&mut repo, &manifest, Some(&good));
    let review = repo.preview_update_settings(repo.state.revision, &id, &renamed).unwrap();
    assert_eq!(review.tasks.missing_source, 3);
    assert!(review.tasks.missing_source_ids.contains("demo"));
    let stop = repo.begin_update(
        repo.state.revision, &id, &renamed, &review.review_id,
        vec!["new.example.org".into()], vec![], Map::new(),
    ).unwrap();
    let token = stop.token.clone();
    stop.wait().await.unwrap();
    repo.prepare_update_configuration(&token).unwrap();
    let call = repo.check_update_candidate(&token).unwrap().unwrap();
    repo.commit_update(&token, call.wait().await).unwrap();
    repo.publish_update(&token).unwrap();
    repo.finish_published_update(&token).unwrap();
    assert!(repo.audio_tasks(0).unwrap().as_array().unwrap().iter().all(|task|
        task["state"] == "paused" && task["sourceId"] == "demo" && task["compatibility"] == "missingSource"
    ));
    assert_eq!(repo.continue_audio(&old_task).err().unwrap().field, "source");
    let error = repo.prepare_audio_recovery(
        &old_task, "55555555-5555-4555-a555-555555555555".into(), "t-rex-roar".into(),
    ).err().unwrap();
    assert_eq!(error.code, "INCOMPATIBLE");
    assert_eq!(error.field, "source");
    assert_eq!(fs::read(partial).unwrap(), b"saved prefix");
}

#[test]
#[cfg(any(debug_assertions, feature = "plugin-updates"))]
fn review_follows_selected_skin_and_saved_version_without_display_writes() {
    let fixture = Fixture::new();
    let mut repo = fixture.open();
    let mut manifest = harbor();
    let id = manifest["id"].as_str().unwrap().to_owned();
    let old = fixture.install(&mut repo, &manifest, None);
    repo.toggle(repo.state.revision, &id, true).unwrap();
    manifest["version"] = json!("2.0.0");
    manifest["contributions"][0]["id"] = json!("replacement");
    let digest = fixture.install(&mut repo, &manifest, None);
    let preview = |repo: &Repository| repo.preview_update_settings(repo.state.revision, &id, &digest).unwrap();
    let initial = preview(&repo);
    assert_eq!(initial.removed_skin, None);
    let revision = repo.state.revision;
    let writes = repo.db.total_changes();
    assert_eq!(preview(&repo).review_id, initial.review_id);
    assert!(repo.snapshot()["state"].get("effective").is_none());
    assert_eq!(repo.db.total_changes(), writes);
    assert_eq!(repo.state.revision, revision);
    manifest["id"] = json!("com.example.unrelated");
    fixture.install(&mut repo, &manifest, None);
    assert_eq!(preview(&repo).review_id, initial.review_id);
    let selection = json!({
        "schemaVersion": 2, "skin": {"packageId": id, "id": "harbor", "kind": "skin"},
        "effect": null, "lyrics": null, "enabled": {"skin": true, "effect": true, "lyrics": true}, "preset": null
    });
    repo.select(repo.state.revision, selection).unwrap();
    let changed = preview(&repo);
    assert_eq!(changed.removed_skin.as_deref(), Some("harbor"));
    assert_ne!(changed.review_id, initial.review_id);
    let stale = repo.begin_update(repo.state.revision, &id, &digest, &initial.review_id, vec![], vec![], Map::new());
    assert_eq!(stale.err().unwrap().code, "REVISION_CONFLICT");
    assert_eq!(entry(&repo, &id).current.as_ref(), Some(&old));
    let stop = repo.begin_update(repo.state.revision, &id, &digest, &changed.review_id, vec![], vec![], Map::new()).unwrap();
    repo.prepare_update_configuration(&stop.token).unwrap();
    assert!(repo.check_update_candidate(&stop.token).unwrap().is_none());
    repo.commit_update(&stop.token, Ok(Value::Null)).unwrap();
    assert_eq!(repo.state.desired["skin"]["id"], "harbor");
    repo.publish_update(&stop.token).unwrap();
    assert!(repo.state.desired["skin"].is_null());
}

#[test]
#[cfg(any(debug_assertions, feature = "plugin-updates"))]
fn migration_preflight_preserves_the_pending_candidate_and_fences_replacement() {
    let fixture = Fixture::new();
    let mut repo = fixture.open();
    let mut manifest: Value = serde_json::from_str(include_str!(
        "../../../../../examples/plugins/lrclib/manifest.json"
    )).unwrap();
    let script = Some(include_str!("../../../../../examples/plugins/lrclib/source.js"));
    let id = manifest["id"].as_str().unwrap().to_owned();
    manifest["permissions"]["required"] = json!(["network.request","settings.own"]);
    manifest["settings"]["fields"] = json!([{
        "id":"compact","type":"boolean","default":false,"label":{"en":"Compact"}
    }]);
    let current = fixture.install(&mut repo, &manifest, script);
    repo.configure_source(repo.state.revision, &id, &current, json!({"compact":true})).unwrap();
    manifest["version"] = json!("2.0.0");
    let pending = fixture.install(&mut repo, &manifest, script);
    let revision = repo.state.revision;
    manifest["version"] = json!("3.0.0");
    manifest["settings"]["version"] = json!(2);
    manifest["settings"]["fields"][0]["id"] = json!("dense");
    let err = fixture.inspect(&mut repo, &manifest, script).unwrap_err();
    assert_eq!(err.field, "settings.migrations");
    assert_eq!(repo.state.revision, revision);
    let old = repo.preview_update_settings(revision, &id, &pending).unwrap();
    assert_eq!(old.settings.values["compact"], true);

    manifest["settings"]["migrations"] = json!([{
        "fromVersion":1,"rename":[{"from":"compact","to":"dense"}]
    }]);
    let stage = fixture.inspect(&mut repo, &manifest, script).unwrap();
    assert_eq!(stage["replacingCandidate"]["version"], "2.0.0");
    let expired = stage["ticket"].as_str().unwrap();
    assert_eq!(repo.install(revision - 1, expired).unwrap_err().code, "REVISION_CONFLICT");
    assert_eq!(repo.install(revision, expired).unwrap_err().code, "CANCELLED");
    assert_eq!(entry(&repo, &id).candidate.as_ref(), Some(&pending));
    let stage = fixture.inspect(&mut repo, &manifest, script).unwrap();
    repo.discard_update(revision, &id, &pending).unwrap();
    let ticket = stage["ticket"].as_str().unwrap();
    assert_eq!(repo.install(repo.state.revision, ticket).unwrap_err().code, "REVISION_CONFLICT");
    assert_eq!(repo.install(repo.state.revision, ticket).unwrap_err().code, "CANCELLED");
    assert!(entry(&repo, &id).candidate.is_none());
    let next = fixture.install(&mut repo, &manifest, script);
    let migrated = repo.preview_update_settings(repo.state.revision, &id, &next).unwrap();
    assert_eq!(migrated.settings.values["dense"], true);
    assert_eq!(entry(&repo, &id).current.as_ref(), Some(&current));
}

#[tokio::test]
#[ignore = "requires a built NanoMusic worker executable"]
async fn disabling_other_packages_and_safe_mode_fence_a_late_enable_commit() {
    let fixture = Fixture::new();
    let mut repo = fixture.open();
    let worker = std::env::var_os("NANOMUSIC_WORKER_TEST_EXE").unwrap();
    repo.sources.use_test_worker(WorkerPool::with_executable(worker.into()));
    let mut manifest: Value = serde_json::from_str(include_str!(
        "../../../../../examples/plugins/lrclib/manifest.json"
    )).unwrap();
    let script = Some(include_str!("../../../../../examples/plugins/lrclib/source.js"));
    let id = manifest["id"].as_str().unwrap().to_owned();
    let digest = fixture.install(&mut repo, &manifest, script);
    manifest["id"] = json!("com.example.independent");
    let other = fixture.install(&mut repo, &manifest, script);
    let domains = vec!["lrclib.net".to_owned()];
    let (call, approval) = repo.prepare_source_enable(
        repo.state.revision, "com.example.independent", &other, domains.clone(), vec![],
    ).unwrap().split();
    repo.finish_source_enable(approval, call.wait().await).unwrap();
    let (call, approval) = repo.prepare_source_enable(
        repo.state.revision, &id, &digest, domains, vec![],
    ).unwrap().split();
    let ready = call.wait().await;
    assert!(ready.is_ok());
    repo.toggle(repo.state.revision, "com.example.independent", false).unwrap();
    repo.safe(repo.state.revision, true).unwrap();
    repo.safe(repo.state.revision, false).unwrap();
    assert_eq!(repo.finish_source_enable(approval, ready).unwrap_err().code, "CANCELLED");
    assert!(!entry(&repo, &id).enabled);
    assert!(entry(&repo, &id).versions[0].grants.is_empty());
    assert!(!entry(&repo, "com.example.independent").enabled);
}

#[test]
#[cfg(all(any(debug_assertions, feature = "plugin-updates"), any(debug_assertions, feature = "plugin-audio")))]
fn upgrade_impact_includes_unused_sources_and_methods_even_on_the_same_domain() {
    let fixture = Fixture::new();
    let mut repo = fixture.open();
    let mut manifest: Value = serde_json::from_str(include_str!(
        "../../../../../examples/plugins/audio-demo/manifest.json"
    )).unwrap();
    let script = Some(include_str!("../../../../../examples/plugins/audio-demo/source.js"));
    let id = manifest["id"].as_str().unwrap().to_owned();
    let mut retired = manifest["contributions"][0].clone();
    retired["id"] = json!("retired");
    manifest["contributions"].as_array_mut().unwrap().push(retired);
    fixture.install(&mut repo, &manifest, script);
    manifest["version"] = json!("2.0.0");
    manifest["author"]["name"] = json!("Another author");
    manifest["hostApi"]["minMinor"] = json!(1);
    manifest["contributions"][0]["dataVersion"] = json!(2);
    manifest["contributions"][0]["readableDataVersions"] = json!([1]);
    manifest["contributions"][0]["formats"] = json!(["flac","mp3"]);
    manifest["contributions"][1] = json!({
        "type":"source.lyrics","id":"lyrics","name":{"en":"Lyrics"},"dataVersion":1
    });
    let next = fixture.install(&mut repo, &manifest, script);
    let result = repo.preview_update_settings(repo.state.revision, &id, &next).unwrap();
    let review = serde_json::to_value(result).unwrap();
    assert_eq!(review["tasks"]["missingSource"], 0);
    let impact = &review["impact"];
    assert_eq!(impact["current"]["hostApi"], "2.0");
    assert_eq!(impact["current"]["networkMethods"], json!(["get"]));
    assert_eq!(impact["candidate"]["hostApi"], "2.1");
    assert_eq!(impact["candidate"]["networkMethods"], json!(["get","redirect"]));
    assert_eq!(impact["candidate"]["author"], "Another author");
    let changes = &impact["contributions"];
    assert_eq!(changes[0]["before"]["dataVersion"], 1);
    assert_eq!(changes[0]["after"]["dataVersion"], 2);
    assert_eq!(changes[0]["after"]["readableDataVersions"], json!([1]));
    assert_eq!(changes[0]["after"]["formats"], json!(["mp3","flac"]));
    assert_eq!(changes[1]["id"], "retired");
    assert!(changes[1]["after"].is_null());
    assert_eq!(changes[2]["kind"], "source.lyrics");
    assert!(changes[2]["before"].is_null());
}

#[test]
#[cfg(all(any(debug_assertions, feature = "plugin-updates"), any(debug_assertions, feature = "plugin-audio")))]
fn bundled_upgrade_stages_without_installing_or_approving_the_new_version() {
    let fixture = Fixture::new();
    let mut repo = fixture.open();
    let mut manifest: Value = serde_json::from_str(include_str!(
        "../../../../../examples/plugins/bilibili-audio/manifest.json"
    )).unwrap();
    manifest["version"] = json!("1.0.0");
    let id = manifest["id"].as_str().unwrap();
    let script = include_str!("../../../../../examples/plugins/bilibili-audio/source.js");
    let old = fixture.install(&mut repo, &manifest, Some(script));
    let catalog = repo.snapshot()["runtime"]["bundledPackages"][0].clone();
    assert_eq!(catalog["action"], "update");
    let digest = catalog["digest"].as_str().unwrap();
    let staged = repo.inspect_bundled(digest).unwrap();
    assert!(entry(&repo, id).candidate.is_none());
    repo.install(repo.state.revision, staged["ticket"].as_str().unwrap()).unwrap();
    assert_eq!(entry(&repo, id).current.as_ref(), Some(&old));
    assert_eq!(entry(&repo, id).candidate.as_deref(), Some(digest));
    assert!(entry(&repo, id).versions.iter().all(|v| v.grants.is_empty() && v.media_grants.is_empty()));
    assert!(repo.snapshot()["runtime"]["bundledPackages"][0]["action"].is_null());
    repo.preview_update_settings(repo.state.revision, id, digest).unwrap();
}

#[test]
#[cfg(any(debug_assertions, feature = "plugin-updates"))]
fn theme_adding_lyrics_shows_new_authority_without_existing_tasks() {
    let fixture = Fixture::new();
    let mut repo = fixture.open();
    let mut manifest = harbor();
    let id = manifest["id"].as_str().unwrap().to_owned();
    fixture.install(&mut repo, &manifest, None);
    let lyrics: Value = serde_json::from_str(include_str!(
        "../../../../../examples/plugins/lrclib/manifest.json"
    )).unwrap();
    manifest["version"] = json!("2.0.0");
    for key in ["entry", "networkDomains", "permissions"] {
        manifest[key] = lyrics[key].clone();
    }
    manifest["contributions"].as_array_mut().unwrap().push(lyrics["contributions"][0].clone());
    let script = include_str!("../../../../../examples/plugins/lrclib/source.js");
    let next = fixture.install(&mut repo, &manifest, Some(script));
    let review = repo.preview_update_settings(repo.state.revision, &id, &next).unwrap();
    let impact = serde_json::to_value(&review.impact).unwrap();
    assert_eq!(impact["current"]["networkMethods"], json!([]));
    assert_eq!(impact["candidate"]["networkMethods"], json!(["get"]));
    let changes = impact["contributions"].as_array().unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0]["kind"], "source.lyrics");
    assert!(changes[0]["before"].is_null());
    let denied = repo.begin_update(
        repo.state.revision, &id, &next, &review.review_id, vec![], vec![], Map::new(),
    );
    assert_eq!(denied.err().unwrap().code, "PERMISSION_DENIED");
}

#[test]
#[cfg(any(debug_assertions, feature = "plugin-updates"))]
fn detached_review_rechecks_the_ledger_without_rejecting_byte_progress() {
    use crate::extensions::repository::audio::tests::queue_test_downloads;

    let fixture = Fixture::new();
    let mut repo = fixture.open();
    let mut manifest = harbor();
    let id = manifest["id"].as_str().unwrap().to_owned();
    fixture.install(&mut repo, &manifest, None);
    manifest["version"] = json!("2.0.0");
    let digest = fixture.install(&mut repo, &manifest, None);
    let task = queue_test_downloads(&mut repo, &id);
    let revision = repo.state.revision;
    let store = RepoHandle::new(repo);
    let preview = store.preview_update(revision, &id, &digest).unwrap();
    assert_eq!(preview.tasks.active, 128);

    let read = || store.evaluate_tasks(revision, &id, &digest).unwrap().unwrap();
    let progress = read();
    store.with(|repo| {
        repo.db.execute("UPDATE audio_tasks SET downloaded=12 WHERE id=?1", [&task]).unwrap();
        let latest = repo.preview_reviewed(revision, &id, &digest, Some(progress))?;
        assert_eq!(latest.review_id, preview.review_id);
        Ok(())
    }).unwrap();

    let pending = read();
    store.with(|repo| {
        repo.db.execute("UPDATE audio_tasks SET state='paused' WHERE id=?1", [&task]).unwrap();
        let result = repo.begin_reviewed(revision, &id, &digest, &preview.review_id,
            vec![], vec![], Map::new(), Some(pending));
        assert_eq!(result.err().unwrap().code, "REVISION_CONFLICT");
        assert_eq!(repo.state.revision, revision);
        assert!(repo.state.plugin_updates.is_empty());
        Ok(())
    }).unwrap();

    let paused = read();
    let other = rusqlite::Connection::open(fixture.0.join("repo.sqlite")).unwrap();
    other.execute("UPDATE audio_tasks SET state='queued' WHERE id=?1", [&task]).unwrap();
    let latest = store.with(|repo| repo.preview_reviewed(revision, &id, &digest, Some(paused))).unwrap();
    assert_eq!(latest.tasks.active, 128);
}

#[test]
#[cfg(any(debug_assertions, all(feature = "plugin-audio", feature = "plugin-updates")))]
fn checkpoints_only_reuse_reviews_when_resumption_is_unchanged() {
    use crate::extensions::repository::audio::{ledger, tests::queue_test_downloads};

    let fixture = Fixture::new();
    let mut repo = fixture.open();
    let mut manifest: Value = serde_json::from_str(include_str!(
        "../../../../../examples/plugins/audio-demo/manifest.json"
    )).unwrap();
    let script = Some(include_str!("../../../../../examples/plugins/audio-demo/source.js"));
    let id = manifest["id"].as_str().unwrap().to_owned();
    manifest["contributions"][0]["id"] = json!("audio");
    manifest["contributions"][0]["formats"] = json!(["m4a"]);
    fixture.install(&mut repo, &manifest, script);
    manifest["version"] = json!("2.0.0");
    let digest = fixture.install(&mut repo, &manifest, script);
    let task = queue_test_downloads(&mut repo, &id);
    let current = ledger::claim(&repo.db, &task).unwrap();
    ledger::begin_transfer(&repo.db, &current, &ledger::Validator {
        etag: "W/\"weak\"".into(), stream_key: "stream".into(), resource: "fixture".into(), total: 100,
    }).unwrap();
    let revision = repo.state.revision;
    let store = RepoHandle::new(repo);
    let read = || store.evaluate_tasks(revision, &id, &digest).unwrap().unwrap();
    let partial = ledger::Partial { file_id: "test".into(), hash: "test".into() };
    let initial = store.preview_update(revision, &id, &digest).unwrap();
    assert_eq!(initial.tasks.resumable, 128);
    let pending = read();
    store.with(|repo| {
        repo.checkpoint_download(&task, current.attempt, 10, &partial)?;
        assert_ne!(pending.changes, repo.ledger_version()?);
        let result = repo.begin_reviewed(revision, &id, &digest, &initial.review_id,
            vec!["interactive-examples.mdn.mozilla.net".into()], vec![], Map::new(), Some(pending));
        assert_eq!(result.err().unwrap().code, "REVISION_CONFLICT");
        assert!(repo.state.plugin_updates.is_empty());
        Ok(())
    }).unwrap();

    let middle = read();
    assert_eq!(middle.impact.reparse, 1);
    store.with(|repo| {
        repo.checkpoint_download(&task, current.attempt, 20, &partial)?;
        assert!(repo.checkpoint_download(&task, current.attempt + 1, 30, &partial).is_err());
        assert_eq!(middle.changes, repo.ledger_version()?);
        repo.checkpoint_download(&task, current.attempt, 100, &partial)?;
        assert_ne!(middle.changes, repo.ledger_version()?);
        let finished = repo.preview_reviewed(revision, &id, &digest, Some(middle))?;
        assert_eq!(finished.tasks.resumable, 128);
        assert_eq!(finished.review_id, initial.review_id);
        Ok(())
    }).unwrap();
}
