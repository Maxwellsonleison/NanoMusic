use std::{
    collections::hash_map::DefaultHasher,
    fs,
    fs::File,
    hash::{Hash, Hasher},
    io::{BufWriter, Read},
    path::{Component, Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{http, AppHandle, Manager};
use walkdir::WalkDir;

use crate::library::database;
use crate::{
    scene_pkg::{extract_pkg, safe_output_path, PkgManifest},
    scene_tex::{inspect_tex, TextureDescriptor, TextureFormat},
};

const MANIFEST_LIMIT: u64 = 1024 * 1024;
const SCENE_MANIFEST_VERSION: u32 = 2;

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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedScene {
    cache_key: String,
    root_dir: String,
    scene_json_path: Option<String>,
    preview_path: Option<String>,
    manifest_path: String,
    compatibility: SceneCompatibility,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct CachedSceneManifest {
    #[serde(default)]
    manifest_version: u32,
    cache_key: String,
    package: PkgManifest,
    scene_json_path: Option<String>,
    source: SceneSource,
    assets: Vec<SceneAsset>,
    capabilities: SceneCapabilities,
    compatibility: SceneCompatibility,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SceneSource {
    package_hash: String,
    package_version: String,
    project_id: Option<String>,
    scene_version: Option<u64>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SceneAsset {
    path: String,
    kind: String,
    size: u64,
    texture: Option<TextureDescriptor>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SceneCapabilities {
    image_layers: u32,
    text_layers: u32,
    particle_layers: u32,
    model_layers: u32,
    audio_layers: u32,
    has_timeline_animations: bool,
    has_scene_scripts: bool,
    has_custom_shaders: bool,
    has_video_textures: bool,
    has_post_processing: bool,
    texture_formats: Vec<String>,
    blend_modes: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SceneCompatibility {
    level: String,
    supported_features: Vec<String>,
    unsupported_features: Vec<String>,
    warnings: Vec<SceneDiagnostic>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SceneDiagnostic {
    code: String,
    severity: String,
    message: String,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn normalized_path(path: &Path) -> String {
    let value = path.to_string_lossy();
    value.strip_prefix("\\\\?\\").unwrap_or(&value).to_string()
}

fn canonical_directory(value: String) -> Result<PathBuf, String> {
    let directory =
        fs::canonicalize(value).map_err(|_| "选择的第三方资源目录不可读取".to_string())?;
    if !directory.is_dir() {
        return Err("选择的路径不是目录".to_string());
    }
    Ok(directory)
}

fn safe_relative_path(value: &str) -> Option<PathBuf> {
    let path = Path::new(value);
    if path.is_absolute() {
        return None;
    }
    if path
        .components()
        .any(|part| !matches!(part, Component::Normal(_)))
    {
        return None;
    }
    Some(path.to_path_buf())
}

fn decode_uri_path(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] != b'%' {
            decoded.push(bytes[index]);
            index += 1;
            continue;
        }
        if index + 2 >= bytes.len() {
            return None;
        }
        let hex = |byte: u8| match byte {
            b'0'..=b'9' => Some(byte - b'0'),
            b'a'..=b'f' => Some(byte - b'a' + 10),
            b'A'..=b'F' => Some(byte - b'A' + 10),
            _ => None,
        };
        decoded.push((hex(bytes[index + 1])? << 4) | hex(bytes[index + 2])?);
        index += 3;
    }
    String::from_utf8(decoded).ok()
}

fn encode_uri_segment(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(*byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(*byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

fn stable_id(project: &Path) -> String {
    let mut hasher = DefaultHasher::new();
    normalized_path(project).to_lowercase().hash(&mut hasher);
    format!("we-{:016x}", hasher.finish())
}

fn modified_ms(path: &Path) -> i64 {
    fs::metadata(path)
        .ok()
        .and_then(|metadata| metadata.modified().ok())
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn find_preview_path(project: &Path, manifest: &Value) -> Option<PathBuf> {
    let declared = manifest
        .get("preview")
        .and_then(Value::as_str)
        .and_then(safe_relative_path);
    let mut candidates = declared.into_iter().chain([
        PathBuf::from("preview.jpg"),
        PathBuf::from("preview.jpeg"),
        PathBuf::from("preview.png"),
        PathBuf::from("preview.gif"),
    ]);
    candidates.find_map(|relative| {
        let candidate = project.join(relative);
        candidate.is_file().then_some(candidate)
    })
}

fn find_preview(project: &Path, manifest: &Value) -> Option<String> {
    find_preview_path(project, manifest).map(|path| normalized_path(&path))
}

fn scan_manifest(manifest_path: &Path) -> Option<ScannedVisual> {
    if fs::metadata(manifest_path).ok()?.len() > MANIFEST_LIMIT {
        return None;
    }
    let project = manifest_path.parent()?.canonicalize().ok()?;
    let manifest: Value = serde_json::from_slice(&fs::read(manifest_path).ok()?).ok()?;
    let kind = manifest.get("type")?.as_str()?.to_ascii_lowercase();
    let (entry_file, source_modified_ms) = match kind.as_str() {
        "video" | "web" => {
            let entry_relative = safe_relative_path(manifest.get("file")?.as_str()?)?;
            let entry_path = project.join(&entry_relative).canonicalize().ok()?;
            if !entry_path.starts_with(&project) || !entry_path.is_file() {
                return None;
            }
            let extension = entry_path
                .extension()?
                .to_string_lossy()
                .to_ascii_lowercase();
            let supported = match kind.as_str() {
                "video" => matches!(extension.as_str(), "mp4" | "webm" | "ogg" | "ogv" | "m4v"),
                "web" => matches!(extension.as_str(), "html" | "htm"),
                _ => false,
            };
            if !supported {
                return None;
            }
            (
                entry_relative.to_string_lossy().replace('\\', "/"),
                modified_ms(&entry_path),
            )
        }
        "scene" => {
            let package = project.join("scene.pkg");
            if !package.is_file() {
                return None;
            }
            ("scene.pkg".to_string(), modified_ms(&package))
        }
        _ => return None,
    };
    let title = manifest
        .get("title")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .map(str::to_owned)
        .or_else(|| {
            project
                .file_name()
                .map(|value| value.to_string_lossy().to_string())
        })?;
    Some(ScannedVisual {
        id: stable_id(&project),
        project_directory: normalized_path(&project),
        kind,
        title,
        entry_file,
        preview_file: find_preview(&project, &manifest),
        supports_audio: manifest
            .get("supportsaudioprocessing")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        modified_ms: modified_ms(manifest_path).max(source_modified_ms),
    })
}

fn scan_root(root: &Path) -> Vec<ScannedVisual> {
    WalkDir::new(root)
        .follow_links(false)
        .max_depth(6)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|entry| {
            entry.file_type().is_file()
                && entry
                    .file_name()
                    .to_string_lossy()
                    .eq_ignore_ascii_case("project.json")
        })
        .filter_map(|entry| scan_manifest(entry.path()))
        .collect()
}

fn web_url(id: &str, entry_file: &str) -> String {
    let encoded = entry_file
        .split('/')
        .map(encode_uri_segment)
        .collect::<Vec<_>>()
        .join("/");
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
    let rows = statement
        .query_map([], |row| {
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
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map(|resources| {
            resources
                .into_iter()
                .filter(|resource| Path::new(&resource.entry_path).is_file())
                .collect()
        })
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn list_visual_libraries(app: AppHandle) -> Result<Vec<VisualLibrary>, String> {
    let connection = database(&app)?;
    let mut statement = connection.prepare(
        "SELECT path, (SELECT COUNT(*) FROM visual_resources WHERE library_root=visual_libraries.path)
         FROM visual_libraries ORDER BY added_at_ms"
    ).map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            let path: String = row.get(0)?;
            Ok(VisualLibrary {
                available: Path::new(&path).is_dir(),
                path,
                resource_count: row.get::<_, i64>(1)? as u32,
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn list_visual_resources(app: AppHandle) -> Result<Vec<VisualResource>, String> {
    list_resources(&database(&app)?)
}

#[tauri::command]
pub async fn scan_visual_directory(
    app: AppHandle,
    directory: String,
) -> Result<Vec<VisualResource>, String> {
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
        let mut statement = connection
            .prepare("SELECT path FROM visual_libraries ORDER BY added_at_ms")
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };
    for root in roots {
        if Path::new(&root).is_dir() {
            scan_visual_directory(app.clone(), root).await?;
        }
    }
    list_visual_resources(app)
}

#[tauri::command]
pub fn remove_visual_library(
    app: AppHandle,
    directory: String,
) -> Result<Vec<VisualResource>, String> {
    let mut connection = database(&app)?;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "DELETE FROM visual_resources WHERE library_root=?1",
            params![&directory],
        )
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "DELETE FROM visual_libraries WHERE path=?1",
            params![&directory],
        )
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;
    list_resources(&connection)
}

fn hash_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|error| format!("无法读取 scene.pkg：{error}"))?;
    let mut hasher = blake3::Hasher::new();
    let mut buffer = [0_u8; 1024 * 1024];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|error| format!("计算 scene.pkg 哈希失败：{error}"))?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    Ok(hasher.finalize().to_hex().to_string())
}

fn find_scene_json(root: &Path, package: &PkgManifest) -> Option<PathBuf> {
    package.entries.iter().find_map(|entry| {
        let normalized = entry.path.replace('\\', "/");
        (normalized.eq_ignore_ascii_case("scene.json"))
            .then(|| safe_output_path(root, &entry.path).ok())
            .flatten()
            .filter(|path| path.is_file())
    })
}

fn texture_format_name(format: &TextureFormat) -> String {
    match format {
        TextureFormat::EmbeddedImage => "embedded-image".to_string(),
        TextureFormat::Bc1 => "bc1".to_string(),
        TextureFormat::Bc3 => "bc3".to_string(),
        TextureFormat::Rg88 => "rg88".to_string(),
        TextureFormat::R8 => "r8".to_string(),
        TextureFormat::Unknown(value) => format!("unknown-{value}"),
    }
}

fn push_unique(values: &mut Vec<String>, value: impl Into<String>) {
    let value = value.into();
    if !values.iter().any(|current| current == &value) {
        values.push(value);
    }
}

fn inspect_scene_value(value: &Value, capabilities: &mut SceneCapabilities) {
    match value {
        Value::Array(values) => values
            .iter()
            .for_each(|value| inspect_scene_value(value, capabilities)),
        Value::Object(values) => {
            if let Some(kind) = values.get("type").and_then(Value::as_str) {
                match kind.to_ascii_lowercase().as_str() {
                    "image" | "sprite" | "imageeffect" => capabilities.image_layers += 1,
                    "text" | "textlayer" => capabilities.text_layers += 1,
                    "particle" | "particles" | "particleemitter" => {
                        capabilities.particle_layers += 1
                    }
                    "model" | "model3d" => capabilities.model_layers += 1,
                    "audio" | "sound" => capabilities.audio_layers += 1,
                    _ => {}
                }
            }
            for (key, child) in values {
                let key = key.to_ascii_lowercase();
                capabilities.has_timeline_animations |=
                    key.contains("timeline") || key.contains("animation");
                capabilities.has_scene_scripts |= key.contains("script");
                capabilities.has_custom_shaders |= key.contains("shader");
                capabilities.has_post_processing |=
                    key.contains("postprocess") || key.contains("post-processing");
                if key.contains("blend") {
                    if let Some(value) = child.as_str() {
                        push_unique(&mut capabilities.blend_modes, value.to_ascii_lowercase());
                    }
                }
                inspect_scene_value(child, capabilities);
            }
        }
        _ => {}
    }
}

fn asset_kind(path: &str) -> &'static str {
    match Path::new(path)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "tex" => "texture",
        "png" | "jpg" | "jpeg" | "gif" | "webp" => "image",
        "mp4" | "webm" | "ogv" => "video",
        "mdl" | "obj" | "fbx" => "model",
        "js" | "ts" | "lua" => "script",
        "json" => "json",
        "wav" | "mp3" | "ogg" => "audio",
        _ => "other",
    }
}

fn build_scene_manifest(
    root: &Path,
    cache_key: String,
    package: PkgManifest,
) -> CachedSceneManifest {
    let mut capabilities = SceneCapabilities::default();
    let mut diagnostics = Vec::new();
    let mut assets = Vec::with_capacity(package.entries.len());
    for entry in &package.entries {
        let kind = asset_kind(&entry.path);
        let texture = if kind == "texture" {
            match safe_output_path(root, &entry.path)
                .ok()
                .and_then(|path| fs::read(path).ok())
                .map(|bytes| inspect_tex(&bytes))
            {
                Some(Ok(descriptor)) => {
                    push_unique(
                        &mut capabilities.texture_formats,
                        texture_format_name(&descriptor.format),
                    );
                    Some(descriptor)
                }
                Some(Err(error)) => {
                    diagnostics.push(SceneDiagnostic {
                        code: "TextureMetadataUnreadable".to_string(),
                        severity: "warning".to_string(),
                        message: format!("无法读取纹理 {} 的 TEX 元数据：{error}", entry.path),
                    });
                    None
                }
                None => {
                    diagnostics.push(SceneDiagnostic {
                        code: "TextureAssetMissing".to_string(),
                        severity: "warning".to_string(),
                        message: format!("无法读取已解包纹理：{}", entry.path),
                    });
                    None
                }
            }
        } else {
            None
        };
        capabilities.has_video_textures |= kind == "video";
        assets.push(SceneAsset {
            path: entry.path.clone(),
            kind: kind.to_string(),
            size: entry.size,
            texture,
        });
    }
    let scene_json = find_scene_json(root, &package);
    let mut scene_version = None;
    if let Some(path) = &scene_json {
        match fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        {
            Some(scene) => {
                scene_version = scene.get("version").and_then(Value::as_u64);
                inspect_scene_value(&scene, &mut capabilities);
            }
            None => diagnostics.push(SceneDiagnostic {
                code: "SceneJsonUnreadable".to_string(),
                severity: "error".to_string(),
                message: "scene.json 不是可解析的 JSON".to_string(),
            }),
        }
    } else {
        diagnostics.push(SceneDiagnostic {
            code: "SceneJsonMissing".to_string(),
            severity: "error".to_string(),
            message: "PKG 中未找到 scene.json".to_string(),
        });
    }
    let project = fs::read(root.join("project.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .unwrap_or(Value::Null);
    let project_id = ["workshopid", "workshopId", "id"]
        .into_iter()
        .find_map(|key| project.get(key))
        .and_then(|value| {
            value
                .as_str()
                .map(str::to_owned)
                .or_else(|| value.as_u64().map(|value| value.to_string()))
        });
    let mut unsupported_features = vec![
        "Static Scene renderer is not enabled yet; preview fallback remains active".to_string(),
    ];
    if capabilities.has_scene_scripts {
        unsupported_features.push("SceneScript".to_string());
    }
    if capabilities.has_custom_shaders {
        unsupported_features.push("Custom shaders".to_string());
    }
    if capabilities.particle_layers > 0 {
        unsupported_features.push("Particle layers".to_string());
    }
    if capabilities.model_layers > 0 {
        unsupported_features.push("3D model layers".to_string());
    }
    if capabilities.has_video_textures {
        unsupported_features.push("Video textures".to_string());
    }
    let level = if scene_json.is_some() {
        "preview-only"
    } else {
        "failed"
    }
    .to_string();
    CachedSceneManifest {
        manifest_version: SCENE_MANIFEST_VERSION,
        source: SceneSource {
            package_hash: cache_key.clone(),
            package_version: package.magic.clone(),
            project_id,
            scene_version,
        },
        scene_json_path: scene_json.map(|path| normalized_path(&path)),
        cache_key,
        package,
        assets,
        capabilities,
        compatibility: SceneCompatibility {
            level,
            supported_features: vec![
                "PKG extraction".to_string(),
                "Asset inventory".to_string(),
                "TEX metadata inspection".to_string(),
            ],
            unsupported_features,
            warnings: diagnostics,
        },
    }
}

fn copy_scene_metadata(project: &Path, destination: &Path) -> Result<Option<PathBuf>, String> {
    let project_json = project.join("project.json");
    let manifest = fs::read(&project_json)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .unwrap_or(Value::Null);
    if project_json.is_file() {
        fs::copy(&project_json, destination.join("project.json"))
            .map_err(|error| format!("复制 project.json 失败：{error}"))?;
    }
    let Some(preview) = find_preview_path(project, &manifest) else {
        return Ok(None);
    };
    let file_name = preview
        .file_name()
        .ok_or_else(|| "预览文件名无效".to_string())?;
    let copied = destination.join(file_name);
    fs::copy(preview, &copied).map_err(|error| format!("复制场景预览失败：{error}"))?;
    Ok(Some(copied))
}

fn prepare_scene_sync(
    app: &AppHandle,
    wallpaper_directory: String,
) -> Result<PreparedScene, String> {
    let project = canonical_directory(wallpaper_directory)?;
    let package_path = project.join("scene.pkg");
    if !package_path.is_file() {
        return Err("未找到 scene.pkg".to_string());
    }
    let cache_key = hash_file(&package_path)?;
    let cache_base = app
        .path()
        .app_cache_dir()
        .map_err(|error| format!("无法确定场景缓存目录：{error}"))?
        .join("wallpaper-scenes");
    let final_dir = cache_base.join(&cache_key);
    let manifest_path = final_dir.join("scene-manifest.json");

    let cache_is_current = fs::read(&manifest_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|manifest| manifest.get("manifestVersion").and_then(Value::as_u64))
        .is_some_and(|version| version == SCENE_MANIFEST_VERSION as u64);
    if !cache_is_current {
        fs::create_dir_all(&cache_base)
            .map_err(|error| format!("无法创建场景缓存目录：{error}"))?;
        let temporary_dir = cache_base.join(format!(".{cache_key}.extracting"));
        if temporary_dir.exists() {
            fs::remove_dir_all(&temporary_dir)
                .map_err(|error| format!("无法清理未完成的场景缓存：{error}"))?;
        }
        let result = (|| -> Result<(), String> {
            let package = extract_pkg(&package_path, &temporary_dir)?;
            copy_scene_metadata(&project, &temporary_dir)?;
            let cache_manifest = build_scene_manifest(&temporary_dir, cache_key.clone(), package);
            let file = File::create(temporary_dir.join("scene-manifest.json"))
                .map_err(|error| format!("无法创建场景清单：{error}"))?;
            serde_json::to_writer_pretty(BufWriter::new(file), &cache_manifest)
                .map_err(|error| format!("无法写入场景清单：{error}"))?;
            Ok(())
        })();
        if let Err(error) = result {
            let _ = fs::remove_dir_all(&temporary_dir);
            return Err(error);
        }
        if final_dir.exists() {
            fs::remove_dir_all(&final_dir)
                .map_err(|error| format!("无法替换损坏的场景缓存：{error}"))?;
        }
        fs::rename(&temporary_dir, &final_dir)
            .map_err(|error| format!("无法完成场景缓存：{error}"))?;
    }

    let package: CachedSceneManifest = serde_json::from_slice(
        &fs::read(&manifest_path).map_err(|error| format!("无法读取场景清单：{error}"))?,
    )
    .map_err(|error| format!("场景清单格式无效：{error}"))?;
    let preview_path = ["preview.jpg", "preview.jpeg", "preview.png", "preview.gif"]
        .into_iter()
        .map(|name| final_dir.join(name))
        .find(|path| path.is_file())
        .map(|path| normalized_path(&path));
    Ok(PreparedScene {
        cache_key,
        root_dir: normalized_path(&final_dir),
        scene_json_path: package.scene_json_path,
        preview_path,
        manifest_path: normalized_path(&manifest_path),
        compatibility: package.compatibility,
    })
}

#[tauri::command]
pub async fn prepare_scene_wallpaper(
    app: AppHandle,
    wallpaper_directory: String,
) -> Result<PreparedScene, String> {
    tauri::async_runtime::spawn_blocking(move || prepare_scene_sync(&app, wallpaper_directory))
        .await
        .map_err(|error| format!("场景资源准备任务失败：{error}"))?
}

const BRIDGE_SCRIPT: &str = r#"<script>(()=>{const listeners={};window.wallpaperRegisterAudioListener=fn=>listeners.audio=fn;window.wallpaperRegisterMediaStatusListener=fn=>listeners.mediaStatus=fn;window.wallpaperRegisterMediaPropertiesListener=fn=>listeners.mediaProperties=fn;window.wallpaperRegisterMediaPlaybackListener=fn=>listeners.mediaPlayback=fn;window.wallpaperRegisterMediaTimelineListener=fn=>listeners.mediaTimeline=fn;window.wallpaperRegisterMediaThumbnailListener=fn=>listeners.mediaThumbnail=fn;window.addEventListener('message',event=>{const data=event.data;if(!data||data.__nanoVisual!==true)return;try{if(data.type==='audio'&&listeners.audio)listeners.audio(data.value);else if(data.type==='media'){listeners.mediaStatus?.({enabled:true});listeners.mediaProperties?.(data.properties);listeners.mediaPlayback?.({state:data.playing?1:2});listeners.mediaTimeline?.(data.timeline);if(data.thumbnail)listeners.mediaThumbnail?.(data.thumbnail);}}catch(error){console.error('[NanoMusic wallpaper bridge]',error);}});window.parent.postMessage({__nanoVisualReady:true},'*');})();</script>"#;

fn mime_type(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "ogg" | "ogv" => "video/ogg",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "wasm" => "application/wasm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        _ => "application/octet-stream",
    }
}

fn protocol_error(status: http::StatusCode, message: &str) -> http::Response<Vec<u8>> {
    http::Response::builder()
        .status(status)
        .header(http::header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(message.as_bytes().to_vec())
        .unwrap()
}

pub fn serve_visual_resource(
    app: &AppHandle,
    request: http::Request<Vec<u8>>,
) -> http::Response<Vec<u8>> {
    let path = request.uri().path().trim_start_matches('/');
    let mut parts = path.splitn(2, '/');
    let Some(id) = parts.next().filter(|value| !value.is_empty()) else {
        return protocol_error(http::StatusCode::BAD_REQUEST, "missing visual id");
    };
    let Some(relative_value) = parts
        .next()
        .and_then(decode_uri_path)
        .as_deref()
        .and_then(safe_relative_path)
    else {
        return protocol_error(http::StatusCode::BAD_REQUEST, "invalid resource path");
    };
    let connection = match database(app) {
        Ok(value) => value,
        Err(error) => return protocol_error(http::StatusCode::INTERNAL_SERVER_ERROR, &error),
    };
    let project_directory: String = match connection.query_row(
        "SELECT project_directory FROM visual_resources WHERE id=?1 AND kind='web'",
        params![id],
        |row| row.get(0),
    ) {
        Ok(value) => value,
        Err(_) => return protocol_error(http::StatusCode::NOT_FOUND, "visual resource not found"),
    };
    let project = match fs::canonicalize(project_directory) {
        Ok(value) => value,
        Err(_) => return protocol_error(http::StatusCode::NOT_FOUND, "visual directory missing"),
    };
    let file = match project.join(relative_value).canonicalize() {
        Ok(value) => value,
        Err(_) => return protocol_error(http::StatusCode::NOT_FOUND, "file not found"),
    };
    if !file.starts_with(&project) || !file.is_file() {
        return protocol_error(http::StatusCode::FORBIDDEN, "resource outside project");
    }
    let mut body = match fs::read(&file) {
        Ok(value) => value,
        Err(_) => return protocol_error(http::StatusCode::NOT_FOUND, "file unreadable"),
    };
    let mime = mime_type(&file);
    if mime.starts_with("text/html") {
        if let Ok(mut html) = String::from_utf8(body.clone()) {
            if let Some(index) = html.to_ascii_lowercase().find("<head>") {
                html.insert_str(index + 6, BRIDGE_SCRIPT);
            } else {
                html.insert_str(0, BRIDGE_SCRIPT);
            }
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
        fs::write(
            video.join("project.json"),
            r#"{"type":"video","title":"Video Test","file":"loop.mp4"}"#,
        )
        .unwrap();
        assert_eq!(
            scan_manifest(&video.join("project.json")).unwrap().kind,
            "video"
        );

        let scene = fixture("scene");
        fs::write(scene.join("scene.pkg"), [0_u8; 4]).unwrap();
        fs::write(
            scene.join("project.json"),
            r#"{"type":"scene","title":"Scene Test","file":"scene.json"}"#,
        )
        .unwrap();
        let scanned_scene = scan_manifest(&scene.join("project.json")).unwrap();
        assert_eq!(scanned_scene.kind, "scene");
        assert_eq!(scanned_scene.entry_file, "scene.pkg");

        fs::remove_dir_all(web).unwrap();
        fs::remove_dir_all(video).unwrap();
        fs::remove_dir_all(scene).unwrap();
    }

    #[test]
    fn ignores_unsupported_and_unsafe_projects() {
        let scene = fixture("scene");
        fs::write(scene.join("scene.json"), "{}").unwrap();
        fs::write(
            scene.join("project.json"),
            r#"{"type":"scene","title":"Scene","file":"scene.json"}"#,
        )
        .unwrap();
        assert!(scan_manifest(&scene.join("project.json")).is_none());

        let unsafe_project = fixture("unsafe");
        fs::write(
            unsafe_project.join("project.json"),
            r#"{"type":"web","title":"Unsafe","file":"../index.html"}"#,
        )
        .unwrap();
        assert!(scan_manifest(&unsafe_project.join("project.json")).is_none());

        fs::remove_dir_all(scene).unwrap();
        fs::remove_dir_all(unsafe_project).unwrap();
    }

    #[test]
    fn compatibility_manifest_reports_scene_capabilities_and_texture_diagnostics() {
        let root = fixture("compatibility");
        fs::write(
            root.join("scene.json"),
            r#"{"version":2,"objects":[{"id":"cover","type":"image"}],"script":"ignored"}"#,
        )
        .unwrap();
        fs::write(root.join("materials.tex"), b"not a tex container").unwrap();
        let package = PkgManifest {
            magic: "PKGV0022".to_string(),
            entries: vec![
                crate::scene_pkg::PkgEntry {
                    path: "scene.json".to_string(),
                    offset: 0,
                    size: 1,
                },
                crate::scene_pkg::PkgEntry {
                    path: "materials.tex".to_string(),
                    offset: 1,
                    size: 1,
                },
            ],
        };

        let manifest = build_scene_manifest(&root, "test-hash".to_string(), package);
        assert_eq!(manifest.manifest_version, SCENE_MANIFEST_VERSION);
        assert_eq!(manifest.source.scene_version, Some(2));
        assert_eq!(manifest.capabilities.image_layers, 1);
        assert!(manifest.capabilities.has_scene_scripts);
        assert!(manifest
            .compatibility
            .warnings
            .iter()
            .any(|warning| warning.code == "TextureMetadataUnreadable"));

        fs::remove_dir_all(root).unwrap();
    }
}
