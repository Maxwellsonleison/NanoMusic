use super::package::*;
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
        .join("../examples/plugins")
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
    let p = temp.0.join("theme.nmplugin");
    fs::write(&p, archive(entries)).unwrap();
    inspect_plugin_package(&p)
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
    let file = temp.0.join("fixture.nmplugin");
    fs::write(&file, archive(fixture_entries(directory))).unwrap();
    file
}
#[test]
fn examples_inspect_and_archive_digest_is_content_based() {
    for name in ["harbor"] {
        let directory = example(name);
        let mut entries = fixture_entries(&directory);
        let packed = zip_result(entries.clone()).unwrap();
        entries.reverse();
        let reordered = zip_result(entries).unwrap();
        assert_eq!(packed.report.digest, reordered.report.digest);
        if cfg!(any(debug_assertions, feature = "theme-tools", feature = "plugin-sdk")) {
            let inspected = inspect_plugin_package(&directory).unwrap();
            assert_eq!(packed.report.digest, inspected.report.digest);
        } else {
            assert_eq!(inspect_plugin_package(&directory).err().unwrap().code, "PERMISSION_DENIED");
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
            example("harbor").join("manifest.json"),
            tmp.0.join("manifest.json"),
        )
        .unwrap();
        assert!(inspect_plugin_package(&tmp.0).is_err());
        fs::remove_file(tmp.0.join("manifest.json")).unwrap();
        fs::hard_link(
            example("harbor").join("manifest.json"),
            tmp.0.join("manifest.json"),
        )
        .unwrap();
        assert!(inspect_plugin_package(&tmp.0).is_err());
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
    let path = tmp.0.join("linked.nmplugin");
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    writer
        .add_symlink(
            "manifest.json",
            "../secret",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
    fs::write(&path, writer.finish().unwrap().into_inner()).unwrap();
    assert!(inspect_plugin_package(&path).is_err());
}
#[test]
fn disallowed_nested_archives_scripts_and_corrupt_media() {
    for (name, bytes) in [
        ("script.js", b"alert(1)".to_vec()),
        ("nested.nmplugin", b"PK".to_vec()),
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
    let path = tmp.0.join("large.nmplugin");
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
    assert_eq!(inspect_plugin_package(&path).err().unwrap().code, "RESOURCE_LIMIT");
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
    let zip = temp.0.join("broken.nmplugin");
    fs::write(&zip, archive).unwrap();
    let error = inspect_plugin_package(&zip).err().unwrap();
    assert!(error.message.contains("integrity"));
    #[cfg(unix)]
    {
        let root = temp.0.join("folder");
        fs::create_dir(&root).unwrap();
        fs::write(root.join("manifest.json"), "{}").unwrap();
        fs::write(root.join("bad\\name.txt"), "x").unwrap();
        assert!(inspect_plugin_package(&root).is_err());
    }
}

fn local_repo(temp: &Temp) -> super::repository::Repository {
    super::repository::Repository::open(&temp.0.join("repo/state.sqlite")).unwrap()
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
        assert!(!repo.snapshot()["runtime"]["bundledPackages"].as_array().unwrap().iter().any(|p| p["id"] == id));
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
    let direct = inspect_plugin_package(&archive_path).unwrap().report;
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


fn select_empty(r: &mut super::repository::Repository) {
    r.select(r.state.revision, json!({"schemaVersion":2,"skin":null,"lyrics":null,"effect":null,
        "enabled":{"skin":true,"effect":true,"lyrics":true},"preset":null})).unwrap();
}

#[test]
fn reject_retired_and_future_packages_before_staging() {
    let temp = Temp::new();
    let mut repo = local_repo(&temp);
    for version in [1, 2, 4] {
        let entries = vec![("manifest.json".into(), json!({"schemaVersion":version,"themeFormatVersion":version}).to_string().into_bytes())];
        let path = temp.0.join("invalid.nmplugin");
        fs::write(&path, archive(entries)).unwrap();
        assert_eq!(repo.inspect_import(&path).unwrap_err().code, "INCOMPATIBLE");
        assert_eq!(repo.snapshot()["runtime"]["staging"], 0);
    }
    let retired = temp.0.join("retired.nmtheme");
    fs::write(&retired, archive(fixture_entries(&example("harbor")))).unwrap();
    assert!(repo.inspect_import(&retired).is_err());
    assert!(repo.state.packages.is_empty());
}

#[test]
fn local_revision_conflict_cannot_overwrite_selection() {
    let t = Temp::new();
    let mut r = local_repo(&t);
    let old = r.state.revision;
    select_empty(&mut r);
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
    select_empty(&mut repo);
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
    let stage = r.inspect(&pack_fixture(&t, &example("harbor"))).unwrap();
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
#[path = "tests/playback_archive.rs"]
mod playback_archive;

#[test]
fn interrupted_legacy_journal_still_enters_safe_mode_and_keeps_selection() {
    let temp = Temp::new();
    let mut repo = local_repo(&temp);
    select_empty(&mut repo);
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
        json!({"op":"configure","revision":0,"id":"dev.test","digest":"old","grants":[],"settings":{}}),
        json!({"op":"activate","revision":0,"id":"dev.test","digest":"old","settings":{}}),
        json!({"op":"preset","revision":0,"id":"dev.test","digest":"old","preset":"default"}),
        json!({"op":"begin","revision":0,"id":"dev.test","digest":"old","trial":true}),
        json!({"op":"finish","revision":0,"instance":"x","success":true,"error":""}),
        json!({"op":"openPlayback","revision":0,"id":"dev.test","digest":"old","slot":"effect"}),
        json!({"op":"openPlayback","revision":0,"id":"dev.test","digest":"old","slot":"lyrics"}),
        json!({"op":"playbackResult","instance":"x","outcome":"closed","stable":true}),
        json!({"op":"playbackResult","instance":"x","outcome":"failed"}),
        json!({"op":"asset","instance":"x","path":"poster.png"}),
        json!({"op":"read","instance":"x","handle":"h","offset":0,"length":1}),
        json!({"op":"releaseAsset","instance":"x","handle":"h"}),
    ] {
        assert!(serde_json::from_value::<Request>(request).is_err());
    }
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
        let reopened = Repository::open(&state).unwrap();
        assert!(reopened.state.packages[0].quarantined);
        assert_eq!(reopened.state.packages[0].failures, 1);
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
        hash: blake3::hash(script).to_hex().to_string(), text: None, width: None, height: None,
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
    playback_archive::seed(&state);
    let mut repo = Repository::open(&state).unwrap();
    let id = manifest["id"].as_str().unwrap();
    let legacy_id = repo.state.packages[0].id.clone();
    let prior_selection = repo.state.desired.clone();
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
    assert!(repo.remove(repo.state.revision, id).is_err());
    assert_eq!(repo.state.generation, generation);
    drop(repo);

    let mut repo = Repository::open(&state).unwrap();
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
    let mut repo = Repository::open(&state).unwrap();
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
            inspect_plugin_package(&harbor_archive(&temp, &manifest)).is_err(),
            "{field}"
        );
    }
    let mut manifest = valid;
    manifest["permissions"]["optional"] = json!(["network.request"]);
    assert!(inspect_plugin_package(&harbor_archive(&temp, &manifest)).is_err());
}

#[test]
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn bundled_daylight_light_theme_installs_applies_and_reverts_on_disable_and_uninstall() {
    let temp = Temp::new();
    let mut repo = super::repository::Repository::open(&temp.0.join("state.sqlite")).unwrap();
    let id = super::package::BUNDLED_DAYLIGHT_ID;
    let catalog = repo.snapshot()["runtime"]["bundledPackages"].clone();
    let item = catalog.as_array().unwrap().iter().find(|p| p["id"] == id).unwrap();
    assert_eq!(item["action"], "install");
    let digest = item["digest"].as_str().unwrap();
    let staged = repo.inspect_bundled(digest).unwrap();
    let ticket = staged["ticket"].as_str().unwrap();
    let installed = repo.install(0, ticket).unwrap();
    let rev = installed["state"]["revision"].as_u64().unwrap();
    let enabled = repo.toggle(rev, id, true).unwrap();
    assert_eq!(enabled["state"]["packages"][0]["enabled"], true);

    let desired = json!({
        "schemaVersion": 2,
        "skin": { "packageId": id, "id": "daylight", "kind": "skin" },
        "effect": null,
        "lyrics": null,
        "enabled": { "skin": true, "effect": true, "lyrics": true },
        "preset": null
    });
    let rev = enabled["state"]["revision"].as_u64().unwrap();
    let selected = repo.select(rev, desired.clone()).unwrap();
    assert_eq!(selected["state"]["desired"]["skin"]["id"], "daylight");

    // Disabling the active theme plugin must immediately revert desired.skin to null
    // and refuse selecting the disabled skin.
    let rev = selected["state"]["revision"].as_u64().unwrap();
    let disabled = repo.toggle(rev, id, false).unwrap();
    assert_eq!(disabled["state"]["packages"][0]["enabled"], false);
    assert!(disabled["state"]["desired"]["skin"].is_null());
    assert_eq!(
        repo.select(disabled["state"]["revision"].as_u64().unwrap(), desired.clone())
            .unwrap_err()
            .code,
        "INVALID_REFERENCE"
    );

    // Re-enable, re-select, then disable & uninstall cleanly.
    let rev = disabled["state"]["revision"].as_u64().unwrap();
    let reenabled = repo.toggle(rev, id, true).unwrap();
    let rev = reenabled["state"]["revision"].as_u64().unwrap();
    let reselected = repo.select(rev, desired).unwrap();
    assert_eq!(reselected["state"]["desired"]["skin"]["id"], "daylight");

    let rev = reselected["state"]["revision"].as_u64().unwrap();
    let disabled_again = repo.toggle(rev, id, false).unwrap();
    let rev = disabled_again["state"]["revision"].as_u64().unwrap();
    let removed = repo.remove(rev, id).unwrap();
    assert!(removed["state"]["packages"].as_array().unwrap().is_empty());
    assert!(removed["state"]["desired"]["skin"].is_null());

    // Simulate full app restart after uninstall: repository reopens cleanly,
    // stays in default theme, rejects stale image access, and can reinstall cleanly.
    let removed_digest = reselected["state"]["packages"][0]["current"]
        .as_str()
        .unwrap()
        .to_owned();
    drop(repo);
    let mut reopened = super::repository::Repository::open(&temp.0.join("state.sqlite")).unwrap();
    let snap = reopened.snapshot();
    assert_eq!(snap["readOnly"], false);
    assert!(snap["state"]["packages"].as_array().unwrap().is_empty());
    assert!(snap["state"]["desired"]["skin"].is_null());
    assert!(snap["state"]["effective"].is_null());
    assert!(reopened.interface_image(id, &removed_digest, Some("daylight")).is_err());
    let restaged = reopened.inspect_bundled(digest).unwrap();
    let rev = snap["state"]["revision"].as_u64().unwrap();
    let reinstalled = reopened.install(rev, restaged["ticket"].as_str().unwrap()).unwrap();
    assert_eq!(reinstalled["state"]["packages"].as_array().unwrap().len(), 1);
}

#[test]
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn theme_palette_validation_accepts_light_and_rejects_midtone_or_mixed_polarity() {
    let temp = Temp::new();
    let base_manifest: serde_json::Value = serde_json::from_str(include_str!(
        "../../../examples/plugins/harbor/manifest.json"
    ))
    .unwrap();

    // Valid consistent light palette succeeds.
    let mut light = base_manifest.clone();
    light["contributions"][0]["palette"] = json!({
        "accent": "#5B52D6",
        "base": "#F5F6F9",
        "chrome": "#ECEEF3",
        "panel": "#FFFFFF"
    });
    assert!(inspect_plugin_package(&harbor_archive(&temp, &light)).is_ok());

    // Muddy mid-tone surfaces fail contrast validation.
    let mut midtone = base_manifest.clone();
    midtone["contributions"][0]["palette"] = json!({
        "accent": "#5B52D6",
        "base": "#777777",
        "chrome": "#707070",
        "panel": "#808080"
    });
    assert!(inspect_plugin_package(&harbor_archive(&temp, &midtone)).is_err());

    // Mixed dark + light surface polarity fails validation.
    let mut mixed = base_manifest;
    mixed["contributions"][0]["palette"] = json!({
        "accent": "#5B52D6",
        "base": "#F5F6F9",
        "chrome": "#13141A",
        "panel": "#FFFFFF"
    });
    assert!(inspect_plugin_package(&harbor_archive(&temp, &mixed)).is_err());
}
