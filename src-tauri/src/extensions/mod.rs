pub mod authority;
pub mod package;
#[cfg(test)]
mod tests;

pub mod repository;
pub mod commands;
pub mod coexistence;

#[cfg(feature = "theme-tools")]
pub mod test_hooks;

#[cfg(all(feature = "theme-tools", any(target_os = "macos", target_os = "windows")))]
pub mod sdk;

mod plugin;

pub(crate) const fn plugin_media_and_updates_available() -> bool {
    cfg!(all(
        any(target_os = "macos", target_os = "windows"),
        any(debug_assertions, feature = "plugin-release-candidate")
    ))
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod worker;
