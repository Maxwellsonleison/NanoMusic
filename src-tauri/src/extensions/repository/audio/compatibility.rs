//! Static checks only. No worker, filesystem or media requests during review.
use super::{ledger, valid_source_data, Repository, Result};
use crate::extensions::plugin::Manifest;
use serde::Serialize;
use std::collections::BTreeSet;

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Compatibility {
    Continue,
    Reparse,
    MissingSource,
}

impl Compatibility {
    pub(super) fn source(spec: &ledger::TaskSpec, manifest: &Manifest) -> Self {
        let Some((version, readable, formats)) = manifest.audio(&spec.source_id) else {
            return Self::MissingSource;
        };
        if valid_source_data(&spec.item.source_data)
            && (spec.source_data_version == version || readable.contains(&spec.source_data_version))
            && formats.contains(&spec.item.quality.format)
        {
            Self::Continue
        } else {
            Self::Reparse
        }
    }

    pub(super) fn task(task: &ledger::Task, manifest: &Manifest) -> Self {
        let source = Self::source(&task.spec, manifest);
        if source == Self::Continue
            && (task.reason.as_deref() == Some("RESTART_REQUIRED") || task.needs_validator())
        {
            Self::Reparse
        } else {
            source
        }
    }
}

impl ledger::Task {
    // A changed destination keeps the publication journal, but cannot be
    // completed locally. The user can still confirm a replacement download.
    pub(super) fn needs_source(&self) -> bool {
        self.publication.is_none() || self.reason.as_deref() == Some("RESTART_REQUIRED")
    }

    pub(super) fn needs_validator(&self) -> bool {
        self.downloaded > 0
            && self.total != Some(self.downloaded)
            && !self
                .validator
                .as_ref()
                .is_some_and(ledger::Validator::is_strong)
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TaskImpact {
    pub resumable: usize,
    pub reparse: usize,
    pub missing_source: usize,
    pub missing_source_ids: BTreeSet<String>,
    pub active: usize,
}

impl Repository {
    // A byte checkpoint only changes downloaded and partial. Of those, the
    // review uses downloaded solely to decide whether a validator is needed.
    // Check both sides: a weak ETag becomes unsafe at the first byte, then
    // safe again when all bytes are present.
    pub(in crate::extensions::repository) fn checkpoint_download(
        &mut self,
        id: &str,
        attempt: u64,
        bytes: u64,
        partial: &ledger::Partial,
    ) -> Result<()> {
        let mut task = ledger::task(&self.db, id)?;
        let before = task.needs_validator();
        ledger::checkpoint_bytes(&self.db, id, attempt, bytes, Some(partial))?;
        task.downloaded = bytes;
        if before == task.needs_validator() {
            self.review_neutral_checkpoints += 1;
        }
        Ok(())
    }

    pub(super) fn task_manifest(&self, id: &str) -> Option<(String, Manifest)> {
        let entry = self
            .state
            .packages
            .iter()
            .find(|entry| entry.id == id && entry.api2)?;
        let report = self.verified_api2_report(id, entry.current.as_deref()?).ok()?;
        Some((report.digest, report.plugin?))
    }
}

impl TaskImpact {
    pub(in crate::extensions::repository) fn review(
        db: &rusqlite::Connection,
        manifest: &Manifest,
    ) -> Result<(Self, blake3::Hash)> {
        let mut hash = blake3::Hasher::new();
        let mut impact = TaskImpact::default();
        ledger::visit_unfinished(db, &manifest.id, |task| {
            if !task.needs_source() {
                return;
            }
            let class = Compatibility::task(&task, manifest);
            let active = task.state != ledger::State::Paused;
            impact.active += usize::from(active);
            match class {
                Compatibility::Continue => impact.resumable += 1,
                Compatibility::Reparse => impact.reparse += 1,
                Compatibility::MissingSource => {
                    impact.missing_source += 1;
                    impact
                        .missing_source_ids
                        .insert(task.spec.source_id.clone());
                }
            }
            // Include identities even when counts match. Byte progress alone
            // must not invalidate an approval.
            for value in [&task.spec.id, &task.spec.source_id] {
                hash.update(&(value.len() as u64).to_le_bytes());
                hash.update(value.as_bytes());
            }
            hash.update(&[class as u8, active as u8]);
        })?;
        Ok((impact, hash.finalize()))
    }
}
