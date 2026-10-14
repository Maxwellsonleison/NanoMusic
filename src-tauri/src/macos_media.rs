//! Public MediaPlayer bridge. Compiled and linked only on macOS.
use serde::{Deserialize, Serialize};
use std::{
    ffi::{CStr, CString},
    os::raw::c_char,
    sync::OnceLock,
};
use tauri::{AppHandle, Emitter};

static MEDIA_APP: OnceLock<AppHandle> = OnceLock::new();
extern "C" {
    fn nanomusic_media_register(callback: extern "C" fn(*const c_char, f64));
    fn nanomusic_media_update(json: *const c_char);
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MediaCommand {
    action: String,
    position: f64,
}
extern "C" fn remote_command(action: *const c_char, position: f64) {
    if action.is_null() {
        return;
    }
    // The Objective-C bridge passes static UTF-8 action names. Never unwind
    // through a system framework callback.
    let _ = std::panic::catch_unwind(|| {
        let action = unsafe { CStr::from_ptr(action) }
            .to_string_lossy()
            .into_owned();
        if let Some(app) = MEDIA_APP.get() {
            let _ = app.emit_to(
                "main",
                "nanomusic://media-command",
                MediaCommand { action, position },
            );
        }
    });
}
pub fn setup(app: &AppHandle) {
    let _ = MEDIA_APP.set(app.clone());
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlayingState {
    has_audio: bool,
    playing: bool,
    title: String,
    artist: String,
    album: String,
    duration: f64,
    position: f64,
    cover_path: Option<String>,
    video: bool,
    can_previous: bool,
    can_next: bool,
    queue_index: usize,
    queue_count: usize,
}
impl NowPlayingState {
    fn sanitize(&mut self) {
        self.duration = if self.duration.is_finite() {
            self.duration.max(0.0)
        } else {
            0.0
        };
        self.position = if self.position.is_finite() {
            self.position.max(0.0).min(self.duration)
        } else {
            0.0
        };
        self.queue_index = self.queue_index.min(self.queue_count.saturating_sub(1));
    }
}
#[tauri::command]
pub async fn update_macos_now_playing(
    app: AppHandle,
    mut state: NowPlayingState,
) -> Result<(), String> {
    state.sanitize();
    let json = CString::new(serde_json::to_string(&state).map_err(|error| error.to_string())?)
        .map_err(|error| error.to_string())?;
    app.run_on_main_thread(move || unsafe {
        // Only legacy WebKit without Media Session needs a native session.
        // Eager registration creates a second, competing Control Center entry
        // beside WKWebView's media process, even when it has no track metadata.
        nanomusic_media_register(remote_command);
        nanomusic_media_update(json.as_ptr());
    })
    .map_err(|error| error.to_string())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn invalid_and_out_of_bounds_position_is_safe_for_the_system_timeline() {
        let mut state = NowPlayingState {
            has_audio: true,
            playing: true,
            title: "音乐".into(),
            artist: "Artist".into(),
            album: String::new(),
            duration: 90.0,
            position: 200.0,
            cover_path: None,
            video: false,
            can_previous: false,
            can_next: false,
            queue_index: 5,
            queue_count: 1,
        };
        state.sanitize();
        assert_eq!(state.position, 90.0);
        assert_eq!(state.queue_index, 0);
        state.duration = f64::NAN;
        state.position = f64::INFINITY;
        state.sanitize();
        assert_eq!(state.duration, 0.0);
        assert_eq!(state.position, 0.0);
        assert!(serde_json::to_string(&state).is_ok());
    }
}
