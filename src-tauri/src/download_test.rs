// End-to-end download test for Bilibili
// This test actually downloads the audio file to disk

use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::time::Duration;

// We need to include the necessary modules directly since we can't use the full tauri infrastructure

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let test_url = "https://www.bilibili.com/video/BV1yv4y1n7CH";

    println!("=== Bilibili Download End-to-End Test ===");
    println!("URL: {}", test_url);
    println!();

    // Step 1: Extract BV ID
    println!("Step 1: Extracting BV ID...");
    let bvid = extract_bvid(test_url).ok_or("Failed to extract BV ID")?;
    println!("✓ BV ID: {}", bvid);
    println!();

    // Step 2: Fetch video info
    println!("Step 2: Fetching video info from Bilibili API...");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .redirect(reqwest::redirect::Policy::limited(10))
        .build()?;

    let video_info = fetch_video_info(&client, &bvid)
        .await
        .map_err(|e| format!("Failed to fetch video info: {}", e))?;
    println!("✓ Title: {}", video_info.title);
    println!("✓ Artist: {}", video_info.owner.name);
    println!("✓ Duration: {} seconds", video_info.duration);
    println!();

    // Step 3: Get audio stream URL
    println!("Step 3: Fetching audio stream URL...");
    let first_page = &video_info.pages[0];
    let audio_url = fetch_audio_url(&client, &bvid, first_page.cid)
        .await
        .map_err(|e| format!("Failed to fetch audio URL: {}", e))?;
    println!("✓ Audio URL: {}", audio_url);
    println!();

    // Step 4: Download the file
    println!("Step 4: Downloading audio file...");
    let output_dir = dirs::download_dir().unwrap_or_else(|| PathBuf::from("."));
    fs::create_dir_all(&output_dir)?;

    let safe_title = sanitize_filename(&video_info.title);
    let safe_artist = sanitize_filename(&video_info.owner.name);
    let filename = format!("{} - {}.m4a", safe_title, safe_artist);
    let output_path = output_dir.join(&filename);

    println!("Output path: {}", output_path.display());

    download_audio_file(&client, &audio_url, &output_path)
        .await
        .map_err(|e| format!("Failed to download audio: {}", e))?;
    println!("✓ Download complete!");
    println!();

    // Step 5: Verify the file exists and get its size
    println!("Step 5: Verifying downloaded file...");
    let metadata = fs::metadata(&output_path)?;
    let file_size = metadata.len();
    println!("✓ File exists: {}", output_path.display());
    println!(
        "✓ File size: {} bytes ({} MB)",
        file_size,
        file_size / 1_048_576
    );

    if file_size > 100_000 {
        println!();
        println!("✅ TEST PASSED: Music file downloaded successfully!");
        println!("File saved to: {}", output_path.display());
    } else {
        println!();
        println!("⚠️  WARNING: File size seems too small");
    }

    Ok(())
}

fn extract_bvid(input: &str) -> Option<String> {
    use regex::Regex;
    let re = Regex::new(r"(BV[0-9A-Za-z]{10})").ok()?;
    re.captures(input)
        .and_then(|c| c.get(1).map(|m| m.as_str().to_string()))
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

#[derive(Debug, serde::Deserialize)]
struct VideoInfoResponse {
    code: i32,
    data: Option<VideoInfoData>,
}

#[derive(Debug, serde::Deserialize)]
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

#[derive(Debug, serde::Deserialize, Default)]
struct OwnerInfo {
    #[serde(default)]
    name: String,
}

#[derive(Debug, serde::Deserialize)]
struct PageInfo {
    cid: i64,
    page: i32,
    #[serde(default)]
    part: String,
    duration: i64,
}

#[derive(Debug, serde::Deserialize)]
struct PlayUrlResponse {
    code: i32,
    data: Option<PlayUrlData>,
}

#[derive(Debug, serde::Deserialize)]
struct PlayUrlData {
    #[serde(default)]
    dash: Option<DashInfo>,
}

#[derive(Debug, serde::Deserialize)]
struct DashInfo {
    #[serde(default)]
    audio: Vec<AudioStream>,
}

#[derive(Debug, serde::Deserialize)]
struct AudioStream {
    #[serde(rename = "bandwidth")]
    bandwidth_: i64,
    #[serde(default)]
    base_url: String,
}

async fn fetch_video_info(
    client: &reqwest::Client,
    bvid: &str,
) -> Result<VideoInfoData, Box<dyn std::error::Error + Send + Sync>> {
    let url = format!(
        "https://api.bilibili.com/x/web-interface/wbi/view?bvid={}",
        bvid
    );

    let resp = client
        .get(&url)
        .header("Referer", "https://www.bilibili.com/")
        .send()
        .await?;

    let text = resp.text().await?;
    let api_resp: VideoInfoResponse = serde_json::from_str(&text)?;

    if api_resp.code != 0 {
        return Err(format!("API error: code {}", api_resp.code).into());
    }

    api_resp.data.ok_or("No data in response".into())
}

async fn fetch_audio_url(
    client: &reqwest::Client,
    bvid: &str,
    cid: i64,
) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    let url = format!(
        "https://api.bilibili.com/x/player/playurl?bvid={}&cid={}&qn=80&fnval=16&fnver=0&fourk=1",
        bvid, cid
    );

    let resp = client
        .get(&url)
        .header("Referer", "https://www.bilibili.com/")
        .send()
        .await?;

    let text = resp.text().await?;
    let api_resp: PlayUrlResponse = serde_json::from_str(&text)?;

    if api_resp.code != 0 {
        return Err(format!("PlayUrl API error: code {}", api_resp.code).into());
    }

    let dash = api_resp.data.and_then(|d| d.dash).ok_or("No dash data")?;

    let audio = dash
        .audio
        .iter()
        .max_by_key(|a| a.bandwidth_)
        .ok_or("No audio streams")?;

    Ok(audio.base_url.clone())
}

async fn download_audio_file(
    client: &reqwest::Client,
    url: &str,
    output_path: &PathBuf,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let resp = client
        .get(url)
        .header("Referer", "https://www.bilibili.com/")
        .header("Origin", "https://www.bilibili.com")
        .header("Sec-Fetch-Dest", "empty")
        .header("Sec-Fetch-Mode", "cors")
        .header("Sec-Fetch-Site", "cross-site")
        .timeout(Duration::from_secs(60))
        .send()
        .await
        .map_err(|e| format!("HTTP request failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("HTTP error: {}", resp.status()).into());
    }

    let total_bytes = resp.content_length().unwrap_or(0);
    let mut downloaded = 0u64;
    let _start_time = std::time::SystemTime::now();

    print!("Progress: 0%");

    let mut file = fs::File::create(output_path)?;
    let mut stream = resp.bytes_stream();

    use futures_util::StreamExt;

    while let Some(chunk_result) = stream.next().await {
        let chunk = chunk_result.map_err(|e| format!("Chunk error: {}", e))?;
        file.write_all(&chunk)?;
        downloaded += chunk.len() as u64;

        // Print progress every 10%
        if total_bytes > 0 {
            let progress = (downloaded as f64 / total_bytes as f64 * 100.0) as u32;
            if progress % 10 == 0 && progress <= 100 && progress > 0 {
                print!("\rProgress: {}%", progress);
                use std::io::Write;
                std::io::stdout().flush().ok();
            }
        }
    }

    println!(); // New line after progress

    Ok(())
}
