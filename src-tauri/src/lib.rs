pub mod extensions;
#[cfg(windows)]
pub mod automation;
#[cfg(target_os = "android")]
mod android;
mod playback_stats;
#[cfg(any(target_os = "windows", target_os = "macos"))]
mod native_audio;
mod listening_history;
#[cfg(any(target_os = "android", test))]
mod native_listening;
#[cfg(target_os = "macos")]
mod macos_media;
#[cfg(target_os = "macos")]
mod macos_ipc_guard;
#[cfg(target_os = "macos")]
mod macos_settings;
#[cfg(target_os = "macos")]
mod macos_visual;
#[cfg(target_os = "macos")]
mod macos_audio;
#[cfg(target_os = "macos")]
mod macos_video;
#[cfg(target_os = "macos")]
mod macos_video_stream;
mod bilibili;
#[cfg(feature = "dev-tools")]
#[doc(hidden)]
pub use bilibili::{extract_bvid, fetch_audio_url, fetch_video_info};
mod desktop;
mod library;
mod scene_pkg;
mod scene_tex;
mod updater;
mod visuals;
mod web_visual;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // persisted-scope reads fs scope during plugin setup; keep fs registered first.
    let builder = tauri::Builder::default().plugin(tauri_plugin_fs::init());
    #[cfg(windows)]
    let builder = builder.manage(automation::Hub::default()).on_page_load(|view, payload| {
        if view.label() == "main" && matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
            automation::reset(view.app_handle());
        }
    });
    #[cfg(target_os = "android")]
    let builder = builder.plugin(android::init());
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_persisted_scope::init());
    // AppKit can deliver Opened before setup/Ready. Manage the inbox at builder
    // creation so a cold document launch never loses or panics on its event.
    #[cfg(target_os = "macos")]
    let builder = builder.manage(library::macos_external::PendingOpens::default());
    builder
        .manage(library::CurrentListeningSession::default())
        .register_uri_scheme_protocol("nanovisual", |context, request| {
            visuals::serve_visual_resource(context.app_handle(), request)
        })
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let window = match app.get_webview_window("main") {
                Some(window) => window,
                None => {
                    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()));
                    #[cfg(desktop)]
                    let builder = builder
                        .title("NanoMusic")
                        .inner_size(1280.0, 820.0)
                        .min_inner_size(960.0, 640.0)
                        .resizable(true)
                        .decorations(cfg!(target_os = "macos"));
                    builder.build()?
                }
            };
            #[cfg(desktop)]
            desktop::setup_windows_desktop(app, &window)?;
            #[cfg(target_os = "macos")]
            {
                macos_ipc_guard::install();
                app.manage(macos_settings::SettingsLanguage(std::sync::Mutex::new("zh-CN".into())));
                app.manage(macos_video_stream::VideoStreams::default());
                desktop::setup_macos_desktop(app, &window)?;
                let paths = std::env::args().skip(1).filter(|arg| !arg.starts_with("-psn_") && arg != "--").collect();
                library::macos_external::enqueue(app.handle(), paths);
                macos_media::setup(app.handle());
                macos_visual::setup(app.handle())?;
            }
            #[cfg(desktop)]
            {
                window.show()?;
                window.set_focus()?;
            }
            #[cfg(mobile)]
            let _ = window;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(any(target_os = "windows", target_os = "macos"))]
            native_audio::native_audio,
            #[cfg(windows)]
            automation::automation,
            #[cfg(windows)]
            library::automation::automation_playlist,
            #[cfg(nm_audio_extensions)]
            native_audio::extensions::audio_extensions,
            #[cfg(target_os = "android")]
            android::android_media,
            extensions::commands::theme_repository,
            desktop::desktop_platform,
            #[cfg(target_os = "macos")]
            macos_settings::open_macos_settings,
            #[cfg(target_os = "macos")]
            macos_media::update_macos_now_playing,
            #[cfg(target_os = "macos")]
            macos_visual::macos_visual_system_state,
            #[cfg(target_os = "macos")]
            macos_video::prepare_macos_visual_video,
            #[cfg(target_os = "macos")]
            macos_video_stream::open_macos_visual_video,
            #[cfg(target_os = "macos")]
            macos_video::inspect_macos_visual_videos,
            #[cfg(target_os = "macos")]
            macos_video::configure_macos_video_compatibility,
            #[cfg(target_os = "macos")]
            macos_video::cancel_macos_video_compatibility,
            #[cfg(target_os = "macos")]
            macos_audio::prepare_macos_ogg_playback,
            #[cfg(target_os = "macos")]
            library::macos_import::import_macos_media_paths,
            #[cfg(target_os = "macos")]
            library::macos_external::take_macos_media_opens,
            #[cfg(target_os = "macos")]
            library::macos_external::open_macos_media_files,
            #[cfg(target_os = "macos")]
            library::macos_external::relocate_macos_media_file,
            #[cfg(target_os = "macos")]
            library::macos_import::sync_macos_media_library,
            library::list_library,
            library::list_media_directories,
            library::scan_media_directory,
            library::sync_media_library,
            library::remove_media_directory,
            library::remove_unavailable_library_track,
            library::reveal_library_track,
            library::set_track_cover,
            library::complete_track_metadata,
            library::is_media_track_accessible,
            library::load_track_lyrics,
            library::search_online_lyrics,
            library::search_more_online_lyrics,
            library::download_online_lyrics,
            library::download_online_cover,
            library::enrich_track_metadata,
            library::enrich_artist_image,
            library::set_favorite,
            library::record_playback,
            library::finish_playback,
            library::annual_archive,
            library::record_listening_segment,
            library::get_playback_stats,
            library::get_listening_year,
            library::list_playlists,
            library::create_playlist,
            library::update_playlist,
            library::replace_playlist_tracks,
            library::delete_playlist,
            library::get_playlist_tracks,
            library::get_daily_recommendations,
            web_visual::open_web_visual_session,
            web_visual::renew_web_visual_session,
            web_visual::close_web_visual_session,
            visuals::list_visual_libraries,
            visuals::list_visual_resources,
            visuals::scan_visual_directory,
            visuals::sync_visual_libraries,
            visuals::remove_visual_library,
            visuals::list_scene_asset_roots,
            visuals::add_scene_asset_root,
            visuals::remove_scene_asset_root,
            visuals::prepare_scene_wallpaper,
            visuals::write_scene_trace,
            visuals::write_acceptance_artifact,
            bilibili::resolve_bilibili_video,
            bilibili::start_bilibili_download,
            bilibili::pause_bilibili_download,
            bilibili::resume_bilibili_download,
            bilibili::cancel_bilibili_download,
            bilibili::retry_bilibili_download,
            bilibili::list_bilibili_downloads,
            bilibili::reveal_bilibili_download,
            updater::app_release_info,
            updater::check_app_update,
            updater::install_app_update,
            updater::open_external_url,
        ])
        .build(tauri::generate_context!())
        .expect("error while building NanoMusic")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                #[cfg(windows)]
                automation::reset(app);
                library::close_listening_session(app);
                #[cfg(any(target_os = "windows", target_os = "macos"))]
                native_audio::shutdown();
                extensions::commands::shutdown();
            }
            #[cfg(target_os = "macos")]
            match event {

                tauri::RunEvent::Opened { urls } => {
                    let paths = urls.into_iter().filter_map(|url| url.to_file_path().ok()).map(|path| path.to_string_lossy().into_owned()).collect();
                    library::macos_external::enqueue(app, paths);
                    desktop::show_macos_main_window(app);
                },
                tauri::RunEvent::Reopen { .. } => desktop::show_macos_main_window(app),
                tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => macos_video::shutdown_video_preparation(),
                _ => {},
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}
