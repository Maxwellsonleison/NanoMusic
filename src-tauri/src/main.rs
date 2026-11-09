#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if let Some(status) = nanomusic_lib::extensions::worker::run_from_args() {
        std::process::exit(status);
    }
    nanomusic_lib::run();
}
