use serde::{Deserialize, Serialize};
use std::{ffi::{c_char, c_void, CStr}, sync::{Mutex, OnceLock}};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualSystemState {
    visible: bool,
    reduce_motion: bool,
    low_power: bool,
    scale_factor: f64,
}
impl Default for VisualSystemState {
    fn default() -> Self { Self { visible: true, reduce_motion: false, low_power: false, scale_factor: 1.0 } }
}
static APP: OnceLock<AppHandle> = OnceLock::new();
static STATE: Mutex<VisualSystemState> = Mutex::new(VisualSystemState { visible: true, reduce_motion: false, low_power: false, scale_factor: 1.0 });
extern "C" {
    fn nanomusic_visual_register(window: *mut c_void, callback: extern "C" fn(*const c_char));
}
extern "C" fn receive_state(json: *const c_char) {
    let _ = std::panic::catch_unwind(|| {
        if json.is_null() { return; }
        let text = unsafe { CStr::from_ptr(json) }.to_string_lossy();
        if let Ok(next) = serde_json::from_str::<VisualSystemState>(&text) {
            if let Ok(mut state) = STATE.lock() { *state = next.clone(); }
            if let Some(app) = APP.get() { let _ = app.emit_to("main", "nanomusic://visual-system-state", next); }
        }
    });
}
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let _ = APP.set(app.clone());
    if let Some(window) = app.get_webview_window("main") {
        // setup executes on the application main thread; retain no ownership of NSWindow.
        unsafe { nanomusic_visual_register(window.ns_window()?, receive_state); }
    }
    Ok(())
}
#[tauri::command]
pub fn macos_visual_system_state() -> VisualSystemState {
    STATE.lock().map(|state| state.clone()).unwrap_or_default()
}
