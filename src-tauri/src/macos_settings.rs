use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
extern "C" {
    fn nanomusic_select_native_text() -> bool;
}
pub fn select_all(app: &AppHandle) {
    // Menu callbacks run on the AppKit main thread.
    if unsafe { nanomusic_select_native_text() } {
        return;
    }
    for window in app.webview_windows().values() {
        if window.is_focused().unwrap_or(false) {
            let _ = app.emit_to(window.label(), "nanomusic://menu-control", "select-all");
            break;
        }
    }
}
pub struct SettingsLanguage(pub Mutex<String>);
pub fn title(language: &str) -> &'static str {
    if language == "en" {
        "NanoMusic — Settings"
    } else {
        "NanoMusic — 设置"
    }
}
pub fn show(app: &AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window is unavailable".to_string())?;
    if window.is_minimized().unwrap_or(false) {
        window.unminimize().map_err(|error| error.to_string())?;
    }
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())?;
    app.emit_to("main", "nanomusic://menu-control", "settings")
        .map_err(|error| error.to_string())
}
#[tauri::command]
pub async fn open_macos_settings(app: AppHandle) -> Result<(), String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = send.send(show(&handle));
    })
    .map_err(|error| error.to_string())?;
    receive.await.map_err(|error| error.to_string())?
}
