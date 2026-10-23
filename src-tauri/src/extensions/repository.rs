//! Local, immutable package versions and a single SQLite commit boundary for pointers,
//! permissions and configuration. Package data never shares the music-library database.
use super::{
    authority::{nonce, ThemeAuthority},
    package::{fault, inspect_package, InspectedPackage, PackageReport, Result},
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

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Version {
    pub digest: String,
    pub version: String,
    pub grants: Vec<String>,
    pub settings: Value,
    pub settings_version: u64,
    #[serde(default)]
    pub prepared: bool,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Entry {
    pub id: String,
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
    pub effective: Value,
    pub safe_mode: bool,
    pub recovery: Option<Value>,
    pub journal: Option<Value>,
}
impl Default for StoreState {
    fn default() -> Self {
        Self {
            schema_version: 1,
            revision: 0,
            generation: 0,
            packages: vec![],
            desired: Value::Null,
            effective: Value::Null,
            safe_mode: false,
            recovery: None,
            journal: None,
        }
    }
}
struct Stage {
    package: InspectedPackage,
    expires: Instant,
}
struct Instance {
    authority: ThemeAuthority,
    source: Arc<InspectedPackage>,
    token: String,
    id: String,
    digest: String,
    trial: bool,
}
pub struct Repository {
    db: Connection,
    pub state: StoreState,
    stages: HashMap<String, Stage>,
    instances: HashMap<String, Instance>,
    read_only: bool,
    // Runtime-only epochs: do not change the persistent repository schema.
    package_generations: HashMap<String, u64>,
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
fn identity(m: &Value) -> Result<(String, String)> {
    let id = m["id"].as_str().unwrap_or("");
    let version = m["version"].as_str().unwrap_or("");
    if !regex::Regex::new(r"^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$")
        .unwrap()
        .is_match(id)
        || id.len() > 128
        || id == "org.nanomusic"
        || id.starts_with("org.nanomusic.")
        || !regex::Regex::new(r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$")
            .unwrap()
            .is_match(version)
        || version.len() > 64
    {
        return Err(fault(
            "INVALID_PACKAGE",
            "identity",
            "invalid or reserved identity",
        ));
    }
    Ok((id.into(), version.into()))
}
impl Repository {
    pub fn open(path: &Path) -> Result<Self> {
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
            state.effective = Value::Null;
            state.recovery = None;
            state.journal = None;
            state.revision += 1;
        }
        let mut this = Self {
            db,
            state,
            stages: HashMap::new(),
            instances: HashMap::new(),
            read_only,
            package_generations: HashMap::new(),
        };
        if !read_only {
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
    fn save(&mut self, mut next: StoreState) -> Result<()> {
        next.revision = self.state.revision + 1;
        let old = std::mem::replace(&mut self.state, next);
        if let Err(e) = self.persist() {
            self.state = old;
            return Err(e);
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
    fn load(&self, digest: &str) -> Result<InspectedPackage> {
        let report: String = self
            .db
            .query_row(
                "SELECT report FROM versions WHERE digest=?1",
                [digest],
                |r| r.get(0),
            )
            .map_err(storage)?;
        let report: PackageReport = serde_json::from_str(&report).map_err(storage)?;
        let mut content = BTreeMap::new();
        let mut s = self
            .db
            .prepare("SELECT path,body FROM files WHERE digest=?1")
            .map_err(storage)?;
        for row in s
            .query_map([digest], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))
            })
            .map_err(storage)?
        {
            let (path, bytes) = row.map_err(storage)?;
            let f = report
                .files
                .iter()
                .find(|f| f.path == path)
                .ok_or_else(|| fault("INVALID_PACKAGE", "storage", "unindexed file"))?;
            if f.size != bytes.len() as u64 || f.hash != blake3::hash(&bytes).to_hex().as_str() {
                return Err(fault(
                    "INVALID_PACKAGE",
                    "storage",
                    "stored content changed",
                ));
            }
            content.insert(path, Arc::new(bytes));
        }
        if content.len() != report.files.len() {
            return Err(fault(
                "RESOURCE_MISSING",
                "storage",
                "stored package incomplete",
            ));
        }
        let mut hash = blake3::Hasher::new();
        for (path, bytes) in &content {
            hash.update(path.as_bytes());
            hash.update(&[0]);
            hash.update(blake3::hash(bytes).to_hex().as_bytes());
            hash.update(&[0]);
        }
        if report.digest != digest || hash.finalize().to_hex().as_str() != digest {
            return Err(fault(
                "INVALID_PACKAGE",
                "storage",
                "package digest mismatch",
            ));
        }
        Ok(InspectedPackage { report, content })
    }
    fn activity(&self) -> Option<Value> {
        if self.instances.is_empty() {
            None
        } else {
            Some(
                json!({"phase":"active","instances":self.instances.values().map(|i|json!({"packageId":i.id,"digest":i.digest})).collect::<Vec<_>>()}),
            )
        }
    }
    pub fn snapshot(&self) -> Value {
        let mut reports = serde_json::Map::new();
        for p in &self.state.packages {
            for v in &p.versions {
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
        json!({"state":self.state,"reports":reports,"readOnly":self.read_only,"runtime":{"instances":self.instances.len(),"staging":self.stages.len(),"packageGenerations":self.package_generations}})
    }
    pub fn inspect(&mut self, path: &Path) -> Result<Value> {
        self.stages.retain(|_, s| s.expires > Instant::now());
        if !self.stages.is_empty() {
            self.stages.clear();
        }
        let package = inspect_package(path)?;
        identity(&manifest(&package)?)?;
        let ticket = nonce()?;
        let report = package.report.clone();
        self.stages.insert(
            ticket.clone(),
            Stage {
                package,
                expires: Instant::now() + Duration::from_secs(600),
            },
        );
        checkpoint("staged");
        Ok(json!({"ticket":ticket,"report":report}))
    }
    pub fn discard(&mut self, ticket: &str) {
        self.stages.remove(ticket);
    }
    pub fn install(&mut self, revision: u64, ticket: &str) -> Result<Value> {
        self.check(revision)?;
        let stage = self
            .stages
            .remove(ticket)
            .filter(|s| s.expires > Instant::now())
            .ok_or_else(|| fault("CANCELLED", "ticket", "staging expired"))?;
        let pkg = stage.package;
        let m = manifest(&pkg)?;
        let (id, version) = identity(&m)?;
        let digest = pkg.report.digest.clone();
        let mut next = self.state.clone();
        let known: Option<String> = self
            .db
            .query_row(
                "SELECT digest FROM identities WHERE package=?1 AND version=?2",
                params![id, version],
                |r| r.get(0),
            )
            .ok();
        if known.as_ref().is_some_and(|d| d != &digest) {
            return Err(fault(
                "VERSION_CONFLICT",
                "version",
                "same version has different content, including a previously pruned version",
            ));
        }
        let used: i64 = self
            .db
            .query_row("SELECT COALESCE(SUM(length(body)),0) FROM files", [], |r| {
                r.get(0)
            })
            .map_err(storage)?;
        let bytes: u64 = pkg.report.files.iter().map(|f| f.size).sum();
        if used as u64 + bytes > 1024 * 1024 * 1024 {
            return Err(fault(
                "RESOURCE_LIMIT",
                "repository",
                "local repository limit 1 GiB; remove unused packages",
            ));
        }
        let index = next.packages.iter().position(|p| p.id == id);
        if index.is_none() && next.packages.len() >= 32 {
            return Err(fault(
                "RESOURCE_LIMIT",
                "packages",
                "32 local packages maximum",
            ));
        }
        if let Some(p) = index.map(|i| &next.packages[i]) {
            if let Some(v) = p.versions.iter().find(|v| v.version == version) {
                if v.digest == digest {
                    return Ok(self.snapshot());
                }
                return Err(fault(
                    "VERSION_CONFLICT",
                    "version",
                    "same version has different content",
                ));
            }
        }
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
        let mut restored = false;
        if let Some((saved_digest, body)) = saved {
            if saved_digest == digest {
                if let Ok(value) = serde_json::from_str::<Value>(&body) {
                    if super::authority::validate_settings(&m, &value).is_ok() {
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
            settings: Value::Object(settings),
            settings_version: m["settings"]["version"].as_u64().unwrap_or(1),
            prepared: restored,
        };
        let p = if let Some(i) = index {
            &mut next.packages[i]
        } else {
            next.packages.push(Entry {
                id: id.clone(),
                ..Entry::default()
            });
            next.packages.last_mut().unwrap()
        };
        p.versions.retain(|v| {
            Some(&v.digest) == p.current.as_ref() || Some(&v.digest) == p.previous.as_ref()
        });
        p.versions.push(v);
        p.candidate = Some(digest.clone());
        next.revision += 1;
        // Data and index become visible together; rollback leaves the complete old state.
        let tx = self.db.transaction().map_err(storage)?;
        tx.execute(
            "INSERT INTO versions(digest,report) VALUES(?1,?2) ON CONFLICT DO NOTHING",
            params![digest, serde_json::to_string(&pkg.report).map_err(storage)?],
        )
        .map_err(storage)?;
        tx.execute("INSERT INTO identities(package,version,digest) VALUES(?1,?2,?3) ON CONFLICT DO NOTHING",params![id,version,digest]).map_err(storage)?;
        for (path, bytes) in pkg.content {
            tx.execute(
                "INSERT INTO files(digest,path,body) VALUES(?1,?2,?3) ON CONFLICT DO NOTHING",
                params![digest, path, bytes.as_slice()],
            )
            .map_err(storage)?;
        }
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
        next.effective = Value::Null;
        checkpoint("migration-copy");
        self.save(next)?;
        checkpoint("candidate-saved");
        Ok(self.snapshot())
    }
    fn stop(&mut self, id: &str) {
        self.instances.retain(|_, i| i.id != id);
        *self.package_generations.entry(id.to_owned()).or_default() += 1;
    }
    pub fn preset(
        &mut self,
        revision: u64,
        id: &str,
        digest: &str,
        settings: Value,
        desired: Value,
    ) -> Result<Value> {
        self.check(revision)?;
        let pkg = self.load(digest)?;
        if identity(&manifest(&pkg)?)?.0 != id {
            return Err(fault("PERMISSION_DENIED", "preset", "package mismatch"));
        }
        super::authority::validate_settings(&manifest(&pkg)?, &settings)?;
        if serde_json::to_vec(&desired).map_err(storage)?.len() > 4096 {
            return Err(fault("RESOURCE_LIMIT", "selection", "too large"));
        }
        let mut next = self.state.clone();
        let p = next
            .packages
            .iter_mut()
            .find(|p| {
                p.id == id && p.current.as_deref() == Some(digest) && p.enabled && !p.quarantined
            })
            .ok_or_else(|| fault("PERMISSION_DENIED", "preset", "version not active"))?;
        p.versions
            .iter_mut()
            .find(|v| v.digest == digest)
            .unwrap()
            .settings = settings;
        next.desired = desired;
        next.effective = Value::Null;
        // A preset changes this package's settings as well as selection.
        // Other packages keep their live authorities.
        if next.desired["schemaVersion"] == 2 {
            self.stop(id);
        } else {
            self.instances.clear();
        }
        next.recovery = self.activity();
        next.generation += 1;
        self.save(next)?;
        Ok(self.snapshot())
    }
    pub fn toggle(&mut self, revision: u64, id: &str, enabled: bool) -> Result<Value> {
        self.check(revision)?;
        let mut next = self.state.clone();
        let p = next
            .packages
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| fault("INVALID_REFERENCE", "package", "unknown package"))?;
        p.enabled = enabled;
        if enabled {
            p.quarantined = false;
            p.failures = 0;
        }
        self.stop(id);
        next.generation += 1;
        next.recovery = self.activity();
        next.effective = Value::Null;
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
        self.check(revision)?;
        let p = self
            .state
            .packages
            .iter()
            .find(|p| p.id == id)
            .ok_or_else(|| fault("INVALID_REFERENCE", "package", "unknown package"))?;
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
        next.generation += 1;
        next.effective = Value::Null;
        self.stop(id);
        next.recovery = self.activity();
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
        let mut next = self.state.clone();
        next.desired = desired;
        next.effective = Value::Null;
        // Selection is not revocation. The trusted host closes replaced
        // slots; grants/configuration, package disable and safe mode still
        // revoke native authorities independently of React cleanup.
        if next.desired["schemaVersion"] != 2 {
            self.instances.clear();
        }
        next.recovery = self.activity();
        next.generation += 1;
        self.save(next)?;
        Ok(self.snapshot())
    }
    pub fn safe(&mut self, revision: u64, enabled: bool) -> Result<Value> {
        self.check(revision)?;
        let mut next = self.state.clone();
        next.safe_mode = enabled;
        next.recovery = None;
        next.journal = None;
        next.effective = Value::Null;
        self.instances.clear();
        next.generation += 1;
        self.save(next)?;
        Ok(self.snapshot())
    }
    pub fn begin(&mut self, revision: u64, id: &str, digest: &str, trial: bool) -> Result<Value> {
        self.begin_with_format(revision,id,digest,trial,false)
    }
    pub fn begin_coexistent(&mut self, revision: u64, id: &str, digest: &str, trial: bool) -> Result<Value> {
        self.begin_with_format(revision,id,digest,trial,true)
    }
    // Legacy repository tests/tools may inspect the old model; the production
    // command only calls begin_coexistent. No IPC option can disable this gate.
    fn begin_with_format(&mut self, revision: u64, id: &str, digest: &str, trial: bool, coexistence: bool) -> Result<Value> {
        self.check(revision)?;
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
        if coexistence { super::coexistence::format(&manifest(&source)?)?; }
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
        next.effective = Value::Null;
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
    pub fn effective(&mut self, revision: u64, value: Value) -> Result<Value> {
        self.check(revision)?;
        if serde_json::to_vec(&value).map_err(storage)?.len() > 4096 {
            return Err(fault("RESOURCE_LIMIT", "effective", "too large"));
        }
        let mut next = self.state.clone();
        next.effective = value;
        self.save(next)?;
        Ok(self.snapshot())
    }
    pub fn shutdown(&mut self) -> Result<()> {
        self.instances.clear();
        let mut next = self.state.clone();
        next.recovery = None;
        next.journal = None;
        self.save(next)
    }
}
