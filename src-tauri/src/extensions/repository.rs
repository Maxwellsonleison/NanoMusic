//! Local, immutable package versions and a single SQLite commit boundary for pointers,
//! permissions and configuration. Package data never shares the music-library database.
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) mod sources;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) mod audio;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) mod updates;

mod checkpointing;

use super::{
    authority::{nonce, ThemeAuthority},
    package::{fault, identity, InspectedPackage, PackageReport, Result, ThemeFile},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
    sync::Arc,
    time::{Duration, Instant},
};

const PACKAGE_INTEGRITY_MESSAGE: &str = "已安装插件的完整性校验失败";

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Version {
    pub digest: String,
    pub version: String,
    pub grants: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub media_grants: Vec<super::plugin::MediaDelivery>,
    pub settings: Value,
    pub settings_version: u64,
    #[serde(default)]
    pub prepared: bool,
}
fn is_zero(value: &u64) -> bool { *value == 0 }
fn is_false(value: &bool) -> bool {
    !value
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Entry {
    pub id: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub api2: bool,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub source_epoch: u64,
    #[serde(default, skip_serializing_if = "is_false")]
    pub source_retry: bool,
    pub enabled: bool,
    pub current: Option<String>,
    pub previous: Option<String>,
    pub candidate: Option<String>,
    pub versions: Vec<Version>,
    pub failures: u32,
    pub quarantined: bool,
    pub last_error: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StoreState {
    pub schema_version: u32,
    pub revision: u64,
    #[serde(default)]
    pub generation: u64,
    pub packages: Vec<Entry>,
    pub desired: Value,
    // Discard obsolete display results when opening a v1 store.
    #[serde(default, rename = "effective", skip_serializing)]
    _display: Option<serde::de::IgnoredAny>,
    pub safe_mode: bool,
    pub recovery: Option<Value>,
    pub journal: Option<Value>,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    plugin_updates: BTreeMap<String, updates::Update>,
}
impl Default for StoreState {
    fn default() -> Self {
        Self {
            schema_version: 1,
            revision: 0,
            generation: 0,
            packages: vec![],
            desired: Value::Null,
            _display: None,
            safe_mode: false,
            recovery: None,
            journal: None,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            plugin_updates: BTreeMap::new(),
        }
    }
}
impl StoreState {
    fn clear_interface_theme_for(&mut self, id: &str) {
        if self.desired["skin"]["packageId"] == id {
            self.desired["skin"] = Value::Null;
        }
    }
}
#[derive(PartialEq)]
struct ImportTarget {
    current: Option<String>,
    candidate: Option<String>,
}

impl From<&Entry> for ImportTarget {
    fn from(entry: &Entry) -> Self {
        Self { current: entry.current.clone(), candidate: entry.candidate.clone() }
    }
}

struct Stage {
    target: Option<ImportTarget>,
    package: InspectedPackage,
    repair: bool,
    expires: Instant,
    expiry_signal: Option<tokio::sync::oneshot::Sender<()>>,
}

pub(super) struct StageExpiry {
    ticket: String,
    deadline: Instant,
    closed: tokio::sync::oneshot::Receiver<()>,
}

impl StageExpiry {
    pub(super) async fn wait(self) -> Option<String> {
        tokio::select! {
            biased;
            _ = self.closed => None,
            _ = tokio::time::sleep_until(self.deadline.into()) => Some(self.ticket),
        }
    }
}
#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PlaybackSlot {
    Effect,
    Lyrics,
}

impl PlaybackSlot {
    const ALL: [Self; 2] = [Self::Effect, Self::Lyrics];

    fn key(self) -> &'static str {
        match self {
            Self::Effect => "effect",
            Self::Lyrics => "lyrics",
        }
    }
}

struct Instance {
    authority: ThemeAuthority,
    source: Arc<InspectedPackage>,
    token: String,
    id: String,
    digest: String,
    trial: bool,
    slot: Option<PlaybackSlot>,
}
pub struct Repository {
    db: Connection,
    pub state: StoreState,
    snapshot_session: String,
    snapshot_sequence: std::cell::Cell<u64>,
    stages: HashMap<String, Stage>,
    instances: HashMap<String, Instance>,
    // Ephemeral, just like the instances. Keep the persisted v1 store readable by older hosts.
    playback_epochs: BTreeMap<&'static str, u64>,
    read_only: bool,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    sources: sources::SourceRuntime,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    review_neutral_checkpoints: u64,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    audio_query: Option<audio::Query>,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    pub(crate) audio_runs: audio::driver::Runs,
}
#[inline]
fn checkpoint(phase: &str) {
    #[cfg(feature = "theme-tools")]
    super::test_hooks::checkpoint(phase);
    #[cfg(not(feature = "theme-tools"))]
    let _ = phase;
}
fn storage(e: impl std::fmt::Display) -> super::package::ThemeFault {
    fault("STORAGE_FAILED", "repository", e.to_string())
}
fn manifest(p: &InspectedPackage) -> Result<Value> {
    serde_json::from_slice(&p.content["manifest.json"]).map_err(storage)
}
impl Repository {
    pub fn open(path: &Path) -> Result<Self> {
        #[allow(unused_mut)]
        let mut repository = Self::open_for_app(path)?;
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        if !repository.read_only {
            audio::ledger::recover_publications(&repository.db)?;
            audio::ledger::recover_discards(&mut repository.db)?;
        }
        Ok(repository)
    }

    pub(super) fn open_for_app(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(storage)?;
        }
        let db = Connection::open(path).map_err(storage)?;
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS saved_settings(package TEXT PRIMARY KEY, digest TEXT NOT NULL, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS identities(package TEXT NOT NULL, version TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(package,version)); CREATE TABLE IF NOT EXISTS versions(digest TEXT PRIMARY KEY, report TEXT NOT NULL); CREATE TABLE IF NOT EXISTS files(digest TEXT NOT NULL REFERENCES versions(digest) ON DELETE CASCADE, path TEXT NOT NULL, body BLOB NOT NULL, PRIMARY KEY(digest,path));").map_err(storage)?;
        let body: Option<String> = db
            .query_row("SELECT body FROM state WHERE id=1", [], |r| r.get(0))
            .optional()
            .map_err(storage)?;
        if body.is_none() {
            let count: i64 = db
                .query_row("SELECT COUNT(*) FROM versions", [], |r| r.get(0))
                .map_err(storage)?;
            if count > 0 {
                return Err(fault(
                    "INCOMPATIBLE",
                    "state",
                    "missing repository index; stored packages preserved",
                ));
            }
        }
        let mut read_only = false;
        let mut state = if let Some(body) = body {
            let v: Value = serde_json::from_str(&body).map_err(storage)?;
            if v["schemaVersion"] != 1 {
                read_only = true;
                StoreState {
                    safe_mode: true,
                    ..StoreState::default()
                }
            } else {
                serde_json::from_value(v).map_err(storage)?
            }
        } else {
            StoreState::default()
        };
        if state.recovery.is_some() || state.journal.is_some() {
            state.safe_mode = true;
            state.recovery = None;
            state.journal = None;
            state.revision += 1;
        }
        let mut this = Self {
            snapshot_session: nonce()?,
            snapshot_sequence: std::cell::Cell::new(0),
            db,
            state,
            stages: HashMap::new(),
            instances: HashMap::new(),
            playback_epochs: BTreeMap::new(),
            read_only,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            sources: sources::SourceRuntime::default(),
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            review_neutral_checkpoints: 0,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            audio_query: None,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            audio_runs: audio::driver::Runs::default(),
        };
        if !read_only {
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            audio::ledger::initialize(&this.db)?;
            this.quarantine_at_startup()?;
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            {
                this.recover_interrupted_updates()?;
                audio::ledger::recover_interrupted_transfers(&this.db)?;
            }
            this.persist()?;
            this.collect()?;
        }
        Ok(this)
    }
    fn persist(&mut self) -> Result<()> {
        if self.read_only {
            return Err(fault(
                "INCOMPATIBLE",
                "state",
                "newer state is read-only; use core themes",
            ));
        }
        self.db.execute("INSERT INTO state(id,body) VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET body=excluded.body",[serde_json::to_string(&self.state).map_err(storage)?]).map_err(storage)?;
        Ok(())
    }
    fn save(&mut self, next: StoreState) -> Result<()> {
        self.save_with(next, |_| Ok(()))
    }

    fn save_with(
        &mut self,
        mut next: StoreState,
        write: impl FnOnce(&rusqlite::Transaction<'_>) -> Result<()>,
    ) -> Result<()> {
        next.revision = self.state.revision + 1;
        if self.read_only {
            return Err(fault("INCOMPATIBLE", "state", "newer state cannot be overwritten"));
        }
        let body = serde_json::to_string(&next).map_err(storage)?;
        let tx = self.db.transaction().map_err(storage)?;
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        let mut revoked = Vec::new();
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        for entry in self.state.packages.iter().filter(|entry| entry.api2 && entry.enabled) {
            let retained = next.packages.iter().any(|candidate| candidate.id == entry.id
                && candidate.enabled && !candidate.quarantined && !candidate.source_retry
                && candidate.source_epoch == entry.source_epoch);
            if next.safe_mode || !retained {
                let reason = if next.safe_mode {
                    "SAFE_MODE"
                } else if next.plugin_updates.contains_key(&entry.id) {
                    "SOURCE_UPDATING"
                } else {
                    "SOURCE_REVOKED"
                };
                audio::ledger::revoke(&tx, &entry.id, reason)?;
                revoked.push(entry.id.clone());
            }
        }
        write(&tx)?;
        tx.execute("UPDATE state SET body=?1 WHERE id=1", [body]).map_err(storage)?;
        tx.commit().map_err(storage)?;
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        for id in revoked {
            let _ = self.audio_runs.stop_package(Some(&id));
        }
        self.state = next;
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        if self.audio_query.as_ref().is_some_and(|query| !self.source_authority(&query.authority, true)) {
            let _ = self.take_audio_query();
        }
        Ok(())
    }
    fn check(&self, revision: u64) -> Result<()> {
        if self.read_only {
            return Err(fault(
                "INCOMPATIBLE",
                "state",
                "newer state cannot be overwritten",
            ));
        }
        if revision != self.state.revision {
            return Err(fault(
                "REVISION_CONFLICT",
                "revision",
                "refresh the management snapshot",
            ));
        }
        Ok(())
    }
    fn update_in_progress(&self, id: &str) -> bool {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        { self.state.plugin_updates.contains_key(id) }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        { let _ = id; false }
    }
    fn check_update_idle(&self, id: &str) -> Result<()> {
        if self.update_in_progress(id) {
            return Err(fault("BUSY", "package", "plugin update in progress"));
        }
        Ok(())
    }
    fn collect(&mut self) -> Result<()> {
        let live: HashSet<String> = self
            .state
            .packages
            .iter()
            .flat_map(|p| p.versions.iter().map(|v| v.digest.clone()))
            .collect();
        let digests: Vec<String> = {
            let mut s = self
                .db
                .prepare("SELECT digest FROM versions")
                .map_err(storage)?;
            let rows = s.query_map([], |r| r.get(0)).map_err(storage)?;
            rows.collect::<std::result::Result<_, _>>()
                .map_err(storage)?
        };
        for d in digests {
            if !live.contains(&d) {
                self.db
                    .execute("DELETE FROM versions WHERE digest=?1", [d])
                    .map_err(storage)?;
                checkpoint("cleanup");
            }
        }
        Ok(())
    }
    fn report(&self, digest: &str) -> Result<PackageReport> {
        let report: Option<String> = self
            .db
            .query_row(
                "SELECT CASE WHEN typeof(report)='text' THEN report END FROM versions WHERE digest=?1",
                [digest],
                |r| r.get(0),
            )
            .optional()
            .map_err(storage)?
            .ok_or_else(|| fault("RESOURCE_MISSING", "storage", "stored package report missing"))?;
        let report = report.ok_or_else(|| fault("INVALID_PACKAGE", "storage", "stored package report type changed"))?;
        serde_json::from_str(&report)
            .map_err(|_| fault("INVALID_PACKAGE", "storage", "stored package report invalid"))
    }
    fn load(&self, digest: &str) -> Result<InspectedPackage> {
        let report = self.report(digest)?;
        Self::verify_file_index(&report, digest)?;
        let count: i64 = self.db.query_row(
            "SELECT COUNT(*) FROM files WHERE digest=?1",
            [digest],
            |row| row.get(0),
        ).map_err(storage)?;
        if count < report.files.len() as i64 {
            return Err(fault(
                "RESOURCE_MISSING",
                "storage",
                "stored package incomplete",
            ));
        }
        if count > report.files.len() as i64 {
            return Err(fault("INVALID_PACKAGE", "storage", "unindexed file"));
        }
        let mut content = BTreeMap::new();
        for file in &report.files {
            content.insert(file.path.clone(), Arc::new(self.indexed_file(digest, file)?));
        }
        let package = InspectedPackage { report, content };
        super::plugin::Manifest::verify(&package)?;
        Ok(package)
    }
    fn validate_static_version(&self, entry: &Entry) -> Result<()> {
        let digest = entry.current.as_deref().ok_or_else(|| {
            fault("INVALID_REFERENCE", "version", "installed version is missing")
        })?;
        let package = self.load(digest)?;
        if !package.report.plugin.is_some_and(|manifest| manifest.id == entry.id) {
            return Err(fault("INVALID_PACKAGE", "manifest.json", "static theme identity mismatch"));
        }
        Ok(())
    }

    fn read_installed_api2<T>(
        &mut self,
        id: &str,
        digest: &str,
        read: impl FnOnce(&Self) -> Result<T>,
    ) -> Result<T> {
        let result = read(self);
        if !matches!(&result, Err(error) if matches!(error.code, "INVALID_PACKAGE" | "RESOURCE_MISSING")) {
            return result;
        }
        self.quarantine_current_versions(&[(id.to_owned(), digest.to_owned())])?;
        Err(fault("INTEGRITY_ERROR", "package", PACKAGE_INTEGRITY_MESSAGE))
    }

    fn quarantine_at_startup(&mut self) -> Result<()> {
        let mut corrupt = Vec::new();
        for entry in self.state.packages.iter().filter(|entry| {
            entry.api2 && entry.enabled && !entry.quarantined && !self.update_in_progress(&entry.id)
        }) {
            let Some(digest) = &entry.current else { continue };
            let verified = self.verified_api2_report(&entry.id, digest).map(|_| ());
            let checked = verified.and_then(|()| {
                if self.state.desired["skin"]["packageId"] == entry.id {
                    self.validate_static_version(entry)?;
                }
                Ok(())
            });
            if matches!(checked, Err(error) if matches!(error.code, "INVALID_PACKAGE" | "RESOURCE_MISSING")) {
                corrupt.push((entry.id.clone(), digest.clone()));
            }
        }
        // Revoke before generic restart recovery so affected tasks record the
        // package failure, including if the app exits during this startup.
        self.quarantine_current_versions(&corrupt)
    }

    fn quarantine_current_versions(&mut self, corrupt: &[(String, String)]) -> Result<()> {
        if self.read_only || corrupt.is_empty() {
            return Ok(());
        }
        let mut next = self.state.clone();
        let mut revoked = Vec::new();
        for entry in &mut next.packages {
            if entry.api2 && !entry.quarantined && !self.update_in_progress(&entry.id)
                && corrupt.iter().any(|(id, digest)| *id == entry.id && entry.current.as_ref() == Some(digest))
            {
                entry.enabled = false;
                entry.quarantined = true;
                entry.last_error = Some(PACKAGE_INTEGRITY_MESSAGE.into());
                entry.source_epoch = self.state.revision + 1;
                if next.desired["skin"]["packageId"] == entry.id {
                }
                revoked.push(entry.id.clone());
            }
        }
        if !revoked.is_empty() {
            self.save(next)?;
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            for id in revoked {
                self.sources.revoke(&id);
            }
        }
        Ok(())
    }

    fn indexed_file(&self, digest: &str, file: &ThemeFile) -> Result<Vec<u8>> {
        // SQLite's BLOB affinity does not constrain the storage type. Keep invalid
        // or oversized values inside SQLite instead of allocating them in the host.
        let mut query = self.db.prepare_cached(
            "SELECT CASE WHEN typeof(body)='blob' AND length(body)=?3 THEN body END
             FROM files WHERE digest=?1 AND path=?2",
        ).map_err(storage)?;
        let bytes: Option<Vec<u8>> = query.query_row(
            params![digest, file.path, file.size as i64],
            |row| row.get(0),
        ).optional().map_err(storage)?
            .ok_or_else(|| fault("RESOURCE_MISSING", "storage", "stored file missing"))?;
        let bytes = bytes.ok_or_else(|| fault("INVALID_PACKAGE", "storage", "stored file type or length changed"))?;
        if file.hash != blake3::hash(&bytes).to_hex().as_str() {
            return Err(fault("INVALID_PACKAGE", "storage", "stored file changed"));
        }
        Ok(bytes)
    }

    fn verify_file_index(report: &PackageReport, digest: &str) -> Result<()> {
        let limits = super::package::limits();
        if report.digest != digest || report.files.len() > limits.file_count
            || report.files.windows(2).any(|files| files[0].path >= files[1].path)
            || report.files.iter().any(|file| {
                file.size > limits.file_bytes || file.path.contains('\0') || file.hash.len() != 64
                    || !file.hash.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
            || report.files.iter().map(|file| file.size).sum::<u64>() > limits.expanded_bytes
            || super::package::file_index_digest(&report.files).to_hex().as_str() != digest
        {
            return Err(fault("INVALID_PACKAGE", "storage", "stored package index changed"));
        }
        Ok(())
    }

    fn verified_api2_report(&self, id: &str, digest: &str) -> Result<PackageReport> {
        let report = self.report(digest)?;
        Self::verify_file_index(&report, digest)?;
        let invalid = || fault("INVALID_PACKAGE", "storage", "stored interface metadata changed");
        if !report.plugin.as_ref().is_some_and(|manifest| manifest.id == id) {
            return Err(invalid());
        }
        let manifest = report.files.iter()
            .find(|file| file.path == "manifest.json" && file.size <= super::package::limits().json_bytes)
            .ok_or_else(invalid)?;
        // The digest binds this manifest to its original inspection. Keep metadata
        // visible even when the current build gates a capability off.
        let declared = serde_json::from_slice::<super::plugin::Manifest>(&self.indexed_file(digest, manifest)?)
            .map_err(|_| invalid())?;
        if report.plugin.as_ref() != Some(&declared) {
            return Err(invalid());
        }
        Ok(report)
    }
    fn activity(&self) -> Option<Value> {
        Self::activity_for(self.instances.values())
    }
    fn activity_for<'a>(instances: impl Iterator<Item = &'a Instance>) -> Option<Value> {
        let active: Vec<_> = instances.map(|i| json!({"packageId":i.id,"digest":i.digest})).collect();
        (!active.is_empty()).then(|| json!({"phase":"active","instances":active}))
    }
    fn snapshot_reports(&self) -> (serde_json::Map<String, Value>, Vec<(String, String)>) {
        let mut reports = serde_json::Map::new();
        let mut corrupt = Vec::new();
        for p in &self.state.packages {
            for v in &p.versions {
                if p.api2 {
                    match self.verified_api2_report(&p.id, &v.digest) {
                        Ok(report) => { reports.insert(v.digest.clone(), json!(report)); }
                        Err(error) if matches!(error.code, "INVALID_PACKAGE" | "RESOURCE_MISSING")
                            && p.current.as_ref() == Some(&v.digest) =>
                        {
                            corrupt.push((p.id.clone(), v.digest.clone()));
                        }
                        Err(_) => {}
                    }
                    continue;
                }
                if let Ok(text) = self.db.query_row(
                    "SELECT report FROM versions WHERE digest=?1",
                    [&v.digest],
                    |r| r.get::<_, String>(0),
                ) {
                    if let Ok(report) = serde_json::from_str::<Value>(&text) {
                        reports.insert(v.digest.clone(), report);
                    }
                }
            }
        }
        (reports, corrupt)
    }

    pub fn snapshot(&self) -> Value {
        self.snapshot_with_reports(self.snapshot_reports().0)
    }

    pub(crate) fn refresh_snapshot(&mut self) -> Result<Value> {
        let (reports, corrupt) = self.snapshot_reports();
        self.quarantine_current_versions(&corrupt)?;
        Ok(self.snapshot_with_reports(reports))
    }

    fn snapshot_with_reports(&self, reports: serde_json::Map<String, Value>) -> Value {
        let mut state = json!(self.state);
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        state.as_object_mut().unwrap().remove("pluginUpdates");
        let updating: Vec<&str> = self.state.packages.iter()
            .filter(|entry| self.update_in_progress(&entry.id))
            .map(|entry| entry.id.as_str()).collect();
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        let deferred_recovery: Vec<&str> = self.state.plugin_updates.iter()
            .filter(|(id, update)| self.defers_update_recovery(id, update))
            .map(|(id, _)| id.as_str()).collect();
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let deferred_recovery: Vec<&str> = Vec::new();
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        let stopping: Vec<&str> = self.state.packages.iter()
            .filter(|entry| entry.api2
                && (!entry.enabled || entry.quarantined || entry.source_retry || self.state.safe_mode)
                && self.package_stopping(&entry.id))
            .map(|entry| entry.id.as_str()).collect();
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let stopping: Vec<&str> = Vec::new();
        let sequence = self.snapshot_sequence.get() + 1;
        self.snapshot_sequence.set(sequence);
        json!({"state":state,"reports":reports,"readOnly":self.read_only,"runtime":{
            "sessionId":self.snapshot_session,
            "sequence":sequence,
            "instances":self.instances.len(),
            "playbackEpochs":self.playback_epochs,
            "staging":self.stages.len(),
            "updating":updating,
            "deferredRecovery":deferred_recovery,
            "stopping":stopping,
            "pluginCapabilities":super::CAPABILITIES,
            "bundledPackages":self.bundled_catalog(&reports)
        }})
    }
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn package_stopping(&self, id: &str) -> bool {
        self.sources.stopping(id) || self.audio_runs.stopping(id)
    }
    pub fn interface_image(&mut self, id: &str, digest: &str, theme_id: Option<&str>) -> Result<Value> {
        let entry = self
            .state
            .packages
            .iter()
            .find(|entry| entry.id == id && entry.api2 && entry.current.as_deref() == Some(digest))
            .ok_or_else(|| {
                fault(
                    "INVALID_REFERENCE",
                    "package",
                    "static theme version unavailable",
                )
            })?;
        if theme_id.is_some_and(|theme| {
            self.state.safe_mode
                || !entry.enabled
                || entry.quarantined
                || self.state.desired["enabled"]["skin"] != true
                || self.state.desired["skin"]["packageId"] != id
                || self.state.desired["skin"]["id"] != theme
        }) {
            return Err(fault(
                "PERMISSION_DENIED",
                "theme",
                "theme is no longer selected",
            ));
        }
        self.read_installed_api2(id, digest, |repo| repo.read_interface_image(id, digest, theme_id))
    }

    fn read_interface_image(&self, id: &str, digest: &str, theme_id: Option<&str>) -> Result<Value> {
        let report = self.verified_api2_report(id, digest)?;
        let manifest = report.plugin.as_ref().ok_or_else(|| {
            fault(
                "INVALID_PACKAGE",
                "manifest.json",
                "missing static theme metadata",
            )
        })?;
        let path = match theme_id {
            Some(theme) => match manifest.background(theme) {
                Some(path) => path,
                None => return Ok(Value::Null),
            },
            None => manifest.icon.as_str(),
        };
        let file = report
            .files
            .iter()
            .find(|f| f.path == path)
            .ok_or_else(|| fault("RESOURCE_MISSING", "image", "image is unavailable"))?;
        let max = if theme_id.is_some() {
            2 * 1024 * 1024
        } else {
            512 * 1024
        };
        if file.size > max
            || !matches!(
                file.mime.as_str(),
                "image/png" | "image/webp" | "image/jpeg"
            )
        {
            return Err(fault("INVALID_PACKAGE", "image", "invalid image metadata"));
        }
        let bytes = self.indexed_file(digest, file)?;
        use base64::Engine;
        Ok(json!(format!(
            "data:{};base64,{}",
            file.mime,
            base64::engine::general_purpose::STANDARD.encode(bytes)
        )))
    }
    // Desktop release IPC accepts a single archive format. Development
    // fixtures still exercise the existing playback and preset adapters.
    pub(super) fn read_import(path: &Path) -> Result<InspectedPackage> {
        #[cfg(debug_assertions)]
        return super::package::inspect_package(path);
        #[cfg(not(debug_assertions))]
        if path.extension().and_then(|v| v.to_str()) == Some("nmplugin") && !path.is_dir() {
            super::package::inspect_plugin_package(path)
        } else {
            Err(fault("INCOMPATIBLE", "package", "expected a .nmplugin archive"))
        }
    }

    pub(super) fn inspect_import(&mut self, path: &Path) -> Result<Value> {
        self.stage_inspected(Self::read_import(path))
    }

    #[cfg(any(debug_assertions, test))]
    pub fn inspect(&mut self, path: &Path) -> Result<Value> {
        self.stage_inspected(super::package::inspect_package(path))
    }
    fn bundled_catalog(&self, reports: &serde_json::Map<String, Value>) -> Vec<Value> {
        super::package::bundled_packages().iter().filter_map(|package| {
            let manifest = package.report.plugin.as_ref()?;
            let digest = &package.report.digest;
            let entry = self.state.packages.iter().find(|p| p.id == manifest.id);
            let action = match entry {
                None => Some("install"),
                Some(p) if p.api2 && p.current.as_ref() == Some(digest) => {
                    (!reports.contains_key(digest)).then_some("repair")
                }
                #[cfg(any(target_os = "macos", target_os = "windows"))]
                Some(p) if p.api2 && super::CAPABILITIES.updates && p.candidate.as_ref() != Some(digest) => {
                    let current = p.versions.iter().find(|v| Some(&v.digest) == p.current.as_ref())?;
                    let old = super::package::plugin_version(&current.version).ok()?;
                    let next = super::package::plugin_version(&manifest.version).ok()?;
                    next.cmp_precedence(&old).is_gt().then_some("update")
                }
                _ => None,
            };
            Some(json!({
                "id":manifest.id, "name":manifest.name, "version":manifest.version, "digest":digest,
                "action":action,
            }))
        }).collect()
    }

    pub(super) fn read_bundled(digest: &str) -> Result<InspectedPackage> {
        super::package::bundled_packages().iter()
            .find(|package| package.report.digest == digest)
            .cloned()
            .ok_or_else(|| fault("INCOMPATIBLE", "package", "bundled extension unavailable"))
    }

    pub(super) fn inspect_bundled(&mut self, digest: &str) -> Result<Value> {
        self.stage_inspected(Self::read_bundled(digest))
    }

    fn check_identity(&self, id: &str, version: &str, digest: &str) -> Result<()> {
        let known: Option<String> = self
            .db
            .query_row(
                "SELECT digest FROM identities WHERE package=?1 AND version=?2",
                params![id, version],
                |r| r.get(0),
            )
            .optional()
            .map_err(storage)?;
        if known.as_ref().is_some_and(|d| d != digest) {
            return Err(fault(
                "VERSION_CONFLICT",
                "version",
                "same version has different content, including a previously pruned version",
            ));
        }
        Ok(())
    }

    // Run at preview and again under the install lock. A field conflict is
    // reviewable, but a missing migration cannot replace a valid candidate.
    fn check_plugin_import(
        &self,
        candidate: &super::plugin::Manifest,
        digest: &str,
        entry: Option<&Entry>,
    ) -> Result<()> {
        self.check_identity(&candidate.id, &candidate.version, digest)?;
        let Some(entry) = entry else { return Ok(()) };
        if !entry.api2 {
            return Err(fault("VERSION_CONFLICT", "id", "package ID belongs to another format"));
        }
        self.check_update_idle(&entry.id)?;
        if entry.current.as_deref() != Some(digest) {
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            self.validate_candidate(entry, candidate)?;
            #[cfg(not(any(target_os = "macos", target_os = "windows")))]
            return Err(fault("INCOMPATIBLE", "version", "updates require the desktop host"));
        }
        Ok(())
    }

    pub(super) fn begin_inspection(&mut self) -> Result<u64> {
        self.check(self.state.revision)?;
        self.stages.clear();
        Ok(self.state.revision)
    }

    pub(super) fn finish_inspection(&mut self, revision: u64, package: InspectedPackage) -> Result<Value> {
        self.check(revision)?;
        self.stage_inspected(Ok(package))
    }

    fn stage_inspected(&mut self, package: Result<InspectedPackage>) -> Result<Value> {
        self.stages.clear();
        let package = package?;
        let digest = &package.report.digest;
        let installed = if let Some(candidate) = &package.report.plugin {
            let entry = self.state.packages.iter().find(|entry| entry.id == candidate.id);
            self.check_plugin_import(candidate, digest, entry)?;
            entry
        } else {
            identity(&manifest(&package)?)?;
            None
        };
        let target = installed.map(ImportTarget::from);
        let same_version = installed.is_some_and(|entry| entry.current.as_ref() == Some(digest));
        let replacing = installed.filter(|_| !same_version).and_then(|entry| {
            let pending = entry.candidate.as_ref().filter(|pending| *pending != digest)?;
            entry.versions.iter().find(|v| &v.digest == pending)
        }).map(|v| json!({"digest":v.digest,"version":v.version}));
        let repair = if same_version {
            match self.load(digest) {
                Ok(installed) => serde_json::to_value(installed.report).map_err(storage)?
                    != serde_json::to_value(&package.report).map_err(storage)?,
                Err(error) if matches!(error.code, "INVALID_PACKAGE" | "RESOURCE_MISSING") => true,
                Err(error) => return Err(error),
            }
        } else {
            false
        };
        let ticket = nonce()?;
        let report = package.report.clone();
        self.stages.insert(
            ticket.clone(),
            Stage {
                target,
                package,
                repair,
                expires: Instant::now() + Duration::from_secs(600),
                expiry_signal: None,
            },
        );
        checkpoint("staged");
        Ok(json!({"ticket":ticket,"report":report,"repair":repair,"replacingCandidate":replacing}))
    }
    pub fn discard(&mut self, ticket: &str) {
        self.stages.remove(ticket);
    }

    pub(super) fn arm_stage_expiry(&mut self, ticket: &str) -> Option<StageExpiry> {
        let stage = self.stages.get_mut(ticket)?;
        let (signal, closed) = tokio::sync::oneshot::channel();
        stage.expiry_signal = Some(signal);
        Some(StageExpiry { ticket: ticket.into(), deadline: stage.expires, closed })
    }

    pub(super) fn expire_stage(&mut self, ticket: &str) -> bool {
        let expired = self.stages.get(ticket).is_some_and(|stage| stage.expires <= Instant::now());
        if expired { self.discard(ticket); }
        expired
    }

    pub fn install(&mut self, revision: u64, ticket: &str) -> Result<Value> {
        let stage = self
            .stages
            .remove(ticket)
            .filter(|s| s.expires > Instant::now())
            .ok_or_else(|| fault("CANCELLED", "ticket", "staging expired"))?;
        self.check(revision)?;
        let pkg = stage.package;
        let m = manifest(&pkg)?;
        let (id, version) = identity(&m)?;
        let digest = pkg.report.digest.clone();
        let api2 = pkg.report.plugin.is_some();
        let index = self.state.packages.iter().position(|entry| entry.id == id);
        let installed = index.map(|i| &self.state.packages[i]);
        if let Some(candidate) = &pkg.report.plugin {
            if installed.map(ImportTarget::from) != stage.target {
                return Err(fault("REVISION_CONFLICT", "candidate", "已安装版本或候选已变化，请重新导入"));
            }
            self.check_plugin_import(candidate, &digest, installed)?;
        } else {
            self.check_identity(&id, &version, &digest)?;
            if let Some(entry) = installed {
                if entry.api2 {
                    return Err(fault("VERSION_CONFLICT", "id", "package ID belongs to another format"));
                }
                self.check_update_idle(&id)?;
            }
        }
        if stage.repair {
            return self.repair_installed_version(&id, &version, pkg);
        }
        if index.is_none() && self.state.packages.len() >= 32 {
            return Err(fault(
                "RESOURCE_LIMIT",
                "packages",
                "32 local packages maximum",
            ));
        }
        if let Some(v) = installed.and_then(|p| p.versions.iter().find(|v| v.version == version)) {
            if v.digest == digest {
                return Ok(self.snapshot());
            }
            return Err(fault("VERSION_CONFLICT", "version", "same version has different content"));
        }
        let mut next = self.state.clone();
        self.check_install_capacity(&pkg, None)?;
        let mut settings = serde_json::Map::new();
        for f in m["settings"]["fields"]
            .as_array()
            .ok_or_else(|| fault("INVALID_PACKAGE", "settings", "missing fields"))?
        {
            settings.insert(f["id"].as_str().unwrap_or("").into(), f["default"].clone());
        }
        let saved: Option<(String, String)> = self
            .db
            .query_row(
                "SELECT digest,body FROM saved_settings WHERE package=?1",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .ok();
        let settings_version = m["settings"]["version"].as_u64().unwrap_or(1);
        let mut restored = false;
        if let Some((saved_digest, body)) = saved {
            if saved_digest == digest {
                if let Ok(value) = serde_json::from_str::<Value>(&body) {
                    let validation = match &pkg.report.plugin {
                        Some(plugin) => plugin.settings.validate_values(settings_version, &value),
                        None => super::authority::validate_settings(&m, &value),
                    };
                    if validation.is_ok() {
                        if let Some(object) = value.as_object() {
                            settings = object.clone();
                            restored = true;
                        }
                    }
                }
            }
        }
        let v = Version {
            digest: digest.clone(),
            version: version.clone(),
            grants: vec![],
            media_grants: vec![],
            settings: Value::Object(settings),
            settings_version,
            prepared: restored,
        };
        let p = if let Some(i) = index {
            &mut next.packages[i]
        } else {
            next.packages.push(Entry {
                id: id.clone(),
                api2,
                source_epoch: if api2 { next.revision + 1 } else { 0 },
                ..Entry::default()
            });
            next.packages.last_mut().unwrap()
        };
        p.versions.retain(|v| {
            Some(&v.digest) == p.current.as_ref() || Some(&v.digest) == p.previous.as_ref()
        });
        p.versions.push(v);
        if api2 && index.is_none() {
            p.current = Some(digest.clone());
        } else {
            p.candidate = Some(digest.clone());
        }
        next.revision += 1;
        // Data and index become visible together; rollback leaves the complete old state.
        let tx = self.db.transaction().map_err(storage)?;
        tx.execute("INSERT INTO identities(package,version,digest) VALUES(?1,?2,?3) ON CONFLICT DO NOTHING",params![id,version,digest]).map_err(storage)?;
        Self::write_package_content(&tx, &pkg)?;
        checkpoint("install-files");
        tx.execute(
            "UPDATE state SET body=?1 WHERE id=1",
            [serde_json::to_string(&next).map_err(storage)?],
        )
        .map_err(storage)?;
        tx.commit().map_err(storage)?;
        self.state = next;
        let _ = self.collect();
        Ok(self.snapshot())
    }

    fn check_install_capacity(&self, package: &InspectedPackage, replacing: Option<&str>) -> Result<()> {
        let used: i64 = self.db.query_row(
            "SELECT COALESCE(SUM(length(body)),0) FROM files WHERE ?1 IS NULL OR digest<>?1",
            [replacing],
            |row| row.get(0),
        ).map_err(storage)?;
        let bytes: u64 = package.report.files.iter().map(|file| file.size).sum();
        if u64::try_from(used).map_err(storage)?.saturating_add(bytes) > 1024 * 1024 * 1024 {
            return Err(fault("RESOURCE_LIMIT", "repository", "local repository limit 1 GiB; remove unused packages"));
        }
        Ok(())
    }

    fn write_package_content(tx: &rusqlite::Transaction<'_>, package: &InspectedPackage) -> Result<()> {
        let digest = &package.report.digest;
        tx.execute(
            "INSERT INTO versions(digest,report) VALUES(?1,?2) ON CONFLICT DO NOTHING",
            params![digest, serde_json::to_string(&package.report).map_err(storage)?],
        ).map_err(storage)?;
        for (path, bytes) in &package.content {
            tx.execute(
                "INSERT INTO files(digest,path,body) VALUES(?1,?2,?3) ON CONFLICT DO NOTHING",
                params![digest, path, bytes.as_slice()],
            ).map_err(storage)?;
        }
        Ok(())
    }

    fn repair_installed_version(&mut self, id: &str, version: &str, package: InspectedPackage) -> Result<Value> {
        self.check_update_idle(id)?;
        let digest = &package.report.digest;
        let conflict = || fault("REVISION_CONFLICT", "package", "已安装版本已变更，请重新审核修复");
        let mut next = self.state.clone();
        let entry = next.packages.iter_mut().find(|entry| {
            entry.api2 && entry.id == id && entry.current.as_ref() == Some(digest)
        }).ok_or_else(conflict)?;
        let current = entry.versions.iter_mut().find(|item| item.version == version && item.digest == *digest)
            .ok_or_else(conflict)?;
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        if self.sources.busy(id) || self.audio_runs.busy(id) {
            self.quarantine_current_versions(&[(id.to_owned(), digest.clone())])?;
            return Err(fault("INTEGRITY_ERROR", "package", "扩展已隔离，请等待清理后重新导入修复"));
        }
        self.check_install_capacity(&package, Some(digest))?;
        current.grants.clear();
        current.media_grants.clear();
        entry.enabled = false;
        entry.quarantined = false;
        entry.source_retry = false;
        entry.failures = 0;
        entry.last_error = None;
        entry.source_epoch = self.state.revision + 1;
        self.save_with(next, |tx| {
            tx.execute("DELETE FROM versions WHERE digest=?1", [digest]).map_err(storage)?;
            Self::write_package_content(tx, &package)
        })?;
        Ok(self.snapshot())
    }
    pub fn configure(
        &mut self,
        revision: u64,
        id: &str,
        digest: &str,
        grants: Vec<String>,
        settings: Value,
    ) -> Result<Value> {
        self.check(revision)?;
        let pkg = self.load(digest)?;
        if pkg.report.plugin.is_some() {
            return Err(fault(
                "INCOMPATIBLE",
                "settings",
                "static themes have no configurable settings",
            ));
        }
        if identity(&manifest(&pkg)?)?.0 != id {
            return Err(fault("PERMISSION_DENIED", "package", "identity mismatch"));
        }
        let m = manifest(&pkg)?;
        let requested: HashSet<&str> = m["capabilities"]["required"]
            .as_array()
            .into_iter()
            .flatten()
            .chain(
                m["capabilities"]["optional"]
                    .as_array()
                    .into_iter()
                    .flatten(),
            )
            .filter_map(Value::as_str)
            .collect();
        if grants.len() > 6
            || grants
                .iter()
                .any(|g| !requested.contains(g.as_str()) || g == "artwork.current")
        {
            return Err(fault(
                "PERMISSION_DENIED",
                "grants",
                "undeclared or unavailable capability",
            ));
        }
        super::authority::validate_settings(&m, &settings)?;
        let mut next = self.state.clone();
        let p = next
            .packages
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| fault("INVALID_REFERENCE", "package", "unknown package"))?;
        let v = p
            .versions
            .iter_mut()
            .find(|v| v.digest == digest)
            .ok_or_else(|| fault("INVALID_REFERENCE", "version", "unknown version"))?;
        v.grants = grants;
        v.settings = settings;
        v.prepared = true;
        if p.current.as_deref() == Some(digest) {
            self.stop(id);
            next.generation += 1;
        }
        next.recovery = self.activity();
        checkpoint("migration-copy");
        self.save(next)?;
        checkpoint("candidate-saved");
        Ok(self.snapshot())
    }
    fn stop(&mut self, id: &str) {
        self.instances.retain(|_, i| i.id != id);
        for slot in PlaybackSlot::ALL {
            if self.state.desired[slot.key()]["packageId"] == id {
                self.playback_epochs.insert(slot.key(), self.state.revision + 1);
            }
        }
    }

    fn save_selection(&mut self, mut next: StoreState, desired: Value, reconfigured: Option<&str>) -> Result<()> {
        let reset = desired["schemaVersion"] != 2
            || (!next.desired.is_null() && next.desired["schemaVersion"] != 2);
        let changed: Vec<_> = PlaybackSlot::ALL.into_iter().filter(|slot| {
            let key = slot.key();
            reset || next.desired[key] != desired[key]
                || (!desired[key].is_null() && next.desired["enabled"][key] != desired["enabled"][key])
                || reconfigured.is_some_and(|id| desired[key]["packageId"] == id)
        }).collect();
        next.desired = desired;
        if changed.is_empty() && reconfigured.is_none() {
            return self.save(next);
        }
        // Old callers without a slot retain conservative revocation. Trials
        // are independent of playback selection.
        let keep = |i: &Instance| {
            reconfigured != Some(i.id.as_str())
                && (i.trial || i.slot.is_some_and(|s| !changed.contains(&s)))
        };
        next.generation += 1;
        next.recovery = Self::activity_for(self.instances.values().filter(|i| keep(i)));
        // A failed SQLite commit must leave both existing sessions usable.
        self.save(next)?;
        self.instances.retain(|_, i| keep(i));
        for slot in changed {
            self.playback_epochs.insert(slot.key(), self.state.revision);
        }
        Ok(())
    }
    pub fn preset(
        &mut self,
        revision: u64,
        id: &str,
        digest: &str,
        preset: &str,
    ) -> Result<Value> {
        self.check(revision)?;
        if self.state.safe_mode {
            return Err(fault("SAFE_MODE", "preset", "resume explicitly from management"));
        }
        let mut next = self.state.clone();
        let version = next.packages.iter_mut()
            .find(|p| !p.api2 && p.id == id && p.current.as_deref() == Some(digest)
                && p.enabled && !p.quarantined)
            .and_then(|p| p.versions.iter_mut().find(|v| v.digest == digest))
            .ok_or_else(|| fault("PERMISSION_DENIED", "preset", "version not active"))?;
        let manifest = manifest(&self.load(digest)?)?;
        if identity(&manifest)?.0 != id {
            return Err(fault("PERMISSION_DENIED", "preset", "package mismatch"));
        }
        let (desired, settings) = super::coexistence::preset(
            &manifest, preset, &next.desired, &version.settings, &version.grants,
        )?;
        let reconfigured = (version.settings != settings).then_some(id);
        version.settings = settings;
        self.save_selection(next, desired, reconfigured)?;
        Ok(self.snapshot())
    }
    pub fn toggle(&mut self, revision: u64, id: &str, enabled: bool) -> Result<Value> {
        self.check(revision)?;
        let mut next = self.state.clone();
        if enabled {
            self.check_update_idle(id)?;
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        if !enabled {
            self.abandon_recovery_on_disable(&mut next, id)?;
        }
        let p = next
            .packages
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| fault("INVALID_REFERENCE", "package", "unknown package"))?;
        if p.api2 {
            let clear_selection = !enabled || !p.enabled;
            if enabled {
                if p.current.as_deref().and_then(|d| self.report(d).ok())
                    .and_then(|report| report.plugin).is_some_and(|plugin| plugin.has_executable()) {
                    return Err(fault("PERMISSION_DENIED", "package", "source activation requires host approval"));
                }
                let checked = self.validate_static_version(p);
                p.enabled = checked.is_ok();
                p.quarantined = checked.is_err();
                p.last_error = checked.err().map(|err| err.message);
            } else {
                p.enabled = false;
                p.source_epoch = self.state.revision + 1;
            }
            if clear_selection {
                next.clear_interface_theme_for(id);
            }
            self.save(next)?;
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            if !enabled {
                self.sources.revoke(id);
            }
            return Ok(self.snapshot());
        }
        p.enabled = enabled;
        if enabled {
            p.quarantined = false;
            p.failures = 0;
        }
        self.stop(id);
        next.generation += 1;
        next.recovery = self.activity();
        self.save(next)?;
        Ok(self.snapshot())
    }
    pub fn remove(&mut self, revision: u64, id: &str) -> Result<Value> {
        self.remove_with_settings(revision, id, false)
    }
    pub fn remove_with_settings(
        &mut self,
        revision: u64,
        id: &str,
        keep_settings: bool,
    ) -> Result<Value> {
        let p = self
            .state
            .packages
            .iter()
            .find(|p| p.id == id);
        // A retried removal can acknowledge an already-absent package. An
        // installed package still needs the current revision, including a reinstall.
        if p.is_none() && !self.read_only && revision <= self.state.revision {
            let known: bool = self.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM identities WHERE package=?1)",
                [id],
                |row| row.get(0),
            ).map_err(storage)?;
            if known {
                return Ok(self.snapshot());
            }
        }
        self.check(revision)?;
        self.check_update_idle(id)?;
        let p = p.ok_or_else(|| fault("INVALID_REFERENCE", "package", "unknown package"))?;
        let api2 = p.api2;
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        if api2 && (self.sources.busy(id) || self.audio_runs.busy(id)) {
            return Err(fault("BUSY", "package", "wait for source cleanup before uninstalling"));
        }
        if api2 && p.enabled {
            return Err(fault(
                "PERMISSION_DENIED",
                "package",
                "disable the plugin before uninstalling",
            ));
        }
        let removed_digests = if api2 {
            p.versions.iter().map(|version| version.digest.clone()).collect::<Vec<_>>()
        } else {
            Vec::new()
        };
        let saved = if keep_settings {
            p.current
                .as_ref()
                .or(p.candidate.as_ref())
                .and_then(|d| p.versions.iter().find(|v| &v.digest == d))
                .cloned()
        } else {
            None
        };
        let mut next = self.state.clone();
        next.packages.retain(|p| p.id != id);
        next.revision += 1;
        if api2 {
            next.clear_interface_theme_for(id);
        } else {
            next.generation += 1;
            self.stop(id);
            next.recovery = self.activity();
        }
        let tx = self.db.transaction().map_err(storage)?;
        if let Some(v) = saved {
            let count: i64 = tx
                .query_row(
                    "SELECT COUNT(*) FROM saved_settings WHERE package<>?1",
                    [id],
                    |r| r.get(0),
                )
                .map_err(storage)?;
            if count >= 32 {
                return Err(fault("RESOURCE_LIMIT","settings","32 retained package configurations maximum; uninstall without retaining parameters"));
            }
            tx.execute("INSERT INTO saved_settings(package,digest,body) VALUES(?1,?2,?3) ON CONFLICT(package) DO UPDATE SET digest=excluded.digest,body=excluded.body",params![id,v.digest,serde_json::to_string(&v.settings).map_err(storage)?]).map_err(storage)?;
        } else {
            tx.execute("DELETE FROM saved_settings WHERE package=?1", [id])
                .map_err(storage)?;
        }
        for digest in removed_digests {
            tx.execute("DELETE FROM versions WHERE digest=?1", [digest])
                .map_err(storage)?;
        }
        tx.execute(
            "UPDATE state SET body=?1 WHERE id=1",
            [serde_json::to_string(&next).map_err(storage)?],
        )
        .map_err(storage)?;
        tx.commit().map_err(storage)?;
        self.state = next;
        let _ = self.collect();
        Ok(self.snapshot())
    }
    pub fn select(&mut self, revision: u64, desired: Value) -> Result<Value> {
        self.check(revision)?;
        if serde_json::to_vec(&desired).map_err(storage)?.len() > 4096 {
            return Err(fault("RESOURCE_LIMIT", "selection", "selection too large"));
        }
        if self.state.desired["skin"] != desired["skin"]
            || (self.state.desired["enabled"]["skin"] != true && desired["enabled"]["skin"] == true)
        {
            if let Some(entry) = self.state
                .packages
                .iter()
                .find(|p| p.api2 && desired["skin"]["packageId"] == p.id)
            {
                let unavailable = || fault("INVALID_REFERENCE", "skin", "static theme is unavailable");
                let digest = entry.current.clone()
                    .filter(|_| entry.enabled && !entry.quarantined && !self.state.safe_mode)
                    .ok_or_else(unavailable)?;
                let id = entry.id.clone();
                let selected = self.read_installed_api2(&id, &digest, |repo| {
                    let package = repo.load(&digest)?;
                    let manifest = package.report.plugin.filter(|manifest| manifest.id == id)
                        .ok_or_else(|| fault("INVALID_PACKAGE", "storage", "static theme identity mismatch"))?;
                    Ok(desired["skin"]["id"].as_str().is_some_and(|theme| manifest.has_theme(theme)))
                })?;
                if !selected {
                    return Err(unavailable());
                }
            }
        }
        self.save_selection(self.state.clone(), desired, None)?;
        Ok(self.snapshot())
    }
    pub fn safe(&mut self, revision: u64, enabled: bool) -> Result<Value> {
        self.check(revision)?;
        if enabled == self.state.safe_mode {
            return Ok(self.snapshot());
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        if !enabled && self.state.packages.iter().any(|entry| self.package_stopping(&entry.id)) {
            return Err(fault("BUSY", "package", "wait for source cleanup before leaving safe mode"));
        }
        let mut next = self.state.clone();
        next.safe_mode = enabled;
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        if enabled {
            next.defer_plugin_recovery();
        }
        for package in next.packages.iter_mut().filter(|package| package.api2) {
            package.source_epoch = self.state.revision + 1;
        }
        next.recovery = None;
        next.journal = None;
        self.instances.clear();
        for slot in PlaybackSlot::ALL {
            self.playback_epochs.insert(slot.key(), self.state.revision + 1);
        }
        next.generation += 1;
        self.save(next)?;
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        if enabled {
            let _ = self.sources.revoke_all();
        }
        Ok(self.snapshot())
    }
    pub fn begin(&mut self, revision: u64, id: &str, digest: &str, trial: bool) -> Result<Value> {
        self.begin_with_format(revision,id,digest,trial,false,None)
    }
    pub fn begin_coexistent(&mut self, revision: u64, id: &str, digest: &str, trial: bool) -> Result<Value> {
        self.begin_with_format(revision,id,digest,trial,true,None)
    }
    pub(super) fn begin_slot(&mut self, revision: u64, id: &str, digest: &str, slot: PlaybackSlot) -> Result<Value> {
        self.begin_with_format(revision, id, digest, false, true, Some(slot))
    }
    // Legacy repository tests/tools may inspect the old model; the production
    // command always requires coexistence. No IPC option can disable this gate.
    fn begin_with_format(&mut self, revision: u64, id: &str, digest: &str, trial: bool, coexistence: bool, slot: Option<PlaybackSlot>) -> Result<Value> {
        self.check(revision)?;
        if let Some(slot) = slot {
            let key = slot.key();
            if self.state.desired[key]["packageId"] != id || self.state.desired["enabled"][key] != true {
                return Err(fault("CANCELLED", key, "playback slot is no longer selected"));
            }
        }
        if self.state.safe_mode {
            return Err(fault(
                "SAFE_MODE",
                "activation",
                "resume explicitly from management",
            ));
        }
        if self.instances.len() >= 8 {
            return Err(fault("RESOURCE_LIMIT", "instances", "instance limit"));
        }
        let p = self
            .state
            .packages
            .iter()
            .find(|p| p.id == id)
            .ok_or_else(|| fault("INVALID_REFERENCE", "package", "unknown package"))?;
        if p.api2 {
            return Err(fault(
                "INCOMPATIBLE",
                "activation",
                "static themes cannot open a legacy runtime",
            ));
        }
        if p.quarantined || (!trial && (!p.enabled || p.current.as_deref() != Some(digest))) {
            return Err(fault(
                "PERMISSION_DENIED",
                "activation",
                "disabled, quarantined or not approved",
            ));
        }
        let v = p
            .versions
            .iter()
            .find(|v| v.digest == digest)
            .ok_or_else(|| fault("INVALID_REFERENCE", "version", "unknown version"))?
            .clone();
        let source = if let Some(instance) = self.instances.values().find(|i| i.digest == digest) {
            instance.source.clone()
        } else {
            let report: String = self
                .db
                .query_row(
                    "SELECT report FROM versions WHERE digest=?1",
                    [digest],
                    |r| r.get(0),
                )
                .map_err(storage)?;
            let report: PackageReport = serde_json::from_str(&report).map_err(storage)?;
            let mut seen = HashSet::new();
            let active: u64 = self
                .instances
                .values()
                .filter(|i| seen.insert(i.digest.clone()))
                .map(|i| i.source.report.files.iter().map(|f| f.size).sum::<u64>())
                .sum();
            if active + report.files.iter().map(|f| f.size).sum::<u64>() > 512 * 1024 * 1024 {
                return Err(fault(
                    "RESOURCE_LIMIT",
                    "instances",
                    "active native snapshots exceed 512 MiB",
                ));
            }
            Arc::new(self.load(digest)?)
        };
        if coexistence {
            let manifest = manifest(&source)?;
            super::coexistence::format(&manifest)?;
            if let Some(slot) = slot {
                let key = slot.key();
                super::coexistence::check_slot(&manifest, key, &self.state.desired[key]["id"], &v.grants)?;
            }
        }
        let mut authority = ThemeAuthority::shared(source.clone());
        let token = authority.open("main", digest, &v.grants)?;
        let instance = nonce()?;
        let mut next = self.state.clone();
        next.recovery =
            Some(json!({"packageId":id,"digest":digest,"phase":if trial{"trial"}else{"active"}}));
        if trial {
            next.journal = next.recovery.clone();
        }
        self.save(next)?;
        checkpoint("trial-open");
        self.instances.insert(
            instance.clone(),
            Instance {
                authority,
                source,
                token,
                id: id.into(),
                digest: digest.into(),
                trial,
                slot,
            },
        );
        Ok(json!({"instance":instance,"revision":self.state.revision,"settings":v.settings}))
    }
    pub fn finish(
        &mut self,
        revision: u64,
        instance: &str,
        success: bool,
        error: &str,
    ) -> Result<Value> {
        self.check(revision)?;
        let i = self
            .instances
            .remove(instance)
            .ok_or_else(|| fault("CANCELLED", "instance", "instance revoked"))?;
        let scoped_failure = !success && !i.trial && super::coexistence::format(&manifest(&i.source)?).is_ok();
        let mut next = self.state.clone();
        let p = next
            .packages
            .iter_mut()
            .find(|p| p.id == i.id)
            .ok_or_else(|| fault("INVALID_REFERENCE", "package", "removed"))?;
        if success && i.trial {
            if p.current.as_deref() != Some(&i.digest) {
                p.previous = p.current.take();
                p.current = Some(i.digest.clone());
            }
            p.candidate = None;
            p.enabled = true;
            p.failures = 0;
            p.quarantined = false;
            p.last_error = None;
            p.versions.retain(|v| {
                Some(&v.digest) == p.current.as_ref() || Some(&v.digest) == p.previous.as_ref()
            });
        }
        if !success {
            p.failures += 1;
            p.quarantined = p.failures >= 3;
            p.last_error = Some(error.chars().take(128).collect());
        }
        if (!success && !scoped_failure) || success && i.trial || p.quarantined {
            self.stop(&i.id);
            next.generation += 1;
        }
        next.recovery = self.activity();
        next.journal = None;
        checkpoint("before-version-commit");
        self.save(next)?;
        checkpoint("after-version-commit");
        let _ = self.collect();
        Ok(self.snapshot())
    }
    pub fn healthy(&mut self, revision: u64, instance: &str) -> Result<Value> {
        self.check(revision)?;
        let i = self
            .instances
            .get(instance)
            .ok_or_else(|| fault("CANCELLED", "instance", "revoked"))?;
        let mut next = self.state.clone();
        if let Some(p) = next.packages.iter_mut().find(|p| p.id == i.id) {
            p.failures = 0;
            p.last_error = None;
        }
        self.save(next)?;
        Ok(self.snapshot())
    }
    pub fn asset(&mut self, instance: &str, path: &str) -> Result<Value> {
        let i = self
            .instances
            .get_mut(instance)
            .ok_or_else(|| fault("CANCELLED", "instance", "revoked"))?;
        Ok(serde_json::to_value(i.authority.asset("main", &i.token, path)?).unwrap())
    }
    pub fn read(
        &mut self,
        instance: &str,
        handle: &str,
        offset: usize,
        length: usize,
    ) -> Result<Value> {
        use base64::Engine;
        let i = self
            .instances
            .get_mut(instance)
            .ok_or_else(|| fault("CANCELLED", "instance", "revoked"))?;
        Ok(json!(base64::engine::general_purpose::STANDARD.encode(
            i.authority.read("main", &i.token, handle, offset, length)?
        )))
    }
    pub fn release_asset(&mut self, instance: &str, handle: &str) -> Result<Value> {
        let i = self.instances.get_mut(instance)
            .ok_or_else(|| fault("CANCELLED", "instance", "revoked"))?;
        i.authority.release_asset("main", &i.token, handle)?;
        Ok(Value::Null)
    }
    pub fn close(&mut self, instance: &str) -> Result<()> {
        if self.instances.remove(instance).is_none() {
            return Ok(());
        }
        if self.instances.is_empty() {
            let mut next = self.state.clone();
            next.recovery = None;
            next.journal = None;
            self.save(next)?;
        }
        Ok(())
    }
    pub fn shutdown(&mut self) -> Result<()> {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            let _ = self.sources.revoke_all();
            let _ = self.audio_runs.stop_package(None);
        }
        self.instances.clear();
        let mut next = self.state.clone();
        next.recovery = None;
        next.journal = None;
        self.save(next)
    }
}

#[cfg(all(test, any(target_os = "macos", target_os = "windows")))]
mod staging_tests {
    use super::*;
    use super::super::tests::{harbor_archive, Temp};

    fn stage_fixture(repo: &mut Repository, archive: &Path) -> String {
        let response = repo.inspect(archive).unwrap();
        response["ticket"].as_str().unwrap().into()
    }

    #[test]
    fn inspection_allows_safe_mode_and_never_publishes_a_stale_ticket() {
        use super::super::commands::RepoHandle;
        use std::sync::mpsc::channel;

        let temp = Temp::new();
        let archive = harbor_archive(&temp, &serde_json::from_str(include_str!(
            "../../../examples/plugins/harbor/manifest.json"
        )).unwrap());
        let store = RepoHandle::new(Repository::open_for_app(Path::new(":memory:")).unwrap());
        let (ready, started) = channel();
        let (resume, wait) = channel();
        std::thread::scope(|scope| {
            let import = store.clone();
            let work = scope.spawn(move || import.inspect(|| {
                let package = Repository::read_import(&archive)?;
                ready.send(()).unwrap();
                wait.recv_timeout(Duration::from_secs(5)).unwrap();
                Ok(package)
            }));
            started.recv_timeout(Duration::from_secs(5)).unwrap();
            assert_eq!(store.inspect(|| unreachable!()).unwrap_err().code, "BUSY");
            store.with(|repo| repo.safe(repo.state.revision, true)).unwrap();
            resume.send(()).unwrap();
            assert_eq!(work.join().unwrap().unwrap_err().code, "REVISION_CONFLICT");
        });
        store.with(|repo| {
            assert!(repo.stages.is_empty() && repo.state.safe_mode);
            Ok(())
        }).unwrap();
    }

    #[tokio::test]
    async fn expired_install_previews_release_bytes_and_leave_replacements_intact() {
        let temp = Temp::new();
        let archive = harbor_archive(&temp, &serde_json::from_str(include_str!(
            "../../../examples/plugins/harbor/manifest.json"
        )).unwrap());
        let mut repo = Repository::open_for_app(Path::new(":memory:")).unwrap();
        let revision = repo.state.revision;

        let first = stage_fixture(&mut repo, &archive);
        let cancelled = repo.arm_stage_expiry(&first).unwrap();
        let old = stage_fixture(&mut repo, &archive);
        assert!(tokio::time::timeout(Duration::from_secs(1), cancelled.wait()).await.unwrap().is_none());

        repo.stages.get_mut(&old).unwrap().expires = Instant::now();
        let queued = repo.arm_stage_expiry(&old).unwrap().wait().await.unwrap();
        let current = stage_fixture(&mut repo, &archive);
        assert!(!repo.expire_stage(&queued));
        assert!(repo.stages.contains_key(&current));

        let stage = repo.stages.get_mut(&current).unwrap();
        let content = Arc::downgrade(stage.package.content.values().next().unwrap());
        stage.expires = Instant::now();
        let expired = repo.arm_stage_expiry(&current).unwrap().wait().await.unwrap();
        assert!(repo.expire_stage(&expired));
        assert!(repo.stages.is_empty());
        assert!(content.upgrade().is_none());
        assert_eq!(repo.install(revision, &current).unwrap_err().code, "CANCELLED");
        assert_eq!(repo.state.revision, revision);
        assert!(repo.state.packages.is_empty());

        let discarded = stage_fixture(&mut repo, &archive);
        let cancelled = repo.arm_stage_expiry(&discarded).unwrap();
        repo.discard(&discarded);
        assert!(tokio::time::timeout(Duration::from_secs(1), cancelled.wait()).await.unwrap().is_none());
    }
}
