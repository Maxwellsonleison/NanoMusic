use std::{
    collections::hash_map::DefaultHasher,
    fs,
    hash::{Hash, Hasher},
    path::{Component, Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use rusqlite::params;
use serde::Serialize;
use serde_json::Value;
use tauri::{http, AppHandle};
use walkdir::WalkDir;

use crate::library::database;

const MANIFEST_LIMIT: u64 = 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualLibrary {
    path: String,
    available: bool,
    resource_count: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualResource {
    id: String,
    library_root: String,
    project_directory: String,
    kind: String,
    title: String,
    entry_path: String,
    preview_path: Option<String>,
    supports_audio: bool,
    web_url: Option<String>,
}

struct ScannedVisual {
    id: String,
    project_directory: String,
    kind: String,
    title: String,
    entry_file: String,
    preview_file: Option<String>,
    supports_audio: bool,
    modified_ms: i64,
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64
}

fn normalized_path(path: &Path) -> String {
    let value = path.to_string_lossy();
    value.strip_prefix("\\\\?\\").unwrap_or(&value).to_string()
}

fn canonical_directory(value: String) -> Result<PathBuf, String> {
    let directory = fs::canonicalize(value).map_err(|_| "选择的第三方资源目录不可读取".to_string())?;
    if !directory.is_dir() { return Err("选择的路径不是目录".to_string()); }
    Ok(directory)
}

fn safe_relative_path(value: &str) -> Option<PathBuf> {
    let path = Path::new(value);
    if path.is_absolute() { return None; }
    if path.components().any(|part| !matches!(part, Component::Normal(_))) { return None; }
    Some(path.to_path_buf())
}

fn decode_uri_path(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] != b'%' { decoded.push(bytes[index]); index += 1; continue; }
        if index + 2 >= bytes.len() { return None; }
        let hex = |byte: u8| match byte { b'0'..=b'9' => Some(byte - b'0'), b'a'..=b'f' => Some(byte - b'a' + 10), b'A'..=b'F' => Some(byte - b'A' + 10), _ => None };
        decoded.push((hex(bytes[index + 1])? << 4) | hex(bytes[index + 2])?);
        index += 3;
    }
    String::from_utf8(decoded).ok()
}

fn encode_uri_segment(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(*byte, b'-' | b'_' | b'.' | b'~') { encoded.push(*byte as char); }
        else { encoded.push_str(&format!("%{byte:02X}")); }
    }
    encoded
}

fn stable_id(project: &Path) -> String {
    let mut hasher = DefaultHasher::new();
    normalized_path(project).to_lowercase().hash(&mut hasher);
    format!("we-{:016x}", hasher.finish())
}

fn modified_ms(path: &Path) -> i64 {
    fs::metadata(path).ok().and_then(|metadata| metadata.modified().ok())
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64).unwrap_or(0)
}

fn find_preview(project: &Path, manifest: &Value) -> Option<String> {
    let declared = manifest.get("preview").and_then(Value::as_str).and_then(safe_relative_path);
    let candidates = declared.into_iter().chain([
        PathBuf::from("preview.jpg"), PathBuf::from("preview.jpeg"),
        PathBuf::from("preview.png"), PathBuf::from("preview.gif"),
    ]);
    candidates.filter_map(|relative| {
        let candidate = project.join(relative);
        candidate.is_file().then(|| normalized_path(&candidate))
    }).next()
}

fn scan_manifest(manifest_path: &Path) -> Option<ScannedVisual> {
    if fs::metadata(manifest_path).ok()?.len() > MANIFEST_LIMIT { return None; }
    let project = manifest_path.parent()?.canonicalize().ok()?;
    let manifest: Value = serde_json::from_slice(&fs::read(manifest_path).ok()?).ok()?;
    let kind = manifest.get("type")?.as_str()?.to_ascii_lowercase();
    let entry_relative = safe_relative_path(manifest.get("file")?.as_str()?)?;
    let entry_path = project.join(&entry_relative).canonicalize().ok()?;
    if !entry_path.starts_with(&project) || !entry_path.is_file() { return None; }
    let extension = entry_path.extension()?.to_string_lossy().to_ascii_lowercase();
    let supported = match kind.as_str() {
        "video" => matches!(extension.as_str(), "mp4" | "webm" | "ogg" | "ogv" | "m4v"),
        "web" => matches!(extension.as_str(), "html" | "htm"),
        _ => false,
    };
    if !supported { return None; }
    let title = manifest.get("title").and_then(Value::as_str).filter(|value| !value.trim().is_empty())
        .map(str::to_owned).or_else(|| project.file_name().map(|value| value.to_string_lossy().to_string()))?;
    Some(ScannedVisual {
        id: stable_id(&project),
        project_directory: normalized_path(&project),
        kind,
        title,
        entry_file: entry_relative.to_string_lossy().replace('\\', "/"),
        preview_file: find_preview(&project, &manifest),
        supports_audio: manifest.get("supportsaudioprocessing").and_then(Value::as_bool).unwrap_or(false),
        modified_ms: modified_ms(manifest_path),
    })
}

fn scan_root(root: &Path) -> Vec<ScannedVisual> {
    WalkDir::new(root).follow_links(false).max_depth(6).into_iter().filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_file() && entry.file_name().to_string_lossy().eq_ignore_ascii_case("project.json"))
        .filter_map(|entry| scan_manifest(entry.path())).collect()
}

fn web_url(id: &str, entry_file: &str) -> String {
    let encoded = entry_file.split('/').map(encode_uri_segment).collect::<Vec<_>>().join("/");
    if cfg!(any(target_os = "windows", target_os = "android")) {
        format!("http://nanovisual.localhost/{id}/{encoded}")
    } else {
        format!("nanovisual://localhost/{id}/{encoded}")
    }
}

fn list_resources(connection: &rusqlite::Connection) -> Result<Vec<VisualResource>, String> {
    let mut statement = connection.prepare(
        "SELECT id, library_root, project_directory, kind, title, entry_file, preview_file, supports_audio
         FROM visual_resources ORDER BY title COLLATE NOCASE"
    ).map_err(|error| error.to_string())?;
    let rows = statement.query_map([], |row| {
        let id: String = row.get(0)?;
        let project_directory: String = row.get(2)?;
        let kind: String = row.get(3)?;
        let entry_file: String = row.get(5)?;
        Ok(VisualResource {
            web_url: (kind == "web").then(|| web_url(&id, &entry_file)),
            entry_path: normalized_path(&Path::new(&project_directory).join(&entry_file)),
            id,
            library_root: row.get(1)?,
            project_directory,
            kind,
            title: row.get(4)?,
            preview_path: row.get(6)?,
            supports_audio: row.get::<_, i64>(7)? != 0,
        })
    }).map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map(|resources| resources.into_iter().filter(|resource| Path::new(&resource.entry_path).is_file()).collect()).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn list_visual_libraries(app: AppHandle) -> Result<Vec<VisualLibrary>, String> {
    let connection = database(&app)?;
    let mut statement = connection.prepare(
        "SELECT path, (SELECT COUNT(*) FROM visual_resources WHERE library_root=visual_libraries.path)
         FROM visual_libraries ORDER BY added_at_ms"
    ).map_err(|error| error.to_string())?;
    let rows = statement.query_map([], |row| {
        let path: String = row.get(0)?;
        Ok(VisualLibrary { available: Path::new(&path).is_dir(), path, resource_count: row.get::<_, i64>(1)? as u32 })
    }).map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn list_visual_resources(app: AppHandle) -> Result<Vec<VisualResource>, String> {
    list_resources(&database(&app)?)
}

#[tauri::command]
pub async fn scan_visual_directory(app: AppHandle, directory: String) -> Result<Vec<VisualResource>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = canonical_directory(directory)?;
        let root_value = normalized_path(&root);
        let scanned = scan_root(&root);
        let mut connection = database(&app)?;
        let transaction = connection.transaction().map_err(|error| error.to_string())?;
        transaction.execute(
            "INSERT INTO visual_libraries (path, provider, added_at_ms) VALUES (?1, 'wallpaper-engine', ?2)
             ON CONFLICT(path) DO UPDATE SET provider='wallpaper-engine'",
            params![&root_value, now_ms()],
        ).map_err(|error| error.to_string())?;
        transaction.execute("DELETE FROM visual_resources WHERE library_root=?1", params![&root_value]).map_err(|error| error.to_string())?;
        for visual in scanned {
            transaction.execute(
                "INSERT INTO visual_resources
                 (id, library_root, project_directory, kind, title, entry_file, preview_file, supports_audio, modified_ms, indexed_at_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![visual.id, &root_value, visual.project_directory, visual.kind, visual.title, visual.entry_file,
                    visual.preview_file, visual.supports_audio as i64, visual.modified_ms, now_ms()],
            ).map_err(|error| error.to_string())?;
        }
        transaction.commit().map_err(|error| error.to_string())?;
        list_resources(&connection)
    }).await.map_err(|error| format!("第三方资源扫描任务失败：{error}"))?
}

#[tauri::command]
pub async fn sync_visual_libraries(app: AppHandle) -> Result<Vec<VisualResource>, String> {
    let roots = {
        let connection = database(&app)?;
        let mut statement = connection.prepare("SELECT path FROM visual_libraries ORDER BY added_at_ms").map_err(|error| error.to_string())?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0)).map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())?
    };
    for root in roots { if Path::new(&root).is_dir() { scan_visual_directory(app.clone(), root).await?; } }
    list_visual_resources(app)
}

#[tauri::command]
pub fn remove_visual_library(app: AppHandle, directory: String) -> Result<Vec<VisualResource>, String> {
    let mut connection = database(&app)?;
    let transaction = connection.transaction().map_err(|error| error.to_string())?;
    transaction.execute("DELETE FROM visual_resources WHERE library_root=?1", params![&directory]).map_err(|error| error.to_string())?;
    transaction.execute("DELETE FROM visual_libraries WHERE path=?1", params![&directory]).map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;
    list_resources(&connection)
}

const BRIDGE_SCRIPT: &str = r#"<script>(()=>{const listeners={};window.wallpaperRegisterAudioListener=fn=>listeners.audio=fn;window.wallpaperRegisterMediaStatusListener=fn=>listeners.mediaStatus=fn;window.wallpaperRegisterMediaPropertiesListener=fn=>listeners.mediaProperties=fn;window.wallpaperRegisterMediaPlaybackListener=fn=>listeners.mediaPlayback=fn;window.wallpaperRegisterMediaTimelineListener=fn=>listeners.mediaTimeline=fn;window.wallpaperRegisterMediaThumbnailListener=fn=>listeners.mediaThumbnail=fn;window.addEventListener('message',event=>{const data=event.data;if(!data||data.__nanoVisual!==true)return;try{if(data.type==='audio'&&listeners.audio)listeners.audio(data.value);else if(data.type==='media'){listeners.mediaStatus?.({enabled:true});listeners.mediaProperties?.(data.properties);listeners.mediaPlayback?.({state:data.playing?1:2});listeners.mediaTimeline?.(data.timeline);if(data.thumbnail)listeners.mediaThumbnail?.(data.thumbnail);}}catch(error){console.error('[NanoMusic wallpaper bridge]',error);}});window.parent.postMessage({__nanoVisualReady:true},'*');})();</script>"#;

fn mime_type(path: &Path) -> &'static str {
    match path.extension().and_then(|value| value.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "html" | "htm" => "text/html; charset=utf-8", "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8", "json" => "application/json; charset=utf-8",
        "png" => "image/png", "jpg" | "jpeg" => "image/jpeg", "gif" => "image/gif", "webp" => "image/webp", "svg" => "image/svg+xml",
        "mp4" | "m4v" => "video/mp4", "webm" => "video/webm", "ogg" | "ogv" => "video/ogg",
        "woff" => "font/woff", "woff2" => "font/woff2", "ttf" => "font/ttf", "otf" => "font/otf",
        "wasm" => "application/wasm", "mp3" => "audio/mpeg", "wav" => "audio/wav", _ => "application/octet-stream",
    }
}

fn protocol_error(status: http::StatusCode, message: &str) -> http::Response<Vec<u8>> {
    http::Response::builder().status(status).header(http::header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(message.as_bytes().to_vec()).unwrap()
}

pub fn serve_visual_resource(app: &AppHandle, request: http::Request<Vec<u8>>) -> http::Response<Vec<u8>> {
    let path = request.uri().path().trim_start_matches('/');
    let mut parts = path.splitn(2, '/');
    let Some(id) = parts.next().filter(|value| !value.is_empty()) else { return protocol_error(http::StatusCode::BAD_REQUEST, "missing visual id"); };
    let Some(relative_value) = parts.next().and_then(decode_uri_path).as_deref().and_then(safe_relative_path) else { return protocol_error(http::StatusCode::BAD_REQUEST, "invalid resource path"); };
    let connection = match database(app) { Ok(value) => value, Err(error) => return protocol_error(http::StatusCode::INTERNAL_SERVER_ERROR, &error) };
    let project_directory: String = match connection.query_row(
        "SELECT project_directory FROM visual_resources WHERE id=?1 AND kind='web'", params![id], |row| row.get(0)
    ) { Ok(value) => value, Err(_) => return protocol_error(http::StatusCode::NOT_FOUND, "visual resource not found") };
    let project = match fs::canonicalize(project_directory) { Ok(value) => value, Err(_) => return protocol_error(http::StatusCode::NOT_FOUND, "visual directory missing") };
    let file = match project.join(relative_value).canonicalize() { Ok(value) => value, Err(_) => return protocol_error(http::StatusCode::NOT_FOUND, "file not found") };
    if !file.starts_with(&project) || !file.is_file() { return protocol_error(http::StatusCode::FORBIDDEN, "resource outside project"); }
    let mut body = match fs::read(&file) { Ok(value) => value, Err(_) => return protocol_error(http::StatusCode::NOT_FOUND, "file unreadable") };
    let mime = mime_type(&file);
    if mime.starts_with("text/html") {
        if let Ok(mut html) = String::from_utf8(body.clone()) {
            if let Some(index) = html.to_ascii_lowercase().find("<head>") { html.insert_str(index + 6, BRIDGE_SCRIPT); }
            else { html.insert_str(0, BRIDGE_SCRIPT); }
            body = html.into_bytes();
        }
    }
    http::Response::builder().status(http::StatusCode::OK)
        .header(http::header::CONTENT_TYPE, mime)
        .header(http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header("Content-Security-Policy", "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; frame-src 'none'")
        .body(body).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("nanomusic-visual-{name}-{}", now_ms()));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn scans_supported_web_and_video_projects() {
        let web = fixture("web");
        fs::write(web.join("index.html"), "<html><head></head></html>").unwrap();
        fs::write(web.join("project.json"), r#"{"type":"web","title":"Web Test","file":"index.html","supportsaudioprocessing":true}"#).unwrap();
        let scanned = scan_manifest(&web.join("project.json")).unwrap();
        assert_eq!(scanned.kind, "web");
        assert!(scanned.supports_audio);

        let video = fixture("video");
        fs::write(video.join("loop.mp4"), [0_u8; 4]).unwrap();
        fs::write(video.join("project.json"), r#"{"type":"video","title":"Video Test","file":"loop.mp4"}"#).unwrap();
        assert_eq!(scan_manifest(&video.join("project.json")).unwrap().kind, "video");

        fs::remove_dir_all(web).unwrap();
        fs::remove_dir_all(video).unwrap();
    }

    #[test]
    fn ignores_unsupported_and_unsafe_projects() {
        let scene = fixture("scene");
        fs::write(scene.join("scene.json"), "{}").unwrap();
        fs::write(scene.join("project.json"), r#"{"type":"scene","title":"Scene","file":"scene.json"}"#).unwrap();
        assert!(scan_manifest(&scene.join("project.json")).is_none());

        let unsafe_project = fixture("unsafe");
        fs::write(unsafe_project.join("project.json"), r#"{"type":"web","title":"Unsafe","file":"../index.html"}"#).unwrap();
        assert!(scan_manifest(&unsafe_project.join("project.json")).is_none());

        fs::remove_dir_all(scene).unwrap();
        fs::remove_dir_all(unsafe_project).unwrap();
    }
}
