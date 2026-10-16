//! Only the trusted main webview may manage packages. Legacy visual frames and
//! the Mac settings webview have no ACL for this command or access to instance IDs.
use super::{
    package::{fault, Result},
    repository::Repository,
};
use serde::Deserialize;
use serde_json::Value;
use std::{
    path::Path,
    sync::{Mutex, OnceLock},
};
use tauri::{AppHandle, Manager, Webview};
static REPOSITORY: OnceLock<Mutex<Option<Repository>>> = OnceLock::new();
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Preset {
        revision: u64,
        id: String,
        digest: String,
        settings: Value,
        desired: Value,
    },
    Healthy {
        revision: u64,
        instance: String,
    },
    Discard {
        ticket: String,
    },
    Snapshot,
    Inspect {
        path: String,
    },
    Install {
        revision: u64,
        ticket: String,
    },
    Configure {
        revision: u64,
        id: String,
        digest: String,
        grants: Vec<String>,
        settings: Value,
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
    Begin {
        revision: u64,
        id: String,
        digest: String,
        trial: bool,
    },
    Finish {
        revision: u64,
        instance: String,
        success: bool,
        error: String,
    },
    Asset {
        instance: String,
        path: String,
    },
    Read {
        instance: String,
        handle: String,
        offset: usize,
        length: usize,
    },
    Close {
        instance: String,
    },
    ReleaseAsset {
        instance: String,
        handle: String,
    },
    Effective {
        revision: u64,
        value: Value,
    },
}
fn with_repository<T>(app: &AppHandle, f: impl FnOnce(&mut Repository) -> Result<T>) -> Result<T> {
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
        *guard = Some(Repository::open(&root.join("extensions/state.sqlite"))?);
    }
    f(guard.as_mut().unwrap())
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
    tauri::async_runtime::spawn_blocking(move || with_repository(&app, |r| request.execute(r)))
        .await
        .map_err(|_| fault("RUNTIME_FAILED", "repository", "worker failed"))?
}
pub fn shutdown() {
    if let Some(lock) = REPOSITORY.get() {
        if let Ok(mut guard) = lock.lock() {
            if let Some(r) = guard.as_mut() {
                let _ = r.shutdown();
            }
        }
    }
}

impl Request {
    pub fn execute(self, r: &mut Repository) -> Result<Value> {
        match self {
            Request::Preset {
                revision,
                id,
                digest,
                settings,
                desired,
            } => {
                super::coexistence::selection(&desired,Some(&id))?;
                r.preset(revision, &id, &digest, settings, desired)
            },
            Request::Healthy { revision, instance } => r.healthy(revision, &instance),
            Request::Discard { ticket } => {
                r.discard(&ticket);
                Ok(Value::Null)
            }
            Request::Snapshot => Ok(r.snapshot()),
            Request::Inspect { path } => r.inspect(Path::new(&path)),
            Request::Install { revision, ticket } => r.install(revision, &ticket),
            Request::Configure {
                revision,
                id,
                digest,
                grants,
                settings,
            } => r.configure(revision, &id, &digest, grants, settings),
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
            Request::Select { revision, desired } => {
                super::coexistence::selection(&desired,None)?;
                r.select(revision, desired)
            },
            Request::Safe { revision, enabled } => r.safe(revision, enabled),
            Request::Begin {
                revision,
                id,
                digest,
                trial,
            } => r.begin_coexistent(revision, &id, &digest, trial),
            Request::Finish {
                revision,
                instance,
                success,
                error,
            } => r.finish(revision, &instance, success, &error),
            Request::Asset { instance, path } => r.asset(&instance, &path),
            Request::Read {
                instance,
                handle,
                offset,
                length,
            } => r.read(&instance, &handle, offset, length),
            Request::ReleaseAsset { instance, handle } => r.release_asset(&instance, &handle),
            Request::Close { instance } => {
                r.close(&instance)?;
                Ok(r.snapshot())
            }
            Request::Effective { revision, value } => r.effective(revision, value),
        }
    }
}
