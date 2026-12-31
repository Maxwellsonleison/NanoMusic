//! Only the trusted main webview may manage packages. Legacy visual frames and
//! the Mac settings webview have no ACL for this command.
use super::{
    package::{fault, Result},
    repository::Repository,
};
use serde::Deserialize;
use serde_json::Value;
use std::{
    path::Path,
    sync::{Arc, Mutex, OnceLock},
};
use tauri::{AppHandle, Emitter, Manager, Webview};
static REPOSITORY: OnceLock<Mutex<Option<RepoHandle>>> = OnceLock::new();
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Discard {
        ticket: String,
    },
    SourceEnable {
        revision: u64,
        id: String,
        digest: String,
        domains: Vec<String>,
        #[serde(default, rename = "mediaDelivery")]
        media_delivery: Vec<super::plugin::MediaDelivery>,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    PluginUpdate {
        #[serde(rename = "reviewId")]
        review_id: String,
        revision: u64,
        id: String,
        digest: String,
        domains: Vec<String>,
        #[serde(default, rename = "mediaDelivery")]
        media_delivery: Vec<super::plugin::MediaDelivery>,
        #[serde(default, rename = "settingsOverrides")]
        settings_overrides: serde_json::Map<String, Value>,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    PluginUpdateSettings {
        revision: u64,
        id: String,
        digest: String,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    PluginSettings {
        revision: u64,
        id: String,
        digest: String,
        settings: Value,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    PluginDiscardUpdate {
        revision: u64,
        id: String,
        digest: String,
    },
    SourceSearch {
        query: String,
        package: String,
        source: String,
        path: String,
        artist: String,
        title: String,
        album: String,
    },
    SourceFetch {
        query: String,
        candidate: String,
    },
    SourceApply {
        query: String,
        preview: String,
    },
    SourceCancel {
        query: String,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    AudioResolve {
        query: String,
        package: String,
        source: String,
        input: String,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    AudioNext {
        query: String,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    AudioRecover {
        id: String,
        query: String,
        input: String,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    AudioCancel {
        query: String,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    AudioDefaultDirectory,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    AudioPickDirectory {
        #[serde(default)]
        english: bool,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    AudioOpenDirectory {
        path: String,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    AudioPropose {
        query: String,
        selections: Vec<super::repository::audio::Selection>,
        #[serde(default)]
        english: bool,
        #[serde(default)]
        directory: Option<String>,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    AudioDismissReview {
        proof: String,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    AudioConfirm {
        #[serde(rename = "operationId")]
        operation_id: String,
        proof: String,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    AudioTasks {
        #[serde(default)]
        offset: u32,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    AudioClearCompleted {
        #[serde(default)]
        id: Option<String>,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    AudioPause {
        id: String,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    AudioDiscard {
        id: String,
        #[serde(default, rename = "keepFiles")]
        keep_files: bool,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    AudioContinue {
        id: String,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    AudioContinueBatch {
        ids: Vec<String>,
    },
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    AudioImport {
        id: String,
        #[serde(rename = "operationId")]
        operation_id: String,
    },
    Capabilities,
    Snapshot,
    // Refresh authority after a source call without starting unrelated update workers.
    SourceSnapshot,
    RevealStorage,
    InterfaceImage {
        id: String,
        digest: String,
        #[serde(rename = "themeId")]
        theme_id: Option<String>,
    },
    Inspect {
        path: String,
    },
    InspectBundled { digest: String },
    Install {
        revision: u64,
        ticket: String,
    },
    Toggle {
        revision: u64,
        id: String,
        enabled: bool,
    },
    Remove {
        revision: u64,
        id: String,
        #[serde(rename = "keepSettings", default)]
        keep_settings: bool,
    },
    Select {
        revision: u64,
        desired: Value,
    },
    Safe {
        revision: u64,
        enabled: bool,
    },
}
#[derive(Clone)]
pub(crate) struct RepoHandle {
    repository: Arc<Mutex<Repository>>,
    inspection: Arc<Mutex<()>>,
}

impl RepoHandle {
    pub(crate) fn new(repo: Repository) -> Self {
        Self { repository: Arc::new(Mutex::new(repo)), inspection: Arc::default() }
    }

    pub(in crate::extensions) fn with<T>(&self, work: impl FnOnce(&mut Repository) -> Result<T>) -> Result<T> {
        let mut repo = self.repository.lock().map_err(|_| {
            fault(
                "STORAGE_FAILED",
                "repository",
                "repository lock unavailable",
            )
        })?;
        work(&mut repo)
    }

    // Keep at most one large archive in flight. No repository lock during
    // filesystem access, decompression, hashing or image and script validation.
    pub(in crate::extensions) fn inspect(
        &self,
        read: impl FnOnce() -> Result<super::package::InspectedPackage>,
    ) -> Result<Value> {
        let _permit = self.inspection.try_lock()
            .map_err(|_| fault("BUSY", "package", "another import is in progress"))?;
        let revision = self.with(Repository::begin_inspection)?;
        let package = read()?;
        self.with(move |repo| repo.finish_inspection(revision, package))
    }

    pub(crate) async fn run<T: Send + 'static>(
        self,
        work: impl FnOnce(&mut Repository) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        tauri::async_runtime::spawn_blocking(move || self.with(work))
            .await
            .map_err(|_| fault("RUNTIME_FAILED", "repository", "repository worker failed"))?
    }
}

fn handle(app: &AppHandle) -> Result<RepoHandle> {
    let mut guard = REPOSITORY
        .get_or_init(|| Mutex::new(None))
        .lock()
        .map_err(|_| {
            fault(
                "STORAGE_FAILED",
                "repository",
                "repository lock unavailable",
            )
        })?;
    if guard.is_none() {
        let root = app.path().app_data_dir().map_err(|_| {
            fault(
                "STORAGE_FAILED",
                "repository",
                "application data unavailable",
            )
        })?;
        #[allow(unused_mut)]
        let mut repository = Repository::open_for_app(&root.join("extensions/state.sqlite"))?;
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        let recovery = repository.prepare_audio_startup_recovery()?;
        let store = RepoHandle::new(repository);
        *guard = Some(store.clone());
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        if !recovery.is_empty() {
            let app = app.clone();
            tauri::async_runtime::spawn(recovery.run(store, move |snapshot| {
                let _ = app.emit_to("main", "plugin-update-state", snapshot);
            }));
        }
    }
    Ok(guard.as_ref().unwrap().clone())
}

pub(crate) async fn repository_handle(app: AppHandle) -> Result<RepoHandle> {
    tauri::async_runtime::spawn_blocking(move || handle(&app))
        .await
        .map_err(|_| fault("RUNTIME_FAILED", "repository", "repository worker failed"))?
}
#[tauri::command]
pub async fn theme_repository(app: AppHandle, webview: Webview, request: Request) -> Result<Value> {
    if webview.label() != "main" {
        return Err(fault(
            "PERMISSION_DENIED",
            "caller",
            "trusted main window required",
        ));
    }
    dispatch(app, request).await
}

pub(crate) async fn repository<T: Send + 'static>(
    app: AppHandle,
    work: impl FnOnce(&AppHandle, &mut Repository) -> Result<T> + Send + 'static,
) -> Result<T> {
    repository_write(app, |_| false, work).await
}

async fn repository_write<T: Send + 'static>(
    app: AppHandle,
    large: impl FnOnce(&Repository) -> bool + Send + 'static,
    work: impl FnOnce(&AppHandle, &mut Repository) -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(move || {
        let (result, snapshot) = handle(&app)?.with_checkpoint(large, |repo| {
            let before = repo.state.revision;
            let result = work(&app, repo);
            let snapshot = (repo.state.revision != before
                && matches!(&result, Err(error) if error.code == "INTEGRITY_ERROR"))
                .then(|| repo.snapshot());
            Ok((result, snapshot))
        })?;
        if let Some(snapshot) = snapshot {
            let _ = app.emit_to("main", "plugin-update-state", snapshot);
        }
        result
    })
        .await
        .map_err(|_| fault("RUNTIME_FAILED", "repository", "repository worker failed"))?
}

async fn dispatch(app: AppHandle, request: Request) -> Result<Value> {
    match request {
        // The built-in downloader must not depend on opening the plugin store.
        Request::Capabilities => Ok(serde_json::json!(super::CAPABILITIES)),
        Request::Install { revision, ticket } => {
            let key = ticket.clone();
            repository_write(app, move |repo| repo.large_install(&key),
                move |_, repo| repo.install(revision, &ticket)).await
        }
        request @ (Request::Inspect { .. } | Request::InspectBundled { .. }) => {
            tauri::async_runtime::spawn_blocking(move || {
                let store = handle(&app)?;
                let response = store.inspect(|| match request {
                    Request::Inspect { path } => Repository::read_import(Path::new(&path)),
                    Request::InspectBundled { digest } => Repository::read_bundled(&digest),
                    _ => unreachable!(),
                })?;
                let expiry = store.with(|repo| Ok(response["ticket"].as_str()
                    .and_then(|ticket| repo.arm_stage_expiry(ticket))))?;
                if let Some(expiry) = expiry {
                    tauri::async_runtime::spawn(async move {
                        if let Some(ticket) = expiry.wait().await {
                            let expired = store.run(move |repo| {
                                Ok(repo.expire_stage(&ticket).then_some(ticket))
                            }).await;
                            if let Ok(Some(ticket)) = expired {
                                let _ = app.emit_to("main", "plugin-stage-expired", ticket);
                            }
                        }
                    });
                }
                Ok(response)
            }).await.map_err(|_| fault("RUNTIME_FAILED", "package", "import worker failed"))?
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::PluginUpdateSettings { revision, id, digest } => {
            tauri::async_runtime::spawn_blocking(move || {
                serde_json::to_value(handle(&app)?.preview_update(revision, &id, &digest)?)
                    .map_err(|_| fault("RUNTIME_FAILED", "settings", "could not display settings preview"))
            }).await.map_err(|_| fault("RUNTIME_FAILED", "update", "upgrade review failed"))?
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::PluginUpdate { revision, id, digest, review_id, domains, media_delivery, settings_overrides } => {
            let repo = repository_handle(app.clone()).await?;
            // Finish or recover a committed maintenance intent even if the UI
            // disappears while waiting for this request.
            tauri::async_runtime::spawn(async move {
                let store = repo.clone();
                let (stop, snapshot) = tauri::async_runtime::spawn_blocking(move || {
                    store.start_update(revision, &id, &digest, &review_id, domains, media_delivery, settings_overrides)
                }).await.map_err(|_| fault("RUNTIME_FAILED", "update", "upgrade review failed"))??;
                let _ = app.emit_to("main", "plugin-update-state", snapshot);
                let result = run_plugin_update(repo.clone(), stop).await;
                if let Ok(snapshot) = repo.run(|repo| Ok(repo.snapshot())).await {
                    let _ = app.emit_to("main", "plugin-update-state", snapshot);
                }
                result
            }).await.map_err(|_| fault("RUNTIME_FAILED", "update", "update worker failed"))?
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::Snapshot => {
            snapshot_with_update_recovery(repository_handle(app.clone()).await?, move |snapshot| {
                let _ = app.emit_to("main", "plugin-update-state", snapshot);
            }).await
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::SourceEnable {
            revision,
            id,
            digest,
            domains,
            media_delivery,
        } => {
            let (call, commit, snapshot) = repository(app.clone(), move |_, repo| {
                let (call, commit) = repo.prepare_source_enable(
                    revision, &id, &digest, domains, media_delivery,
                )?.split();
                Ok((call, commit, repo.snapshot()))
            }).await?;
            // Publish the new authority before waiting. Other packages can
            // now be disabled against the correct revision during readiness.
            let _ = app.emit_to("main", "plugin-update-state", snapshot);
            let result = call.wait().await;
            repository(app, move |_, repo| {
                repo.finish_source_enable(commit, result)
            })
            .await
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::SourceSearch {
            query,
            package,
            source,
            path,
            artist,
            title,
            album,
        } => {
            let (call, commit, expiry) = repository(app.clone(), move |app, repo| {
                let db = crate::library::database(app)
                    .map_err(|message| fault("STORAGE_FAILED", "library", message))?;
                let target = crate::library::plugin_lyrics::Target::capture(&db, path)
                    .map_err(|message| fault("INVALID_REFERENCE", "track", message))?;
                Ok(repo
                    .prepare_lyric_search(query, package, source, target, [artist, title, album])?
                    .split())
            })
            .await?;
            schedule_query_expiry(app.clone(), expiry);
            let result = call.wait().await;
            repository(app, move |_, repo| repo.finish_lyric_search(commit, result)).await
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::SourceFetch { query, candidate } => {
            let (call, commit) = repository(app.clone(), move |_, repo| {
                Ok(repo.prepare_lyric_fetch(&query, &candidate)?.split())
            })
            .await?;
            let result = call.wait().await;
            repository(app, move |_, repo| repo.finish_lyric_fetch(commit, result)).await
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::SourceApply { query, preview } => {
            repository(app, move |app, repo| {
                let db = crate::library::database(app)
                    .map_err(|message| fault("STORAGE_FAILED", "library", message))?;
                repo.apply_lyric_preview(&query, &preview, db)
            })
            .await
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::SourceCancel { query } => {
            if let Some(stop) = repository(app, move |_, repo| Ok(repo.cancel_lyric_query(query))).await? {
                stop.wait().await.map_err(super::repository::sources::worker_fault)?;
            }
            Ok(Value::Null)
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::Toggle {
            revision,
            id,
            enabled: false,
        } => {
            let package = id.clone();
            let (snapshot, stops, audio) = repository_write(app.clone(), move |repo| repo.large_queue(Some(&package)), move |_, repo| {
                repo.toggle(revision, &id, false)?;
                let stops = repo.source_stop(&id).into_iter().collect();
                let audio = repo.audio_runs.stop_package(Some(&id));
                Ok((repo.snapshot(), stops, audio))
            }).await?;
            publish_plugin_stop(app, snapshot, stops, audio).await
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::Safe { revision, enabled } => {
            if !enabled {
                let repo = repository_handle(app.clone()).await?;
                repo.clone().run(move |repo| repo.safe(revision, false)).await?;
                return snapshot_with_update_recovery(repo, move |snapshot| {
                    let _ = app.emit_to("main", "plugin-update-state", snapshot);
                }).await;
            }
            let (snapshot, stops, audio) = repository_write(app.clone(), |repo| repo.large_queue(None), move |_, repo| {
                repo.safe(revision, true)?;
                let stops = repo.source_stop_all();
                let audio = repo.audio_runs.stop_package(None);
                Ok((repo.snapshot(), stops, audio))
            })
            .await?;
            publish_plugin_stop(app, snapshot, stops, audio).await
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::AudioResolve {
            query,
            package,
            source,
            input,
        } => {
            let resolve = repository(app.clone(), move |_, repo| {
                repo.prepare_audio_resolve(query, package, source, input)
            })
            .await?;
            finish_audio_query(app, resolve).await
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::AudioNext { query } => {
            let resolve =
                repository(app.clone(), move |_, repo| repo.prepare_audio_next(&query)).await?;
            finish_audio_query(app, resolve).await
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::AudioRecover { id, query, input } => {
            let resolve = repository(app.clone(), move |_, repo| repo.prepare_audio_recovery(&id, query, input)).await?;
            finish_audio_query(app, resolve).await
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::AudioCancel { query } => {
            if let Some(stop) = repository(app, move |_, repo| Ok(repo.cancel_audio_query(&query))).await? {
                stop.wait().await.map_err(super::repository::sources::worker_fault)?;
            }
            Ok(Value::Null)
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::AudioDefaultDirectory => {
            let base = app
                .path()
                .download_dir()
                .or_else(|_| app.path().audio_dir())
                .map_err(|_| fault("STORAGE_FAILED", "target", "无法获取默认下载目录"))?;
            let dir = base.join("NanoMusic");
            std::fs::create_dir_all(&dir)
                .map_err(|_| fault("STORAGE_FAILED", "target", "无法创建默认下载目录"))?;
            Ok(serde_json::json!({ "directory": dir.to_string_lossy() }))
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::AudioPickDirectory { english } => {
            use tauri_plugin_dialog::DialogExt;
            let (sender, selected) = tokio::sync::oneshot::channel();
            let title = if english { "Choose Audio Download Folder" } else { "选择音频下载目录" };
            app.dialog().file().set_title(title).pick_folder(move |path| {
                let _ = sender.send(path);
            });
            let Some(picked) = selected.await.ok().flatten() else {
                return Ok(Value::Null);
            };
            let path = picked
                .into_path()
                .map_err(|_| fault("INVALID_REFERENCE", "target", "请选择本地下载目录"))?;
            Ok(serde_json::json!({ "directory": path.to_string_lossy() }))
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::AudioOpenDirectory { path } => {
            let dir = std::path::PathBuf::from(path.trim());
            if !dir.is_dir() {
                return Err(fault("INVALID_REFERENCE", "target", "下载目录不存在"));
            }
            #[cfg(target_os = "macos")]
            std::process::Command::new("open")
                .arg(&dir)
                .spawn()
                .map_err(|error| fault("RUNTIME_FAILED", "target", error.to_string()))?;
            #[cfg(target_os = "windows")]
            std::process::Command::new("explorer")
                .arg(&dir)
                .spawn()
                .map_err(|error| fault("RUNTIME_FAILED", "target", error.to_string()))?;
            Ok(serde_json::json!({ "opened": true }))
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::AudioPropose { query, selections, english, directory } => {
            if super::CAPABILITIES.download_mode != super::DownloadMode::Plugin {
                return Err(fault(
                    "INCOMPATIBLE",
                    "audio",
                    "audio task creation is still a development preview",
                ));
            }
            let path = if let Some(raw) = directory.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
                let candidate = std::path::PathBuf::from(raw);
                if !candidate.exists() {
                    let _ = std::fs::create_dir_all(&candidate);
                }
                candidate
            } else {
                use tauri_plugin_dialog::DialogExt;
                let (sender, selected) = tokio::sync::oneshot::channel();
                let title = if english { "Choose Audio Download Folder" } else { "选择音频下载目录" };
                app.dialog().file().set_title(title).pick_folder(move |path| {
                    let _ = sender.send(path);
                });
                selected
                    .await
                    .ok()
                    .flatten()
                    .ok_or_else(|| fault("CANCELLED", "target", "未选择下载目录"))?
                    .into_path()
                    .map_err(|_| fault("INVALID_REFERENCE", "target", "请选择本地下载目录"))?
            };
            repository(app, move |_, repo| {
                repo.propose_audio_batch(&query, selections, &path)
            })
            .await
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::AudioDismissReview { proof } => {
            repository(app, move |_, repo| repo.dismiss_audio_review(&proof)).await
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::AudioConfirm {
            operation_id,
            proof,
        } => {
            if super::CAPABILITIES.download_mode != super::DownloadMode::Plugin {
                return Err(fault(
                    "INCOMPATIBLE",
                    "audio",
                    "audio task creation is still a development preview",
                ));
            }
            let result = repository(app.clone(), move |_, repo| {
                repo.confirm_audio_batch(&operation_id, &proof)
            })
            .await?;
            super::repository::audio::driver::kick(app);
            Ok(result)
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::AudioPause { id } => {
            if let Some(stop) = repository(app, move |_, repo| repo.pause_audio(&id)).await? {
                stop.wait().await?;
            }
            Ok(Value::Null)
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::AudioDiscard { id, keep_files } => {
            let repo = repository_handle(app).await?;
            tauri::async_runtime::spawn(super::repository::audio::driver::discard(repo, id, keep_files))
                .await
                .map_err(|_| fault("RUNTIME_FAILED", "task", "清理进程中断"))??;
            Ok(Value::Null)
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::AudioContinue { id } => {
            let repo = repository_handle(app.clone()).await?;
            let notifications = app.clone();
            tauri::async_runtime::spawn(super::repository::audio::driver::continue_task(repo, id, move |snapshot| {
                let _ = notifications.emit_to("main", "plugin-update-state", snapshot);
            }))
                .await
                .map_err(|_| fault("RUNTIME_FAILED", "task", "恢复任务中断"))??;
            super::repository::audio::driver::kick(app);
            Ok(Value::Null)
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::AudioContinueBatch { ids } => {
            let repo = repository_handle(app.clone()).await?;
            let notifications = app.clone();
            let result = tauri::async_runtime::spawn(super::repository::audio::driver::continue_batch(repo, ids, move |snapshot| {
                let _ = notifications.emit_to("main", "plugin-update-state", snapshot);
            }))
                .await
                .map_err(|_| fault("RUNTIME_FAILED", "task", "恢复任务中断"))??;
            super::repository::audio::driver::kick(app);
            Ok(result)
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::AudioTasks { offset } => {
            repository(app, move |_, repo| repo.audio_tasks(offset)).await
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::AudioClearCompleted { id } => {
            repository(app, move |_, repo| repo.clear_completed_audio(id.as_deref())).await
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Request::AudioImport { id, operation_id } => {
            if operation_id.len() != 36
                || !operation_id
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() || b == b'-')
            {
                return Err(fault("INVALID_REFERENCE", "operation", "入库操作标识无效"));
            }
            tauri::async_runtime::spawn_blocking(move || {
                let imported = crate::library::import_downloaded_audio(&app, &id, &operation_id, || {
                    let (path, publication) = handle(&app)?.with(|repo| repo.audio_import_target(&id))?;
                    super::repository::audio::verify_import(&path, &publication)
                })?;
                Ok(Value::String(imported))
            })
            .await
            .map_err(|_| fault("RUNTIME_FAILED", "library", "入库操作失败"))?
        }
        request => repository(app, move |_, repo| request.execute(repo)).await,
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn schedule_query_expiry(app: AppHandle, expiry: super::repository::sources::QueryExpiry) {
    tauri::async_runtime::spawn(async move {
        if let Some(expiry) = expiry.wait().await {
            if let Ok(Some(query)) = repository(app.clone(), move |_, repo| Ok(expiry.expire(repo))).await {
                let _ = app.emit_to("main", "plugin-query-expired", query);
            }
        }
    });
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
async fn finish_audio_query(
    app: AppHandle,
    resolve: super::repository::audio::Resolve,
) -> Result<Value> {
    if let Some(expiry) = resolve.expiry {
        schedule_query_expiry(app.clone(), expiry);
    }
    let result = resolve.call.wait().await;
    repository(app, move |_, repo| repo.finish_audio_resolve(resolve.commit, result)).await
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
async fn publish_plugin_stop(
    app: AppHandle,
    snapshot: Value,
    workers: Vec<super::worker::WorkerStop>,
    audio: Vec<super::repository::audio::driver::Stop>,
) -> Result<Value> {
    if workers.is_empty() && audio.is_empty() {
        return Ok(snapshot);
    }
    let _ = app.emit_to("main", "plugin-update-state", snapshot);
    let (workers, audio) = tokio::join!(
        futures_util::future::try_join_all(workers.into_iter().map(|stop| stop.wait())),
        futures_util::future::try_join_all(audio.into_iter().map(|stop| stop.wait())),
    );
    let snapshot = repository(app.clone(), |_, repo| Ok(repo.snapshot())).await?;
    let _ = app.emit_to("main", "plugin-update-state", &snapshot);
    workers.map_err(super::repository::sources::worker_fault)?;
    audio?;
    Ok(snapshot)
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(super) async fn snapshot_with_update_recovery(
    repo: RepoHandle,
    notify: impl Fn(Value) + Send + 'static,
) -> Result<Value> {
    let (snapshot, pending) = repo.clone().run(|repo| {
        let snapshot = repo.refresh_snapshot()?;
        Ok((snapshot, repo.pending_update_recovery()))
    }).await?;
    // The journal keeps these packages fenced. A snapshot read never waits
    // for a worker, and each finished recovery publishes an ordered snapshot.
    if !pending.is_empty() {
        tauri::async_runtime::spawn(async move {
            for token in pending {
                // A failed recovery stays fenced by the journal for explicit retry.
                if let Err(error) = recover_update(repo.clone(), token).await {
                    eprintln!("Plugin recovery deferred ({})", error.code);
                }
                if let Ok(snapshot) = repo.clone().run(|repo| Ok(repo.snapshot())).await {
                    notify(snapshot);
                }
            }
        });
    }
    Ok(snapshot)
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
async fn run_plugin_update(
    repo: RepoHandle,
    stop: super::repository::updates::Stop,
) -> Result<Value> {
    let token = stop.token.clone();
    let result: Result<Value> = async {
        stop.wait().await?;
        let checking = token.clone();
        let worker = repo.clone().run(move |repo| {
            repo.prepare_update_configuration(&checking)?;
            repo.check_update_candidate(&checking)
        }).await?;
        let readiness = match worker {
            Some(worker) => worker.wait().await,
            None => Ok(Value::Null),
        };
        let committing = token.clone();
        repo.clone().run(move |repo| repo.commit_update(&committing, readiness)).await?;
        let publishing = token.clone();
        repo.clone().run(move |repo| {
            repo.publish_update(&publishing)?;
            repo.finish_published_update(&publishing)?;
            Ok(repo.snapshot())
        }).await
    }.await;
    if let Err(error) = &result {
        let message = error.message.clone();
        let aborting = token.clone();
        repo.clone().run(move |repo| repo.abort_update(&aborting, &message)).await?;
        recover_update(repo, token).await?;
    }
    result
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
async fn recover_update(repo: RepoHandle, token: super::repository::updates::Token) -> Result<()> {
    let starting = token.clone();
    let recovery = match repo.clone().run(move |repo| repo.start_update_recovery(&starting)).await {
        Ok(recovery) => recovery,
        Err(error) if matches!(error.code, "BUSY" | "CANCELLED") => return Ok(()),
        Err(error) => return Err(error),
    };
    if let Some(recovery) = recovery {
        let result = recovery.call.wait().await;
        repo.run(move |repo| {
            match repo.finish_update_recovery(&token, recovery.epoch, result) {
                Err(error) if error.code == "CANCELLED" => Ok(()),
                result => result,
            }
        }).await?;
    }
    Ok(())
}

pub fn shutdown() {
    if let Some(lock) = REPOSITORY.get() {
        if let Ok(guard) = lock.lock() {
            if let Some(r) = guard.as_ref() {
                let _ = r.with(Repository::shutdown);
            }
        }
    }
}

impl Request {
    pub fn execute(self, r: &mut Repository) -> Result<Value> {
        match self {
            Request::Discard { ticket } => {
                r.discard(&ticket);
                Ok(Value::Null)
            }
            Request::SourceEnable { .. }
            | Request::SourceSearch { .. }
            | Request::SourceFetch { .. }
            | Request::SourceApply { .. }
            | Request::SourceCancel { .. } => Err(fault(
                "INCOMPATIBLE",
                "source",
                "source operation requires the desktop host",
            )),
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            Request::PluginUpdate { .. } => Err(fault(
                "INCOMPATIBLE", "update", "update operation requires the desktop host",
            )),
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            Request::PluginDiscardUpdate { revision, id, digest } => {
                r.discard_update(revision, &id, &digest)
            }
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            Request::PluginSettings { revision, id, digest, settings } => {
                r.configure_source(revision, &id, &digest, settings)
            }
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            Request::PluginUpdateSettings { revision, id, digest } => {
                serde_json::to_value(r.preview_update_settings(revision, &id, &digest)?)
                    .map_err(|_| fault("RUNTIME_FAILED", "settings", "could not display settings preview"))
            }
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            Request::AudioDefaultDirectory
            | Request::AudioPickDirectory { .. }
            | Request::AudioOpenDirectory { .. }
            | Request::AudioResolve { .. }
            | Request::AudioNext { .. }
            | Request::AudioRecover { .. }
            | Request::AudioCancel { .. }
            | Request::AudioPropose { .. }
            | Request::AudioDismissReview { .. }
            | Request::AudioConfirm { .. }
            | Request::AudioTasks { .. }
            | Request::AudioClearCompleted { .. }
            | Request::AudioPause { .. }
            | Request::AudioDiscard { .. }
            | Request::AudioContinue { .. }
            | Request::AudioContinueBatch { .. }
            | Request::AudioImport { .. } => Err(fault(
                "INCOMPATIBLE",
                "audio",
                "audio operation requires the desktop host",
            )),
            Request::Capabilities => Ok(serde_json::json!(super::CAPABILITIES)),
            Request::Snapshot | Request::SourceSnapshot => r.refresh_snapshot(),
            Request::RevealStorage => {
                let dir = r.storage_dir().ok_or_else(|| {
                    fault("STORAGE_FAILED", "repository", "extension storage path unavailable")
                })?;
                std::fs::create_dir_all(dir)
                    .map_err(|error| fault("STORAGE_FAILED", "repository", error.to_string()))?;
                #[cfg(target_os = "macos")]
                std::process::Command::new("open")
                    .arg(dir)
                    .spawn()
                    .map_err(|error| fault("RUNTIME_FAILED", "repository", error.to_string()))?;
                #[cfg(target_os = "windows")]
                std::process::Command::new("explorer")
                    .arg(dir)
                    .spawn()
                    .map_err(|error| fault("RUNTIME_FAILED", "repository", error.to_string()))?;
                #[cfg(target_os = "linux")]
                std::process::Command::new("xdg-open")
                    .arg(dir)
                    .spawn()
                    .map_err(|error| fault("RUNTIME_FAILED", "repository", error.to_string()))?;
                #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
                return Err(fault("INCOMPATIBLE", "repository", "opening storage directory requires desktop"));
                Ok(serde_json::json!({ "opened": true, "path": dir.to_string_lossy() }))
            }
            Request::InterfaceImage {
                id,
                digest,
                theme_id,
            } => r.interface_image(&id, &digest, theme_id.as_deref()),
            Request::Inspect { path } => r.inspect_import(Path::new(&path)),
            Request::InspectBundled { digest } => r.inspect_bundled(&digest),
            Request::Install { revision, ticket } => r.install(revision, &ticket),
            Request::Toggle {
                revision,
                id,
                enabled,
            } => r.toggle(revision, &id, enabled),
            Request::Remove {
                revision,
                id,
                keep_settings,
            } => r.remove_with_settings(revision, &id, keep_settings),
            Request::Select { revision, desired } => r.select(revision, desired),
            Request::Safe { revision, enabled } => r.safe(revision, enabled),
        }
    }
}
