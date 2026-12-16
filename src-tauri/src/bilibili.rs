// Bilibili audio download module
// Implements video resolution, audio stream fetching, and download management

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use reqwest::Client;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::sync::RwLock;

// ────────────────────────────────────────────────────────────────
// Types
// ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BilibiliVideoPage {
    pub cid: i64,
    pub page: i32,
    pub title: String,
    pub duration: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BilibiliVideoInfo {
    pub bvid: String,
    pub aid: i64,
    pub title: String,
    pub artist: String,
    pub cover_url: String,
    pub duration: i64,
    pub pages: Vec<BilibiliVideoPage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BilibiliDownloadStatus {
    Queued,
    Downloading,
    Paused,
    Completed,
    Failed,
    Canceled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BilibiliDownloadTask {
    pub id: String,
    pub bvid: String,
    pub cid: i64,
    pub page: i32,
    pub title: String,
    pub artist: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_url: Option<String>,
    pub duration: i64,
    pub quality: String,
    pub format: String,
    pub status: BilibiliDownloadStatus,
    pub progress: f64,
    pub speed_bps: f64,
    pub downloaded_bytes: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub saved_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BilibiliDownloadSettings {
    #[serde(default)]
    pub directory: String,
    #[serde(default = "default_max_concurrent")]
    pub max_concurrent: usize,
    #[serde(default = "default_filename_template")]
    pub file_name_template: String,
}

fn default_max_concurrent() -> usize {
    3
}
fn default_filename_template() -> String {
    "{title} - {artist}".to_string()
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BilibiliDownloadProgressEvent {
    pub id: String,
    pub status: BilibiliDownloadStatus,
    pub progress: f64,
    pub speed_bps: f64,
    pub downloaded_bytes: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub saved_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

// ────────────────────────────────────────────────────────────────
// Bilibili API Response Types
// ────────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
struct VideoInfoResponse {
    code: i32,
    data: Option<VideoInfoData>,
}

#[derive(Debug, Deserialize)]
struct VideoInfoData {
    bvid: String,
    aid: i64,
    title: String,
    pic: String,
    #[serde(default)]
    owner: OwnerInfo,
    #[serde(default)]
    pages: Vec<PageInfo>,
    #[serde(default)]
    cid: i64,
    #[serde(default)]
    duration: i64,
}

#[derive(Debug, Deserialize, Default)]
struct OwnerInfo {
    #[serde(default)]
    name: String,
}

#[derive(Debug, Deserialize)]
struct PageInfo {
    cid: i64,
    page: i32,
    #[serde(default)]
    part: String,
    duration: i64,
}

#[derive(Debug, Deserialize)]
struct PlayUrlResponse {
    code: i32,
    data: Option<PlayUrlData>,
}

#[derive(Debug, Deserialize)]
struct PlayUrlData {
    #[serde(default)]
    dash: Option<DashInfo>,
}

#[derive(Debug, Deserialize)]
struct DashInfo {
    #[serde(default)]
    audio: Vec<AudioStream>,
}

#[derive(Debug, Deserialize)]
struct AudioStream {
    id: i64,
    #[serde(rename = "bandwidth")]
    bandwidth_: i64,
    #[serde(default)]
    base_url: String,
    #[serde(default)]
    backup_url: Vec<String>,
}

// ────────────────────────────────────────────────────────────────
// Download Manager State
// ────────────────────────────────────────────────────────────────

type DownloadManager = Arc<RwLock<DownloadManagerState>>;

struct DownloadManagerState {
    tasks: HashMap<String, BilibiliDownloadTask>,
    active_downloads: HashMap<String, tokio::task::JoinHandle<()>>,
    cache_dir: PathBuf,
    settings: HashMap<String, BilibiliDownloadSettings>,
}

impl DownloadManagerState {
    fn new() -> Self {
        let cache_dir = dirs::cache_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("nanomusic")
            .join("bilibili");

        fs::create_dir_all(&cache_dir).ok();

        Self {
            tasks: HashMap::new(),
            active_downloads: HashMap::new(),
            cache_dir,
            settings: HashMap::new(),
        }
    }
}

fn sanitize_filename(name: &str) -> String {
    name.chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            _ => c,
        })
        .collect::<String>()
        .trim()
        .to_string()
}

fn generate_filename(template: &str, task: &BilibiliDownloadTask, format: &str) -> String {
    let name = template
        .replace("{title}", &task.title)
        .replace("{artist}", &task.artist)
        .replace("{page}", &format!("P{}", task.page));

    let sanitized = sanitize_filename(&name);
    format!(
        "{}.{}",
        if sanitized.is_empty() {
            "bilibili-audio"
        } else {
            &sanitized
        },
        format
    )
}

// ────────────────────────────────────────────────────────────────
// Global State
// ────────────────────────────────────────────────────────────────

static DOWNLOAD_MANAGER: once_cell::sync::Lazy<Mutex<Option<DownloadManager>>> =
    once_cell::sync::Lazy::new(|| Mutex::new(None));

pub fn get_manager() -> DownloadManager {
    let mut guard = DOWNLOAD_MANAGER.lock().unwrap();
    if guard.is_none() {
        *guard = Some(Arc::new(RwLock::new(DownloadManagerState::new())));
    }
    guard.as_ref().unwrap().clone()
}

// ────────────────────────────────────────────────────────────────
// Helper Functions
// ────────────────────────────────────────────────────────────────

pub fn extract_bvid(input: &str) -> Option<String> {
    // Match BV ID pattern
    let re = regex::Regex::new(r"(BV[0-9A-Za-z]{10})").ok()?;
    re.captures(input)
        .and_then(|c| c.get(1).map(|m| m.as_str().to_string()))
}

pub async fn fetch_video_info(
    client: &Client,
    bvid: &str,
) -> Result<BilibiliVideoInfo, Box<dyn std::error::Error + Send + Sync>> {
    let url = format!(
        "https://api.bilibili.com/x/web-interface/wbi/view?bvid={}",
        bvid
    );

    let resp = client
        .get(&url)
        .header(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        )
        .header("Referer", "https://www.bilibili.com/")
        .send()
        .await?;

    let text = resp.text().await?;
    let api_resp: VideoInfoResponse = serde_json::from_str(&text)?;

    if api_resp.code != 0 {
        return Err(format!("API error: code {}", api_resp.code).into());
    }

    let data = api_resp.data.ok_or("No data in response")?;

    let pages: Vec<BilibiliVideoPage> = if !data.pages.is_empty() {
        data.pages
            .iter()
            .map(|p| BilibiliVideoPage {
                cid: p.cid,
                page: p.page,
                title: if p.part.is_empty() {
                    data.title.clone()
                } else {
                    p.part.clone()
                },
                duration: p.duration,
            })
            .collect()
    } else {
        vec![BilibiliVideoPage {
            cid: data.cid,
            page: 1,
            title: data.title.clone(),
            duration: data.duration,
        }]
    };

    let total_duration = pages.iter().map(|p| p.duration).sum();

    Ok(BilibiliVideoInfo {
        bvid: data.bvid,
        aid: data.aid,
        title: data.title,
        artist: data.owner.name,
        cover_url: data.pic,
        duration: total_duration,
        pages,
    })
}

pub async fn fetch_audio_url(
    client: &Client,
    bvid: &str,
    cid: i64,
    quality: &str,
) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    let url = format!(
        "https://api.bilibili.com/x/player/playurl?bvid={}&cid={}&qn=80&fnval=16&fnver=0&fourk=1",
        bvid, cid
    );

    let resp = client
        .get(&url)
        .header(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        )
        .header("Referer", "https://www.bilibili.com/")
        .send()
        .await?;

    let text = resp.text().await?;
    let api_resp: PlayUrlResponse = serde_json::from_str(&text)?;

    if api_resp.code != 0 {
        return Err(format!("PlayUrl API error: code {}", api_resp.code).into());
    }

    let dash = api_resp.data.and_then(|d| d.dash).ok_or("No dash data")?;

    let target_bitrate = match quality {
        "64k" => 64_000,
        "128k" => 128_000,
        "192k" => 192_000,
        "320k" => 320_000,
        _ => return Err(format!("Unsupported audio quality: {quality}").into()),
    };
    let audio = dash
        .audio
        .iter()
        .min_by_key(|a| (a.bandwidth_ - target_bitrate).unsigned_abs())
        .ok_or("No audio streams")?;

    Ok(audio.base_url.clone())
}

async fn download_file(
    url: &str,
    output_path: &Path,
    task_id: String,
    manager: DownloadManager,
    app: AppHandle,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let client = Client::builder().timeout(Duration::from_secs(30)).build()?;

    let resp = client
        .get(url)
        .header(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        )
        .header("Referer", "https://www.bilibili.com/")
        .send()
        .await?;

    if !resp.status().is_success() {
        return Err(format!("HTTP error: {}", resp.status()).into());
    }

    let total_bytes = resp.content_length().unwrap_or(0) as i64;
    let mut downloaded = 0i64;
    let start_time = SystemTime::now();
    let mut file = File::create(output_path)?;

    use futures_util::StreamExt;
    let mut stream = resp.bytes_stream();

    while let Some(chunk_result) = stream.next().await {
        let chunk = chunk_result?;
        file.write_all(&chunk)?;
        downloaded += chunk.len() as i64;

        // Update progress
        let elapsed = start_time.elapsed().unwrap_or_default().as_secs_f64();
        let speed_bps = if elapsed > 0.0 {
            downloaded as f64 / elapsed
        } else {
            0.0
        };

        let mut state = manager.write().await;
        if let Some(task) = state.tasks.get_mut(&task_id) {
            task.downloaded_bytes = downloaded;
            task.total_bytes = if total_bytes > 0 {
                Some(total_bytes)
            } else {
                None
            };
            task.progress = if total_bytes > 0 {
                downloaded as f64 / total_bytes as f64
            } else {
                0.0
            };
            task.speed_bps = speed_bps;

            let event = BilibiliDownloadProgressEvent {
                id: task_id.clone(),
                status: task.status.clone(),
                progress: task.progress,
                speed_bps: task.speed_bps,
                downloaded_bytes: task.downloaded_bytes,
                total_bytes: task.total_bytes,
                saved_path: None,
                error: None,
            };
            drop(state);
            let _ = app.emit("bilibili-download-progress", event);
        }

        // Check if paused
        let state = manager.read().await;
        let task = state.tasks.get(&task_id);
        if let Some(task) = task {
            if matches!(
                task.status,
                BilibiliDownloadStatus::Paused | BilibiliDownloadStatus::Canceled
            ) {
                return Err("Download paused or canceled".into());
            }
        }
    }

    Ok(())
}

// ────────────────────────────────────────────────────────────────
// Tauri Commands
// ────────────────────────────────────────────────────────────────

fn require_legacy_downloads() -> Result<(), String> {
    if crate::extensions::CAPABILITIES.download_mode == crate::extensions::DownloadMode::Plugin {
        return Err("请在插件管理启用音频来源，并通过插件音频下载创建任务 / Use an enabled audio source in Plugin Audio Downloads".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn resolve_bilibili_video(input: String) -> Result<BilibiliVideoInfo, String> {
    require_legacy_downloads()?;
    let bvid = extract_bvid(&input).ok_or("Invalid Bilibili URL or BV ID")?;
    let client = Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;

    fetch_video_info(&client, &bvid)
        .await
        .map_err(|e| format!("Failed to fetch video info: {}", e))
}

#[tauri::command]
pub async fn start_bilibili_download(
    task: BilibiliDownloadTask,
    settings: BilibiliDownloadSettings,
    app: AppHandle,
) -> Result<(), String> {
    require_legacy_downloads()?;
    let manager = get_manager();
    let task_id = task.id.clone();
    let bvid = task.bvid.clone();
    let cid = task.cid;
    let quality = task.quality.clone();
    let format = task.format.clone();

    if format != "m4a" {
        return Err("Only M4A downloads are supported; transcoding is not implemented".to_string());
    }

    // Store initial task and settings
    {
        let mut state = manager.write().await;
        state.tasks.insert(task_id.clone(), task.clone());
        state.settings.insert(task_id.clone(), settings.clone());
    }

    // Get output directory
    let output_dir = if settings.directory.is_empty() {
        dirs::download_dir().unwrap_or_else(|| PathBuf::from("."))
    } else {
        PathBuf::from(&settings.directory)
    };
    fs::create_dir_all(&output_dir)
        .map_err(|e| format!("Failed to create output directory: {}", e))?;

    let filename = generate_filename(&settings.file_name_template, &task, &format);
    let output_path = output_dir.join(&filename);

    let manager_clone = manager.clone();
    let app_clone = app.clone();
    let task_id_clone = task_id.clone();
    let max_concurrent = settings.max_concurrent.max(1);

    let handle = tokio::spawn(async move {
        loop {
            let mut state = manager_clone.write().await;
            let active_count = state
                .tasks
                .values()
                .filter(|task| matches!(task.status, BilibiliDownloadStatus::Downloading))
                .count();
            if active_count < max_concurrent {
                if let Some(t) = state.tasks.get_mut(&task_id_clone) {
                    t.status = BilibiliDownloadStatus::Downloading;
                }
                break;
            }
            drop(state);
            tokio::time::sleep(Duration::from_millis(200)).await;
        }

        let client = Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap();

        // Fetch audio URL
        let audio_url = match fetch_audio_url(&client, &bvid, cid, &quality).await {
            Ok(url) => url,
            Err(e) => {
                let mut state = manager_clone.write().await;
                if let Some(t) = state.tasks.get_mut(&task_id_clone) {
                    t.status = BilibiliDownloadStatus::Failed;
                    t.error = Some(format!("Failed to get audio URL: {}", e));
                    t.speed_bps = 0.0;
                    let event = BilibiliDownloadProgressEvent {
                        id: task_id_clone,
                        status: t.status.clone(),
                        progress: t.progress,
                        speed_bps: 0.0,
                        downloaded_bytes: t.downloaded_bytes,
                        total_bytes: t.total_bytes,
                        saved_path: None,
                        error: t.error.clone(),
                    };
                    let _ = app_clone.emit("bilibili-download-progress", event);
                }
                return;
            }
        };

        // Download file
        let result = download_file(
            &audio_url,
            &output_path,
            task_id_clone.clone(),
            manager_clone.clone(),
            app_clone.clone(),
        )
        .await;

        match result {
            Ok(_) => {
                let mut state = manager_clone.write().await;
                if let Some(t) = state.tasks.get_mut(&task_id_clone) {
                    t.status = BilibiliDownloadStatus::Completed;
                    t.progress = 1.0;
                    t.speed_bps = 0.0;
                    t.saved_path = Some(output_path.to_string_lossy().to_string());

                    let event = BilibiliDownloadProgressEvent {
                        id: task_id_clone,
                        status: t.status.clone(),
                        progress: 1.0,
                        speed_bps: 0.0,
                        downloaded_bytes: t.downloaded_bytes,
                        total_bytes: t.total_bytes,
                        saved_path: t.saved_path.clone(),
                        error: None,
                    };
                    let _ = app_clone.emit("bilibili-download-progress", event);
                }
            }
            Err(e) => {
                let mut state = manager_clone.write().await;
                if let Some(t) = state.tasks.get_mut(&task_id_clone) {
                    t.status = BilibiliDownloadStatus::Failed;
                    t.error = Some(e.to_string());
                    t.speed_bps = 0.0;
                    let event = BilibiliDownloadProgressEvent {
                        id: task_id_clone,
                        status: t.status.clone(),
                        progress: t.progress,
                        speed_bps: 0.0,
                        downloaded_bytes: t.downloaded_bytes,
                        total_bytes: t.total_bytes,
                        saved_path: None,
                        error: t.error.clone(),
                    };
                    let _ = app_clone.emit("bilibili-download-progress", event);
                }
            }
        }
    });

    {
        let mut state = manager.write().await;
        state.active_downloads.insert(task_id, handle);
    }

    Ok(())
}

#[tauri::command]
pub async fn pause_bilibili_download(id: String) -> Result<(), String> {
    let manager = get_manager();
    let mut state = manager.write().await;

    if let Some(task) = state.tasks.get_mut(&id) {
        if matches!(
            task.status,
            BilibiliDownloadStatus::Downloading | BilibiliDownloadStatus::Queued
        ) {
            task.status = BilibiliDownloadStatus::Paused;
            task.speed_bps = 0.0;

            if let Some(handle) = state.active_downloads.remove(&id) {
                handle.abort();
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn resume_bilibili_download(id: String, app: AppHandle) -> Result<(), String> {
    require_legacy_downloads()?;
    let manager = get_manager();

    // Clone task data for restart
    let (task, settings) = {
        let state = manager.read().await;
        let task = state.tasks.get(&id).cloned().and_then(|task| {
            matches!(task.status, BilibiliDownloadStatus::Paused).then(|| BilibiliDownloadTask {
                status: BilibiliDownloadStatus::Queued,
                progress: 0.0,
                speed_bps: 0.0,
                downloaded_bytes: 0,
                total_bytes: None,
                saved_path: None,
                error: None,
                ..task
            })
        });
        let settings = state
            .settings
            .get(&id)
            .cloned()
            .unwrap_or(BilibiliDownloadSettings {
                directory: String::new(),
                max_concurrent: 3,
                file_name_template: "{title} - {artist}".to_string(),
            });
        (task, settings)
    };

    if let Some(task) = task {
        start_bilibili_download(task, settings, app).await?;
    }

    Ok(())
}

#[tauri::command]
pub async fn cancel_bilibili_download(id: String) -> Result<(), String> {
    pause_bilibili_download(id.clone()).await?;
    let manager = get_manager();
    let mut state = manager.write().await;

    if let Some(task) = state.tasks.get_mut(&id) {
        task.status = BilibiliDownloadStatus::Canceled;
    }
    Ok(())
}

#[tauri::command]
pub async fn retry_bilibili_download(id: String, app: AppHandle) -> Result<(), String> {
    require_legacy_downloads()?;
    let manager = get_manager();

    let (task, settings) = {
        let mut state = manager.write().await;
        let task = state.tasks.get(&id).cloned();
        let settings = state
            .settings
            .get(&id)
            .cloned()
            .unwrap_or(BilibiliDownloadSettings {
                directory: String::new(),
                max_concurrent: 3,
                file_name_template: "{title} - {artist}".to_string(),
            });

        let task = if let Some(ref t) = task {
            // Reset task state
            let new_task = BilibiliDownloadTask {
                status: BilibiliDownloadStatus::Queued,
                progress: 0.0,
                speed_bps: 0.0,
                downloaded_bytes: 0,
                error: None,
                ..t.clone()
            };
            state.tasks.insert(id.clone(), new_task.clone());
            Some(new_task)
        } else {
            None
        };

        (task, settings)
    };

    if let Some(task) = task {
        start_bilibili_download(task, settings, app).await?;
    }

    Ok(())
}

#[tauri::command]
pub async fn list_bilibili_downloads() -> Result<Vec<BilibiliDownloadTask>, String> {
    let manager = get_manager();
    let state = manager.read().await;
    Ok(state.tasks.values().cloned().collect())
}

#[tauri::command]
pub async fn reveal_bilibili_download(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .args(["/select,", &path])
            .spawn()
            .map_err(|e| format!("Failed to open file explorer: {}", e))?;
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-R", &path])
            .spawn()
            .map_err(|e| format!("Failed to open Finder: {}", e))?;
    }

    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("Failed to open file: {}", e))?;
    }

    #[cfg(desktop)]
    { Ok(()) }
    #[cfg(mobile)]
    { Err(format!("Revealing downloads is unavailable on mobile: {path}")) }
}

#[cfg(all(test, any(target_os = "macos", target_os = "windows")))]
mod tests {
    #[tokio::test]
    async fn legacy_bilibili_resolution_respects_the_plugin_download_gate() {
        let error = super::resolve_bilibili_video(String::new()).await.unwrap_err();
        if crate::extensions::CAPABILITIES.download_mode == crate::extensions::DownloadMode::Plugin {
            assert!(error.contains("Use an enabled audio source in Plugin Audio Downloads"));
        } else {
            assert_eq!(error, "Invalid Bilibili URL or BV ID");
        }
    }
}
