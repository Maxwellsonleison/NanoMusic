use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub const RELEASE_REPO: &str = "Maxwellsonleison/NanoMusic";
pub const APP_IDENTIFIER: &str = "com.nanomusic.player";
pub const DEFAULT_MANIFEST_URL: &str =
    "https://github.com/Maxwellsonleison/NanoMusic/releases/latest/download/latest.json";
pub const DEFAULT_GITHUB_API_LATEST_URL: &str =
    "https://api.github.com/repos/Maxwellsonleison/NanoMusic/releases/latest";
pub const DEFAULT_RELEASES_URL: &str =
    "https://github.com/Maxwellsonleison/NanoMusic/releases";
const MAX_UPDATE_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SemVer {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub prerelease: Option<String>,
}

impl SemVer {
    pub fn parse(input: &str) -> Option<Self> {
        let trimmed = input.trim().trim_start_matches(['v', 'V']);
        let main_and_build = trimmed.split('+').next()?;
        let mut parts = main_and_build.splitn(2, '-');
        let core = parts.next()?;
        let prerelease = parts
            .next()
            .filter(|value| !value.is_empty())
            .map(ToString::to_string);
        let nums: Vec<&str> = core.split('.').collect();
        if nums.len() != 3 {
            return None;
        }
        Some(Self {
            major: nums[0].parse().ok()?,
            minor: nums[1].parse().ok()?,
            patch: nums[2].parse().ok()?,
            prerelease,
        })
    }
}

impl Ord for SemVer {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| match (&self.prerelease, &other.prerelease) {
                (None, None) => Ordering::Equal,
                (None, Some(_)) => Ordering::Greater,
                (Some(_), None) => Ordering::Less,
                (Some(a), Some(b)) => compare_prerelease(a, b),
            })
    }
}

impl PartialOrd for SemVer {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn compare_prerelease(a: &str, b: &str) -> Ordering {
    let mut a_parts = a.split('.');
    let mut b_parts = b.split('.');
    loop {
        match (a_parts.next(), b_parts.next()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(x), Some(y)) => {
                let ord = match (x.parse::<u64>(), y.parse::<u64>()) {
                    (Ok(nx), Ok(ny)) => nx.cmp(&ny),
                    (Ok(_), Err(_)) => Ordering::Less,
                    (Err(_), Ok(_)) => Ordering::Greater,
                    (Err(_), Err(_)) => x.cmp(y),
                };
                if ord != Ordering::Equal {
                    return ord;
                }
            }
        }
    }
}

/// Minimal pure-Rust SHA-256 (FIPS 180-4) so checksum verification stays
/// dependency-free and matches standard `shasum -a 256` / `SHA256SUMS.txt`.
struct Sha256 {
    state: [u32; 8],
    buffer: [u8; 64],
    buffer_len: usize,
    total_len: u64,
}

impl Sha256 {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];

    fn new() -> Self {
        Self {
            state: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
                0x1f83d9ab, 0x5be0cd19,
            ],
            buffer: [0; 64],
            buffer_len: 0,
            total_len: 0,
        }
    }

    fn compress(state: &mut [u32; 8], block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(Self::K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }

    fn update(&mut self, mut data: &[u8]) {
        self.total_len = self.total_len.wrapping_add(data.len() as u64);
        if self.buffer_len > 0 {
            let take = (64 - self.buffer_len).min(data.len());
            self.buffer[self.buffer_len..self.buffer_len + take].copy_from_slice(&data[..take]);
            self.buffer_len += take;
            data = &data[take..];
            if self.buffer_len == 64 {
                let block = self.buffer;
                Self::compress(&mut self.state, &block);
                self.buffer_len = 0;
            }
        }
        while data.len() >= 64 {
            let block: [u8; 64] = data[..64].try_into().unwrap();
            Self::compress(&mut self.state, &block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buffer[..data.len()].copy_from_slice(data);
            self.buffer_len = data.len();
        }
    }

    fn finalize_hex(mut self) -> String {
        let bit_len = self.total_len.wrapping_mul(8);
        self.buffer[self.buffer_len] = 0x80;
        self.buffer_len += 1;
        if self.buffer_len > 56 {
            self.buffer[self.buffer_len..64].fill(0);
            let block = self.buffer;
            Self::compress(&mut self.state, &block);
            self.buffer_len = 0;
        }
        self.buffer[self.buffer_len..56].fill(0);
        self.buffer[56..64].copy_from_slice(&bit_len.to_be_bytes());
        let block = self.buffer;
        Self::compress(&mut self.state, &block);
        let mut out = String::with_capacity(64);
        for word in self.state {
            use std::fmt::Write;
            let _ = write!(&mut out, "{word:08x}");
        }
        out
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppReleaseInfo {
    pub version: String,
    pub identifier: String,
    pub platform: String,
    pub arch: String,
    pub target: String,
    pub repo: String,
    pub manifest_url: String,
    pub releases_url: String,
    pub can_auto_install: bool,
    pub install_location: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReleaseManifest {
    version: String,
    #[serde(default)]
    pub_date: Option<String>,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    release_url: Option<String>,
    #[serde(default)]
    platforms: HashMap<String, ManifestPlatformAsset>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManifestPlatformAsset {
    url: String,
    #[serde(default)]
    sha256: Option<String>,
    #[serde(default)]
    size: Option<u64>,
    #[serde(default)]
    installer_url: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

#[derive(Clone, Debug, Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    digest: Option<String>,
    #[serde(default)]
    size: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub status: String,
    pub reason: Option<String>,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub target: String,
    pub published_at: Option<String>,
    pub release_notes: Option<String>,
    pub release_url: String,
    pub download_url: Option<String>,
    pub installer_url: Option<String>,
    pub sha256: Option<String>,
    pub file_size: Option<u64>,
    pub can_auto_install: bool,
    pub source: String,
    pub message: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressEvent {
    pub stage: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: Option<u8>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInstallResult {
    pub action: String,
    pub file_path: Option<String>,
    pub message: String,
}

pub fn current_target_triple() -> String {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        other => other,
    };
    let arch = std::env::consts::ARCH;
    format!("{os}-{arch}")
}

fn manifest_url() -> String {
    std::env::var("NANOMUSIC_UPDATE_MANIFEST_URL")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| DEFAULT_MANIFEST_URL.to_string())
}

fn is_allowed_download_url(url: &str) -> bool {
    let custom_manifest = std::env::var("NANOMUSIC_UPDATE_MANIFEST_URL").ok();
    if let Some(custom) = custom_manifest.as_deref() {
        if let (Ok(feed), Ok(asset)) = (reqwest::Url::parse(custom), reqwest::Url::parse(url)) {
            if feed.scheme() == "http"
                && matches!(feed.host_str(), Some("127.0.0.1" | "localhost"))
                && feed.origin() == asset.origin()
            {
                return true;
            }
        }
    }
    // Manifests must point to stable release assets. GitHub supplies the
    // temporary CDN redirect itself when we request the asset.
    url.starts_with(&format!("{DEFAULT_RELEASES_URL}/download/"))
        && is_allowed_external_url(url)
}

pub fn is_allowed_external_url(url: &str) -> bool {
    (url == DEFAULT_RELEASES_URL || url.starts_with(&format!("{DEFAULT_RELEASES_URL}/")))
        && url.bytes().all(|c| c.is_ascii_alphanumeric() || b":/._-+".contains(&c))
        && !url.split('/').any(|part| matches!(part, "." | ".."))
}

fn valid_sha256(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|c| c.is_ascii_hexdigit())
}

#[cfg(target_os = "macos")]
fn current_macos_app_bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    for ancestor in exe.ancestors() {
        if ancestor.extension().and_then(|ext| ext.to_str()) == Some("app") {
            return Some(ancestor.to_path_buf());
        }
    }
    None
}

#[cfg(not(target_os = "macos"))]
fn current_macos_app_bundle() -> Option<PathBuf> {
    None
}

fn can_auto_install_on_platform() -> bool {
    cfg!(any(target_os = "macos", target_os = "windows"))
}

fn select_manifest_asset<'a>(
    platforms: &'a HashMap<String, ManifestPlatformAsset>,
    target: &str,
) -> Option<&'a ManifestPlatformAsset> {
    if let Some(exact) = platforms.get(target) {
        return Some(exact);
    }
    if target.starts_with("darwin-") {
        if let Some(universal) = platforms.get("darwin-universal") {
            return Some(universal);
        }
    }
    None
}

fn match_github_assets<'a>(
    assets: &'a [GitHubAsset],
    target: &str,
) -> (Option<&'a GitHubAsset>, Option<&'a GitHubAsset>) {
    let mut updater: Option<&GitHubAsset> = None;
    let mut installer: Option<&GitHubAsset> = None;
    for asset in assets {
        let lower = asset.name.to_lowercase();
        match target {
            "darwin-aarch64" => {
                if (lower.ends_with(".app.tar.gz") || lower.ends_with(".app.tgz"))
                    && (lower.contains("aarch64") || lower.contains("arm64") || lower.contains("universal"))
                {
                    updater = Some(asset);
                } else if lower.ends_with(".dmg")
                    && (lower.contains("aarch64") || lower.contains("arm64") || lower.contains("universal"))
                {
                    installer = Some(asset);
                }
            }
            "darwin-x86_64" => {
                if (lower.ends_with(".app.tar.gz") || lower.ends_with(".app.tgz"))
                    && (lower.contains("x64") || lower.contains("x86_64") || lower.contains("universal"))
                {
                    updater = Some(asset);
                } else if lower.ends_with(".dmg")
                    && (lower.contains("x64") || lower.contains("x86_64") || lower.contains("universal"))
                {
                    installer = Some(asset);
                }
            }
            "windows-x86_64" => {
                if !lower.contains("arm64") && !lower.contains("aarch64")
                    && (lower.ends_with("-setup.exe") || lower.ends_with(".msi")) {
                    updater = Some(asset);
                    installer = Some(asset);
                }
            }
            "android-aarch64" => {
                if lower.ends_with(".apk") {
                    installer = Some(asset);
                }
            }
            _ => {}
        }
    }
    (updater, installer)
}

fn evaluate_manifest(
    manifest: ReleaseManifest,
    current_version: &str,
    target: &str,
) -> Result<UpdateCheckResult, String> {
    let current = SemVer::parse(current_version)
        .ok_or_else(|| format!("Invalid current version: {current_version}"))?;
    let latest = SemVer::parse(&manifest.version)
        .ok_or_else(|| format!("Invalid remote version: {}", manifest.version))?;
    let release_url = manifest
        .release_url
        .filter(|url| is_allowed_external_url(url))
        .unwrap_or_else(|| format!("{DEFAULT_RELEASES_URL}/tag/v{}", manifest.version));

    if latest <= current {
        return Ok(UpdateCheckResult {
            status: "up-to-date".into(),
            reason: None,
            current_version: current_version.into(),
            latest_version: Some(manifest.version),
            target: target.into(),
            published_at: manifest.pub_date,
            release_notes: manifest.notes,
            release_url,
            download_url: None,
            installer_url: None,
            sha256: None,
            file_size: None,
            can_auto_install: can_auto_install_on_platform(),
            source: "manifest".into(),
            message: None,
        });
    }

    let asset = select_manifest_asset(&manifest.platforms, target);
    let download_url = asset
        .map(|entry| entry.url.clone())
        .filter(|url| is_allowed_download_url(url));
    let installer_url = asset
        .and_then(|entry| entry.installer_url.clone())
        .filter(|url| is_allowed_download_url(url))
        .or_else(|| download_url.clone());
    let sha256 = asset.and_then(|entry| entry.sha256.clone()).filter(|s| valid_sha256(s));

    Ok(UpdateCheckResult {
        status: "available".into(),
        reason: None,
        current_version: current_version.into(),
        latest_version: Some(manifest.version),
        target: target.into(),
        published_at: manifest.pub_date,
        release_notes: manifest.notes,
        release_url,
        can_auto_install: can_auto_install_on_platform() && download_url.is_some() && sha256.is_some(),
        download_url,
        installer_url,
        sha256,
        file_size: asset.and_then(|entry| entry.size),
        source: "manifest".into(),
        message: None,
    })
}

fn evaluate_github_release(
    release: GitHubRelease,
    current_version: &str,
    target: &str,
) -> Result<UpdateCheckResult, String> {
    let latest_clean = release.tag_name.trim().trim_start_matches(['v', 'V']).to_string();
    let current = SemVer::parse(current_version)
        .ok_or_else(|| format!("Invalid current version: {current_version}"))?;
    let latest = SemVer::parse(&latest_clean)
        .ok_or_else(|| format!("Invalid release tag: {}", release.tag_name))?;
    let release_url = release
        .html_url
        .filter(|url| is_allowed_external_url(url))
        .unwrap_or_else(|| format!("{DEFAULT_RELEASES_URL}/tag/{}", release.tag_name));

    if latest <= current {
        return Ok(UpdateCheckResult {
            status: "up-to-date".into(),
            reason: None,
            current_version: current_version.into(),
            latest_version: Some(latest_clean),
            target: target.into(),
            published_at: release.published_at,
            release_notes: release.body,
            release_url,
            download_url: None,
            installer_url: None,
            sha256: None,
            file_size: None,
            can_auto_install: can_auto_install_on_platform(),
            source: "github-api".into(),
            message: None,
        });
    }

    let (updater, installer) = match_github_assets(&release.assets, target);
    let updater = updater.filter(|asset| is_allowed_download_url(&asset.browser_download_url));
    let download_url = updater.map(|asset| asset.browser_download_url.clone());
    let installer_url = installer.map(|asset| asset.browser_download_url.clone())
        .filter(|url| is_allowed_download_url(url));
    let file_size = updater.or(installer).and_then(|asset| asset.size);
    let sha256 = updater.and_then(|asset| asset.digest.as_deref())
        .and_then(|digest| digest.strip_prefix("sha256:"))
        .filter(|hash| valid_sha256(hash)).map(str::to_owned);

    Ok(UpdateCheckResult {
        status: "available".into(),
        reason: None,
        current_version: current_version.into(),
        latest_version: Some(latest_clean),
        target: target.into(),
        published_at: release.published_at,
        release_notes: release.body,
        release_url,
        can_auto_install: can_auto_install_on_platform() && download_url.is_some() && sha256.is_some(),
        download_url,
        installer_url,
        sha256,
        file_size,
        source: "github-api".into(),
        message: None,
    })
}

fn build_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!("NanoMusic/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn app_release_info(app: AppHandle) -> AppReleaseInfo {
    let version = app.package_info().version.to_string();
    let target = current_target_triple();
    AppReleaseInfo {
        version,
        identifier: APP_IDENTIFIER.into(),
        platform: std::env::consts::OS.into(),
        arch: std::env::consts::ARCH.into(),
        target,
        repo: RELEASE_REPO.into(),
        manifest_url: manifest_url(),
        releases_url: DEFAULT_RELEASES_URL.into(),
        can_auto_install: can_auto_install_on_platform(),
        install_location: current_macos_app_bundle().map(|p| p.display().to_string()),
    }
}

#[tauri::command]
pub async fn check_app_update(app: AppHandle) -> Result<UpdateCheckResult, String> {
    let version = app.package_info().version.to_string();
    let target = current_target_triple();
    let client = build_http_client()?;
    let url = manifest_url();
    let fallback = (url == DEFAULT_MANIFEST_URL).then_some((
        DEFAULT_RELEASES_URL,
        DEFAULT_GITHUB_API_LATEST_URL,
    ));
    Ok(check_update(&client, &version, &target, &url, fallback).await)
}

fn response_issue(response: &reqwest::Response) -> &'static str {
    match response.status().as_u16() {
        429 => "rate-limited",
        403 if response.headers().get("x-ratelimit-remaining").is_some_and(|v| v == "0")
            || response.headers().contains_key("retry-after") => "rate-limited",
        401 | 403 | 404 => "unavailable",
        _ => "network",
    }
}

async fn read_release<T: serde::de::DeserializeOwned>(
    request: reqwest::RequestBuilder,
) -> Result<T, &'static str> {
    let response = request.send().await.map_err(|_| "network")?;
    if !response.status().is_success() {
        return Err(response_issue(&response));
    }
    response.json().await.map_err(|_| "invalid-release")
}

async fn check_update(
    client: &reqwest::Client,
    current: &str,
    target: &str,
    manifest: &str,
    fallback: Option<(&str, &str)>,
) -> UpdateCheckResult {
    let failure = |source: &str, reason: &str| UpdateCheckResult {
        status: "error".into(),
        reason: Some(reason.into()),
        current_version: current.into(),
        latest_version: None,
        target: target.into(),
        published_at: None,
        release_notes: None,
        release_url: DEFAULT_RELEASES_URL.into(),
        download_url: None,
        installer_url: None,
        sha256: None,
        file_size: None,
        can_auto_install: false,
        source: source.into(),
        message: None,
    };

    let evaluate = |m| evaluate_manifest(m, current, target).map_err(|_| "invalid-release");
    let issue = match read_release(client.get(manifest)).await.and_then(evaluate) {
        Ok(result) => return result,
        Err(reason) => reason,
    };
    // Local test feeds and explicitly configured update channels must not
    // silently switch to the public production release.
    let Some((releases, api)) = fallback else {
        return failure("manifest", issue);
    };

    // GitHub's public latest-release redirect works independently of the
    // REST quota. Only take the tag from it, never a new download origin.
    let mut page_result = None;
    if let Ok(response) = client.get(format!("{releases}/latest")).send().await {
        let tag = response.url().as_str().strip_prefix(&format!("{releases}/tag/"));
        if let Some(tag) = tag.filter(|tag| response.status().is_success()
            && tag.bytes().all(|c| c.is_ascii_alphanumeric() || b".-+".contains(&c))
            && SemVer::parse(tag).is_some())
        {
            let url = format!("{releases}/download/{tag}/latest.json");
            if let Ok(data) = read_release::<ReleaseManifest>(client.get(url)).await {
                if SemVer::parse(&data.version) == SemVer::parse(tag) {
                    if let Ok(result) = evaluate(data) {
                        return result;
                    }
                }
            }
            let release = GitHubRelease {
                tag_name: tag.to_owned(),
                html_url: Some(response.url().to_string()),
                published_at: None,
                body: None,
                assets: vec![],
            };
            if let Ok(mut result) = evaluate_github_release(release, current, target) {
                result.source = "github-release-page".into();
                if result.status == "up-to-date" {
                    return result;
                }
                page_result = Some(result);
            }
        }
    }

    let request = client.get(api).header("Accept", "application/vnd.github+json");
    let result = read_release(request).await.and_then(|release| {
        evaluate_github_release(release, current, target).map_err(|_| "invalid-release")
    });
    match result {
        Ok(checked) => checked,
        Err(reason) => page_result.unwrap_or_else(|| failure("github-api", reason)),
    }
}

fn sanitize_filename(url: &str, version: &str) -> String {
    let tail = url
        .split('?')
        .next()
        .unwrap_or(url)
        .rsplit('/')
        .next()
        .unwrap_or("update.bin");
    let cleaned: String = tail
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_'))
        .collect();
    if cleaned.is_empty() || cleaned.starts_with('.') {
        format!("NanoMusic-{version}-update.bin")
    } else {
        cleaned
    }
}

fn emit_progress(
    app: &AppHandle,
    stage: &str,
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
    message: impl Into<String>,
) {
    let percent = total_bytes
        .filter(|total| *total > 0)
        .map(|total| ((downloaded_bytes.saturating_mul(100)) / total).min(100) as u8);
    let _ = app.emit(
        "nanomusic://update-progress",
        UpdateProgressEvent {
            stage: stage.into(),
            downloaded_bytes,
            total_bytes,
            percent,
            message: message.into(),
        },
    );
}

#[tauri::command]
pub async fn install_app_update(
    app: AppHandle,
    download_url: String,
    sha256: Option<String>,
    expected_version: String,
) -> Result<UpdateInstallResult, String> {
    static INSTALLING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _install = INSTALLING.try_lock().map_err(|_| "An update is already in progress")?;
    if !is_allowed_download_url(&download_url) {
        return Err("Update download URL is not from an authorized NanoMusic release source".into());
    }
    let current = SemVer::parse(&app.package_info().version.to_string())
        .ok_or("Invalid application version")?;
    let clean_version = SemVer::parse(&expected_version)
        .ok_or_else(|| format!("Invalid expected version: {expected_version}"))?;
    if clean_version <= current {
        return Err("Only newer versions can be installed".into());
    }
    let version_dir_name = format!("v{}.{}.{}", clean_version.major, clean_version.minor, clean_version.patch);
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?
        .join("updates")
        .join(&version_dir_name);
    std::fs::create_dir_all(&cache_dir).map_err(|error| error.to_string())?;

    let dest_path = cache_dir.join(sanitize_filename(&download_url, &version_dir_name));
    let expected_hash = sha256.as_deref().ok_or("Missing SHA-256 checksum")?;
    download_verified(&download_url, &dest_path, expected_hash, |stage, bytes, total| {
        emit_progress(&app, stage, bytes, total, stage);
    }).await?;
    emit_progress(&app, "installing", 0, None, "Preparing upgrade");
    apply_downloaded_update(&app, &cache_dir, &dest_path)
}

struct PendingDownload(PathBuf);

impl Drop for PendingDownload {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

async fn download_verified(
    url: &str,
    dest_path: &Path,
    expected_hash: &str,
    progress: impl Fn(&str, u64, Option<u64>),
) -> Result<(), String> {
    if !valid_sha256(expected_hash) {
        return Err("Invalid SHA-256 checksum".into());
    }
    progress("downloading", 0, None);
    let client = reqwest::Client::builder()
        .user_agent(format!("NanoMusic/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|error| error.to_string())?;

    let response = client
        .get(url)
        .send()
        .await
        .map_err(|error| format!("Download failed: {error}"))?;
    if !response.status().is_success() {
        return Err(format!("Download failed with HTTP {}", response.status().as_u16()));
    }
    let total_bytes = response.content_length();
    if let Some(total) = total_bytes {
        if total > MAX_UPDATE_BYTES {
            return Err("Update artifact exceeds maximum allowed size".into());
        }
    }

    // Only a completely verified file may appear under the installer's name.
    let partial = PendingDownload(dest_path.with_extension("part"));
    let mut file = tokio::fs::File::create(&partial.0)
        .await
        .map_err(|error| format!("Failed to create update file: {error}"))?;
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();
    let mut stream = response.bytes_stream();

    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|error| format!("Download interrupted: {error}"))?;
        downloaded = downloaded.saturating_add(bytes.len() as u64);
        if downloaded > MAX_UPDATE_BYTES {
            return Err("Update artifact exceeds maximum allowed size".into());
        }
        hasher.update(&bytes);
        use tokio::io::AsyncWriteExt;
        file.write_all(&bytes)
            .await
            .map_err(|error| format!("Failed to write update file: {error}"))?;
        if last_emit.elapsed() >= Duration::from_millis(120) {
            last_emit = Instant::now();
            progress("downloading", downloaded, total_bytes);
        }
    }
    {
        use tokio::io::AsyncWriteExt;
        file.flush().await.map_err(|error| error.to_string())?;
    }
    drop(file);

    if downloaded == 0 || total_bytes.is_some_and(|total| total != downloaded) {
        return Err("Incomplete update download".into());
    }
    progress("verifying", downloaded, Some(downloaded));
    if !hasher.finalize_hex().eq_ignore_ascii_case(expected_hash) {
        return Err("SHA-256 verification failed".into());
    }
    tokio::fs::rename(&partial.0, dest_path)
        .await
        .map_err(|error| format!("Failed to save verified update: {error}"))
}

#[cfg(target_os = "macos")]
fn apply_downloaded_update(
    app: &AppHandle,
    cache_dir: &Path,
    artifact: &Path,
) -> Result<UpdateInstallResult, String> {
    let lower = artifact
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_lowercase();

    if lower.ends_with(".dmg") {
        std::process::Command::new("/usr/bin/open")
            .arg(artifact)
            .spawn()
            .map_err(|error| format!("Failed to open DMG installer: {error}"))?;
        return Ok(UpdateInstallResult {
            action: "opened-installer".into(),
            file_path: Some(artifact.display().to_string()),
            message: "DMG installer opened; drag NanoMusic.app into Applications to complete upgrade".into(),
        });
    }

    if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        let extract_dir = cache_dir.join("extracted");
        let _ = std::fs::remove_dir_all(&extract_dir);
        std::fs::create_dir_all(&extract_dir).map_err(|error| error.to_string())?;

        let status = std::process::Command::new("/usr/bin/tar")
            .arg("-xzf")
            .arg(artifact)
            .arg("-C")
            .arg(&extract_dir)
            .status()
            .map_err(|error| format!("Failed to run tar: {error}"))?;
        if !status.success() {
            return Err("Failed to extract macOS update archive".into());
        }

        let extracted_app = find_extracted_app(&extract_dir)
            .ok_or_else(|| "Update archive does not contain NanoMusic.app".to_string())?;
        let plist_bytes = std::fs::read(extracted_app.join("Contents/Info.plist"))
            .map_err(|_| "Extracted app is missing Contents/Info.plist".to_string())?;
        let plist_text = String::from_utf8_lossy(&plist_bytes);
        if !plist_text.contains(APP_IDENTIFIER) {
            return Err("Extracted app bundle identifier does not match com.nanomusic.player".into());
        }
        if !extracted_app.join("Contents/MacOS/nanomusic").exists() {
            return Err("Extracted app is missing Contents/MacOS/nanomusic executable".into());
        }

        let target_app = current_macos_app_bundle()
            .unwrap_or_else(|| PathBuf::from("/Applications/NanoMusic.app"));
        let parent_dir = target_app
            .parent()
            .ok_or_else(|| "Invalid installation path".to_string())?;

        // Check if target directory is writable for seamless in-place swap.
        let probe_file = parent_dir.join(format!(".nanomusic-update-probe-{}", std::process::id()));
        let writable = std::fs::write(&probe_file, b"ok").is_ok();
        let _ = std::fs::remove_file(&probe_file);

        if !writable {
            std::process::Command::new("/usr/bin/open")
                .arg(&extract_dir)
                .spawn()
                .map_err(|error| error.to_string())?;
            return Ok(UpdateInstallResult {
                action: "opened-folder".into(),
                file_path: Some(extracted_app.display().to_string()),
                message: "Applications folder requires administrator permission; move the extracted NanoMusic.app to replace it".into(),
            });
        }

        let pid = std::process::id();
        let script_path = cache_dir.join("apply-update.sh");
        let backup_app = parent_dir.join(format!("NanoMusic.app.backup-{pid}"));
        let script = r#"#!/bin/sh
set -eu
PID="$1"
SRC="$2"
DST="$3"
BAK="$4"
while kill -0 "$PID" 2>/dev/null; do
  sleep 0.2
done
if [ -d "$DST" ]; then
  mv "$DST" "$BAK"
fi
if mv "$SRC" "$DST"; then
  /usr/bin/xattr -dr com.apple.quarantine "$DST" 2>/dev/null || true
  rm -rf "$BAK" 2>/dev/null || true
  /usr/bin/open -n "$DST"
else
  if [ -d "$BAK" ] && [ ! -d "$DST" ]; then
    mv "$BAK" "$DST"
  fi
  exit 1
fi
"#;
        std::fs::write(&script_path, script).map_err(|error| error.to_string())?;
        std::process::Command::new("/bin/sh")
            .arg(&script_path)
            .arg(pid.to_string())
            .arg(&extracted_app)
            .arg(&target_app)
            .arg(&backup_app)
            .spawn()
            .map_err(|error| format!("Failed to launch macOS updater helper: {error}"))?;

        let exit_handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(350)).await;
            exit_handle.exit(0);
        });

        return Ok(UpdateInstallResult {
            action: "restarting".into(),
            file_path: Some(target_app.display().to_string()),
            message: "Installing update and restarting NanoMusic".into(),
        });
    }

    Err(format!("Unsupported macOS update artifact: {}", artifact.display()))
}

#[cfg(target_os = "macos")]
fn find_extracted_app(dir: &Path) -> Option<PathBuf> {
    let direct = dir.join("NanoMusic.app");
    if direct.is_dir() {
        return Some(direct);
    }
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let path = entry.path();
        if path.is_dir() && path.extension().and_then(|e| e.to_str()) == Some("app") {
            return Some(path);
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn apply_downloaded_update(
    app: &AppHandle,
    _cache_dir: &Path,
    artifact: &Path,
) -> Result<UpdateInstallResult, String> {
    let lower = artifact
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_lowercase();
    if lower.ends_with(".exe") {
        let mut installer = std::process::Command::new(artifact);
        if lower.ends_with("-setup.exe") {
            // Tauri NSIS passive update keeps existing shortcuts and restarts
            // NanoMusic. /D must be last and unquoted, including with spaces.
            installer.args(["/P", "/UPDATE", "/NS", "/R"]);
            let exe = std::env::current_exe().map_err(|error| error.to_string())?;
            if let Some(dir) = exe.parent().filter(|path| path.join("uninstall.exe").is_file()) {
                use std::os::windows::process::CommandExt;
                let mut path = std::ffi::OsString::from("/D=");
                path.push(dir);
                installer.raw_arg(path);
            }
        }
        installer.spawn()
            .map_err(|error| format!("Failed to launch Windows installer: {error}"))?;
    } else if lower.ends_with(".msi") {
        std::process::Command::new("msiexec")
            .arg("/i")
            .arg(artifact)
            .spawn()
            .map_err(|error| format!("Failed to launch MSI installer: {error}"))?;
    } else {
        return Err(format!("Unsupported Windows update artifact: {}", artifact.display()));
    }

    let exit_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(100)).await;
        exit_handle.exit(0);
    });

    Ok(UpdateInstallResult {
        action: "launching-installer".into(),
        file_path: Some(artifact.display().to_string()),
        message: "Launching installer to upgrade NanoMusic in place".into(),
    })
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn apply_downloaded_update(
    _app: &AppHandle,
    _cache_dir: &Path,
    artifact: &Path,
) -> Result<UpdateInstallResult, String> {
    Ok(UpdateInstallResult {
        action: "downloaded".into(),
        file_path: Some(artifact.display().to_string()),
        message: "Update downloaded; install the package to upgrade".into(),
    })
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    if !is_allowed_external_url(&url) {
        return Err("Only official NanoMusic GitHub URLs may be opened".into());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("/usr/bin/open")
            .arg(&url)
            .spawn()
            .map_err(|error| error.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", &url])
            .spawn()
            .map_err(|error| error.to_string())?;
        return Ok(());
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Err("Opening external URLs is not supported on this platform".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_ordering_handles_stable_and_prerelease() {
        let v020 = SemVer::parse("0.2.0").unwrap();
        let v021 = SemVer::parse("v0.2.1").unwrap();
        let v020_rc1 = SemVer::parse("0.2.0-rc.1").unwrap();
        let v020_rc2 = SemVer::parse("0.2.0-rc.2").unwrap();
        assert!(v021 > v020);
        assert!(v020 > v020_rc2);
        assert!(v020_rc2 > v020_rc1);
        assert!(SemVer::parse("not-a-version").is_none());
    }

    #[test]
    fn sha256_matches_standard_test_vectors() {
        let mut h_empty = Sha256::new();
        h_empty.update(b"");
        assert_eq!(
            h_empty.finalize_hex(),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );

        let mut h_abc = Sha256::new();
        h_abc.update(b"abc");
        assert_eq!(
            h_abc.finalize_hex(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn manifest_evaluation_detects_available_and_up_to_date() {
        let mut platforms = HashMap::new();
        platforms.insert(
            "darwin-aarch64".into(),
            ManifestPlatformAsset {
                url: "https://github.com/Maxwellsonleison/NanoMusic/releases/download/v0.3.0/NanoMusic_0.3.0_aarch64.app.tar.gz".into(),
                sha256: Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into()),
                size: Some(12345),
                installer_url: Some("https://github.com/Maxwellsonleison/NanoMusic/releases/download/v0.3.0/NanoMusic_0.3.0_aarch64.dmg".into()),
            },
        );
        let manifest = ReleaseManifest {
            version: "0.3.0".into(),
            pub_date: Some("2026-12-24T00:00:00Z".into()),
            notes: Some("New features".into()),
            release_url: Some("https://github.com/Maxwellsonleison/NanoMusic/releases/tag/v0.3.0".into()),
            platforms,
        };
        let available = evaluate_manifest(manifest.clone(), "0.2.0", "darwin-aarch64").unwrap();
        assert_eq!(available.status, "available");
        assert_eq!(available.latest_version.as_deref(), Some("0.3.0"));
        assert!(available.download_url.is_some());

        let current = evaluate_manifest(manifest, "0.3.0", "darwin-aarch64").unwrap();
        assert_eq!(current.status, "up-to-date");
        assert!(current.download_url.is_none());
    }

    #[test]
    fn external_url_allowlist_rejects_untrusted_hosts() {
        assert!(is_allowed_external_url("https://github.com/Maxwellsonleison/NanoMusic/releases"));
        assert!(!is_allowed_external_url("https://evil.example.com/NanoMusic"));
        assert!(!is_allowed_external_url("file:///etc/passwd"));
        assert!(!is_allowed_external_url("https://github.com/Maxwellsonleison/NanoMusicOther/releases"));
        assert!(!is_allowed_download_url("https://github.com/Maxwellsonleison/NanoMusic/releases/download/../../other"));
    }

    async fn fixture(responses: Vec<(&'static str, &'static str, String)>) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            for (path, status, body) in responses {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = vec![0; 4096];
                let len = stream.read(&mut request).await.unwrap();
                assert!(String::from_utf8_lossy(&request[..len]).starts_with(&format!("GET {path} ")));
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(response.as_bytes()).await.unwrap();
            }
        });
        url
    }

    async fn check_fixture(base: &str, current: &str) -> UpdateCheckResult {
        let client = reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(4)).build().unwrap();
        check_update(&client, current, "windows-x86_64", &format!("{base}/latest.json"),
            Some((base, &format!("{base}/api")))).await
    }

    #[tokio::test]
    async fn update_check_prefers_manifest_and_recovers_via_release_redirect() {
        let json = serde_json::json!({
            "version": "0.3.1",
            "platforms": { "windows-x86_64": {
                "url": format!("{DEFAULT_RELEASES_URL}/download/v0.3.1/NanoMusic_0.3.1_x64-setup.exe"),
                "sha256": "a".repeat(64), "size": 1234
            }}
        }).to_string();
        let server = fixture(vec![("/latest.json", "200 OK", json.clone())]).await;
        let current = check_fixture(&server, "0.3.1").await;
        assert_eq!(current.status, "up-to-date");
        let server = fixture(vec![
            ("/latest.json", "403 Forbidden", String::new()),
            ("/latest", "302 Found\r\nLocation: /tag/v0.3.1", String::new()),
            ("/tag/v0.3.1", "200 OK", String::new()),
            ("/download/v0.3.1/latest.json", "200 OK", json),
        ]).await;
        let update = check_fixture(&server, "0.3.0").await;
        assert_eq!(update.status, "available");
        assert_eq!(update.latest_version.as_deref(), Some("0.3.1"));
        assert_eq!(update.file_size, Some(1234));
        assert_eq!(update.can_auto_install, can_auto_install_on_platform());
    }

    #[tokio::test]
    async fn update_check_never_claims_success_on_missing_or_rate_limited_feed() {
        for (status, reason) in [
            ("403 Forbidden\r\nX-RateLimit-Remaining: 0", "rate-limited"),
            ("429 Too Many Requests", "rate-limited"),
            ("404 Not Found", "unavailable"),
            ("200 OK", "invalid-release"),
        ] {
            let server = fixture(vec![
                ("/latest.json", "404 Not Found", String::new()),
                ("/latest", "404 Not Found", String::new()),
                ("/api", status, "not a release".into()),
            ]).await;
            let checked = check_fixture(&server, "0.3.0").await;
            assert_eq!(checked.status, "error");
            assert_eq!(checked.reason.as_deref(), Some(reason));
            assert!(!checked.can_auto_install);
        }
    }

    #[tokio::test]
    async fn release_page_still_reports_version_when_api_quota_is_exhausted() {
        let server = fixture(vec![
            ("/latest.json", "200 OK", "invalid json".into()),
            ("/latest", "302 Found\r\nLocation: /tag/v0.3.1", String::new()),
            ("/tag/v0.3.1", "200 OK", String::new()),
            ("/download/v0.3.1/latest.json", "404 Not Found", String::new()),
            ("/api", "429 Too Many Requests", String::new()),
        ]).await;
        let checked = check_fixture(&server, "0.3.0").await;
        assert_eq!(checked.status, "available");
        assert_eq!(checked.source, "github-release-page");
        assert!(!checked.can_auto_install);
    }

    #[test]
    fn github_fallback_needs_matching_architecture_and_digest() {
        for digest in [None, Some("invalid".to_string()), Some(format!("sha256:{}", "f".repeat(64)))] {
            let release: GitHubRelease = serde_json::from_value(serde_json::json!({
                "tag_name": "v0.3.1",
                "assets": [
                    {"name":"NanoMusic_x64-setup.exe", "digest":digest,
                     "browser_download_url":format!("{DEFAULT_RELEASES_URL}/download/v0.3.1/NanoMusic_x64-setup.exe")},
                    {"name":"NanoMusic_arm64-setup.exe",
                     "browser_download_url":format!("{DEFAULT_RELEASES_URL}/download/v0.3.1/NanoMusic_arm64-setup.exe")}
                ]
            })).unwrap();
            let checked = evaluate_github_release(release, "0.3.0", "windows-x86_64").unwrap();
            assert!(checked.installer_url.unwrap().ends_with("x64-setup.exe"));
            assert_eq!(checked.can_auto_install, can_auto_install_on_platform()
                && digest.is_some_and(|d| d.starts_with("sha256:")));
        }
    }

    #[tokio::test]
    async fn update_download_only_promotes_a_complete_verified_artifact() {
        let server = fixture(vec![("/file", "200 OK", "abc".into()), ("/file", "200 OK", "abc".into())]).await;
        let url = format!("{server}/file");
        let path = std::env::temp_dir().join(format!("nanomusic-verify-{}.bin", std::process::id()));
        let sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert!(download_verified(&url, &path, "", |_, _, _| {}).await.is_err());
        assert!(download_verified(&url, &path, &"0".repeat(64), |_, _, _| {}).await.unwrap_err().contains("SHA-256"));
        assert!(!path.exists());
        assert!(!path.with_extension("part").exists());
        download_verified(&url, &path, sha, |_, _, _| {}).await.unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"abc");
        std::fs::remove_file(path).unwrap();
    }

    #[tokio::test]
    #[ignore = "requires a published GitHub release and downloads an installer without launching it"]
    async fn live_windows_release_download() {
        let client = build_http_client().unwrap();
        let check = |current| check_update(&client, current, "windows-x86_64",
            DEFAULT_MANIFEST_URL, Some((DEFAULT_RELEASES_URL, DEFAULT_GITHUB_API_LATEST_URL)));
        let update = check("0.2.0").await;
        assert_eq!(update.status, "available", "{update:?}");
        let latest = update.latest_version.as_deref().unwrap();
        let current = check(latest).await;
        assert_eq!(current.status, "up-to-date");
        let path = std::env::temp_dir().join(format!("nanomusic-smoke-{}.bin", std::process::id()));
        download_verified(update.download_url.as_deref().unwrap(), &path,
            update.sha256.as_deref().unwrap(), |_, _, _| {}).await.unwrap();
        let data = std::fs::read(&path).unwrap();
        std::fs::remove_file(path).unwrap();
        assert!(data.starts_with(b"MZ"));
        assert_eq!(Some(data.len() as u64), update.file_size);
        println!("Verified {latest} via {} ({} bytes)", update.source, data.len());
    }
}
