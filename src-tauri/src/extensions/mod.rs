pub mod authority;
#[cfg(any(test, all(debug_assertions, feature = "theme-tools")))]
mod playback_authority;
pub mod package;
#[cfg(test)]
mod tests;

pub mod repository;
pub mod commands;
pub mod coexistence;

#[cfg(feature = "theme-tools")]
pub mod test_hooks;

#[cfg(all(feature = "plugin-sdk", any(target_os = "macos", target_os = "windows")))]
pub mod sdk;

mod plugin;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum DownloadMode {
    Legacy,
    Plugin,
    Unavailable,
}

#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PluginCapabilities {
    pub updates: bool,
    pub audio_sources: bool,
    pub download_mode: DownloadMode,
}

impl PluginCapabilities {
    const fn new(desktop: bool, updates: bool, audio: bool) -> Self {
        Self {
            updates: desktop && updates,
            audio_sources: desktop && audio,
            download_mode: match (desktop, audio) {
                (false, _) => DownloadMode::Unavailable,
                (true, true) => DownloadMode::Plugin,
                (true, false) => DownloadMode::Legacy,
            },
        }
    }
}

pub(crate) const CAPABILITIES: PluginCapabilities = PluginCapabilities::new(
    cfg!(any(target_os = "macos", target_os = "windows")),
    cfg!(any(debug_assertions, feature = "plugin-updates")),
    cfg!(any(debug_assertions, feature = "plugin-audio")),
);

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod worker;
