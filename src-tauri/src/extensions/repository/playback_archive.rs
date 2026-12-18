//! Retire installed playback packages without opening a package or executing it.
//! Backup rows belong to the original installation, never to a new import.
use super::{
    fault, json, params, storage, Deserialize, Entry, OptionalExtension, Repository, Result,
    Serialize, Value, Version,
};
use crate::extensions::coexistence;

const SLOTS: [&str; 3] = ["skin", "effect", "lyrics"];

// Display labels are not proof of integrity. Recovery rechecks every file.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    id: String,
    version: String,
    schema_version: u8,
    theme_format_version: u8,
}

fn format(bytes: &[u8], id: &str, version: &str) -> Option<u8> {
    let header: Header = serde_json::from_slice(bytes).ok()?;
    (header.id == id
        && header.version == version
        && matches!(header.schema_version, 1 | 2)
        && header.schema_version == header.theme_format_version)
        .then_some(header.schema_version)
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Backup {
    schema_version: u8,
    id: String,
    current: Option<String>,
    previous: Option<String>,
    candidate: Option<String>,
    versions: Vec<Configuration>,
    slots: Vec<(String, Value, bool)>,
    preset: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Configuration {
    digest: String,
    version: String,
    settings_version: u64,
    settings: Value,
    prepared: bool,
}

impl Backup {
    fn capture(entry: &Entry, desired: &mut Value, valid: bool) -> Self {
        let mut backup = Self {
            schema_version: 1,
            id: entry.id.clone(),
            current: entry.current.clone(),
            previous: entry.previous.clone(),
            candidate: entry.candidate.clone(),
            versions: entry
                .versions
                .iter()
                .map(|v| Configuration {
                    digest: v.digest.clone(),
                    version: v.version.clone(),
                    settings_version: v.settings_version,
                    settings: v.settings.clone(),
                    prepared: v.prepared,
                })
                .collect(),
            slots: Vec::new(),
            preset: None,
        };
        // Never replace an unknown selection or the older background preference.
        if valid {
            for key in SLOTS {
                if desired[key]["packageId"] == entry.id {
                    backup.slots.push((
                        key.into(),
                        desired[key].take(),
                        desired["enabled"][key] == true,
                    ));
                }
            }
            if desired["preset"]
                .as_str()
                .and_then(|p| p.split_once('/'))
                .is_some_and(|(owner, _)| owner == entry.id)
            {
                backup.preset = desired["preset"].take().as_str().map(str::to_owned);
            }
        }
        backup
    }
}

impl Repository {
    pub(super) fn read_format(&self, id: &str, v: &Version) -> Result<Option<u8>> {
        let bytes: Option<Vec<u8>> = self
            .db
            .query_row(
                "SELECT body FROM files WHERE digest=?1 AND path='manifest.json'
             AND typeof(body)='blob' AND length(body)<=?2",
                params![
                    v.digest,
                    crate::extensions::package::limits().json_bytes as i64
                ],
                |row| row.get(0),
            )
            .optional()
            .map_err(storage)?;
        Ok(bytes.and_then(|b| format(&b, id, &v.version)))
    }

    pub(super) fn playback_report(&self, id: &str, v: &Version) -> Option<Value> {
        #[cfg(any(test, all(debug_assertions, feature = "theme-tools")))]
        if !self.archive_playback {
            let format = self.read_format(id, v).ok()??;
            if format == 2 {
                let report = self.report(&v.digest).ok()?;
                Self::verify_file_index(&report, &v.digest).ok()?;
                return report.plugin.is_none().then(|| json!(report));
            }
            return Some(json!({"digest":v.digest,"archivedFormat":format,"files":[]}));
        }
        let format = self.archived_formats.get(id)?.get(&v.digest)?;
        Some(json!({"digest":v.digest,"archivedFormat":format,"files":[]}))
    }

    pub(super) fn require_playback_tools(&self) -> Result<()> {
        if self.archive_playback {
            return Err(fault(
                "INCOMPATIBLE",
                "format",
                "archived playback packages are read-only",
            ));
        }
        Ok(())
    }

    pub(super) fn check_archive_selection(&self, desired: &Value) -> Result<()> {
        let previous = &self.state.desired;
        for key in SLOTS {
            if desired[key].is_null() {
                continue;
            }
            if key == "skin"
                && self
                    .state
                    .packages
                    .iter()
                    .any(|p| p.api2 && desired[key]["packageId"] == p.id)
            {
                continue; // select() still verifies the installed interface theme.
            }
            if previous["schemaVersion"] != 2
                || desired[key] != previous[key]
                || desired["enabled"][key] != previous["enabled"][key]
            {
                return Err(fault(
                    "INCOMPATIBLE",
                    key,
                    "retired choices can only be cleared",
                ));
            }
        }
        Ok(())
    }

    pub(super) fn archive_installed_playback(&mut self) -> Result<()> {
        if self.state.packages.iter().all(|p| p.api2) {
            return Ok(());
        }
        // A debug build opening an already retired store must not reactivate it.
        if self
            .db
            .table_exists(None, "playback_archive")
            .map_err(storage)?
        {
            self.archive_playback = true;
        }
        if !self.archive_playback {
            return Ok(());
        }

        // Archived versions are immutable until removal. Read each bounded
        // header once per open, never on download progress or snapshot refresh.
        for entry in self.state.packages.iter().filter(|p| !p.api2) {
            for v in &entry.versions {
                if let Some(format) = self.read_format(&entry.id, v)? {
                    self.archived_formats
                        .entry(entry.id.clone())
                        .or_default()
                        .insert(v.digest.clone(), format);
                }
            }
        }

        let mut next = self.state.clone();
        let valid = coexistence::selection(&next.desired, None).is_ok();
        let tx = self.db.transaction().map_err(storage)?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS playback_archive(
            package TEXT PRIMARY KEY, body TEXT NOT NULL, checksum TEXT NOT NULL
        )",
        )
        .map_err(storage)?;
        let mut changed = false;
        for entry in next.packages.iter_mut().filter(|p| !p.api2) {
            let exists: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM playback_archive WHERE package=?1)",
                    [&entry.id],
                    |row| row.get(0),
                )
                .map_err(storage)?;
            let backup = Backup::capture(entry, &mut next.desired, valid);
            changed |= entry.enabled || !backup.slots.is_empty() || backup.preset.is_some();
            entry.enabled = false;
            for version in &mut entry.versions {
                changed |= !version.grants.is_empty() || !version.media_grants.is_empty();
                version.grants.clear();
                version.media_grants.clear();
            }
            if exists {
                continue; // The first backup is immutable, even after interrupted upgrades.
            }
            let body = serde_json::to_string(&backup).map_err(storage)?;
            tx.execute(
                "INSERT INTO playback_archive(package,body,checksum) VALUES(?1,?2,?3)",
                params![
                    entry.id,
                    body,
                    blake3::hash(body.as_bytes()).to_hex().as_str()
                ],
            )
            .map_err(storage)?;
            changed = true;
        }
        if changed {
            next.revision += 1;
            next.generation += 1;
            tx.execute(
                "UPDATE state SET body=?1 WHERE id=1",
                [serde_json::to_string(&next).map_err(storage)?],
            )
            .map_err(storage)?;
        }
        tx.commit().map_err(storage)?;
        self.state = next;
        Ok(())
    }
}

#[cfg(any(test, feature = "theme-tools"))]
mod recovery {
    use super::*;
    use crate::extensions::repository::StoreState;
    use rusqlite::{Connection, OpenFlags};
    use std::path::Path;

    fn invalid() -> crate::extensions::package::ThemeFault {
        fault(
            "INCOMPATIBLE",
            "archive",
            "missing, corrupt or conflicting playback backup",
        )
    }

    // Verify a copy one file at a time. No media decoding or player startup.
    fn verify_version(db: &Connection, id: &str, saved: &Configuration) -> Result<()> {
        let report = Repository::stored_index(db, &saved.digest)?;
        if report.plugin.is_some() {
            return Err(invalid());
        }
        let mut matched = false;
        for file in &report.files {
            let bytes = Repository::indexed_file(db, &saved.digest, file)?;
            if file.path == "manifest.json" {
                matched = format(&bytes, id, &saved.version).is_some();
            }
        }
        if !matched {
            return Err(invalid());
        }
        Ok(())
    }

    fn restore(db: &mut Connection) -> Result<Value> {
        let tx = db.transaction().map_err(storage)?;
        let body: String = tx
            .query_row("SELECT body FROM state WHERE id=1", [], |r| r.get(0))
            .map_err(storage)?;
        let mut state: StoreState = serde_json::from_str(&body).map_err(storage)?;
        if state.schema_version != 1 {
            return Err(invalid());
        }
        let mut restored = 0;
        for p in state.packages.iter_mut().filter(|p| !p.api2) {
            let (body, checksum): (String, String) = tx
                .query_row(
                    "SELECT body,checksum FROM playback_archive WHERE package=?1",
                    [&p.id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(storage)?;
            if blake3::hash(body.as_bytes()).to_hex().as_str() != checksum {
                return Err(invalid());
            }
            let backup: Backup = serde_json::from_str(&body).map_err(storage)?;
            if backup.schema_version != 1
                || backup.id != p.id
                || backup.current != p.current
                || backup.previous != p.previous
                || backup.candidate != p.candidate
                || backup.versions.len() != p.versions.len()
            {
                return Err(invalid());
            }
            for (v, saved) in p.versions.iter_mut().zip(backup.versions) {
                if v.digest != saved.digest
                    || v.version != saved.version
                    || v.settings_version != saved.settings_version
                {
                    return Err(invalid());
                }
                verify_version(&tx, &p.id, &saved)?;
                v.settings = saved.settings;
                v.prepared = saved.prepared;
                v.grants.clear();
                v.media_grants.clear();
            }
            p.enabled = false;
            if !backup.slots.is_empty() || backup.preset.is_some() {
                coexistence::selection(&state.desired, None)?;
                for (key, reference, enabled) in backup.slots {
                    if !SLOTS.contains(&key.as_str())
                        || !state.desired[&key].is_null()
                        || reference["packageId"] != p.id
                    {
                        return Err(invalid());
                    }
                    state.desired[&key] = reference;
                    state.desired["enabled"][&key] = serde_json::json!(enabled);
                }
                if let Some(preset) = backup.preset {
                    if !state.desired["preset"].is_null()
                        || !preset.starts_with(&format!("{}/", p.id))
                    {
                        return Err(invalid());
                    }
                    state.desired["preset"] = serde_json::json!(preset);
                }
                coexistence::selection(&state.desired, None)?;
            }
            restored += 1;
        }
        if restored == 0 {
            return Err(invalid());
        }
        state.safe_mode = true;
        state.revision += 1;
        state.generation += 1;
        tx.execute(
            "UPDATE state SET body=?1 WHERE id=1",
            [serde_json::to_string(&state).map_err(storage)?],
        )
        .map_err(storage)?;
        tx.execute_batch("DROP TABLE playback_archive")
            .map_err(storage)?;
        tx.commit().map_err(storage)?;
        Ok(serde_json::json!({"packages": restored, "safeMode": true}))
    }

    // Offline rollback rehearsal only. SQLite includes committed WAL pages.
    // Never edit the source or overwrite an existing output.
    pub fn restore_playback_copy(source: &Path, destination: &Path) -> Result<Value> {
        let input = Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(storage)?;
        let path = destination.to_str().ok_or_else(invalid)?;
        std::fs::File::create_new(destination).map_err(storage)?;
        let result = (|| {
            input.execute("VACUUM INTO ?1", [path]).map_err(storage)?;
            let mut copy =
                Connection::open_with_flags(destination, OpenFlags::SQLITE_OPEN_READ_WRITE)
                    .map_err(storage)?;
            restore(&mut copy)
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(destination);
        }
        result
    }
}

#[cfg(any(test, feature = "theme-tools"))]
pub use recovery::restore_playback_copy;
