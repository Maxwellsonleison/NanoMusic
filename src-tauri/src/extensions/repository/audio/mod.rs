//! Host-owned audio discovery, confirmation, and persistent task records.
pub(crate) mod driver;
mod compatibility;
use compatibility::Compatibility;
pub(super) use compatibility::TaskImpact;
mod file;
pub(super) mod ledger;

use super::{
    fault,
    sources::{valid_query_id, valid_source_data, worker_fault, Authority, PendingCall, QueryExpiry, QueryKind, QueryLifetime},
    Repository, Result,
};
use crate::extensions::{
    authority::nonce,
    worker::{limits, Fault, Operation, WorkerCall, WorkerStop},
};
use ledger::{ApprovedItem, Confirmation, Directory, Item};
pub(crate) use ledger::Publication;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    path::Path,
    time::Duration,
};

const PAGE_ITEMS: usize = 50;
const QUERY_ITEMS: usize = 200;

pub(super) struct Query {
    id: String,
    instance: String,
    pub(super) authority: Authority,
    source: String,
    replacement: Option<Replacement>,
    version: u32,
    package_version: String,
    input: String,
    items: Vec<(String, Item)>,
    cursor: Option<String>,
    seen_cursors: HashSet<String>,
    pending: Option<PendingCall>,
    lifetime: QueryLifetime,
}

struct Replacement {
    task: String,
    media_id: String,
}

pub(crate) struct Resolve {
    pub call: WorkerCall,
    pub commit: ResolveCommit,
    pub expiry: Option<QueryExpiry>,
}

pub(crate) struct ResolveCommit {
    query: String,
    authority: Authority,
    action: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Page {
    items: Vec<Item>,
    next_cursor: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Selection {
    item_id: String,
    quality_id: String,
    #[serde(default)]
    filename: Option<String>,
}

fn missing_source() -> crate::extensions::package::ThemeFault {
    fault("INCOMPATIBLE", "source", "当前版本已移除原音频来源，请另行发起下载")
}

fn cancelled() -> super::super::package::ThemeFault {
    fault("CANCELLED", "audio", "音频解析已失效，请重新解析")
}

impl Repository {
    fn checked_audio_source(
        &mut self,
        spec: &ledger::TaskSpec,
    ) -> Result<(Authority, crate::extensions::plugin::Manifest)> {
        let entry = self
            .state
            .packages
            .iter()
            .find(|entry| entry.id == spec.package_id)
            .ok_or_else(|| fault("INCOMPATIBLE", "source", "请先安装并启用任务来源"))?;
        let authority = Authority {
            package: entry.id.clone(),
            digest: entry.current.clone().ok_or_else(cancelled)?,
            epoch: entry.source_epoch,
        };
        if !self.source_authority(&authority, true) {
            return Err(fault("INCOMPATIBLE", "source", "请先启用任务来源"));
        }
        let manifest = self.active_source_manifest(&authority)?;
        self.approved_source(&authority, &manifest)?;
        match Compatibility::source(spec, &manifest) {
            Compatibility::MissingSource => return Err(missing_source()),
            Compatibility::Reparse => return Err(fault(
                "INCOMPATIBLE", "task", "当前来源不支持旧定位数据或音质，请重新解析",
            )),
            Compatibility::Continue => {}
        }
        Ok((authority, manifest))
    }

    pub(crate) fn prepare_audio_resolve(
        &mut self,
        query: String,
        package: String,
        source: String,
        input: String,
    ) -> Result<Resolve> {
        self.resolve_audio(query, package, source, input, None)
    }

    pub(crate) fn prepare_audio_recovery(
        &mut self,
        id: &str,
        query: String,
        input: String,
    ) -> Result<Resolve> {
        let task = self.audio_replacement_target(id)?;
        let replacement = Replacement {
            task: id.into(),
            media_id: task.spec.item.media_id,
        };
        self.resolve_audio(
            query,
            task.spec.package_id,
            task.spec.source_id,
            input,
            Some(replacement),
        )
    }

    fn audio_replacement_target(&self, id: &str) -> Result<ledger::Task> {
        let task = ledger::task(&self.db, id)?;
        if task.state != ledger::State::Paused || !task.needs_source() {
            return Err(fault("INVALID_REFERENCE", "task", "此任务当前无需重新解析"));
        }
        let (_, manifest) = self.task_manifest(&task.spec.package_id).ok_or_else(cancelled)?;
        let compatibility = Compatibility::task(&task, &manifest);
        if compatibility == Compatibility::MissingSource {
            return Err(missing_source());
        }
        if compatibility != Compatibility::Reparse && task.reason.as_deref() != Some("INCOMPATIBLE") {
            return Err(fault("INVALID_REFERENCE", "task", "此任务当前无需重新解析"));
        }
        Ok(task)
    }

    fn resolve_audio(
        &mut self,
        query: String,
        package: String,
        source: String,
        input: String,
        replacement: Option<Replacement>,
    ) -> Result<Resolve> {
        if !valid_query_id(&query)
            || input.trim().is_empty()
            || input.len() > 2048
            || input.chars().any(char::is_control)
        {
            return Err(fault(
                "INVALID_RESULT",
                "audio",
                "请输入有效的媒体链接或编号",
            ));
        }
        if self
            .audio_query
            .as_ref()
            .is_some_and(|existing| existing.id == query)
        {
            return Err(cancelled());
        }
        if self.sources.was_cancelled(&query) {
            return Err(cancelled());
        }
        let entry = self
            .state
            .packages
            .iter()
            .find(|entry| entry.id == package && entry.api2)
            .ok_or_else(cancelled)?;
        let digest = entry.current.clone().ok_or_else(cancelled)?;
        let authority = Authority {
            package,
            digest,
            epoch: entry.source_epoch,
        };
        let manifest = self.active_source_manifest(&authority)?;
        let (version, _, _) = manifest.audio(&source).ok_or_else(cancelled)?;
        let action = nonce()?;
        let invocation = self.source_invocation(
            &authority,
            Operation::DownloadResolve,
            json!({"sourceId":source,"input":input.trim(),"cursor":null}),
        )?;
        let call = self.sources.start(invocation)?;
        if let Some(pending) = self.take_audio_query().and_then(|previous| previous.pending) {
            let _ = pending.stop();
        }
        let (lifetime, expiry) = QueryLifetime::new(&query, QueryKind::Audio);
        self.audio_query = Some(Query {
            id: query.clone(),
            instance: action.clone(),
            authority: authority.clone(),
            source,
            replacement,
            version,
            package_version: manifest.version,
            input,
            items: Vec::new(),
            cursor: None,
            seen_cursors: HashSet::new(),
            pending: Some(PendingCall::new(action.clone(), &call)),
            lifetime,
        });
        Ok(Resolve {
            call,
            commit: ResolveCommit {
                query,
                authority,
                action,
            },
            expiry: Some(expiry),
        })
    }

    pub(crate) fn prepare_audio_next(&mut self, id: &str) -> Result<Resolve> {
        let query = self.audio_query(id)?;
        if query.pending.is_some() {
            return Err(worker_fault(Fault::Busy));
        }
        let cursor = query.cursor.as_ref().ok_or_else(cancelled)?;
        let authority = query.authority.clone();
        let invocation = self.source_invocation(
            &authority,
            Operation::DownloadResolve,
            json!({"sourceId":query.source,"input":query.input.trim(),"cursor":cursor}),
        )?;
        let action = nonce()?;
        let call = self.sources.start(invocation)?;
        self.audio_query.as_mut().unwrap().pending = Some(PendingCall::new(action.clone(), &call));
        Ok(Resolve {
            call,
            commit: ResolveCommit {
                query: id.into(),
                authority,
                action,
            },
            expiry: None,
        })
    }

    pub(crate) fn finish_audio_resolve(
        &mut self,
        commit: ResolveCommit,
        result: std::result::Result<Value, Fault>,
    ) -> Result<Value> {
        let query = self.audio_query(&commit.query)?;
        if query.authority != commit.authority
            || query.pending.as_ref().map(PendingCall::id) != Some(commit.action.as_str())
        {
            return Err(cancelled());
        }
        let source = query.source.clone();
        let manifest = self.active_source_manifest(&commit.authority)?;
        let (_, _, formats) = manifest.audio(&source).ok_or_else(cancelled)?;
        let query = self.audio_query(&commit.query)?;
        let parsed = result.and_then(|value| {
            let page: Page = serde_json::from_value(value).map_err(|_| Fault::InvalidResult)?;
            if page.items.len() > PAGE_ITEMS
                || page.next_cursor.as_ref().is_some_and(|cursor| {
                    cursor.is_empty()
                        || cursor.len() > 512
                        || cursor.chars().any(char::is_control)
                        || query.seen_cursors.contains(cursor)
                })
                || page.items.iter().any(|item| {
                    !item.validate()
                        || item
                            .qualities
                            .iter()
                            .any(|quality| !formats.contains(&quality.format))
                })
            {
                return Err(Fault::InvalidResult);
            }
            Ok(page)
        });
        self.audio_query.as_mut().unwrap().pending = None;
        let page = self.record_source_result(&commit.authority, parsed)?;
        let query = self.audio_query.as_mut().unwrap();
        let mut seen: HashSet<_> = query
            .items
            .iter()
            .map(|(_, item)| item.media_id.clone())
            .collect();
        let remaining = QUERY_ITEMS - query.items.len();
        let mut append = Vec::new();
        for item in page
            .items
            .into_iter()
            .filter(|item| {
                query
                    .replacement
                    .as_ref()
                    .is_none_or(|replacement| item.media_id == replacement.media_id)
            })
            .filter(|item| seen.insert(item.media_id.clone()))
            .take(remaining)
        {
            append.push((nonce()?, item));
        }
        query.items.extend(append);
        query.cursor = page
            .next_cursor
            .filter(|_| query.items.len() < QUERY_ITEMS && query.seen_cursors.len() < 20);
        if let Some(cursor) = &query.cursor {
            query.seen_cursors.insert(cursor.clone());
        }
        let items = query.items.iter().map(|(id, item)| json!({
            "id": id, "title": item.title, "artist": item.artist, "qualities": item.qualities
        })).collect::<Vec<_>>();
        Ok(json!({"items":items,"hasMore":query.cursor.is_some()}))
    }

    fn audio_query(&self, id: &str) -> Result<&Query> {
        self.audio_query
            .as_ref()
            .filter(|query| {
                query.id == id
                    && query.lifetime.valid()
                    && self.source_authority(&query.authority, true)
            })
            .ok_or_else(cancelled)
    }

    pub(crate) fn cancel_audio_query(&mut self, id: &str) -> Option<WorkerStop> {
        if !valid_query_id(id) {
            return None;
        }
        if self
            .audio_query
            .as_ref()
            .is_some_and(|query| query.id == id)
        {
            return self.take_audio_query()?.pending?.stop();
        }
        self.sources.remember_cancelled(id.to_owned());
        None
    }

    pub(super) fn take_audio_query(&mut self) -> Option<Query> {
        let query = self.audio_query.take()?;
        self.sources.remember_cancelled(query.id.clone());
        let _ = ledger::forget_confirmations(&self.db, &query.id);
        Some(query)
    }

    pub(super) fn expire_audio_query(&mut self, expiry: &QueryExpiry) -> bool {
        let Some(query) = self.audio_query.as_ref().filter(|query| {
            expiry.matches_expired(&query.id, &query.lifetime)
        }) else {
            return false;
        };
        let id = query.id.clone();
        let _ = self.cancel_audio_query(&id);
        true
    }

    pub(crate) fn propose_audio_batch(
        &self,
        id: &str,
        selections: Vec<Selection>,
        path: &Path,
    ) -> Result<Value> {
        let query = self.audio_query(id)?;
        if query.pending.is_some()
            || selections.is_empty()
            || selections.len() > limits().download_batch
        {
            return Err(fault(
                "RESOURCE_LIMIT",
                "batch",
                "请选择已解析的有限音频条目",
            ));
        }
        let directory = Directory::capture(path)?;
        let mut used_names = ledger::booked_filenames(&self.db, directory.display());
        let items = selections
            .iter()
            .map(|selection| {
                let (_, item) = query
                    .items
                    .iter()
                    .find(|(id, _)| id == &selection.item_id)
                    .ok_or_else(cancelled)?;
                let mut approved = ApprovedItem::choose(item, &selection.quality_id)?;
                let desired = selection
                    .filename
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .unwrap_or(&item.title);
                let ext = approved.quality.format.extension();
                approved.filename = Some(ledger::allocate_unique_filename(
                    directory.display(),
                    desired,
                    ext,
                    &mut used_names,
                ));
                Ok(approved)
            })
            .collect::<Result<Vec<_>>>()?;
        let plan = Confirmation {
            query_id: id.into(),
            query_instance: query.instance.clone(),
            replacement_for: query
                .replacement
                .as_ref()
                .map(|replacement| replacement.task.clone()),
            package_id: query.authority.package.clone(),
            package_digest: query.authority.digest.clone(),
            package_epoch: query.authority.epoch,
            package_version: query.package_version.clone(),
            source_id: query.source.clone(),
            source_data_version: query.version,
            directory,
            items,
        };
        let proof = ledger::propose(&self.db, &plan)?;
        let items = plan
            .items
            .iter()
            .map(|item| {
                json!({
                    "title":item.title,"artist":item.artist,"quality":item.quality
                })
            })
            .collect::<Vec<_>>();
        Ok(json!({"proof":proof,"directory":plan.directory.display(),"items":items}))
    }

    pub(crate) fn dismiss_audio_review(&self, proof: &str) -> Result<Value> {
        ledger::dismiss_confirmation(&self.db, proof)?;
        Ok(Value::Null)
    }

    pub(crate) fn confirm_audio_batch(&mut self, operation_id: &str, proof: &str) -> Result<Value> {
        let current = self.audio_query.as_ref().filter(|query| {
            query.lifetime.valid() && self.source_authority(&query.authority, true)
        });
        let replacement_valid = current
            .and_then(|query| query.replacement.as_ref())
            .is_none_or(|replacement| self.audio_replacement_target(&replacement.task).is_ok());
        let ids = ledger::confirm(&mut self.db, operation_id, proof, |plan| {
            replacement_valid
                && current.is_some_and(|query| {
                    query.id == plan.query_id
                        && query.instance == plan.query_instance
                        && query.authority.package == plan.package_id
                        && query.authority.digest == plan.package_digest
                        && query.authority.epoch == plan.package_epoch
                        && query.source == plan.source_id
                        && query.version == plan.source_data_version
                        && query
                            .replacement
                            .as_ref()
                            .map(|target| target.task.as_str())
                            == plan.replacement_for.as_deref()
                })
        })?;
        Ok(json!(ids))
    }

    pub(crate) fn audio_import_target(
        &self,
        id: &str,
    ) -> Result<(std::path::PathBuf, ledger::Publication)> {
        let task = ledger::task(&self.db, id)?;
        if task.state != ledger::State::Completed {
            return Err(fault("INVALID_REFERENCE", "task", "下载完成后才能入库"));
        }
        let output = task.spec.completed_path()?;
        let publication = task
            .publication_artifact()
            .ok_or_else(|| fault("INTEGRITY_ERROR", "task", "缺少已完成文件的校验信息"))?;
        Ok((output, publication))
    }

    pub(crate) fn audio_tasks(&self, offset: u32) -> Result<Value> {
        if self.read_only {
            return Err(fault("INCOMPATIBLE", "tasks", "下载账本不可读取"));
        }
        let mut manifests = std::collections::HashMap::new();
        ledger::list(&self.db, offset, |task| {
            if task.state != ledger::State::Paused || !task.needs_source() {
                return None;
            }
            let package = &task.spec.package_id;
            let (digest, manifest) = manifests.entry(package.clone())
                .or_insert_with(|| self.task_manifest(package)).as_ref()?;
            Some((digest.clone(), Compatibility::task(task, manifest)))
        })
    }

    pub(crate) fn clear_completed_audio(&mut self, id: Option<&str>) -> Result<Value> {
        if self.read_only {
            return Err(fault("INCOMPATIBLE", "tasks", "下载账本不可写入"));
        }
        let removed = ledger::clear_completed(&mut self.db, id)?;
        Ok(json!({ "removed": removed }))
    }
}

#[cfg(test)]
pub(super) mod tests;

/// Only the native transfer service consumes this in-memory plan.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct StreamPlan {
    pub media_id: String,
    pub quality_id: String,
    pub format: ledger::Format,
    pub stream_key: String,
    pub url: String,
}

pub(crate) struct PrepareTransfer {
    pub call: WorkerCall,
    pub commit: TransferCommit,
}

pub(crate) struct TransferCommit {
    authority: Authority,
    task_id: String,
    attempt: u64,
    network: crate::extensions::worker::NetworkGrant,
}

impl Repository {
    pub(crate) fn prepare_audio_transfer(&mut self, id: &str) -> Result<PrepareTransfer> {
        self.launch_audio_plan(id, Operation::DownloadPrepare, true)
    }

    fn launch_audio_plan(
        &mut self,
        id: &str,
        operation: Operation,
        initial: bool,
    ) -> Result<PrepareTransfer> {
        let queued = ledger::task(&self.db, id)?;
        let expected = if initial {
            ledger::State::Queued
        } else {
            ledger::State::Preparing
        };
        if queued.state != expected {
            return Err(cancelled());
        }
        let (authority, manifest) = self.checked_audio_source(&queued.spec)?;
        let invocation = self.source_invocation(&authority, operation,
            json!({"sourceId": queued.spec.source_id, "sourceDataVersion": queued.spec.source_data_version,
                "sourceData": queued.spec.item.source_data, "mediaId": queued.spec.item.media_id,
                "qualityId": queued.spec.item.quality.id, "format": queued.spec.item.quality.format,
                "reason": if matches!(operation, Operation::DownloadRefresh) { Some("URL_EXPIRED") } else { None }}))?;
        let network = invocation
            .network
            .clone()
            .ok_or_else(|| worker_fault(Fault::PermissionDenied))?
            .with_media_delivery(manifest.media_delivery)
            .map_err(worker_fault)?;
        let current = if initial {
            ledger::claim(&self.db, id)?
        } else {
            queued
        };
        let call = match self.sources.start(invocation) {
            Ok(call) => call,
            Err(error) => {
                if error.code == "BUSY" {
                    if initial {
                        ledger::release_preparing(&self.db, &current)?;
                    }
                } else {
                    ledger::fail(&self.db, id, current.attempt, "SOURCE_START_FAILED")?;
                }
                return Err(error);
            }
        };
        if current.reason.as_deref() == Some("MEDIA_RETRY_WAIT") {
            ledger::clear_retry_wait(&self.db, &current)?;
        }
        Ok(PrepareTransfer {
            call,
            commit: TransferCommit {
                authority,
                task_id: id.into(),
                attempt: current.attempt,
                network,
            },
        })
    }

    pub(crate) fn finish_audio_transfer(
        &mut self,
        commit: TransferCommit,
        result: std::result::Result<Value, Fault>,
    ) -> Result<StreamPlan> {
        let current = ledger::task(&self.db, &commit.task_id)?;
        if current.attempt != commit.attempt {
            return Err(cancelled());
        }
        if current.state == ledger::State::Stopping {
            ledger::finish_stop(&self.db, &commit.task_id, commit.attempt)?;
            return Err(cancelled());
        }
        if !self.source_authority(&commit.authority, true)
            || current.state != ledger::State::Preparing
        {
            return Err(cancelled());
        }
        let checked = result.and_then(|value| {
            let stream: StreamPlan =
                serde_json::from_value(value).map_err(|_| Fault::InvalidResult)?;
            if stream.media_id != current.spec.item.media_id
                || stream.quality_id != current.spec.item.quality.id
                || stream.format != current.spec.item.quality.format
                || stream.stream_key.is_empty()
                || stream.stream_key.len() > 256
                || stream.stream_key.chars().any(char::is_control)
            {
                return Err(Fault::InvalidResult);
            }
            commit.network.validate_media_url(&stream.url)?;
            Ok(stream)
        });
        // This invocation has already been reaped. Persist the package fault
        // and settle the task without claiming that any transfer has started.
        match self.record_source_result(&commit.authority, checked) {
            Ok(stream) => Ok(stream),
            Err(error) => {
                let task = ledger::task(&self.db, &commit.task_id)?;
                if task.state == ledger::State::Stopping {
                    ledger::finish_stop(&self.db, &commit.task_id, commit.attempt)?;
                } else if task.state == ledger::State::Preparing {
                    ledger::fail(&self.db, &commit.task_id, commit.attempt, error.code)?;
                }
                Err(error)
            }
        }
    }
}

#[derive(Debug)]
pub(crate) struct VerifiedImport {
    path: std::path::PathBuf,
    file: std::fs::File,
    metadata: std::fs::Metadata,
    identity: String,
}

impl VerifiedImport {
    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    pub(crate) fn file(&mut self) -> &mut std::fs::File {
        &mut self.file
    }

    pub(crate) fn metadata(&self) -> &std::fs::Metadata {
        &self.metadata
    }

    pub(crate) fn check_path(&self) -> Result<()> {
        let current = file::protected_options().open(&self.path).map_err(|_| import_changed())?;
        let metadata = current.metadata().map_err(|_| import_changed())?;
        if !file::regular_file(&metadata)
            || metadata.len() != self.metadata.len()
            || metadata.modified().ok() != self.metadata.modified().ok()
            || !crate::desktop::native_file_identity(&current).is_ok_and(|id| id == self.identity)
        {
            return Err(import_changed());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if (metadata.ctime(), metadata.ctime_nsec()) != (self.metadata.ctime(), self.metadata.ctime_nsec()) {
                return Err(import_changed());
            }
        }
        Ok(())
    }
}

fn import_changed() -> super::super::package::ThemeFault {
    fault("INTEGRITY_ERROR", "task", "下载文件已变更或被移除")
}

pub(crate) fn verify_import(path: &Path, publication: &Publication) -> Result<VerifiedImport> {
    use std::io::Seek;
    let (mut file, metadata) = ledger::open_matching_artifact(path, publication, || false)
        .ok_or_else(import_changed)?;
    let identity = crate::desktop::native_file_identity(&file).map_err(|_| import_changed())?;
    file.rewind().map_err(|_| import_changed())?;
    let verified = VerifiedImport { path: path.to_owned(), file, metadata, identity };
    verified.check_path()?;
    Ok(verified)
}
