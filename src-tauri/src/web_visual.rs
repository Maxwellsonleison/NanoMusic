//! Legacy web visuals keep their files and IDs; a live, main-window-owned session now gates reads.
use crate::{extensions::authority::nonce, library::database};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Webview};
struct Session {
    resource: String,
    root: PathBuf,
    expires: Instant,
}
static SESSIONS: OnceLock<Mutex<HashMap<String, Session>>> = OnceLock::new();
fn sessions() -> &'static Mutex<HashMap<String, Session>> {
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}
fn main_only(webview: &Webview) -> Result<(), String> {
    if webview.label() == "main" {
        Ok(())
    } else {
        Err("PERMISSION_DENIED: main window required".into())
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebVisualSession {
    token: String,
    url: String,
}
#[tauri::command]
pub fn open_web_visual_session(
    app: AppHandle,
    webview: Webview,
    resource_id: String,
) -> Result<WebVisualSession, String> {
    main_only(&webview)?;
    #[cfg(target_os = "macos")]
    if !crate::macos_ipc_guard::available() {
        return Err("CAPABILITY_UNAVAILABLE: native web frame guard unavailable".into());
    }
    let connection = database(&app)?;
    let (directory, entry): (String, String) = connection
        .query_row(
            "SELECT project_directory, entry_file FROM visual_resources WHERE id=?1 AND kind='web'",
            [&resource_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|_| "RESOURCE_MISSING: unknown web visual")?;
    let root = fs::canonicalize(directory).map_err(|_| "RESOURCE_MISSING: web visual directory")?;
    let relative =
        crate::visuals::safe_relative_path(&entry).ok_or("INVALID_REFERENCE: web entry")?;
    if !root
        .join(relative)
        .canonicalize()
        .is_ok_and(|p| p.starts_with(&root) && p.is_file())
    {
        return Err("INVALID_REFERENCE: entry outside visual".into());
    }
    let token = nonce().map_err(|e| e.message)?;
    let mut values = sessions()
        .lock()
        .map_err(|_| "RUNTIME_FAILED: session lock")?;
    values.retain(|_, s| s.expires > Instant::now());
    if values.len() >= 8 {
        return Err("RESOURCE_LIMIT: web session count".into());
    }
    values.insert(
        token.clone(),
        Session {
            resource: resource_id.clone(),
            root,
            expires: Instant::now() + Duration::from_secs(90),
        },
    );
    let url = crate::visuals::web_url(&format!("{token}/{resource_id}"), &entry);
    Ok(WebVisualSession { token, url })
}
#[tauri::command]
pub fn renew_web_visual_session(webview: Webview, token: String) -> Result<(), String> {
    main_only(&webview)?;
    let mut values = sessions().lock().map_err(|_| "RUNTIME_FAILED")?;
    let session = values
        .get_mut(&token)
        .filter(|s| s.expires > Instant::now())
        .ok_or("PERMISSION_DENIED: expired session")?;
    session.expires = Instant::now() + Duration::from_secs(90);
    Ok(())
}
#[tauri::command]
pub fn close_web_visual_session(webview: Webview, token: String) -> Result<(), String> {
    main_only(&webview)?;
    sessions()
        .lock()
        .map_err(|_| "RUNTIME_FAILED")?
        .remove(&token);
    Ok(())
}
pub fn resolve(token: &str, resource: &str) -> Result<PathBuf, ()> {
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(());
    }
    let values = sessions().lock().map_err(|_| ())?;
    values
        .get(token)
        .filter(|s| s.resource == resource && s.expires > Instant::now())
        .map(|s| s.root.clone())
        .ok_or(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sessions_bind_resource_and_expire() {
        let token = nonce().unwrap();
        sessions().lock().unwrap().insert(
            token.clone(),
            Session {
                resource: "own".into(),
                root: "/owned".into(),
                expires: Instant::now() + Duration::from_secs(1),
            },
        );
        assert!(resolve("known-id", "own").is_err());
        assert!(resolve(&token, "other").is_err());
        assert_eq!(resolve(&token, "own").unwrap(), PathBuf::from("/owned"));
        sessions().lock().unwrap().get_mut(&token).unwrap().expires = Instant::now();
        assert!(resolve(&token, "own").is_err());
        sessions().lock().unwrap().remove(&token);
        assert!(resolve(&token, "own").is_err());
    }
}
