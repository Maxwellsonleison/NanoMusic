use std::{
    collections::{hash_map::DefaultHasher, HashMap, HashSet},
    fs,
    fs::File,
    hash::{Hash, Hasher},
    io::{BufWriter, Read, Write},
    path::{Component, Path, PathBuf},
    sync::{Mutex, OnceLock},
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
    scene_tex::{
        decode_tex, inspect_tex, write_debug_preview, DecodedTexture, TextureDescriptor,
        TextureAnimationDescriptor, TextureAnimationFrame, TextureFormat, DECODER_SCHEMA_VERSION,
    },
};

const MANIFEST_LIMIT: u64 = 1024 * 1024;
// v15 adds external font dependency resolution.  Bump the manifest rather
// than relying on a renderer restart: old cache entries otherwise have a
// valid package hash but no font asset record to hand to FontFace.
// TEXB0002 texture metadata is decoded differently from newer TEXB blocks.
// Bump the cache schema so previously recorded decode-failed external assets
// are re-inspected rather than silently reusing stale descriptors.
// v18 recursively includes bounded particle-child preset dependencies.  The
// extracted package already contains these JSON files, but old caches only
// returned presets referenced directly by scene objects, making eventspawn
// children appear as missing at the renderer boundary.
// v20 preflights packaged fonts for the Chromium/OTS ABI and records the
// cache-relative repaired copy when a vhea 1.1 header needs normalization.
// v21 records the exact resolved Wallpaper Engine shader source for standard
// effects.  Their logical path is `shaders/effects/*.frag`, whereas the
// installed engine stores them below `effects/<bundle>/shaders/`; stale
// manifests must not keep reporting those sources as opaque builtins.
// v22 promotes `sampler2D` metadata defaults declared in package and engine
// shader sources into ordinary texture dependencies.  Without that, effects
// such as watercaustics and shimmer can see their engine-owned pattern/gradient
// maps at native runtime but appear to the webview as missing auxiliary slots.
// v23 resolves the scene document from project.json's declared entry. Template
// projects such as gifscene.pkg contain gifscene.json rather than scene.json;
// stale v22 caches therefore contain a valid package but a null scene root.
// v24 corrects the OpenType Version16Dot16 marker for vhea 1.1. The standard
// value is 0x00011000 (not the integer-looking 0x00010001); stale v23 caches
// incorrectly reject valid packaged fonts such as MiSans Heavy.
// v27 resolves depth-tested solid models and Mac embedded AVC level-6 cache surfaces.
// Windows v28 omitted system samplers. Rebuild those manifests on next use.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
const SCENE_MANIFEST_VERSION: u32 = 28;
#[cfg(any(target_os = "macos", target_os = "windows"))]
const SCENE_MANIFEST_VERSION: u32 = 30;

/// Scene preparation is normally invoked from a React effect. Development
/// StrictMode may invoke that effect twice, so two blocking tasks can prepare
/// the same cache key concurrently. Keep the cache check/extract/commit
/// transaction serialized inside this process. The extraction directory also
/// carries a process/time nonce below so independent NanoMusic processes never
/// write into the same temporary tree.
static SCENE_CACHE_PREPARE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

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

#[cfg(windows)]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SceneGpuMemory {
    name: String,
    available_bytes: u64,
}

#[cfg(windows)]
fn scene_gpu_memory() -> Vec<SceneGpuMemory> {
    use windows::core::Interface;
    use windows::Win32::Graphics::Dxgi::{
        CreateDXGIFactory1, IDXGIAdapter3, IDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE,
        DXGI_MEMORY_SEGMENT_GROUP_LOCAL, DXGI_QUERY_VIDEO_MEMORY_INFO,
    };

    // Query at Scene load. WebView2 can select a different adapter on hybrid
    // machines, so leave matching the actual WebGL renderer to the client.
    let mut adapters = Vec::new();
    unsafe {
        let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory1>() else {
            return adapters;
        };
        for index in 0.. {
            let Ok(adapter) = factory.EnumAdapters1(index) else {
                break;
            };
            let Ok(desc) = adapter.GetDesc1() else {
                continue;
            };
            if desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0
                || desc.DedicatedVideoMemory == 0
            {
                continue;
            }
            let Ok(adapter) = adapter.cast::<IDXGIAdapter3>() else {
                continue;
            };
            let mut memory = DXGI_QUERY_VIDEO_MEMORY_INFO::default();
            if adapter
                .QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &mut memory)
                .is_err()
            {
                continue;
            }
            let end = desc.Description.iter().position(|&ch| ch == 0)
                .unwrap_or(desc.Description.len());
            adapters.push(SceneGpuMemory {
                name: String::from_utf16_lossy(&desc.Description[..end]),
                available_bytes: memory.Budget.saturating_sub(memory.CurrentUsage)
                    .min(desc.DedicatedVideoMemory as u64),
            });
        }
    }
    adapters
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedScene {
    #[cfg(windows)]
    gpu_memory: Vec<SceneGpuMemory>,
    cache_key: String,
    root_dir: String,
    scene_json_path: Option<String>,
    preview_path: Option<String>,
    manifest_path: String,
    compatibility: SceneCompatibility,
    manifest: CachedSceneManifest,
    scene: Option<Value>,
    particle_presets: HashMap<String, Value>,
    project_properties: HashMap<String, Value>,
    asset_roots: Vec<SceneAssetRoot>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedSceneManifest {
    #[serde(default)]
    manifest_version: u32,
    decoder_schema_version: u32,
    conversion_profile: String,
    cache_key: String,
    package: PkgManifest,
    scene_json_path: Option<String>,
    source: SceneSource,
    assets: Vec<SceneAsset>,
    capabilities: SceneCapabilities,
    compatibility: SceneCompatibility,
    #[serde(default)]
    dependencies: SceneDependencies,
    #[serde(default)]
    asset_resolutions: Vec<SceneAssetResolution>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SceneSource {
    package_hash: String,
    package_version: String,
    project_id: Option<String>,
    scene_version: Option<u64>,
    asset_root_fingerprint: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SceneAsset {
    path: String,
    kind: String,
    size: u64,
    texture: Option<TextureDescriptor>,
    texture_cache_key: Option<String>,
    debug_previews: Vec<String>,
    #[serde(default)]
    provenance: Option<SceneAssetProvenance>,
    /// An absolute external path or cache-relative compatibility copy for an
    /// already-resolved local asset. The webview reads both through Tauri's
    /// local asset protocol; original engine assets remain immutable.
    #[serde(skip_serializing_if = "Option::is_none")]
    resolved_path: Option<String>,
    /// False only when a packaged font failed native WebView compatibility
    /// preflight. The frontend must then use its deterministic system fallback
    /// instead of asking Chromium's OTS parser to repeatedly decode it.
    #[serde(skip_serializing_if = "Option::is_none")]
    font_web_compatible: Option<bool>,
}

/// Only filesystem roots explicitly configured by the user or discovered from
/// a local Steam installation are searched.  We never download, copy or
/// redistribute Wallpaper Engine assets; decoded previews are derived cache
/// data required by the renderer.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneAssetRoot {
    path: String,
    source: String,
    available: bool,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SceneAssetProvenance {
    source: String,
    logical_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    content_hash: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SceneAssetResolution {
    path: String,
    status: String,
    #[serde(default)]
    roles: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    content_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SceneDependencies {
    materials: Vec<MaterialDependency>,
    #[serde(default)]
    effects: Vec<EffectDependency>,
    nodes: Vec<NodeDependency>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct MaterialDependency {
    path: String,
    blend_mode: String,
    #[serde(default)]
    sprite_sheet: bool,
    textures: Vec<TextureReference>,
    shaders: Vec<ShaderReference>,
    #[serde(default)]
    passes: Vec<MaterialPassDependency>,
    referenced_by_nodes: Vec<String>,
}

/// A material pass is retained independently from the flattened texture list.
/// The latter exists for inspection and legacy callers only; it is not enough
/// to decide whether a material can safely be rendered as a single raster.
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct MaterialPassDependency {
    index: usize,
    shader: Option<String>,
    blend_mode: String,
    textures: Vec<TextureReference>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    user_textures: Vec<TextureReference>,
    #[serde(default)]
    combos: serde_json::Map<String, Value>,
    #[serde(default)]
    constants: serde_json::Map<String, Value>,
    #[serde(default)]
    clear: Option<Value>,
    #[serde(default)]
    input: Option<String>,
    target: Option<String>,
    #[serde(default)]
    color_space: Option<String>,
}

/// Wallpaper Engine effects are render programs, not just lists of material
/// dependencies. Retain their named framebuffers and pass routing verbatim so
/// the client can compile `previous`, target sequences and copy/swap commands
/// into a versioned render graph.
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct EffectDependency {
    path: String,
    #[serde(default)]
    replacement_key: Option<String>,
    #[serde(default)]
    framebuffers: Vec<EffectFramebufferDependency>,
    #[serde(default)]
    passes: Vec<EffectPassDependency>,
    #[serde(default)]
    dependencies: Vec<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct EffectFramebufferDependency {
    name: String,
    #[serde(default)]
    format: Option<String>,
    #[serde(default)]
    scale: Option<Value>,
    #[serde(default)]
    fit: Option<Value>,
    #[serde(default)]
    unique: Option<bool>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct EffectPassDependency {
    index: usize,
    #[serde(default)]
    material: Option<String>,
    #[serde(default)]
    command: Option<String>,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    target: Option<String>,
    #[serde(default)]
    compose: bool,
    #[serde(default)]
    binds: Vec<EffectPassBindDependency>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct EffectPassBindDependency {
    index: usize,
    name: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct EffectInstanceDependency {
    index: usize,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    name: Option<String>,
    file: String,
    #[serde(default)]
    visible: Option<Value>,
    #[serde(default)]
    passes: Vec<EffectPassOverrideDependency>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct EffectPassOverrideDependency {
    index: usize,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    visible: Option<Value>,
    #[serde(default)]
    combos: serde_json::Map<String, Value>,
    #[serde(default)]
    constants: serde_json::Map<String, Value>,
    #[serde(default)]
    textures: Vec<TextureReference>,
    #[serde(default)]
    user_textures: Vec<TextureReference>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct TextureReference {
    path: String,
    slot: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ShaderReference {
    path: String,
    source: String,
    role: String,
    /// Canonical external shader path when a standard engine effect source
    /// was resolved from an explicitly discovered/configured asset root.
    /// Package shaders keep their logical path and do not need this field.
    #[serde(skip_serializing_if = "Option::is_none")]
    resolved_path: Option<String>,
}

/// Normalized model semantics used by the graph compiler. Wallpaper Engine
/// ships a few virtual models outside `scene.pkg`; retaining only their path
/// makes those layers look like broken images because they intentionally have
/// no albedo texture.
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelDependency {
    kind: String,
    source: String,
    #[serde(default)]
    material: Option<String>,
    solid_layer: bool,
    fullscreen: bool,
    passthrough: bool,
    autosize: bool,
    no_padding: bool,
    #[serde(default)]
    width: Option<f64>,
    #[serde(default)]
    height: Option<f64>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct NodeDependency {
    id: String,
    name: String,
    resource_path: Option<String>,
    #[serde(default)]
    puppet_path: Option<String>,
    visual_kind: String,
    #[serde(default)]
    crop_offset: Option<[f64; 2]>,
    #[serde(default)]
    model: Option<ModelDependency>,
    materials: Vec<String>,
    shaders: Vec<String>,
    #[serde(default)]
    effects: Vec<EffectInstanceDependency>,
    compatibility: String,
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("创建缓存目录失败：{error}"))?;
    }
    let temporary = path.with_extension(format!(
        "{}.tmp",
        path.extension()
            .and_then(|value| value.to_str())
            .unwrap_or("bin")
    ));
    let mut file =
        File::create(&temporary).map_err(|error| format!("创建缓存临时文件失败：{error}"))?;
    file.write_all(bytes)
        .map_err(|error| format!("写入缓存临时文件失败：{error}"))?;
    file.flush()
        .map_err(|error| format!("刷新缓存临时文件失败：{error}"))?;
    fs::rename(&temporary, path).map_err(|error| format!("提交缓存文件失败：{error}"))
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

#[derive(Clone)]
struct ResolvedAssetRoot {
    path: PathBuf,
    source: String,
}

fn asset_root_candidates(directory: &Path) -> Vec<PathBuf> {
    let mut candidates = vec![directory.to_path_buf()];
    candidates.push(directory.join("assets"));
    candidates.push(
        directory
            .join("steamapps")
            .join("common")
            .join("wallpaper_engine")
            .join("assets"),
    );
    candidates
}

fn normalize_asset_root(directory: &Path) -> Option<PathBuf> {
    asset_root_candidates(directory)
        .into_iter()
        .find_map(|candidate| {
            let canonical = fs::canonicalize(candidate).ok()?;
            // An asset root has at least one of the established top-level WPE
            // namespaces. Avoid treating an arbitrary configured directory as a
            // recursive search root.
            (canonical.join("materials").is_dir()
                || canonical.join("models").is_dir()
                || canonical.join("particle").is_dir())
            .then_some(canonical)
        })
}

fn configured_scene_asset_paths(app: &AppHandle) -> Result<Vec<PathBuf>, String> {
    let connection = database(app)?;
    let mut statement = connection
        .prepare("SELECT path FROM scene_asset_roots ORDER BY added_at_ms, path")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?;
    Ok(rows.filter_map(Result::ok).map(PathBuf::from).collect())
}

fn registry_query_path(output: &str) -> Option<PathBuf> {
    output.lines().find_map(|line| {
        let marker = line.find("REG_SZ")?;
        let value = line[marker + "REG_SZ".len()..].trim();
        (!value.is_empty()).then(|| PathBuf::from(value))
    })
}

#[cfg(windows)]
fn windows_registry_steam_roots() -> Vec<PathBuf> {
    use std::os::windows::process::CommandExt;

    // A packaged NanoMusic executable uses the Windows GUI subsystem and has
    // no parent console. Starting the console-subsystem `reg.exe` normally
    // creates a short-lived visible window for every query. Scene preparation
    // resolves the engine asset roots, so switching wallpapers used to flash
    // three console windows. Suppress the child window and retain the result
    // for this process: Steam's install root cannot meaningfully change while
    // NanoMusic is running.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    static ROOTS: OnceLock<Vec<PathBuf>> = OnceLock::new();

    ROOTS
        .get_or_init(|| {
            let mut roots = Vec::new();
            for (key, value) in [
                (r"HKCU\Software\Valve\Steam", "SteamPath"),
                (r"HKLM\SOFTWARE\Valve\Steam", "InstallPath"),
                (r"HKLM\SOFTWARE\WOW6432Node\Valve\Steam", "InstallPath"),
            ] {
                let mut command = std::process::Command::new("reg");
                command
                    .args(["query", key, "/v", value])
                    .creation_flags(CREATE_NO_WINDOW);
                let Ok(output) = command.output() else {
                    continue;
                };
                if output.status.success() {
                    if let Some(path) =
                        registry_query_path(&String::from_utf8_lossy(&output.stdout))
                    {
                        roots.push(path);
                    }
                }
            }
            roots
        })
        .clone()
}

#[cfg(not(windows))]
fn windows_registry_steam_roots() -> Vec<PathBuf> {
    Vec::new()
}

fn steam_installation_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for variable in ["PROGRAMFILES(X86)", "PROGRAMFILES"] {
        if let Some(value) = std::env::var_os(variable) {
            roots.push(PathBuf::from(value).join("Steam"));
        }
    }
    roots.extend([
        PathBuf::from(r"C:\\Program Files (x86)\\Steam"),
        PathBuf::from(r"C:\\Program Files\\Steam"),
        PathBuf::from(r"C:\\Steam"),
    ]);
    roots.extend(windows_registry_steam_roots());
    let mut seen = HashSet::new();
    roots.retain(|root| seen.insert(normalized_path(root).to_ascii_lowercase()));
    roots
}

fn steam_library_roots(steam_root: &Path) -> Vec<PathBuf> {
    let mut libraries = vec![steam_root.to_path_buf()];
    let vdf = steam_root.join("steamapps").join("libraryfolders.vdf");
    let Ok(text) = fs::read_to_string(vdf) else {
        return libraries;
    };
    // Steam VDF escapes Windows separators as `\\`. We intentionally parse
    // only the `path` scalar rather than attempting to interpret arbitrary VDF.
    for line in text.lines() {
        let lower = line.to_ascii_lowercase();
        if !lower.contains("\"path\"") {
            continue;
        }
        let quoted: Vec<_> = line.split('"').collect();
        if let Some(index) = quoted
            .iter()
            .position(|value| value.eq_ignore_ascii_case("path"))
        {
            if let Some(value) = quoted.get(index + 2) {
                let value = value.replace("\\\\", "\\");
                if !value.trim().is_empty() {
                    libraries.push(PathBuf::from(value));
                }
            }
        }
    }
    libraries
}

fn resolved_scene_asset_roots(app: &AppHandle) -> Result<Vec<ResolvedAssetRoot>, String> {
    let mut roots = Vec::new();
    for steam_root in steam_installation_roots() {
        for library_root in steam_library_roots(&steam_root) {
            let assets = library_root
                .join("steamapps")
                .join("common")
                .join("wallpaper_engine")
                .join("assets");
            if let Some(path) = normalize_asset_root(&assets) {
                roots.push(ResolvedAssetRoot {
                    path,
                    source: "we-assets".to_string(),
                });
            }
        }
    }
    for configured in configured_scene_asset_paths(app)? {
        if let Some(path) = normalize_asset_root(&configured) {
            roots.push(ResolvedAssetRoot {
                path,
                source: "user-assets".to_string(),
            });
        }
    }
    let mut seen = HashSet::new();
    roots.retain(|root| seen.insert(normalized_path(&root.path).to_ascii_lowercase()));
    // The manifest may legitimately resolve a font or other non-converted
    // asset from a locally installed WPE assets root.  Tauri's asset protocol
    // has a separate scope from filesystem permissions, so grant that exact
    // validated root before returning a URL to the webview.  `roots` cannot
    // contain arbitrary paths: normalize_asset_root requires established WPE
    // namespaces and configured roots are canonicalized first.
    let asset_scope = app.asset_protocol_scope();
    for root in &roots {
        asset_scope
            .allow_directory(&root.path, true)
            .map_err(|error| format!("无法授权本机 Wallpaper Engine 资产目录：{error}"))?;
    }
    Ok(roots)
}

fn asset_root_fingerprint(roots: &[ResolvedAssetRoot]) -> String {
    let mut hasher = blake3::Hasher::new();
    for root in roots {
        hasher.update(root.source.as_bytes());
        hasher.update(&[0]);
        hasher.update(normalized_path(&root.path).to_ascii_lowercase().as_bytes());
        hasher.update(&[0]);
    }
    hasher.finalize().to_hex().to_string()
}

fn resolve_external_asset(
    roots: &[ResolvedAssetRoot],
    logical_path: &str,
) -> Option<(PathBuf, String)> {
    let relative = safe_relative_path(&logical_path.replace('\\', "/"))?;
    for root in roots {
        let candidate = root.path.join(&relative);
        let Ok(canonical) = fs::canonicalize(candidate) else {
            continue;
        };
        if canonical.starts_with(&root.path) && canonical.is_file() {
            return Some((canonical, root.source.clone()));
        }
    }
    None
}

/// Resolve a shader stage owned by the installed Wallpaper Engine runtime.
///
/// Material JSON uses a stable logical name such as
/// `shaders/effects/twirl.frag`.  Some engine headers live directly under
/// `assets/shaders`, but effect stages are bundled at
/// `assets/effects/<bundle>/shaders/<logical-name>`.  Keep that physical
/// layout knowledge at the asset boundary, so the render graph only ever sees
/// a normal source URL and never branches on an individual effect name.
fn resolve_external_shader_asset(
    roots: &[ResolvedAssetRoot],
    logical_path: &str,
) -> Option<(PathBuf, String)> {
    if let Some(resolved) = resolve_external_asset(roots, logical_path) {
        return Some(resolved);
    }
    let relative = safe_relative_path(&logical_path.replace('\\', "/"))?;
    for root in roots {
        let effect_root = root.path.join("effects");
        let Ok(entries) = fs::read_dir(&effect_root) else {
            continue;
        };
        // Directory enumeration order is not a manifest contract. Sort the
        // bounded, direct effect-bundle candidates before resolving so a
        // duplicate source has deterministic provenance.
        let mut candidates = entries
            .flatten()
            .map(|entry| entry.path().join(&relative))
            .collect::<Vec<_>>();
        candidates.sort_by_key(|candidate| normalized_path(candidate).to_ascii_lowercase());
        for candidate in candidates {
            let Ok(canonical) = fs::canonicalize(candidate) else {
                continue;
            };
            if canonical.starts_with(&root.path) && canonical.is_file() {
                return Some((canonical, root.source.clone()));
            }
        }
    }
    None
}

/// Resolve a non-shader file nested inside one installed standard effect
/// bundle. Wallpaper Engine keeps, for example,
/// `materials/effects/twirl.json` beside that bundle's `effect.json`, rather
/// than directly under `assets/materials`. The caller still supplies an exact
/// logical path; this helper never infers an effect from a scene or node name.
fn resolve_external_effect_bundle_asset(
    roots: &[ResolvedAssetRoot],
    logical_path: &str,
) -> Option<(PathBuf, String)> {
    if let Some(resolved) = resolve_external_asset(roots, logical_path) {
        return Some(resolved);
    }
    let relative = safe_relative_path(&logical_path.replace('\\', "/"))?;
    for root in roots {
        let effect_root = root.path.join("effects");
        let Ok(entries) = fs::read_dir(&effect_root) else {
            continue;
        };
        let mut candidates = entries
            .flatten()
            .map(|entry| entry.path().join(&relative))
            .collect::<Vec<_>>();
        candidates.sort_by_key(|candidate| normalized_path(candidate).to_ascii_lowercase());
        for candidate in candidates {
            let Ok(canonical) = fs::canonicalize(candidate) else {
                continue;
            };
            if canonical.starts_with(&root.path) && canonical.is_file() {
                return Some((canonical, root.source.clone()));
            }
        }
    }
    None
}

#[tauri::command]
pub fn list_scene_asset_roots(app: AppHandle) -> Result<Vec<SceneAssetRoot>, String> {
    require_scene_diagnostics()?;
    let configured = configured_scene_asset_paths(&app)?;
    let mut result = Vec::new();
    for root in resolved_scene_asset_roots(&app)? {
        result.push(SceneAssetRoot {
            path: normalized_path(&root.path),
            source: root.source,
            available: true,
        });
    }
    for configured in configured {
        if normalize_asset_root(&configured).is_none() {
            result.push(SceneAssetRoot {
                path: normalized_path(&configured),
                source: "user-assets".to_string(),
                available: false,
            });
        }
    }
    Ok(result)
}

#[tauri::command]
pub fn add_scene_asset_root(
    app: AppHandle,
    directory: String,
) -> Result<Vec<SceneAssetRoot>, String> {
    require_scene_diagnostics()?;
    let directory = canonical_directory(directory)?;
    database(&app)?
        .execute(
            "INSERT OR REPLACE INTO scene_asset_roots(path, added_at_ms) VALUES (?1, ?2)",
            params![normalized_path(&directory), now_ms()],
        )
        .map_err(|error| error.to_string())?;
    list_scene_asset_roots(app)
}

#[tauri::command]
pub fn remove_scene_asset_root(
    app: AppHandle,
    directory: String,
) -> Result<Vec<SceneAssetRoot>, String> {
    require_scene_diagnostics()?;
    database(&app)?
        .execute(
            "DELETE FROM scene_asset_roots WHERE lower(path)=lower(?1)",
            params![directory],
        )
        .map_err(|error| error.to_string())?;
    list_scene_asset_roots(app)
}

pub(crate) fn safe_relative_path(value: &str) -> Option<PathBuf> {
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

/// Resolves the package belonging to a Wallpaper Engine scene project.
///
/// Most projects use `scene.json` / `scene.pkg`, but template-generated
/// projects legitimately use their own entry names (for example
/// `gifscene.json` / `gifscene.pkg`).  The entry is project metadata, not a
/// scene-specific convention, so derive the package name from it first and
/// retain `scene.pkg` only as the compatibility fallback.
fn scene_package_path(project: &Path, manifest: &Value) -> Option<(PathBuf, String)> {
    let declared = manifest
        .get("file")
        .and_then(Value::as_str)
        .and_then(safe_relative_path);
    let mut candidates = Vec::new();
    if let Some(mut package) = declared {
        package.set_extension("pkg");
        candidates.push(package);
    }
    // Older exports may omit `file`, and a few valid projects keep the
    // traditional package name despite declaring another JSON entry.
    candidates.push(PathBuf::from("scene.pkg"));

    candidates.into_iter().find_map(|relative| {
        let candidate = project.join(&relative).canonicalize().ok()?;
        if !candidate.starts_with(project) || !candidate.is_file() {
            return None;
        }
        Some((candidate, relative.to_string_lossy().replace('\\', "/")))
    })
}

fn supported_visual_kinds(kinds: Option<Vec<String>>) -> HashSet<String> {
    const ALL: [&str; 3] = ["video", "scene", "web"];
    match kinds {
        None => ALL.into_iter().map(str::to_owned).collect(),
        Some(kinds) => kinds
            .into_iter()
            .map(|kind| kind.to_ascii_lowercase())
            .filter(|kind| ALL.contains(&kind.as_str()))
            .collect(),
    }
}

fn scan_manifest_with_kinds(
    manifest_path: &Path,
    allowed_kinds: &HashSet<String>,
) -> Option<ScannedVisual> {
    if fs::metadata(manifest_path).ok()?.len() > MANIFEST_LIMIT {
        return None;
    }
    let project = manifest_path.parent()?.canonicalize().ok()?;
    let manifest: Value = serde_json::from_slice(&fs::read(manifest_path).ok()?).ok()?;
    let kind = manifest.get("type")?.as_str()?.to_ascii_lowercase();
    if !allowed_kinds.contains(&kind) {
        return None;
    }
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
            let (package, entry_file) = scene_package_path(&project, &manifest)?;
            (entry_file, modified_ms(&package))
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

#[cfg(test)]
fn scan_manifest(manifest_path: &Path) -> Option<ScannedVisual> {
    scan_manifest_with_kinds(manifest_path, &supported_visual_kinds(None))
}

fn scan_root(root: &Path, allowed_kinds: &HashSet<String>) -> Vec<ScannedVisual> {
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
        .filter_map(|entry| scan_manifest_with_kinds(entry.path(), allowed_kinds))
        .collect()
}

pub(crate) fn web_url(id: &str, entry_file: &str) -> String {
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

/// Stores a bounded, renderer-produced diagnostic snapshot.  The frontend
/// supplies only structured state; it never controls the destination path.
/// Keeping this outside the Workshop cache makes development traces available
/// after the WebView has been closed without polluting source assets.
#[tauri::command]
pub fn write_scene_trace(app: AppHandle, trace: Value) -> Result<String, String> {
    require_scene_diagnostics()?;
    const MAX_TRACE_BYTES: usize = 512 * 1024;
    let payload = serde_json::to_vec_pretty(&trace).map_err(|error| error.to_string())?;
    if payload.len() > MAX_TRACE_BYTES {
        return Err(format!("Scene trace exceeds {MAX_TRACE_BYTES} bytes"));
    }
    let cache_key = trace
        .get("cacheKey")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let safe_key: String = cache_key
        .chars()
        .filter(|character| {
            character.is_ascii_alphanumeric() || *character == '-' || *character == '_'
        })
        .take(96)
        .collect();
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("scene-traces");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let file_name = if safe_key.is_empty() {
        "unknown"
    } else {
        &safe_key
    };
    let path = directory.join(format!("{file_name}.json"));
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, payload).map_err(|error| error.to_string())?;
    fs::rename(&temporary, &path).map_err(|error| error.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// B3a acceptance capture: stores renderer-produced PNG/JSON artifacts under
/// `<cwd>/tests/.scene-acceptance/<scene-id>/` by default. An automated local
/// validation run may redirect the root with the process-owned absolute
/// `NANOMUSIC_SCENE_ACCEPTANCE_OUTPUT` path, keeping generated candidates out
/// of the repository. The frontend still supplies only sanitized leaf names.
#[tauri::command]
pub fn write_acceptance_artifact(
    scene_id: String,
    file_name: String,
    contents: Vec<u8>,
) -> Result<String, String> {
    let output_root =
        scene_acceptance_output_root(std::env::var_os("NANOMUSIC_SCENE_ACCEPTANCE_OUTPUT"))?;
    const MAX_ARTIFACT_BYTES: usize = 32 * 1024 * 1024;
    if contents.len() > MAX_ARTIFACT_BYTES {
        return Err(format!("验收产物超过 {MAX_ARTIFACT_BYTES} 字节"));
    }
    let sanitize = |value: &str| -> String {
        value
            .chars()
            .filter(|character| {
                character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.')
            })
            .take(128)
            .collect()
    };
    let safe_scene = sanitize(&scene_id);
    let safe_name = sanitize(&file_name);
    if crate::extensions::package::safe_path(&safe_scene).is_err()
        || crate::extensions::package::safe_path(&safe_name).is_err()
        || safe_name.starts_with('.')
    {
        return Err("验收产物名称不合法".to_string());
    }
    let allowed_extension = safe_name.rsplit('.').next().is_some_and(|extension| {
        matches!(
            extension.to_ascii_lowercase().as_str(),
            "png" | "json" | "txt" | "log"
        )
    });
    if !allowed_extension {
        return Err(format!("验收产物扩展名不允许：{safe_name}"));
    }
    let directory = output_root.join(&safe_scene);
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let path = directory.join(&safe_name);
    let temporary = path.with_extension("tmp");
    fs::write(&temporary, contents).map_err(|error| error.to_string())?;
    fs::rename(&temporary, &path).map_err(|error| error.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

fn require_scene_diagnostics() -> Result<(), String> {
    if cfg!(debug_assertions) || env!("NANOMUSIC_BUILD_SCENE_DIAGNOSTICS") == "1" {
        Ok(())
    } else {
        Err("Scene diagnostics require a diagnostic build".into())
    }
}

fn scene_acceptance_output_root(configured: Option<std::ffi::OsString>) -> Result<PathBuf, String> {
    if let Some(value) = configured {
        let path = PathBuf::from(value);
        return if path.is_absolute() {
            Ok(path)
        } else {
            Err("NANOMUSIC_SCENE_ACCEPTANCE_OUTPUT 必须是绝对路径".into())
        };
    }
    require_scene_diagnostics()?;
    // `tauri dev` can start in src-tauri. Locate the conformance fixture root.
    let mut root = std::env::current_dir().map_err(|error| error.to_string())?;
    for _ in 0..4 {
        if root.join("tests").join(".scene-fixtures").is_dir() {
            break;
        }
        if !root.pop() {
            break;
        }
    }
    Ok(root.join("tests").join(".scene-acceptance"))
}

#[tauri::command]
pub fn list_visual_resources(app: AppHandle) -> Result<Vec<VisualResource>, String> {
    list_resources(&database(&app)?)
}

#[tauri::command]
pub async fn scan_visual_directory(
    app: AppHandle,
    directory: String,
    kinds: Option<Vec<String>>,
) -> Result<Vec<VisualResource>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = canonical_directory(directory)?;
        let root_value = normalized_path(&root);
        let allowed_kinds = supported_visual_kinds(kinds);
        let scanned = scan_root(&root, &allowed_kinds);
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
pub async fn sync_visual_libraries(
    app: AppHandle,
    kinds: Option<Vec<String>>,
) -> Result<Vec<VisualResource>, String> {
    let allowed_kinds = supported_visual_kinds(kinds).into_iter().collect::<Vec<_>>();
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
            scan_visual_directory(app.clone(), root, Some(allowed_kinds.clone())).await?;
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
    let declared = fs::read(root.join("project.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|project| project.get("file").and_then(Value::as_str).map(str::to_owned))
        .and_then(|entry| safe_relative_path(&entry))
        .map(|entry| entry.to_string_lossy().replace('\\', "/"));

    // The manifest entry is authoritative. Keep scene.json as the legacy
    // fallback for exports whose project metadata omitted or renamed `file`.
    let scene_json = [declared.as_deref(), Some("scene.json")]
        .into_iter()
        .flatten()
        .find_map(|candidate| {
            package.entries.iter().find_map(|entry| {
                let normalized = entry.path.replace('\\', "/");
                normalized
                    .eq_ignore_ascii_case(candidate)
                    .then(|| safe_output_path(root, &entry.path).ok())
                    .flatten()
                    .filter(|path| path.is_file())
            })
        });
    scene_json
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
            if values.get("image").and_then(Value::as_str).is_some() {
                capabilities.image_layers += 1;
            } else if values.get("particle").and_then(Value::as_str).is_some() {
                capabilities.particle_layers += 1;
            } else if values.get("model").and_then(Value::as_str).is_some() {
                capabilities.model_layers += 1;
            } else if values.contains_key("text") {
                capabilities.text_layers += 1;
            } else if values.get("sound").and_then(Value::as_str).is_some() {
                capabilities.audio_layers += 1;
            } else if let Some(kind) = values.get("type").and_then(Value::as_str) {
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
        "ttf" | "otf" | "woff" | "woff2" => "font",
        _ => "other",
    }
}

const SFNT_VHEA: u32 = u32::from_be_bytes(*b"vhea");
const SFNT_HEAD: u32 = u32::from_be_bytes(*b"head");
const SFNT_CMAP: u32 = u32::from_be_bytes(*b"cmap");
const SFNT_CHECKSUM_MAGIC: u32 = 0xB1B0_AFBA;

#[derive(Clone, Copy)]
struct SfntTableRecord {
    tag: u32,
    directory_offset: usize,
    offset: usize,
    length: usize,
}

/// Returns the bounded SFNT table directory. This deliberately parses only
/// enough structure to repair one known WebView/OTS compatibility defect; it
/// is not a substitute font parser and rejects malformed offsets up front.
fn sfnt_table_records(bytes: &[u8]) -> Result<Vec<SfntTableRecord>, String> {
    if bytes.len() < 12 {
        return Err("SFNT 头长度不足".to_string());
    }
    let version = u32::from_be_bytes(bytes[0..4].try_into().unwrap());
    if version != 0x0001_0000 && version != u32::from_be_bytes(*b"OTTO") {
        return Err("不是 TrueType/OpenType SFNT 文件".to_string());
    }
    let table_count = u16::from_be_bytes(bytes[4..6].try_into().unwrap()) as usize;
    if table_count == 0 || table_count > 512 {
        return Err("SFNT 表数量无效".to_string());
    }
    let directory_end = 12usize
        .checked_add(table_count.checked_mul(16).ok_or_else(|| "SFNT 表目录溢出".to_string())?)
        .ok_or_else(|| "SFNT 表目录溢出".to_string())?;
    if directory_end > bytes.len() {
        return Err("SFNT 表目录截断".to_string());
    }
    let mut records = Vec::with_capacity(table_count);
    for index in 0..table_count {
        let directory_offset = 12 + index * 16;
        let tag = u32::from_be_bytes(bytes[directory_offset..directory_offset + 4].try_into().unwrap());
        let offset = u32::from_be_bytes(bytes[directory_offset + 8..directory_offset + 12].try_into().unwrap()) as usize;
        let length = u32::from_be_bytes(bytes[directory_offset + 12..directory_offset + 16].try_into().unwrap()) as usize;
        let end = offset.checked_add(length).ok_or_else(|| "SFNT 表偏移溢出".to_string())?;
        if length == 0 || end > bytes.len() {
            return Err("SFNT 表范围无效".to_string());
        }
        records.push(SfntTableRecord { tag, directory_offset, offset, length });
    }
    Ok(records)
}

fn sfnt_checksum(bytes: &[u8]) -> u32 {
    let mut sum = 0u32;
    for chunk in bytes.chunks(4) {
        let mut word = [0u8; 4];
        word[..chunk.len()].copy_from_slice(chunk);
        sum = sum.wrapping_add(u32::from_be_bytes(word));
    }
    sum
}

/// Chromium's OTS rejects vhea 1.1 even though a number of archived Wallpaper
/// Engine fonts otherwise use the 1.0 layout. Repair only that witnessed,
/// layout-compatible version marker, update SFNT checksums, and leave every
/// other font byte untouched. Unknown/malformed versions are never guessed.
fn repair_webview_vhea_version(source: &[u8]) -> Result<Option<Vec<u8>>, String> {
    let records = sfnt_table_records(source)?;
    let Some(vhea) = records.iter().find(|record| record.tag == SFNT_VHEA) else {
        return Ok(None);
    };
    if vhea.length < 4 {
        return Err("vhea 表长度不足".to_string());
    }
    let version = u32::from_be_bytes(source[vhea.offset..vhea.offset + 4].try_into().unwrap());
    if version == 0x0001_0000 {
        return Ok(None);
    }
    // Some packaged TrueType fonts encode the minor version as an integer.
    // The installed calligraphy font has the 36-byte vertical header, zero
    // reserved fields and metric format, and a nonempty vertical metric table.
    let integer_minor = version == 0x0001_0001
        && vhea.length == 36
        && source[vhea.offset + 24..vhea.offset + 34] == [0; 10]
        && {
            let count = u16::from_be_bytes(source[vhea.offset + 34..vhea.offset + 36].try_into().unwrap());
            count > 0 && records.iter().any(|r| r.tag == u32::from_be_bytes(*b"vmtx") && r.length >= usize::from(count) * 4)
        };
    if version != 0x0001_1000 && !integer_minor {
        return Err(format!("vhea 表版本 0x{version:08x} 不受支持"));
    }
    let head = records
        .iter()
        .find(|record| record.tag == SFNT_HEAD)
        .ok_or_else(|| "缺少 head 表".to_string())?;
    if head.length < 12 {
        return Err("head 表长度不足".to_string());
    }
    let mut repaired = source.to_vec();
    repaired[vhea.offset..vhea.offset + 4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
    let vhea_checksum = sfnt_checksum(&repaired[vhea.offset..vhea.offset + vhea.length]);
    repaired[vhea.directory_offset + 4..vhea.directory_offset + 8]
        .copy_from_slice(&vhea_checksum.to_be_bytes());
    // checkSumAdjustment itself is zero while calculating the head checksum
    // and the whole-font adjustment, per the OpenType SFNT contract.
    repaired[head.offset + 8..head.offset + 12].fill(0);
    let head_checksum = sfnt_checksum(&repaired[head.offset..head.offset + head.length]);
    repaired[head.directory_offset + 4..head.directory_offset + 8]
        .copy_from_slice(&head_checksum.to_be_bytes());
    let adjustment = SFNT_CHECKSUM_MAGIC.wrapping_sub(sfnt_checksum(&repaired));
    repaired[head.offset + 8..head.offset + 12].copy_from_slice(&adjustment.to_be_bytes());
    Ok(Some(repaired))
}

/// Conservative structural checks for the parts of an SFNT that Chromium's
/// OTS rejects noisily.  This is not a font repairer: an invalid cmap must
/// use the system-font fallback rather than be handed to FontFace on every
/// scene load.  The checks only reject malformed table layout and ordering;
/// valid fonts remain byte-for-byte untouched.
fn validate_font_for_webview(source: &[u8]) -> Result<(), String> {
    validate_font_layout_for_webview(source, cfg!(target_os = "macos"))
}

fn validate_font_layout_for_webview(source: &[u8], byte_offset_cmap: bool) -> Result<(), String> {
    let records = sfnt_table_records(source)?;
    for record in &records {
        if record.offset % 4 != 0 {
            return Err("SFNT 表未按四字节对齐".to_string());
        }
    }
    let Some(cmap) = records.iter().find(|record| record.tag == SFNT_CMAP) else {
        return Ok(());
    };
    if cmap.length < 4 {
        return Err("cmap 表长度不足".to_string());
    }
    let table = &source[cmap.offset..cmap.offset + cmap.length];
    let encoding_count = u16::from_be_bytes(table[2..4].try_into().unwrap()) as usize;
    let records_end = 4usize
        .checked_add(encoding_count.checked_mul(8).ok_or_else(|| "cmap 编码表溢出".to_string())?)
        .ok_or_else(|| "cmap 编码表溢出".to_string())?;
    if records_end > table.len() {
        return Err("cmap 编码记录范围无效".to_string());
    }
    for index in 0..encoding_count {
        let record = 4 + index * 8;
        let offset = u32::from_be_bytes(table[record + 4..record + 8].try_into().unwrap()) as usize;
        // cmap records specify byte offsets, not aligned SFNT table offsets.
        // Valid format-14 data can make subsequent format-4/12 offsets odd.
        // Preserve the existing Windows preflight contract.
        if (!byte_offset_cmap && offset % 2 != 0) || (byte_offset_cmap && offset < records_end)
            || offset.checked_add(2).map_or(true, |end| end > table.len()) {
            return Err("cmap 子表偏移未对齐或越界".to_string());
        }
        let format = u16::from_be_bytes(table[offset..offset + 2].try_into().unwrap());
        match format {
            // Windows BMP cmap. Its endCode sequence must be strictly sorted;
            // duplicate/out-of-order ranges are the exact OTS failure seen in
            // several archived Workshop fonts.
            4 => {
                if offset + 14 > table.len() {
                    return Err("cmap format 4 表头不完整".to_string());
                }
                let length = u16::from_be_bytes(table[offset + 2..offset + 4].try_into().unwrap()) as usize;
                let end = offset.checked_add(length).ok_or_else(|| "cmap format 4 长度溢出".to_string())?;
                if length < 16 || end > table.len() {
                    return Err("cmap format 4 范围无效".to_string());
                }
                let seg_count_x2 = u16::from_be_bytes(table[offset + 6..offset + 8].try_into().unwrap()) as usize;
                if seg_count_x2 == 0 || seg_count_x2 % 2 != 0 {
                    return Err("cmap format 4 段数无效".to_string());
                }
                let seg_count = seg_count_x2 / 2;
                let end_codes = offset + 14;
                if end_codes + seg_count * 2 + 2 > end {
                    return Err("cmap format 4 endCode 范围无效".to_string());
                }
                let mut previous = None;
                for segment in 0..seg_count {
                    let begin = end_codes + segment * 2;
                    let value = u16::from_be_bytes(table[begin..begin + 2].try_into().unwrap());
                    if previous.is_some_and(|last| value <= last) {
                        return Err("cmap endCode 未严格递增".to_string());
                    }
                    previous = Some(value);
                }
            }
            // Full-Unicode cmap formats: each group is (start, end, glyph)
            // and must be ordered without overlaps.
            12 | 13 => {
                if offset + 16 > table.len() {
                    return Err("cmap 扩展表头不完整".to_string());
                }
                let length = u32::from_be_bytes(table[offset + 4..offset + 8].try_into().unwrap()) as usize;
                let end = offset.checked_add(length).ok_or_else(|| "cmap 扩展表长度溢出".to_string())?;
                let groups = u32::from_be_bytes(table[offset + 12..offset + 16].try_into().unwrap()) as usize;
                if length < 16 || end > table.len() || offset + 16 + groups.saturating_mul(12) > end {
                    return Err("cmap 扩展表范围无效".to_string());
                }
                let mut previous_end = None;
                for group in 0..groups {
                    let begin = offset + 16 + group * 12;
                    let start = u32::from_be_bytes(table[begin..begin + 4].try_into().unwrap());
                    let last = u32::from_be_bytes(table[begin + 4..begin + 8].try_into().unwrap());
                    if start > last || previous_end.is_some_and(|previous| start <= previous) {
                        return Err("cmap 扩展范围重叠或无序".to_string());
                    }
                    previous_end = Some(last);
                }
            }
            _ => {}
        }
    }
    Ok(())
}

/// Returns a cache-relative repaired font when necessary and whether the
/// browser is allowed to load it. The original source remains immutable.
fn prepare_font_for_webview(
    root: &Path,
    source_path: &Path,
    logical_path: &str,
    diagnostics: &mut Vec<SceneDiagnostic>,
) -> (Option<String>, bool) {
    let extension = source_path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if extension != "ttf" && extension != "otf" {
        return (None, true);
    }
    let bytes = match fs::read(source_path) {
        Ok(bytes) if bytes.len() <= 64 * 1024 * 1024 => bytes,
        Ok(_) => {
            diagnostics.push(SceneDiagnostic {
                code: "TextFontFallback".to_string(),
                severity: "warning".to_string(),
                message: format!("字体 {logical_path} 超过 WebView 预检大小限制；已使用系统字体回退。"),
            });
            return (None, false);
        }
        Err(error) => {
            diagnostics.push(SceneDiagnostic {
                code: "TextFontFallback".to_string(),
                severity: "warning".to_string(),
                message: format!("无法读取字体 {logical_path}：{error}；已使用系统字体回退。"),
            });
            return (None, false);
        }
    };
    let repaired = match repair_webview_vhea_version(&bytes) {
        Ok(repaired) => repaired,
        Err(error) => {
            diagnostics.push(SceneDiagnostic {
                code: "TextFontFallback".to_string(),
                severity: "warning".to_string(),
                message: format!("字体 {logical_path} 不兼容 Chromium 字体解析器（{error}）；已使用系统字体回退。"),
            });
            return (None, false);
        }
    };
    let candidate = repaired.as_deref().unwrap_or(&bytes);
    if let Err(error) = validate_font_for_webview(candidate) {
        diagnostics.push(SceneDiagnostic {
            code: "TextFontFallback".to_string(),
            severity: "warning".to_string(),
            message: format!("字体 {logical_path} 的 cmap/SFNT 布局不兼容 Chromium（{error}）；已使用系统字体回退。"),
        });
        return (None, false);
    }
    let Some(repaired) = repaired else {
        return (None, true);
    };
    let mut hasher = blake3::Hasher::new();
    hasher.update(&bytes);
    hasher.update(b"webview-vhea-1.1-to-1.0-v2");
    let key = hasher.finalize().to_hex().to_string();
    let output = root.join("converted").join("fonts").join(format!("{key}.{extension}"));
    if !output.is_file() {
        if let Err(error) = write_atomic(&output, &repaired) {
            diagnostics.push(SceneDiagnostic {
                code: "TextFontFallback".to_string(),
                severity: "warning".to_string(),
                message: format!("无法缓存兼容字体 {logical_path}：{error}；已使用系统字体回退。"),
            });
            return (None, false);
        }
    }
    (Some(
        output
            .strip_prefix(root)
            .map(normalized_path)
            .unwrap_or_else(|_| normalized_path(&output)),
    ), true)
}

/// Wallpaper Engine sometimes stores a regular particle sprite-sheet contract
/// beside the TEX payload as `<texture>.tex-json`, rather than inside a TEXS
/// block.  That sidecar is authoritative: alpha coverage may happen to form a
/// different regular grid, but it cannot tell us which cells are usable
/// frames.  Keep the metadata narrow and validated so arbitrary JSON beside a
/// Workshop texture cannot turn into an atlas declaration.
fn apply_texture_sidecar_animation(
    descriptor: &mut TextureDescriptor,
    source_path: &Path,
    logical_path: &str,
    diagnostics: &mut Vec<SceneDiagnostic>,
) {
    if descriptor.animation.is_some() {
        return;
    }
    let sidecar_path = source_path.with_extension("tex-json");
    let Ok(bytes) = fs::read(&sidecar_path) else {
        return;
    };
    // Sidecars are metadata, not source assets.  A small bound keeps a
    // malformed external package from making scene preparation allocate an
    // unbounded JSON document.
    if bytes.len() > MANIFEST_LIMIT as usize {
        diagnostics.push(SceneDiagnostic {
            code: "TextureSidecarMetadataUnreadable".to_string(),
            severity: "warning".to_string(),
            message: format!("纹理 {logical_path} 的 .tex-json 精灵表元数据超过大小限制。"),
        });
        return;
    }
    let Ok(document) = serde_json::from_slice::<Value>(&bytes) else {
        diagnostics.push(SceneDiagnostic {
            code: "TextureSidecarMetadataUnreadable".to_string(),
            severity: "warning".to_string(),
            message: format!("无法解析纹理 {logical_path} 的 .tex-json 精灵表元数据。"),
        });
        return;
    };
    let Some(sequence) = document
        .get("spritesheetsequences")
        .and_then(Value::as_array)
        .and_then(|items| items.first())
    else {
        return;
    };
    let frame_count = sequence
        .get("frames")
        .and_then(Value::as_u64)
        .filter(|value| (2..=4_096).contains(value))
        .map(|value| value as u32);
    let frame_width = sequence.get("width").and_then(Value::as_f64);
    let frame_height = sequence.get("height").and_then(Value::as_f64);
    let total_duration = sequence.get("duration").and_then(Value::as_f64);
    let (Some(frame_count), Some(frame_width), Some(frame_height), Some(total_duration)) =
        (frame_count, frame_width, frame_height, total_duration)
    else {
        diagnostics.push(SceneDiagnostic {
            code: "TextureSidecarMetadataUnreadable".to_string(),
            severity: "warning".to_string(),
            message: format!("纹理 {logical_path} 的 .tex-json 精灵表缺少有效帧数、尺寸或时长。"),
        });
        return;
    };
    if !frame_width.is_finite()
        || !frame_height.is_finite()
        || !total_duration.is_finite()
        || frame_width <= 0.0
        || frame_height <= 0.0
        || total_duration <= 0.0
        || total_duration > 3_600.0
    {
        diagnostics.push(SceneDiagnostic {
            code: "TextureSidecarMetadataUnreadable".to_string(),
            severity: "warning".to_string(),
            message: format!("纹理 {logical_path} 的 .tex-json 精灵表参数越界。"),
        });
        return;
    }
    let columns = (descriptor.width as f64 / frame_width).round() as u32;
    let rows = (descriptor.height as f64 / frame_height).round() as u32;
    let regular_grid = columns > 0
        && rows > 0
        && frame_count <= columns.saturating_mul(rows)
        && ((columns as f64 * frame_width) - descriptor.width as f64).abs() <= 0.5
        && ((rows as f64 * frame_height) - descriptor.height as f64).abs() <= 0.5;
    if !regular_grid {
        diagnostics.push(SceneDiagnostic {
            code: "TextureSidecarMetadataUnreadable".to_string(),
            severity: "warning".to_string(),
            message: format!("纹理 {logical_path} 的 .tex-json 精灵表与 TEX 尺寸不一致。"),
        });
        return;
    }
    let duration = total_duration as f32 / frame_count as f32;
    let mut frames = Vec::with_capacity(frame_count as usize);
    for index in 0..frame_count {
        let column = index % columns;
        let row = index / columns;
        frames.push(TextureAnimationFrame {
            image_index: 0,
            duration,
            x: column as f32 * frame_width as f32,
            y: row as f32 * frame_height as f32,
            width: frame_width as f32,
            height: frame_height as f32,
        });
    }
    descriptor.animation = Some(TextureAnimationDescriptor {
        version: "tex-json-spritesheet".to_string(),
        frame_width: frame_width.round() as u32,
        frame_height: frame_height.round() as u32,
        total_duration: total_duration as f32,
        frames,
    });
}

fn cache_external_tex(
    root: &Path,
    logical_path: &str,
    source_path: &Path,
    diagnostics: &mut Vec<SceneDiagnostic>,
) -> Option<SceneAsset> {
    let source = fs::read(source_path).ok()?;
    let mut descriptor = match inspect_tex(&source) {
        Ok(value) => value,
        Err(error) => {
            diagnostics.push(SceneDiagnostic {
                code: "ExternalTextureMetadataUnreadable".to_string(),
                severity: "warning".to_string(),
                message: format!("无法读取外部纹理 {logical_path} 的 TEX 元数据：{error}"),
            });
            return None;
        }
    };
    apply_texture_sidecar_animation(&mut descriptor, source_path, logical_path, diagnostics);
    let mut hasher = blake3::Hasher::new();
    hasher.update(&source);
    hasher.update(&DECODER_SCHEMA_VERSION.to_le_bytes());
    hasher.update(b"raw-channels+debug-rgba-v2");
    let key = hasher.finalize().to_hex().to_string();
    let cache_dir = root.join("converted").join(&key);
    let (mut decoded_descriptor, decoded) = match decode_tex(&source) {
        Ok(value) => value,
        Err(error) => {
            diagnostics.push(SceneDiagnostic {
                code: "ExternalTextureDecodeFailed".to_string(),
                severity: "warning".to_string(),
                message: format!("无法解码外部纹理 {logical_path}：{error}"),
            });
            return Some(SceneAsset {
                path: logical_path.to_string(),
                kind: "texture".to_string(),
                size: source.len() as u64,
                texture: Some(descriptor),
                texture_cache_key: Some(key),
                debug_previews: Vec::new(),
                provenance: None,
                resolved_path: None,
                font_web_compatible: None,
            });
        }
    };
    apply_texture_sidecar_animation(
        &mut decoded_descriptor,
        source_path,
        logical_path,
        diagnostics,
    );
    let mut debug_previews = Vec::new();
    let mut write_preview = |name: &str, profile: &str, previews: &mut Vec<String>| {
        let output = cache_dir.join(name);
        if !output.is_file() {
            if let Err(error) = write_debug_preview(&output, &decoded_descriptor, &decoded, profile)
            {
                diagnostics.push(SceneDiagnostic {
                    code: "ExternalTexturePreviewWriteFailed".to_string(),
                    severity: "warning".to_string(),
                    message: format!("无法生成外部纹理 {logical_path} 的 {profile} 预览：{error}"),
                });
            }
        }
        if output.is_file() {
            previews.push(
                output
                    .strip_prefix(root)
                    .map(normalized_path)
                    .unwrap_or_else(|_| normalized_path(&output)),
            );
        }
    };
    match &decoded {
        DecodedTexture::Embedded { bytes, mime } => {
            let extension = match mime.as_str() {
                "image/png" => "png",
                "image/jpeg" => "jpg",
                "video/mp4" => "mp4",
                _ => "gif",
            };
            let output = cache_dir.join(format!("embedded.{extension}"));
            if !output.is_file() {
                if let Err(error) = write_atomic(&output, bytes) {
                    diagnostics.push(SceneDiagnostic {
                        code: "ExternalTextureCacheWriteFailed".to_string(),
                        severity: "warning".to_string(),
                        message: format!("无法缓存外部纹理 {logical_path}：{error}"),
                    });
                }
            }
            if output.is_file() {
                debug_previews.push(
                    output
                        .strip_prefix(root)
                        .map(normalized_path)
                        .unwrap_or_else(|_| normalized_path(&output)),
                );
            }
        }
        DecodedTexture::Rgba { .. } => write_preview("display.png", "display", &mut debug_previews),
        DecodedTexture::Channels { channels, .. } => {
            write_preview("display.png", "display", &mut debug_previews);
            write_preview("r.png", "r", &mut debug_previews);
            if *channels == 2 {
                write_preview("g.png", "g", &mut debug_previews);
            }
        }
    }
    Some(SceneAsset {
        path: logical_path.to_string(),
        kind: "texture".to_string(),
        size: source.len() as u64,
        texture: Some(decoded_descriptor),
        texture_cache_key: Some(key),
        debug_previews,
        provenance: None,
        resolved_path: None,
        font_web_compatible: None,
    })
}

/// Returns whether an authored texture spelling denotes Wallpaper Engine's
/// runtime-only image/composelayer output.  These targets are produced by the
/// render graph at frame time; they are deliberately not package or engine
/// assets and must never be reported as a missing file.
fn is_runtime_texture_path(value: &str) -> bool {
    let normalized = value.replace('\\', "/").to_ascii_lowercase();
    let name = normalized
        .strip_prefix("materials/")
        .unwrap_or(&normalized);
    (name.starts_with("_rt_imagelayercomposite_") && (name.ends_with("_a.tex") || name.ends_with("_b.tex")))
        || matches!(name, "_rt_fullframebuffer.tex" | "_rt_mipmappedframebuffer.tex" | "_rt_shadowatlas.tex" | "_alias_lightcookie.tex")
}

/// Canonicalize the small, declarative `default` value attached to a WPE
/// sampler declaration.  Defaults are Engine material resources, not paths
/// relative to a Workshop package.  Reject anything that could escape the
/// approved asset roots before it reaches the external resolver.
fn shader_default_texture_path(value: &str) -> Option<String> {
    let value = value.replace('\\', "/");
    let value = value.trim().trim_start_matches("./");
    if value.is_empty()
        || value.starts_with('/')
        || value.contains(':')
        || value.split('/').any(|part| part.is_empty() || part == "." || part == "..")
    {
        return None;
    }
    let mut path = if value.to_ascii_lowercase().starts_with("materials/") {
        value.to_string()
    } else {
        format!("materials/{value}")
    };
    if Path::new(&path).extension().is_none() {
        path.push_str(".tex");
    }
    (asset_kind(&path) == "texture").then_some(path)
}

/// Harvest sampler metadata defaults from the already approved shader source.
/// Wallpaper Engine stores these as a JSON comment immediately after the
/// declaration, for example:
/// `uniform sampler2D g_Texture2; // {"default":"pattern/voronoi_local"}`.
/// The shader remains authoritative: material/effect JSON can intentionally
/// omit an override and rely on this Engine-owned default.
fn shader_default_texture_paths(root: &Path, dependencies: &SceneDependencies) -> Vec<(String, String, String)> {
    let mut values = Vec::new();
    for material in &dependencies.materials {
        for shader in &material.shaders {
            let source_path = match shader.source.as_str() {
                "package" => safe_output_path(root, &shader.path).ok(),
                "external" => shader.resolved_path.as_ref().map(PathBuf::from),
                _ => None,
            };
            let Some(source_path) = source_path else { continue };
            let Ok(source) = fs::read_to_string(source_path) else { continue };
            for line in source.lines() {
                if !line.contains("uniform") || !line.contains("sampler2D") {
                    continue;
                }
                let Some((_, comment)) = line.split_once("//") else { continue };
                let Ok(metadata) = serde_json::from_str::<Value>(comment.trim()) else { continue };
                let Some(default) = metadata.get("default").and_then(Value::as_str) else { continue };
                let Some(path) = shader_default_texture_path(default) else { continue };
                values.push((path, shader.path.clone(), default.to_string()));
            }
        }
    }
    values
}

fn referenced_texture_paths(root: &Path, dependencies: &SceneDependencies) -> Vec<(String, Vec<String>)> {
    let mut values: Vec<(String, Vec<String>)> = Vec::new();
    let mut push = |value: &str, role: &str| {
        let value = value.replace('\\', "/");
        if is_runtime_texture_path(&value) || value.starts_with('$') {
            return;
        }
        if let Some((_, roles)) = values
            .iter_mut()
            .find(|(existing, _)| existing.eq_ignore_ascii_case(&value))
        {
            push_unique_string(roles, role.to_string());
        } else {
            values.push((value, vec![role.to_string()]));
        }
    };
    for material in &dependencies.materials {
        for texture in &material.textures {
            push(
                &texture.path,
                &format!("material:{}:{}", material.path, texture.slot),
            );
        }
        for pass in &material.passes {
            for texture in &pass.textures {
                push(
                    &texture.path,
                    &format!(
                        "material:{}:pass{}:{}",
                        material.path, pass.index, texture.slot
                    ),
                );
            }
        }
    }
    for node in &dependencies.nodes {
        for effect in &node.effects {
            for pass in &effect.passes {
                for texture in pass.textures.iter().chain(&pass.user_textures) {
                    push(
                        &texture.path,
                        &format!("effect:{}:pass{}:{}", effect.file, pass.index, texture.slot),
                    );
                }
            }
        }
    }
    for (path, shader, default) in shader_default_texture_paths(root, dependencies) {
        push(
            &path,
            &format!("shader-default:{shader}:{default}"),
        );
    }
    values
}

/// Text objects may name a packaged font or an engine-owned font from the
/// installed Wallpaper Engine assets tree.  This deliberately scans only a
/// `font` property with a font-file extension: `systemfont_*` aliases are not
/// file dependencies and must remain browser/system font fallbacks.
fn referenced_scene_font_paths(scene: &Value) -> Vec<(String, Vec<String>)> {
    fn visit(value: &Value, values: &mut Vec<(String, Vec<String>)>) {
        match value {
            Value::Object(object) => {
                if let Some(font) = object.get("font").and_then(Value::as_str) {
                    let path = font.replace('\\', "/").trim_start_matches('/').to_string();
                    if asset_kind(&path) == "font" {
                        if let Some((_, roles)) = values
                            .iter_mut()
                            .find(|(existing, _)| existing.eq_ignore_ascii_case(&path))
                        {
                            push_unique_string(roles, "text:font".to_string());
                        } else {
                            values.push((path, vec!["text:font".to_string()]));
                        }
                    }
                }
                for child in object.values() {
                    visit(child, values);
                }
            }
            Value::Array(values_to_visit) => {
                for child in values_to_visit {
                    visit(child, values);
                }
            }
            _ => {}
        }
    }
    let mut values = Vec::new();
    visit(scene, &mut values);
    values
}

fn json_asset(root: &Path, path: &str) -> Option<Value> {
    let path = safe_output_path(root, path).ok()?;
    json_file(&path)
}

/// Read only the bounded material table. Geometry validation belongs to the
/// independent model decoder; a material filename is never inferred from a mesh name.
fn standalone_model_material(root: &Path, path: &str) -> Option<String> {
    let root = root.canonicalize().ok()?;
    let path = safe_output_path(&root, path).ok()?.canonicalize().ok()?;
    if !path.starts_with(&root) { return None; }
    let mut bytes = Vec::new();
    File::open(path).ok()?.take(8192).read_to_end(&mut bytes).ok()?;
    if bytes.len() < 24 || !matches!(&bytes[..9], b"MDLV0016\0" | b"MDLV0023\0") { return None; }
    if [9, 13, 17].into_iter().zip([15, 1, 1]).any(|(offset, expected)| u32::from_le_bytes(bytes[offset..offset+4].try_into().unwrap()) != expected) { return None; }
    let end = bytes[21..].iter().position(|byte| *byte == 0)? + 21;
    let material = std::str::from_utf8(&bytes[21..end]).ok()?;
    if material.len() > 4096 || !material.starts_with("materials/") || !material.ends_with(".json") || safe_relative_path(material).is_none() { return None; }
    Some(material.to_owned())
}

/// Hydrate derived fields even for older caches, without invalidating decoded
/// textures or replacing user assets. Image/Puppet dependencies stay unchanged.
fn hydrate_standalone_models(root: &Path, scene: &Value, manifest: &mut CachedSceneManifest) {
    let Some(objects) = scene.get("objects").and_then(Value::as_array) else { return; };
    let mut count = 0;
    for object in objects {
        let Some(path) = object.get("model").and_then(Value::as_str) else { continue; };
        count += 1;
        let Some(id) = scalar_id(object.get("id")) else { continue; };
        let Some(material_path) = standalone_model_material(root, path) else { continue; };
        let Some(material) = manifest.dependencies.materials.iter_mut().find(|m| m.path.eq_ignore_ascii_case(&material_path)) else { continue; };
        push_unique_string(&mut material.referenced_by_nodes, id.clone());
        let shaders = material.shaders.iter().map(|shader| shader.path.clone()).collect();
        if let Some(node) = manifest.dependencies.nodes.iter_mut().find(|node| node.id == id) {
            node.resource_path = Some(path.to_owned());
            node.visual_kind = "model3d".to_owned();
            node.materials = vec![material.path.clone()];
            node.shaders = shaders;
        }
    }
    manifest.capabilities.model_layers = count;
}

fn json_file(path: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn canonical_asset_path(
    assets: &HashMap<String, String>,
    value: &str,
    prefix: &str,
    extension: &str,
) -> String {
    let normalized = value.replace('\\', "/");
    let mut candidate = if normalized.starts_with(prefix) {
        normalized
    } else {
        format!("{prefix}{normalized}")
    };
    if let Some(path) = assets.get(&candidate.to_ascii_lowercase()) {
        return path.clone();
    }
    if !candidate.to_ascii_lowercase().ends_with(extension) {
        candidate.push_str(extension);
    }
    assets
        .get(&candidate.to_ascii_lowercase())
        .cloned()
        .unwrap_or(candidate)
}

fn finite_model_number(value: Option<&Value>) -> Option<f64> {
    let parsed = value.and_then(|value| match value {
        Value::Number(value) => value.as_f64(),
        Value::String(value) => value.parse::<f64>().ok(),
        _ => None,
    })?;
    parsed.is_finite().then_some(parsed)
}

fn model_dependency(
    resource_path: Option<&str>,
    resource: Option<&Value>,
    asset_paths: &HashMap<String, String>,
) -> Option<ModelDependency> {
    let normalized = resource_path?
        .replace('\\', "/")
        .trim_start_matches('/')
        .to_ascii_lowercase();

    let builtin = match normalized.as_str() {
        // These are engine-owned virtual models and are intentionally absent
        // from Workshop `scene.pkg` archives. Resolve them once at the asset
        // boundary so no parser/compiler/executor branch depends on a scene,
        // node name, or Workshop id.
        "models/util/solidlayer.json" | "models/util/solidlayer_depthtest.json" => {
            Some(("solid-layer", true, false, false, false, false))
        }
        "models/util/composelayer.json" => {
            Some(("scene-composite", false, false, true, false, false))
        }
        "models/util/projectlayer.json" | "models/util/fullscreenlayer.json" => {
            Some(("project-composite", false, true, true, true, true))
        }
        _ => None,
    };

    let (
        source,
        material,
        solid_layer,
        fullscreen,
        passthrough,
        autosize,
        no_padding,
        width,
        height,
    ) = if let Some(resource) = resource {
        (
            "package",
            resource
                .get("material")
                .and_then(Value::as_str)
                .map(|material| canonical_asset_path(asset_paths, material, "materials/", ".json")),
            resource
                .get("solidlayer")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            resource
                .get("fullscreen")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            resource
                .get("passthrough")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            resource
                .get("autosize")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            resource
                .get("nopadding")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            finite_model_number(resource.get("width")),
            finite_model_number(resource.get("height")),
        )
    } else if let Some((_, solid_layer, fullscreen, passthrough, autosize, no_padding)) = builtin {
        (
            "builtin",
            None,
            solid_layer,
            fullscreen,
            passthrough,
            autosize,
            no_padding,
            None,
            None,
        )
    } else {
        return None;
    };

    let kind = if solid_layer {
        "solid-layer"
    } else if passthrough && fullscreen {
        "project-composite"
    } else if passthrough {
        "scene-composite"
    } else {
        "texture-model"
    };
    Some(ModelDependency {
        kind: kind.to_string(),
        source: source.to_string(),
        material,
        solid_layer,
        fullscreen,
        passthrough,
        autosize,
        no_padding,
        width,
        height,
    })
}

fn push_unique_string(values: &mut Vec<String>, value: String) {
    if !values.iter().any(|existing| existing == &value) {
        values.push(value);
    }
}

fn scalar_id(value: Option<&Value>) -> Option<String> {
    value.and_then(|value| match value {
        Value::String(value) => Some(value.clone()),
        Value::Number(value) => Some(value.to_string()),
        _ => None,
    })
}

fn effect_texture_references(
    values: Option<&Vec<Value>>,
    asset_paths: &HashMap<String, String>,
    slot_prefix: &str,
) -> Vec<TextureReference> {
    values
        .into_iter()
        .flatten()
        .enumerate()
        .filter_map(|(slot_index, texture)| {
            // System texture objects are host bindings, never filesystem
            // paths. Only the two player-owned artwork slots are supported.
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            if texture.get("type").and_then(Value::as_str) == Some("system") {
                let name = texture.get("name").and_then(Value::as_str)?;
                return matches!(name, "$mediaThumbnail" | "$mediaPreviousThumbnail")
                    .then(|| TextureReference { path: name.to_owned(), slot: format!("{slot_prefix}[{slot_index}]") });
            }
            let texture = texture.as_str()?;
            Some(TextureReference {
                path: canonical_asset_path(asset_paths, texture, "materials/", ".tex"),
                slot: format!("{slot_prefix}[{slot_index}]"),
            })
        })
        .collect()
}

fn material_role(path: &str) -> &'static str {
    let path = path.to_ascii_lowercase();
    if path.contains("compose") || path.contains("combine") || path.contains("fullscreen") {
        "composition"
    } else if path.starts_with("materials/effects/") {
        "ignorable-effect"
    } else {
        "layer-required"
    }
}

fn material_dependency_from_value(
    path: String,
    material: &Value,
    asset_paths: &HashMap<String, String>,
    project_source: &Path,
    asset_roots: &[ResolvedAssetRoot],
) -> MaterialDependency {
    let mut textures = Vec::new();
    let mut shaders = Vec::new();
    let mut passes = Vec::new();
    let blend_mode = material
        .get("passes")
        .and_then(Value::as_array)
        .and_then(|passes| passes.first())
        .and_then(|pass| pass.get("blending"))
        .and_then(Value::as_str)
        .unwrap_or("normal")
        .to_ascii_lowercase();
    let sprite_sheet = material
        .get("passes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .any(|pass| {
            pass.get("combos")
                .and_then(|combos| {
                    combos
                        .get("SPRITESHEET")
                        .or_else(|| combos.get("spritesheet"))
                })
                .is_some_and(|value| {
                    value.as_u64().is_some_and(|value| value != 0)
                        || value.as_bool() == Some(true)
                })
        });
    for (pass_index, pass) in material
        .get("passes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .enumerate()
    {
        let pass_blend_mode = pass
            .get("blending")
            .and_then(Value::as_str)
            .unwrap_or("normal")
            .to_ascii_lowercase();
        let mut pass_textures = Vec::new();
        if let Some(values) = pass.get("textures").and_then(Value::as_array) {
            for (slot_index, texture) in values.iter().enumerate() {
                let Some(texture) = texture.as_str() else {
                    continue;
                };
                let texture_path = canonical_asset_path(asset_paths, texture, "materials/", ".tex");
                let slot = format!("pass{pass_index}[{slot_index}]");
                pass_textures.push(TextureReference {
                    path: texture_path.clone(),
                    slot: slot.clone(),
                });
                if !textures
                    .iter()
                    .any(|item: &TextureReference| item.path == texture_path && item.slot == slot)
                {
                    textures.push(TextureReference {
                        path: texture_path,
                        slot,
                    });
                }
            }
        }
        let combos = pass
            .get("combos")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        let target = pass
            .get("target")
            .and_then(Value::as_str)
            .map(str::to_owned);
        let input = pass
            .get("input")
            .or_else(|| pass.get("source"))
            .and_then(Value::as_str)
            .map(str::to_owned);
        let clear = pass
            .get("clear")
            .cloned()
            .or_else(|| pass.get("clearcolor").cloned());
        let color_space = pass
            .get("colorspace")
            .or_else(|| pass.get("colorSpace"))
            .and_then(Value::as_str)
            .map(str::to_owned);
        let constants = pass
            .get("constantshadervalues")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        let shader_path = pass
            .get("shader")
            .and_then(Value::as_str)
            .map(str::to_owned);
        passes.push(MaterialPassDependency {
            index: pass_index,
            shader: shader_path.clone(),
            blend_mode: pass_blend_mode,
            textures: pass_textures,
            user_textures: if cfg!(any(target_os = "macos", target_os = "windows")) {
                effect_texture_references(pass.get("usertextures").and_then(Value::as_array), asset_paths, &format!("pass{pass_index}:user"))
            } else { Vec::new() },
            combos,
            constants,
            clear,
            input,
            target,
            color_space,
        });
        let Some(shader) = pass.get("shader").and_then(Value::as_str) else {
            continue;
        };
        for extension in [".vert", ".frag"] {
            let shader_path = canonical_asset_path(asset_paths, shader, "shaders/", extension);
            let (source, resolved_path) = if asset_paths.contains_key(&shader_path.to_ascii_lowercase()) {
                ("package", None)
            } else if let Some((resolved, _origin)) = resolve_external_shader_asset(asset_roots, &shader_path) {
                ("external", Some(normalized_path(&resolved)))
            } else if project_source.join(Path::new(&shader_path)).is_file() {
                // Keep the existing diagnostic classification for project
                // shaders. They are not exposed as a webview artifact until
                // copied through the cache boundary.
                ("external", None)
            } else {
                ("builtin", None)
            };
            shaders.push(ShaderReference {
                path: shader_path,
                source: source.to_string(),
                role: material_role(&path).to_string(),
                resolved_path,
            });
        }
    }
    MaterialDependency {
        path,
        blend_mode,
        sprite_sheet,
        textures,
        shaders,
        passes,
        referenced_by_nodes: Vec::new(),
    }
}

fn analyze_dependencies(
    root: &Path,
    project_source: &Path,
    package: &PkgManifest,
    scene: Option<&Value>,
    asset_roots: &[ResolvedAssetRoot],
) -> SceneDependencies {
    let asset_paths: HashMap<String, String> = package
        .entries
        .iter()
        .map(|entry| (entry.path.to_ascii_lowercase(), entry.path.clone()))
        .collect();
    let mut materials = package
        .entries
        .iter()
        .filter(|entry| {
            entry.path.starts_with("materials/")
                && entry.path.to_ascii_lowercase().ends_with(".json")
        })
        .filter_map(|entry| {
            json_asset(root, &entry.path).map(|material| {
                material_dependency_from_value(
                    entry.path.clone(),
                    &material,
                    &asset_paths,
                    project_source,
                    asset_roots,
                )
            })
        })
        .collect::<Vec<_>>();

    // Standard effects may be referenced by a Workshop scene without being
    // copied into its PKG. Discover those exact effect.json files from the
    // already-approved asset roots before compiling the dependency graph.
    let mut effect_documents = package
        .entries
        .iter()
        .filter(|entry| {
            entry.path.starts_with("effects/")
                && entry.path.to_ascii_lowercase().ends_with("/effect.json")
        })
        .filter_map(|entry| json_asset(root, &entry.path).map(|effect| (entry.path.clone(), effect)))
        .collect::<Vec<_>>();
    let mut known_effect_paths = effect_documents
        .iter()
        .map(|(path, _)| path.to_ascii_lowercase())
        .collect::<HashSet<_>>();
    for effect_path in scene
        .and_then(|value| value.get("objects"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .flat_map(|node| {
            node.get("effects")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
        })
        .filter_map(|effect| effect.get("file").and_then(Value::as_str))
    {
        let canonical_path = canonical_asset_path(&asset_paths, effect_path, "effects/", ".json");
        if !known_effect_paths.insert(canonical_path.to_ascii_lowercase()) {
            continue;
        }
        if let Some((external_path, _source)) = resolve_external_asset(asset_roots, &canonical_path) {
            if let Some(effect) = json_file(&external_path) {
                effect_documents.push((canonical_path, effect));
            }
        }
    }

    let mut effects = Vec::new();
    for (effect_path, effect) in &effect_documents {
        let framebuffers = effect
            .get("fbos")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|framebuffer| {
                Some(EffectFramebufferDependency {
                    name: framebuffer.get("name")?.as_str()?.to_string(),
                    format: framebuffer
                        .get("format")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                    scale: framebuffer.get("scale").cloned(),
                    fit: framebuffer.get("fit").cloned(),
                    unique: framebuffer.get("unique").and_then(Value::as_bool),
                })
            })
            .collect();
        let passes = effect
            .get("passes")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .enumerate()
            .map(|(index, pass)| EffectPassDependency {
                index,
                material: pass
                    .get("material")
                    .and_then(Value::as_str)
                    .map(|material| {
                        canonical_asset_path(&asset_paths, material, "materials/", ".json")
                    }),
                command: pass
                    .get("command")
                    .and_then(Value::as_str)
                    .map(|value| value.to_ascii_lowercase()),
                source: pass
                    .get("source")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                target: pass
                    .get("target")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                compose: pass
                    .get("compose")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                binds: pass
                    .get("bind")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|binding| {
                        Some(EffectPassBindDependency {
                            index: usize::try_from(binding.get("index")?.as_u64()?).ok()?,
                            name: binding.get("name")?.as_str()?.to_string(),
                        })
                    })
                    .collect(),
            })
            .collect();
        let dependencies = effect
            .get("dependencies")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(|value| value.replace('\\', "/"))
            .collect();
        effects.push(EffectDependency {
            path: effect_path.clone(),
            replacement_key: effect
                .get("replacementkey")
                .and_then(Value::as_str)
                .map(str::to_owned),
            framebuffers,
            passes,
            dependencies,
        });
    }

    let mut known_material_paths = materials
        .iter()
        .map(|material| material.path.to_ascii_lowercase())
        .collect::<HashSet<_>>();
    for material_path in effects
        .iter()
        .flat_map(|effect| effect.passes.iter())
        .filter_map(|pass| pass.material.as_deref())
    {
        if !known_material_paths.insert(material_path.to_ascii_lowercase()) {
            continue;
        }
        let Some((external_path, _source)) =
            resolve_external_effect_bundle_asset(asset_roots, material_path)
        else {
            continue;
        };
        let Some(material) = json_file(&external_path) else {
            continue;
        };
        materials.push(material_dependency_from_value(
            material_path.to_string(),
            &material,
            &asset_paths,
            project_source,
            asset_roots,
        ));
    }

    let material_index: HashMap<String, usize> = materials
        .iter()
        .enumerate()
        .map(|(index, material)| (material.path.to_ascii_lowercase(), index))
        .collect();
    let mut nodes = Vec::new();
    for (node_index, node) in scene
        .and_then(|value| value.get("objects"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .enumerate()
    {
        let id = node
            .get("id")
            .map(|value| {
                value
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| value.to_string())
            })
            .unwrap_or_else(|| format!("node-{node_index}"));
        let name = node
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(&id)
            .to_string();
        let resource_path = node.get("image").and_then(Value::as_str).map(str::to_owned);
        let resource = resource_path
            .as_deref()
            .and_then(|path| json_asset(root, path));
        let model = model_dependency(resource_path.as_deref(), resource.as_ref(), &asset_paths);
        let puppet_path = resource
            .as_ref()
            .and_then(|resource| resource.get("puppet"))
            .and_then(Value::as_str)
            .map(|path| canonical_asset_path(&asset_paths, path, "models/", ".mdl"));
        let crop_offset = resource.as_ref().and_then(|resource| {
            let value = resource.get("cropoffset")?;
            let components: Vec<f64> = if let Some(value) = value.as_str() {
                value
                    .split_whitespace()
                    .filter_map(|item| item.parse().ok())
                    .collect()
            } else if let Some(values) = value.as_array() {
                values.iter().filter_map(Value::as_f64).collect()
            } else {
                Vec::new()
            };
            (components.len() >= 2 && components[0].is_finite() && components[1].is_finite())
                .then_some([components[0], components[1]])
        });
        let mut node_materials = Vec::new();
        let mut node_effects = Vec::new();
        if let Some(material) = model.as_ref().and_then(|model| model.material.as_ref()) {
            push_unique_string(&mut node_materials, material.clone());
        }
        for (effect_index, effect) in node
            .get("effects")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .enumerate()
        {
            let Some(effect_path) = effect.get("file").and_then(Value::as_str) else {
                continue;
            };
            let canonical_effect_path =
                canonical_asset_path(&asset_paths, effect_path, "effects/", ".json");
            let Some((_, effect_json)) = effect_documents
                .iter()
                .find(|(path, _)| path.eq_ignore_ascii_case(&canonical_effect_path))
            else {
                continue;
            };
            let pass_overrides = effect
                .get("passes")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .enumerate()
                .map(|(pass_index, pass)| EffectPassOverrideDependency {
                    index: pass_index,
                    id: scalar_id(pass.get("id")),
                    visible: pass.get("visible").cloned(),
                    combos: pass
                        .get("combos")
                        .and_then(Value::as_object)
                        .cloned()
                        .unwrap_or_default(),
                    constants: pass
                        .get("constantshadervalues")
                        .and_then(Value::as_object)
                        .cloned()
                        .unwrap_or_default(),
                    textures: effect_texture_references(
                        pass.get("textures").and_then(Value::as_array),
                        &asset_paths,
                        &format!("effect{effect_index}:pass{pass_index}"),
                    ),
                    user_textures: effect_texture_references(
                        pass.get("usertextures").and_then(Value::as_array),
                        &asset_paths,
                        &format!("effect{effect_index}:pass{pass_index}:user"),
                    ),
                })
                .collect();
            node_effects.push(EffectInstanceDependency {
                index: effect_index,
                id: scalar_id(effect.get("id")),
                name: effect
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                file: canonical_effect_path,
                visible: effect.get("visible").cloned(),
                passes: pass_overrides,
            });
            for (effect_pass_index, pass) in effect_json
                .get("passes")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .enumerate()
            {
                if let Some(material) = pass.get("material").and_then(Value::as_str) {
                    let material_path =
                        canonical_asset_path(&asset_paths, material, "materials/", ".json");
                    push_unique_string(&mut node_materials, material_path.clone());
                    let instance_textures = effect
                        .get("passes")
                        .and_then(Value::as_array)
                        .and_then(|passes| passes.get(effect_pass_index))
                        .and_then(|pass| pass.get("textures"))
                        .and_then(Value::as_array);
                    if let (Some(material_index), Some(instance_textures)) = (
                        material_index.get(&material_path.to_ascii_lowercase()),
                        instance_textures,
                    ) {
                        for (slot_index, texture) in instance_textures.iter().enumerate() {
                            let Some(texture) = texture.as_str() else {
                                continue;
                            };
                            let texture_path =
                                canonical_asset_path(&asset_paths, texture, "materials/", ".tex");
                            let slot = format!("node:{id}:pass{effect_pass_index}[{slot_index}]");
                            if !materials[*material_index]
                                .textures
                                .iter()
                                .any(|item| item.path == texture_path && item.slot == slot)
                            {
                                materials[*material_index].textures.push(TextureReference {
                                    path: texture_path,
                                    slot,
                                });
                            }
                        }
                    }
                }
            }
        }
        let mut node_shaders = Vec::new();
        let mut roles: HashSet<String> = HashSet::new();
        for material_path in &node_materials {
            let Some(material_index) = material_index.get(&material_path.to_ascii_lowercase())
            else {
                continue;
            };
            let material = &mut materials[*material_index];
            push_unique_string(&mut material.referenced_by_nodes, id.clone());
            for shader in &material.shaders {
                push_unique_string(&mut node_shaders, shader.path.clone());
                roles.insert(shader.role.clone());
            }
        }
        let compatibility = if roles.contains("composition") {
            "unsupported"
        } else if node_materials.iter().any(|path| {
            material_index
                .get(&path.to_ascii_lowercase())
                .is_some_and(|index| {
                    materials[*index]
                        .shaders
                        .iter()
                        .any(|shader| shader.role == "layer-required" && shader.source != "builtin")
                })
        }) {
            "base-layer-only"
        } else if puppet_path.is_some() || roles.contains("ignorable-effect") {
            "supported-with-effect-fallback"
        } else {
            "fully-supported"
        };
        let visual_kind = if puppet_path.is_some() {
            "puppet-mesh"
        } else if model.as_ref().is_some_and(|model| {
            matches!(model.kind.as_str(), "scene-composite" | "project-composite")
        }) {
            "composition"
        } else if model
            .as_ref()
            .is_some_and(|model| model.kind == "solid-layer")
        {
            "solid-layer"
        } else if roles.contains("composition") {
            "composition"
        } else if node.get("sequence").is_some()
            || node_materials.iter().any(|path| {
                material_index
                    .get(&path.to_ascii_lowercase())
                    .is_some_and(|index| materials[*index].sprite_sheet)
            })
        {
            "sprite-sequence"
        } else {
            "static-raster"
        }
        .to_string();
        nodes.push(NodeDependency {
            id,
            name,
            resource_path,
            puppet_path,
            visual_kind,
            crop_offset,
            model,
            materials: node_materials,
            shaders: node_shaders,
            effects: node_effects,
            compatibility: compatibility.to_string(),
        });
    }
    SceneDependencies {
        materials,
        effects,
        nodes,
    }
}

fn build_scene_manifest(
    root: &Path,
    project_source: &Path,
    cache_key: String,
    package: PkgManifest,
    asset_roots: &[ResolvedAssetRoot],
    asset_root_fingerprint: String,
) -> CachedSceneManifest {
    let mut capabilities = SceneCapabilities::default();
    let mut diagnostics = Vec::new();
    let mut assets = Vec::with_capacity(package.entries.len());
    for entry in &package.entries {
        let kind = asset_kind(&entry.path);
        let mut texture_cache_key = None;
        let mut debug_previews = Vec::new();
        let (font_resolved_path, font_web_compatible) = if kind == "font" {
            match safe_output_path(root, &entry.path) {
                Ok(source_path) => {
                    let (resolved_path, compatible) = prepare_font_for_webview(
                        root,
                        &source_path,
                        &entry.path,
                        &mut diagnostics,
                    );
                    (resolved_path, (!compatible).then_some(false))
                }
                Err(_) => {
                    diagnostics.push(SceneDiagnostic {
                        code: "TextFontFallback".to_string(),
                        severity: "warning".to_string(),
                        message: format!("字体 {} 的路径无效；已使用系统字体回退。", entry.path),
                    });
                    (None, Some(false))
                }
            }
        } else {
            (None, None)
        };
        let texture = if kind == "texture" {
            let source_path = safe_output_path(root, &entry.path).ok();
            let source = source_path
                .as_deref()
                .and_then(|path| fs::read(path).ok());
            match source.as_deref().map(inspect_tex) {
                Some(Ok(mut descriptor)) => {
                    if let Some(source_path) = source_path.as_deref() {
                        apply_texture_sidecar_animation(
                            &mut descriptor,
                            source_path,
                            &entry.path,
                            &mut diagnostics,
                        );
                    }
                    if let Some(error) = &descriptor.animation_diagnostic {
                        diagnostics.push(SceneDiagnostic {
                            code: "TextureAnimationMetadataUnreadable".to_string(),
                            severity: "warning".to_string(),
                            message: format!("无法读取 {} 的 TEXS 动画元数据：{error}", entry.path),
                        });
                    }
                    push_unique(
                        &mut capabilities.texture_formats,
                        texture_format_name(&descriptor.format),
                    );
                    let mut hasher = blake3::Hasher::new();
                    hasher.update(source.as_deref().unwrap());
                    hasher.update(&DECODER_SCHEMA_VERSION.to_le_bytes());
                    hasher.update(b"raw-channels+debug-rgba-v2");
                    let key = hasher.finalize().to_hex().to_string();
                    let cache_dir = root.join("converted").join(&key);
                    match decode_tex(source.as_deref().unwrap()) {
                        Ok((mut decoded_descriptor, decoded)) => {
                            if let Some(source_path) = source_path.as_deref() {
                                apply_texture_sidecar_animation(
                                    &mut decoded_descriptor,
                                    source_path,
                                    &entry.path,
                                    &mut diagnostics,
                                );
                            }
                            match &decoded {
                                DecodedTexture::Embedded { bytes, mime } => {
                                    let extension = if mime == "image/png" {
                                        "png"
                                    } else if mime == "image/jpeg" {
                                        "jpg"
                                    } else if mime == "video/mp4" {
                                        "mp4"
                                    } else {
                                        "gif"
                                    };
                                    let output = cache_dir.join(format!("embedded.{extension}"));
                                    if !output.is_file() {
                                        if let Err(error) = write_atomic(&output, bytes) {
                                            diagnostics.push(SceneDiagnostic {
                                                code: "TextureCacheWriteFailed".to_string(),
                                                severity: "warning".to_string(),
                                                message: format!(
                                                    "无法缓存 {}：{error}",
                                                    entry.path
                                                ),
                                            });
                                        }
                                    }
                                    #[cfg(target_os = "macos")]
                                    if mime == "video/mp4" && output.is_file() {
                                        match crate::macos_video::prepare_embedded_scene_video(&output, &cache_dir) {
                                            Ok(compatible) if compatible != output => debug_previews.push(
                                                compatible.strip_prefix(root).map(normalized_path)
                                                    .unwrap_or_else(|_| normalized_path(&compatible))),
                                            Ok(_) => {},
                                            Err(error) => diagnostics.push(SceneDiagnostic {
                                                code: "EmbeddedVideoMacPreparationFailed".to_string(),
                                                severity: "warning".to_string(),
                                                message: format!("{}：{error}", entry.path),
                                            }),
                                        }
                                    }
                                    debug_previews.push(
                                        output
                                            .strip_prefix(root)
                                            .map(normalized_path)
                                            .unwrap_or_else(|_| normalized_path(&output)),
                                    );
                                }
                                DecodedTexture::Rgba { .. } => {
                                    let output = cache_dir.join("display.png");
                                    if !output.is_file() {
                                        if let Err(error) = write_debug_preview(
                                            &output,
                                            &decoded_descriptor,
                                            &decoded,
                                            "display",
                                        ) {
                                            diagnostics.push(SceneDiagnostic {
                                                code: "TexturePreviewWriteFailed".to_string(),
                                                severity: "warning".to_string(),
                                                message: format!(
                                                    "无法生成 {} 的 RGBA 预览：{error}",
                                                    entry.path
                                                ),
                                            });
                                        }
                                    }
                                    if output.is_file() {
                                        debug_previews.push(
                                            output
                                                .strip_prefix(root)
                                                .map(normalized_path)
                                                .unwrap_or_else(|_| normalized_path(&output)),
                                        );
                                    }
                                }
                                DecodedTexture::Channels { channels, .. } => {
                                    let mut profiles = vec!["display", "r"];
                                    if *channels == 2 {
                                        profiles.push("g");
                                    }
                                    for profile in profiles {
                                        let output = cache_dir.join(format!("{profile}.png"));
                                        if !output.is_file() {
                                            if let Err(error) = write_debug_preview(
                                                &output,
                                                &decoded_descriptor,
                                                &decoded,
                                                profile,
                                            ) {
                                                diagnostics.push(SceneDiagnostic {
                                                    code: "TexturePreviewWriteFailed".to_string(),
                                                    severity: "warning".to_string(),
                                                    message: format!(
                                                        "无法生成 {} 的 {profile} 预览：{error}",
                                                        entry.path
                                                    ),
                                                });
                                                continue;
                                            }
                                        }
                                        debug_previews.push(
                                            output
                                                .strip_prefix(root)
                                                .map(normalized_path)
                                                .unwrap_or_else(|_| normalized_path(&output)),
                                        );
                                    }
                                }
                            }
                            texture_cache_key = Some(key);
                            Some(decoded_descriptor)
                        }
                        Err(error) => {
                            diagnostics.push(SceneDiagnostic {
                                code: "TextureDecodeFailed".to_string(),
                                severity: "warning".to_string(),
                                message: format!("无法解码 {}：{error}", entry.path),
                            });
                            Some(descriptor)
                        }
                    }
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
            provenance: Some(SceneAssetProvenance {
                source: "scene-pkg".to_string(),
                logical_path: entry.path.clone(),
                content_hash: texture_cache_key.clone(),
            }),
            texture_cache_key,
            debug_previews,
            resolved_path: font_resolved_path,
            font_web_compatible,
        });
    }
    let scene_json = find_scene_json(root, &package);
    let mut scene_version = None;
    let mut scene_document = None;
    if let Some(path) = &scene_json {
        match fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        {
            Some(scene) => {
                scene_version = scene.get("version").and_then(Value::as_u64);
                inspect_scene_value(&scene, &mut capabilities);
                scene_document = Some(scene);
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
    if project_source.join("shaders").is_dir() {
        capabilities.has_custom_shaders = true;
        diagnostics.push(SceneDiagnostic {
            code: "ExternalShaderAssetsUnsupported".to_string(),
            severity: "warning".to_string(),
            message: "项目目录包含包外 shaders 资源；Static Scene Runtime 尚不加载自定义 Shader。"
                .to_string(),
        });
    }
    let project_id = ["workshopid", "workshopId", "id"]
        .into_iter()
        .find_map(|key| project.get(key))
        .and_then(|value| {
            value
                .as_str()
                .map(str::to_owned)
                .or_else(|| value.as_u64().map(|value| value.to_string()))
        });
    let mut unsupported_features = Vec::new();
    if capabilities.has_scene_scripts {
        unsupported_features.push("SceneScript".to_string());
    }
    if capabilities.has_custom_shaders {
        unsupported_features.push("Custom shaders".to_string());
    }
    if capabilities.particle_layers > 0 {
        unsupported_features
            .push("Particle presets outside the restricted sprite adapter".to_string());
    }
    if capabilities.model_layers > 0 {
        unsupported_features.push("3D model layers".to_string());
    }
    if capabilities.has_video_textures {
        unsupported_features.push("Video textures".to_string());
    }
    let dependencies = analyze_dependencies(
        root,
        project_source,
        &package,
        scene_document.as_ref(),
        asset_roots,
    );
    let mut asset_resolutions = Vec::new();
    for (path, roles) in referenced_texture_paths(root, &dependencies) {
        if let Some(asset) = assets
            .iter()
            .find(|asset| asset.path.eq_ignore_ascii_case(&path))
        {
            asset_resolutions.push(SceneAssetResolution {
                path,
                status: "resolved".to_string(),
                roles,
                source: Some("scene-pkg".to_string()),
                content_hash: asset.texture_cache_key.clone(),
                message: None,
            });
            continue;
        }
        let Some((source_path, source)) = resolve_external_asset(asset_roots, &path)
            .or_else(|| resolve_external_effect_bundle_asset(asset_roots, &path))
        else {
            asset_resolutions.push(SceneAssetResolution {
                path,
                status: "missing".to_string(),
                roles,
                source: None,
                content_hash: None,
                message: Some(
                    "未在场景包、已发现的 Wallpaper Engine assets 或用户配置目录中找到。"
                        .to_string(),
                ),
            });
            continue;
        };
        if asset_kind(&path) != "texture" {
            asset_resolutions.push(SceneAssetResolution {
                path,
                status: "resolved-unconverted".to_string(),
                roles,
                source: Some(source),
                content_hash: None,
                message: Some("已精确找到外部资源；当前统一缓存器只转换 TEX 纹理。".to_string()),
            });
            continue;
        }
        let Some(mut asset) = cache_external_tex(root, &path, &source_path, &mut diagnostics)
        else {
            asset_resolutions.push(SceneAssetResolution {
                path,
                status: "decode-failed".to_string(),
                roles,
                source: Some(source),
                content_hash: None,
                message: Some("外部 TEX 已找到，但无法转换为渲染缓存。".to_string()),
            });
            continue;
        };
        let content_hash = asset.texture_cache_key.clone();
        if let Some(texture) = &asset.texture {
            push_unique(
                &mut capabilities.texture_formats,
                texture_format_name(&texture.format),
            );
        }
        asset.provenance = Some(SceneAssetProvenance {
            source: source.clone(),
            logical_path: path.clone(),
            content_hash: content_hash.clone(),
        });
        assets.push(asset);
        asset_resolutions.push(SceneAssetResolution {
            path,
            status: "resolved".to_string(),
            roles,
            source: Some(source),
            content_hash,
            message: None,
        });
    }
    for (path, roles) in scene_document
        .as_ref()
        .map(referenced_scene_font_paths)
        .unwrap_or_default()
    {
        if let Some(asset) = assets
            .iter()
            .find(|asset| asset.path.eq_ignore_ascii_case(&path))
        {
            asset_resolutions.push(SceneAssetResolution {
                path,
                status: "resolved".to_string(),
                roles,
                source: asset
                    .provenance
                    .as_ref()
                    .map(|provenance| provenance.source.clone()),
                content_hash: asset.texture_cache_key.clone(),
                message: None,
            });
            continue;
        }
        let Some((source_path, source)) = resolve_external_asset(asset_roots, &path) else {
            asset_resolutions.push(SceneAssetResolution {
                path,
                status: "missing".to_string(),
                roles,
                source: None,
                content_hash: None,
                message: Some(
                    "未在场景包、已发现的 Wallpaper Engine assets 或用户配置目录中找到包外字体。"
                        .to_string(),
                ),
            });
            continue;
        };
        let size = fs::metadata(&source_path)
            .map(|metadata| metadata.len())
            .unwrap_or_default();
        let (repaired_path, font_web_compatible) =
            prepare_font_for_webview(root, &source_path, &path, &mut diagnostics);
        assets.push(SceneAsset {
            path: path.clone(),
            kind: "font".to_string(),
            size,
            texture: None,
            texture_cache_key: None,
            debug_previews: Vec::new(),
            provenance: Some(SceneAssetProvenance {
                source: source.clone(),
                logical_path: path.clone(),
                content_hash: None,
            }),
            resolved_path: repaired_path.or_else(|| Some(normalized_path(&source_path))),
            font_web_compatible: (!font_web_compatible).then_some(false),
        });
        asset_resolutions.push(SceneAssetResolution {
            path,
            status: "resolved".to_string(),
            roles,
            source: Some(source),
            content_hash: None,
            message: Some(
                "已通过本机已安装的 Wallpaper Engine 资产根目录解析；不复制该字体。".to_string(),
            ),
        });
    }
    let renderable_nodes = dependencies
        .nodes
        .iter()
        .filter(|node| node.resource_path.is_some() && node.compatibility != "unsupported")
        .count();
    if renderable_nodes == 0 {
        unsupported_features.push("No supported static image layers".to_string());
    }
    let fallback_nodes = dependencies
        .nodes
        .iter()
        .filter(|node| node.compatibility == "supported-with-effect-fallback")
        .count();
    if fallback_nodes > 0 {
        diagnostics.push(SceneDiagnostic {
            code: "StaticEffectFallbackApplied".to_string(),
            severity: "warning".to_string(),
            message: format!("{fallback_nodes} 个图片节点将忽略效果 Shader 并渲染基础图层。"),
        });
    }
    let level = if scene_json.is_none() {
        "failed"
    } else if renderable_nodes > 0 {
        "partial"
    } else {
        "preview-only"
    }
    .to_string();
    CachedSceneManifest {
        manifest_version: SCENE_MANIFEST_VERSION,
        decoder_schema_version: DECODER_SCHEMA_VERSION,
        conversion_profile: "raw-channels+debug-rgba-v2".to_string(),
        source: SceneSource {
            package_hash: cache_key.clone(),
            package_version: package.magic.clone(),
            project_id,
            scene_version,
            asset_root_fingerprint,
        },
        scene_json_path: scene_json.map(|path| {
            path.strip_prefix(root)
                .map(normalized_path)
                .unwrap_or_else(|_| normalized_path(&path))
        }),
        cache_key,
        package,
        assets,
        asset_resolutions,
        capabilities,
        dependencies,
        compatibility: SceneCompatibility {
            level,
            supported_features: vec![
                "PKG extraction".to_string(),
                "Asset inventory".to_string(),
                "TEX metadata inspection".to_string(),
                "Static image layers".to_string(),
                "Orthographic projection".to_string(),
                "Basic transforms and blend modes".to_string(),
                "Node-level effect fallback".to_string(),
                "Typed timeline evaluation".to_string(),
                "Sprite-sheet sequences".to_string(),
                "Safe built-in effect mapping".to_string(),
                "NanoMusic 64-bin Audio Bridge".to_string(),
                "Audio-reactive base layer mapping".to_string(),
                "User-controlled Scene audio intensity".to_string(),
                "Safe foliage sway and luminance adapters".to_string(),
                "Restricted sprite particle presets".to_string(),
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

fn scene_cache_header_is_current(bytes: &[u8]) -> bool {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .is_some_and(|manifest| {
            let version = manifest.get("manifestVersion").and_then(Value::as_u64);
            // The converted pixels are unchanged. Refresh older descriptors
            // only when an effect needs TEXI addressing for its data map.
            if let Some(assets) = manifest.get("assets").and_then(Value::as_array) {
                let needs_addressing = assets.iter().any(|asset| {
                    asset.get("path").and_then(Value::as_str).is_some_and(|path| {
                        path.eq_ignore_ascii_case("shaders/effects/waterripple.frag")
                            || path.eq_ignore_ascii_case("shaders/effects/foliagesway.frag")
                    })
                });
                if needs_addressing && assets.iter().any(|asset| {
                    asset.get("texture").is_some_and(|tex| tex.is_object() && !tex["clampUv"].is_boolean())
                }) {
                    return false;
                }
            }
            let unaffected = version == Some(u64::from(SCENE_MANIFEST_VERSION - 1))
                && manifest.get("assets").and_then(Value::as_array).is_some_and(|assets|
                    assets.iter().all(|asset| asset.get("fontWebCompatible").and_then(Value::as_bool) != Some(false)));
            (version == Some(u64::from(SCENE_MANIFEST_VERSION)) || unaffected)
                && manifest.get("decoderSchemaVersion").and_then(Value::as_u64)
                    == Some(DECODER_SCHEMA_VERSION as u64)
                && manifest.get("conversionProfile").and_then(Value::as_str)
                    == Some("raw-channels+debug-rgba-v2")
        })
}

fn scene_cache_is_current(root: &Path, bytes: &[u8], asset_root_fingerprint: &str) -> bool {
    if !scene_cache_header_is_current(bytes) {
        return false;
    }
    let Ok(manifest) = serde_json::from_slice::<CachedSceneManifest>(bytes) else {
        return false;
    };
    if manifest.source.asset_root_fingerprint != asset_root_fingerprint {
        return false;
    }

    // A manifest alone is not a committed cache. Every package entry must be
    // present at its authored size. This catches interrupted extraction and,
    // importantly, old same-temp-directory races that left a valid-looking
    // manifest beside only a subset of the package files.
    !manifest.package.entries.is_empty()
        && manifest.package.entries.iter().all(|entry| {
            safe_output_path(root, &entry.path)
                .ok()
                .and_then(|path| fs::metadata(path).ok())
                .is_some_and(|metadata| metadata.is_file() && metadata.len() == entry.size)
        })
}

fn load_particle_presets(root: &Path, scene: Option<&Value>) -> HashMap<String, Value> {
    let mut presets = HashMap::new();
    let Some(objects) = scene
        .and_then(|value| value.get("objects"))
        .and_then(Value::as_array)
    else {
        return presets;
    };
    // Particle systems form a small authored graph: a scene object names a
    // root preset, and each preset may name further `children[].name` files.
    // Walk that graph instead of only returning the roots, while preserving
    // confinement and finite resource bounds for untrusted scene packages.
    let mut pending = objects
        .iter()
        .filter_map(|object| object.get("particle").and_then(Value::as_str))
        .take(256)
        .map(|relative| {
            relative
                .replace('\\', "/")
                .trim_start_matches('/')
                .to_string()
        })
        .collect::<Vec<_>>();
    let mut visited = HashSet::new();
    const MAX_PARTICLE_PRESETS: usize = 512;
    const MAX_PARTICLE_CHILDREN: usize = 64;
    while let Some(normalized) = pending.pop() {
        if presets.len() >= MAX_PARTICLE_PRESETS || !visited.insert(normalized.clone()) {
            continue;
        }
        let Ok(path) = safe_output_path(root, &normalized) else {
            continue;
        };
        let Ok(metadata) = fs::metadata(&path) else {
            continue;
        };
        if !metadata.is_file() || metadata.len() > MANIFEST_LIMIT {
            continue;
        }
        let Ok(bytes) = fs::read(path) else {
            continue;
        };
        let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        if let Some(children) = value.get("children").and_then(Value::as_array) {
            for child_path in children
                .iter()
                .filter_map(|child| child.get("name").and_then(Value::as_str))
                .take(MAX_PARTICLE_CHILDREN)
            {
                pending.push(
                    child_path
                        .replace('\\', "/")
                        .trim_start_matches('/')
                        .to_string(),
                );
            }
        }
        presets.insert(normalized, value);
    }
    presets
}

fn prepare_scene_sync(
    app: &AppHandle,
    wallpaper_directory: String,
) -> Result<PreparedScene, String> {
    let project = canonical_directory(wallpaper_directory)?;
    let project_manifest = fs::read(project.join("project.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .unwrap_or(Value::Null);
    let (package_path, _package_entry) = scene_package_path(&project, &project_manifest)
        .ok_or_else(|| "未找到与 project.json 场景入口对应的 .pkg".to_string())?;
    let cache_key = hash_file(&package_path)?;
    let cache_base = app
        .path()
        .app_cache_dir()
        .map_err(|error| format!("无法确定场景缓存目录：{error}"))?
        .join("wallpaper-scenes");
    let final_dir = cache_base.join(&cache_key);
    let manifest_path = final_dir.join("scene-manifest.json");
    let asset_roots = resolved_scene_asset_roots(app)?;
    let asset_root_fingerprint = asset_root_fingerprint(&asset_roots);

    let _prepare_guard = SCENE_CACHE_PREPARE_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .map_err(|_| "场景缓存准备锁已损坏".to_string())?;

    let cache_is_current = fs::read(&manifest_path)
        .ok()
        .is_some_and(|bytes| scene_cache_is_current(&final_dir, &bytes, &asset_root_fingerprint));
    if !cache_is_current {
        fs::create_dir_all(&cache_base)
            .map_err(|error| format!("无法创建场景缓存目录：{error}"))?;
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let temporary_dir = cache_base.join(format!(
            ".{cache_key}.extracting-{}-{nonce}",
            std::process::id()
        ));
        if temporary_dir.exists() {
            fs::remove_dir_all(&temporary_dir)
                .map_err(|error| format!("无法清理未完成的场景缓存：{error}"))?;
        }
        let result = (|| -> Result<(), String> {
            let package = extract_pkg(&package_path, &temporary_dir)?;
            copy_scene_metadata(&project, &temporary_dir)?;
            let cache_manifest = build_scene_manifest(
                &temporary_dir,
                &project,
                cache_key.clone(),
                package,
                &asset_roots,
                asset_root_fingerprint.clone(),
            );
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

    let mut package: CachedSceneManifest = serde_json::from_slice(
        &fs::read(&manifest_path).map_err(|error| format!("无法读取场景清单：{error}"))?,
    )
    .map_err(|error| format!("场景清单格式无效：{error}"))?;
    #[cfg(windows)]
    {
        // Resolve the Scene cache root itself because it can be a Windows junction.
        // Only authorize the completed entry at its expected location under that root.
        let expected = cache_base
            .canonicalize()
            .map_err(|error| format!("无法定位场景缓存根目录：{error}"))?
            .join(&cache_key);
        let resolved = final_dir
            .canonicalize()
            .map_err(|error| format!("无法定位场景缓存：{error}"))?;
        if resolved != expected {
            return Err("场景缓存路径超出应用缓存范围".into());
        }
        app.asset_protocol_scope()
            .allow_directory(&resolved, true)
            .map_err(|error| format!("无法授权场景缓存目录：{error}"))?;
    }
    let preview_path = ["preview.jpg", "preview.jpeg", "preview.png", "preview.gif"]
        .into_iter()
        .map(|name| final_dir.join(name))
        .find(|path| path.is_file())
        .map(|path| normalized_path(&path));
    let scene = package.scene_json_path.as_deref().and_then(|path| {
        let path = Path::new(path);
        let path = if path.is_absolute() {
            path.to_path_buf()
        } else {
            final_dir.join(path)
        };
        fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
    });
    if let Some(source) = scene.as_ref() { hydrate_standalone_models(&final_dir, source, &mut package); }
    let particle_presets = load_particle_presets(&final_dir, scene.as_ref());
    let project_properties = fs::read(final_dir.join("project.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|project| project.pointer("/general/properties").cloned())
        .and_then(|properties| properties.as_object().cloned())
        .map(|properties| properties.into_iter().collect())
        .unwrap_or_default();
    Ok(PreparedScene {
        #[cfg(windows)]
        gpu_memory: scene_gpu_memory(),
        cache_key,
        root_dir: normalized_path(&final_dir),
        scene_json_path: package.scene_json_path.as_deref().map(|path| {
            let path = Path::new(path);
            if path.is_absolute() {
                normalized_path(path)
            } else {
                normalized_path(&final_dir.join(path))
            }
        }),
        preview_path,
        manifest_path: normalized_path(&manifest_path),
        compatibility: package.compatibility.clone(),
        manifest: package,
        scene,
        particle_presets,
        project_properties,
        asset_roots: asset_roots
            .iter()
            .map(|root| SceneAssetRoot {
                path: normalized_path(&root.path),
                source: root.source.clone(),
                available: true,
            })
            .collect(),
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

const BRIDGE_SCRIPT: &str = include_str!("../../src/extensions/runtime/legacyWebBridge.js");
// Pixi's CSP build uses ordinary uniform setters in place of new Function.
const PIXI_CSP: &str = include_str!("../../src/extensions/runtime/vendor/pixi-unsafe-eval/unsafe-eval.min.js");

fn prepare_cubism_page(html: &mut String) -> bool {
    let lower = html.to_ascii_lowercase();
    if !lower.contains("live2dcubismcore") {
        return false;
    }
    if let Some(index) = lower.find("pixi.min.js") {
        if let Some(end) = lower[index..].find("</script>") {
            let script = format!(
                "<script>if (window.PIXI?.VERSION?.startsWith('6.')) {{\n{PIXI_CSP}\n}}</script>"
            );
            html.insert_str(index + end + "</script>".len(), &script);
        }
    }
    true
}
const KINETIC_LYRICS_ADAPTER: &str = include_str!("../../src/extensions/runtime/kineticLyricsAdapter.js");
const SONIC_TOPOGRAPHY_ADAPTER: &str = include_str!("../../src/extensions/runtime/sonicTopographyAdapter.js");

fn web_visual_adapter(project: &Path, file: &Path) -> Option<String> {
    if file != project.join("index.html") {
        return None;
    }
    let manifest = project.join("project.json").canonicalize().ok()?;
    if !manifest.starts_with(project)
        || !fs::metadata(&manifest).is_ok_and(|meta| meta.is_file() && meta.len() <= MANIFEST_LIMIT)
    {
        return None;
    }
    let bytes = fs::read(manifest).ok()?;
    let manifest: Value = serde_json::from_slice(&bytes).ok()?;
    match manifest.get("workshopid")?.as_str()? {
        "3837239839" => Some(KINETIC_LYRICS_ADAPTER.to_owned()),
        "3747222633" => Some(SONIC_TOPOGRAPHY_ADAPTER.to_owned()),
        "3838635034" => rumble_clock_defaults(&manifest),
        _ => None,
    }
}

fn rumble_clock_defaults(manifest: &Value) -> Option<String> {
    let properties = manifest.pointer("/general/properties")?.as_object()?;
    let settings: serde_json::Map<String, Value> = properties
        .iter()
        .filter_map(|(name, property)| {
            let value = property.get("value")?;
            let supported = match property.get("type")?.as_str()? {
                "bool" => value.is_boolean(),
                "slider" => value.is_number(),
                "combo" => value.is_number() || value.is_string(),
                "color" | "textinput" | "text" => value.is_string(),
                _ => false,
            };
            supported.then(|| (name.clone(), serde_json::json!({ "value": value })))
        })
        .collect();
    // Embed JSON as a string so property names retain their data semantics.
    // Escaping '<' keeps an authored text value inside the inline script.
    let json = serde_json::to_string(&settings).ok()?;
    let literal = serde_json::to_string(&json).ok()?.replace('<', "\\u003c");
    Some(format!(
        "window.addEventListener('load', () => {{ window.wallpaperPropertyListener?.applyUserProperties?.(JSON.parse({literal})); }}, {{ once: true }});"
    ))
}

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
    let mut parts = path.splitn(3, '/');
    let token = parts.next().unwrap_or("");
    let id = parts.next().unwrap_or("");
    let project = match crate::web_visual::resolve(token, id) {
        Ok(root) => root,
        Err(_) => return protocol_error(http::StatusCode::FORBIDDEN, "invalid or expired visual session"),
    };
    let Some(relative_value) = parts.next().and_then(decode_uri_path).as_deref().and_then(safe_relative_path) else {
        return protocol_error(http::StatusCode::BAD_REQUEST, "invalid resource path");
    };
    let _ = app;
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
    let mut wasm = "";
    if mime.starts_with("text/html") {
        if let Ok(mut html) = String::from_utf8(body.clone()) {
            if prepare_cubism_page(&mut html) {
                wasm = " 'wasm-unsafe-eval'";
            }
            let lowercase = html.to_ascii_lowercase();
            if let Some(adapter) = web_visual_adapter(&project, &file) {
                let end = lowercase.rfind("</body>").unwrap_or(html.len());
                html.insert_str(end, &format!("<script>{adapter}</script>"));
            }
            let bridge = format!("<script>{}</script>", BRIDGE_SCRIPT.replace("__NANO_VISUAL_NONCE__", &format!("\"{token}\"")));
            if let Some(index) = lowercase.find("<head>") {
                html.insert_str(index + 6, &bridge);
            } else {
                html.insert_str(0, &bridge);
            }
            body = html.into_bytes();
        }
    }
    let prefix = if cfg!(any(target_os="windows", target_os="android")) { format!("http://nanovisual.localhost/{token}/{id}/") } else { format!("nanovisual://localhost/{token}/{id}/") };
    let csp = format!("default-src 'none'; script-src {prefix} 'unsafe-inline'{wasm} blob:; style-src {prefix} 'unsafe-inline'; img-src {prefix} data: blob:; media-src {prefix} data: blob:; font-src {prefix} data:; connect-src {prefix}; worker-src {prefix} blob:; object-src 'none'; frame-src 'none'; base-uri {prefix}; form-action 'none'");
    http::Response::builder().status(http::StatusCode::OK)
        .header(http::header::CONTENT_TYPE, mime)
        .header(http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", csp)
        .body(body).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rumble_clock_defaults_include_visual_settings_without_local_paths() {
        let manifest = serde_json::json!({"general": {"properties": {
            "barheight": {"type": "slider", "value": 250},
            "showclock": {"type": "bool", "value": true},
            "caption": {"type": "textinput", "value": "</script>"},
            "background": {"type": "file", "value": "C:/image.png"},
            "group": {"type": "group", "value": true}
        }}});
        let adapter = rumble_clock_defaults(&manifest).unwrap();
        assert!(adapter.contains("barheight") && adapter.contains("showclock"));
        assert!(adapter.contains("\\u003c/script>"));
        assert!(!adapter.contains("</script>") && !adapter.contains("C:/image.png"));
        assert!(!adapter.contains("group"));
    }

    #[test]
    fn scene_diagnostics_follow_build_policy() {
        let enabled = cfg!(debug_assertions) || env!("NANOMUSIC_BUILD_SCENE_DIAGNOSTICS") == "1";
        if let Ok(expected) = std::env::var("NANOMUSIC_TEST_EXPECT_SCENE_DIAGNOSTICS") {
            assert_eq!(u8::from(enabled).to_string(), expected);
        }
        assert_eq!(require_scene_diagnostics().is_ok(), enabled);
        assert_eq!(scene_acceptance_output_root(None).is_ok(), enabled);

        let qa_output = std::env::temp_dir().join("nanomusic-scene-qa");
        assert_eq!(
            scene_acceptance_output_root(Some(qa_output.clone().into_os_string())).unwrap(),
            qa_output,
        );
        assert!(scene_acceptance_output_root(Some("relative".into())).is_err());
    }

    fn fixture(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("nanomusic-visual-{name}-{}", now_ms()));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn standalone_material_table_is_bounded_and_does_not_escape_package() {
        let root = fixture("standalone-material");
        let bytes = |version: &[u8], material: &[u8]| {
            let mut bytes = version.to_vec();
            for value in [15u32, 1, 1] { bytes.extend_from_slice(&value.to_le_bytes()); }
            bytes.extend_from_slice(material); bytes.push(0); bytes
        };
        for version in [b"MDLV0016\0", b"MDLV0023\0"] {
            fs::write(root.join("model.mdl"), bytes(version, b"materials/real.json")).unwrap();
            assert_eq!(standalone_model_material(&root, "model.mdl"), Some("materials/real.json".to_owned()));
        }
        for material in [b"materials/../outside.json".as_slice(), b"/outside.json", b"materials/invalid\xff.json"] {
            fs::write(root.join("model.mdl"), bytes(b"MDLV0023\0", material)).unwrap();
            assert!(standalone_model_material(&root, "model.mdl").is_none());
        }
        fs::write(root.join("model.mdl"), b"MDLV0023\0").unwrap();
        assert!(standalone_model_material(&root, "model.mdl").is_none());
        assert!(standalone_model_material(&root, "../model.mdl").is_none());
        fs::remove_dir_all(root).unwrap();
    }

    fn test_texture_descriptor(width: u32, height: u32) -> TextureDescriptor {
        TextureDescriptor {
            container_version: "TEXV0005".to_string(),
            image_version: "TEXI0001".to_string(),
            clamp_uv: false,
            block_version: "TEXB0003".to_string(),
            width,
            height,
            storage_width: width,
            storage_height: height,
            format: TextureFormat::EmbeddedImage,
            image_count: 1,
            mipmap_count: None,
            mip_level: 0,
            lz4_compressed: false,
            payload_size: 0,
            decompressed_size: None,
            channel_layout: "encoded".to_string(),
            color_space: "unknown".to_string(),
            alpha_mode: "embedded".to_string(),
            origin: "top-left".to_string(),
            embedded_mime: None,
            animation: None,
            animation_diagnostic: None,
            alpha_grid: None,
        }
    }

    fn synthetic_vhea_1_1_font() -> Vec<u8> {
        // Minimal bounded SFNT directory: head plus vhea. The test does not
        // claim this is a drawable font; it pins the byte-level compatibility
        // repair and checksum contract without depending on a licensed font.
        let mut bytes = vec![0u8; 144];
        bytes[0..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
        bytes[4..6].copy_from_slice(&2u16.to_be_bytes());
        let head_directory = 12;
        bytes[head_directory..head_directory + 4].copy_from_slice(&SFNT_HEAD.to_be_bytes());
        bytes[head_directory + 8..head_directory + 12].copy_from_slice(&64u32.to_be_bytes());
        bytes[head_directory + 12..head_directory + 16].copy_from_slice(&12u32.to_be_bytes());
        let vhea_directory = 28;
        bytes[vhea_directory..vhea_directory + 4].copy_from_slice(&SFNT_VHEA.to_be_bytes());
        bytes[vhea_directory + 8..vhea_directory + 12].copy_from_slice(&96u32.to_be_bytes());
        bytes[vhea_directory + 12..vhea_directory + 16].copy_from_slice(&36u32.to_be_bytes());
        bytes[96..100].copy_from_slice(&0x0001_1000u32.to_be_bytes());
        bytes
    }

    #[test]
    fn mac_cmap_accepts_bounded_byte_offsets_and_keeps_windows_preflight() {
        // cmap subtables use byte offsets; format 14 can precede an odd offset.
        let mut bytes = vec![0u8; 304];
        bytes[0..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
        bytes[4..6].copy_from_slice(&1u16.to_be_bytes());
        bytes[12..16].copy_from_slice(&SFNT_CMAP.to_be_bytes());
        bytes[20..24].copy_from_slice(&28u32.to_be_bytes());
        bytes[24..28].copy_from_slice(&275u32.to_be_bytes());
        bytes[30..32].copy_from_slice(&1u16.to_be_bytes());
        bytes[36..40].copy_from_slice(&13u32.to_be_bytes());
        bytes[43..45].copy_from_slice(&262u16.to_be_bytes());
        assert!(validate_font_layout_for_webview(&bytes, true).is_ok());
        assert!(validate_font_layout_for_webview(&bytes, false).is_err());
        bytes[36..40].copy_from_slice(&274u32.to_be_bytes());
        assert!(validate_font_layout_for_webview(&bytes, true).is_err());
        bytes[36..40].copy_from_slice(&4u32.to_be_bytes());
        assert!(validate_font_layout_for_webview(&bytes, true).is_err());
    }

    #[test]
    fn repairs_only_the_webview_rejected_vhea_1_1_marker_and_checksums() {
        let source = synthetic_vhea_1_1_font();
        let repaired = repair_webview_vhea_version(&source)
            .unwrap()
            .expect("vhea 1.1 requires a compatibility copy");
        assert_eq!(&repaired[96..100], &0x0001_0000u32.to_be_bytes());
        assert_eq!(sfnt_checksum(&repaired), SFNT_CHECKSUM_MAGIC);
        assert_eq!(
            u32::from_be_bytes(repaired[32..36].try_into().unwrap()),
            sfnt_checksum(&repaired[96..132]),
        );
        let already_compatible = repair_webview_vhea_version(&repaired).unwrap();
        assert!(already_compatible.is_none());
    }

    #[test]
    fn repairs_integer_minor_vhea_only_with_a_matching_metric_layout() {
        let mut source = synthetic_vhea_1_1_font();
        source[96..100].copy_from_slice(&0x0001_0001u32.to_be_bytes());
        source[130..132].copy_from_slice(&1u16.to_be_bytes());
        assert!(repair_webview_vhea_version(&source).is_err());
        source[4..6].copy_from_slice(&3u16.to_be_bytes());
        source[44..48].copy_from_slice(b"vmtx");
        source[52..56].copy_from_slice(&140u32.to_be_bytes());
        source[56..60].copy_from_slice(&4u32.to_be_bytes());
        let repaired = repair_webview_vhea_version(&source).unwrap().unwrap();
        assert_eq!(&repaired[96..100], &0x0001_0000u32.to_be_bytes());
        assert_eq!(sfnt_checksum(&repaired), SFNT_CHECKSUM_MAGIC);
        source[128..130].copy_from_slice(&1u16.to_be_bytes());
        assert!(repair_webview_vhea_version(&source).is_err());
    }

    #[test]
    fn reads_external_tex_json_spritesheet_before_alpha_grid_inference() {
        let root = fixture("tex-json-spritesheet");
        let source = root.join("materials/particle/nature/leaves2.tex");
        fs::create_dir_all(source.parent().unwrap()).unwrap();
        fs::write(&source, b"source-is-not-read-by-sidecar-loader").unwrap();
        fs::write(
            source.with_extension("tex-json"),
            r#"{
              "spritesheetsequences": [{
                "duration": 1,
                "frames": 30,
                "width": 85.334,
                "height": 102.4
              }]
            }"#,
        )
        .unwrap();
        let mut descriptor = test_texture_descriptor(512, 512);
        let mut diagnostics = Vec::new();
        apply_texture_sidecar_animation(
            &mut descriptor,
            &source,
            "materials/particle/nature/leaves2.tex",
            &mut diagnostics,
        );
        let animation = descriptor.animation.expect("authoritative sidecar animation");
        assert_eq!(animation.version, "tex-json-spritesheet");
        assert_eq!(animation.frames.len(), 30);
        assert!((animation.frames[0].width - 85.334).abs() < 0.01);
        assert!((animation.frames[29].x - 5.0 * 85.334).abs() < 0.01);
        assert!((animation.frames[29].y - 4.0 * 102.4).abs() < 0.01);
        assert!(diagnostics.is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn recursively_loads_bounded_particle_child_presets() {
        let root = fixture("particle-child-presets");
        fs::create_dir_all(root.join("particles/presets")).unwrap();
        fs::write(
            root.join("scene.json"),
            r#"{"objects":[{"particle":"particles/presets/root.json"}]}"#,
        )
        .unwrap();
        fs::write(
            root.join("particles/presets/root.json"),
            r#"{"children":[{"name":"particles/presets/child.json"}]}"#,
        )
        .unwrap();
        fs::write(
            root.join("particles/presets/child.json"),
            r#"{"children":[{"name":"particles/presets/grandchild.json"},{"name":"../../outside.json"}]}"#,
        )
        .unwrap();
        fs::write(
            root.join("particles/presets/grandchild.json"),
            r#"{"children":[{"name":"particles/presets/root.json"}]}"#,
        )
        .unwrap();

        let scene = fs::read(root.join("scene.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
        let presets = load_particle_presets(&root, scene.as_ref());
        assert_eq!(presets.len(), 3);
        assert!(presets.contains_key("particles/presets/root.json"));
        assert!(presets.contains_key("particles/presets/child.json"));
        assert!(presets.contains_key("particles/presets/grandchild.json"));
        assert!(!presets.contains_key("../../outside.json"));
        fs::remove_dir_all(root).unwrap();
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

        let template_scene = fixture("template-scene");
        fs::write(template_scene.join("gifscene.pkg"), [0_u8; 4]).unwrap();
        fs::write(
            template_scene.join("project.json"),
            r#"{"type":"scene","title":"GIF template","file":"gifscene.json"}"#,
        )
        .unwrap();
        let scanned_template = scan_manifest(&template_scene.join("project.json")).unwrap();
        assert_eq!(scanned_template.entry_file, "gifscene.pkg");

        let video_only = supported_visual_kinds(Some(vec!["video".to_string()]));
        assert!(scan_manifest_with_kinds(&video.join("project.json"), &video_only).is_some());
        assert!(scan_manifest_with_kinds(&web.join("project.json"), &video_only).is_none());
        assert!(scan_manifest_with_kinds(&scene.join("project.json"), &video_only).is_none());
        assert!(supported_visual_kinds(Some(Vec::new())).is_empty());

        fs::remove_dir_all(web).unwrap();
        fs::remove_dir_all(video).unwrap();
        fs::remove_dir_all(scene).unwrap();
        fs::remove_dir_all(template_scene).unwrap();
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
    fn external_asset_resolver_is_ordered_and_path_confined() {
        let first = fixture("asset-root-first");
        let second = fixture("asset-root-second");
        fs::create_dir_all(first.join("materials/particle/smoke")).unwrap();
        fs::create_dir_all(second.join("materials/particle/smoke")).unwrap();
        fs::write(
            first.join("materials/particle/smoke/smoke2light.tex"),
            b"first",
        )
        .unwrap();
        fs::write(
            second.join("materials/particle/smoke/smoke2light.tex"),
            b"second",
        )
        .unwrap();
        let roots = vec![
            ResolvedAssetRoot {
                path: fs::canonicalize(&first).unwrap(),
                source: "we-assets".to_string(),
            },
            ResolvedAssetRoot {
                path: fs::canonicalize(&second).unwrap(),
                source: "user-assets".to_string(),
            },
        ];
        let (path, source) =
            resolve_external_asset(&roots, "materials/particle/smoke/smoke2light.tex").unwrap();
        assert_eq!(source, "we-assets");
        assert_eq!(fs::read(path).unwrap(), b"first");
        assert!(resolve_external_asset(&roots, "../outside.tex").is_none());
        assert!(resolve_external_asset(&roots, r"C:\\outside.tex").is_none());
        fs::remove_dir_all(first).unwrap();
        fs::remove_dir_all(second).unwrap();
    }

    #[test]
    fn shader_sampler_defaults_are_confined_and_canonicalized_as_engine_materials() {
        assert_eq!(
            shader_default_texture_path("pattern/voronoi_local"),
            Some("materials/pattern/voronoi_local.tex".to_string())
        );
        assert_eq!(
            shader_default_texture_path("materials/gradient/gradient_ferro_fluid.tex"),
            Some("materials/gradient/gradient_ferro_fluid.tex".to_string())
        );
        assert_eq!(shader_default_texture_path("../outside"), None);
        assert_eq!(shader_default_texture_path(r"C:\\outside"), None);
    }

    #[test]
    fn engine_runtime_targets_are_not_missing_disk_assets() {
        for path in ["materials/_rt_FullFrameBuffer.tex", "materials/_rt_MipMappedFrameBuffer.tex", "materials/_rt_shadowAtlas.tex", "materials/_alias_lightCookie.tex", "materials/_rt_imageLayerComposite_13_b.tex"] {
            assert!(is_runtime_texture_path(path));
        }
        assert!(!is_runtime_texture_path("materials/_rt_unknown.tex"));
        assert!(!is_runtime_texture_path("materials/particle/halo_2.tex"));
    }

    #[test]
    fn external_shader_resolver_finds_standard_effect_bundle_without_name_dispatch() {
        let root = fixture("asset-root-standard-shader");
        let shader = root
            .join("effects/twirl/shaders/effects/twirl.frag");
        fs::create_dir_all(shader.parent().unwrap()).unwrap();
        fs::write(&shader, "void main() {}\n").unwrap();
        let roots = vec![ResolvedAssetRoot {
            path: fs::canonicalize(&root).unwrap(),
            source: "we-assets".to_string(),
        }];

        let (resolved, source) = resolve_external_shader_asset(
            &roots,
            "shaders/effects/twirl.frag",
        )
        .unwrap();
        assert_eq!(source, "we-assets");
        assert_eq!(fs::read_to_string(resolved).unwrap(), "void main() {}\n");
        assert!(resolve_external_shader_asset(&roots, "../twirl.frag").is_none());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn scene_document_uses_the_project_declared_template_entry() {
        let root = fixture("declared-scene-document");
        fs::write(
            root.join("project.json"),
            r#"{"type":"scene","file":"gifscene.json"}"#,
        )
        .unwrap();
        fs::write(root.join("gifscene.json"), r#"{"objects":[]}"#).unwrap();
        // A stray conventional entry must not override the declared template.
        fs::write(root.join("scene.json"), r#"{"objects":[{"id":1}]}"#).unwrap();
        let package = PkgManifest {
            magic: "PKGV0024".to_string(),
            entries: vec![
                crate::scene_pkg::PkgEntry {
                    path: "scene.json".to_string(),
                    offset: 0,
                    size: 1,
                },
                crate::scene_pkg::PkgEntry {
                    path: "gifscene.json".to_string(),
                    offset: 1,
                    size: 1,
                },
            ],
        };

        assert_eq!(find_scene_json(&root, &package), Some(root.join("gifscene.json")));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn dependency_manifest_exposes_resolved_engine_shader_stages_to_the_webview() {
        let root = fixture("external-standard-shader-manifest");
        let asset_root = fixture("external-standard-shader-assets");
        fs::create_dir_all(root.join("materials")).unwrap();
        fs::write(
            root.join("materials/twirl.json"),
            r#"{"passes":[{"shader":"effects/twirl"}]}"#,
        )
        .unwrap();
        let shader_root = asset_root.join("effects/twirl/shaders/effects");
        fs::create_dir_all(&shader_root).unwrap();
        fs::write(shader_root.join("twirl.vert"), "void main() {}\n").unwrap();
        fs::write(shader_root.join("twirl.frag"), "void main() {}\n").unwrap();
        let package = PkgManifest {
            magic: "PKGV0024".to_string(),
            entries: vec![crate::scene_pkg::PkgEntry {
                path: "materials/twirl.json".to_string(),
                offset: 0,
                size: 1,
            }],
        };
        let roots = vec![ResolvedAssetRoot {
            path: fs::canonicalize(&asset_root).unwrap(),
            source: "we-assets".to_string(),
        }];

        let dependencies = analyze_dependencies(&root, &root, &package, None, &roots);
        let shaders = &dependencies.materials[0].shaders;
        assert_eq!(shaders.len(), 2);
        assert!(shaders.iter().all(|shader| shader.source == "external"));
        assert!(shaders.iter().all(|shader| shader
            .resolved_path
            .as_deref()
            .is_some_and(|path| path
                .replace('\\', "/")
                .contains("effects/twirl/shaders/effects/twirl"))));

        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(asset_root).unwrap();
    }

    #[test]
    fn dependency_manifest_compiles_an_external_standard_effect_bundle() {
        let root = fixture("external-standard-effect-scene");
        let asset_root = fixture("external-standard-effect-assets");
        let effect_root = asset_root.join("effects/twirl");
        fs::create_dir_all(effect_root.join("materials/effects")).unwrap();
        fs::create_dir_all(effect_root.join("shaders/effects")).unwrap();
        fs::write(
            effect_root.join("effect.json"),
            r#"{"passes":[{"material":"materials/effects/twirl.json"}]}"#,
        )
        .unwrap();
        fs::write(
            effect_root.join("materials/effects/twirl.json"),
            r#"{"passes":[{"shader":"effects/twirl"}]}"#,
        )
        .unwrap();
        fs::write(effect_root.join("shaders/effects/twirl.vert"), "void main() {}\n").unwrap();
        fs::write(effect_root.join("shaders/effects/twirl.frag"), "void main() {}\n").unwrap();
        let package = PkgManifest {
            magic: "PKGV0024".to_string(),
            entries: Vec::new(),
        };
        let roots = vec![ResolvedAssetRoot {
            path: fs::canonicalize(&asset_root).unwrap(),
            source: "we-assets".to_string(),
        }];
        let scene = serde_json::json!({
            "objects": [{"id": 42, "effects": [{"file": "effects/twirl/effect.json"}]}]
        });

        let dependencies = analyze_dependencies(&root, &root, &package, Some(&scene), &roots);
        assert_eq!(dependencies.effects.len(), 1);
        assert_eq!(dependencies.effects[0].path, "effects/twirl/effect.json");
        assert_eq!(dependencies.materials.len(), 1);
        assert_eq!(dependencies.materials[0].path, "materials/effects/twirl.json");
        assert!(dependencies.materials[0]
            .shaders
            .iter()
            .all(|shader| shader.source == "external" && shader.resolved_path.is_some()));
        assert_eq!(dependencies.nodes[0].effects[0].file, "effects/twirl/effect.json");

        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(asset_root).unwrap();
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn retains_media_system_samplers_without_treating_them_as_files() {
        let value = serde_json::json!({"passes":[{
            "shader":"genericimage2", "textures":["cover"],
            "usertextures":[{"name":"$mediaThumbnail","type":"system"}]
        }]});
        let material = material_dependency_from_value("materials/cover.json".into(), &value, &HashMap::new(), Path::new("/nonexistent"), &[]);
        assert_eq!(material.passes[0].textures[0].path, "materials/cover.tex");
        assert_eq!(material.passes[0].user_textures[0].path, "$mediaThumbnail");
        let textures = serde_json::json!([null, {"name":"$mediaPreviousThumbnail","type":"system"}, {"name":"$unsupported","type":"system"}]);
        let refs = effect_texture_references(textures.as_array(), &HashMap::new(), "effect0:pass0:user");
        assert_eq!(refs.len(), 1);
        assert_eq!(refs[0].path, "$mediaPreviousThumbnail");
        assert_eq!(refs[0].slot, "effect0:pass0:user[1]");
    }

    #[test]
    fn steam_vdf_library_paths_are_discovered_without_recursive_search() {
        let steam = fixture("steam-vdf");
        fs::create_dir_all(steam.join("steamapps")).unwrap();
        fs::write(
            steam.join("steamapps/libraryfolders.vdf"),
            r#""libraryfolders"
{
  "0" { "path" "D:\\SteamLibrary" }
}"#,
        )
        .unwrap();
        let libraries = steam_library_roots(&steam);
        assert!(libraries.iter().any(|path| path == &steam));
        assert!(libraries
            .iter()
            .any(|path| path == &PathBuf::from(r"D:\SteamLibrary")));
        fs::remove_dir_all(steam).unwrap();
    }

    #[test]
    fn parses_windows_registry_steam_install_path_without_assuming_drive() {
        let output =
            "HKEY_LOCAL_MACHINE\\SOFTWARE\\Valve\\Steam\n    InstallPath    REG_SZ    D:\\steam\n";
        assert_eq!(
            registry_query_path(output),
            Some(PathBuf::from(r"D:\steam"))
        );
        assert_eq!(registry_query_path("no registry value"), None);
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

        let manifest = build_scene_manifest(
            &root,
            &root,
            "test-hash".to_string(),
            package,
            &[],
            String::new(),
        );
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

    #[test]
    fn texture_cache_requires_the_current_decoder_schema_and_profile() {
        let current = format!(
            r#"{{"manifestVersion":{SCENE_MANIFEST_VERSION},"decoderSchemaVersion":{DECODER_SCHEMA_VERSION},"conversionProfile":"raw-channels+debug-rgba-v2"}}"#
        );
        assert!(scene_cache_header_is_current(current.as_bytes()));
        let stale = format!(
            r#"{{"manifestVersion":{SCENE_MANIFEST_VERSION},"decoderSchemaVersion":{},"conversionProfile":"raw-channels+debug-rgba-v2"}}"#,
            DECODER_SCHEMA_VERSION.saturating_sub(1)
        );
        assert!(!scene_cache_header_is_current(stale.as_bytes()));
        assert!(!scene_cache_header_is_current(b"{}"));
    }

    #[test]
    fn displacement_cache_requires_texture_addressing_metadata() {
        let mut manifest = serde_json::json!({
            "manifestVersion": SCENE_MANIFEST_VERSION,
            "decoderSchemaVersion": DECODER_SCHEMA_VERSION,
            "conversionProfile": "raw-channels+debug-rgba-v2",
            "assets": [{"path":"materials/background.tex","texture":{}}]
        });
        let current = |data: &Value| scene_cache_header_is_current(&serde_json::to_vec(data).unwrap());
        assert!(current(&manifest));
        manifest["assets"].as_array_mut().unwrap().push(serde_json::json!({"path":"shaders/effects/waterripple.frag"}));
        assert!(!current(&manifest));
        manifest["assets"][0]["texture"]["clampUv"] = false.into();
        assert!(current(&manifest));
    }

    #[test]
    fn previous_font_cache_is_reused_unless_it_rejected_a_font() {
        let mut manifest = serde_json::json!({
            "manifestVersion": SCENE_MANIFEST_VERSION - 1,
            "decoderSchemaVersion": DECODER_SCHEMA_VERSION,
            "conversionProfile": "raw-channels+debug-rgba-v2",
            "assets": [{"path": "fonts/face.ttf"}]
        });
        assert!(scene_cache_header_is_current(&serde_json::to_vec(&manifest).unwrap()));
        manifest["assets"][0]["fontWebCompatible"] = Value::Bool(false);
        assert!(!scene_cache_header_is_current(&serde_json::to_vec(&manifest).unwrap()));
    }

    #[test]
    fn scene_cache_rejects_a_current_manifest_with_missing_package_files() {
        let root = fixture("incomplete-scene-cache");
        let manifest = serde_json::json!({
            "manifestVersion": SCENE_MANIFEST_VERSION,
            "decoderSchemaVersion": DECODER_SCHEMA_VERSION,
            "conversionProfile": "raw-channels+debug-rgba-v2",
            "cacheKey": "fixture",
            "package": {
                "magic": "PKGV0024",
                "entries": [{ "path": "scene.json", "offset": 0, "size": 2 }]
            },
            "sceneJsonPath": "scene.json",
            "source": {
                "packageHash": "fixture",
                "packageVersion": "PKGV0024",
                "projectId": null,
                "sceneVersion": 1,
                "assetRootFingerprint": ""
            },
            "assets": [],
            "capabilities": {
                "imageLayers": 0,
                "textLayers": 0,
                "particleLayers": 0,
                "modelLayers": 0,
                "audioLayers": 0,
                "hasTimelineAnimations": false,
                "hasSceneScripts": false,
                "hasCustomShaders": false,
                "hasVideoTextures": false,
                "hasPostProcessing": false,
                "textureFormats": [],
                "blendModes": []
            },
            "compatibility": {
                "level": "partial",
                "supportedFeatures": [],
                "unsupportedFeatures": [],
                "warnings": []
            },
            "dependencies": { "materials": [], "effects": [], "nodes": [] }
        });
        let bytes = serde_json::to_vec(&manifest).unwrap();

        assert!(!scene_cache_is_current(&root, &bytes, ""));
        fs::write(root.join("scene.json"), b"{}").unwrap();
        assert!(scene_cache_is_current(&root, &bytes, ""));

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn canonicalizes_dotted_texture_basenames_before_treating_them_as_extensions() {
        let assets = HashMap::from([(
            "materials/swiper4_right_bg.c057a0f3.tex".to_string(),
            "materials/swiper4_right_bg.c057a0f3.tex".to_string(),
        )]);
        assert_eq!(
            canonical_asset_path(&assets, "swiper4_right_bg.c057a0f3", "materials/", ".tex"),
            "materials/swiper4_right_bg.c057a0f3.tex"
        );
    }

    #[test]
    fn manifests_puppet_and_material_sprite_sheet_dependencies() {
        let root = fixture("puppet-dependencies");
        fs::create_dir_all(root.join("models")).unwrap();
        fs::create_dir_all(root.join("materials")).unwrap();
        fs::write(
            root.join("models/rapi.json"),
            r#"{"material":"materials/rapi.json","puppet":"models/rapi_puppet.mdl","cropoffset":"811 -38.5"}"#,
        )
        .unwrap();
        fs::write(
            root.join("materials/rapi.json"),
            r#"{"passes":[{"combos":{"SPRITESHEET":1},"textures":["rapi.frame01"]}]}"#,
        )
        .unwrap();
        fs::write(root.join("materials/rapi.frame01.tex"), []).unwrap();
        fs::write(root.join("models/rapi_puppet.mdl"), []).unwrap();
        let package = PkgManifest {
            magic: "PKGV0018".to_string(),
            entries: vec![
                crate::scene_pkg::PkgEntry {
                    path: "models/rapi.json".to_string(),
                    offset: 0,
                    size: 1,
                },
                crate::scene_pkg::PkgEntry {
                    path: "models/rapi_puppet.mdl".to_string(),
                    offset: 1,
                    size: 1,
                },
                crate::scene_pkg::PkgEntry {
                    path: "materials/rapi.json".to_string(),
                    offset: 2,
                    size: 1,
                },
                crate::scene_pkg::PkgEntry {
                    path: "materials/rapi.frame01.tex".to_string(),
                    offset: 3,
                    size: 1,
                },
            ],
        };
        let scene =
            serde_json::json!({"objects":[{"id":13,"name":"Rapi","image":"models/rapi.json"}]});
        let dependencies = analyze_dependencies(&root, &root, &package, Some(&scene), &[]);
        assert_eq!(
            dependencies.nodes[0].puppet_path.as_deref(),
            Some("models/rapi_puppet.mdl")
        );
        assert_eq!(dependencies.nodes[0].visual_kind, "puppet-mesh");
        assert_eq!(dependencies.nodes[0].crop_offset, Some([811.0, -38.5]));
        assert_eq!(
            dependencies.nodes[0].compatibility,
            "supported-with-effect-fallback"
        );
        assert!(dependencies.materials[0].sprite_sheet);
        assert_eq!(
            dependencies.materials[0].textures[0].path,
            "materials/rapi.frame01.tex"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn normalizes_engine_virtual_models_without_package_files() {
        let root = fixture("virtual-models");
        fs::create_dir_all(&root).unwrap();
        let package = PkgManifest {
            magic: "PKGV0024".to_string(),
            entries: Vec::new(),
        };
        let scene = serde_json::json!({"objects":[
            {"id":1,"name":"Solid","image":"models/util/solidlayer.json"},
            {"id":2,"name":"Local","image":"models/util/composelayer.json"},
            {"id":3,"name":"Project","image":"models/util/projectlayer.json"},
            {"id":4,"name":"Fullscreen effects","image":"models/util/fullscreenlayer.json"},
            {"id":5,"name":"Depth-tested solid","image":"models/util/solidlayer_depthtest.json"}
        ]});
        let dependencies = analyze_dependencies(&root, &root, &package, Some(&scene), &[]);
        assert_eq!(
            dependencies.nodes[0].model.as_ref().unwrap().kind,
            "solid-layer"
        );
        assert!(dependencies.nodes[0].model.as_ref().unwrap().solid_layer);
        assert_eq!(dependencies.nodes[4].model.as_ref().unwrap().kind, "solid-layer");
        assert!(dependencies.nodes[4].model.as_ref().unwrap().solid_layer);
        assert_eq!(
            dependencies.nodes[1].model.as_ref().unwrap().kind,
            "scene-composite"
        );
        assert!(dependencies.nodes[1].model.as_ref().unwrap().passthrough);
        assert_eq!(
            dependencies.nodes[2].model.as_ref().unwrap().kind,
            "project-composite"
        );
        assert!(dependencies.nodes[2].model.as_ref().unwrap().fullscreen);
        assert_eq!(
            dependencies.nodes[3].model.as_ref().unwrap().kind,
            "project-composite"
        );
        assert!(dependencies.nodes[3].model.as_ref().unwrap().fullscreen);
        assert!(dependencies.nodes[3].model.as_ref().unwrap().passthrough);
        assert!(dependencies
            .nodes
            .iter()
            .all(|node| node.model.as_ref().unwrap().source == "builtin"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn retains_effect_framebuffers_routing_and_instance_overrides() {
        let root = fixture("effect-program");
        fs::create_dir_all(root.join("effects/localcontrast")).unwrap();
        fs::create_dir_all(root.join("materials/effects")).unwrap();
        fs::write(
            root.join("effects/localcontrast/effect.json"),
            r#"{
              "replacementkey":"localcontrast",
              "fbos":[{"name":"_rt_q1","scale":4,"fit":256,"format":"rgba8888"}],
              "passes":[
                {"material":"materials/effects/down.json","target":"_rt_q1","bind":[{"index":0,"name":"previous"}]},
                {"material":"materials/effects/combine.json","bind":[{"index":0,"name":"_rt_q1"},{"index":2,"name":"previous"}]}
              ],
              "dependencies":["materials/effects/down.json","materials/effects/combine.json"]
            }"#,
        )
        .unwrap();
        fs::write(
            root.join("materials/effects/down.json"),
            r#"{"passes":[{"shader":"effects/down"}]}"#,
        )
        .unwrap();
        fs::write(
            root.join("materials/effects/combine.json"),
            r#"{"passes":[{"shader":"effects/combine"}]}"#,
        )
        .unwrap();
        let package = PkgManifest {
            magic: "PKGV0022".to_string(),
            entries: [
                "effects/localcontrast/effect.json",
                "materials/effects/down.json",
                "materials/effects/combine.json",
            ]
            .into_iter()
            .enumerate()
            .map(|(index, path)| crate::scene_pkg::PkgEntry {
                path: path.to_string(),
                offset: index as u64,
                size: 1,
            })
            .collect(),
        };
        let scene = serde_json::json!({"objects":[{
            "id":13,
            "name":"Layer",
            "effects":[{
                "id":99,
                "file":"effects/localcontrast/effect.json",
                "visible":true,
                "passes":[{}, {"id":7,"combos":{"SHARPEN":1},"constantshadervalues":{"amount":0.6}}]
            }]
        }]});
        let dependencies = analyze_dependencies(&root, &root, &package, Some(&scene), &[]);
        assert_eq!(dependencies.effects.len(), 1);
        assert_eq!(
            dependencies.effects[0].replacement_key.as_deref(),
            Some("localcontrast")
        );
        assert_eq!(
            dependencies.effects[0].framebuffers[0].scale,
            Some(serde_json::json!(4))
        );
        assert_eq!(dependencies.effects[0].framebuffers[0].fit, Some(serde_json::json!(256)));
        assert_eq!(dependencies.effects[0].passes[0].binds[0].name, "previous");
        assert_eq!(dependencies.effects[0].passes[1].binds[1].index, 2);
        assert_eq!(dependencies.nodes[0].effects.len(), 1);
        assert_eq!(dependencies.nodes[0].effects[0].id.as_deref(), Some("99"));
        assert_eq!(
            dependencies.nodes[0].effects[0].passes[1]
                .combos
                .get("SHARPEN"),
            Some(&serde_json::json!(1))
        );
        assert_eq!(
            dependencies.nodes[0].effects[0].passes[1]
                .constants
                .get("amount"),
            Some(&serde_json::json!(0.6))
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "requires NANOMUSIC_SCENE_FIXTURE to point to a real Wallpaper Engine project"]
    fn analyzes_a_real_scene_fixture() {
        let project =
            PathBuf::from(std::env::var("NANOMUSIC_SCENE_FIXTURE").expect("fixture path"));
        let output = fixture("real-scene-output");
        let package =
            extract_pkg(&project.join("scene.pkg"), &output).expect("extract real scene package");
        fs::copy(project.join("project.json"), output.join("project.json"))
            .expect("copy project metadata");
        let manifest = build_scene_manifest(
            &output,
            &project,
            "fixture".to_string(),
            package,
            &[],
            String::new(),
        );
        let scene = manifest
            .scene_json_path
            .as_deref()
            .and_then(|path| fs::read(output.join(path)).ok())
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
        let particle_presets = load_particle_presets(&output, scene.as_ref());

        println!(
            "package={} assets={} textures={:?} level={} warnings={:?} previews={} materials={} nodes={} particle-presets={} texture-links={} shader-links={}",
            manifest.source.package_version,
            manifest.assets.len(),
            manifest.capabilities.texture_formats,
            manifest.compatibility.level,
            manifest
                .compatibility
                .warnings
                .iter()
                .map(|warning| format!("{}: {}", warning.code, warning.message))
                .collect::<Vec<_>>(),
            manifest
                .assets
                .iter()
                .map(|asset| asset.debug_previews.len())
                .sum::<usize>(),
            manifest.dependencies.materials.len(),
            manifest.dependencies.nodes.len(),
            particle_presets.len(),
            manifest.dependencies.materials.iter().map(|material| material.textures.len()).sum::<usize>(),
            manifest.dependencies.materials.iter().map(|material| material.shaders.len()).sum::<usize>()
        );
        assert!(manifest.source.package_version.starts_with("PKGV"));
        assert!(manifest.scene_json_path.is_some());
        assert!(!manifest.assets.is_empty());
        assert!(manifest.capabilities.has_custom_shaders);
        assert!(!manifest.dependencies.materials.is_empty());
        assert!(!manifest.dependencies.nodes.is_empty());
        if manifest.capabilities.particle_layers > 0 {
            assert!(!particle_presets.is_empty());
        }
        assert!(manifest
            .dependencies
            .materials
            .iter()
            .any(|material| !material.textures.is_empty()));
        assert!(manifest
            .dependencies
            .materials
            .iter()
            .any(|material| !material.shaders.is_empty()));
        if let Some(texture) = manifest
            .assets
            .iter()
            .find(|asset| asset.path.ends_with("c010_idle00.tex"))
            .and_then(|asset| asset.texture.as_ref())
        {
            let animation = texture
                .animation
                .as_ref()
                .expect("c010 TEXS animation metadata");
            assert_eq!(animation.version, "TEXS0003");
            assert_eq!((animation.frame_width, animation.frame_height), (419, 900));
            assert_eq!(animation.frames.len(), 80);
            assert!((animation.total_duration - 2.4).abs() < 0.001);
        }

        fs::remove_dir_all(output).unwrap();
    }

    #[test]
    #[ignore = "exports every discovered local numeric Scene package into tests/.scene-fixtures for the TypeScript conformance runner"]
    fn exports_discovered_real_scene_fixtures() {
        #[derive(Deserialize)]
        struct Registry {
            #[serde(rename = "schemaVersion")]
            schema_version: u32,
            fixtures: Vec<RegistryFixture>,
        }
        #[derive(Deserialize)]
        struct RegistryFixture {
            id: String,
            path: String,
        }

        let workspace = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
        let mut fixtures = if let Ok(registry_path) = std::env::var("NANOMUSIC_SCENE_FIXTURE_REGISTRY") {
            let registry: Registry = serde_json::from_slice(
                &fs::read(registry_path).expect("read explicit local scene fixture registry"),
            )
            .expect("parse explicit local scene fixture registry");
            assert_eq!(registry.schema_version, 1, "unsupported fixture registry schema");
            registry.fixtures
        } else {
            let doc_root = workspace.join("doc");
            fs::read_dir(&doc_root)
                .expect("read workspace doc directory")
                .filter_map(Result::ok)
                .filter(|entry| entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false))
                .filter_map(|entry| {
                    let id = entry.file_name().to_string_lossy().into_owned();
                    if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_digit()) {
                        return None;
                    }
                    let directory = entry.path();
                    let project_path = directory.join("project.json");
                    if !project_path.is_file() || !directory.join("scene.pkg").is_file() {
                        return None;
                    }
                    let project: serde_json::Value = serde_json::from_slice(&fs::read(project_path).ok()?).ok()?;
                    if !project.get("type").and_then(serde_json::Value::as_str).is_some_and(|kind| kind.eq_ignore_ascii_case("scene")) {
                        return None;
                    }
                    Some(RegistryFixture { id, path: directory.to_string_lossy().into_owned() })
                })
                .collect()
        };
        fixtures.sort_by(|left, right| left.id.cmp(&right.id));
        assert!(!fixtures.is_empty(), "no local numeric Scene packages discovered under doc");
        let output_root = workspace.join("tests/.scene-fixtures");
        fs::create_dir_all(&output_root).expect("create ignored fixture output root");
        let mut exported = Vec::new();
        for (index, fixture) in fixtures.iter().enumerate() {
            let project = canonical_directory(fixture.path.clone())
                .expect("canonicalize registered fixture path");
            let output = output_root.join(format!("fixture-{index}"));
            if output.exists() {
                fs::remove_dir_all(&output).expect("replace prior generated fixture output");
            }
            let package = extract_pkg(&project.join("scene.pkg"), &output)
                .expect("extract registered scene package");
            fs::copy(project.join("project.json"), output.join("project.json"))
                .expect("copy project metadata");
            let manifest = build_scene_manifest(
                &output,
                &project,
                format!("local-fixture-{index}"),
                package,
                &[],
                String::new(),
            );
            let manifest_path = output.join("scene-manifest.json");
            serde_json::to_writer_pretty(
                File::create(&manifest_path).expect("create manifest output"),
                &manifest,
            )
            .expect("write manifest output");
            exported.push(serde_json::json!({
                "id": fixture.id,
                "projectPath": normalized_path(&project),
                "rootDir": normalized_path(&output),
                "manifestPath": normalized_path(&manifest_path),
                "sceneJsonPath": manifest.scene_json_path,
            }));
        }
        serde_json::to_writer_pretty(
            File::create(output_root.join("index.json")).expect("create fixture index"),
            &serde_json::json!({ "schemaVersion": 1, "fixtures": exported }),
        )
        .expect("write fixture index");
    }
}
