#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod webview_runtime;

fn main() {
    #[cfg(nm_audio_extensions)]
    if let Some(status) = nano_audio_runtime::run_worker() {
        std::process::exit(status);
    }
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if let Some(status) = nanomusic_lib::extensions::worker::run_from_args() {
        std::process::exit(status);
    }
    #[cfg(windows)]
    nanomusic_lib::automation::run_stdio();
    #[cfg(windows)]
    webview_runtime::prepare();
    nanomusic_lib::run();
}
