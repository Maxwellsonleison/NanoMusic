use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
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
    if let Some(window) = app.get_webview_window("mac-settings") {
        if window.is_minimized().unwrap_or(false) {
            window.unminimize().map_err(|error| error.to_string())?;
        }
        window.show().map_err(|error| error.to_string())?;
        return window.set_focus().map_err(|error| error.to_string());
    }
    let state = app.state::<SettingsLanguage>();
    let language = state.0.lock().map_err(|error| error.to_string())?;
    WebviewWindowBuilder::new(
        app,
        "mac-settings",
        WebviewUrl::App("index.html?window=settings".into()),
    )
    .title(title(&language))
    .inner_size(900.0, 740.0)
    .min_inner_size(780.0, 600.0)
    .decorations(true)
    .resizable(true)
    .center()
    .theme(Some(tauri::Theme::Dark))
    .build()
    .map_err(|error| error.to_string())?;
    Ok(())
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
