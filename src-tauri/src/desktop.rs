use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPlatform {
    platform: String,
    version: String,
    major: u32,
    minor: u32,
    build: u32,
    revision: u32,
    is_windows: bool,
    tray_supported: bool,
}

#[tauri::command]
pub fn desktop_platform() -> DesktopPlatform {
    #[cfg(target_os = "windows")]
    {
        let version = windows_version::OsVersion::current();
        let revision = windows_version::revision();
        let product = if windows_version::is_server() {
            "Windows Server"
        } else if version.major == 10 && version.build >= 22_000 {
            "Windows 11"
        } else if version.major == 10 {
            "Windows 10"
        } else {
            "Windows"
        };
        return DesktopPlatform {
            platform: "windows".into(),
            version: format!(
                "{product} {}.{}.{}.{}",
                version.major, version.minor, version.build, revision
            ),
            major: version.major,
            minor: version.minor,
            build: version.build,
            revision,
            is_windows: true,
            tray_supported: true,
        };
    }

    #[cfg(target_os = "macos")]
    {
        let version = std::process::Command::new("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output()
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
            .unwrap_or_default();
        let mut components = version
            .split('.')
            .map(|part| part.parse::<u32>().unwrap_or(0));
        return DesktopPlatform {
            platform: "macos".into(),
            version: format!("macOS {version}").trim().to_string(),
            major: components.next().unwrap_or(0),
            minor: components.next().unwrap_or(0),
            build: components.next().unwrap_or(0),
            revision: 0,
            is_windows: false,
            tray_supported: false,
        };
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    DesktopPlatform {
        platform: std::env::consts::OS.into(),
        version: std::env::consts::OS.into(),
        major: 0,
        minor: 0,
        build: 0,
        revision: 0,
        is_windows: false,
        tray_supported: false,
    }
}

#[cfg(target_os = "windows")]
pub fn setup_windows_desktop(app: &tauri::App, window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use tauri::menu::MenuBuilder;
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    use tauri::{Emitter, Manager, WindowEvent};

    fn show_main_window(app: &tauri::AppHandle) {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }

    let platform = desktop_platform();
    let menu = MenuBuilder::new(app)
        .text("show", "打开 NanoMusic")
        .separator()
        .text("toggle-play", "播放 / 暂停")
        .text("previous", "上一首")
        .text("next", "下一首")
        .separator()
        .text("quit", "退出 NanoMusic")
        .build()?;

    let icon = app.default_window_icon().cloned();
    let mut tray = TrayIconBuilder::with_id("nanomusic-main")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip(format!("NanoMusic · {}", platform.version))
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main_window(app),
            "toggle-play" | "previous" | "next" => {
                let _ = app.emit("nanomusic://tray-control", event.id().as_ref());
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
            | TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => show_main_window(tray.app_handle()),
            _ => {}
        });
    if let Some(icon) = icon {
        tray = tray.icon(icon);
    }
    tray.build(app)?;

    let window_to_hide = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let _ = window_to_hide.hide();
        }
        WindowEvent::Resized(_) if window_to_hide.is_minimized().unwrap_or(false) => {
            let _ = window_to_hide.hide();
        }
        _ => {}
    });

    Ok(())
}

#[cfg(all(desktop, not(target_os = "windows")))]
pub fn setup_windows_desktop(
    _app: &tauri::App,
    _window: &tauri::WebviewWindow,
) -> tauri::Result<()> {
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn show_macos_main_window(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(window) = app.get_webview_window("main") {
        let minimized = window.is_minimized().unwrap_or(false);
        let visible = window.is_visible().unwrap_or(false);
        // A command issued inside the current window already has focus.
        // Only bring hidden or minimized windows back to the foreground.
        if visible && !minimized {
            return;
        }
        if minimized {
            let _ = window.unminimize();
        }
        if !visible {
            let _ = window.show();
        }
        let _ = window.set_focus();
    }
}

#[cfg(target_os = "macos")]
#[derive(Clone, Copy, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct MacPlaybackMenuState {
    has_audio: bool,
    can_previous: bool,
    can_next: bool,
}

#[cfg(target_os = "macos")]
fn update_macos_playback_menu(app: &tauri::AppHandle, state: MacPlaybackMenuState) {
    if let Some(menu) = app.menu() {
        for (id, enabled) in [
            ("toggle-play", state.has_audio),
            ("previous", state.can_previous),
            ("next", state.can_next),
        ] {
            if let Some(item) = menu
                .get("playback")
                .and_then(|item| item.as_submenu().and_then(|submenu| submenu.get(id)))
            {
                if let Some(item) = item.as_menuitem() {
                    let _ = item.set_enabled(enabled);
                }
            }
        }
    }
}

#[cfg(target_os = "macos")]
fn set_macos_menu(app: &tauri::AppHandle, language: &str) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
    let text = |zh, en| if language == "en" { en } else { zh };
    let settings = MenuItem::with_id(
        app,
        "settings",
        text("设置…", "Settings…"),
        true,
        Some("Cmd+,"),
    )?;
    let check_updates = MenuItem::with_id(
        app,
        "check-updates",
        text("检查更新…", "Check for Updates…"),
        true,
        None::<&str>,
    )?;
    let open = MenuItem::with_id(
        app,
        "open-audio",
        text("打开音频文件…", "Open Audio File…"),
        true,
        Some("Cmd+O"),
    )?;
    let import_files = MenuItem::with_id(
        app,
        "import-files",
        text("添加音乐文件…", "Add Music Files…"),
        true,
        Some("Cmd+Alt+O"),
    )?;
    let import = MenuItem::with_id(
        app,
        "import-music",
        text("添加音乐文件夹…", "Add Music Folder…"),
        true,
        Some("Cmd+Shift+O"),
    )?;
    let search = MenuItem::with_id(
        app,
        "search",
        text("搜索音乐", "Search Music"),
        true,
        Some("Cmd+F"),
    )?;
    let show = MenuItem::with_id(
        app,
        "show",
        text("显示 NanoMusic", "Show NanoMusic"),
        true,
        None::<&str>,
    )?;
    let play = MenuItem::with_id(
        app,
        "toggle-play",
        text("播放 / 暂停", "Play / Pause"),
        false,
        Some("Cmd+Shift+P"),
    )?;
    let previous = MenuItem::with_id(
        app,
        "previous",
        text("上一首", "Previous Track"),
        false,
        Some("Cmd+Left"),
    )?;
    let next = MenuItem::with_id(
        app,
        "next",
        text("下一首", "Next Track"),
        false,
        Some("Cmd+Right"),
    )?;
    let app_menu = Submenu::with_items(
        app,
        "NanoMusic",
        true,
        &[
            &PredefinedMenuItem::about(app, Some(text("关于 NanoMusic", "About NanoMusic")), None)?,
            &check_updates,
            &PredefinedMenuItem::separator(app)?,
            &settings,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, Some(text("服务", "Services")))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some(text("隐藏 NanoMusic", "Hide NanoMusic")))?,
            &PredefinedMenuItem::hide_others(app, Some(text("隐藏其他", "Hide Others")))?,
            &PredefinedMenuItem::show_all(app, Some(text("显示全部", "Show All")))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, Some(text("退出 NanoMusic", "Quit NanoMusic")))?,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        text("文件", "File"),
        true,
        &[
            &open,
            &import_files,
            &import,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, Some(text("关闭窗口", "Close Window")))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        text("编辑", "Edit"),
        true,
        &[
            &PredefinedMenuItem::undo(app, Some(text("撤销", "Undo")))?,
            &PredefinedMenuItem::redo(app, Some(text("重做", "Redo")))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some(text("剪切", "Cut")))?,
            &PredefinedMenuItem::copy(app, Some(text("拷贝", "Copy")))?,
            &PredefinedMenuItem::paste(app, Some(text("粘贴", "Paste")))?,
            &MenuItem::with_id(
                app,
                "select-all",
                text("全选", "Select All"),
                true,
                Some("Cmd+A"),
            )?,
            &PredefinedMenuItem::separator(app)?,
            &search,
        ],
    )?;
    let playback = Submenu::with_id_and_items(
        app,
        "playback",
        text("播放", "Playback"),
        true,
        &[&play, &previous, &next],
    )?;
    let window_menu = Submenu::with_items(
        app,
        text("窗口", "Window"),
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some(text("最小化", "Minimize")))?,
            &PredefinedMenuItem::maximize(app, Some(text("缩放", "Zoom")))?,
            &PredefinedMenuItem::fullscreen(app, Some(text("切换全屏", "Toggle Full Screen")))?,
            &PredefinedMenuItem::separator(app)?,
            &show,
        ],
    )?;
    window_menu.set_as_windows_menu_for_nsapp()?;
    app.set_menu(Menu::with_items(
        app,
        &[&app_menu, &file, &edit, &playback, &window_menu],
    )?)?;
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn setup_macos_desktop(app: &tauri::App, window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use tauri::{Emitter, Listener, WindowEvent};
    set_macos_menu(app.handle(), "zh-CN")?;
    let state = std::sync::Arc::new(std::sync::Mutex::new(MacPlaybackMenuState::default()));
    let language_state = state.clone();
    let menu_app = app.handle().clone();
    app.listen("nanomusic://menu-language", move |event| {
        if let Ok(language) = serde_json::from_str::<String>(event.payload()) {
            use tauri::Manager;
            if let Ok(mut current) = menu_app
                .state::<crate::macos_settings::SettingsLanguage>()
                .0
                .lock()
            {
                *current = language.clone();
            }
            if let Some(window) = menu_app.get_webview_window("mac-settings") {
                let _ = window.set_title(crate::macos_settings::title(&language));
            }
            if let Err(error) = set_macos_menu(&menu_app, &language) {
                eprintln!("Failed to update macOS menu language: {error}");
            }
            if let Ok(state) = language_state.lock() {
                update_macos_playback_menu(&menu_app, *state);
            }
        }
    });
    let playback_app = app.handle().clone();
    app.listen("nanomusic://playback-state", move |event| {
        if let Ok(next) = serde_json::from_str::<MacPlaybackMenuState>(event.payload()) {
            if let Ok(mut current) = state.lock() {
                *current = next;
            }
            update_macos_playback_menu(&playback_app, next);
        }
    });
    app.on_menu_event(|app, event| match event.id().as_ref() {
        "show" => show_macos_main_window(app),
        "settings" => {
            if let Err(error) = crate::macos_settings::show(app) {
                eprintln!("Cannot open settings: {error}");
            }
        }
        "toggle-play" | "previous" | "next" => {
            let _ = app.emit("nanomusic://tray-control", event.id().as_ref());
        }
        "select-all" => crate::macos_settings::select_all(app),
        "open-audio" | "import-music" | "import-files" | "search" | "check-updates" => {
            show_macos_main_window(app);
            let _ = app.emit("nanomusic://menu-control", event.id().as_ref());
        }
        _ => {}
    });

    // Keep the webview and playback alive after closing the window. Dock Reopen
    // restores it; the native Quit item / Cmd+Q still exits the application.
    let window_to_hide = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            // An explicitly launched GPU capture owns this debug window and
            // closes it after its index is flushed. Normal Mac closes hide
            // the player; hiding this one would orphan the unattended run.
            if cfg!(debug_assertions) && std::env::var_os("NANOMUSIC_SCENE_ACCEPTANCE_OUTPUT").is_some() {
                return;
            }
            api.prevent_close();
            let _ = window_to_hide.hide();
        }
    });
    Ok(())
}

#[cfg(target_os = "macos")]
pub(crate) fn native_file_identity(file: &std::fs::File) -> std::io::Result<String> {
    use std::os::unix::fs::MetadataExt;
    let metadata = file.metadata()?;
    Ok(format!("{}:{}", metadata.dev(), metadata.ino()))
}

#[cfg(windows)]
pub(crate) fn native_file_identity(file: &std::fs::File) -> std::io::Result<String> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let mut result = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
    // The open file handle remains valid for the duration of the call.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), result.as_mut_ptr()) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    let result = unsafe { result.assume_init() };
    Ok(format!(
        "{}:{}:{}",
        result.dwVolumeSerialNumber, result.nFileIndexHigh, result.nFileIndexLow
    ))
}
