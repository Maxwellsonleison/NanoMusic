mod library;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            library::list_library,
            library::list_media_directories,
            library::scan_media_directory,
            library::sync_media_library,
            library::remove_media_directory,
            library::load_track_lyrics,
            library::enrich_track_metadata,
            library::set_favorite,
            library::record_playback,
            library::save_playback_progress,
            library::list_playlists,
            library::create_playlist,
            library::get_playlist_tracks,
            library::get_daily_recommendations,
        ])
        .run(tauri::generate_context!())
        .expect("error while running NanoMusic");
}
