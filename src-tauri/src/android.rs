//! Android-only IPC. Content URIs are owned by the native adapter; Rust indexes
//! actual app-private copies, never a fabricated filesystem path for a URI.
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{plugin::{Builder, PluginHandle, TauriPlugin}, AppHandle, Manager, Wry};

struct AndroidMedia(PluginHandle<Wry>);

pub fn init() -> TauriPlugin<Wry> {
    Builder::new("android-media")
        .setup(|app, api| {
            app.manage(AndroidMedia(api.register_android_plugin("com.nanomusic.player", "MediaPlugin")?));
            Ok(())
        })
        .build()
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Capabilities,
    PickMusic,
    PickCoverImage,
    PickLyrics { path: String },
    PickVisualFolder { #[serde(default)] assets: bool, #[serde(default)] kinds: Option<Vec<String>> },
    ImportStatus,
    DisplayInsets,
    SetPlayerRotation { #[serde(rename = "playingPage")] playing_page: bool, #[serde(rename = "lyricsPage")] lyrics_page: bool },
    SyncListening,
    Playback { action: String, #[serde(default)] tracks: Vec<Value>, #[serde(default)] index: usize, #[serde(default, rename = "positionMs")] position_ms: u64, #[serde(default)] volume: f64, #[serde(default, rename = "repeatMode")] repeat_mode: String, #[serde(default)] milliseconds: u64, #[serde(default, rename = "includeAnalysis")] include_analysis: bool, #[serde(default = "unknown_revision", rename = "knownQueueRevision")] known_queue_revision: i64 },
}

fn unknown_revision() -> i64 { -1 }

pub(crate) async fn read_duration_batch(app: &AppHandle, files: Value) -> Result<Value, String> {
    app.state::<AndroidMedia>().0.run_mobile_plugin_async("readDurations", json!({"files": files})).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn android_media(app: AppHandle, request: Request) -> Result<Value, String> {
    if matches!(request, Request::Capabilities) {
        return Ok(json!({"mediaImport": true, "lyricImport": true, "visualImport": true, "nativePlayback": true, "nativeAnalysis": true, "nativeListening": true}));
    }
    if matches!(request, Request::SyncListening) {
        let value = tauri::async_runtime::spawn_blocking(move || crate::native_listening::sync(app))
            .await.map_err(|e| e.to_string())??;
        return serde_json::to_value(value).map_err(|e| e.to_string());
    }
    if matches!(request, Request::ImportStatus) {
        return app.state::<AndroidMedia>().0.run_mobile_plugin_async("importStatus", json!({})).await.map_err(|e| e.to_string());
    }
    if matches!(request, Request::PickCoverImage) {
        return app.state::<AndroidMedia>().0.run_mobile_plugin_async("pickCoverImage", json!({})).await.map_err(|e| e.to_string());
    }
    if matches!(request, Request::DisplayInsets) {
        return app.state::<AndroidMedia>().0.run_mobile_plugin_async("displayInsets", json!({})).await.map_err(|e| e.to_string());
    }
    if let Request::SetPlayerRotation { playing_page, lyrics_page } = request {
        return app.state::<AndroidMedia>().0.run_mobile_plugin_async("setPlayerRotation", json!({"playingPage": playing_page, "lyricsPage": lyrics_page})).await.map_err(|e| e.to_string());
    }
    if let Request::PickVisualFolder { assets, kinds } = request {
        let response: Value = app.state::<AndroidMedia>().0.run_mobile_plugin_async("pickVisualFolder", json!({"assets": assets})).await.map_err(|e| e.to_string())?;
        if response["cancelled"] == true { return Ok(response); }
        let owner = app.path().app_data_dir().map_err(|e| e.to_string())?.join("files/imported-visuals").canonicalize().map_err(|e| e.to_string())?;
        let root = std::path::PathBuf::from(response["path"].as_str().ok_or("Native importer did not return a folder")?).canonicalize().map_err(|e| e.to_string())?;
        if !root.starts_with(&owner) { return Err("Resource snapshot is outside app-private storage".into()); }
        let previous = response["previousPath"].as_str().and_then(|p| std::path::PathBuf::from(p).canonicalize().ok()).filter(|p| p.starts_with(&owner) && p != &root);
        if assets {
            crate::visuals::add_scene_asset_root(app.clone(), root.to_string_lossy().into_owned())?;
            if let Some(old) = previous { crate::visuals::remove_scene_asset_root(app.clone(), old.to_string_lossy().into_owned())?; }
            return Ok(json!({"cancelled": false, "roots": crate::visuals::list_scene_asset_roots(app)?, "files": response["files"], "bytes": response["bytes"]}));
        }
        crate::visuals::scan_visual_directory(app.clone(), root.to_string_lossy().into_owned(), kinds).await?;
        if let Some(old) = previous { crate::visuals::remove_visual_library(app.clone(), old.to_string_lossy().into_owned())?; }
        return Ok(json!({"cancelled": false, "resources": crate::visuals::list_visual_resources(app)?, "files": response["files"], "bytes": response["bytes"]}));
    }
    if let Request::Playback { action, tracks, index, position_ms, volume, repeat_mode, milliseconds, include_analysis, known_queue_revision } = request {
        return app.state::<AndroidMedia>().0.run_mobile_plugin_async("playback", json!({"action": action, "tracks": tracks, "index": index, "positionMs": position_ms, "volume": volume, "repeatMode": repeat_mode, "milliseconds": milliseconds, "includeAnalysis": include_analysis, "knownQueueRevision": known_queue_revision})).await.map_err(|e| e.to_string());
    }
    let (method, args) = match &request {
        Request::PickMusic => ("pickMusic", json!({})),
        Request::PickLyrics { path } => ("pickLyrics", json!({"path": path})),
        Request::Capabilities => unreachable!(),
        Request::Playback { .. } => unreachable!(),
        Request::PickVisualFolder { .. } | Request::PickCoverImage | Request::ImportStatus | Request::DisplayInsets | Request::SetPlayerRotation { .. } | Request::SyncListening => unreachable!(),
    };
    let response: Value = app.state::<AndroidMedia>().0
        .run_mobile_plugin_async(method, args).await.map_err(|e| e.to_string())?;
    if response["cancelled"] == true { return Ok(response); }
    // On Android Tauri app_data_dir is applicationInfo.dataDir, whereas the
    // native ContentResolver adapter stores files below Context.filesDir.
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?.join("files/imported-music");
    // The frontend cannot supply a scanner root or broaden a filesystem scope.
    let tracks = crate::library::scan_media_directory(app, root.to_string_lossy().into_owned()).await?;
    Ok(json!({"cancelled": false, "tracks": tracks, "importedCount": response["importedCount"], "errors": response["errors"]}))
}
