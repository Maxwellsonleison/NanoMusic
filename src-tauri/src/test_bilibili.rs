// Simple test for Bilibili API functionality
// Run with: cargo run --bin test_bilibili -- BV1yv4y1n7CH

use nanomusic_lib::{extract_bvid, fetch_audio_url, fetch_video_info};
use std::env;
use std::time::Duration;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let args: Vec<String> = env::args().collect();
    let input = if args.len() > 1 {
        args[1].clone()
    } else {
        "https://www.bilibili.com/video/BV1yv4y1n7CH".to_string()
    };

    println!("Testing Bilibili API with URL: {}", input);

    // Test 1: Extract BV ID
    println!("\n--- Test 1: Extract BV ID ---");
    let bvid = extract_bvid(&input).ok_or("Failed to extract BV ID")?;
    println!("✓ BV ID: {}", bvid);

    // Test 2: Fetch video info
    println!("\n--- Test 2: Fetch video info ---");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()?;

    let video_info = fetch_video_info(&client, &bvid)
        .await
        .map_err(|e| format!("Failed to fetch video info: {}", e))?;
    println!("✓ Title: {}", video_info.title);
    println!("✓ Artist: {}", video_info.artist);
    println!("✓ Duration: {} seconds", video_info.duration);
    println!("✓ Pages: {}", video_info.pages.len());
    for page in &video_info.pages {
        println!(
            "  - P{}: {} (cid: {}, duration: {}s)",
            page.page, page.title, page.cid, page.duration
        );
    }

    // Test 3: Fetch audio URL
    println!("\n--- Test 3: Fetch audio URL ---");
    let first_page = &video_info.pages[0];
    let audio_url = fetch_audio_url(&client, &bvid, first_page.cid, "192k")
        .await
        .map_err(|e| format!("Failed to fetch audio URL: {}", e))?;
    println!("✓ Audio URL: {}", audio_url);

    println!("\n✅ All API tests passed!");
    println!("\nNote: Full download test requires running the Tauri app.");
    Ok(())
}
