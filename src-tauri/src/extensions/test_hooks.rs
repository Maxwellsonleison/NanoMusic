//! Explicit theme-tools-only observer; never registered by the application.
//! The developer CLI may park at deterministic transaction checkpoints so an
//! external test process can kill it. There is no environment or IPC backdoor
//! in product repository code.
use std::sync::OnceLock;
static OBSERVER: OnceLock<fn(&str)> = OnceLock::new();
pub fn register(observer: fn(&str)) {
    let _ = OBSERVER.set(observer);
}
pub fn checkpoint(phase: &str) {
    if let Some(observer) = OBSERVER.get() {
        observer(phase);
    }
}
