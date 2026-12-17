//! Package-scoped update journal. Work that waits for a process or IO never
//! holds the repository lock. No version can serve requests during maintenance.
use crate::extensions::commands::RepoHandle;
use super::{audio::{driver, TaskImpact}, fault, sources::worker_fault, Entry, Repository, Result, StoreState};
use crate::extensions::{
    authority::nonce,
    package::InspectedPackage,
    plugin::{
        settings::Preview, Manifest,
        MediaDelivery,
    },
    worker::{Fault, Invocation, Operation, Sources, WorkerCall, WorkerStop},
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    Stopping,
    Configured,
    Checking,
    Committed,
    Published,
    RestorePending,
    Restoring,
}

#[cfg(test)]
mod tests;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Update {
    operation_id: String,
    phase: Phase,
    before: Entry,
    candidate: String,
    epoch: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending_settings: Option<Value>,
}

#[derive(Clone)]
pub(crate) struct Token {
    package: String,
    operation_id: String,
}

pub(crate) struct Stop {
    pub token: Token,
    worker: Option<WorkerStop>,
    audio: Vec<driver::Stop>,
}

pub(crate) struct Recovery {
    pub epoch: u64,
    pub call: WorkerCall,
}

impl StoreState {
    pub(super) fn defer_plugin_recovery(&mut self) {
        for update in self.plugin_updates.values_mut() {
            if update.phase == Phase::Restoring {
                update.phase = Phase::RestorePending;
            }
        }
    }
}

impl Stop {
    pub async fn wait(self) -> Result<()> {
        tokio::try_join!(
            async {
                if let Some(worker) = self.worker {
                    worker.wait().await.map_err(worker_fault)?;
                }
                Ok(())
            },
            async {
                futures_util::future::try_join_all(self.audio.into_iter().map(driver::Stop::wait))
                    .await
                    .map(|_| ())
            },
        )?;
        Ok(())
    }
}

fn cancelled() -> crate::extensions::package::ThemeFault {
    fault("CANCELLED", "update", "plugin update is no longer current")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateReview {
    pub review_id: String,
    #[serde(flatten)]
    pub settings: Preview,
    pub tasks: super::audio::TaskImpact,
    pub impact: crate::extensions::plugin::impact::Impact,
    pub removed_skin: Option<String>,
}

fn selected_skin<'a>(state: &'a StoreState, id: &str) -> Option<&'a str> {
    let skin = &state.desired["skin"];
    (skin["packageId"] == id).then(|| skin["id"].as_str()).flatten()
}

// A detached review is private to one command. It cannot be supplied by the UI.
// A repository revision alone does not track audio ledger changes.
struct ReviewedTasks {
    changes: (u64, i64),
    impact: TaskImpact,
    hash: blake3::Hash,
}

impl Repository {
    // total_changes tracks this connection, data_version tracks other connections.
    fn ledger_version(&self) -> Result<(u64, i64)> {
        let other = self.db.query_row("PRAGMA data_version", [], |row| row.get(0))
            .map_err(super::storage)?;
        // Discount only single-row checkpoints proven to preserve the review.
        // Other writes, including concurrent edits to the same task, still count.
        Ok((self.db.total_changes() - self.review_neutral_checkpoints, other))
    }
}

impl RepoHandle {
    fn evaluate_tasks(&self, revision: u64, id: &str, digest: &str) -> Result<Option<ReviewedTasks>> {
        let input = self.with(|repo| {
            repo.check(revision)?;
            repo.update_entry(id, digest)?;
            if !repo.large_queue(Some(id)) {
                return Ok(None);
            }
            let Some(path) = repo.db.path().filter(|path| !path.is_empty()) else { return Ok(None) };
            let candidate = repo.verified_api2_report(id, digest)?.plugin.ok_or_else(cancelled)?;
            Ok(Some((repo.ledger_version()?, std::path::PathBuf::from(path), candidate)))
        })?;
        // Stream a single SQLite snapshot, without copying thousands of task
        // descriptions into memory. Short queues and in-memory stores stay inline.
        let Some((changes, path, candidate)) = input else { return Ok(None) };
        let reader = rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(super::storage)?;
        let (impact, hash) = TaskImpact::review(&reader, &candidate)?;
        Ok(Some(ReviewedTasks { changes, impact, hash }))
    }

    pub(crate) fn preview_update(&self, revision: u64, id: &str, digest: &str) -> Result<UpdateReview> {
        let tasks = self.evaluate_tasks(revision, id, digest)?;
        self.with(|repo| repo.preview_reviewed(revision, id, digest, tasks))
    }

    pub(crate) fn start_update(
        &self,
        revision: u64,
        id: &str,
        digest: &str,
        review_id: &str,
        domains: Vec<String>,
        media: Vec<MediaDelivery>,
        overrides: Map<String, Value>,
    ) -> Result<(Stop, Value)> {
        let tasks = self.evaluate_tasks(revision, id, digest)?;
        let large = tasks.as_ref().is_some_and(|review| review.impact.active > 0);
        self.with_checkpoint(|_| large, |repo| {
            let stop = repo.begin_reviewed(revision, id, digest, review_id, domains, media, overrides, tasks)?;
            Ok((stop, repo.snapshot()))
        })
    }
}

impl Repository {
    // Preview, staging, settings review and commit must agree, including when
    // a repository is reopened by a build without the previous audio source.
    pub(super) fn validate_candidate<'a>(
        &self,
        entry: &'a Entry,
        candidate: &Manifest,
    ) -> Result<(&'a super::Version, Manifest, Preview)> {
        if !crate::extensions::CAPABILITIES.updates {
            return Err(fault("INCOMPATIBLE", "version", "updates require a build with plugin updates enabled"));
        }
        let old = entry.versions.iter()
            .find(|version| Some(&version.digest) == entry.current.as_ref())
            .ok_or_else(cancelled)?;
        let current = self.verified_api2_report(&entry.id, &old.digest)?.plugin.ok_or_else(cancelled)?;
        let settings = candidate.preview_upgrade(&current, old.settings_version, &old.settings)?;
        Ok((old, current, settings))
    }

    fn update_entry(&self, id: &str, digest: &str) -> Result<&Entry> {
        self.check_update_idle(id)?;
        self.state
            .packages
            .iter()
            .find(|entry| {
                entry.api2 && entry.id == id && entry.candidate.as_deref() == Some(digest)
            })
            .ok_or_else(cancelled)
    }

    fn update_review(&self, before: &Entry, candidate: &Manifest, prepared: Option<ReviewedTasks>) -> Result<UpdateReview> {
        let (old, current, settings) = self.validate_candidate(before, candidate)?;
        let impact = candidate.impact_from(&current);
        // Check all installed files before revoking the active version.
        self.load(&old.digest)?;
        let skin = selected_skin(&self.state, &before.id);
        let removed_skin = skin.filter(|id| !candidate.has_theme(id)).map(str::to_owned);
        // No repository revision, worker progress or other packages in this key.
        // Current version includes the actual grants and saved settings.
        let mut hash = blake3::Hasher::new();
        hash.update(&serde_json::to_vec(&(
            &before.id, old, &before.candidate, before.source_epoch, before.enabled,
            before.source_retry, before.quarantined, self.state.safe_mode, skin, &settings, &impact,
        )).map_err(super::storage)?);
        // If a potentially relevant change occurred while unlocked,
        // re-evaluate against the live ledger before accepting the approval.
        let (tasks, task_hash) = match prepared {
            Some(review) if review.changes == self.ledger_version()? => (review.impact, review.hash),
            _ => TaskImpact::review(&self.db, candidate)?,
        };
        hash.update(task_hash.as_bytes());
        Ok(UpdateReview {
            review_id: hash.finalize().to_hex().to_string(),
            settings, tasks, removed_skin, impact,
        })
    }

    pub(crate) fn preview_update_settings(
        &self,
        revision: u64,
        id: &str,
        digest: &str,
    ) -> Result<UpdateReview> {
        self.preview_reviewed(revision, id, digest, None)
    }

    fn preview_reviewed(
        &self, revision: u64, id: &str, digest: &str, tasks: Option<ReviewedTasks>,
    ) -> Result<UpdateReview> {
        self.check(revision)?;
        let entry = self.update_entry(id, digest)?;
        let manifest = self.load(digest)?.report.plugin.ok_or_else(cancelled)?;
        self.update_review(entry, &manifest, tasks)
    }

    pub(crate) fn discard_update(
        &mut self,
        revision: u64,
        id: &str,
        digest: &str,
    ) -> Result<Value> {
        self.check(revision)?;
        self.check_update_idle(id)?;
        let mut next = self.state.clone();
        let entry = next
            .packages
            .iter_mut()
            .find(|entry| {
                entry.api2 && entry.id == id && entry.candidate.as_deref() == Some(digest)
            })
            .ok_or_else(cancelled)?;
        entry.candidate = None;
        entry.versions.retain(|version| version.digest != digest);
        self.save(next)?;
        let _ = self.collect();
        Ok(self.snapshot())
    }

    #[cfg(test)]
    pub(crate) fn begin_update(
        &mut self,
        revision: u64,
        id: &str,
        digest: &str,
        review_id: &str,
        domains: Vec<String>,
        media: Vec<MediaDelivery>,
        overrides: Map<String, Value>,
    ) -> Result<Stop> {
        self.begin_reviewed(revision, id, digest, review_id, domains, media, overrides, None)
    }

    fn begin_reviewed(
        &mut self,
        revision: u64,
        id: &str,
        digest: &str,
        review_id: &str,
        domains: Vec<String>,
        media: Vec<MediaDelivery>,
        overrides: Map<String, Value>,
        tasks: Option<ReviewedTasks>,
    ) -> Result<Stop> {
        self.check(revision)?;
        if self.state.safe_mode {
            return Err(fault("BUSY", "update", "safe mode is active"));
        }
        let before = self.update_entry(id, digest)?.clone();
        let package = self.load(digest)?;
        let manifest = package
            .report
            .plugin
            .as_ref()
            .filter(|manifest| manifest.id == id)
            .ok_or_else(cancelled)?;
        let review = self.update_review(&before, manifest, tasks)?;
        if review.review_id != review_id {
            return Err(fault("REVISION_CONFLICT", "review", "升级影响已变化，请重新审核"));
        }
        if manifest.network_domains != domains || manifest.media_delivery != media {
            return Err(fault(
                "PERMISSION_DENIED",
                "update",
                "approve the candidate network scopes",
            ));
        }
        let values = manifest.settings.resolve(review.settings, overrides)?;

        let epoch = self.state.revision + 1;
        let token = Token {
            package: id.into(),
            operation_id: nonce()?,
        };
        let mut next = self.state.clone();
        let entry = next
            .packages
            .iter_mut()
            .find(|entry| entry.id == id)
            .unwrap();
        entry.enabled = false;
        entry.source_epoch = epoch;
        let version = entry
            .versions
            .iter_mut()
            .find(|version| version.digest == digest)
            .ok_or_else(cancelled)?;
        version.grants = domains;
        version.media_grants = media;
        next.plugin_updates.insert(
            id.into(),
            Update {
                operation_id: token.operation_id.clone(),
                phase: Phase::Stopping,
                before,
                candidate: digest.into(),
                epoch,
                pending_settings: Some(values),
            },
        );
        // save also pauses queued tasks in the same transaction as revocation.
        self.save(next)?;
        Ok(Stop {
            token,
            worker: self.source_stop(id),
            audio: self.audio_runs.stop_package(Some(id)),
        })
    }

    pub(crate) fn prepare_update_configuration(&mut self, token: &Token) -> Result<()> {
        let update = self.update_at(token, Phase::Stopping)?;
        self.check_update_quiescent(token, update.epoch)?;
        let mut next = self.state.clone();
        let update = next.plugin_updates.get_mut(&token.package).unwrap();
        let values = update.pending_settings.take().ok_or_else(cancelled)?;
        let entry = next
            .packages
            .iter_mut()
            .find(|entry| entry.id == token.package)
            .unwrap();
        let version = entry
            .versions
            .iter_mut()
            .find(|version| version.digest == update.candidate)
            .ok_or_else(cancelled)?;
        version.settings = values;
        update.phase = Phase::Configured;
        self.save(next)
    }

    pub(crate) fn check_update_candidate(&mut self, token: &Token) -> Result<Option<WorkerCall>> {
        let update = self.update_at(token, Phase::Configured)?;
        let epoch = update.epoch;
        let candidate = self.load(&update.candidate)?;
        let version = self.update_version(&token.package, &update.candidate)?;
        let settings = checked_settings(&candidate, version)?;
        self.check_update_quiescent(token, epoch)?;
        let mut next = self.state.clone();
        next.plugin_updates.get_mut(&token.package).unwrap().phase = Phase::Checking;
        self.save(next)?;
        self.update_ready(candidate, epoch, settings)
    }

    pub(crate) fn commit_update(
        &mut self,
        token: &Token,
        readiness: std::result::Result<Value, Fault>,
    ) -> Result<()> {
        readiness.map_err(worker_fault)?;
        let update = self.update_at(token, Phase::Checking)?;
        self.check_update_quiescent(token, update.epoch)?;
        let mut next = self.state.clone();
        let entry = next
            .packages
            .iter_mut()
            .find(|entry| entry.id == token.package)
            .unwrap();
        entry.previous = entry.current.replace(update.candidate.clone());
        entry.candidate = None;
        entry.quarantined = false;
        entry.source_retry = false;
        entry.last_error = None;
        entry.failures = 0;
        next.plugin_updates.get_mut(&token.package).unwrap().phase = Phase::Committed;
        self.save(next)
    }

    pub(crate) fn publish_update(&mut self, token: &Token) -> Result<()> {
        let update = self.update_at(token, Phase::Committed)?;
        self.check_update_quiescent(token, update.epoch)?;
        let manifest = self
            .load(&update.candidate)?
            .report
            .plugin
            .ok_or_else(cancelled)?;
        let mut next = self.state.clone();
        let entry = next
            .packages
            .iter_mut()
            .find(|entry| entry.id == token.package)
            .unwrap();
        entry.enabled = update.before.enabled;
        entry.versions.retain(|version| {
            Some(&version.digest) == entry.current.as_ref()
                || Some(&version.digest) == entry.previous.as_ref()
        });
        if selected_skin(&next, &token.package).is_some_and(|id| !manifest.has_theme(id)) {
            next.desired["skin"] = Value::Null;
        }
        next.plugin_updates.get_mut(&token.package).unwrap().phase = Phase::Published;
        // The durable intent and the first state eligible for business calls
        // are the same commit. Nothing after this point restores the old version.
        self.save(next)
    }

    pub(crate) fn finish_published_update(&mut self, token: &Token) -> Result<()> {
        self.update_at(token, Phase::Published)?;
        let mut next = self.state.clone();
        let entry = next
            .packages
            .iter_mut()
            .find(|entry| entry.id == token.package)
            .unwrap();
        if let Err(error) = self.validate_static_version(entry) {
            entry.enabled = false;
            entry.quarantined = true;
            entry.last_error = Some(error.message);
            entry.source_epoch = self.state.revision + 1;
        }
        next.plugin_updates.remove(&token.package);
        self.save(next)?;
        let _ = self.collect();
        Ok(())
    }

    pub(crate) fn abort_update(&mut self, token: &Token, message: &str) -> Result<()> {
        let update = self
            .state
            .plugin_updates
            .get(&token.package)
            .filter(|update| update.operation_id == token.operation_id)
            .ok_or_else(cancelled)?;
        if update.phase == Phase::Published {
            return self.finish_published_update(token);
        }
        if matches!(update.phase, Phase::RestorePending | Phase::Restoring) {
            return Ok(());
        }
        let mut next = self.state.clone();
        let entry = next
            .packages
            .iter_mut()
            .find(|entry| entry.id == token.package)
            .unwrap();
        *entry = update.before.clone();
        entry.source_epoch = self.state.revision + 1;
        let needs_check = entry.enabled && !entry.quarantined && !entry.source_retry;
        entry.last_error = Some(message.into());
        if needs_check {
            entry.enabled = false;
            let update = next.plugin_updates.get_mut(&token.package).unwrap();
            update.epoch = entry.source_epoch;
            update.phase = Phase::RestorePending;
        } else {
            next.plugin_updates.remove(&token.package);
        }
        self.save(next)
    }

    pub(crate) fn pending_update_recovery(&self) -> Vec<Token> {
        self.state
            .plugin_updates
            .iter()
            .filter(|(id, update)| matches!(update.phase, Phase::RestorePending | Phase::Published)
                && !self.defers_update_recovery(id, update))
            .map(|(id, update)| Token {
                package: id.clone(),
                operation_id: update.operation_id.clone(),
            })
            .collect()
    }

    pub(super) fn defers_update_recovery(&self, id: &str, update: &Update) -> bool {
        !crate::extensions::CAPABILITIES.audio_sources
            && update.phase == Phase::RestorePending
            && update.before.current.as_ref().is_some_and(|digest| {
                self.verified_api2_report(id, digest).ok().and_then(|report| report.plugin)
                    .is_some_and(|manifest| manifest.has_audio())
            })
    }

    pub(super) fn abandon_recovery_on_disable(&self, next: &mut StoreState, id: &str) -> Result<()> {
        if let Some(update) = self.state.plugin_updates.get(id) {
            if update.phase != Phase::RestorePending || self.sources.busy(id) || self.audio_runs.busy(id) {
                return Err(worker_fault(Fault::Busy));
            }
            next.plugin_updates.remove(id);
        }
        Ok(())
    }

    pub(crate) fn start_update_recovery(&mut self, token: &Token) -> Result<Option<Recovery>> {
        if self.update_at(token, Phase::Published).is_ok() {
            self.finish_published_update(token)?;
            return Ok(None);
        }
        let update = self.update_at(token, Phase::RestorePending)?;
        if self.defers_update_recovery(&token.package, update) {
            return Ok(None);
        }
        if self.state.safe_mode
            || self.sources.busy(&token.package)
            || self.audio_runs.busy(&token.package)
        {
            return Err(worker_fault(Fault::Busy));
        }
        let old = update.before.current.clone().ok_or_else(cancelled)?;
        let epoch = self.state.revision + 1;
        let mut next = self.state.clone();
        next.packages
            .iter_mut()
            .find(|entry| entry.id == token.package)
            .unwrap()
            .source_epoch = epoch;
        let update = next.plugin_updates.get_mut(&token.package).unwrap();
        update.epoch = epoch;
        update.phase = Phase::Restoring;
        self.save(next)?;
        let restored = self.load(&old).and_then(|package| {
            self.check_update_quiescent(token, epoch)?;
            let settings = checked_settings(&package, self.update_version(&token.package, &old)?)?;
            self.update_ready(package, epoch, settings)
        });
        match restored {
            Ok(Some(call)) => Ok(Some(Recovery { epoch, call })),
            Ok(None) => {
                self.finish_update_recovery(token, epoch, Ok(Value::Null))?;
                Ok(None)
            }
            Err(error) if error.code == "BUSY" => {
                // A full pool did not start a recovery worker.
                let mut next = self.state.clone();
                next.plugin_updates.get_mut(&token.package).unwrap().phase = Phase::RestorePending;
                self.save(next)?;
                Err(error)
            }
            Err(error) => {
                self.settle_update_recovery(token, Some(error.message))?;
                Ok(None)
            }
        }
    }

    pub(crate) fn finish_update_recovery(
        &mut self,
        token: &Token,
        epoch: u64,
        result: std::result::Result<Value, Fault>,
    ) -> Result<()> {
        let update = self.update_at(token, Phase::Restoring)?;
        if update.epoch != epoch {
            return Err(cancelled());
        }
        let issue = result
            .map_err(worker_fault)
            .and_then(|_| self.check_update_quiescent(token, epoch))
            .err()
            .map(|error| error.message);
        self.settle_update_recovery(token, issue)
    }

    fn settle_update_recovery(&mut self, token: &Token, issue: Option<String>) -> Result<()> {
        self.update_at(token, Phase::Restoring)?;
        let mut next = self.state.clone();
        let entry = next
            .packages
            .iter_mut()
            .find(|entry| entry.id == token.package)
            .unwrap();
        entry.enabled = issue.is_none();
        if let Some(issue) = issue {
            entry.last_error = Some(issue);
            entry.source_retry = true;
        }
        next.plugin_updates.remove(&token.package);
        self.save(next)
    }

    pub(super) fn recover_interrupted_updates(&mut self) -> Result<()> {
        let journals = self.state.plugin_updates.clone();
        for (package, update) in journals {
            let token = Token {
                package,
                operation_id: update.operation_id,
            };
            match update.phase {
                Phase::Published => self.finish_published_update(&token)?,
                Phase::Restoring => self.settle_update_recovery(
                    &token,
                    Some("plugin recovery interrupted; retry in Plugin Manager".into()),
                )?,
                Phase::RestorePending => {}
                _ => self.abort_update(
                    &token,
                    "plugin update interrupted; previous version restored",
                )?,
            }
        }
        Ok(())
    }

    fn update_at(&self, token: &Token, phase: Phase) -> Result<&Update> {
        self.state
            .plugin_updates
            .get(&token.package)
            .filter(|update| update.operation_id == token.operation_id && update.phase == phase)
            .ok_or_else(cancelled)
    }

    fn check_update_quiescent(&self, token: &Token, epoch: u64) -> Result<()> {
        if self.state.safe_mode
            || !self.state.packages.iter().any(|entry| {
                entry.id == token.package && entry.source_epoch == epoch && !entry.enabled
            })
        {
            return Err(cancelled());
        }
        if self.sources.busy(&token.package) || self.audio_runs.busy(&token.package) {
            return Err(worker_fault(Fault::Busy));
        }
        Ok(())
    }

    fn update_ready(
        &mut self,
        package: InspectedPackage,
        epoch: u64,
        settings: Value,
    ) -> Result<Option<WorkerCall>> {
        let manifest = package.report.plugin.ok_or_else(cancelled)?;
        manifest.require_source_support()?;
        if !manifest.has_executable() {
            return Ok(None);
        }
        let script = manifest
            .entry
            .as_ref()
            .and_then(|path| package.content.get(path))
            .cloned()
            .ok_or_else(cancelled)?;
        self.sources
            .start(Invocation {
                package_id: manifest.id.clone(),
                package_epoch: epoch,
                host_api_minor: manifest.host_api_minor(),
                script,
                sources: Sources {
                    lyrics: manifest.has_lyrics(),
                    audio: manifest.has_audio(),
                },
                operation: Operation::Ready,
                input: Value::Null,
                settings,
                network: None,
            })
            .map(Some)
    }

    fn update_version(&self, package: &str, digest: &str) -> Result<&super::Version> {
        self.state
            .packages
            .iter()
            .find(|entry| entry.id == package)
            .and_then(|entry| {
                entry
                    .versions
                    .iter()
                    .find(|version| version.digest == digest)
            })
            .ok_or_else(cancelled)
    }
}

fn checked_settings(package: &InspectedPackage, version: &super::Version) -> Result<Value> {
    let manifest = package.report.plugin.as_ref().ok_or_else(cancelled)?;
    manifest
        .settings
        .validate_values(version.settings_version, &version.settings)?;
    Ok(version.settings.clone())
}
