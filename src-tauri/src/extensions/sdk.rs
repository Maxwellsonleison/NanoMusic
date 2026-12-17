//! Developer-only readiness checks using the product worker protocol.
use super::{
    package::{fault, InspectedPackage, Result},
    repository::sources::worker_fault,
    worker::{Fault, Invocation, Operation, Sources, WorkerPool},
};
use serde_json::Value;

/// Offline comparison only. Do not print configuration values or start a worker.
pub fn check_plugin_upgrade(
    current: &InspectedPackage,
    candidate: &InspectedPackage,
    settings: Option<Value>,
) -> Result<Value> {
    let missing = || fault("INVALID_PACKAGE", "manifest", "expected a plugin package");
    let old = current.report.plugin.as_ref().ok_or_else(missing)?;
    let next = candidate.report.plugin.as_ref().ok_or_else(missing)?;
    let values = settings.unwrap_or_else(|| old.settings.defaults());
    let preview = next.preview_upgrade(old, old.settings.version.into(), &values)?;
    Ok(serde_json::json!({
        "fromVersion": old.version,
        "conflicts": preview.conflicts,
        "removed": preview.removed,
    }))
}

pub async fn check_plugin_ready(package: &InspectedPackage, settings: Option<Value>) -> Result<()> {
    let manifest = package
        .report
        .plugin
        .as_ref()
        .ok_or_else(|| fault("INVALID_PACKAGE", "manifest", "expected a plugin package"))?;
    if !manifest.has_executable() {
        if settings.is_some() {
            return Err(fault(
                "INVALID_PACKAGE",
                "settings",
                "expected an executable source",
            ));
        }
        return Ok(());
    }
    let settings = settings.unwrap_or_else(|| manifest.settings.defaults());
    manifest
        .settings
        .validate_values(u64::from(manifest.settings.version), &settings)?;
    let script = manifest
        .entry
        .as_ref()
        .and_then(|entry| package.content.get(entry))
        .cloned()
        .ok_or_else(|| fault("INVALID_PACKAGE", "entry", "missing source script"))?;
    let pool = WorkerPool::new().map_err(|_| {
        fault(
            "RUNTIME_FAILED",
            "entry",
            "could not locate the worker executable",
        )
    })?;
    pool.invoke(Invocation {
        package_id: manifest.id.clone(),
        package_epoch: 1,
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
    .await
    .map_err(|error| {
        let code = worker_fault(error).code;
        let message = if error == Fault::Execution {
            "check the source syntax, required handlers and whether activate returns true with these settings".into()
        } else {
            format!("source readiness check failed: {error:?}")
        };
        fault(code, "entry", message)
    })?;
    Ok(())
}
