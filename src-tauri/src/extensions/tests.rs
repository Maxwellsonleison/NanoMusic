use super::package::*;
use super::repository::PlaybackOutcome::{Closed, Failed};
use serde_json::json;
use std::{
    fs,
    io::{Cursor, Write},
    path::{Path, PathBuf},
};
pub(super) struct Temp(PathBuf);
impl Temp {
    pub(super) fn new() -> Self {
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
fn fixture_entries(directory: &Path) -> Vec<(String, Vec<u8>)> {
    walkdir::WalkDir::new(directory)
        .into_iter()
        .map(|entry| entry.unwrap())
        .filter(|entry| entry.file_type().is_file())
        .map(|entry| {
            let name = entry.path().strip_prefix(directory).unwrap()
                .components().map(|part| part.as_os_str().to_str().unwrap())
                .collect::<Vec<_>>().join("/");
            (name, fs::read(entry.path()).unwrap())
        })
        .collect()
}
fn pack_fixture(temp: &Temp, directory: &Path) -> PathBuf {
    let file = temp.0.join("fixture.nmtheme");
    fs::write(&file, archive(fixture_entries(directory))).unwrap();
    file
}
#[test]
fn examples_inspect_and_archive_digest_is_content_based() {
    for name in ["skin-minimal", "video-spectrum", "integrated-lyrics"] {
        let directory = example(name);
        let mut entries = fixture_entries(&directory);
        let packed = zip_result(entries.clone()).unwrap();
        entries.reverse();
        let reordered = zip_result(entries).unwrap();
        assert_eq!(packed.report.digest, reordered.report.digest);
        if cfg!(any(debug_assertions, feature = "theme-tools", feature = "plugin-sdk")) {
            let inspected = inspect_package(&directory).unwrap();
            assert_eq!(packed.report.digest, inspected.report.digest);
        } else {
            assert_eq!(inspect_package(&directory).err().unwrap().code, "PERMISSION_DENIED");
        }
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
#[test]
fn inspection_reports_hashes_without_exposing_media_bytes() {
    let mut entries = fixture_entries(&example("coexistence-minimal"));
    let poster = fs::read(example("integrated-lyrics").join("assets/poster.png")).unwrap();
    let hash = blake3::hash(&poster).to_hex().to_string();
    for n in 0..128 {
        entries.push((format!("assets/boundary-{n}.png"), poster.clone()));
    }
    let package = zip_result(entries).unwrap();
    let files: Vec<_> = package.report.files.iter().filter(|f| f.mime == "image/png").collect();
    assert_eq!(files.len(), 128);
    for file in files {
        assert_eq!(file.size, poster.len() as u64);
        assert_eq!(file.hash, hash);
        assert!(file.text.is_none());
    }
    let report = serde_json::to_value(package.report).unwrap();
    assert!(report.get("content").is_none());
    assert!(report.get("session").is_none());
}

#[test]
fn configured_grants_can_revoke_but_never_duplicate_or_extend_access() {
    use super::playback_authority::{validate_configured_grants, validate_grants};
    let manifest = json!({"capabilities":{"required":["lyrics.current"], "optional":["artwork.current"]}});
    validate_configured_grants(&manifest, &[]).unwrap();
    assert!(validate_grants(&manifest, &[]).is_err());
    validate_grants(&manifest, &["lyrics.current".into()]).unwrap();
    for denied in [vec!["lyrics.current".into(), "lyrics.current".into()],
                   vec!["artwork.current".into()], vec!["library.write".into()]] {
        assert!(validate_configured_grants(&manifest, &denied).is_err());
    }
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
    super::repository::Repository::open_mode(&temp.0.join("repo/state.sqlite"), false).unwrap()
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
#[test]
fn desktop_capabilities_and_update_preflight_match_the_compiled_build() {
    use super::{DownloadMode, PluginCapabilities, CAPABILITIES};
    for updates in [false, true] {
        for audio in [false, true] {
            let caps = PluginCapabilities::new(true, updates, audio);
            assert_eq!(caps.updates, updates);
            assert_eq!(caps.audio_sources, audio);
            assert_eq!(caps.download_mode, if audio { DownloadMode::Plugin } else { DownloadMode::Legacy });
        }
    }
    let mobile = PluginCapabilities::new(false, true, true);
    assert!(!mobile.updates && !mobile.audio_sources);
    assert_eq!(mobile.download_mode, DownloadMode::Unavailable);
    let temp = Temp::new();
    let mut repo = local_repo(&temp);
    let query: super::commands::Request = serde_json::from_value(json!({"op":"capabilities"})).unwrap();
    assert_eq!(query.execute(&mut repo).unwrap(), json!(CAPABILITIES));
    let runtime = repo.snapshot()["runtime"].clone();
    assert_eq!(runtime["pluginCapabilities"], json!(CAPABILITIES));
    assert!(runtime.get("pluginMediaAndUpdates").is_none());
    assert!(repo.snapshot()["state"].get("effective").is_none());
    assert!(serde_json::from_value::<super::commands::Request>(
        json!({"op":"effective","revision":0,"value":null})
    ).is_err());
    #[cfg(not(debug_assertions))]
    {
        let legacy = pack_fixture(&temp, &example("skin-minimal"));
        assert_eq!(repo.inspect_import(&legacy).unwrap_err().code, "INCOMPATIBLE");
        assert_eq!(repo.inspect_import(&example("skin-minimal")).unwrap_err().code, "INCOMPATIBLE");
    }

    let mut theme: serde_json::Value = serde_json::from_str(include_str!(
        "../../../examples/plugins/harbor/manifest.json"
    )).unwrap();
    let initial = repo.inspect_import(&harbor_archive(&temp, &theme)).unwrap();
    repo.install(repo.state.revision, initial["ticket"].as_str().unwrap()).unwrap();
    // Reimporting the installed digest still works without updates.
    repo.inspect(&harbor_archive(&temp, &theme)).unwrap();
    let revision = repo.state.revision;
    theme["version"] = json!("2.0.0");
    let preview = repo.inspect(&harbor_archive(&temp, &theme));
    assert_eq!(repo.state.revision, revision);
    if CAPABILITIES.updates {
        let ticket = preview.unwrap()["ticket"].as_str().unwrap().to_owned();
        repo.install(revision, &ticket).unwrap();
        assert!(repo.state.packages[0].candidate.is_some());
        theme["version"] = json!("0.1.0");
        assert_eq!(repo.inspect(&harbor_archive(&temp, &theme)).unwrap_err().code, "VERSION_CONFLICT");
    } else {
        assert_eq!(preview.unwrap_err().code, "INCOMPATIBLE");
        assert!(repo.state.packages[0].candidate.is_none());
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
#[test]
fn bundled_bilibili_uses_the_archive_digest_and_requires_explicit_installation() {
    use super::commands::Request;
    let temp = Temp::new();
    let mut repo = local_repo(&temp);
    let id = BUNDLED_BILIBILI_ID;
    if !super::CAPABILITIES.audio_sources {
        assert_eq!(repo.snapshot()["runtime"]["bundledPackages"], json!([]));
        assert_eq!(
            Request::InspectBundled { digest: "invalid".into() }
                .execute(&mut repo)
                .unwrap_err()
                .code,
            "INCOMPATIBLE"
        );
        return;
    }
    let catalog = repo.snapshot()["runtime"]["bundledPackages"][0].clone();
    assert_eq!(catalog["id"], id);
    assert_eq!(catalog["action"], "install");
    let inspect = || Request::InspectBundled { digest: catalog["digest"].as_str().unwrap().into() };
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/plugins/bilibili-audio");
    let archive_path = temp.0.join("bilibili.nmplugin");
    let files = ["manifest.json", "source.js", "icon.png", "LICENSE.txt"]
        .into_iter()
        .map(|name| (name.into(), fs::read(source.join(name)).unwrap()))
        .collect();
    fs::write(&archive_path, archive(files)).unwrap();
    let direct = inspect_package(&archive_path).unwrap().report;
    let preview = inspect().execute(&mut repo).unwrap();
    assert_eq!(preview["report"], serde_json::to_value(direct).unwrap());
    assert!(repo.state.packages.is_empty());
    let cancelled = preview["ticket"].as_str().unwrap();
    repo.discard(cancelled);
    assert!(repo.install(repo.state.revision, cancelled).is_err());

    let staged = inspect().execute(&mut repo).unwrap();
    let ticket = staged["ticket"].as_str().unwrap();
    repo.install(repo.state.revision, ticket).unwrap();
    let installed = &repo.state.packages[0];
    assert_eq!(installed.id, id);
    assert!(!installed.enabled);
    assert!(installed.versions[0].grants.is_empty());
    assert!(installed.versions[0].media_grants.is_empty());
    assert!(repo.snapshot()["runtime"]["bundledPackages"][0]["action"].is_null());
    repo.remove(repo.state.revision, id).unwrap();
    drop(repo);
    assert!(local_repo(&temp).state.packages.is_empty());
}

fn install_local(r: &mut super::repository::Repository, path: &Path) -> String {
    let temp = Temp::new();
    let staged = r.inspect(&pack_fixture(&temp, path)).unwrap();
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
    r.activate(r.state.revision, &p.id, digest, v.settings.clone()).unwrap();
}

fn select_playback(r: &mut super::repository::Repository, id: &str) {
    r.select(r.state.revision, json!({
        "schemaVersion":2, "preset":null, "skin":null,
        "effect":{"kind":"effect","id":"glow","packageId":id},
        "lyrics":{"kind":"lyrics","id":"fade","packageId":id},
        "enabled":{"effect":true,"lyrics":true,"skin":true}
    })).unwrap();
}

fn activate_saved(r: &mut super::repository::Repository, id: &str, digest: &str) -> Result<serde_json::Value> {
    let settings = r.state.packages.iter().find(|p| p.id == id).unwrap()
        .versions.iter().find(|v| v.digest == digest).unwrap().settings.clone();
    r.activate(r.state.revision, id, digest, settings)
}

fn changed_example(temp: &Temp, version: &str) -> std::path::PathBuf {
    let dir = temp.0.join(version);
    if dir.join("manifest.json").exists() { return dir; }
    fs::create_dir(&dir).unwrap();
    for (name, bytes) in fixture_entries(&example("coexistence-minimal")) {
        let destination = dir.join(name);
        fs::create_dir_all(destination.parent().unwrap()).unwrap();
        fs::write(destination, bytes).unwrap();
    }
    let p = dir.join("manifest.json");
    let mut m: serde_json::Value = serde_json::from_slice(&fs::read(&p).unwrap()).unwrap();
    let skin: serde_json::Value = serde_json::from_slice(&fs::read(example("skin-minimal").join("manifest.json")).unwrap()).unwrap();
    m["version"] = json!(version);
    m["id"] = skin["id"].clone();
    m["settings"] = skin["settings"].clone();
    m["capabilities"]["required"] = json!(["settings.own"]);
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
    let archive = pack_fixture(&t, &dir);
    let staged = r.inspect(&archive).unwrap();
    fs::write(&archive, b"corrupt after inspection").unwrap();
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
    let old = install_local(&mut r, &changed_example(&t, "1.0.0"));
    approve(&mut r, &old);
    let id = r.state.packages[0].id.clone();
    select_playback(&mut r, &id);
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
    assert!(activate_saved(&mut r, &id, &new).is_err());
    approve(&mut r, &new);
    assert_eq!(r.snapshot()["runtime"]["instances"], 0);
    assert!(r.state.journal.is_none() && r.state.recovery.is_none());
    assert!(r.activate(r.state.revision, &id, &old, json!({"accent":"#112233"})).is_err());
    assert_eq!(r.state.packages[0].current.as_deref(), Some(new.as_str()));
    assert_eq!(r.state.packages[0].previous.as_deref(), Some(old.as_str()));
    activate_saved(&mut r, &id, &old).unwrap();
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
    let d = install_local(&mut r, &changed_example(&t, "1.0.0"));
    approve(&mut r, &d);
    let id = r.state.packages[0].id.clone();
    select_playback(&mut r, &id);
    let desired = r.state.desired.clone();
    let opened = r.open_playback(r.state.revision, &id, &d, super::repository::PlaybackSlot::Effect).unwrap();
    drop(r);
    let mut r = local_repo(&t);
    assert!(r.state.safe_mode);
    assert_eq!(r.state.desired, desired);
    assert!(!r.state.packages[0].quarantined);
    assert!(r.open_playback(r.state.revision, &id, &d, super::repository::PlaybackSlot::Effect).is_err());
    r.safe(r.state.revision, false).unwrap();
    let next = r.open_playback(r.state.revision, &id, &d, super::repository::PlaybackSlot::Effect).unwrap();
    r.playback_result(next["instance"].as_str().unwrap(), Closed, false).unwrap();
    assert!(r
        .playback_result(opened["instance"].as_str().unwrap(), Failed, false)
        .is_err());
    drop(r);
    assert!(!local_repo(&t).state.safe_mode);
}
#[test]
fn local_three_failures_quarantine_until_explicit_retry() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let d = install_local(&mut r, &changed_example(&t, "1.0.0"));
    approve(&mut r, &d);
    let id = r.state.packages[0].id.clone();
    select_playback(&mut r, &id);
    for n in 1..=3 {
        let trial = r.open_playback(r.state.revision, &id, &d, super::repository::PlaybackSlot::Effect).unwrap();
        r.playback_result(trial["instance"].as_str().unwrap(), Failed, false)
        .unwrap();
        assert_eq!(r.state.packages[0].failures, n);
    }
    assert!(r.state.packages[0].quarantined);
    assert!(r.open_playback(r.state.revision, &id, &d, super::repository::PlaybackSlot::Effect).is_err());
    r.toggle(r.state.revision, &id, true).unwrap();
    assert!(!r.state.packages[0].quarantined);
}
#[test]
fn local_revocation_invalidates_native_instances_before_next_access() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let d = install_local(&mut r, &changed_example(&t, "1.0.0"));
    approve(&mut r, &d);
    let id = r.state.packages[0].id.clone();
    select_playback(&mut r, &id);
    let opened = r.open_playback(r.state.revision, &id, &d, super::repository::PlaybackSlot::Effect).unwrap();
    let instance = opened["instance"].as_str().unwrap();
    assert!(r.playback_active(instance));
    let settings = r.state.packages[0].versions[0].settings.clone();
    r.configure(r.state.revision, &id, &d, vec![], settings)
        .unwrap();
    assert!(r.playback_result(instance, Failed, false).is_err());
    assert_eq!(
        r.open_playback(r.state.revision, &id, &d, super::repository::PlaybackSlot::Effect).unwrap_err().code,
        "PERMISSION_DENIED"
    );
}
#[test]
fn local_revision_conflict_cannot_overwrite_selection() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let old = r.state.revision;
    select_playback(&mut r, "dev.one");
    let selected = r.state.desired.clone();
    assert_eq!(
        r.select(old, json!({"choice":2})).unwrap_err().code,
        "REVISION_CONFLICT"
    );
    assert_eq!(r.state.desired, selected);
}
#[test]
fn playback_selection_protects_unknown_state_and_preset_origin() {
    let temp = Temp::new();
    let mut repo = local_repo(&temp);
    select_playback(&mut repo, "dev.one");
    let mut desired = repo.state.desired.clone();
    let revision = repo.state.revision;
    desired["preset"] = json!("dev.one/unverified");
    assert_eq!(repo.select(revision, desired).unwrap_err().code, "INVALID_REFERENCE");
    let desired = repo.state.desired.clone();
    for saved in [json!({"schemaVersion": 3}), json!({"schemaVersion": 2})] {
        repo.state.desired = saved.clone();
        assert!(repo.select(revision, desired.clone()).is_err());
        assert_eq!(repo.state.desired, saved);
        assert_eq!(repo.state.revision, revision);
    }
    repo.state.desired = json!({"schemaVersion": 1});
    repo.select(revision, desired).unwrap();
}

#[test]
fn local_install_storage_failure_rolls_back_files_and_index() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let path = t.0.join("repo/state.sqlite");
    let db = rusqlite::Connection::open(path).unwrap();
    db.execute_batch("CREATE TRIGGER inject_failure BEFORE INSERT ON files BEGIN SELECT RAISE(ABORT,'injected disk failure'); END;").unwrap();
    let stage = r.inspect(&pack_fixture(&t, &changed_example(&t, "1.0.0"))).unwrap();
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
fn activation_commit_failure_preserves_live_instance_and_old_version() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let old = install_local(&mut r, &changed_example(&t, "1.0.0"));
    approve(&mut r, &old);
    let new = install_local(&mut r, &changed_example(&t, "1.0.1"));
    let id = r.state.packages[0].id.clone();
    select_playback(&mut r, &id);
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
    let opened = r.open_playback(r.state.revision, &id, &old, super::repository::PlaybackSlot::Effect).unwrap();
    let db = rusqlite::Connection::open(t.0.join("repo/state.sqlite")).unwrap();
    db.execute_batch("CREATE TRIGGER inject_commit BEFORE UPDATE ON state BEGIN SELECT RAISE(ABORT,'injected commit failure'); END;").unwrap();
    assert!(activate_saved(&mut r, &id, &new).is_err());
    assert_eq!(r.snapshot()["runtime"]["instances"], 1);
    assert_eq!(r.state.packages[0].current.as_deref(), Some(old.as_str()));
    db.execute_batch("DROP TRIGGER inject_commit;").unwrap();
    assert!(r.playback_active(opened["instance"].as_str().unwrap()));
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
    let stage = r.inspect(&pack_fixture(&t, &dir)).unwrap();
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
    let d = install_local(&mut r, &changed_example(&t, "1.0.0"));
    approve(&mut r, &d);
    let id = r.state.packages[0].id.clone();
    select_playback(&mut r, &id);
    let db = rusqlite::Connection::open(t.0.join("repo/state.sqlite")).unwrap();
    db.execute(
        "UPDATE files SET body=?1 WHERE path='skin.json'",
        [b"{}".as_slice()],
    )
    .unwrap();
    assert_eq!(
        r.open_playback(r.state.revision, &id, &d, super::repository::PlaybackSlot::Effect).unwrap_err().code,
        "INVALID_PACKAGE"
    );
    assert!(r.state.recovery.is_none());
}
#[test]
fn local_candidate_grants_preserve_current_authority_until_version_commit() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let old = install_local(&mut r, &changed_example(&t, "1.0.0"));
    approve(&mut r, &old);
    let id = r.state.packages[0].id.clone();
    select_playback(&mut r, &id);
    let opened = r.open_playback(r.state.revision, &id, &old, super::repository::PlaybackSlot::Effect).unwrap();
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
    activate_saved(&mut r, &id, &new).unwrap();
    assert!(r.playback_result(instance, Failed, false).is_err());
    assert!(r.state.generation > generation);
    assert!(r.state.packages[0].versions.iter().all(|v| v.prepared));
}
#[test]
fn playback_settles_stability_only_on_observed_terminal_results() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let d = install_local(&mut r, &changed_example(&t, "1.0.0"));
    approve(&mut r, &d);
    let id = r.state.packages[0].id.clone();
    select_playback(&mut r, &id);
    let open = |r: &mut super::repository::Repository| {
        r.open_playback(r.state.revision, &id, &d, super::repository::PlaybackSlot::Effect)
            .unwrap()["instance"].as_str().unwrap().to_owned()
    };
    let initial = open(&mut r);
    r.playback_result_at(&initial, Failed, true, || panic!("ordinary mount read clock")).unwrap();
    let generation = r.state.generation;
    let later = || std::time::Instant::now() + std::time::Duration::from_secs(30);
    let early = open(&mut r);
    r.playback_result(&early, Closed, true).unwrap();
    let orphan = open(&mut r);
    r.playback_result_at(&orphan, Closed, false, || panic!("unobserved mount read clock")).unwrap();
    assert_eq!(r.state.packages[0].failures, 1);
    let short = open(&mut r);
    r.playback_result_at(&short, Failed, false, later).unwrap();
    assert_eq!(r.state.packages[0].failures, 2);
    let long = open(&mut r);
    r.playback_result_at(&long, Failed, true, later).unwrap();
    assert_eq!(r.state.packages[0].failures, 1);
    assert!(!r.state.packages[0].quarantined);
    let recovered = open(&mut r);
    let revision = r.state.revision;
    let db = rusqlite::Connection::open(t.0.join("repo/state.sqlite")).unwrap();
    db.execute_batch("CREATE TRIGGER block_reset BEFORE UPDATE ON state
        BEGIN SELECT RAISE(ABORT,'injected reset failure'); END;").unwrap();
    assert!(r.playback_result_at(&recovered, Closed, true, later).is_err());
    assert!(r.playback_active(&recovered));
    assert!(r.state.recovery.is_some());
    assert_eq!(r.state.revision, revision);
    assert_eq!(r.state.packages[0].failures, 1);
    db.execute_batch("DROP TRIGGER block_reset").unwrap();
    r.playback_result_at(&recovered, Closed, true, later).unwrap();
    r.playback_result(&recovered, Closed, false).unwrap();
    assert_eq!(r.state.revision, revision + 1);
    assert_eq!(r.state.packages[0].failures, 0);
    assert!(r.state.packages[0].last_error.is_none());
    assert_eq!(r.state.generation, generation);
    assert!(r.state.recovery.is_none());
}
#[test]
fn local_optional_retained_settings_never_restore_permissions() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let d = install_local(&mut r, &changed_example(&t, "1.0.0"));
    approve(&mut r, &d);
    let id = r.state.packages[0].id.clone();
    select_playback(&mut r, &id);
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
    assert_eq!(install_local(&mut r, &changed_example(&t, "1.0.0")), d);
    let v = &r.state.packages[0].versions[0];
    assert_eq!(v.settings["accent"], "#abcdef");
    assert!(v.grants.is_empty());
    assert!(!r.state.packages[0].enabled);
    r.remove(r.state.revision, &id).unwrap();
    install_local(&mut r, &changed_example(&t, "1.0.0"));
    assert_eq!(
        r.state.packages[0].versions[0].settings["accent"],
        "#B9A0FF"
    );
}

#[test]
fn coexistence_activation_refuses_legacy_without_losing_installed_versions() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    assert_eq!(r.inspect_import(&example("skin-minimal")).unwrap_err().code, "INCOMPATIBLE");
    assert!(r.state.packages.is_empty());
    let d = install_local(&mut r, &example("skin-minimal"));
    let id = r.state.packages[0].id.clone();
    let before = serde_json::to_value(&r.state).unwrap();
    assert_eq!(activate_saved(&mut r, &id, &d).unwrap_err().code, "INCOMPATIBLE");
    assert_eq!(r.configure(r.state.revision, &id, &d, vec![], json!({})).unwrap_err().code, "INCOMPATIBLE");
    assert!(r.toggle(r.state.revision, &id, true).is_err());
    assert_eq!(before, serde_json::to_value(&r.state).unwrap());
    drop(r);
    let r = local_repo(&t);
    assert_eq!(r.state.packages[0].candidate.as_deref(), Some(d.as_str()));
    assert_eq!(r.snapshot()["reports"][&d], json!({"digest": d, "archivedFormat": 1, "files": []}));
}

#[test]
fn historical_current_and_format_two_candidate_do_not_share_permissions_or_settings() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let old = install_local(&mut r, &example("skin-minimal"));
    // Model the persisted state from before format 1 was retired.
    let entry = &mut r.state.packages[0];
    let id = entry.id.clone();
    entry.current = entry.candidate.take();
    entry.versions[0].settings = json!({"accent": "#998877"});
    entry.versions[0].grants = vec!["settings.own".into()];
    entry.versions[0].prepared = true;
    assert_eq!(r.toggle(r.state.revision, &id, true).unwrap_err().code, "INCOMPATIBLE");
    let candidate = install_local(&mut r, &changed_example(&t, "2.1.0"));
    drop(r);

    let mut r = local_repo(&t);
    let entry = &r.state.packages[0];
    assert_eq!(entry.current.as_ref(), Some(&old));
    assert_eq!(entry.candidate.as_ref(), Some(&candidate));
    let snapshot = r.snapshot();
    assert_eq!(snapshot["reports"][&old]["archivedFormat"], 1);
    assert_eq!(snapshot["state"]["packages"][0]["versions"][0]["settings"], json!({}));
    assert_eq!(snapshot["state"]["packages"][0]["versions"][0]["grants"], json!([]));
    assert_eq!(entry.versions[0].settings["accent"], "#998877");
    assert_eq!(entry.versions[0].grants, ["settings.own"]);
    assert!(snapshot["reports"][&candidate]["files"].as_array().unwrap().len() > 1);
    let version = entry.versions.iter().find(|v| v.digest == candidate).unwrap();
    assert!(version.grants.is_empty());
    assert_ne!(version.settings["accent"], "#998877");
    assert_eq!(activate_saved(&mut r, &id, &candidate).unwrap_err().code, "PERMISSION_DENIED");
    approve(&mut r, &candidate);
    assert_eq!(activate_saved(&mut r, &id, &old).unwrap_err().code, "INCOMPATIBLE");
    assert_eq!(r.state.packages[0].current.as_ref(), Some(&candidate));
    assert_eq!(r.state.packages[0].previous.as_ref(), Some(&old));
    r.remove(r.state.revision, &id).unwrap();
    assert!(local_repo(&t).state.packages.is_empty());
}

#[test]
fn archived_playback_is_removable_without_a_readable_inventory() {
    let t = Temp::new();
    let mut repo = local_repo(&t);
    let digest = install_local(&mut repo, &example("integrated-lyrics"));
    let id = repo.state.packages[0].id.clone();
    let db = rusqlite::Connection::open(t.0.join("repo/state.sqlite")).unwrap();
    db.execute("UPDATE versions SET report='broken' WHERE digest=?1", [&digest]).unwrap();
    let snapshot = repo.snapshot();
    assert_eq!(snapshot["reports"][&digest]["archivedFormat"], 1);
    assert_eq!(snapshot["reports"][&digest]["files"], json!([]));
    assert_eq!(activate_saved(&mut repo, &id, &digest).unwrap_err().code, "INCOMPATIBLE");
    assert_eq!(repo.remove_with_settings(repo.state.revision, &id, true).unwrap_err().code, "INCOMPATIBLE");
    repo.remove(repo.state.revision, &id).unwrap();
    assert!(repo.state.packages.is_empty());
}

#[path = "tests/playback_archive.rs"]
mod playback_archive;

#[test]
fn interrupted_legacy_journal_still_enters_safe_mode_and_keeps_selection() {
    let temp = Temp::new();
    let mut repo = local_repo(&temp);
    select_playback(&mut repo, "dev.one");
    let saved = repo.state.desired.clone();
    drop(repo);
    let db = rusqlite::Connection::open(temp.0.join("repo/state.sqlite")).unwrap();
    db.execute_batch("UPDATE state SET body=json_set(body,'$.journal',json_object('phase','trial'));").unwrap();
    let mut repo = local_repo(&temp);
    assert!(repo.state.safe_mode);
    assert!(repo.state.journal.is_none());
    assert_eq!(repo.state.desired, saved);
    repo.safe(repo.state.revision, false).unwrap();
    drop(repo);
    assert!(!local_repo(&temp).state.safe_mode);
}

#[test]
fn desktop_rejects_legacy_session_and_byte_bridge_requests() {
    use super::commands::Request;
    for request in [
        json!({"op":"begin","revision":0,"id":"dev.test","digest":"old","trial":true}),
        json!({"op":"finish","revision":0,"instance":"x","success":true,"error":""}),
        json!({"op":"openPlayback","revision":0,"id":"dev.test","digest":"old"}),
        json!({"op":"asset","instance":"x","path":"poster.png"}),
        json!({"op":"read","instance":"x","handle":"h","offset":0,"length":1}),
        json!({"op":"releaseAsset","instance":"x","handle":"h"}),
    ] {
        assert!(serde_json::from_value::<Request>(request).is_err());
    }
}

#[test]
fn playback_slots_survive_other_packages_and_sibling_selection_changes() {
    use super::commands::Request;
    let temp = Temp::new();
    let mut repo = local_repo(&temp);
    let digest = install_local(&mut repo, &example("coexistence-minimal"));
    approve(&mut repo, &digest);
    let id = repo.state.packages[0].id.clone();
    let other = install_local(&mut repo, &changed_example(&temp, "1.0.0"));
    let other_id = repo.state.packages[1].id.clone();
    let mut desired = json!({
        "schemaVersion": 2, "skin": null, "preset": null,
        "effect": {"packageId": id, "kind":"effect", "id":"glow"},
        "lyrics": {"packageId": id, "kind":"lyrics", "id":"fade"},
        "enabled": {"skin":true,"effect":true,"lyrics":true}
    });
    repo.select(repo.state.revision, desired.clone()).unwrap();
    let open = |repo: &mut super::repository::Repository, slot: &str| {
        let request: Request = serde_json::from_value(json!({
            "op":"openPlayback", "revision":repo.state.revision, "id":id,
            "digest":digest, "slot":slot
        })).unwrap();
        request.execute(repo)
    };
    let effect = open(&mut repo, "effect").unwrap();
    assert_eq!(effect.as_object().unwrap().len(), 2);
    assert!(effect["instance"].is_string() && effect["revision"].is_number());
    let lyrics = open(&mut repo, "lyrics").unwrap();
    let epochs = repo.snapshot()["runtime"]["playbackEpochs"].clone();
    assert!(epochs["effect"].is_number() && epochs["lyrics"].is_number());
    let revision = repo.state.revision;
    let version = repo.state.packages[0].versions[0].clone();
    let mut grants = version.grants;
    grants.reverse();
    repo.configure(revision, &id, &digest, grants, version.settings).unwrap();
    repo.select(revision, desired.clone()).unwrap();
    assert_eq!(repo.state.revision, revision);
    assert_eq!(repo.snapshot()["runtime"]["instances"], 2);
    approve(&mut repo, &other);
    repo.toggle(repo.state.revision, &other_id, false).unwrap();
    repo.remove(repo.state.revision, &other_id).unwrap();
    assert_eq!(repo.snapshot()["runtime"]["playbackEpochs"], epochs);
    assert_eq!(repo.snapshot()["runtime"]["instances"], 2);

    desired["enabled"]["lyrics"] = json!(false);
    let db = rusqlite::Connection::open(temp.0.join("repo/state.sqlite")).unwrap();
    db.execute_batch("CREATE TRIGGER reject_selection BEFORE UPDATE ON state
        BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END;").unwrap();
    assert!(repo.select(repo.state.revision, desired.clone()).is_err());
    assert_eq!(repo.snapshot()["runtime"]["instances"], 2);
    assert_eq!(repo.snapshot()["runtime"]["playbackEpochs"], epochs);
    db.execute_batch("DROP TRIGGER reject_selection").unwrap();
    repo.select(repo.state.revision, desired.clone()).unwrap();
    let snapshot = repo.snapshot();
    assert_eq!(snapshot["runtime"]["instances"], 1);
    assert_eq!(snapshot["runtime"]["playbackEpochs"]["effect"], epochs["effect"]);
    assert_ne!(snapshot["runtime"]["playbackEpochs"]["lyrics"], epochs["lyrics"]);
    assert!(open(&mut repo, "lyrics").is_err());
    assert!(repo.playback_result(lyrics["instance"].as_str().unwrap(), Failed, false).is_err());
    repo.preset(repo.state.revision, &id, &digest, "default").unwrap();
    assert_eq!(repo.state.desired["enabled"], desired["enabled"]);
    assert_eq!(repo.state.desired["skin"]["id"], "controls");
    assert_eq!(repo.state.desired["preset"], format!("{id}/default"));
    let revision = repo.state.revision;
    repo.preset(revision, &id, &digest, "default").unwrap();
    assert_eq!(repo.state.revision, revision);
    let mut forged = repo.state.desired.clone();
    forged["effect"] = json!(null);
    assert_eq!(repo.select(revision, forged).unwrap_err().code, "INVALID_REFERENCE");
    assert!(repo.playback_active(effect["instance"].as_str().unwrap()));
    assert!(repo.state.recovery.is_some());
    repo.safe(repo.state.revision, true).unwrap();
    assert_eq!(repo.snapshot()["runtime"]["instances"], 0);
    assert!(repo.state.recovery.is_none());
}

#[test]
fn playback_slots_survive_optional_lyrics_revocation_and_recovery() {
    use super::repository::PlaybackSlot;
    let temp = Temp::new();
    let mut repo = local_repo(&temp);
    let digest = install_local(&mut repo, &example("coexistence-minimal"));
    approve(&mut repo, &digest);
    let id = repo.state.packages[0].id.clone();
    select_playback(&mut repo, &id);
    let effect = repo.open_playback(repo.state.revision, &id, &digest, PlaybackSlot::Effect).unwrap();
    let lyrics = repo.open_playback(repo.state.revision, &id, &digest, PlaybackSlot::Lyrics).unwrap();
    let epochs = repo.snapshot()["runtime"]["playbackEpochs"].clone();
    let selected = repo.state.desired.clone();
    repo.configure(repo.state.revision, &id, &digest, vec!["media.current".into()], json!({})).unwrap();
    let runtime = repo.snapshot()["runtime"].clone();
    assert_eq!(runtime["instances"], 1);
    assert_eq!(runtime["playbackEpochs"]["effect"], epochs["effect"]);
    assert_ne!(runtime["playbackEpochs"]["lyrics"], epochs["lyrics"]);
    assert_eq!(repo.state.recovery, Some(json!({"phase":"active"})));
    assert_eq!(repo.snapshot()["runtime"]["instances"], 1);
    assert!(repo.open_playback(repo.state.revision, &id, &digest, PlaybackSlot::Lyrics).is_err());
    assert!(repo.playback_result(lyrics["instance"].as_str().unwrap(), Failed, false).is_err());
    assert!(repo.playback_active(effect["instance"].as_str().unwrap()));
    drop(repo);
    let repo = local_repo(&temp);
    assert!(repo.state.safe_mode);
    assert_eq!(repo.state.desired, selected);
    assert_eq!(repo.snapshot()["runtime"]["instances"], 0);
    assert_eq!(repo.state.packages[0].versions[0].grants, ["media.current"]);
}

#[test]
fn preset_uses_installed_version_and_rolls_back_as_one_change() {
    use super::commands::Request;
    let temp = Temp::new();
    let mut repo = local_repo(&temp);
    let digest = install_local(&mut repo, &example("coexistence-minimal"));
    approve(&mut repo, &digest);
    let id = repo.state.packages[0].id.clone();
    let apply = |repo: &mut super::repository::Repository| {
        serde_json::from_value::<Request>(json!({
            "op":"preset", "revision":repo.state.revision, "id":id, "digest":digest, "preset":"default"
        })).unwrap().execute(repo)
    };
    assert!(serde_json::from_value::<Request>(json!({
        "op":"preset", "revision":repo.state.revision, "id":id, "digest":digest,
        "preset":"default", "desired":{}, "settings":{}
    })).is_err());
    let original = repo.state.desired.clone();
    assert!(repo.preset(repo.state.revision, &id, &digest, "missing").is_err());
    assert!(repo.preset(repo.state.revision, &id, "stale", "default").is_err());
    repo.configure(repo.state.revision, &id, &digest, vec![], json!({})).unwrap();
    assert_eq!(apply(&mut repo).unwrap_err().code, "PERMISSION_DENIED");
    repo.configure(repo.state.revision, &id, &digest, vec!["lyrics.current".into()], json!({})).unwrap();
    repo.safe(repo.state.revision, true).unwrap();
    assert_eq!(apply(&mut repo).unwrap_err().code, "SAFE_MODE");
    repo.safe(repo.state.revision, false).unwrap();
    assert_eq!(repo.state.desired, original);
    let db = rusqlite::Connection::open(temp.0.join("repo/state.sqlite")).unwrap();
    db.execute_batch("CREATE TRIGGER reject_preset BEFORE UPDATE ON state
        BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END;").unwrap();
    let before = serde_json::to_value(&repo.state).unwrap();
    assert!(apply(&mut repo).is_err());
    assert_eq!(serde_json::to_value(&repo.state).unwrap(), before);
    db.execute_batch("DROP TRIGGER reject_preset").unwrap();
    apply(&mut repo).unwrap();
    let selected = repo.state.desired.clone();
    assert_eq!(selected["lyrics"]["id"], "fade");
    assert_eq!(selected["effect"]["id"], "glow");
    drop(repo);
    let mut repo = local_repo(&temp);
    assert_eq!(repo.state.desired, selected);
    repo.configure(repo.state.revision, &id, &digest, vec![], json!({})).unwrap();
    let request: Request = serde_json::from_value(json!({
        "op":"openPlayback", "revision":repo.state.revision, "id":id, "digest":digest, "slot":"lyrics"
    })).unwrap();
    assert_eq!(request.execute(&mut repo).unwrap_err().code, "PERMISSION_DENIED");
}

#[test]
fn playback_remount_rejects_late_callbacks_and_keeps_sibling_after_failed_writes() {
    use super::repository::PlaybackSlot::{Effect, Lyrics};
    let t = Temp::new();
    let mut r = local_repo(&t);
    let d = install_local(&mut r, &example("coexistence-minimal"));
    approve(&mut r, &d);
    let id = r.state.packages[0].id.clone();
    select_playback(&mut r, &id);
    let first = r.open_playback(r.state.revision, &id, &d, Effect).unwrap();
    let old = first["instance"].as_str().unwrap();
    let before = r.state.revision;
    assert!(r.playback_active(old));
    assert_eq!(r.state.revision, before);
    let sibling = r.open_playback(r.state.revision, &id, &d, Lyrics).unwrap();
    let revision = r.state.revision;
    let db = rusqlite::Connection::open(t.0.join("repo/state.sqlite")).unwrap();
    db.execute_batch("CREATE TRIGGER reject_write BEFORE UPDATE ON state
        BEGIN SELECT RAISE(ABORT,'injected commit failure'); END;").unwrap();
    assert!(r.open_playback(revision, &id, &d, Effect).is_err());
    assert!(r.toggle(revision, &id, false).is_err());
    assert!(r.safe(revision, true).is_err());
    assert!(r.remove(revision, &id).is_err());
    assert!(r.playback_result(old, Closed, false).is_err());
    assert!(r.playback_result(old, Failed, false).is_err());
    assert!(r.shutdown().is_err());
    assert_eq!(r.state.packages[0].failures, 0);
    assert_eq!(r.snapshot()["runtime"]["instances"], 2);
    assert!(r.state.recovery.is_some());
    assert_eq!(r.state.revision, revision);
    db.execute_batch("DROP TRIGGER reject_write").unwrap();
    assert!(r.playback_active(old));

    let latest = r.open_playback(r.state.revision, &id, &d, Effect).unwrap();
    let revision = r.state.revision;
    r.playback_result(old, Closed, false).unwrap();
    assert_eq!(r.state.revision, revision);
    assert_eq!(r.playback_result(old, Failed, false).unwrap_err().code, "CANCELLED");
    assert_eq!(r.state.packages[0].failures, 0);
    assert_eq!(r.state.recovery, Some(json!({"phase":"active"})));
    assert_eq!(r.snapshot()["runtime"]["instances"], 2);
    r.playback_result(latest["instance"].as_str().unwrap(), Closed, false).unwrap();
    let lyrics = sibling["instance"].as_str().unwrap();
    assert!(r.playback_active(lyrics));
    r.playback_result(lyrics, Closed, false).unwrap();
    assert!(r.state.recovery.is_none());
}

#[test]
fn stable_sibling_cannot_hide_new_faults_or_undo_quarantine_on_restart() {
    use super::repository::PlaybackSlot::{Effect, Lyrics};
    let temp = Temp::new();
    let mut repo = local_repo(&temp);
    let digest = install_local(&mut repo, &example("coexistence-minimal"));
    approve(&mut repo, &digest);
    let id = repo.state.packages[0].id.clone();
    select_playback(&mut repo, &id);
    let generation = repo.state.generation;
    let open = |r: &mut super::repository::Repository, slot| {
        r.open_playback(r.state.revision, &id, &digest, slot).unwrap()
            ["instance"].as_str().unwrap().to_owned()
    };
    let first = open(&mut repo, Effect);
    repo.playback_result(&first, Failed, false).unwrap();
    let lyrics = open(&mut repo, Lyrics);
    let effect = open(&mut repo, Effect);
    repo.playback_result(&effect, Failed, false).unwrap();
    let revision = repo.state.revision;
    let later = std::time::Instant::now() + std::time::Duration::from_secs(31);
    repo.playback_result_at(&lyrics, Closed, true, || later).unwrap();
    assert_eq!(repo.state.revision, revision + 1);
    assert_eq!(repo.state.generation, generation);
    assert_eq!(repo.state.packages[0].failures, 2);
    assert_eq!(repo.snapshot()["runtime"]["instances"], 0);
    let lyrics = open(&mut repo, Lyrics);
    let third = open(&mut repo, Effect);
    repo.playback_result(&third, Failed, false).unwrap();
    assert_eq!(repo.snapshot()["runtime"]["instances"], 0);
    assert_eq!(repo.playback_result(&lyrics, Failed, false).unwrap_err().code, "CANCELLED");
    assert_eq!(repo.playback_result(&third, Failed, false).unwrap_err().code, "CANCELLED");
    assert!(repo.state.recovery.is_none());
    drop(repo);

    let mut repo = local_repo(&temp);
    assert!(!repo.state.safe_mode);
    assert!(repo.state.packages[0].quarantined);
    assert_eq!(repo.state.packages[0].failures, 3);
    assert!(repo.open_playback(repo.state.revision, &id, &digest, Effect).is_err());
    repo.toggle(repo.state.revision, &id, true).unwrap();
    assert_eq!(repo.state.packages[0].failures, 0);
    assert!(repo.state.packages[0].last_error.is_none());
    let retry = open(&mut repo, Effect);
    repo.playback_result(&retry, Closed, false).unwrap();
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(super) fn harbor_archive(temp: &Temp, manifest: &serde_json::Value) -> PathBuf {
    let path = temp.0.join("harbor.nmplugin");
    fs::write(
        &path,
        archive(vec![
            (
                "manifest.json".into(),
                serde_json::to_vec(manifest).unwrap(),
            ),
            (
                "LICENSE.txt".into(),
                include_bytes!("../../../examples/plugins/harbor/LICENSE.txt").to_vec(),
            ),
            (
                "icon.png".into(),
                include_bytes!("../../../examples/plugins/harbor/icon.png").to_vec(),
            ),
        ]),
    )
    .unwrap();
    path
}

#[test]
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn static_theme_integrity_is_checked_on_selection_and_image_read() {
    use super::repository::Repository;

    let mut manifest: serde_json::Value = serde_json::from_str(include_str!(
        "../../../examples/plugins/harbor/manifest.json"
    )).unwrap();
    manifest["contributions"][0]["background"] = json!("icon.png");
    let id = manifest["id"].as_str().unwrap();
    let desired = json!({
        "schemaVersion": 2, "skin": {"packageId": id, "id": "harbor", "kind": "skin"},
        "effect": null, "lyrics": null, "enabled": {"skin": true, "effect": true, "lyrics": true}, "preset": null
    });
    for (already_selected, replace_image) in [(false, true), (true, true), (true, false)] {
        let temp = Temp::new();
        let state = temp.0.join("state.sqlite");
        let mut repo = Repository::open(&state).unwrap();
        let stage = repo.inspect(&harbor_archive(&temp, &manifest)).unwrap();
        let digest = stage["report"]["digest"].as_str().unwrap();
        repo.install(repo.state.revision, stage["ticket"].as_str().unwrap()).unwrap();
        repo.toggle(repo.state.revision, id, true).unwrap();
        if already_selected {
            repo.select(repo.state.revision, desired.clone()).unwrap();
            assert!(repo.interface_image(id, digest, Some("harbor")).is_ok());
        }
        let revision = repo.state.revision;
        let generation = repo.state.generation;
        let db = rusqlite::Connection::open(&state).unwrap();
        let mut report = stage["report"].clone();
        if replace_image {
            let icon = report["files"].as_array_mut().unwrap().iter_mut()
                .find(|file| file["path"] == "icon.png").unwrap();
            let replaced = vec![0u8; icon["size"].as_u64().unwrap() as usize];
            icon["hash"] = json!(blake3::hash(&replaced).to_hex().to_string());
            db.execute(
                "UPDATE files SET body=?2 WHERE digest=?1 AND path='icon.png'",
                rusqlite::params![digest, replaced],
            ).unwrap();
        } else {
            report["plugin"]["contributions"][0]["background"] = serde_json::Value::Null;
        }
        db.execute("UPDATE versions SET report=?2 WHERE digest=?1",
            rusqlite::params![digest, report.to_string()]).unwrap();
        drop(db);

        let error = if already_selected {
            repo.interface_image(id, digest, Some("harbor")).unwrap_err()
        } else {
            repo.select(revision, desired.clone()).unwrap_err()
        };
        assert_eq!(error.code, "INTEGRITY_ERROR");
        assert_eq!(repo.state.revision, revision + 1);
        assert_eq!(repo.state.generation, generation);
        assert!(!repo.state.packages[0].enabled && repo.state.packages[0].quarantined);
        assert_eq!(repo.interface_image(id, digest, Some("harbor")).unwrap_err().code, "PERMISSION_DENIED");
        assert_eq!(repo.interface_image(id, digest, None).unwrap_err().code, "INTEGRITY_ERROR");
        assert_eq!(repo.state.revision, revision + 1);
        drop(repo);
        assert!(Repository::open(&state).unwrap().state.packages[0].quarantined);
    }
}

#[test]
#[cfg(all(
    any(target_os = "macos", target_os = "windows"),
    any(debug_assertions, feature = "plugin-updates")
))]
fn snapshots_filter_tampered_theme_metadata_before_quarantining_current_version() {
    use super::repository::Repository;

    let temp = Temp::new();
    let state = temp.0.join("state.sqlite");
    let mut repo = Repository::open(&state).unwrap();
    let mut manifest: serde_json::Value = serde_json::from_str(include_str!(
        "../../../examples/plugins/harbor/manifest.json"
    )).unwrap();
    let id = manifest["id"].as_str().unwrap().to_owned();
    let current = repo.inspect(&harbor_archive(&temp, &manifest)).unwrap();
    let digest = current["report"]["digest"].as_str().unwrap();
    repo.install(repo.state.revision, current["ticket"].as_str().unwrap()).unwrap();
    repo.toggle(repo.state.revision, &id, true).unwrap();
    repo.select(repo.state.revision, json!({
        "schemaVersion": 2, "skin": {"packageId": id, "id": "harbor", "kind": "skin"},
        "effect": null, "lyrics": null, "enabled": {"skin": true, "effect": true, "lyrics": true}, "preset": null
    })).unwrap();
    manifest["version"] = json!("1.1.0");
    let candidate = repo.inspect(&harbor_archive(&temp, &manifest)).unwrap();
    let candidate_digest = candidate["report"]["digest"].as_str().unwrap();
    repo.install(repo.state.revision, candidate["ticket"].as_str().unwrap()).unwrap();

    let db = rusqlite::Connection::open(&state).unwrap();
    db.execute("UPDATE versions SET report='null' WHERE digest=?1", [candidate_digest]).unwrap();
    let revision = repo.state.revision;
    let snapshot = repo.refresh_snapshot().unwrap();
    assert!(snapshot["reports"][digest].is_object());
    assert!(snapshot["reports"].get(candidate_digest).is_none());
    assert_eq!(snapshot["state"]["packages"][0]["enabled"], true);
    assert_eq!(repo.state.revision, revision);
    repo.discard_update(revision, &id, candidate_digest).unwrap();

    let mut forged = current["report"].clone();
    forged["plugin"]["contributions"][0]["palette"]["accent"] = json!("#ff0000");
    db.execute("UPDATE versions SET report=?2 WHERE digest=?1",
        rusqlite::params![digest, forged.to_string()]).unwrap();
    assert!(repo.snapshot()["reports"].get(digest).is_none());
    assert!(repo.state.packages[0].enabled);
    let revision = repo.state.revision;
    let generation = repo.state.generation;
    let snapshot = repo.refresh_snapshot().unwrap();
    assert!(snapshot["reports"].get(digest).is_none());
    assert_eq!(snapshot["state"]["packages"][0]["enabled"], false);
    assert_eq!(snapshot["state"]["packages"][0]["quarantined"], true);
    assert_eq!(repo.state.revision, revision + 1);
    assert_eq!(repo.state.generation, generation);
    repo.refresh_snapshot().unwrap();
    assert_eq!(repo.state.revision, revision + 1);
}

#[test]
#[cfg(all(
    any(target_os = "macos", target_os = "windows"),
    not(any(debug_assertions, feature = "plugin-audio"))
))]
fn stored_mixed_package_keeps_its_theme_when_media_is_unavailable() {
    use super::repository::Repository;
    use rusqlite::params;

    let temp = Temp::new();
    let state_path = temp.0.join("repo.sqlite");
    let mut repo = Repository::open(&state_path).unwrap();
    let mut theme: serde_json::Value = serde_json::from_str(include_str!(
        "../../../examples/plugins/harbor/manifest.json"
    )).unwrap();
    let id = theme["id"].as_str().unwrap().to_owned();
    let installed = repo.inspect(&harbor_archive(&temp, &theme)).unwrap();
    let old_digest = installed["report"]["digest"].as_str().unwrap();
    repo.install(repo.state.revision, installed["ticket"].as_str().unwrap()).unwrap();

    // Seed the same immutable rows a media-enabled build would have installed.
    let audio: serde_json::Value = serde_json::from_str(include_str!(
        "../../../examples/plugins/audio-demo/manifest.json"
    )).unwrap();
    theme["entry"] = audio["entry"].clone();
    theme["networkDomains"] = audio["networkDomains"].clone();
    theme["permissions"] = audio["permissions"].clone();
    theme["contributions"].as_array_mut().unwrap().push(audio["contributions"][0].clone());
    let manifest = serde_json::to_string(&theme).unwrap();
    let script = include_bytes!("../../../examples/plugins/audio-demo/source.js").as_slice();
    let mut report: PackageReport = serde_json::from_value(installed["report"].clone()).unwrap();
    let file = report.files.iter_mut().find(|file| file.path == "manifest.json").unwrap();
    file.size = manifest.len() as u64;
    file.hash = blake3::hash(manifest.as_bytes()).to_hex().to_string();
    file.text = Some(manifest.clone());
    report.files.push(ThemeFile {
        path: "source.js".into(), size: script.len() as u64, mime: "application/javascript".into(),
        hash: blake3::hash(script).to_hex().to_string(), text: None, width: None, height: None, fps: None,
    });
    report.files.sort_by(|left, right| left.path.cmp(&right.path));
    report.digest = file_index_digest(&report.files).to_hex().to_string();
    report.plugin = Some(serde_json::from_value(theme).unwrap());
    let digest = &report.digest;
    let entry = &mut repo.state.packages[0];
    entry.current = Some(digest.clone());
    entry.versions[0].digest = digest.clone();
    entry.enabled = true;
    let selection = json!({
        "schemaVersion":2, "skin":{"packageId":id,"id":"harbor","kind":"skin"},
        "effect":null,"lyrics":null,"enabled":{"skin":true,"effect":true,"lyrics":true},"preset":null
    });
    repo.state.desired = selection.clone();
    let body = serde_json::to_string(&repo.state).unwrap();
    drop(repo);
    let db = rusqlite::Connection::open(&state_path).unwrap();
    db.execute("INSERT INTO versions(digest,report) VALUES(?1,?2)", params![digest, serde_json::to_string(&report).unwrap()]).unwrap();
    db.execute("INSERT INTO files SELECT ?1,path,body FROM files WHERE digest=?2 AND path<>'manifest.json'", params![digest, old_digest]).unwrap();
    db.execute("INSERT INTO files VALUES(?1,'manifest.json',?2),(?1,'source.js',?3)", params![digest, manifest.as_bytes(), script]).unwrap();
    db.execute("UPDATE state SET body=?1", [body]).unwrap();
    drop(db);

    let mut repo = Repository::open(&state_path).unwrap();
    assert!(repo.state.packages[0].enabled && !repo.state.packages[0].quarantined);
    repo.select(repo.state.revision, selection).unwrap();
    assert_eq!(repo.prepare_audio_resolve(
        "11111111-1111-4111-a111-111111111111".into(), id.clone(), "audio".into(), "fixture".into(),
    ).err().unwrap().code, "INCOMPATIBLE");
    repo.toggle(repo.state.revision, &id, false).unwrap();
    assert_eq!(repo.prepare_source_enable(repo.state.revision, &id, digest, vec![], vec![])
        .err().unwrap().code, "INCOMPATIBLE");
    assert!(!repo.state.packages[0].quarantined);
}

#[test]
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn malformed_repository_rows_quarantine_and_can_be_repaired() {
    use super::repository::Repository;

    let manifest: serde_json::Value = serde_json::from_str(include_str!(
        "../../../examples/plugins/harbor/manifest.json"
    )).unwrap();
    let id = manifest["id"].as_str().unwrap();
    for mutation in [
        "UPDATE versions SET report=CAST(report AS BLOB) WHERE digest=?1",
        "UPDATE files SET body=CAST(body AS TEXT) WHERE digest=?1 AND path='manifest.json'",
        "UPDATE files SET body=zeroblob(length(body) + 1) WHERE digest=?1 AND path='icon.png'",
    ] {
        let temp = Temp::new();
        let state = temp.0.join("state.sqlite");
        let archive = harbor_archive(&temp, &manifest);
        let mut repo = Repository::open(&state).unwrap();
        let stage = repo.inspect(&archive).unwrap();
        let digest = stage["report"]["digest"].as_str().unwrap();
        repo.install(repo.state.revision, stage["ticket"].as_str().unwrap()).unwrap();
        repo.toggle(repo.state.revision, id, true).unwrap();

        let db = rusqlite::Connection::open(&state).unwrap();
        assert_eq!(db.execute(mutation, [digest]).unwrap(), 1);
        assert_eq!(repo.interface_image(id, digest, None).unwrap_err().code, "INTEGRITY_ERROR");
        assert!(!repo.state.packages[0].enabled);
        assert!(repo.state.packages[0].quarantined);

        let repair = repo.inspect(&archive).unwrap();
        assert_eq!(repair["repair"], true);
        repo.install(repo.state.revision, repair["ticket"].as_str().unwrap()).unwrap();
        assert!(!repo.state.packages[0].enabled);
        assert!(!repo.state.packages[0].quarantined);
        assert!(repo.interface_image(id, digest, None).is_ok());
    }
}

#[test]
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn static_plugin_install_select_disable_reopen_and_remove() {
    use super::repository::Repository;
    let temp = Temp::new();
    let state = temp.0.join("state.sqlite");
    let mut manifest: serde_json::Value = serde_json::from_str(include_str!(
        "../../../examples/plugins/harbor/manifest.json"
    ))
    .unwrap();
    manifest["contributions"][0]["background"] = json!("icon.png");
    let path = harbor_archive(&temp, &manifest);
    let mut repo = Repository::open_mode(&state, false).unwrap();
    let id = manifest["id"].as_str().unwrap();
    let legacy_digest = install_local(&mut repo, &example("coexistence-minimal"));
    approve(&mut repo, &legacy_digest);
    let legacy_id = repo.state.packages[0].id.clone();
    select_playback(&mut repo, &legacy_id);
    let prior_selection = repo.state.desired.clone();
    let legacy = repo
        .open_playback(repo.state.revision, &legacy_id, &legacy_digest, super::repository::PlaybackSlot::Effect)
        .unwrap();
    let stage = repo.inspect(&path).unwrap();
    let digest = stage["report"]["digest"].as_str().unwrap();
    let generation = repo.state.generation;
    repo.install(repo.state.revision, stage["ticket"].as_str().unwrap())
        .unwrap();
    assert!(
        !repo
            .state
            .packages
            .iter()
            .find(|p| p.id == id)
            .unwrap()
            .enabled
    );
    assert_eq!(repo.state.desired, prior_selection);
    assert!(repo
        .interface_image(id, digest, None)
        .unwrap()
        .as_str()
        .unwrap()
        .starts_with("data:image/png;base64,"));
    assert!(repo.interface_image(id, digest, Some("harbor")).is_err());

    repo.toggle(repo.state.revision, id, true).unwrap();
    let selection = json!({
        "schemaVersion": 2, "skin": {"packageId": id, "id": "harbor", "kind": "skin"},
        "effect": prior_selection["effect"], "lyrics": prior_selection["lyrics"], "enabled": {"skin": true, "effect": true, "lyrics": true}, "preset": null
    });
    repo.select(repo.state.revision, selection.clone()).unwrap();
    assert!(repo.interface_image(id, digest, Some("harbor")).is_ok());
    assert!(repo
        .activate(repo.state.revision, id, digest, json!({}))
        .is_err());
    assert!(repo.remove(repo.state.revision, id).is_err());
    assert_eq!(repo.state.generation, generation);
    assert_eq!(repo.snapshot()["runtime"]["instances"], 1);
    repo.playback_result(legacy["instance"].as_str().unwrap(), Closed, false).unwrap();
    drop(repo);

    let mut repo = Repository::open_mode(&state, false).unwrap();
    assert_eq!(repo.state.desired, selection);
    assert!(repo.interface_image(id, digest, Some("harbor")).is_ok());
    repo.toggle(repo.state.revision, id, false).unwrap();
    assert!(repo.state.desired["skin"].is_null());
    assert!(repo.interface_image(id, digest, Some("harbor")).is_err());

    // Older repositories may still point at the disabled theme.
    repo.state.desired = selection.clone();
    repo.toggle(repo.state.revision, id, true).unwrap();
    assert!(repo.state.desired["skin"].is_null());
    assert!(repo.interface_image(id, digest, Some("harbor")).is_err());
    repo.select(repo.state.revision, selection).unwrap();
    assert!(repo.interface_image(id, digest, Some("harbor")).is_ok());
    drop(repo);
    let db = rusqlite::Connection::open(&state).unwrap();
    db.execute(
        "UPDATE files SET body=zeroblob(length(body)) WHERE digest=?1 AND path='icon.png'",
        [digest],
    ).unwrap();
    drop(db);
    let mut repo = Repository::open_mode(&state, false).unwrap();
    let entry = repo.state.packages.iter().find(|p| p.id == id).unwrap();
    assert!(!entry.enabled);
    assert!(entry.quarantined);
    repo.remove(repo.state.revision, id).unwrap();
    assert!(repo.state.desired["skin"].is_null());
    assert_eq!(repo.state.packages.len(), 1);
    assert_eq!(repo.state.packages[0].id, legacy_id);
    assert_eq!(repo.state.generation, generation);

    manifest["description"]["en"] = json!("Changed package with the same version");
    let err = repo.inspect(&harbor_archive(&temp, &manifest)).unwrap_err();
    assert_eq!(err.code, "VERSION_CONFLICT");
}

#[test]
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn static_plugin_rejects_unknown_fields_and_executable_contributions() {
    let temp = Temp::new();
    let valid: serde_json::Value = serde_json::from_str(include_str!(
        "../../../examples/plugins/harbor/manifest.json"
    ))
    .unwrap();
    for (field, value) in [
        ("type", json!("source.lyrics")),
        ("type", json!("navigation.page")),
        ("css", json!("body { display: none }")),
        (
            "palette",
            json!({"base": "url(https://example.org/a)", "chrome": "#101010", "panel": "#101010", "accent": "#abcdef"}),
        ),
    ] {
        let mut manifest = valid.clone();
        manifest["contributions"][0][field] = value;
        assert!(
            inspect_package(&harbor_archive(&temp, &manifest)).is_err(),
            "{field}"
        );
    }
    let mut manifest = valid;
    manifest["permissions"]["optional"] = json!(["network.request"]);
    assert!(inspect_package(&harbor_archive(&temp, &manifest)).is_err());
}
