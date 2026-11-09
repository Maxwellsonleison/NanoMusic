//! On a supplied 4K/60 MP4, the WKWebView asset-protocol path loses an
//! entire GOP on every pass despite readyState=4. Exact HTTP ranges avoid
//! this presentation stall; asset-protocol replies are capped at 1000 KiB.
//! Serve only scope-approved videos over a private loopback endpoint, streaming
//! 64 KiB at a time (no whole-file Rust/JS buffer or per-loop resource reload).
use std::{
    collections::BTreeMap,
    io::Read,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tokio::{
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::Semaphore,
};

const BUFFER_BYTES: usize = 64 * 1024;
const MAX_HEADERS: usize = 8192;
const MAX_SOURCES: usize = 32;
#[derive(Clone)]
struct Source {
    path: PathBuf,
    mime: &'static str,
    scope: Option<tauri::scope::fs::Scope>,
}
struct Endpoint {
    port: u16,
    secret: [u8; 32],
    sources: Mutex<BTreeMap<String, Source>>,
}
#[derive(Default)]
pub struct VideoStreams(tokio::sync::OnceCell<Arc<Endpoint>>);

fn mime(path: &std::path::Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => Some("video/mp4"),
        "mov" => Some("video/quicktime"),
        "webm" => Some("video/webm"),
        "ogg" | "ogv" => Some("video/ogg"),
        _ => None,
    }
}
impl Endpoint {
    async fn start() -> Result<Arc<Self>, String> {
        let mut secret = [0; 32];
        std::fs::File::open("/dev/urandom")
            .and_then(|mut file| file.read_exact(&mut secret))
            .map_err(|e| e.to_string())?;
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .map_err(|e| e.to_string())?;
        let endpoint = Arc::new(Self {
            port: listener.local_addr().map_err(|e| e.to_string())?.port(),
            secret,
            sources: Mutex::new(BTreeMap::new()),
        });
        let weak = Arc::downgrade(&endpoint);
        tauri::async_runtime::spawn(async move {
            let budget = Arc::new(Semaphore::new(4));
            // Exit when the app-owned endpoint is dropped. Each accepted
            // request owns at most one 64 KiB transfer buffer.
            loop {
                let accepted =
                    tokio::time::timeout(Duration::from_secs(1), listener.accept()).await;
                if weak.strong_count() == 0 {
                    break;
                }
                if let Ok(Ok((socket, _))) = accepted {
                    let Ok(permit) = budget.clone().try_acquire_owned() else {
                        continue;
                    };
                    let Some(endpoint) = weak.upgrade() else {
                        break;
                    };
                    tauri::async_runtime::spawn(async move {
                        let _permit = permit;
                        let _ = serve(socket, endpoint).await;
                    });
                }
            }
        });
        Ok(endpoint)
    }
    fn register(
        &self,
        path: PathBuf,
        content_type: &'static str,
        scope: Option<tauri::scope::fs::Scope>,
    ) -> Result<String, String> {
        let token = blake3::keyed_hash(&self.secret, path.to_string_lossy().as_bytes())
            .to_hex()
            .to_string();
        let route = format!("/{token}");
        let mut sources = self.sources.lock().map_err(|e| e.to_string())?;
        if !sources.contains_key(&route) && sources.len() >= MAX_SOURCES {
            // Bound registration memory; old effects have already unmounted.
            // The freshly selected source is inserted after eviction.
            if let Some(old) = sources.keys().next().cloned() {
                sources.remove(&old);
            }
        }
        sources.insert(
            route.clone(),
            Source {
                path,
                mime: content_type,
                scope,
            },
        );
        Ok(format!("http://127.0.0.1:{}{route}", self.port))
    }
}

#[tauri::command]
pub async fn open_macos_visual_video(app: AppHandle, path: String) -> Result<String, String> {
    let path = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
    if !path.is_file() || !app.asset_protocol_scope().is_allowed(&path) {
        return Err("Video is outside the approved asset scope".into());
    }
    let content_type = mime(&path).ok_or("Unsupported wallpaper video container")?;
    let state = app.state::<VideoStreams>();
    let endpoint = state.0.get_or_try_init(Endpoint::start).await?;
    endpoint.register(path, content_type, Some(app.asset_protocol_scope()))
}

#[derive(Debug, PartialEq)]
struct ByteRange {
    start: u64,
    end: u64,
}
fn range(value: Option<&str>, length: u64) -> Result<Option<ByteRange>, ()> {
    let Some(value) = value else {
        return Ok(None);
    };
    let (start, end) = value
        .strip_prefix("bytes=")
        .ok_or(())?
        .trim()
        .split_once('-')
        .ok_or(())?;
    if length == 0 {
        return Err(());
    }
    let (start, end) = if start.is_empty() {
        let suffix = end.parse::<u64>().map_err(|_| ())?;
        if suffix == 0 {
            return Err(());
        }
        (length.saturating_sub(suffix), length - 1)
    } else {
        let start = start.parse::<u64>().map_err(|_| ())?;
        let end = if end.is_empty() {
            length - 1
        } else {
            end.parse::<u64>().map_err(|_| ())?.min(length - 1)
        };
        (start, end)
    };
    if start >= length || end < start {
        return Err(());
    }
    Ok(Some(ByteRange { start, end }))
}
async fn write(socket: &mut TcpStream, bytes: &[u8]) -> std::io::Result<()> {
    tokio::time::timeout(Duration::from_secs(10), socket.write_all(bytes)).await??;
    Ok(())
}
async fn error(socket: &mut TcpStream, status: &str, extra: &str) -> std::io::Result<()> {
    write(
        socket,
        format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n{extra}\r\n")
            .as_bytes(),
    )
    .await
}
async fn serve(mut socket: TcpStream, endpoint: Arc<Endpoint>) -> std::io::Result<()> {
    let mut bytes = Vec::with_capacity(1024);
    loop {
        let mut block = [0; 1024];
        let count = tokio::time::timeout(Duration::from_secs(5), socket.read(&mut block)).await??;
        if count == 0 {
            return Ok(());
        }
        bytes.extend_from_slice(&block[..count]);
        if bytes.len() > MAX_HEADERS {
            return error(&mut socket, "431 Request Header Fields Too Large", "").await;
        }
        if bytes.windows(4).any(|v| v == b"\r\n\r\n") {
            break;
        }
    }
    let Ok(headers) = std::str::from_utf8(&bytes) else {
        return error(&mut socket, "400 Bad Request", "").await;
    };
    let mut lines = headers.split("\r\n");
    let mut request = lines.next().unwrap_or("").split_whitespace();
    let method = request.next().unwrap_or("");
    let path = request.next().unwrap_or("");
    if !matches!(method, "GET" | "HEAD") {
        return error(
            &mut socket,
            "405 Method Not Allowed",
            "Allow: GET, HEAD\r\n",
        )
        .await;
    }
    // No filesystem paths are accepted over HTTP. Opaque per-launch routes
    // can only refer to files approved through the app command above.
    let source = endpoint
        .sources
        .lock()
        .ok()
        .and_then(|sources| sources.get(path).cloned());
    let Some(source) = source else {
        return error(&mut socket, "404 Not Found", "").await;
    };
    let mut requested = None;
    for line in lines.take_while(|line| !line.is_empty()) {
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("range") {
                if requested.is_some() {
                    return error(&mut socket, "400 Bad Request", "").await;
                }
                requested = Some(value.trim());
            }
        }
    }
    // Recheck current permissions and canonical identity before opening;
    // replacing a registered path with an outside symlink must not bypass scope.
    let Ok(canonical) = tokio::fs::canonicalize(&source.path).await else {
        return error(&mut socket, "404 Not Found", "").await;
    };
    if canonical != source.path
        || source
            .scope
            .as_ref()
            .is_some_and(|scope| !scope.is_allowed(&source.path))
    {
        return error(&mut socket, "403 Forbidden", "").await;
    }
    let Ok(mut file) = tokio::fs::File::open(&source.path).await else {
        return error(&mut socket, "404 Not Found", "").await;
    };
    let length = file.metadata().await?.len();
    let selected = match range(requested, length) {
        Ok(r) => r,
        Err(()) => {
            return error(
                &mut socket,
                "416 Range Not Satisfiable",
                &format!("Content-Range: bytes */{length}\r\n"),
            )
            .await
        }
    };
    let (status, start, mut remaining, range_header) = match selected {
        Some(r) => (
            "206 Partial Content",
            r.start,
            r.end - r.start + 1,
            format!("Content-Range: bytes {}-{}/{length}\r\n", r.start, r.end),
        ),
        None => ("200 OK", 0, length, String::new()),
    };
    write(&mut socket,format!("HTTP/1.1 {status}\r\nContent-Type: {}\r\nContent-Length: {remaining}\r\n{range_header}Accept-Ranges: bytes\r\nAccess-Control-Allow-Origin: tauri://localhost\r\nCache-Control: private, no-store\r\nConnection: close\r\n\r\n",source.mime).as_bytes()).await?;
    if method == "HEAD" {
        return Ok(());
    }
    file.seek(std::io::SeekFrom::Start(start)).await?;
    let mut buffer = vec![0; BUFFER_BYTES];
    while remaining > 0 {
        let wanted = remaining.min(BUFFER_BYTES as u64) as usize;
        let count = file.read(&mut buffer[..wanted]).await?;
        if count == 0 {
            break;
        }
        write(&mut socket, &buffer[..count]).await?;
        remaining -= count as u64;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_ranges_are_never_truncated_to_asset_protocol_chunk_size() {
        assert_eq!(
            range(Some("bytes=1024-3145727"), 6_000_000),
            Ok(Some(ByteRange {
                start: 1024,
                end: 3145727
            }))
        );
        assert_eq!(
            range(Some("bytes=0-"), 6_000_000),
            Ok(Some(ByteRange {
                start: 0,
                end: 5_999_999
            }))
        );
        assert_eq!(
            range(Some("bytes=-100"), 900),
            Ok(Some(ByteRange {
                start: 800,
                end: 899
            }))
        );
        assert_eq!(
            range(Some("bytes=899-999"), 900),
            Ok(Some(ByteRange {
                start: 899,
                end: 899
            }))
        );
        assert_eq!(range(None, 0), Ok(None));
        for v in [
            "bytes=0-",
            "bytes=-0",
            "bytes=900-",
            "bytes=9-2",
            "bytes=0-1,4-5",
            "bytes=x-2",
        ] {
            assert!(
                range(Some(v), if v == "bytes=0-" { 0 } else { 900 }).is_err(),
                "{v}"
            );
        }
    }
    async fn request(endpoint: &Endpoint, message: &str) -> Vec<u8> {
        let mut stream = TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, endpoint.port))
            .await
            .unwrap();
        stream.write_all(message.as_bytes()).await.unwrap();
        let mut bytes = Vec::new();
        stream.read_to_end(&mut bytes).await.unwrap();
        bytes
    }
    #[tokio::test]
    async fn actual_http_stream_preserves_large_ranges_suffix_head_and_missing_files() {
        let dir = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("nanomusic-stream-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("sample.mp4");
        let bytes: Vec<u8> = (0..3_200_000).map(|i| (i % 251) as u8).collect();
        std::fs::write(&path, &bytes).unwrap();
        let endpoint = Endpoint::start().await.unwrap();
        let url = endpoint.register(path.clone(), "video/mp4", None).unwrap();
        let route = url.split_once(&format!(":{}", endpoint.port)).unwrap().1;
        let response = request(
            &endpoint,
            &format!("GET {route} HTTP/1.1\r\nRange: bytes=64-3145727\r\n\r\n"),
        )
        .await;
        let split = response.windows(4).position(|v| v == b"\r\n\r\n").unwrap() + 4;
        let header = std::str::from_utf8(&response[..split]).unwrap();
        assert!(header.starts_with("HTTP/1.1 206"));
        assert!(header.contains("Content-Length: 3145664"));
        assert_eq!(&response[split..], &bytes[64..3145728]);
        let response = request(
            &endpoint,
            &format!("GET {route} HTTP/1.1\r\nRange: bytes=-10\r\n\r\n"),
        )
        .await;
        assert!(response.ends_with(&bytes[bytes.len() - 10..]));
        let response = request(&endpoint, &format!("HEAD {route} HTTP/1.1\r\n\r\n")).await;
        assert!(response.ends_with(b"\r\n\r\n"));
        assert!(String::from_utf8(response)
            .unwrap()
            .contains("Content-Length: 3200000"));
        let response = request(&endpoint, "GET /unknown HTTP/1.1\r\n\r\n").await;
        assert!(response.starts_with(b"HTTP/1.1 404"));
        let response = request(
            &endpoint,
            &format!("GET {route} HTTP/1.1\r\nRange: bytes=9999999-\r\n\r\n"),
        )
        .await;
        assert!(response.starts_with(b"HTTP/1.1 416"));
        // A substituted outside symlink must never serve its bytes.
        std::fs::remove_file(&path).unwrap();
        let outside = dir.join("outside.mp4");
        std::fs::write(&outside, b"outside").unwrap();
        std::os::unix::fs::symlink(&outside, &path).unwrap();
        let response = request(&endpoint, &format!("GET {route} HTTP/1.1\r\n\r\n")).await;
        assert!(response.starts_with(b"HTTP/1.1 403"));
        std::fs::remove_file(&path).unwrap();
        std::fs::remove_file(outside).unwrap();
        let response = request(&endpoint, &format!("GET {route} HTTP/1.1\r\n\r\n")).await;
        assert!(response.starts_with(b"HTTP/1.1 404"));
        std::fs::remove_dir(dir).unwrap();
    }
}
