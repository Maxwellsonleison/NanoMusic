//! Host-owned source sessions. Worker input never contains a local track path.
use super::{fault, Repository, Result};
use crate::{
    extensions::{
        authority::nonce,
        plugin::{Manifest, MediaDelivery},
        worker::{
            limits, Fault, Invocation, NetworkGrant, Operation, Sources, WorkerCall, WorkerPool,
            WorkerCancellation, WorkerStop,
        },
    },
    library::plugin_lyrics::Target,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    sync::Arc,
    time::{Duration, Instant},
};

#[derive(Default)]
pub(super) struct SourceRuntime {
    pool: Option<WorkerPool>,
    query: Option<Query>,
    cancelled: VecDeque<(String, Instant)>,
}

impl SourceRuntime {
    pub(super) fn start(&mut self, invocation: Invocation) -> Result<WorkerCall> {
        if self.pool.is_none() {
            self.pool = Some(WorkerPool::new().map_err(worker_fault)?);
        }
        self.pool
            .as_ref()
            .unwrap()
            .start(invocation)
            .map_err(worker_fault)
    }

    #[cfg(test)]
    pub(super) fn use_test_worker(&mut self, worker: WorkerPool) {
        self.pool = Some(worker);
    }

    pub(super) fn was_cancelled(&mut self, token: &str) -> bool {
        self.cancelled
            .retain(|(_, time)| time.elapsed() < query_ttl());
        self.cancelled.iter().any(|(id, _)| id == token)
    }

    pub(super) fn remember_cancelled(&mut self, token: String) {
        if self.was_cancelled(&token) {
            return;
        }
        if self.cancelled.len() >= 64 {
            self.cancelled.pop_front();
        }
        self.cancelled.push_back((token, Instant::now()));
    }

    fn take_lyric_query(&mut self) -> Option<Query> {
        let query = self.query.take()?;
        self.remember_cancelled(query.id.clone());
        Some(query)
    }

    pub(super) fn busy(&self, id: &str) -> bool {
        self.pool.as_ref().is_some_and(|pool| pool.busy(id))
    }

    pub(super) fn stopping(&self, id: &str) -> bool {
        self.pool.as_ref().is_some_and(|pool| pool.stopping(id))
    }

    pub(super) fn revoke(&mut self, id: &str) -> Option<WorkerStop> {
        if self
            .query
            .as_ref()
            .is_some_and(|query| query.authority.package == id)
        {
            drop(self.take_lyric_query());
        }
        self.pool.as_ref()?.revoke(id)
    }

    pub(super) fn revoke_all(&mut self) -> Vec<WorkerStop> {
        drop(self.take_lyric_query());
        self.pool
            .as_ref()
            .map_or_else(Vec::new, WorkerPool::revoke_all)
    }
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Authority {
    pub package: String,
    pub digest: String,
    pub epoch: u64,
}

pub(crate) struct Enable {
    authority: Authority,
    domains: Vec<String>,
    media_delivery: Vec<MediaDelivery>,
    pub call: WorkerCall,
}

pub(crate) struct Search {
    query: String,
    authority: Authority,
    action: String,
    pub call: WorkerCall,
    pub expiry: QueryExpiry,
}

pub(crate) struct Fetch {
    query: String,
    authority: Authority,
    action: String,
    pub call: WorkerCall,
}

struct Query {
    id: String,
    authority: Authority,
    source: String,
    version: u32,
    target: Target,
    lifetime: QueryLifetime,
    candidates: Vec<(String, Value)>,
    pending: Option<PendingCall>,
    preview: Option<(String, String)>,
}

fn query_ttl() -> Duration {
    Duration::from_secs(limits().query_ttl_secs)
}

pub(super) fn valid_query_id(id: &str) -> bool {
    id.len() == 36 && id.bytes().all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
}

pub(super) struct QueryLifetime {
    deadline: Arc<Instant>,
    _live: tokio::sync::oneshot::Sender<()>,
}

pub(super) enum QueryKind {
    Lyrics,
    Audio,
}

pub(crate) struct QueryExpiry {
    id: String,
    kind: QueryKind,
    deadline: Arc<Instant>,
    closed: tokio::sync::oneshot::Receiver<()>,
}

impl QueryLifetime {
    pub(super) fn new(id: &str, kind: QueryKind) -> (Self, QueryExpiry) {
        Self::ending_at(id, kind, Instant::now() + query_ttl())
    }

    pub(super) fn ending_at(id: &str, kind: QueryKind, deadline: Instant) -> (Self, QueryExpiry) {
        let (live, closed) = tokio::sync::oneshot::channel();
        let deadline = Arc::new(deadline);
        let lifetime = Self { deadline: deadline.clone(), _live: live };
        let expiry = QueryExpiry { id: id.into(), kind, deadline, closed };
        (lifetime, expiry)
    }

    pub(super) fn valid(&self) -> bool {
        *self.deadline > Instant::now()
    }
}

impl QueryExpiry {
    pub(super) fn matches_expired(&self, id: &str, lifetime: &QueryLifetime) -> bool {
        self.id == id && Arc::ptr_eq(&self.deadline, &lifetime.deadline) && !lifetime.valid()
    }

    pub(crate) async fn wait(mut self) -> Option<Self> {
        tokio::select! {
            biased;
            _ = &mut self.closed => None,
            _ = tokio::time::sleep_until((*self.deadline).into()) => Some(self),
        }
    }

    pub(crate) fn expire(self, repo: &mut Repository) -> Option<String> {
        let expired = match self.kind {
            QueryKind::Lyrics => {
                let expired = repo.sources.query.as_ref().is_some_and(|query| {
                    self.matches_expired(&query.id, &query.lifetime)
                });
                if expired {
                    let _ = repo.cancel_lyric_query(self.id.clone());
                }
                expired
            }
            QueryKind::Audio => repo.expire_audio_query(&self),
        };
        expired.then_some(self.id)
    }
}

pub(super) struct PendingCall {
    id: String,
    cancellation: WorkerCancellation,
}

impl PendingCall {
    pub(super) fn new(id: String, call: &WorkerCall) -> Self {
        Self { id, cancellation: call.cancellation() }
    }

    pub(super) fn id(&self) -> &str {
        &self.id
    }

    pub(super) fn stop(self) -> Option<WorkerStop> {
        self.cancellation.stop()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Candidate {
    title: String,
    #[serde(default)]
    artist: String,
    #[serde(default)]
    album: String,
    #[serde(default)]
    duration_ms: Option<u32>,
    source_data: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Lyric {
    format: String,
    content: String,
}

pub(crate) fn worker_fault(error: Fault) -> super::super::package::ThemeFault {
    let (code, message) = match error {
        Fault::Busy => ("BUSY", "插件来源正在处理请求，请稍后重试"),
        Fault::Cancelled => ("CANCELLED", "请求已取消"),
        Fault::Timeout => ("TIMEOUT", "插件来源执行超时，请在插件管理中重试"),
        Fault::ResourceLimit => ("RESOURCE_LIMIT", "插件来源超出资源限制"),
        Fault::InvalidResult => ("INVALID_RESULT", "来源返回的数据无效"),
        Fault::Execution => ("RUNTIME_FAILED", "插件来源执行失败，请在插件管理中重试"),
        Fault::Protocol => ("INTEGRITY_ERROR", "插件来源通信校验失败"),
        Fault::PermissionDenied => ("PERMISSION_DENIED", "插件来源请求了未获批准的目标"),
        Fault::SourceUnavailable => ("SOURCE_UNAVAILABLE", "插件来源暂不可用"),
        Fault::AuthRequired => ("AUTH_REQUIRED", "插件来源要求登录"),
    };
    fault(code, "source", message)
}

fn cancelled() -> super::super::package::ThemeFault {
    worker_fault(Fault::Cancelled)
}

impl Repository {
    pub(crate) fn configure_source(&mut self, revision: u64, id: &str, digest: &str, settings: Value) -> Result<Value> {
        self.check(revision)?;
        self.check_update_idle(id)?;
        let mut next = self.state.clone();
        let entry = next.packages.iter_mut().find(|entry| {
            entry.api2 && entry.id == id && entry.current.as_deref() == Some(digest)
        }).ok_or_else(cancelled)?;
        if entry.enabled || self.sources.busy(id) || self.audio_runs.busy(id) {
            return Err(fault("BUSY", "settings", "disable the source and wait for cleanup before editing settings"));
        }
        let manifest = self.load(digest)?.report.plugin
            .filter(|manifest| manifest.id == id && manifest.has_executable() && manifest.settings.has_fields())
            .ok_or_else(cancelled)?;
        let version = entry.versions.iter_mut().find(|version| version.digest == digest)
            .ok_or_else(cancelled)?;
        manifest.settings.validate_values(version.settings_version, &settings)?;
        version.settings = settings;
        entry.source_epoch = self.state.revision + 1;
        self.save(next)?;
        Ok(self.snapshot())
    }

    pub(super) fn source_authority(&self, authority: &Authority, enabled: bool) -> bool {
        !self.state.safe_mode
            && !self.read_only
            && !self.update_in_progress(&authority.package)
            && self.state.packages.iter().any(|entry| {
                entry.api2
                    && entry.id == authority.package
                    && entry.current.as_deref() == Some(&authority.digest)
                    && entry.source_epoch == authority.epoch
                    && (!enabled || entry.enabled && !entry.quarantined && !entry.source_retry)
            })
    }

    pub(crate) fn prepare_source_enable(
        &mut self,
        revision: u64,
        id: &str,
        digest: &str,
        domains: Vec<String>,
        media_delivery: Vec<MediaDelivery>,
    ) -> Result<Enable> {
        self.check(revision)?;
        self.check_update_idle(id)?;
        let current = self
            .state
            .packages
            .iter()
            .find(|entry| entry.api2 && entry.id == id && entry.current.as_deref() == Some(digest))
            .ok_or_else(|| {
                fault(
                    "INVALID_REFERENCE",
                    "package",
                    "source version is unavailable",
                )
            })?;
        if self.state.safe_mode || self.sources.busy(id) || self.audio_runs.stopping(id) {
            return Err(worker_fault(Fault::Busy));
        }
        if current.enabled && !current.source_retry {
            return Err(fault("BUSY", "package", "source is already enabled"));
        }
        let version = current.versions.iter().find(|version| version.digest == digest)
            .cloned().ok_or_else(cancelled)?;
        let pkg = self.read_installed_api2(id, digest, |repo| {
            let package = repo.load(digest)?;
            if !package.report.plugin.as_ref().is_some_and(|manifest| manifest.id == id) {
                return Err(fault("INVALID_PACKAGE", "storage", "stored plugin identity mismatch"));
            }
            Ok(package)
        })?;
        let manifest = pkg
            .report
            .plugin
            .as_ref()
            .filter(|plugin| plugin.has_executable())
            .ok_or_else(|| fault("INVALID_REFERENCE", "package", "missing executable source"))?;
        manifest.require_source_support()?;
        manifest.settings.validate_values(version.settings_version, &version.settings)?;
        if domains != manifest.network_domains {
            return Err(fault(
                "PERMISSION_DENIED",
                "networkDomains",
                "approve the installed package's declared domains",
            ));
        }
        if media_delivery != manifest.media_delivery {
            return Err(fault(
                "PERMISSION_DENIED",
                "mediaDelivery",
                "approve the installed package's declared media delivery",
            ));
        }
        let authority = Authority {
            package: id.into(),
            digest: digest.into(),
            epoch: self.state.revision + 1,
        };
        let script = manifest
            .entry
            .as_ref()
            .and_then(|entry| pkg.content.get(entry))
            .cloned()
            .ok_or_else(|| fault("INVALID_PACKAGE", "entry", "missing installed entry"))?;
        let call = self.sources.start(Invocation {
            package_id: id.into(),
            package_epoch: authority.epoch,
            host_api_minor: manifest.host_api_minor(),
            script,
            sources: Sources {
                lyrics: manifest.has_lyrics(),
                audio: manifest.has_audio(),
            },
            operation: Operation::Ready,
            input: Value::Null,
            settings: version.settings.clone(),
            network: None,
        })?;
        let mut next = self.state.clone();
        let entry = next
            .packages
            .iter_mut()
            .find(|entry| entry.id == id)
            .unwrap();
        entry.source_epoch = authority.epoch;
        self.save(next)?;
        if self
            .sources
            .query
            .as_ref()
            .is_some_and(|query| query.authority.package == id)
        {
            drop(self.sources.take_lyric_query());
        }
        Ok(Enable {
            authority,
            domains,
            media_delivery,
            call,
        })
    }

    pub(crate) fn finish_source_enable(
        &mut self,
        enable: EnableCommit,
        result: std::result::Result<Value, Fault>,
    ) -> Result<Value> {
        if !self.source_authority(&enable.authority, false) {
            return Err(cancelled());
        }
        let mut next = self.state.clone();
        let entry = next
            .packages
            .iter_mut()
            .find(|entry| entry.id == enable.authority.package)
            .unwrap();
        let was_enabled = entry.enabled;
        let version = entry
            .versions
            .iter_mut()
            .find(|v| v.digest == enable.authority.digest)
            .unwrap();
        if let Err(error) = result {
            entry.source_retry = true;
            entry.last_error = Some(worker_fault(error).message);
        } else {
            entry.enabled = true;
            entry.quarantined = false;
            entry.source_retry = false;
            entry.failures = 0;
            // Readiness reopens the source. Only a validated handler result
            // clears the previous fault from the management view.
            version.grants = enable.domains;
            version.media_grants = enable.media_delivery;
            if !was_enabled {
                next.clear_interface_theme_for(&enable.authority.package);
            }
        }
        self.save(next)?;
        Ok(self.snapshot())
    }

    fn read_active_source<T>(
        &mut self,
        authority: &Authority,
        read: impl FnOnce(&Self) -> Result<T>,
    ) -> Result<T> {
        if !self.source_authority(authority, true) {
            return Err(cancelled());
        }
        self.read_installed_api2(&authority.package, &authority.digest, read)
    }

    pub(super) fn active_source_manifest(&mut self, authority: &Authority) -> Result<Manifest> {
        self.read_active_source(authority, |repo| {
            let manifest = repo.verified_api2_report(&authority.package, &authority.digest)?.plugin
                .filter(|manifest| manifest.has_executable())
                .ok_or_else(|| fault("INVALID_PACKAGE", "storage", "stored source metadata invalid"))?;
            manifest.require_source_support()?;
            Ok(manifest)
        })
    }

    pub(super) fn approved_source(
        &self,
        authority: &Authority,
        manifest: &Manifest,
    ) -> Result<&super::Version> {
        let entry = self
            .state
            .packages
            .iter()
            .find(|entry| entry.id == authority.package)
            .ok_or_else(cancelled)?;
        let approved = entry
            .versions
            .iter()
            .find(|v| v.digest == authority.digest)
            .ok_or_else(cancelled)?;
        manifest.require_source_support()?;
        if approved.grants != manifest.network_domains
            || approved.media_grants != manifest.media_delivery
        {
            return Err(worker_fault(Fault::PermissionDenied));
        }
        manifest.settings.validate_values(approved.settings_version, &approved.settings)?;
        Ok(approved)
    }

    pub(super) fn source_invocation(
        &mut self,
        authority: &Authority,
        operation: Operation,
        input: Value,
    ) -> Result<Invocation> {
        let pkg = self.read_active_source(authority, |repo| {
            let package = repo.load(&authority.digest)?;
            if !package.report.plugin.as_ref().is_some_and(|manifest|
                manifest.id == authority.package && manifest.has_executable())
            {
                return Err(fault("INVALID_PACKAGE", "storage", "stored source metadata invalid"));
            }
            Ok(package)
        })?;
        let manifest = pkg.report.plugin.as_ref().unwrap();
        let approved = self.approved_source(authority, manifest)?;
        let script = manifest
            .entry
            .as_ref()
            .and_then(|entry| pkg.content.get(entry))
            .cloned()
            .ok_or_else(cancelled)?;
        let network = (!approved.grants.is_empty())
            .then(|| NetworkGrant::exact_domains(approved.grants.clone()))
            .transpose()
            .map_err(worker_fault)?;
        Ok(Invocation {
            package_id: authority.package.clone(),
            package_epoch: authority.epoch,
            host_api_minor: manifest.host_api_minor(),
            script,
            sources: Sources {
                lyrics: manifest.has_lyrics(),
                audio: manifest.has_audio(),
            },
            operation,
            input,
            settings: approved.settings.clone(),
            network,
        })
    }

    pub(crate) fn prepare_lyric_search(
        &mut self,
        query: String,
        package: String,
        source: String,
        target: Target,
        fields: [String; 3],
    ) -> Result<Search> {
        if !valid_query_id(&query)
            || fields.iter().any(|field| field.len() > 512)
            || fields.iter().all(|field| field.trim().is_empty())
        {
            return Err(fault("INVALID_RESULT", "query", "请输入有效的搜索信息"));
        }
        if self.sources.was_cancelled(&query)
            || self
                .sources
                .query
                .as_ref()
                .is_some_and(|existing| existing.id == query)
        {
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
        let version = self.active_source_manifest(&authority)?
            .lyrics_version(&source)
            .ok_or_else(cancelled)?;
        let [artist, title, album] = fields;
        let invocation = self.source_invocation(&authority, Operation::LyricsSearch,
            json!({ "sourceId": source, "title": title.trim(), "artist": artist.trim(), "album": album.trim() }))?;
        let action = nonce()?;
        let call = self.sources.start(invocation)?;
        if let Some(pending) = self.sources.take_lyric_query().and_then(|old| old.pending) {
            let _ = pending.stop();
        }
        let (lifetime, expiry) = QueryLifetime::new(&query, QueryKind::Lyrics);
        self.sources.query = Some(Query {
            id: query.clone(),
            authority: authority.clone(),
            source,
            version,
            target,
            lifetime,
            candidates: Vec::new(),
            pending: Some(PendingCall::new(action.clone(), &call)),
            preview: None,
        });
        Ok(Search {
            query,
            authority,
            action,
            call,
            expiry,
        })
    }

    pub(crate) fn finish_lyric_search(
        &mut self,
        commit: SearchCommit,
        result: std::result::Result<Value, Fault>,
    ) -> Result<Value> {
        let query = self.query(&commit.query)?;
        if query.authority != commit.authority
            || query.pending.as_ref().map(PendingCall::id) != Some(commit.action.as_str())
        {
            return Err(cancelled());
        }
        self.sources.query.as_mut().unwrap().pending = None;
        let mut visible = Vec::new();
        let mut locators = Vec::new();
        let parsed = result.and_then(|value| {
            let candidates: Vec<Candidate> =
                serde_json::from_value(value).map_err(|_| Fault::InvalidResult)?;
            if candidates.len() > 50 {
                return Err(Fault::InvalidResult);
            }
            for candidate in candidates {
                if candidate.title.trim().is_empty()
                    || [&candidate.title, &candidate.artist, &candidate.album]
                        .iter()
                        .any(|field| field.len() > 512 || field.chars().any(char::is_control))
                    || !valid_source_data(&candidate.source_data)
                {
                    return Err(Fault::InvalidResult);
                }
                if locators.iter().any(|(_, locator)| locator == &candidate.source_data) {
                    continue;
                }
                let id = nonce().map_err(|_| Fault::Execution)?;
                visible.push(
                    json!({"id":id,"title":candidate.title,"artist":candidate.artist,
                    "album":candidate.album,"durationMs":candidate.duration_ms}),
                );
                locators.push((id, candidate.source_data));
            }
            Ok(())
        });
        self.record_source_result(&commit.authority, parsed)?;
        self.sources.query.as_mut().unwrap().candidates = locators;
        Ok(json!(visible))
    }

    fn query(&self, id: &str) -> Result<&Query> {
        self.sources
            .query
            .as_ref()
            .filter(|query| {
                query.id == id
                    && query.lifetime.valid()
                    && self.source_authority(&query.authority, true)
            })
            .ok_or_else(cancelled)
    }

    pub(crate) fn prepare_lyric_fetch(&mut self, id: &str, candidate: &str) -> Result<Fetch> {
        let query = self.query(id)?;
        if query.pending.is_some() {
            return Err(worker_fault(Fault::Busy));
        }
        let authority = query.authority.clone();
        let (_, locator) = query
            .candidates
            .iter()
            .find(|(id, _)| id == candidate)
            .ok_or_else(cancelled)?;
        let invocation = self.source_invocation(&authority, Operation::LyricsFetch,
            json!({ "sourceId": query.source, "sourceDataVersion":query.version, "sourceData":locator }))?;
        let action = nonce()?;
        let call = self.sources.start(invocation)?;
        let query = self.sources.query.as_mut().unwrap();
        query.pending = Some(PendingCall::new(action.clone(), &call));
        query.preview = None;
        Ok(Fetch {
            query: id.into(),
            authority,
            action,
            call,
        })
    }

    pub(crate) fn finish_lyric_fetch(
        &mut self,
        commit: FetchCommit,
        result: std::result::Result<Value, Fault>,
    ) -> Result<Value> {
        let query = self.query(&commit.query)?;
        if query.authority != commit.authority
            || query.pending.as_ref().map(PendingCall::id) != Some(commit.action.as_str())
        {
            return Err(cancelled());
        }
        self.sources.query.as_mut().unwrap().pending = None;
        let parsed = result.and_then(|value| {
            let lyric: Lyric = serde_json::from_value(value).map_err(|_| Fault::InvalidResult)?;
            if lyric.format != "lrc" || !valid_lrc(&lyric.content) {
                return Err(Fault::InvalidResult);
            }
            Ok(lyric.content)
        });
        let content = self.record_source_result(&commit.authority, parsed)?;
        self.sources.query.as_mut().unwrap().preview =
            Some((commit.action.clone(), content.clone()));
        Ok(json!({"previewId":commit.action,"content":content}))
    }

    pub(crate) fn apply_lyric_preview(
        &mut self,
        query: &str,
        preview: &str,
        db: rusqlite::Connection,
    ) -> Result<Value> {
        let query = self.query(query)?;
        let (_, content) = query
            .preview
            .as_ref()
            .filter(|(id, _)| id == preview)
            .ok_or_else(cancelled)?;
        query
            .target
            .apply(db, content)
            .map_err(|message| fault("REVISION_CONFLICT", "lyrics", message))?;
        drop(self.sources.take_lyric_query());
        Ok(Value::Null)
    }

    pub(crate) fn cancel_lyric_query(&mut self, id: String) -> Option<WorkerStop> {
        if !valid_query_id(&id) {
            return None;
        }
        if self
            .sources
            .query
            .as_ref()
            .is_some_and(|query| query.id == id)
        {
            return self.sources.take_lyric_query()?.pending?.stop();
        }
        self.sources.remember_cancelled(id);
        None
    }

    pub(crate) fn source_stop(&mut self, id: &str) -> Option<WorkerStop> {
        self.sources.revoke(id)
    }

    pub(crate) fn source_stop_all(&mut self) -> Vec<WorkerStop> {
        self.sources.revoke_all()
    }

    pub(super) fn record_source_result<T>(
        &mut self,
        authority: &Authority,
        result: std::result::Result<T, Fault>,
    ) -> Result<T> {
        if !self.source_authority(authority, true) {
            return Err(cancelled());
        }
        let mut next = self.state.clone();
        let entry = next
            .packages
            .iter_mut()
            .find(|entry| entry.id == authority.package)
            .ok_or_else(cancelled)?;
        let changed = match &result {
            Ok(_) if entry.last_error.is_some() || entry.failures != 0 => {
                entry.last_error = None;
                entry.failures = 0;
                true
            }
            Err(error @ (Fault::Execution | Fault::Timeout)) => {
                entry.source_retry = true;
                entry.last_error = Some(worker_fault(*error).message);
                true
            }
            Err(error @ (Fault::PermissionDenied | Fault::Protocol | Fault::InvalidResult)) => {
                entry.failures += 1;
                entry.quarantined = !matches!(error, Fault::InvalidResult) || entry.failures >= 3;
                entry.enabled &= !entry.quarantined;
                entry.last_error = Some(worker_fault(*error).message);
                true
            }
            _ => false,
        };
        if changed {
            let revoked = entry.quarantined || entry.source_retry;
            if revoked {
                entry.source_epoch = self.state.revision + 1;
            }
            self.save(next)?;
            if revoked {
                self.sources.revoke(&authority.package);
            }
        }
        result.map_err(worker_fault)
    }
}

pub(crate) struct EnableCommit {
    authority: Authority,
    domains: Vec<String>,
    media_delivery: Vec<MediaDelivery>,
}
pub(crate) struct SearchCommit {
    query: String,
    authority: Authority,
    action: String,
}
pub(crate) struct FetchCommit {
    query: String,
    authority: Authority,
    action: String,
}

impl Enable {
    pub fn split(self) -> (WorkerCall, EnableCommit) {
        (
            self.call,
            EnableCommit {
                authority: self.authority,
                domains: self.domains,
                media_delivery: self.media_delivery,
            },
        )
    }
}
impl Search {
    pub fn split(self) -> (WorkerCall, SearchCommit, QueryExpiry) {
        (
            self.call,
            SearchCommit {
                query: self.query,
                authority: self.authority,
                action: self.action,
            },
            self.expiry,
        )
    }
}
impl Fetch {
    pub fn split(self) -> (WorkerCall, FetchCommit) {
        (
            self.call,
            FetchCommit {
                query: self.query,
                authority: self.authority,
                action: self.action,
            },
        )
    }
}

pub(super) fn valid_source_data(value: &Value) -> bool {
    valid_source_value(value, 0)
        && serde_json::to_vec(value).is_ok_and(|data| data.len() <= limits().source_data_bytes)
}

fn valid_source_value(value: &Value, depth: usize) -> bool {
    if depth > limits().source_data_depth {
        return false;
    }
    match value {
        Value::String(value) => {
            if value.len() > limits().source_data_bytes || value.chars().any(char::is_control) {
                return false;
            }
            let lower = value.to_ascii_lowercase();
            !["http://", "https://", "file://"].into_iter().any(|scheme| lower.contains(scheme))
        }
        Value::Array(items) => items.iter().all(|item| valid_source_value(item, depth + 1)),
        Value::Object(items) => items.iter().all(|(key, item)| {
            if key.is_empty() || key.len() > 64
                || !key.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
            {
                return false;
            }
            let name = key.bytes().filter(u8::is_ascii_alphanumeric)
                .map(|byte| char::from(byte.to_ascii_lowercase())).collect::<String>();
            !matches!(name.as_str(), "url" | "token" | "cookie" | "password" | "authorization"
                | "accesstoken" | "refreshtoken" | "apikey" | "secret" | "credential" | "credentials")
                && valid_source_value(item, depth + 1)
        }),
        _ => true,
    }
}

fn valid_lrc(content: &str) -> bool {
    if content.len() > limits().lyrics_bytes || content.contains('\0') {
        return false;
    }
    static TIMESTAMP: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"\[[0-9]{1,5}:[0-5]?[0-9](?:\.[0-9]{1,6})?\]").unwrap()
    });
    let mut count = 0;
    let mut has_lyrics = false;
    for line in content.lines() {
        if line.len() > 4096 {
            return false;
        }
        let timestamps = TIMESTAMP.find_iter(line).count();
        count += timestamps;
        if timestamps > 0 && !TIMESTAMP.replace_all(line, "").trim().is_empty() {
            has_lyrics = true;
        }
        if count > 4096 {
            return false;
        }
    }
    has_lyrics
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::extensions::worker::ObservedProcess;
    use std::{
        fs,
        io::Write,
        path::{Path, PathBuf},
    };

    const PACKAGE: &str = "com.example.nanomusic.lrclib";
    const QUERY_ONE: &str = "11111111-1111-4111-a111-111111111111";
    const QUERY_TWO: &str = "22222222-2222-4222-a222-222222222222";
    const QUERY_THREE: &str = "33333333-3333-4333-a333-333333333333";

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("nanomusic-lyrics-{}", nonce().unwrap()));
            fs::create_dir(&dir).unwrap();
            Self(dir)
        }

        fn package(&self, live: bool) -> PathBuf {
            let path = self.0.join("lyrics.nmplugin");
            let mut manifest: Value = serde_json::from_str(include_str!(
                "../../../../examples/plugins/lrclib/manifest.json"
            ))
            .unwrap();
            let sample = include_bytes!("../../../../examples/plugins/lrclib/source.js");
            let script: &[u8] = if live {
                sample
            } else {
                manifest["permissions"]["required"] = json!([]);
                manifest["networkDomains"] = json!([]);
                let harbor: Value = serde_json::from_str(include_str!(
                    "../../../../examples/plugins/harbor/manifest.json"
                )).unwrap();
                manifest["contributions"].as_array_mut().unwrap()
                    .push(harbor["contributions"][0].clone());
                br#"({
                    activate() { return true; },
                    "lyrics.search"(input) {
                        if ("path" in input) throw new Error("unexpected local file");
                        if (input.title === "execution failure") return {
                            toJSON() { new ArrayBuffer(64 * 1024 * 1024); return []; }
                        };
                        if (input.title === "offline") throw "SOURCE_UNAVAILABLE";
                        if (input.title === "sign in") throw "AUTH_REQUIRED";
                        if (input.title === "bad locator") return [
                            { title: "Fixture", sourceData: { nested: [{ access_token: "fixture" }] } }
                        ];
                        if (input.title === "duplicate locators") return [
                            { title: "Fixture", sourceData: { id: 42, large: false } },
                            { title: "Repeated label", sourceData: { large: false, id: 42 } },
                            { title: "Fixture", sourceData: { id: 43, large: false } },
                        ];
                        return [{ title: input.title, sourceData: { id: 42, large: input.title === "large lyric" } }];
                    },
                    "lyrics.fetch"({sourceData, sourceDataVersion}) {
                        if (sourceDataVersion !== 1) throw new Error("lost locator version");
                        if (sourceData.id === 43) return { format: "lrc", content: "[00:00.00]alternate line" };
                        if (sourceData.id !== 42) throw new Error("lost locator");
                        if (sourceData.large) {
                            const line = '[00:00.00]' + '"'.repeat(4085) + '\n';
                            return { format: "lrc", content: line.repeat(128) };
                        }
                        return { format: "lrc", content: "[00:00.00]fixture line" };
                    }
                })"#
            };
            let manifest = serde_json::to_vec(&manifest).unwrap();
            let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
            for (name, data) in [
                ("manifest.json", manifest.as_slice()),
                ("source.js", script),
                (
                    "icon.png",
                    include_bytes!("../../../../examples/plugins/lrclib/icon.png"),
                ),
                (
                    "LICENSE.txt",
                    include_bytes!("../../../../examples/plugins/lrclib/LICENSE.txt"),
                ),
            ] {
                zip.start_file(name, zip::write::SimpleFileOptions::default())
                    .unwrap();
                zip.write_all(data).unwrap();
            }
            zip.finish().unwrap();
            path
        }

        fn track(&self) -> (String, PathBuf) {
            let path = self.0.join("track.mp3");
            fs::write(&path, b"test target, not played").unwrap();
            let path = path.to_string_lossy().into_owned();
            let database = self.0.join("library.sqlite");
            let db = rusqlite::Connection::open(&database).unwrap();
            db.execute_batch(
                "CREATE TABLE library_tracks(path TEXT PRIMARY KEY, lyric_path TEXT, lyric_cache TEXT, plugin_lyric TEXT)",
            ).unwrap();
            db.execute("INSERT INTO library_tracks(path) VALUES(?1)", [&path])
                .unwrap();
            (path, database)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    async fn open_source(fixture: &Fixture, live: bool) -> Repository {
        let domains = if live { vec!["lrclib.net".into()] } else { vec![] };
        open_source_archive(fixture, &fixture.package(live), domains).await
    }

    async fn open_source_archive(fixture: &Fixture, archive: &Path, domains: Vec<String>) -> Repository {
        let mut repo = Repository::open(&fixture.0.join("extensions.sqlite")).unwrap();
        let worker =
            std::env::var_os("NANOMUSIC_WORKER_TEST_EXE").expect("path to built NanoMusic binary");
        repo.sources.pool = Some(WorkerPool::with_executable(worker.into()));
        let stage = repo.inspect(archive).unwrap();
        repo.install(repo.state.revision, stage["ticket"].as_str().unwrap())
            .unwrap();
        let digest = stage["report"]["digest"].as_str().unwrap();
        let id = stage["report"]["plugin"]["id"].as_str().unwrap();
        assert!(repo.toggle(repo.state.revision, id, true).is_err());
        assert!(repo
            .prepare_source_enable(
                repo.state.revision,
                id,
                digest,
                vec!["unexpected.example".into()],
                vec![]
            )
            .is_err());
        let (call, commit) = repo
            .prepare_source_enable(repo.state.revision, id, digest, domains, vec![])
            .unwrap()
            .split();
        let result = call.wait().await;
        assert!(result.is_ok(), "{result:?}");
        repo.finish_source_enable(commit, result).unwrap();
        assert!(repo.state.packages[0].enabled);
        repo
    }

    async fn preview(
        repo: &mut Repository,
        database: &Path,
        path: &str,
        query: &str,
        fields: [&str; 3],
    ) -> Value {
        let db = rusqlite::Connection::open(database).unwrap();
        let target = Target::capture(&db, path.into()).unwrap();
        let package = repo.state.packages[0].id.clone();
        let (call, commit, _) = repo
            .prepare_lyric_search(
                query.into(),
                package.clone(),
                "lrclib".into(),
                target,
                fields.map(str::to_owned),
            )
            .unwrap()
            .split();
        let candidates = repo.finish_lyric_search(commit, call.wait().await).unwrap();
        let candidate = &candidates.as_array().unwrap()[0];
        assert!(candidate.get("sourceData").is_none());
        assert!(!repo.sources.busy(&package), "search worker has been reaped");
        let (call, commit) = repo
            .prepare_lyric_fetch(query, candidate["id"].as_str().unwrap())
            .unwrap()
            .split();
        repo.finish_lyric_fetch(commit, call.wait().await).unwrap()
    }

    #[tokio::test]
    #[ignore = "requires NANOMUSIC_WORKER_TEST_EXE pointing to the built desktop binary"]
    async fn exact_lyric_content_limit_survives_json_escaping_and_applies() {
        let fixture = Fixture::new();
        let mut repo = open_source(&fixture, false).await;
        let (path, database) = fixture.track();
        let result = preview(&mut repo, &database, &path, QUERY_ONE, ["", "large lyric", ""]).await;
        let content = result["content"].as_str().unwrap();
        assert_eq!(content.len(), limits().lyrics_bytes);
        assert_eq!(content.lines().count(), 128);
        let db = rusqlite::Connection::open(&database).unwrap();
        repo.apply_lyric_preview(QUERY_ONE, result["previewId"].as_str().unwrap(), db).unwrap();
        let saved: String = rusqlite::Connection::open(&database).unwrap().query_row(
            "SELECT plugin_lyric FROM library_tracks WHERE path=?1", [&path], |row| row.get(0),
        ).unwrap();
        assert_eq!(saved, content);
    }

    #[tokio::test]
    #[ignore = "requires NANOMUSIC_WORKER_TEST_EXE pointing to the built desktop binary"]
    async fn lyric_preview_rejects_a_replaced_track_with_equal_size_and_mtime() {
        let fixture = Fixture::new();
        let mut repo = open_source(&fixture, false).await;
        let (path, database) = fixture.track();
        let modified = std::time::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        let set_modified = || fs::File::options().write(true).open(&path).unwrap()
            .set_times(fs::FileTimes::new().set_modified(modified)).unwrap();
        set_modified();
        let initial = preview(&mut repo, &database, &path, QUERY_ONE, ["", "fixture", ""]).await;
        let original = fixture.0.join("original.mp3");
        let metadata = fs::metadata(&path).unwrap();
        fs::rename(&path, &original).unwrap();
        fs::copy(&original, &path).unwrap();
        set_modified();
        let replacement = fs::metadata(&path).unwrap();
        assert_eq!(replacement.len(), metadata.len());
        assert_eq!(metadata.modified().unwrap(), modified);
        assert_eq!(replacement.modified().unwrap(), modified);
        assert_eq!(
            repo.apply_lyric_preview(
                QUERY_ONE, initial["previewId"].as_str().unwrap(),
                rusqlite::Connection::open(&database).unwrap(),
            ).unwrap_err().code,
            "REVISION_CONFLICT",
        );
        let fresh = preview(&mut repo, &database, &path, QUERY_TWO, ["", "fixture", ""]).await;
        let db = rusqlite::Connection::open(&database).unwrap();
        repo.apply_lyric_preview(QUERY_TWO, fresh["previewId"].as_str().unwrap(), db).unwrap();
    }

    #[tokio::test]
    #[ignore = "requires NANOMUSIC_WORKER_TEST_EXE pointing to the built desktop binary"]
    async fn temporary_unavailability_preserves_grants_and_allows_lyric_retry() {
        let fixture = Fixture::new();
        let mut repo = open_source(&fixture, false).await;
        let (path, database) = fixture.track();
        let db = || rusqlite::Connection::open(&database).unwrap();
        let lyrics = || {
            db().query_row("SELECT plugin_lyric FROM library_tracks", [], |row| {
                row.get::<_, Option<String>>(0)
            }).unwrap()
        };
        let revision = repo.state.revision;
        for query in [QUERY_ONE, QUERY_TWO] {
            let target = Target::capture(&db(), path.clone()).unwrap();
            let (call, commit, _) = repo.prepare_lyric_search(
                query.into(), PACKAGE.into(), "lrclib".into(), target,
                [String::new(), "offline".into(), String::new()],
            ).unwrap().split();
            let error = repo.finish_lyric_search(commit, call.wait().await).unwrap_err();
            assert_eq!(error.code, "SOURCE_UNAVAILABLE");
            assert_eq!(repo.state.revision, revision);
            let entry = &repo.state.packages[0];
            assert!(entry.enabled && !entry.quarantined && !entry.source_retry);
            assert_eq!(lyrics(), None);
        }
        let result = preview(&mut repo, &database, &path, QUERY_THREE, ["", "fixture", ""]).await;
        assert_eq!(lyrics(), None);
        let token = result["previewId"].as_str().unwrap();
        repo.apply_lyric_preview(QUERY_THREE, token, db()).unwrap();
        assert_eq!(lyrics().as_deref(), Some("[00:00.00]fixture line"));
    }

    #[tokio::test]
    #[ignore = "requires NANOMUSIC_WORKER_TEST_EXE pointing to the built desktop binary"]
    async fn isolated_source_keeps_locator_and_checks_target_and_epoch_before_apply() {
        let fixture = Fixture::new();
        let mut repo = open_source(&fixture, false).await;
        let (path, database) = fixture.track();
        let db = || rusqlite::Connection::open(&database).unwrap();
        let text = || {
            db().query_row("SELECT plugin_lyric FROM library_tracks", [], |r| {
                r.get::<_, Option<String>>(0)
            })
            .unwrap()
        };
        let result = preview(&mut repo, &database, &path, QUERY_ONE, ["", "fixture", ""]).await;
        let token = result["previewId"].as_str().unwrap();
        assert_eq!(text(), None);
        db().execute(
            "UPDATE library_tracks SET lyric_cache='changed by another operation'",
            [],
        )
        .unwrap();
        let err = repo
            .apply_lyric_preview(QUERY_ONE, token, db())
            .unwrap_err();
        assert_eq!(err.code, "REVISION_CONFLICT");
        let result = preview(&mut repo, &database, &path, QUERY_TWO, ["", "fixture", ""]).await;
        let token = result["previewId"].as_str().unwrap();
        assert_eq!(
            repo.apply_lyric_preview(QUERY_ONE, token, db())
                .unwrap_err()
                .code,
            "CANCELLED"
        );
        repo.apply_lyric_preview(QUERY_TWO, token, db()).unwrap();
        assert_eq!(text().as_deref(), Some("[00:00.00]fixture line"));
        assert!(repo.apply_lyric_preview(QUERY_TWO, token, db()).is_err());

        let result = preview(
            &mut repo,
            &database,
            &path,
            QUERY_THREE,
            ["", "fixture", ""],
        )
        .await;
        repo.toggle(repo.state.revision, PACKAGE, false).unwrap();
        assert_eq!(
            repo.apply_lyric_preview(QUERY_THREE, result["previewId"].as_str().unwrap(), db())
                .unwrap_err()
                .code,
            "CANCELLED"
        );
        repo.remove(repo.state.revision, PACKAGE).unwrap();
        assert_eq!(text().as_deref(), Some("[00:00.00]fixture line"));
    }

    #[tokio::test]
    #[ignore = "requires NANOMUSIC_WORKER_TEST_EXE pointing to the built desktop binary"]
    async fn lyric_cancellation_reaps_only_the_call_owned_by_the_query() {
        let fixture = Fixture::new();
        let mut repo = open_source(&fixture, false).await;
        let (path, database) = fixture.track();
        let fields = || ["".into(), "fixture".into(), "".into()];
        let target = || {
            Target::capture(&rusqlite::Connection::open(&database).unwrap(), path.clone()).unwrap()
        };
        let start = |repo: &mut Repository, id: &str| {
            repo.prepare_lyric_search(id.into(), PACKAGE.into(), "lrclib".into(), target(), fields())
        };
        let (call, commit, _) = start(&mut repo, QUERY_ONE).unwrap().split();
        let stop = repo.cancel_lyric_query(QUERY_ONE.into()).unwrap();
        stop.wait().await.unwrap();
        assert_eq!(call.wait().await, Err(Fault::Cancelled));
        assert_eq!(
            repo.finish_lyric_search(commit, Ok(json!([]))).unwrap_err().code,
            "CANCELLED"
        );
        assert!(start(&mut repo, QUERY_ONE).is_err());

        let (call, commit, _) = start(&mut repo, QUERY_TWO).unwrap().split();
        let late_result = call.wait().await;
        assert!(late_result.is_ok());
        let unrelated = repo.source_invocation(
            &commit.authority,
            Operation::LyricsSearch,
            json!({"title":"another call"}),
        ).unwrap();
        let unrelated = repo.sources.start(unrelated).unwrap();
        assert!(repo.cancel_lyric_query(QUERY_TWO.into()).is_none());
        assert_eq!(repo.finish_lyric_search(commit, late_result).unwrap_err().code, "CANCELLED");
        assert_eq!(unrelated.wait().await.unwrap()[0]["title"], "another call");
        let (call, commit, _) = start(&mut repo, QUERY_THREE).unwrap().split();
        assert_eq!(repo.finish_lyric_search(commit, call.wait().await).unwrap()[0]["title"], "fixture");
    }

    #[tokio::test]
    #[ignore = "requires NANOMUSIC_WORKER_TEST_EXE pointing to the built desktop binary"]
    async fn a_reused_lyric_query_id_cannot_accept_a_previous_worker_result() {
        let fixture = Fixture::new();
        let mut repo = open_source(&fixture, false).await;
        let (path, database) = fixture.track();
        let start = |repo: &mut Repository, query: &str, title: &str| {
            let db = rusqlite::Connection::open(&database).unwrap();
            let target = Target::capture(&db, path.clone()).unwrap();
            repo.prepare_lyric_search(
                query.into(), PACKAGE.into(), "lrclib".into(), target,
                [String::new(), title.into(), String::new()],
            )
        };
        let (call, old, _) = start(&mut repo, QUERY_ONE, "old result").unwrap().split();
        let late = call.wait().await;
        assert_eq!(late.as_ref().unwrap()[0]["title"], "old result");

        let (call, replacement, _) = start(&mut repo, QUERY_TWO, "replacement").unwrap().split();
        repo.finish_lyric_search(replacement, call.wait().await).unwrap();
        for _ in 0..128 {
            assert!(repo.cancel_audio_query(QUERY_THREE).is_none());
        }
        assert!(matches!(start(&mut repo, QUERY_ONE, "new result"), Err(error) if error.code == "CANCELLED"));

        // The bounded cancellation history can evict the first token.
        for index in 0..64 {
            let token = format!("{index:08x}-1234-4567-8abc-0123456789ab");
            assert!(repo.cancel_lyric_query(token).is_none());
        }
        let (call, current, _) = start(&mut repo, QUERY_ONE, "new result").unwrap().split();
        assert_eq!(repo.finish_lyric_search(old, late).unwrap_err().code, "CANCELLED");
        let results = repo.finish_lyric_search(current, call.wait().await).unwrap();
        assert_eq!(results[0]["title"], "new result");
    }

    #[tokio::test]
    #[ignore = "requires NANOMUSIC_WORKER_TEST_EXE pointing to the built desktop binary"]
    async fn safe_mode_reentry_and_exit_preserve_the_cleanup_boundary() {
        let fixture = Fixture::new();
        let mut repo = open_source(&fixture, false).await;
        let (path, database) = fixture.track();
        let start = |repo: &mut Repository, query: &str| {
            let db = rusqlite::Connection::open(&database).unwrap();
            let target = Target::capture(&db, path.clone()).unwrap();
            repo.prepare_lyric_search(
                query.into(), PACKAGE.into(), "lrclib".into(), target,
                ["".into(), "fixture".into(), "".into()],
            )
        };

        let (call, commit, _) = start(&mut repo, QUERY_ONE).unwrap().split();
        let revision = repo.state.revision;
        assert_eq!(repo.safe(revision, false).unwrap()["state"]["revision"], revision);
        assert_eq!(repo.finish_lyric_search(commit, call.wait().await).unwrap()[0]["title"], "fixture");

        let (call, commit, _) = start(&mut repo, QUERY_TWO).unwrap().split();
        let snapshot = repo.safe(repo.state.revision, true).unwrap();
        assert_eq!(snapshot["runtime"]["stopping"], json!([PACKAGE]));
        let revision = repo.state.revision;
        assert_eq!(repo.safe(revision, true).unwrap()["state"]["revision"], revision);
        assert_eq!(repo.safe(revision, false).unwrap_err().code, "BUSY");
        assert_eq!(repo.finish_lyric_search(commit, Ok(json!([]))).unwrap_err().code, "CANCELLED");

        for stop in repo.source_stop_all() {
            stop.wait().await.unwrap();
        }
        assert_eq!(call.wait().await, Err(Fault::Cancelled));
        let snapshot = repo.safe(revision, false).unwrap();
        assert_eq!(snapshot["state"]["safeMode"], false);
        assert_eq!(snapshot["runtime"]["stopping"], json!([]));
        let (call, commit, _) = start(&mut repo, QUERY_THREE).unwrap().split();
        assert_eq!(repo.finish_lyric_search(commit, call.wait().await).unwrap()[0]["title"], "fixture");
    }

    #[tokio::test]
    #[ignore = "requires NANOMUSIC_WORKER_TEST_EXE pointing to the built desktop binary"]
    async fn source_retry_preserves_fault_until_a_valid_handler_result() {
        let fixture = Fixture::new();
        let mut repo = open_source(&fixture, false).await;
        let selection = json!({
            "schemaVersion": 2, "skin": {"packageId": PACKAGE, "id": "harbor", "kind": "skin"},
            "effect": null, "lyrics": null, "enabled": {"skin": true, "effect": true, "lyrics": true}, "preset": null
        });
        repo.select(repo.state.revision, selection.clone()).unwrap();
        let (path, database) = fixture.track();
        let start = |repo: &mut Repository, query: &str, title: &str| {
            let db = rusqlite::Connection::open(&database).unwrap();
            let target = Target::capture(&db, path.clone()).unwrap();
            repo.prepare_lyric_search(
                query.into(), PACKAGE.into(), "lrclib".into(), target,
                [String::new(), title.into(), String::new()],
            ).unwrap().split()
        };
        let revision = repo.state.revision;
        let generation = repo.state.generation;
        let (call, commit, _) = start(&mut repo, "44444444-4444-4444-a444-444444444444", "sign in");
        assert_eq!(
            repo.finish_lyric_search(commit, call.wait().await).unwrap_err().code,
            "AUTH_REQUIRED"
        );
        let entry = &repo.state.packages[0];
        assert!(entry.enabled && !entry.source_retry && !entry.quarantined);
        assert_eq!(entry.failures, 0);
        assert!(entry.last_error.is_none());
        assert_eq!(repo.state.desired, selection);
        assert_eq!(repo.state.revision, revision);
        assert_eq!(repo.state.generation, generation);

        let (call, commit, _) = start(&mut repo, QUERY_ONE, "execution failure");
        let previous_revision = repo.state.revision;
        let old_authority = commit.authority.clone();
        assert_eq!(repo.finish_lyric_search(commit, call.wait().await).unwrap_err().code, "RUNTIME_FAILED");
        let error = repo.state.packages[0].last_error.clone().unwrap();
        assert!(repo.state.packages[0].source_retry);
        assert!(repo.sources.query.is_none());
        let stale_approval = repo.prepare_source_enable(
            previous_revision, PACKAGE, &old_authority.digest, vec![], vec![],
        );
        assert!(matches!(stale_approval, Err(error) if error.code == "REVISION_CONFLICT"));

        let (call, commit) = repo.prepare_source_enable(
            repo.state.revision, PACKAGE, &old_authority.digest, vec![], vec![],
        ).unwrap().split();
        repo.finish_source_enable(commit, call.wait().await).unwrap();
        assert_eq!(repo.state.desired, selection);
        assert!(!repo.state.packages[0].source_retry);
        assert_eq!(repo.state.packages[0].last_error.as_deref(), Some(error.as_str()));
        assert_eq!(repo.record_source_result(&old_authority, Ok(())).unwrap_err().code, "CANCELLED");

        let (call, commit, _) = start(&mut repo, QUERY_TWO, "offline");
        assert_eq!(repo.finish_lyric_search(commit, call.wait().await).unwrap_err().code, "SOURCE_UNAVAILABLE");
        assert_eq!(repo.state.packages[0].last_error.as_deref(), Some(error.as_str()));
        let (call, commit, _) = start(&mut repo, QUERY_THREE, "recovered");
        assert_eq!(repo.finish_lyric_search(commit, call.wait().await).unwrap()[0]["title"], "recovered");
        assert!(repo.state.packages[0].last_error.is_none());

        repo.toggle(repo.state.revision, PACKAGE, false).unwrap();
        assert!(repo.state.desired["skin"].is_null());
        repo.state.desired = selection;
        let (call, commit) = repo.prepare_source_enable(
            repo.state.revision, PACKAGE, &old_authority.digest, vec![], vec![],
        ).unwrap().split();
        repo.finish_source_enable(commit, call.wait().await).unwrap();
        assert!(repo.state.packages[0].enabled);
        assert!(repo.state.desired["skin"].is_null());
    }

    #[test]
    fn shared_locator_limits_are_checked_at_the_depth_and_byte_boundaries() {
        let limits = limits();
        let mut value = Value::Null;
        for _ in 0..limits.source_data_depth {
            value = Value::Array(vec![value]);
        }
        assert!(valid_source_data(&value));
        assert!(!valid_source_data(&Value::Array(vec![value])));
        assert!(valid_source_data(&json!("x".repeat(limits.source_data_bytes - 2))));
        assert!(!valid_source_data(&json!("x".repeat(limits.source_data_bytes - 1))));
        for invalid in [
            json!({"nested":[{"Access_Token":"fixture"}]}),
            json!({"identifier":"prefix HTTPS://example.org/source"}),
            json!({"identifier":"file:///tmp/test"}),
            json!({"id":"line\nbreak"}),
        ] {
            assert!(!valid_source_data(&invalid));
        }
    }

    #[tokio::test]
    #[ignore = "requires NANOMUSIC_WORKER_TEST_EXE pointing to the built desktop binary"]
    async fn lyrics_reject_sensitive_source_data_before_recording_candidates() {
        let fixture = Fixture::new();
        let mut repo = open_source(&fixture, false).await;
        let (path, database) = fixture.track();
        let db = rusqlite::Connection::open(&database).unwrap();
        for (query, title) in [(QUERY_ONE, "bad locator"), (QUERY_TWO, "valid locator")] {
            let target = Target::capture(&db, path.clone()).unwrap();
            let (call, commit, _) = repo.prepare_lyric_search(
                query.into(), PACKAGE.into(), "lrclib".into(), target,
                [String::new(), title.into(), String::new()],
            ).unwrap().split();
            let result = repo.finish_lyric_search(commit, call.wait().await);
            if query == QUERY_ONE {
                assert_eq!(result.unwrap_err().code, "INVALID_RESULT");
                assert!(repo.sources.query.as_ref().unwrap().candidates.is_empty());
            } else {
                let visible = result.unwrap();
                assert_eq!(visible[0]["title"], title);
                assert!(visible[0].get("sourceData").is_none());
            }
        }
    }

    #[tokio::test]
    #[ignore = "requires NANOMUSIC_WORKER_TEST_EXE pointing to the built desktop binary"]
    async fn lyric_search_deduplicates_locators_without_merging_distinct_editions() {
        let fixture = Fixture::new();
        let mut repo = open_source(&fixture, false).await;
        let (path, database) = fixture.track();
        let db = rusqlite::Connection::open(database).unwrap();
        let target = Target::capture(&db, path).unwrap();
        let (call, commit, _) = repo.prepare_lyric_search(
            QUERY_ONE.into(), PACKAGE.into(), "lrclib".into(), target,
            [String::new(), "duplicate locators".into(), String::new()],
        ).unwrap().split();
        let result = repo.finish_lyric_search(commit, call.wait().await).unwrap();
        let visible = result.as_array().unwrap();
        assert_eq!(visible.len(), 2);
        assert!(visible.iter().all(|candidate| candidate["title"] == "Fixture"));
        let locators = &repo.sources.query.as_ref().unwrap().candidates;
        assert_eq!(locators.len(), 2);
        for (candidate, (id, _)) in visible.iter().zip(locators) {
            assert_eq!(&candidate["id"], id.as_str());
            assert!(candidate.get("sourceData").is_none());
        }
        assert_eq!(locators[0].1["id"], 42);
        assert_eq!(locators[1].1["id"], 43);
        for (candidate, content) in visible.iter().zip(["[00:00.00]fixture line", "[00:00.00]alternate line"]) {
            let (call, commit) = repo
                .prepare_lyric_fetch(QUERY_ONE, candidate["id"].as_str().unwrap())
                .unwrap()
                .split();
            let preview = repo.finish_lyric_fetch(commit, call.wait().await).unwrap();
            assert_eq!(preview["content"], content);
        }
    }

    #[tokio::test]
    #[ignore = "requires NANOMUSIC_WORKER_TEST_EXE pointing to the built desktop binary"]
    async fn corrupt_source_report_revokes_cached_lyrics_and_old_authority() {
        let fixture = Fixture::new();
        let mut repo = open_source(&fixture, false).await;
        let (path, database) = fixture.track();
        let target = || Target::capture(
            &rusqlite::Connection::open(&database).unwrap(), path.clone(),
        ).unwrap();
        let (call, commit, _) = repo.prepare_lyric_search(
            QUERY_ONE.into(), PACKAGE.into(), "lrclib".into(), target(),
            [String::new(), "first".into(), String::new()],
        ).unwrap().split();
        let authority = commit.authority.clone();
        let results = repo.finish_lyric_search(commit, call.wait().await).unwrap();
        let candidate = results[0]["id"].as_str().unwrap();
        repo.db.execute("UPDATE versions SET report='null' WHERE digest=?1", [&authority.digest])
            .unwrap();

        let error = repo.prepare_lyric_search(
            QUERY_TWO.into(), PACKAGE.into(), "lrclib".into(), target(),
            [String::new(), "second".into(), String::new()],
        ).err().unwrap();
        assert_eq!(error.code, "INTEGRITY_ERROR");
        assert!(repo.state.packages[0].quarantined);
        assert!(!repo.source_authority(&authority, true));
        assert_eq!(repo.prepare_lyric_fetch(QUERY_ONE, candidate).err().unwrap().code, "CANCELLED");
        assert!(!repo.sources.busy(PACKAGE));
    }

    #[cfg(target_os = "macos")]
    fn report_resident_bytes(iteration: usize) {
        use std::mem::{size_of, MaybeUninit};

        let mut info = MaybeUninit::<libc::proc_taskinfo>::uninit();
        let size = size_of::<libc::proc_taskinfo>() as libc::c_int;
        // proc_pidinfo writes a full proc_taskinfo for this flavor on success.
        let read = unsafe {
            libc::proc_pidinfo(
                std::process::id() as libc::c_int,
                libc::PROC_PIDTASKINFO,
                0,
                info.as_mut_ptr().cast(),
                size,
            )
        };
        assert_eq!(read, size, "could not observe test host resident memory");
        let bytes = unsafe { info.assume_init() }.pti_resident_size;
        println!("plugin-source-soak cycle={iteration} host_rss_bytes={bytes}");
    }

    #[tokio::test]
    #[ignore = "requires NANOMUSIC_WORKER_TEST_EXE pointing to the built desktop binary"]
    async fn repeated_source_revocation_reaps_workers_and_rejects_old_authority() {
        let fixture = Fixture::new();
        let mut repo = open_source(&fixture, false).await;
        let (path, database) = fixture.track();
        let digest = repo.state.packages[0].current.clone().unwrap();
        let archive = fixture.0.join("lyrics.nmplugin");
        let soak = std::env::var("NANOMUSIC_WORKER_SOAK_CYCLES").ok();
        let cycles = soak.as_ref().map_or(12, |value| {
            let count = value.parse::<usize>().expect("positive soak cycle count");
            assert!((1..=10_000).contains(&count));
            count
        });
        #[cfg(target_os = "macos")]
        if soak.is_some() {
            report_resident_bytes(0);
        }
        for iteration in 0..cycles {
            let expiring_query = format!("{iteration:08x}-1234-4567-8abc-0123456789ab");
            {
                let result = preview(
                    &mut repo, &database, &path, &expiring_query, ["", "large lyric", ""],
                ).await;
                assert_eq!(result["content"].as_str().unwrap().len(), limits().lyrics_bytes);
                let (lifetime, expiry) =
                    QueryLifetime::ending_at(&expiring_query, QueryKind::Lyrics, Instant::now());
                repo.sources.query.as_mut().unwrap().lifetime = lifetime;
                let expiry = expiry.wait().await.unwrap();
                assert_eq!(
                    expiry.expire(&mut repo).as_deref(),
                    Some(expiring_query.as_str()),
                );
                assert!(repo.sources.query.is_none());
            }

            let staged = repo.inspect(&archive).unwrap();
            let ticket = staged["ticket"].as_str().unwrap();
            let stage = repo.stages.get(ticket).unwrap();
            let content = Arc::downgrade(stage.package.content.get("source.js").unwrap());
            let replacement = repo.inspect(&archive).unwrap();
            assert!(content.upgrade().is_none(), "superseded import still owns package bytes");
            assert_eq!(repo.stages.len(), 1);
            repo.discard(replacement["ticket"].as_str().unwrap());
            assert!(repo.stages.is_empty());

            let query = format!("{iteration:08x}-1234-4567-8abc-1123456789ab");
            let db = rusqlite::Connection::open(&database).unwrap();
            let target = Target::capture(&db, path.clone()).unwrap();
            let (spawned, release) = repo.sources.pool.as_ref().unwrap().gate_next_spawn();
            let (call, commit, expiry) = repo.prepare_lyric_search(
                query.clone(),
                PACKAGE.into(),
                "lrclib".into(),
                target,
                ["".into(), "fixture".into(), "".into()],
            ).unwrap().split();
            let old_authority = commit.authority.clone();
            let pid = tokio::time::timeout(Duration::from_secs(2), spawned)
                .await
                .unwrap()
                .unwrap();
            let worker = ObservedProcess::open(pid);
            assert!(worker.running());

            repo.toggle(repo.state.revision, PACKAGE, false).unwrap();
            assert_eq!(repo.snapshot()["runtime"]["stopping"], json!([PACKAGE]));
            assert!(repo.sources.query.is_none());
            repo.source_stop(PACKAGE).unwrap().wait().await.unwrap();
            drop(release);
            assert_eq!(call.wait().await, Err(Fault::Cancelled));
            assert!(!worker.running());
            assert!(expiry.wait().await.is_none());
            assert!(!repo.sources.busy(PACKAGE));
            assert_eq!(repo.snapshot()["runtime"]["stopping"], json!([]));
            assert_eq!(
                repo.finish_lyric_search(commit, Ok(json!([]))).unwrap_err().code,
                "CANCELLED",
            );

            let (call, commit) = repo.prepare_source_enable(
                repo.state.revision, PACKAGE, &digest, vec![], vec![],
            ).unwrap().split();
            repo.finish_source_enable(commit, call.wait().await).unwrap();
            assert!(repo.state.packages[0].enabled);
            assert!(!repo.source_authority(&old_authority, true));
            assert!(repo.sources.cancelled.len() <= 64);
            #[cfg(target_os = "macos")]
            if soak.is_some() {
                let completed = iteration + 1;
                if completed % (cycles / 10).max(1) == 0 || completed == cycles {
                    report_resident_bytes(completed);
                }
            }
        }
        let result = preview(&mut repo, &database, &path, QUERY_ONE, ["", "fixture", ""]).await;
        assert_eq!(result["content"], "[00:00.00]fixture line");
        assert!(!repo.sources.busy(PACKAGE));
    }

    #[tokio::test]
    #[ignore = "requires NANOMUSIC_WORKER_TEST_EXE pointing to the built desktop binary"]
    async fn lyric_expiry_releases_preview_without_touching_a_replacement() {
        let fixture = Fixture::new();
        let mut repo = open_source(&fixture, false).await;
        let (path, database) = fixture.track();
        let preview = preview(&mut repo, &database, &path, QUERY_ONE, ["", "fixture", ""]).await;
        let deadline = Instant::now();
        let (old, stale) = QueryLifetime::ending_at(QUERY_ONE, QueryKind::Lyrics, deadline);
        let (current, expiry) = QueryLifetime::ending_at(QUERY_ONE, QueryKind::Lyrics, deadline);
        drop(old);
        repo.sources.query.as_mut().unwrap().lifetime = current;
        assert_eq!(stale.expire(&mut repo), None);
        assert!(repo.sources.query.as_ref().unwrap().preview.is_some());
        let expiry = expiry.wait().await.unwrap();
        assert_eq!(expiry.expire(&mut repo).as_deref(), Some(QUERY_ONE));
        assert!(repo.sources.query.is_none());
        let db = rusqlite::Connection::open(database).unwrap();
        assert_eq!(
            repo.apply_lyric_preview(QUERY_ONE, preview["previewId"].as_str().unwrap(), db)
                .unwrap_err().code,
            "CANCELLED",
        );

        let (lifetime, expiry) = QueryLifetime::new(QUERY_TWO, QueryKind::Lyrics);
        drop(lifetime);
        assert!(tokio::time::timeout(Duration::from_secs(1), expiry.wait()).await.unwrap().is_none());
    }

    #[tokio::test]
    #[ignore = "requires NANOMUSIC_WORKER_TEST_EXE and direct access to LRCLIB"]
    async fn live_lrclib_archive_search_and_preview_through_host() {
        let fixture = Fixture::new();
        let mut repo = open_source(&fixture, true).await;
        let (path, database) = fixture.track();
        let fields = ["Jonathan Coulton", "Still Alive", ""];
        let result = preview(
            &mut repo,
            &database,
            &path,
            QUERY_ONE,
            fields,
        )
        .await;
        let sample_count = repo.sources.query.as_ref().unwrap().candidates.len();
        assert!(valid_lrc(result["content"].as_str().unwrap()));
        let db = rusqlite::Connection::open(&database).unwrap();
        repo.apply_lyric_preview(QUERY_ONE, result["previewId"].as_str().unwrap(), db)
            .unwrap();

        if let Some(archive) = std::env::var_os("NANOMUSIC_AUTHOR_TEST_ARCHIVE") {
            let fixture = Fixture::new();
            let mut repo = open_source_archive(&fixture, Path::new(&archive), vec!["lrclib.net".into()]).await;
            let id = repo.state.packages[0].id.clone();
            assert_ne!(id, PACKAGE, "the author archive must use its own package ID");
            let (path, database) = fixture.track();
            let preview = preview(&mut repo, &database, &path, QUERY_ONE, fields).await;
            let count = repo.sources.query.as_ref().unwrap().candidates.len();
            assert!((1..=5).contains(&count));
            let saved = || rusqlite::Connection::open(&database).unwrap()
                .query_row("SELECT plugin_lyric FROM library_tracks WHERE path=?1", [&path], |row| {
                    row.get::<_, Option<String>>(0)
                }).unwrap();
            assert_eq!(saved(), None);
            repo.apply_lyric_preview(
                QUERY_ONE, preview["previewId"].as_str().unwrap(),
                rusqlite::Connection::open(&database).unwrap(),
            ).unwrap();
            repo.toggle(repo.state.revision, &id, false).unwrap();
            repo.remove(repo.state.revision, &id).unwrap();
            assert!(repo.state.packages.is_empty());
            assert_eq!(saved().as_deref(), preview["content"].as_str());
            eprintln!("Author archive candidate count: {count}; unmodified sample: {sample_count}");
        }
    }
}
