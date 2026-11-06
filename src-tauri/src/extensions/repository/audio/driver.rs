//! The native task service owns HTTP streams and disk IO. It never exposes
//! media bytes, temporary URLs or directory handles to the source worker.
use super::{
    file::Writer,
    ledger::{self, PublicationOutcome, State, Task, Validator},
    *,
};
use crate::extensions::{
    commands::{repository_handle, RepoHandle},
    package::ThemeFault,
    worker::{media_resource_id, MediaResume, NetworkGrant},
};
use reqwest::{header, StatusCode};
use std::{collections::HashMap, sync::OnceLock, time::Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::{watch, Notify};

const CHECKPOINT_BYTES: u64 = 1024 * 1024;
static WAKE: Notify = Notify::const_new();
static START: OnceLock<()> = OnceLock::new();

#[derive(Default)]
pub(crate) struct Runs(HashMap<String, Active>);
struct Active {
    package: String,
    attempt: u64,
    stop: watch::Sender<bool>,
}

pub(crate) struct Stop(watch::Receiver<bool>);
impl Stop {
    pub(crate) async fn wait(mut self) -> Result<()> {
        tokio::time::timeout(Duration::from_secs(2), async {
            while self.0.changed().await.is_ok() {}
        })
        .await
        .map_err(|_| fault("TIMEOUT", "audio", "下载仍在停止，请稍后刷新"))
    }
}

impl Runs {
    fn track(&mut self, id: &str, package: String, attempt: u64) -> watch::Receiver<bool> {
        let (stop, cancellation) = watch::channel(false);
        self.0.insert(id.into(), Active { package, attempt, stop });
        cancellation
    }

    pub(crate) fn busy(&self, package: &str) -> bool {
        self.0.values().any(|run| run.package == package)
    }

    pub(crate) fn stopping(&self, package: &str) -> bool {
        self.0.values().any(|run| run.package == package && *run.stop.borrow())
    }

    pub(crate) fn stop_package(&self, package: Option<&str>) -> Vec<Stop> {
        self.0
            .values()
            .filter(|run| package.is_none_or(|id| id == run.package))
            .map(signal)
            .collect()
    }
}

fn signal(run: &Active) -> Stop {
    let mut receiver = run.stop.subscribe();
    run.stop.send_replace(true);
    receiver.borrow_and_update();
    Stop(receiver)
}

pub(super) struct StartWork {
    id: String,
    attempt: u64,
    cancellation: watch::Receiver<bool>,
    prepared: PrepareTransfer,
    source_status: SourceStatus,
    #[cfg(test)]
    pub(super) pause_after_chunk: Option<std::sync::Arc<Notify>>,
}

#[derive(PartialEq, Eq)]
struct SourceStatus {
    epoch: u64,
    failures: u32,
    last_error: Option<String>,
}

pub(crate) struct PublicationWork {
    task: Task,
    cancellation: watch::Receiver<bool>,
    intent: PublicationIntent,
    #[cfg(test)]
    pub(super) before_io: Option<Box<dyn FnOnce() + Send>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PublicationIntent {
    Publish,
    Recover,
}

#[derive(Default)]
pub(crate) struct StartupRecovery {
    pub(super) publications: Vec<PublicationWork>,
    discards: Vec<Task>,
}

impl StartupRecovery {
    pub(crate) fn is_empty(&self) -> bool {
        self.publications.is_empty() && self.discards.is_empty()
    }

    pub(crate) async fn run(
        self,
        store: RepoHandle,
        publish: impl Fn(Value) + Clone + Send + 'static,
    ) {
        let publications = futures_util::future::join_all(
            self.publications
                .into_iter()
                .map(|work| continue_publication(store.clone(), work, publish.clone())),
        );
        let discards = async {
            for task in self.discards {
                let _ = discard_recorded(store.clone(), task).await;
            }
        };
        let (outcomes, _) = tokio::join!(publications, discards);
        for error in outcomes.into_iter().filter_map(std::result::Result::err) {
            eprintln!("audio startup recovery: {}", error.message);
        }
    }
}

pub(crate) fn kick(app: AppHandle) {
    START.get_or_init(|| {
        tauri::async_runtime::spawn(async move {
            let Ok(store) = repository_handle(app.clone()).await else {
                return;
            };
            loop {
                WAKE.notified().await;
                loop {
                    let Ok((work, pending, snapshot)) = store.clone().run(|repo| {
                        let before = repo.state.revision;
                        let (work, pending) = repo.dispatch_audio()?;
                        let snapshot = (repo.state.revision != before).then(|| repo.snapshot());
                        Ok((work, pending, snapshot))
                    }).await
                    else {
                        break;
                    };
                    if let Some(snapshot) = snapshot {
                        let _ = app.emit_to("main", "plugin-update-state", snapshot);
                    }
                    for job in work {
                        let store = store.clone();
                        let app = app.clone();
                        tauri::async_runtime::spawn(run(store, job, move |snapshot| {
                            let _ = app.emit_to("main", "plugin-update-state", snapshot);
                        }));
                    }
                    if !pending {
                        break;
                    }
                    // A queued task can be waiting on a lyrics invocation in
                    // the same package, which does not signal this scheduler.
                    tokio::select! {
                        _ = WAKE.notified() => {},
                        _ = tokio::time::sleep(Duration::from_millis(250)) => {},
                    }
                }
            }
        });
    });
    WAKE.notify_one();
}

impl Repository {
    pub(crate) fn prepare_audio_startup_recovery(&mut self) -> Result<StartupRecovery> {
        if self.read_only {
            return Ok(StartupRecovery::default());
        }
        let publications = ledger::interrupted_publications(&self.db)?;
        let discards = ledger::interrupted_discards(&self.db)?;
        Ok(StartupRecovery {
            publications: publications
                .into_iter()
                .map(|task| self.track_publication(task, PublicationIntent::Recover))
                .collect(),
            discards,
        })
    }

    fn track_publication(&mut self, task: Task, intent: PublicationIntent) -> PublicationWork {
        let cancellation =
            self.audio_runs
                .track(&task.spec.id, task.spec.package_id.clone(), task.attempt);
        PublicationWork {
            task,
            cancellation,
            intent,
            #[cfg(test)]
            before_io: None,
        }
    }

    fn audio_source_status(&self, package: &str) -> Option<SourceStatus> {
        let entry = self.state.packages.iter().find(|entry| entry.id == package)?;
        Some(SourceStatus {
            epoch: entry.source_epoch,
            failures: entry.failures,
            last_error: entry.last_error.clone(),
        })
    }

    pub(super) fn dispatch_audio(&mut self) -> Result<(Vec<StartWork>, bool)> {
        if self.read_only || self.state.safe_mode {
            return Ok((Vec::new(), false));
        }
        if self.audio_runs.0.len() >= limits().download_workers {
            return Ok((Vec::new(), ledger::has_queued(&self.db)?));
        }
        let queued = ledger::queued_heads(&self.db)?;
        let mut work = Vec::new();
        for id in &queued {
            if self.audio_runs.0.len() >= limits().download_workers {
                break;
            }
            let task = ledger::task(&self.db, id)?;
            if self.sources.busy(&task.spec.package_id) {
                continue;
            }
            match self.prepare_audio_transfer(id) {
                Ok(prepared) => {
                    let source_status = self.audio_source_status(&task.spec.package_id)
                        .expect("transfer preparation verified the source");
                    let attempt = prepared.commit.attempt;
                    let cancellation = self.audio_runs.track(id, task.spec.package_id, attempt);
                    work.push(StartWork {
                        id: id.clone(),
                        attempt,
                        cancellation,
                        prepared,
                        source_status,
                        #[cfg(test)]
                        pause_after_chunk: None,
                    });
                }
                Err(error) if error.code == "BUSY" => {}
                Err(error) => {
                    let _ = ledger::pause_queued(&self.db, id, error.code);
                }
            }
        }
        Ok((work, ledger::has_queued(&self.db)?))
    }

    pub(crate) fn pause_audio(&mut self, id: &str) -> Result<Option<Stop>> {
        let task = ledger::task(&self.db, id)?;
        match task.state {
            State::Paused => return Ok(None),
            State::Stopping | State::Publishing => {}
            _ => ledger::pause(&self.db, id)?,
        }
        if let Some(run) = self.audio_runs.0.get(id) {
            Ok(Some(signal(run)))
        } else {
            if task.state == State::Stopping {
                ledger::finish_stop(&self.db, id, task.attempt)?;
            }
            Ok(None)
        }
    }

    pub(crate) fn continue_audio(&mut self, id: &str) -> Result<Option<PublicationWork>> {
        let task = ledger::task(&self.db, id)?;
        if self.audio_runs.0.contains_key(id) {
            return Err(worker_fault(Fault::Busy));
        }
        if matches!(
            (task.state, task.reason.as_deref()),
            (State::Paused, Some("PUBLICATION_PENDING"))
                | (State::Attention, Some("PUBLICATION_CONFLICT"))
        ) {
            // Local publication reuses the verified journal without invoking a source.
            let task = ledger::claim_publication(&self.db, id)?;
            return Ok(Some(self.track_publication(task, PublicationIntent::Publish)));
        }
        if task.state != State::Paused {
            return Err(cancelled());
        }
        if task.reason.as_deref() == Some("RESTART_REQUIRED") {
            return Err(fault(
                "RESTART_REQUIRED",
                "audio",
                "远端资源或下载目录已变化，需要重新确认下载",
            ));
        }
        if let Err(error) = task.spec.directory.checked() {
            if error.code == "RESTART_REQUIRED" {
                ledger::note_paused(&self.db, id, error.code)?;
            }
            return Err(error);
        }
        if let Err(error) = self.checked_audio_source(&task.spec) {
            if error.code == "INCOMPATIBLE" && error.field == "task" {
                ledger::note_paused(&self.db, id, error.code)?;
            }
            return Err(error);
        }
        if task.downloaded > 0
            && task.total != Some(task.downloaded)
            && !task.validator.as_ref().is_some_and(Validator::is_strong)
        {
            ledger::note_paused(&self.db, id, "RESTART_REQUIRED")?;
            return Err(fault(
                "RESTART_REQUIRED",
                "audio",
                "远端资源没有可验证的续传标识，需要重新确认下载",
            ));
        }
        ledger::continue_task(&self.db, id)?;
        Ok(None)
    }

    pub(crate) fn prepare_audio_discard(
        &mut self,
        id: &str,
        keep_files: bool,
    ) -> Result<Option<Task>> {
        if self.read_only {
            return Err(fault("INCOMPATIBLE", "task", "下载账本不可写入"));
        }
        if self.audio_runs.0.contains_key(id) {
            return Err(worker_fault(Fault::Busy));
        }
        if keep_files {
            ledger::forget_discard(&mut self.db, id)?;
            return Ok(None);
        }
        ledger::prepare_discard(&self.db, id)
    }

    pub(crate) fn finish_audio_discard(&mut self, id: &str, outcome: Result<()>) -> Result<()> {
        ledger::settle_discard(&mut self.db, id, outcome)
    }

    fn settle_audio(&mut self, id: &str, attempt: u64, reason: &'static str) -> Result<()> {
        if self
            .audio_runs
            .0
            .get(id)
            .is_none_or(|run| run.attempt != attempt)
        {
            return Ok(());
        }
        let result = (|| {
            let task = ledger::task(&self.db, id)?;
            match task.state {
                State::Stopping => ledger::finish_stop(&self.db, id, attempt),
                State::Preparing | State::Transferring => {
                    ledger::fail(&self.db, id, attempt, reason)
                }
                // An interrupted filesystem job can be retried from its journal.
                State::Publishing => ledger::settle_publication(&self.db, &task, PublicationOutcome::Pending),
                _ => Ok(()),
            }
        })();
        self.audio_runs.0.remove(id);
        result
    }

    fn accept_transfer(
        &mut self,
        id: &str,
        authority: &Authority,
        attempt: u64,
        validator: &Validator,
    ) -> Result<Task> {
        if !self.source_authority(authority, true) {
            return Err(cancelled());
        }
        let task = ledger::task(&self.db, id)?;
        if task.attempt != attempt {
            return Err(cancelled());
        }
        ledger::begin_transfer(&self.db, &task, validator)?;
        Ok(task)
    }
}

pub(crate) async fn continue_task(
    store: RepoHandle,
    id: String,
    publish: impl FnOnce(Value) + Send + 'static,
) -> Result<()> {
    let Some(work) = store
        .clone()
        .run(move |repo| repo.continue_audio(&id))
        .await?
    else {
        return Ok(());
    };
    continue_publication(store, work, publish).await
}

pub(super) async fn continue_publication(
    store: RepoHandle,
    work: PublicationWork,
    publish: impl FnOnce(Value) + Send + 'static,
) -> Result<()> {
    let id = work.task.spec.id.clone();
    let package = work.task.spec.package_id.clone();
    let attempt = work.task.attempt;
    let result = publish_recorded(
        &store,
        work.task,
        work.cancellation,
        work.intent,
        #[cfg(test)]
        work.before_io,
    )
    .await;
    let settled = store
        .run(move |repo| {
            let stopping = repo.package_stopping(&package);
            let result = repo.settle_audio(&id, attempt, "PUBLICATION_PENDING");
            if stopping && !repo.package_stopping(&package) {
                publish(repo.snapshot());
            }
            result
        })
        .await;
    WAKE.notify_one();
    settled?;
    result
}

pub(crate) async fn continue_batch(
    store: RepoHandle,
    ids: Vec<String>,
    publish: impl Fn(Value) + Clone + Send + 'static,
) -> Result<Value> {
    if ids.is_empty()
        || ids.len() > limits().download_batch
        || ids.iter().collect::<HashSet<_>>().len() != ids.len()
    {
        return Err(fault(
            "INVALID_REFERENCE",
            "tasks",
            "请选择有限且不重复的暂停任务",
        ));
    }
    let mut outcomes = Vec::with_capacity(ids.len());
    for id in ids {
        outcomes.push(
            match continue_task(store.clone(), id.clone(), publish.clone()).await {
                Ok(()) => json!({"id": id, "accepted": true}),
                Err(error) => json!({"id": id, "accepted": false, "error": error}),
            },
        );
    }
    Ok(json!(outcomes))
}

pub(crate) async fn discard(store: RepoHandle, id: String, keep_files: bool) -> Result<()> {
    let lookup = id.clone();
    let Some(task) = store
        .clone()
        .run(move |repo| repo.prepare_audio_discard(&lookup, keep_files))
        .await?
    else {
        return Ok(());
    };
    discard_recorded(store, task).await
}

async fn discard_recorded(store: RepoHandle, task: Task) -> Result<()> {
    let id = task.spec.id.clone();
    // File verification can hash a large prefix. Leave the repository
    // coordinator available while the persisted intent blocks this one task.
    let outcome = tauri::async_runtime::spawn_blocking(move || super::file::discard_partial(&task))
        .await
        .unwrap_or_else(|_| Err(fault("DISCARD_BLOCKED", "file", "临时文件清理中断")));
    store
        .run(move |repo| repo.finish_audio_discard(&id, outcome))
        .await
}

struct Plan {
    authority: Authority,
    task: Task,
    network: NetworkGrant,
    stream: StreamPlan,
}

async fn plan(
    store: RepoHandle,
    prepared: PrepareTransfer,
    cancellation: &mut watch::Receiver<bool>,
) -> Result<Plan> {
    let result = prepared.call.wait_cancellable(cancellation).await;
    let commit = prepared.commit;
    store
        .run(move |repo| {
            let authority = commit.authority.clone();
            let network = commit.network.clone();
            let task = ledger::task(&repo.db, &commit.task_id)?;
            let stream = repo.finish_audio_transfer(commit, result)?;
            Ok(Plan {
                authority,
                task,
                network,
                stream,
            })
        })
        .await
}

pub(super) async fn run(
    store: RepoHandle,
    job: StartWork,
    publish: impl FnOnce(Value) + Send + 'static,
) {
    let StartWork {
        id,
        attempt,
        mut cancellation,
        prepared,
        source_status,
        #[cfg(test)]
        pause_after_chunk,
    } = job;
    let package = prepared.commit.authority.package.clone();
    let result = execute(
        &store,
        &id,
        attempt,
        &mut cancellation,
        prepared,
        #[cfg(test)]
        pause_after_chunk.as_deref(),
    )
    .await;
    let reason = result.err().map_or("COMPLETE", |error| error.code);
    let _ = store.run(move |repo| {
        let stopping = repo.package_stopping(&package);
        let settled = repo.settle_audio(&id, attempt, reason);
        if repo.audio_source_status(&package).as_ref() != Some(&source_status)
            || (stopping && !repo.package_stopping(&package))
        {
            publish(repo.snapshot());
        }
        settled
    }).await;
    WAKE.notify_one();
}

async fn execute(
    store: &RepoHandle,
    id: &str,
    attempt: u64,
    cancellation: &mut watch::Receiver<bool>,
    mut prepared: PrepareTransfer,
    #[cfg(test)] pause_after_chunk: Option<&Notify>,
) -> Result<()> {
    loop {
        let plan = plan(store.clone(), prepared, cancellation).await?;
        match transfer(
            store,
            &plan,
            cancellation,
            #[cfg(test)]
            pause_after_chunk,
        )
        .await
        {
            Ok(()) => return Ok(()),
            Err(error)
                if matches!(error.code, "MEDIA_TEMPORARY" | "MEDIA_EXPIRED")
                    && !*cancellation.borrow() =>
            {
                let refresh = error.code == "MEDIA_EXPIRED";
                let id = id.to_owned();
                let budget_id = id.clone();
                let consumed = store
                    .clone()
                    .run(move |repo| {
                        let task = ledger::task(&repo.db, &budget_id)?;
                        if task.attempt != attempt {
                            return Err(cancelled());
                        }
                        if refresh {
                            ledger::consume_refresh(&repo.db, &task)
                        } else {
                            ledger::consume_retry(&repo.db, &task)
                        }
                    })
                    .await;
                if consumed.is_err() {
                    return Err(error);
                }
                if !refresh {
                    let seconds = if plan.task.retries == 0 { 1 } else { 3 };
                    wait_or_cancel(cancellation, Duration::from_secs(seconds)).await?;
                }
                let deadline = Instant::now() + Duration::from_secs(5);
                loop {
                    if *cancellation.borrow() {
                        return Err(cancelled());
                    }
                    let id = id.clone();
                    let result = store
                        .clone()
                        .run(move |repo| {
                            repo.launch_audio_plan(
                                &id,
                                if refresh {
                                    Operation::DownloadRefresh
                                } else {
                                    Operation::DownloadPrepare
                                },
                                false,
                            )
                        })
                        .await;
                    match result {
                        Ok(work) => {
                            prepared = work;
                            break;
                        }
                        Err(error) if error.code == "BUSY" && Instant::now() < deadline => {
                            wait_or_cancel(cancellation, Duration::from_millis(150)).await?;
                        }
                        Err(error) => return Err(error),
                    }
                }
            }
            Err(error) => return Err(error),
        }
    }
}

async fn wait_or_cancel(cancellation: &mut watch::Receiver<bool>, delay: Duration) -> Result<()> {
    if *cancellation.borrow_and_update() {
        return Err(cancelled());
    }
    tokio::select! {
        biased;
        _ = cancellation.changed() => Err(cancelled()),
        _ = tokio::time::sleep(delay) => Ok(()),
    }
}

#[cfg(test)]
#[tokio::test]
async fn transfer_retry_delay_is_interruptible() {
    let (stop, mut cancellation) = watch::channel(false);
    let wait = tokio::spawn(async move {
        wait_or_cancel(&mut cancellation, Duration::from_secs(5)).await
    });
    tokio::task::yield_now().await;
    stop.send_replace(true);
    let result = tokio::time::timeout(Duration::from_secs(1), wait).await.unwrap().unwrap();
    assert_eq!(result.unwrap_err().code, "CANCELLED");
}

fn media_error(error: Fault) -> ThemeFault {
    match error {
        Fault::SourceUnavailable | Fault::Timeout => {
            fault("MEDIA_TEMPORARY", "audio", "媒体传输暂时不可用")
        }
        _ => worker_fault(error),
    }
}

fn response_validator(response: &reqwest::Response, plan: &Plan) -> Result<Validator> {
    let status = response.status();
    if matches!(status.as_u16(), 401 | 403 | 404 | 410) {
        return Err(fault("MEDIA_EXPIRED", "audio", "媒体地址已失效"));
    }
    if status.is_server_error() {
        return Err(media_error(Fault::SourceUnavailable));
    }
    let headers = response.headers();
    let total = transfer_total(status, headers, response.content_length(), plan.task.downloaded)?;
    Ok(Validator {
        stream_key: plan.stream.stream_key.clone(),
        etag: observed_etag(headers),
        resource: media_resource_id(response.url()),
        total,
    })
}

fn transfer_total(
    status: StatusCode,
    headers: &header::HeaderMap,
    length: Option<u64>,
    offset: u64,
) -> Result<u64> {
    let invalid = || fault("RESTART_REQUIRED", "audio", "媒体响应与续传范围不符");
    if offset == 0 {
        if status != StatusCode::OK {
            return Err(invalid());
        }
        return length.ok_or_else(|| fault("INVALID_RESULT", "audio", "媒体未提供可验证的长度"));
    }
    if status != StatusCode::PARTIAL_CONTENT {
        return Err(invalid());
    }
    let (start, end, total) = single_header(headers, header::CONTENT_RANGE)
        .and_then(parse_range)
        .ok_or_else(invalid)?;
    if start != offset || end.checked_add(1) != Some(total) || length != Some(total - offset) {
        return Err(invalid());
    }
    Ok(total)
}

fn observed_etag(headers: &header::HeaderMap) -> String {
    single_header(headers, header::ETAG)
        .filter(|value| value.len() <= 256)
        .unwrap_or("")
        .to_owned()
}

fn single_header(headers: &header::HeaderMap, name: header::HeaderName) -> Option<&str> {
    let values = headers.get_all(name);
    let mut values = values.iter();
    let value = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(value)
}

fn parse_range(input: &str) -> Option<(u64, u64, u64)> {
    let (range, total) = input.strip_prefix("bytes ")?.split_once('/')?;
    let (start, end) = range.split_once('-')?;
    let decimal = |part: &str| {
        if !part.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        part.parse::<u64>().ok()
    };
    let (start, end, total) = (decimal(start)?, decimal(end)?, decimal(total)?);
    (start <= end && end < total).then_some((start, end, total))
}

#[cfg(test)]
#[test]
fn resume_rejects_ambiguous_or_inconsistent_response_headers() {
    let mut headers = header::HeaderMap::new();
    headers.insert(header::CONTENT_RANGE, header::HeaderValue::from_static("bytes 4-9/10"));
    headers.insert(header::ETAG, header::HeaderValue::from_static("\"original\""));
    let resume = |headers: &header::HeaderMap, length| {
        transfer_total(StatusCode::PARTIAL_CONTENT, headers, length, 4)
    };
    assert_eq!(resume(&headers, Some(6)).unwrap(), 10);
    assert_eq!(observed_etag(&headers), "\"original\"");
    assert_eq!(resume(&headers, None).unwrap_err().code, "RESTART_REQUIRED");
    assert_eq!(resume(&headers, Some(5)).unwrap_err().code, "RESTART_REQUIRED");
    assert_eq!(
        transfer_total(StatusCode::OK, &headers, Some(10), 4).unwrap_err().code,
        "RESTART_REQUIRED",
    );

    headers.append(header::CONTENT_RANGE, header::HeaderValue::from_static("bytes 4-9/12"));
    headers.append(header::ETAG, header::HeaderValue::from_static("\"other\""));
    assert_eq!(resume(&headers, Some(6)).unwrap_err().code, "RESTART_REQUIRED");
    assert!(observed_etag(&headers).is_empty());

    headers.insert(header::CONTENT_RANGE, header::HeaderValue::from_static("bytes +4-9/10"));
    assert_eq!(resume(&headers, Some(6)).unwrap_err().code, "RESTART_REQUIRED");
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| fault("RUNTIME_FAILED", "audio", "音频文件操作失败"))?
}

async fn transfer(
    store: &RepoHandle,
    plan: &Plan,
    cancellation: &mut watch::Receiver<bool>,
    #[cfg(test)] pause_after_chunk: Option<&Notify>,
) -> Result<()> {
    if plan.task.downloaded > 0 && plan.task.total == Some(plan.task.downloaded) {
        if !plan
            .task
            .validator
            .as_ref()
            .is_some_and(|validator| validator.stream_key == plan.stream.stream_key)
        {
            return Err(fault("RESTART_REQUIRED", "audio", "来源已更换媒体流"));
        }
        let id = plan.task.spec.id.clone();
        let authority = plan.authority.clone();
        let attempt = plan.task.attempt;
        let task = store
            .clone()
            .run(move |repo| {
                if !repo.source_authority(&authority, true) {
                    return Err(cancelled());
                }
                let current = ledger::task(&repo.db, &id)?;
                if current.attempt != attempt {
                    return Err(cancelled());
                }
                ledger::accept_complete_checkpoint(&repo.db, &current)?;
                Ok(current)
            })
            .await?;
        if *cancellation.borrow() {
            return Err(cancelled());
        }
        let writer = blocking(move || Writer::open(&task, task.downloaded)).await?;
        return finalize(store, plan, writer, cancellation).await;
    }
    let resume = if plan.task.downloaded > 0 {
        let previous = plan
            .task
            .validator
            .as_ref()
            .filter(|validator| validator.is_strong())
            .ok_or_else(|| fault("RESTART_REQUIRED", "audio", "远端资源没有可验证的续传标识"))?;
        if previous.stream_key != plan.stream.stream_key {
            return Err(fault("RESTART_REQUIRED", "audio", "来源已更换媒体流"));
        }
        Some(MediaResume {
            offset: plan.task.downloaded,
            etag: &previous.etag,
            resource: &previous.resource,
        })
    } else {
        None
    };
    let response = tokio::select! {
        biased;
        _ = cancellation.changed() => return Err(cancelled()),
        result = plan.network.media(&plan.stream.url, resume) => result,
    };
    let mut response = match response {
        Err(Fault::PermissionDenied) => {
            let authority = plan.authority.clone();
            return store
                .clone()
                .run(move |repo| repo.record_source_result(&authority, Err(Fault::PermissionDenied)))
                .await;
        }
        result => result.map_err(media_error)?,
    };
    let validator = response_validator(&response, plan)?;
    let total = validator.total;
    let id = plan.task.spec.id.clone();
    let task_id = id.clone();
    let attempt = plan.task.attempt;
    let authority = plan.authority.clone();
    let task = store
        .clone()
        .run(move |repo| repo.accept_transfer(&task_id, &authority, attempt, &validator))
        .await?;
    if *cancellation.borrow() {
        return Err(cancelled());
    }
    let mut writer = blocking(move || Writer::open(&task, total)).await?;
    writer = checkpoint(store, &id, attempt, writer).await?;
    let mut saved = writer.bytes;
    loop {
        let chunk = tokio::select! {
            biased;
            _ = cancellation.changed() => {
                checkpoint(store, &id, attempt, writer).await?;
                return Err(cancelled());
            },
            result = response.chunk() => result,
        };
        let chunk = match chunk {
            Ok(Some(chunk)) => chunk,
            Ok(None) => break,
            Err(_) => {
                checkpoint(store, &id, attempt, writer).await?;
                return Err(media_error(Fault::SourceUnavailable));
            }
        };
        if chunk.len() as u64 > total.saturating_sub(writer.bytes) {
            return Err(fault("INVALID_RESULT", "audio", "媒体响应超出声明长度"));
        }
        #[cfg(test)]
        if let Some(gate) = pause_after_chunk {
            let prefix = chunk.slice(..chunk.len().min(1024));
            let writer = blocking(move || {
                writer.write(&prefix)?;
                Ok(writer)
            })
            .await?;
            let writer = checkpoint(store, &id, attempt, writer).await?;
            gate.notify_one();
            let _ = cancellation.changed().await;
            drop(writer);
            return Err(cancelled());
        }
        writer = blocking(move || {
            writer.write(&chunk)?;
            Ok(writer)
        })
        .await?;
        if writer.bytes - saved >= CHECKPOINT_BYTES {
            writer = checkpoint(store, &id, attempt, writer).await?;
            saved = writer.bytes;
        }
    }
    drop(response);
    if writer.bytes != total {
        checkpoint(store, &id, attempt, writer).await?;
        return Err(media_error(Fault::SourceUnavailable));
    }
    writer = checkpoint(store, &id, attempt, writer).await?;
    finalize(store, plan, writer, cancellation).await
}

async fn finalize(
    store: &RepoHandle,
    plan: &Plan,
    writer: Writer,
    cancellation: &watch::Receiver<bool>,
) -> Result<()> {
    let id = plan.task.spec.id.clone();
    let attempt = plan.task.attempt;
    let format = plan.stream.format;
    let publication = blocking(move || writer.finish(format)).await?;
    let authority = plan.authority.clone();
    let task_id = id.clone();
    let current = store
        .clone()
        .run(move |repo| {
            if !repo.source_authority(&authority, true) {
                return Err(cancelled());
            }
            let task = ledger::task(&repo.db, &task_id)?;
            if task.attempt != attempt {
                return Err(cancelled());
            }
            ledger::prepare_publication(&repo.db, &task, &publication)?;
            ledger::task(&repo.db, &task_id)
        })
        .await?;
    publish_recorded(
        store,
        current,
        cancellation.clone(),
        PublicationIntent::Publish,
        #[cfg(test)]
        None,
    ).await
}

async fn publish_recorded(
    store: &RepoHandle,
    current: Task,
    cancellation: watch::Receiver<bool>,
    intent: PublicationIntent,
    #[cfg(test)] before_io: Option<Box<dyn FnOnce() + Send>>,
) -> Result<()> {
    let (current, outcome, result) = blocking(move || {
        #[cfg(test)]
        if let Some(before_io) = before_io {
            before_io();
        }
        let stopped = || *cancellation.borrow();
        let result = if intent == PublicationIntent::Publish {
            ledger::publish_file(&current, stopped)
                .and_then(|(part, output)| ledger::finish_published_file(&current, &part, &output))
        } else {
            Ok(())
        };
        let outcome = if intent == PublicationIntent::Publish && result.is_ok() {
            PublicationOutcome::Complete
        } else if stopped() {
            PublicationOutcome::Pending
        } else {
            let inspected = ledger::inspect_publication(&current, stopped);
            if stopped() && inspected != PublicationOutcome::Complete {
                PublicationOutcome::Pending
            } else {
                inspected
            }
        };
        Ok((current, outcome, result))
    })
    .await?;
    store
        .clone()
        .run(move |repo| ledger::settle_publication(&repo.db, &current, outcome))
        .await?;
    if outcome == PublicationOutcome::Complete {
        Ok(())
    } else {
        result
    }
}

async fn checkpoint(store: &RepoHandle, id: &str, attempt: u64, writer: Writer) -> Result<Writer> {
    let (writer, partial) = blocking(move || {
        let partial = writer.checkpoint()?;
        Ok((writer, partial))
    })
    .await?;
    let bytes = writer.bytes;
    let id = id.to_owned();
    store
        .clone()
        .run(move |repo| ledger::checkpoint_bytes(&repo.db, &id, attempt, bytes, Some(&partial)))
        .await?;
    Ok(writer)
}
