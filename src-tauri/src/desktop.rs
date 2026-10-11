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

    #[cfg(not(target_os = "windows"))]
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

#[cfg(not(target_os = "windows"))]
pub fn setup_windows_desktop(
    _app: &tauri::App,
    _window: &tauri::WebviewWindow,
) -> tauri::Result<()> {
    Ok(())
}
