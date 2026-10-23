//! Online lyric, cover and artist enrichment. Library scanning and local
//! metadata/playlist operations do not depend on provider HTTP response types.
use super::{
    cover_cache_directory, database, normalized_path_string, now_ms, query_tracks, run_blocking,
    ArtistProfile, LibraryTrack,
};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    hash::{Hash, Hasher},
    path::PathBuf,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnlineLyricCandidate {
    pub id: String,
    pub cover_id: String,
    pub cover_url: Option<String>,
    pub source: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnlineLyricSearchResult {
    pub source: String,
    pub candidates: Vec<OnlineLyricCandidate>,
}

#[derive(Deserialize)]
struct NeteaseSearchResponse {
    result: Option<NeteaseSearchResult>,
}

#[derive(Deserialize)]
struct NeteaseSearchResult {
    songs: Option<Vec<NeteaseSong>>,
}

#[derive(Deserialize)]
struct NeteaseSong {
    id: i64,
    name: String,
    artists: Option<Vec<NeteaseArtist>>,
    album: Option<NeteaseAlbum>,
    #[serde(rename = "duration")]
    duration_ms: Option<u64>,
}

#[derive(Deserialize)]
struct NeteaseArtist {
    name: String,
}

#[derive(Deserialize)]
struct NeteaseAlbum {
    name: String,
    #[serde(rename = "picUrl")]
    pic_url: Option<String>,
}

#[derive(Deserialize)]
struct NeteaseLyricResponse {
    lrc: Option<NeteaseLyricBody>,
}

#[derive(Deserialize)]
struct NeteaseLyricBody {
    lyric: Option<String>,
}

#[derive(Deserialize)]
struct QqSearchResponse {
    data: Option<QqSearchData>,
}

#[derive(Deserialize)]
struct QqSearchData {
    song: Option<QqSongPage>,
}

#[derive(Deserialize)]
struct QqSongPage {
    list: Option<Vec<QqSong>>,
}

#[derive(Deserialize)]
struct QqSong {
    mid: String,
    name: String,
    singer: Option<Vec<QqSinger>>,
    album: Option<QqAlbum>,
    interval: Option<u64>,
}

#[derive(Deserialize)]
struct QqSinger {
    name: String,
}

#[derive(Deserialize)]
struct QqAlbum {
    name: String,
    mid: String,
}

#[derive(Deserialize)]
struct QqLyricResponse {
    code: Option<i64>,
    lyric: Option<String>,
}

fn netease_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (compatible; NanoMusic/0.1)")
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|error| error.to_string())
}

fn qq_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (compatible; NanoMusic/0.1)")
        .default_headers({
            let mut headers = reqwest::header::HeaderMap::new();
            headers.insert(
                reqwest::header::REFERER,
                reqwest::header::HeaderValue::from_static("https://y.qq.com/"),
            );
            headers
        })
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|error| error.to_string())
}

async fn search_netease_lyrics(terms: &str) -> Result<Vec<OnlineLyricCandidate>, String> {
    let response = netease_client()?
        .get("https://music.163.com/api/search/get/web")
        .query(&[
            ("s", terms),
            ("type", "1"),
            ("offset", "0"),
            ("total", "true"),
            ("limit", "30"),
        ])
        .send()
        .await
        .map_err(|error| format!("网易云歌词搜索请求失败：{error}"))?
        .error_for_status()
        .map_err(|error| format!("网易云歌词搜索服务不可用：{error}"))?
        .json::<NeteaseSearchResponse>()
        .await
        .map_err(|error| format!("网易云歌词搜索结果无法解析：{error}"))?;
    Ok(response
        .result
        .and_then(|result| result.songs)
        .unwrap_or_default()
        .into_iter()
        .map(|song| {
            let album = song.album;
            OnlineLyricCandidate {
                id: song.id.to_string(),
                cover_id: song.id.to_string(),
                cover_url: album.as_ref().and_then(|album| album.pic_url.clone()),
                source: "netease".to_string(),
                title: song.name,
                artist: song
                    .artists
                    .unwrap_or_default()
                    .into_iter()
                    .map(|artist| artist.name)
                    .collect::<Vec<_>>()
                    .join(" / "),
                album: album.map(|album| album.name).unwrap_or_default(),
                duration_ms: song.duration_ms,
            }
        })
        .collect())
}

async fn search_qq_lyrics(terms: &str) -> Result<Vec<OnlineLyricCandidate>, String> {
    let response = qq_client()?
        .get("https://c.y.qq.com/soso/fcgi-bin/client_search_cp")
        .query(&[
            ("p", "1"),
            ("n", "30"),
            ("w", terms),
            ("format", "json"),
            ("new_json", "1"),
            ("platform", "yqq.json"),
            ("needNewCode", "0"),
        ])
        .send()
        .await
        .map_err(|error| format!("QQ 音乐歌词搜索请求失败：{error}"))?
        .error_for_status()
        .map_err(|error| format!("QQ 音乐歌词搜索服务不可用：{error}"))?
        .json::<QqSearchResponse>()
        .await
        .map_err(|error| format!("QQ 音乐歌词搜索结果无法解析：{error}"))?;
    Ok(response
        .data
        .and_then(|data| data.song)
        .and_then(|page| page.list)
        .unwrap_or_default()
        .into_iter()
        .map(|song| {
            let album = song.album;
            OnlineLyricCandidate {
                id: song.mid,
                cover_id: album
                    .as_ref()
                    .map(|album| album.mid.clone())
                    .unwrap_or_default(),
                cover_url: album.as_ref().map(|album| {
                    format!(
                        "https://y.gtimg.cn/music/photo_new/T002R300x300M000{}.jpg",
                        album.mid
                    )
                }),
                source: "qq".to_string(),
                title: song.name,
                artist: song
                    .singer
                    .unwrap_or_default()
                    .into_iter()
                    .map(|artist| artist.name)
                    .collect::<Vec<_>>()
                    .join(" / "),
                album: album.map(|album| album.name).unwrap_or_default(),
                duration_ms: song.interval.map(|seconds| seconds * 1000),
            }
        })
        .collect())
}

/// Searches only when the user explicitly opens the lyric matcher and presses Search.
#[tauri::command]
pub async fn search_online_lyrics(
    artist: String,
    title: String,
    album: String,
) -> Result<OnlineLyricSearchResult, String> {
    let terms = [artist.trim(), title.trim(), album.trim()]
        .into_iter()
        .filter(|value| !value.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if terms.is_empty() {
        return Err("请输入歌曲名、艺术家或专辑名后再搜索".to_string());
    }
    match search_netease_lyrics(&terms).await {
        Ok(candidates) if !candidates.is_empty() => Ok(OnlineLyricSearchResult {
            source: "netease".to_string(),
            candidates,
        }),
        // QQ is deliberately a fallback: use it only when NetEase is unavailable or empty.
        Ok(_) | Err(_) => Ok(OnlineLyricSearchResult {
            source: "qq".to_string(),
            candidates: search_qq_lyrics(&terms).await?,
        }),
    }
}

#[tauri::command]
pub async fn search_more_online_lyrics(
    artist: String,
    title: String,
    album: String,
) -> Result<Vec<OnlineLyricCandidate>, String> {
    let terms = [artist.trim(), title.trim(), album.trim()]
        .into_iter()
        .filter(|value| !value.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if terms.is_empty() {
        return Err("请输入歌曲名、艺术家或专辑名后再搜索".to_string());
    }
    search_qq_lyrics(&terms).await
}

/// Downloads a selected candidate and pairs it with the local media filename.
#[tauri::command]
pub async fn download_online_lyrics(
    app: AppHandle,
    path: String,
    source: String,
    song_id: String,
) -> Result<String, String> {
    let lyric = if source == "netease" {
        netease_client()?
            .get("https://music.163.com/api/song/lyric")
            .query(&[
                ("id", song_id.as_str()),
                ("lv", "-1"),
                ("kv", "-1"),
                ("tv", "-1"),
            ])
            .send()
            .await
            .map_err(|error| format!("歌词下载请求失败：{error}"))?
            .error_for_status()
            .map_err(|error| format!("歌词下载服务不可用：{error}"))?
            .json::<NeteaseLyricResponse>()
            .await
            .map_err(|error| format!("歌词内容无法解析：{error}"))?
            .lrc
            .and_then(|body| body.lyric)
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "该歌曲没有可下载的逐行歌词".to_string())?
    } else if source == "qq" {
        let response = qq_client()?
            .get("https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg")
            .query(&[
                ("songmid", song_id.as_str()),
                ("g_tk", "5381"),
                ("format", "json"),
                ("nobase64", "1"),
                ("platform", "yqq.json"),
                ("needNewCode", "0"),
            ])
            .send()
            .await
            .map_err(|error| format!("QQ 音乐歌词下载请求失败：{error}"))?
            .error_for_status()
            .map_err(|error| format!("QQ 音乐歌词下载服务不可用：{error}"))?
            .json::<QqLyricResponse>()
            .await
            .map_err(|error| format!("QQ 音乐歌词内容无法解析：{error}"))?;
        if response.code.unwrap_or_default() != 0 {
            return Err("QQ 音乐未返回可下载歌词".to_string());
        }
        response
            .lyric
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "该歌曲没有可下载的逐行歌词".to_string())?
    } else {
        return Err("不支持的歌词来源".to_string());
    };
    if !lyric.contains('[') {
        return Err("该歌曲没有可用的 LRC 时间轴歌词".to_string());
    }
    let media_path = PathBuf::from(&path);
    let lyric_path = media_path.with_extension("lrc");
    fs::write(&lyric_path, &lyric).map_err(|error| format!("无法写入歌词文件：{error}"))?;
    let lyric_path_string = normalized_path_string(&lyric_path);
    let cached_lyric_path = lyric_path_string.clone();
    run_blocking(move || {
        let connection = database(&app)?;
        connection
            .execute(
                "UPDATE library_tracks SET lyric_path=?1, lyric_cache=?2 WHERE path=?3",
                params![cached_lyric_path, lyric, path],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
    })
    .await?;
    Ok(lyric_path_string)
}

#[tauri::command]
pub async fn download_online_cover(
    app: AppHandle,
    path: String,
    source: String,
    cover_id: String,
) -> Result<Option<LibraryTrack>, String> {
    let url = if source == "qq" {
        if cover_id.is_empty() {
            return Err("QQ 音乐未提供专辑封面".to_string());
        }
        format!("https://y.gtimg.cn/music/photo_new/T002R500x500M000{cover_id}.jpg")
    } else if source == "netease" {
        let detail: NeteaseDetailResponse = netease_client()?
            .get("https://music.163.com/api/song/detail/")
            .query(&[
                ("id", cover_id.as_str()),
                ("ids", format!("[{}]", cover_id).as_str()),
            ])
            .send()
            .await
            .map_err(|error| format!("网易云封面请求失败：{error}"))?
            .error_for_status()
            .map_err(|error| error.to_string())?
            .json()
            .await
            .map_err(|error| format!("网易云封面结果无法解析：{error}"))?;
        detail
            .songs
            .into_iter()
            .next()
            .and_then(|song| song.album.and_then(|album| album.pic_url))
            .ok_or_else(|| "网易云未提供专辑封面".to_string())?
    } else {
        return Err("不支持的封面来源".to_string());
    };
    let response = reqwest::Client::new()
        .get(&url)
        .send()
        .await
        .map_err(|error| format!("封面下载失败：{error}"))?
        .error_for_status()
        .map_err(|error| error.to_string())?;
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("封面读取失败：{error}"))?;
    if bytes.is_empty() {
        return Err("下载的封面为空".to_string());
    }
    let cover_path = online_cover_cache_path(
        &app,
        &format!("{source}-{cover_id}"),
        content_type.as_deref(),
        &bytes,
    )?;
    fs::write(&cover_path, &bytes).map_err(|error| format!("无法保存封面：{error}"))?;
    let cover_path = normalized_path_string(&cover_path);
    run_blocking(move || {
        let connection = database(&app)?;
        connection
            .execute(
                "UPDATE library_tracks SET cover_path=?2 WHERE path=?1",
                params![&path, &cover_path],
            )
            .map_err(|error| error.to_string())?;
        Ok(query_tracks(&connection)?
            .into_iter()
            .find(|track| track.path == path))
    })
    .await
}

#[derive(Deserialize)]
struct NeteaseDetailResponse {
    songs: Vec<NeteaseDetailSong>,
}
#[derive(Deserialize)]
struct NeteaseDetailSong {
    album: Option<NeteaseDetailAlbum>,
}
#[derive(Deserialize)]
struct NeteaseDetailAlbum {
    #[serde(rename = "picUrl")]
    pic_url: Option<String>,
}

#[derive(Deserialize)]
struct MusicBrainzSearch {
    recordings: Vec<MusicBrainzRecording>,
}

#[derive(Deserialize)]
struct MusicBrainzRecording {
    id: String,
    title: String,
    score: Option<u8>,
    #[serde(rename = "artist-credit")]
    artist_credit: Option<Vec<MusicBrainzArtistCredit>>,
    releases: Option<Vec<MusicBrainzRelease>>,
}

#[derive(Deserialize)]
struct MusicBrainzArtistCredit {
    name: Option<String>,
    artist: Option<MusicBrainzArtist>,
}

#[derive(Deserialize)]
struct MusicBrainzArtist {
    name: String,
}

#[derive(Deserialize)]
struct MusicBrainzRelease {
    id: String,
    title: String,
}

struct OnlineCandidate {
    recording_id: String,
    release_id: Option<String>,
    album: Option<String>,
}

fn online_key(value: &str) -> String {
    value
        .chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn known_artist(value: &str) -> bool {
    !value.trim().is_empty() && value != "未知艺术家"
}

fn artist_name(recording: &MusicBrainzRecording) -> Option<String> {
    let names: Vec<_> = recording
        .artist_credit
        .as_ref()?
        .iter()
        .filter_map(|credit| {
            credit
                .name
                .clone()
                .or_else(|| credit.artist.as_ref().map(|artist| artist.name.clone()))
        })
        .collect();
    (!names.is_empty()).then(|| names.join(" / "))
}

fn high_confidence_candidate(
    title: &str,
    artist: &str,
    recording: &MusicBrainzRecording,
) -> Option<OnlineCandidate> {
    // Do not bind a title-only result: remasters and same-name Chinese songs are common.
    let title_key = online_key(title);
    let local_artist = online_key(artist);
    if !known_artist(artist)
        || title_key.is_empty()
        || local_artist.is_empty()
        || title_key != online_key(&recording.title)
        || recording.score.unwrap_or(0) < 90
    {
        return None;
    }
    let remote_artist = artist_name(recording)?;
    let remote_artist_key = online_key(&remote_artist);
    if remote_artist_key.is_empty()
        || (local_artist != remote_artist_key
            && !remote_artist_key.contains(&local_artist)
            && !local_artist.contains(&remote_artist_key))
    {
        return None;
    }
    let release = recording
        .releases
        .as_ref()
        .and_then(|releases| releases.first());
    Some(OnlineCandidate {
        recording_id: recording.id.clone(),
        release_id: release.map(|value| value.id.clone()),
        album: release.map(|value| value.title.clone()),
    })
}

async fn lookup_musicbrainz(
    client: &reqwest::Client,
    title: &str,
    artist: &str,
) -> Option<OnlineCandidate> {
    let mut url = reqwest::Url::parse("https://musicbrainz.org/ws/2/recording/").ok()?;
    let query = format!(
        "recording:\"{}\" AND artist:\"{}\"",
        title.replace('"', ""),
        artist.replace('"', "")
    );
    url.query_pairs_mut()
        .append_pair("query", &query)
        .append_pair("fmt", "json")
        .append_pair("limit", "5");
    let response = client
        .get(url)
        .header(
            reqwest::header::USER_AGENT,
            "NanoMusic/0.1 (local metadata enrichment)",
        )
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let found: MusicBrainzSearch = response.json().await.ok()?;
    found
        .recordings
        .iter()
        .find_map(|recording| high_confidence_candidate(title, artist, recording))
}

fn online_cover_cache_path(
    app: &AppHandle,
    release_id: &str,
    content_type: Option<&str>,
    bytes: &[u8],
) -> Result<PathBuf, String> {
    let extension = match content_type.unwrap_or_default() {
        value if value.contains("png") => "png",
        value if value.contains("webp") => "webp",
        _ => "jpg",
    };
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    release_id.hash(&mut hasher);
    bytes.len().hash(&mut hasher);
    Ok(cover_cache_directory(app)?.join(format!("online-{:016x}.{extension}", hasher.finish())))
}

async fn download_cover(
    client: &reqwest::Client,
    app: &AppHandle,
    release_id: &str,
) -> Option<String> {
    let response = client
        .get(format!(
            "https://coverartarchive.org/release/{release_id}/front-250"
        ))
        .header(
            reqwest::header::USER_AGENT,
            "NanoMusic/0.1 (local metadata enrichment)",
        )
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let bytes = response.bytes().await.ok()?;
    if bytes.len() < 64 || bytes.len() > 10 * 1024 * 1024 {
        return None;
    }
    let app = app.clone();
    let release_id = release_id.to_string();
    run_blocking(move || {
        let path = online_cover_cache_path(&app, &release_id, content_type.as_deref(), &bytes)?;
        if !path.is_file() {
            fs::write(&path, &bytes).map_err(|error| error.to_string())?;
        }
        Ok(normalized_path_string(&path))
    })
    .await
    .ok()
}

#[derive(Deserialize)]
struct DeezerArtistSearch {
    data: Vec<DeezerArtist>,
}
#[derive(Deserialize)]
struct DeezerArtist {
    name: String,
    picture_medium: Option<String>,
    picture_big: Option<String>,
}

#[derive(Deserialize)]
struct LastFmArtistResponse {
    artist: LastFmArtist,
}
#[derive(Deserialize)]
struct LastFmArtist {
    image: Vec<LastFmImage>,
}
#[derive(Deserialize)]
struct LastFmImage {
    #[serde(rename = "#text")]
    url: String,
    size: String,
}

#[derive(Deserialize)]
struct MusicBrainzArtistSearch {
    artists: Vec<MusicBrainzArtistProfile>,
}
#[derive(Deserialize)]
struct MusicBrainzArtistProfile {
    id: String,
    name: String,
    aliases: Option<Vec<MusicBrainzArtistAlias>>,
}
#[derive(Deserialize)]
struct MusicBrainzArtistAlias {
    name: String,
}

#[derive(Deserialize)]
struct FanartArtistImages {
    artistthumb: Option<Vec<FanartImage>>,
    artistbackground: Option<Vec<FanartImage>>,
}
#[derive(Deserialize)]
struct FanartImage {
    url: String,
}

fn artist_cache_directory(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("artist-cache");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory)
}

fn primary_artist_name(value: &str) -> &str {
    value
        .split(['/', '&', ';', ','])
        .next()
        .unwrap_or(value)
        .trim()
}

fn artist_aliases(value: &str) -> Vec<String> {
    let primary = primary_artist_name(value).trim();
    let mut aliases = vec![primary.to_string()];
    let base = primary
        .split(['(', '（', '[', '【'])
        .next()
        .unwrap_or(primary)
        .trim();
    if !base.is_empty() {
        aliases.push(base.to_string());
    }
    for (open, close) in [("(", ")"), ("（", "）"), ("[", "]"), ("【", "】")] {
        if let Some(start) = primary.find(open) {
            let content = &primary[start + open.len()..];
            if let Some(end) = content.find(close) {
                let alias = content[..end].trim();
                if !alias.is_empty() {
                    aliases.push(alias.to_string());
                }
            }
        }
    }
    aliases.sort_by_key(|alias| std::cmp::Reverse(alias.chars().count()));
    aliases.dedup_by(|left, right| online_key(left) == online_key(right));
    aliases
}

fn name_matches_artist_alias(name: &str, aliases: &[String]) -> bool {
    let key = online_key(name);
    aliases.iter().any(|alias| online_key(alias) == key)
}

async fn lookup_lastfm_artist_photo(
    client: &reqwest::Client,
    aliases: &[String],
    api_key: &str,
) -> Option<String> {
    if api_key.trim().is_empty() {
        return None;
    }
    for artist in aliases {
        let mut url = reqwest::Url::parse("https://ws.audioscrobbler.com/2.0/").ok()?;
        url.query_pairs_mut()
            .append_pair("method", "artist.getinfo")
            .append_pair("artist", artist)
            .append_pair("api_key", api_key.trim())
            .append_pair("autocorrect", "1")
            .append_pair("format", "json");
        let response = client
            .get(url)
            .header(
                reqwest::header::USER_AGENT,
                "NanoMusic/0.1 (artist image cache)",
            )
            .send()
            .await
            .ok()?;
        if !response.status().is_success() {
            continue;
        }
        let Ok(result) = response.json::<LastFmArtistResponse>().await else {
            continue;
        };
        if let Some(image) = result.artist.image.into_iter().rev().find(|image| {
            !image.url.trim().is_empty()
                && matches!(image.size.as_str(), "mega" | "extralarge" | "large")
        }) {
            return Some(image.url);
        }
    }
    None
}

fn throttle_musicbrainz_request() {
    static LAST_REQUEST: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();
    let guard = LAST_REQUEST.get_or_init(|| Mutex::new(None));
    let mut last = guard.lock().expect("musicbrainz throttle lock poisoned");
    if let Some(previous) = *last {
        let elapsed = previous.elapsed();
        if elapsed < Duration::from_millis(1100) {
            std::thread::sleep(Duration::from_millis(1100) - elapsed);
        }
    }
    *last = Some(Instant::now());
}

async fn lookup_fanart_artist_photo(
    client: &reqwest::Client,
    aliases: &[String],
    api_key: &str,
) -> Option<String> {
    if api_key.trim().is_empty() {
        return None;
    }
    let mut mbid = None;
    for artist in aliases {
        run_blocking(|| {
            throttle_musicbrainz_request();
            Ok(())
        })
        .await
        .ok()?;
        let mut url = reqwest::Url::parse("https://musicbrainz.org/ws/2/artist/").ok()?;
        url.query_pairs_mut()
            .append_pair("query", &format!("artist:\"{}\"", artist.replace('"', "")))
            .append_pair("fmt", "json")
            .append_pair("limit", "5");
        let response = client
            .get(url)
            .header(
                reqwest::header::USER_AGENT,
                "NanoMusic/0.1 (https://github.com/NanoMusic)",
            )
            .send()
            .await
            .ok()?;
        if !response.status().is_success() {
            continue;
        }
        let Ok(result) = response.json::<MusicBrainzArtistSearch>().await else {
            continue;
        };
        if let Some(found) = result.artists.into_iter().find(|candidate| {
            name_matches_artist_alias(&candidate.name, aliases)
                || candidate.aliases.as_ref().is_some_and(|items| {
                    items
                        .iter()
                        .any(|alias| name_matches_artist_alias(&alias.name, aliases))
                })
        }) {
            mbid = Some(found.id);
            break;
        }
    }
    let mbid = mbid?;
    let url = format!(
        "https://webservice.fanart.tv/v3.2/music/{mbid}?api_key={}",
        api_key.trim()
    );
    let response = client
        .get(url)
        .header(
            reqwest::header::USER_AGENT,
            "NanoMusic/0.1 (artist image cache)",
        )
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let result: FanartArtistImages = response.json().await.ok()?;
    result
        .artistthumb
        .into_iter()
        .flatten()
        .chain(result.artistbackground.into_iter().flatten())
        .find_map(|image| (!image.url.trim().is_empty()).then_some(image.url))
}

async fn lookup_deezer_artist_photo(
    client: &reqwest::Client,
    aliases: &[String],
) -> Option<String> {
    for artist in aliases {
        let mut url = reqwest::Url::parse("https://api.deezer.com/search/artist").ok()?;
        url.query_pairs_mut()
            .append_pair("q", artist)
            .append_pair("limit", "5");
        let response = client
            .get(url)
            .header(
                reqwest::header::USER_AGENT,
                "NanoMusic/0.1 (artist image cache)",
            )
            .send()
            .await
            .ok()?;
        if !response.status().is_success() {
            continue;
        }
        let Ok(results) = response.json::<DeezerArtistSearch>().await else {
            continue;
        };
        if let Some(image) = results
            .data
            .into_iter()
            .find(|candidate| name_matches_artist_alias(&candidate.name, aliases))
            .and_then(|candidate| candidate.picture_big.or(candidate.picture_medium))
            .filter(|url| !url.contains("/artist//"))
        {
            return Some(image);
        }
    }
    None
}

fn artist_lookup_context(lastfm_api_key: Option<&str>, fanart_api_key: Option<&str>) -> String {
    let digest = |value: Option<&str>| {
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        value.unwrap_or_default().trim().hash(&mut hasher);
        format!("{:016x}", hasher.finish())
    };
    format!(
        "artist-v3:{}:{}",
        digest(lastfm_api_key),
        digest(fanart_api_key)
    )
}

async fn download_artist_photo(
    client: &reqwest::Client,
    app: &AppHandle,
    artist: &str,
    url: String,
) -> Option<String> {
    let response = client
        .get(url)
        .header(
            reqwest::header::USER_AGENT,
            "NanoMusic/0.1 (artist image cache)",
        )
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let bytes = response.bytes().await.ok()?;
    // Deezer may return a tiny generic silhouette for artists without a portrait.
    // Rejecting it is preferable to presenting a false "photo" in the artist card.
    if bytes.len() < 16 * 1024 || bytes.len() > 5 * 1024 * 1024 {
        return None;
    }
    let app = app.clone();
    let artist = artist.to_string();
    run_blocking(move || {
        let extension = if content_type.contains("png") {
            "png"
        } else if content_type.contains("webp") {
            "webp"
        } else {
            "jpg"
        };
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        artist.hash(&mut hasher);
        bytes.len().hash(&mut hasher);
        let path = artist_cache_directory(&app)?
            .join(format!("artist-{:016x}.{extension}", hasher.finish()));
        if !path.is_file() {
            fs::write(&path, &bytes).map_err(|error| error.to_string())?;
        }
        Ok(normalized_path_string(&path))
    })
    .await
    .ok()
}

#[tauri::command]
pub async fn enrich_artist_image(
    app: AppHandle,
    artist: String,
    last_fm_api_key: Option<String>,
    fanart_api_key: Option<String>,
) -> Result<ArtistProfile, String> {
    let artist = artist.trim().to_string();
    if !known_artist(&artist) {
        return Ok(ArtistProfile {
            artist,
            image_path: None,
            source: None,
        });
    }
    let context = artist_lookup_context(last_fm_api_key.as_deref(), fanart_api_key.as_deref());
    let query_artist = artist.clone();
    let query_app = app.clone();
    let cached: Option<(Option<String>, i64, Option<String>, Option<String>)> = run_blocking(move || {
        let connection = database(&query_app)?;
        connection.query_row("SELECT image_path, lookup_attempted_ms, lookup_context, source FROM artist_images WHERE artist=?1", params![query_artist], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))).optional().map_err(|error| error.to_string())
    }).await?;
    if let Some((image_path, attempted, cached_context, source)) = cached {
        if cached_context.as_deref() == Some(&context)
            && (image_path.is_some() || now_ms().saturating_sub(attempted) < 7 * 86_400_000)
        {
            return Ok(ArtistProfile {
                artist,
                image_path,
                source,
            });
        }
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|error| error.to_string())?;
    let aliases = artist_aliases(&artist);
    let photo = if let Some(url) = lookup_lastfm_artist_photo(
        &client,
        &aliases,
        last_fm_api_key.as_deref().unwrap_or_default(),
    )
    .await
    {
        Some((url, "lastfm"))
    } else if let Some(url) = lookup_fanart_artist_photo(
        &client,
        &aliases,
        fanart_api_key.as_deref().unwrap_or_default(),
    )
    .await
    {
        Some((url, "fanart"))
    } else {
        lookup_deezer_artist_photo(&client, &aliases)
            .await
            .map(|url| (url, "deezer"))
    };
    let (image_path, source) = match photo {
        Some((url, source)) => {
            let image_path = download_artist_photo(&client, &app, &artist, url).await;
            let source = image_path.as_ref().map(|_| source.to_string());
            (image_path, source)
        }
        None => (None, None),
    };
    let store_artist = artist.clone();
    let store_path = image_path.clone();
    let store_context = context;
    let store_source = source.clone();
    run_blocking(move || {
        let connection = database(&app)?;
        connection.execute("INSERT INTO artist_images (artist, image_path, lookup_attempted_ms, lookup_context, source) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(artist) DO UPDATE SET image_path=excluded.image_path, lookup_attempted_ms=excluded.lookup_attempted_ms, lookup_context=excluded.lookup_context, source=excluded.source", params![store_artist, store_path, now_ms(), store_context, store_source]).map_err(|error| error.to_string())?;
        Ok(())
    }).await?;
    Ok(ArtistProfile {
        artist,
        image_path,
        source,
    })
}

// This is intentionally per-track and only called when playback selects a song
// that has no local cover. It never walks the existing library or prompts users.
#[tauri::command]
pub async fn enrich_track_metadata(
    app: AppHandle,
    path: String,
) -> Result<Option<LibraryTrack>, String> {
    let lookup_app = app.clone();
    let lookup_path = path.clone();
    let (title, artist, _album, cover_path, last_attempt): (String, String, Option<String>, Option<String>, Option<i64>) = run_blocking(move || {
        let connection = database(&lookup_app)?;
        connection.query_row("SELECT title, artist, album, cover_path, metadata_lookup_attempted_ms FROM library_tracks WHERE path=?1", params![lookup_path], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?))).map_err(|_| "歌曲不在本地媒体库中".to_string())
    }).await?;
    if cover_path.is_some() || !known_artist(&artist) {
        return Ok(None);
    }
    // A no-result lookup is cached for a week, so repeat playback never causes a request storm.
    if last_attempt.is_some_and(|value| now_ms().saturating_sub(value) < 7 * 86_400_000) {
        return Ok(None);
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|error| error.to_string())?;
    let candidate = lookup_musicbrainz(&client, &title, &artist).await;
    let cover = match candidate
        .as_ref()
        .and_then(|value| value.release_id.as_deref())
    {
        Some(release_id) => download_cover(&client, &app, release_id).await,
        None => None,
    };
    run_blocking(move || {
        let connection = database(&app)?;
        if let Some(candidate) = candidate {
            connection.execute(
                "UPDATE library_tracks SET album=COALESCE(NULLIF(trim(album), ''), ?2), cover_path=COALESCE(cover_path, ?3), metadata_lookup_attempted_ms=?4, external_provider='musicbrainz', external_recording_id=?5, external_release_id=?6 WHERE path=?1",
                params![&path, candidate.album, cover, now_ms(), candidate.recording_id, candidate.release_id],
            ).map_err(|error| error.to_string())?;
        } else {
            connection.execute("UPDATE library_tracks SET metadata_lookup_attempted_ms=?2 WHERE path=?1", params![&path, now_ms()]).map_err(|error| error.to_string())?;
        }
        Ok(query_tracks(&connection)?.into_iter().find(|track| track.path == path))
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn recording(artist: &str, score: u8) -> MusicBrainzRecording {
        serde_json::from_value(serde_json::json!({
            "id": "recording-1", "title": "First Love", "score": score,
            "artist-credit": [{"artist": {"name": artist}}],
            "releases": [{"id": "release-1", "title": "First Love Album"}]
        }))
        .unwrap()
    }

    #[test]
    fn enrichment_requires_title_artist_and_confidence_together() {
        let song = recording("宇多田ヒカル", 95);
        let candidate = high_confidence_candidate("First Love", "宇多田ヒカル", &song).unwrap();
        assert_eq!(candidate.recording_id, "recording-1");
        assert_eq!(candidate.release_id.as_deref(), Some("release-1"));
        assert!(high_confidence_candidate("First Love", "Other Singer", &song).is_none());
        assert!(high_confidence_candidate("Other Song", "宇多田ヒカル", &song).is_none());
        assert!(high_confidence_candidate("First Love", "未知艺术家", &song).is_none());
        assert!(high_confidence_candidate(
            "First Love",
            "宇多田ヒカル",
            &recording("宇多田ヒカル", 89)
        )
        .is_none());
    }

    #[test]
    fn punctuation_only_names_cannot_match_every_artist_through_empty_substrings() {
        let song = recording("Other Singer", 100);
        assert!(high_confidence_candidate("First Love", "---", &song).is_none());
        assert!(
            high_confidence_candidate("First Love", "Local Singer", &recording("---", 100))
                .is_none()
        );
        let mut no_title = recording("Singer", 100);
        no_title.title = "---".to_string();
        assert!(high_confidence_candidate("---", "Singer", &no_title).is_none());
    }

    #[test]
    fn aliases_and_lyric_response_keep_the_frontend_contract() {
        let aliases = artist_aliases("宇多田ヒカル (Hikaru Utada) / Guest");
        assert!(name_matches_artist_alias("Hikaru Utada", &aliases));
        assert!(name_matches_artist_alias("宇多田ヒカル", &aliases));
        assert!(!name_matches_artist_alias("Guest", &aliases));
        let response = OnlineLyricSearchResult {
            source: "qq".into(),
            candidates: vec![OnlineLyricCandidate {
                id: "song-mid".into(),
                cover_id: "album-mid".into(),
                cover_url: None,
                source: "qq".into(),
                title: "Song".into(),
                artist: "Singer".into(),
                album: "Album".into(),
                duration_ms: Some(1000),
            }],
        };
        let value = serde_json::to_value(response).unwrap();
        assert_eq!(value["candidates"][0]["coverId"], "album-mid");
        assert_eq!(value["candidates"][0]["durationMs"], 1000);
        assert!(value["candidates"][0].get("cover_id").is_none());
    }
}
