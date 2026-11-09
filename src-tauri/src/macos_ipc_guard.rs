//! Private WKWebView adapter; unavailable guards disable web visuals, never the player.
use std::sync::atomic::{AtomicBool, Ordering};
static AVAILABLE: AtomicBool = AtomicBool::new(false);
extern "C" {
    fn nanomusic_install_ipc_frame_guard() -> bool;
}
pub fn install() {
    let available = unsafe { nanomusic_install_ipc_frame_guard() };
    AVAILABLE.store(available, Ordering::SeqCst);
    if !available {
        eprintln!("[NanoMusic IPC guard] unavailable; web visuals are disabled");
    }
}
pub fn available() -> bool {
    AVAILABLE.load(Ordering::SeqCst)
}
