use super::{authority::ThemeAuthority, package::*};
use serde_json::json;
use std::{
    fs,
    io::{Cursor, Write},
    path::{Path, PathBuf},
};
struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let p = std::env::temp_dir().join(format!(
            "nano-theme-test-{}",
            super::authority::nonce().unwrap()
        ));
        fs::create_dir(&p).unwrap();
        Self(p)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn example(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../examples/themes")
        .join(name)
}
fn archive(entries: Vec<(String, Vec<u8>)>) -> Vec<u8> {
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in entries {
        writer
            .start_file(
                name,
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Deflated),
            )
            .unwrap();
        writer.write_all(&bytes).unwrap();
    }
    writer.finish().unwrap().into_inner()
}
fn zip_result(entries: Vec<(String, Vec<u8>)>) -> Result<InspectedPackage> {
    let temp = Temp::new();
    let p = temp.0.join("theme.nmtheme");
    fs::write(&p, archive(entries)).unwrap();
    inspect_package(&p)
}
#[test]
fn examples_inspect_and_archive_digest_is_content_based() {
    for name in ["skin-minimal", "video-spectrum", "integrated-lyrics"] {
        let dir = inspect_package(&example(name)).unwrap();
        let entries = dir
            .content
            .iter()
            .map(|(name, data)| (name.clone(), data.as_ref().clone()))
            .collect();
        let packed = zip_result(entries).unwrap();
        assert_eq!(dir.report.digest, packed.report.digest);
        assert_eq!(dir.report.files.len(), packed.report.files.len());
    }
}
#[test]
fn unsafe_paths_and_links_are_rejected() {
    for value in [
        "../secret",
        "/tmp/file",
        "x/../y",
        "x\\y",
        "x:y",
        "CON.txt",
        "lpt9/a",
        "a//b",
        "a.",
        "a ",
        "e\u{301}.png",
    ] {
        assert!(safe_path(value).is_err(), "{value}");
        assert!(zip_result(vec![(value.into(), b"x".to_vec())]).is_err());
    }
    #[cfg(unix)]
    {
        let tmp = Temp::new();
        std::os::unix::fs::symlink(
            example("skin-minimal").join("manifest.json"),
            tmp.0.join("manifest.json"),
        )
        .unwrap();
        assert!(inspect_package(&tmp.0).is_err());
        fs::remove_file(tmp.0.join("manifest.json")).unwrap();
        fs::hard_link(
            example("skin-minimal").join("manifest.json"),
            tmp.0.join("manifest.json"),
        )
        .unwrap();
        assert!(inspect_package(&tmp.0).is_err());
    }
}
#[test]
fn archive_case_conflicts_including_implicit_directories_and_special_files() {
    for names in [
        ["manifest.json", "MANIFEST.json"],
        ["A/one.txt", "a/two.txt"],
        ["a.txt", "a.txt/b.txt"],
    ] {
        assert!(zip_result(
            names
                .iter()
                .map(|n| (n.to_string(), b"{}".to_vec()))
                .collect()
        )
        .is_err());
    }
    let tmp = Temp::new();
    let path = tmp.0.join("linked.nmtheme");
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    writer
        .add_symlink(
            "manifest.json",
            "../secret",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
    fs::write(&path, writer.finish().unwrap().into_inner()).unwrap();
    assert!(inspect_package(&path).is_err());
}
#[test]
fn disallowed_nested_archives_scripts_and_corrupt_media() {
    for (name, bytes) in [
        ("script.js", b"alert(1)".to_vec()),
        ("nested.nmtheme", b"PK".to_vec()),
        ("image.png", b"not an image".to_vec()),
        ("loop.mp4", b"not a video".to_vec()),
        ("manifest.json", b"{invalid".to_vec()),
    ] {
        let entries = if name == "manifest.json" {
            vec![(name.into(), bytes)]
        } else {
            vec![
                ("manifest.json".into(), b"{}".to_vec()),
                (name.into(), bytes),
            ]
        };
        assert!(zip_result(entries).is_err());
    }
    let source = fs::read(example("video-spectrum").join("assets/loop.mp4")).unwrap();
    let mut bytes = source.clone();
    let stts = bytes.windows(4).position(|w| w == b"stts").unwrap();
    bytes[stts + 16..stts + 20].copy_from_slice(&0u32.to_be_bytes());
    assert!(zip_result(vec![
        ("manifest.json".into(), b"{}".to_vec()),
        ("loop.mp4".into(), bytes)
    ])
    .is_err());
    let mut bytes = source;
    bytes.truncate(bytes.len() - 12);
    assert!(zip_result(vec![
        ("manifest.json".into(), b"{}".to_vec()),
        ("loop.mp4".into(), bytes)
    ])
    .is_err());
}
#[test]
fn zip_count_text_and_expansion_limits() {
    assert!(zip_result(
        (0..1025)
            .map(|i| (format!("file{i}.txt"), Vec::new()))
            .collect()
    )
    .is_err());
    assert!(zip_result(vec![("manifest.json".into(), vec![b' '; 262145])]).is_err());
    let tmp = Temp::new();
    let path = tmp.0.join("large.nmtheme");
    let mut writer = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
    writer
        .start_file(
            "large.txt",
            zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated),
        )
        .unwrap();
    let chunk = [0u8; 65536];
    for _ in 0..1025 {
        writer.write_all(&chunk).unwrap();
    }
    writer.finish().unwrap();
    assert_eq!(inspect_package(&path).err().unwrap().code, "RESOURCE_LIMIT");
}
fn authority() -> ThemeAuthority {
    ThemeAuthority::new(inspect_package(&example("integrated-lyrics")).unwrap())
}
#[test]
fn native_authority_binds_caller_digest_grants_and_owned_handles() {
    let mut host = authority();
    let digest = host.report().digest.clone();
    let required = vec!["assets.read-own".into(), "settings.own".into()];
    assert!(host.open("main", "bad-digest", &required).is_err());
    assert!(host.open("main", &digest, &[]).is_err());
    assert!(host
        .open("main", &digest, &["library.write".into()])
        .is_err());
    let session = host.open("main", &digest, &required).unwrap();
    assert!(host.asset("other", &session, "assets/poster.png").is_err());
    assert!(host.asset("main", "forged", "assets/poster.png").is_err());
    assert!(host.asset("main", &session, "../secret").is_err());
    assert!(host.asset("main", &session, "manifest.json").is_err());
    let handle = host.asset("main", &session, "assets/poster.png").unwrap();
    assert_eq!(
        host.read("main", &session, &handle.handle, 0, 8).unwrap(),
        b"\x89PNG\r\n\x1a\n"
    );
    assert!(host.read("main", &session, "guessed", 0, 8).is_err());
    assert!(host
        .read("main", &session, &handle.handle, 0, 1048577)
        .is_err());
    let other = host.open("main", &digest, &required).unwrap();
    assert!(host.read("main", &other, &handle.handle, 0, 8).is_err());
    assert!(host
        .write_settings("other", &session, json!({"text-size":40}))
        .is_err());
    assert!(host
        .write_settings("main", &session, json!({"file":"/private"}))
        .is_err());
    assert!(host
        .write_settings("main", &session, json!({"text-size":1000}))
        .is_err());
    host.write_settings("main", &session, json!({"text-size":40}))
        .unwrap();
    for op in [
        "invoke",
        "play",
        "open_macos_settings",
        "emit",
        "fetch",
        "install",
    ] {
        assert!(host
            .command("main", &json!({"op":op,"session":session}))
            .is_err());
    }
    host.revoke("main", &session).unwrap();
    assert!(host.read("main", &session, &handle.handle, 0, 8).is_err());
    host.revoke("main", &session).unwrap();
    let mut second = authority();
    assert!(second.read("main", &other, &handle.handle, 0, 8).is_err());
}
#[test]
fn native_authority_rate_and_session_limits() {
    let mut host = authority();
    let digest = host.report().digest.clone();
    let grants = vec!["assets.read-own".into(), "settings.own".into()];
    let session = host.open("main", &digest, &grants).unwrap();
    for _ in 0..256 {
        host.asset("main", &session, "assets/poster.png").unwrap();
    }
    assert_eq!(
        host.asset("main", &session, "assets/poster.png")
            .err()
            .unwrap()
            .code,
        "RESOURCE_LIMIT"
    );
    for _ in 1..8 {
        host.open("main", &digest, &grants).unwrap();
    }
    assert!(host.open("main", &digest, &grants).is_err());
}

#[test]
fn native_asset_cleanup_preserves_handle_and_read_limits() {
    let mut package = inspect_package(&example("integrated-lyrics")).unwrap();
    let original = package.report.files.iter().find(|f| f.path == "assets/poster.png").unwrap().clone();
    let content = package.content[&original.path].clone();
    for n in 0..128 {
        let mut file = original.clone();
        file.path = format!("assets/boundary-{n}.png");
        package.content.insert(file.path.clone(), content.clone());
        package.report.files.push(file);
    }
    let mut host = ThemeAuthority::new(package);
    let digest = host.report().digest.clone();
    let grants = vec!["assets.read-own".into(), "settings.own".into()];
    let token = host.open("main", &digest, &grants).unwrap();
    let other = host.open("main", &digest, &grants).unwrap();
    let handles: Vec<_> = (0..64).map(|n|host.asset("main",&token,&format!("assets/boundary-{n}.png")).unwrap()).collect();
    assert_eq!(host.asset("main",&token,"assets/boundary-64.png").err().unwrap().code,"RESOURCE_LIMIT");
    assert!(host.release_asset("other",&token,&handles[0].handle).is_err());
    assert!(host.release_asset("main",&other,&handles[0].handle).is_err());
    host.release_asset("main",&token,&handles[0].handle).unwrap();
    assert!(host.read("main",&token,&handles[0].handle,0,8).is_err());
    assert!(host.release_asset("main",&token,&handles[0].handle).is_err());
    host.asset("main",&token,"assets/boundary-64.png").unwrap();
    host.revoke("main",&token).unwrap();
    assert!(host.release_asset("main",&token,&handles[1].handle).is_err());
    // Exactly 256 acquisition/read requests; cleanup consumes no data quota.
    for n in 0..128 {
        let h=host.asset("main",&other,&format!("assets/boundary-{n}.png")).unwrap();
        assert_eq!(host.read("main",&other,&h.handle,0,8).unwrap(),b"\x89PNG\r\n\x1a\n");
        host.release_asset("main",&other,&h.handle).unwrap();
    }
    assert_eq!(host.asset("main",&other,"assets/boundary-0.png").err().unwrap().code,"RESOURCE_LIMIT");
}

#[test]
fn archive_crc_and_unix_backslash_names_are_rejected() {
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, text) in [("manifest.json", "{}"), ("note.txt", "FIRST")] {
        writer
            .start_file(
                name,
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Stored),
            )
            .unwrap();
        writer.write_all(text.as_bytes()).unwrap();
    }
    let mut archive = writer.finish().unwrap().into_inner();
    let offset = archive.windows(5).position(|w| w == b"FIRST").unwrap();
    archive[offset] = b'L';
    let temp = Temp::new();
    let zip = temp.0.join("broken.nmtheme");
    fs::write(&zip, archive).unwrap();
    let error = inspect_package(&zip).err().unwrap();
    assert!(error.message.contains("integrity"));
    #[cfg(unix)]
    {
        let root = temp.0.join("folder");
        fs::create_dir(&root).unwrap();
        fs::write(root.join("manifest.json"), "{}").unwrap();
        fs::write(root.join("bad\\name.txt"), "x").unwrap();
        assert!(inspect_package(&root).is_err());
    }
}

fn local_repo(temp: &Temp) -> super::repository::Repository {
    super::repository::Repository::open(&temp.0.join("repo/state.sqlite")).unwrap()
}
fn install_local(r: &mut super::repository::Repository, path: &Path) -> String {
    let staged = r.inspect(path).unwrap();
    let digest = staged["report"]["digest"].as_str().unwrap().to_owned();
    r.install(r.state.revision, staged["ticket"].as_str().unwrap())
        .unwrap();
    digest
}
fn approve(r: &mut super::repository::Repository, digest: &str) {
    let p = r
        .state
        .packages
        .iter()
        .find(|p| p.versions.iter().any(|v| v.digest == digest))
        .unwrap()
        .clone();
    let v = p.versions.iter().find(|v| v.digest == digest).unwrap();
    let report = &r.snapshot()["reports"][digest];
    let m: serde_json::Value = serde_json::from_str(
        report["files"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["path"] == "manifest.json")
            .unwrap()["text"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    let grants = m["capabilities"]["required"]
        .as_array()
        .unwrap()
        .iter()
        .chain(m["capabilities"]["optional"].as_array().unwrap())
        .filter_map(|v| v.as_str())
        .filter(|s| *s != "artwork.current")
        .map(str::to_owned)
        .collect();
    r.configure(r.state.revision, &p.id, digest, grants, v.settings.clone())
        .unwrap();
    let trial = r.begin(r.state.revision, &p.id, digest, true).unwrap();
    r.finish(
        r.state.revision,
        trial["instance"].as_str().unwrap(),
        true,
        "",
    )
    .unwrap();
}
fn changed_example(temp: &Temp, version: &str) -> std::path::PathBuf {
    let dir = temp.0.join(version);
    fs::create_dir(&dir).unwrap();
    for (name, bytes) in inspect_package(&example("skin-minimal")).unwrap().content {
        fs::write(dir.join(name), bytes.as_slice()).unwrap();
    }
    let p = dir.join("manifest.json");
    let mut m: serde_json::Value = serde_json::from_slice(&fs::read(&p).unwrap()).unwrap();
    m["version"] = json!(version);
    fs::write(p, serde_json::to_vec(&m).unwrap()).unwrap();
    dir
}
#[test]
fn local_install_is_inactive_idempotent_and_does_not_modify_source() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let d = install_local(&mut r, &example("skin-minimal"));
    assert!(!r.state.packages[0].enabled);
    assert!(r.state.packages[0].current.is_none());
    let revision = r.state.revision;
    assert_eq!(d, install_local(&mut r, &example("skin-minimal")));
    assert_eq!(r.state.revision, revision);
    r.remove(revision, &r.state.packages[0].id.clone()).unwrap();
    assert!(example("skin-minimal").join("manifest.json").exists());
    assert_eq!(r.snapshot()["reports"], json!({}));
}
#[test]
fn staging_is_an_immutable_snapshot_and_never_half_installed() {
    let t = Temp::new();
    let dir = changed_example(&t, "1.0.1");
    let mut r = local_repo(&t);
    let staged = r.inspect(&dir).unwrap();
    fs::write(dir.join("skin.json"), b"{}").unwrap();
    assert!(r.state.packages.is_empty());
    let digest = staged["report"]["digest"].as_str().unwrap();
    r.install(r.state.revision, staged["ticket"].as_str().unwrap())
        .unwrap();
    assert_eq!(r.state.packages[0].candidate.as_deref(), Some(digest));
    drop(r);
    let r = local_repo(&t);
    assert!(!r.state.safe_mode);
    assert!(r.snapshot()["reports"][digest].is_object());
}
#[test]
fn local_version_permissions_settings_and_rollback_keep_snapshots() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let old = install_local(&mut r, &example("skin-minimal"));
    approve(&mut r, &old);
    let id = r.state.packages[0].id.clone();
    r.configure(
        r.state.revision,
        &id,
        &old,
        vec!["settings.own".into()],
        json!({"accent":"#abcdef"}),
    )
    .unwrap();
    let new = install_local(&mut r, &changed_example(&t, "1.0.1"));
    assert_eq!(r.state.packages[0].current.as_deref(), Some(old.as_str()));
    assert!(r.begin(r.state.revision, &id, &new, true).is_err());
    approve(&mut r, &new);
    assert_eq!(r.state.packages[0].previous.as_deref(), Some(old.as_str()));
    let trial = r.begin(r.state.revision, &id, &old, true).unwrap();
    r.finish(
        r.state.revision,
        trial["instance"].as_str().unwrap(),
        true,
        "",
    )
    .unwrap();
    assert_eq!(r.state.packages[0].current.as_deref(), Some(old.as_str()));
    assert_eq!(
        r.state.packages[0]
            .versions
            .iter()
            .find(|v| v.digest == old)
            .unwrap()
            .settings["accent"],
        "#abcdef"
    );
    assert_eq!(r.state.packages[0].previous.as_deref(), Some(new.as_str()));
}
#[test]
fn local_recovery_only_marks_unfinished_activation_and_preserves_desired() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let d = install_local(&mut r, &example("skin-minimal"));
    approve(&mut r, &d);
    let id = r.state.packages[0].id.clone();
    r.select(r.state.revision, json!({"saved":"choice"}))
        .unwrap();
    let opened = r.begin(r.state.revision, &id, &d, false).unwrap();
    drop(r);
    let mut r = local_repo(&t);
    assert!(r.state.safe_mode);
    assert_eq!(r.state.desired, json!({"saved":"choice"}));
    assert!(!r.state.packages[0].quarantined);
    assert!(r.begin(r.state.revision, &id, &d, false).is_err());
    r.safe(r.state.revision, false).unwrap();
    let next = r.begin(r.state.revision, &id, &d, false).unwrap();
    r.close(next["instance"].as_str().unwrap()).unwrap();
    assert!(r
        .asset(opened["instance"].as_str().unwrap(), "a.png")
        .is_err());
    drop(r);
    assert!(!local_repo(&t).state.safe_mode);
}
#[test]
fn local_three_failures_quarantine_until_explicit_retry() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let d = install_local(&mut r, &example("skin-minimal"));
    approve(&mut r, &d);
    let id = r.state.packages[0].id.clone();
    for n in 1..=3 {
        let trial = r.begin(r.state.revision, &id, &d, false).unwrap();
        r.finish(
            r.state.revision,
            trial["instance"].as_str().unwrap(),
            false,
            "DECODE_FAILED",
        )
        .unwrap();
        assert_eq!(r.state.packages[0].failures, n);
    }
    assert!(r.state.packages[0].quarantined);
    assert!(r.begin(r.state.revision, &id, &d, false).is_err());
    r.toggle(r.state.revision, &id, true).unwrap();
    assert!(!r.state.packages[0].quarantined);
}
#[test]
fn local_revocation_invalidates_native_instances_before_next_access() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let d = install_local(&mut r, &example("video-spectrum"));
    approve(&mut r, &d);
    let id = r.state.packages[0].id.clone();
    let opened = r.begin(r.state.revision, &id, &d, false).unwrap();
    let instance = opened["instance"].as_str().unwrap();
    r.asset(instance, "assets/poster.png").unwrap();
    let settings = r.state.packages[0].versions[0].settings.clone();
    r.configure(r.state.revision, &id, &d, vec![], settings)
        .unwrap();
    assert!(r.asset(instance, "assets/poster.png").is_err());
    assert_eq!(
        r.begin(r.state.revision, &id, &d, false).unwrap_err().code,
        "PERMISSION_DENIED"
    );
}
#[test]
fn local_revision_conflict_cannot_overwrite_selection() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let old = r.state.revision;
    r.select(old, json!({"choice":1})).unwrap();
    assert_eq!(
        r.select(old, json!({"choice":2})).unwrap_err().code,
        "REVISION_CONFLICT"
    );
    assert_eq!(r.state.desired, json!({"choice":1}));
}
#[test]
fn local_install_storage_failure_rolls_back_files_and_index() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let path = t.0.join("repo/state.sqlite");
    let db = rusqlite::Connection::open(path).unwrap();
    db.execute_batch("CREATE TRIGGER inject_failure BEFORE INSERT ON files BEGIN SELECT RAISE(ABORT,'injected disk failure'); END;").unwrap();
    let stage = r.inspect(&example("skin-minimal")).unwrap();
    assert!(r
        .install(r.state.revision, stage["ticket"].as_str().unwrap())
        .is_err());
    assert!(r.state.packages.is_empty());
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM versions", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
    drop(r);
    assert!(local_repo(&t).state.packages.is_empty());
}
#[test]
fn local_trial_commit_failure_recovers_complete_old_version() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let old = install_local(&mut r, &example("skin-minimal"));
    approve(&mut r, &old);
    let new = install_local(&mut r, &changed_example(&t, "1.0.1"));
    let id = r.state.packages[0].id.clone();
    let settings = r.state.packages[0]
        .versions
        .iter()
        .find(|v| v.digest == new)
        .unwrap()
        .settings
        .clone();
    r.configure(
        r.state.revision,
        &id,
        &new,
        vec!["settings.own".into()],
        settings,
    )
    .unwrap();
    let opened = r.begin(r.state.revision, &id, &new, true).unwrap();
    let db = rusqlite::Connection::open(t.0.join("repo/state.sqlite")).unwrap();
    db.execute_batch("CREATE TRIGGER inject_commit BEFORE UPDATE ON state BEGIN SELECT RAISE(ABORT,'injected commit failure'); END;").unwrap();
    assert!(r
        .finish(
            r.state.revision,
            opened["instance"].as_str().unwrap(),
            true,
            ""
        )
        .is_err());
    assert_eq!(r.state.packages[0].current.as_deref(), Some(old.as_str()));
    db.execute_batch("DROP TRIGGER inject_commit;").unwrap();
    drop(r);
    let r = local_repo(&t);
    assert!(r.state.safe_mode);
    assert_eq!(r.state.packages[0].current.as_deref(), Some(old.as_str()));
    assert!(r.state.packages[0].versions.iter().any(|v| v.digest == new));
}
#[test]
fn local_unknown_state_is_read_only_and_does_not_erase_newer_data() {
    let t = Temp::new();
    drop(local_repo(&t));
    let db = rusqlite::Connection::open(t.0.join("repo/state.sqlite")).unwrap();
    db.execute(
        "UPDATE state SET body=?1",
        [r#"{"schemaVersion":99,"newData":"retain"}"#],
    )
    .unwrap();
    let mut r = local_repo(&t);
    assert!(r.state.safe_mode);
    assert!(r.snapshot()["readOnly"].as_bool().unwrap());
    assert!(r.select(0, json!({})).is_err());
    assert!(db
        .query_row("SELECT body FROM state", [], |r| r.get::<_, String>(0))
        .unwrap()
        .contains("retain"));
}
#[test]
fn local_same_version_digest_cannot_be_reused_after_uninstall() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let dir = changed_example(&t, "1.0.0");
    install_local(&mut r, &dir);
    r.remove(r.state.revision, &r.state.packages[0].id.clone())
        .unwrap();
    fs::write(dir.join("LICENSE.txt"), b"Different content").unwrap();
    let stage = r.inspect(&dir).unwrap();
    assert_eq!(
        r.install(r.state.revision, stage["ticket"].as_str().unwrap())
            .unwrap_err()
            .code,
        "VERSION_CONFLICT"
    );
}
#[test]
fn local_corrupted_installed_bytes_are_rejected_before_instance_open() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let d = install_local(&mut r, &example("skin-minimal"));
    approve(&mut r, &d);
    let id = r.state.packages[0].id.clone();
    let db = rusqlite::Connection::open(t.0.join("repo/state.sqlite")).unwrap();
    db.execute(
        "UPDATE files SET body=?1 WHERE path='skin.json'",
        [b"{}".as_slice()],
    )
    .unwrap();
    assert_eq!(
        r.begin(r.state.revision, &id, &d, false).unwrap_err().code,
        "INVALID_PACKAGE"
    );
    assert!(r.state.recovery.is_none());
}
#[test]
fn local_candidate_grants_preserve_current_authority_until_version_commit() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let old = install_local(&mut r, &example("skin-minimal"));
    approve(&mut r, &old);
    let id = r.state.packages[0].id.clone();
    let opened = r.begin(r.state.revision, &id, &old, false).unwrap();
    let instance = opened["instance"].as_str().unwrap();
    let generation = r.state.generation;
    let new = install_local(&mut r, &changed_example(&t, "1.0.1"));
    let settings = r.state.packages[0]
        .versions
        .iter()
        .find(|v| v.digest == new)
        .unwrap()
        .settings
        .clone();
    r.configure(
        r.state.revision,
        &id,
        &new,
        vec!["settings.own".into()],
        settings,
    )
    .unwrap();
    assert_eq!(r.state.generation, generation);
    assert_eq!(r.snapshot()["runtime"]["instances"], 1);
    let trial = r.begin(r.state.revision, &id, &new, true).unwrap();
    r.finish(
        r.state.revision,
        trial["instance"].as_str().unwrap(),
        true,
        "",
    )
    .unwrap();
    assert!(r.healthy(r.state.revision, instance).is_err());
    assert!(r.state.generation > generation);
    assert!(r.state.packages[0].versions.iter().all(|v| v.prepared));
}
#[test]
fn local_stable_activation_resets_failures_without_replacing_instance() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let d = install_local(&mut r, &example("skin-minimal"));
    approve(&mut r, &d);
    let id = r.state.packages[0].id.clone();
    let opened = r.begin(r.state.revision, &id, &d, false).unwrap();
    r.finish(
        r.state.revision,
        opened["instance"].as_str().unwrap(),
        false,
        "TEST_FAILURE",
    )
    .unwrap();
    let opened = r.begin(r.state.revision, &id, &d, false).unwrap();
    let generation = r.state.generation;
    r.healthy(r.state.revision, opened["instance"].as_str().unwrap())
        .unwrap();
    assert_eq!(r.state.packages[0].failures, 0);
    assert_eq!(r.state.generation, generation);
    assert_eq!(r.snapshot()["runtime"]["instances"], 1);
}
#[test]
fn local_optional_retained_settings_never_restore_permissions() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let d = install_local(&mut r, &example("skin-minimal"));
    approve(&mut r, &d);
    let id = r.state.packages[0].id.clone();
    r.configure(
        r.state.revision,
        &id,
        &d,
        vec!["settings.own".into()],
        json!({"accent":"#abcdef"}),
    )
    .unwrap();
    r.remove_with_settings(r.state.revision, &id, true).unwrap();
    assert!(r.state.packages.is_empty());
    assert_eq!(install_local(&mut r, &example("skin-minimal")), d);
    let v = &r.state.packages[0].versions[0];
    assert_eq!(v.settings["accent"], "#abcdef");
    assert!(v.grants.is_empty());
    assert!(!r.state.packages[0].enabled);
    r.remove(r.state.revision, &id).unwrap();
    install_local(&mut r, &example("skin-minimal"));
    assert_eq!(
        r.state.packages[0].versions[0].settings["accent"],
        "#B9A0FF"
    );
}

#[test]
fn coexistence_activation_refuses_legacy_without_losing_installed_versions() {
 let t=Temp::new();let mut r=local_repo(&t);let d=install_local(&mut r,&example("skin-minimal"));approve(&mut r,&d);
 let id=r.state.packages[0].id.clone();let before=serde_json::to_value(&r.state).unwrap();
 assert_eq!(r.begin_coexistent(r.state.revision,&id,&d,false).unwrap_err().code,"INCOMPATIBLE");
 assert_eq!(r.begin_coexistent(r.state.revision,&id,&d,true).unwrap_err().code,"INCOMPATIBLE");
 assert_eq!(before,serde_json::to_value(&r.state).unwrap());
 drop(r);let r=local_repo(&t);assert_eq!(r.state.packages[0].current.as_deref(),Some(d.as_str()));assert!(r.snapshot()["reports"][&d].is_object());
}

#[test]
fn coexistence_runtime_fault_releases_only_failed_instance_until_quarantine() {
 let t=Temp::new();let mut r=local_repo(&t);let d=install_local(&mut r,&example("coexistence-minimal"));approve(&mut r,&d);let id=r.state.packages[0].id.clone();
 let a=r.begin_coexistent(r.state.revision,&id,&d,false).unwrap();let _b=r.begin_coexistent(r.state.revision,&id,&d,false).unwrap();let generation=r.state.generation;
 r.finish(r.state.revision,a["instance"].as_str().unwrap(),false,"RUNTIME_FAILED").unwrap();
 assert_eq!(r.snapshot()["runtime"]["instances"],1);assert_eq!(r.state.generation,generation);assert_eq!(r.state.packages[0].failures,1);assert!(!r.state.packages[0].quarantined);
}

#[test]
fn coexistence_slot_selection_retains_live_authority_and_recovery() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let d = install_local(&mut r, &example("coexistence-minimal"));
    approve(&mut r, &d);
    let id = r.state.packages[0].id.clone();
    let a = r.begin_coexistent(r.state.revision, &id, &d, false).unwrap();
    let b = r.begin_coexistent(r.state.revision, &id, &d, false).unwrap();
    let epoch = r.snapshot()["runtime"]["packageGenerations"][&id].clone();
    let desired = json!({"schemaVersion":2,"skin":null,"effect":null,"lyrics":null,"enabled":{"skin":true,"effect":true,"lyrics":true},"preset":null});
    r.select(r.state.revision, desired).unwrap();
    assert_eq!(r.snapshot()["runtime"]["instances"], 2);
    assert_eq!(r.snapshot()["runtime"]["packageGenerations"][&id], epoch);
    assert!(r.state.recovery.is_some());
    r.healthy(r.state.revision, a["instance"].as_str().unwrap()).unwrap();
    r.close(a["instance"].as_str().unwrap()).unwrap();
    r.healthy(r.state.revision, b["instance"].as_str().unwrap()).unwrap();
    r.toggle(r.state.revision, &id, false).unwrap();
    assert_eq!(r.healthy(r.state.revision, b["instance"].as_str().unwrap()).unwrap_err().code, "CANCELLED");
    assert_ne!(r.snapshot()["runtime"]["packageGenerations"][&id], epoch);
    assert!(serde_json::to_value(&r.state).unwrap()["packages"][0].get("generation").is_none());
}

#[test]
fn revoking_one_package_keeps_another_package_instance_and_epoch() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let first = install_local(&mut r, &example("coexistence-minimal"));
    approve(&mut r, &first);
    let first_id = r.state.packages[0].id.clone();
    let copied = t.0.join("other-package");
    fs::create_dir_all(&copied).unwrap();
    for (name, bytes) in inspect_package(&example("coexistence-minimal")).unwrap().content {
        let path = copied.join(&name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        if name == "manifest.json" {
            let mut value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            value["id"] = json!("dev.other.plugin");
            fs::write(path, serde_json::to_vec(&value).unwrap()).unwrap();
        } else { fs::write(path, bytes.as_slice()).unwrap(); }
    }
    let second = install_local(&mut r, &copied);
    approve(&mut r, &second);
    let a = r.begin_coexistent(r.state.revision, &first_id, &first, false).unwrap();
    let b = r.begin_coexistent(r.state.revision, "dev.other.plugin", &second, false).unwrap();
    let epoch = r.snapshot()["runtime"]["packageGenerations"]["dev.other.plugin"].clone();
    r.toggle(r.state.revision, &first_id, false).unwrap();
    assert_eq!(r.healthy(r.state.revision, a["instance"].as_str().unwrap()).unwrap_err().code, "CANCELLED");
    r.healthy(r.state.revision, b["instance"].as_str().unwrap()).unwrap();
    assert_eq!(r.snapshot()["runtime"]["packageGenerations"]["dev.other.plugin"], epoch);
    r.safe(r.state.revision, true).unwrap();
    assert_eq!(r.healthy(r.state.revision, b["instance"].as_str().unwrap()).unwrap_err().code, "CANCELLED");
}
