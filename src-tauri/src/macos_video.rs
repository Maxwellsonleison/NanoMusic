//! Mac-only WKWebView video compatibility.
//! Stale AVC dimensions receive a lossless header repair. Verified high-resolution
//! AMF, level-6 and verified unlabelled 4K High/5.2 streams use an AVFoundation
//! HEVC cache copy; source files stay read-only.
use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    process::{Child, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, Weak,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager};
static PREPARATION: Mutex<()> = Mutex::new(());
const MAX_MOOV: u64 = 16 * 1024 * 1024;
#[derive(Default)]
struct CompatibilityPolicy {
    generation: u64,
    enabled: bool,
}
impl CompatibilityPolicy {
    fn configure(&mut self, enabled: bool) -> u64 {
        self.generation += 1;
        self.enabled = enabled;
        self.generation
    }
    fn cancel(&mut self, generation: u64) {
        if self.generation == generation {
            self.configure(false);
        }
    }
    fn allows(&self, generation: u64) -> bool {
        self.enabled && self.generation == generation
    }
}
static COMPATIBILITY_POLICY: Mutex<CompatibilityPolicy> = Mutex::new(CompatibilityPolicy {
    generation: 0,
    enabled: false,
});

#[tauri::command]
pub fn configure_macos_video_compatibility(enabled: bool) -> Result<u64, String> {
    Ok(COMPATIBILITY_POLICY
        .lock()
        .map_err(|e| e.to_string())?
        .configure(enabled))
}
#[tauri::command]
pub fn cancel_macos_video_compatibility(generation: u64) -> Result<(), String> {
    COMPATIBILITY_POLICY
        .lock()
        .map_err(|e| e.to_string())?
        .cancel(generation);
    Ok(())
}
fn compatibility_cancelled(generation: u64) -> bool {
    !COMPATIBILITY_POLICY
        .lock()
        .map(|policy| policy.allows(generation))
        .unwrap_or(false)
}

struct Bits {
    bytes: Vec<u8>,
    bit: usize,
}
impl Bits {
    fn read(&mut self, count: usize) -> Option<u32> {
        if count > 32 || self.bit.checked_add(count)? > self.bytes.len() * 8 {
            return None;
        }
        let mut value = 0;
        for _ in 0..count {
            value = (value << 1) | ((self.bytes[self.bit / 8] >> (7 - self.bit % 8)) & 1) as u32;
            self.bit += 1;
        }
        Some(value)
    }
    fn ue(&mut self) -> Option<u32> {
        let mut zeros = 0;
        while self.read(1)? == 0 {
            zeros += 1;
            if zeros > 30 {
                return None;
            }
        }
        Some((1 << zeros) - 1 + self.read(zeros)?)
    }
    fn se(&mut self) -> Option<i32> {
        let n = self.ue()?;
        Some(if n & 1 == 1 {
            ((n + 1) / 2) as i32
        } else {
            -(n as i32 / 2)
        })
    }
}
fn sps_dimensions(nal: &[u8]) -> Option<(u16, u16)> {
    if nal.first()? & 31 != 7 {
        return None;
    }
    let mut rbsp = Vec::new();
    let mut zeros = 0;
    for &byte in &nal[1..] {
        if zeros == 2 && byte == 3 {
            zeros = 0;
            continue;
        }
        rbsp.push(byte);
        zeros = if byte == 0 { zeros + 1 } else { 0 };
    }
    let mut b = Bits {
        bytes: rbsp,
        bit: 0,
    };
    let profile = b.read(8)?;
    b.read(16)?;
    b.ue()?;
    let mut chroma = 1;
    let mut separate_plane = false;
    if [
        100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135, 144,
    ]
    .contains(&profile)
    {
        chroma = b.ue()?;
        if chroma > 3 {
            return None;
        }
        if chroma == 3 {
            separate_plane = b.read(1)? == 1;
        }
        if b.ue()? > 6 || b.ue()? > 6 {
            return None;
        }
        b.read(1)?;
        if b.read(1)? == 1 {
            for i in 0..if chroma == 3 { 12 } else { 8 } {
                if b.read(1)? == 1 {
                    let (mut last, mut next) = (8, 8);
                    for _ in 0..if i < 6 { 16 } else { 64 } {
                        if next != 0 {
                            next = (last + b.se()?).rem_euclid(256);
                        }
                        if next != 0 {
                            last = next;
                        }
                    }
                }
            }
        }
    }
    if b.ue()? > 12 {
        return None;
    }
    match b.ue()? {
        0 => {
            if b.ue()? > 12 {
                return None;
            }
        }
        1 => {
            b.read(1)?;
            b.se()?;
            b.se()?;
            let count = b.ue()?;
            if count > 256 {
                return None;
            }
            for _ in 0..count {
                b.se()?;
            }
        }
        2 => {}
        _ => return None,
    }
    b.ue()?;
    b.read(1)?;
    let columns = b.ue()?.checked_add(1)?;
    let rows = b.ue()?.checked_add(1)?;
    if columns > 1024 || rows > 1024 {
        return None;
    }
    let frame_only = b.read(1)?;
    if frame_only == 0 {
        b.read(1)?;
    }
    b.read(1)?;
    let mut crop = [0u32; 4];
    if b.read(1)? == 1 {
        for value in &mut crop {
            *value = b.ue()?;
        }
    }
    if separate_plane {
        chroma = 0;
    }
    let crop_x = if chroma == 1 || chroma == 2 { 2 } else { 1 };
    let crop_y = (if chroma == 1 { 2 } else { 1 }) * (2 - frame_only);
    let width = (columns * 16).checked_sub(crop[0].checked_add(crop[1])?.checked_mul(crop_x)?)?;
    let height = (rows * 16 * (2 - frame_only))
        .checked_sub(crop[2].checked_add(crop[3])?.checked_mul(crop_y)?)?;
    if width == 0 || height == 0 {
        return None;
    }
    Some((u16::try_from(width).ok()?, u16::try_from(height).ok()?))
}
fn avcc_dimensions(bytes: &[u8]) -> Option<(u16, u16)> {
    if bytes.len() < 7 || bytes[0] != 1 {
        return None;
    }
    let count = bytes[5] & 31;
    if count == 0 {
        return None;
    }
    let mut cursor = 6;
    let mut dimensions = None;
    for _ in 0..count {
        let length = u16::from_be_bytes(bytes.get(cursor..cursor + 2)?.try_into().ok()?) as usize;
        cursor += 2;
        let current = sps_dimensions(bytes.get(cursor..cursor.checked_add(length)?)?)?;
        cursor += length;
        if dimensions.is_some_and(|previous| previous != current) {
            return None;
        }
        dimensions = Some(current);
    }
    dimensions
}
fn box_at(bytes: &[u8], start: usize, end: usize) -> Option<(usize, usize, [u8; 4])> {
    let size = u32::from_be_bytes(bytes.get(start..start + 4)?.try_into().ok()?);
    let kind = bytes.get(start + 4..start + 8)?.try_into().ok()?;
    let header = if size == 1 { 16 } else { 8 };
    let length = if size == 1 {
        usize::try_from(u64::from_be_bytes(
            bytes.get(start + 8..start + 16)?.try_into().ok()?,
        ))
        .ok()?
    } else if size == 0 {
        end.checked_sub(start)?
    } else {
        size as usize
    };
    if length < header || start.checked_add(length)? > end {
        return None;
    }
    Some((start + length, header, kind))
}
#[derive(Debug, PartialEq)]
struct Patch {
    offset: u64,
    size: (u16, u16),
}
#[derive(Default)]
struct Inspection {
    patches: Vec<Patch>,
    high_resolution_amf: bool,
    high_resolution_avc_level6: bool,
    unlabelled_4k_avc_high52: bool,
    hevc: bool,
}
impl Inspection {
    fn requires_compatibility(&self) -> bool {
        !self.patches.is_empty()
            || self.high_resolution_amf
            || self.high_resolution_avc_level6
            || self.unlabelled_4k_avc_high52
    }
}
fn sample_entry_patches(
    bytes: &[u8],
    start: usize,
    end: usize,
    base: u64,
    depth: usize,
    inspection: &mut Inspection,
) -> Option<()> {
    if depth > 8 {
        return None;
    }
    let mut cursor = start;
    while cursor < end {
        let (next, header, kind) = box_at(bytes, cursor, end)?;
        match &kind {
            b"moov" | b"trak" | b"mdia" | b"minf" | b"stbl" => {
                sample_entry_patches(bytes, cursor + header, next, base, depth + 1, inspection)?
            }
            b"stsd" => {
                let mut entry = cursor + header + 8;
                let count =
                    u32::from_be_bytes(bytes.get(cursor + header + 4..entry)?.try_into().ok()?);
                if count > 256 {
                    return None;
                }
                for _ in 0..count {
                    let (entry_end, entry_header, entry_kind) = box_at(bytes, entry, next)?;
                    if matches!(&entry_kind, b"avc1" | b"hvc1" | b"hev1")
                        && entry_header == 8
                        && entry_end >= entry + 86
                    {
                        let declared = (
                            u16::from_be_bytes(bytes[entry + 32..entry + 34].try_into().ok()?),
                            u16::from_be_bytes(bytes[entry + 34..entry + 36].try_into().ok()?),
                        );
                        let mut child = entry + 86;
                        while child < entry_end {
                            // AVFoundation QuickTime visual entries can end
                            // with a short zero alignment pad after `colr`.
                            if entry_end - child < 8
                                && bytes[child..entry_end].iter().all(|byte| *byte == 0)
                            {
                                break;
                            }
                            let (child_end, child_header, child_kind) =
                                box_at(bytes, child, entry_end)?;
                            if &entry_kind == b"avc1" && &child_kind == b"avcC" {
                                if let Some(size) =
                                    avcc_dimensions(&bytes[child + child_header..child_end])
                                {
                                    let name_length = usize::from(bytes[entry + 50]).min(31);
                                    let encoder = &bytes[entry + 51..entry + 51 + name_length];
                                    // A supplied 4K AMD AVC stream decodes intact in
                                    // AVFoundation but corrupts its bottom half in
                                    // WKWebView. Normalize
                                    // this stream profile, never a scene identifier.
                                    inspection.high_resolution_amf |= size.0 > 1920
                                        && size.1 > 1080
                                        && encoder.windows(8).any(|name| name == b"h264_amf");
                                    let config = &bytes[child + child_header..child_end];
                                    // AVC level 6 4K exports can report HAVE_ENOUGH_DATA
                                    // in WKWebView yet yield transparent frames (including
                                    // canvas readback). AVFoundation decodes the same stream.
                                    inspection.high_resolution_avc_level6 |= size.0 > 1920
                                        && size.1 > 1080
                                        && config.get(3).is_some_and(|level| *level >= 60);
                                    // A supplied unlabelled 4K/60 High/5.2 stream
                                    // has correct SPS/container dimensions and clean
                                    // AVFoundation frames, but WKWebView corrupts its
                                    // bottom portion. The missing compressor label
                                    // bypassed the AMF workaround. Normalize this
                                    // verified profile in the Mac cache, not all AVC.
                                    inspection.unlabelled_4k_avc_high52 |= size.0 >= 3840
                                        && size.1 >= 2160
                                        && encoder.is_empty()
                                        && config.get(1) == Some(&100)
                                        && config.get(3) == Some(&52);
                                    if size != declared {
                                        inspection.patches.push(Patch {
                                            offset: base + entry as u64 + 32,
                                            size,
                                        });
                                    }
                                }
                            }
                            if matches!(&entry_kind, b"hvc1" | b"hev1") && &child_kind == b"hvcC" {
                                let config = &bytes[child + child_header..child_end];
                                inspection.hevc |= config.len() >= 23
                                    && config[0] == 1
                                    && declared.0 > 0
                                    && declared.1 > 0;
                            }
                            child = child_end;
                        }
                    }
                    entry = entry_end;
                }
                if entry != next {
                    return None;
                }
            }
            _ => {}
        }
        cursor = next;
    }
    Some(())
}
fn inspect_media(source: &Path) -> std::io::Result<Inspection> {
    let mut file = File::open(source)?;
    let length = file.metadata()?.len();
    let mut cursor = 0;
    let mut inspection = Inspection::default();
    let mut boxes = 0;
    while cursor + 8 <= length {
        boxes += 1;
        if boxes > 10000 {
            return Ok(Inspection::default());
        }
        file.seek(SeekFrom::Start(cursor))?;
        let mut header = [0u8; 8];
        file.read_exact(&mut header)?;
        let n = u32::from_be_bytes(header[..4].try_into().unwrap());
        if cursor == 0 && &header[4..] != b"ftyp" {
            return Ok(Inspection::default());
        }
        let header_size = if n == 1 { 16 } else { 8 };
        let size = if n == 1 {
            let mut wide = [0; 8];
            file.read_exact(&mut wide)?;
            u64::from_be_bytes(wide)
        } else if n == 0 {
            length - cursor
        } else {
            n as u64
        };
        if size < header_size || size > length - cursor {
            return Ok(Inspection::default());
        }
        if &header[4..] == b"moov" {
            if size > MAX_MOOV {
                return Ok(Inspection::default());
            }
            let mut bytes = vec![0; size as usize];
            file.seek(SeekFrom::Start(cursor))?;
            file.read_exact(&mut bytes)?;
            if sample_entry_patches(
                &bytes,
                header_size as usize,
                bytes.len(),
                cursor,
                0,
                &mut inspection,
            )
            .is_none()
            {
                return Ok(Inspection::default());
            }
        }
        cursor += size;
    }
    if cursor != length {
        return Ok(Inspection::default());
    }
    Ok(inspection)
}
fn inspect_patches(source: &Path) -> std::io::Result<Vec<Patch>> {
    Ok(inspect_media(source)?.patches)
}
fn hash_file(path: &Path) -> std::io::Result<blake3::Hash> {
    let mut file = File::open(path)?;
    let mut hash = blake3::Hasher::new();
    let mut buf = [0u8; 65536];
    loop {
        let count = file.read(&mut buf)?;
        if count == 0 {
            break;
        }
        hash.update(&buf[..count]);
    }
    Ok(hash.finalize())
}
fn prepare_copy(source: &Path, cache: &Path) -> Result<PathBuf, String> {
    let patches = inspect_patches(source).map_err(|e| e.to_string())?;
    if patches.is_empty() {
        return Ok(source.into());
    }
    let _guard = PREPARATION.lock().map_err(|e| e.to_string())?;
    let fingerprint = hash_file(source).map_err(|e| e.to_string())?;
    fs::create_dir_all(cache).map_err(|e| e.to_string())?;
    let destination = cache.join(format!("avc-size-v1-{}.mp4", fingerprint.to_hex()));
    if destination.is_file()
        && fs::metadata(&destination).map_err(|e| e.to_string())?.len()
            == fs::metadata(source).map_err(|e| e.to_string())?.len()
        && inspect_patches(&destination)
            .map_err(|e| e.to_string())?
            .is_empty()
    {
        return Ok(destination);
    }
    let temporary = destination.with_extension("part.mp4");
    let result = (|| {
        fs::copy(source, &temporary).map_err(|e| e.to_string())?;
        if hash_file(&temporary).map_err(|e| e.to_string())? != fingerprint {
            return Err("Video changed during preparation".into());
        }
        let mut file = fs::OpenOptions::new()
            .write(true)
            .open(&temporary)
            .map_err(|e| e.to_string())?;
        for patch in patches {
            file.seek(SeekFrom::Start(patch.offset))
                .map_err(|e| e.to_string())?;
            file.write_all(&patch.size.0.to_be_bytes())
                .map_err(|e| e.to_string())?;
            file.write_all(&patch.size.1.to_be_bytes())
                .map_err(|e| e.to_string())?;
        }
        file.sync_all().map_err(|e| e.to_string())?;
        fs::rename(&temporary, &destination).map_err(|e| e.to_string())?;
        Ok(destination)
    })();
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}
struct ActiveConverter {
    child: Weak<Mutex<Child>>,
    temporary: Option<PathBuf>,
}
static ACTIVE_CONVERTERS: Mutex<Vec<ActiveConverter>> = Mutex::new(Vec::new());
static PREPARATION_SHUTDOWN: AtomicBool = AtomicBool::new(false);
fn stop_converters(registry: &Mutex<Vec<ActiveConverter>>) {
    let active = registry
        .lock()
        .map(|entries| {
            entries
                .iter()
                .filter_map(|entry| {
                    entry
                        .child
                        .upgrade()
                        .map(|child| (child, entry.temporary.clone()))
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    for (child, temporary) in active {
        if let Ok(mut child) = child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(path) = temporary {
            let _ = fs::remove_file(path);
        }
    }
}
pub(crate) fn shutdown_video_preparation() {
    PREPARATION_SHUTDOWN.store(true, Ordering::SeqCst);
    if let Ok(mut policy) = COMPATIBILITY_POLICY.lock() {
        policy.configure(false);
    }
    stop_converters(&ACTIVE_CONVERTERS);
}
fn wait_for_registered_conversion(
    child: Arc<Mutex<Child>>,
    cancelled: &dyn Fn() -> bool,
) -> Result<(), String> {
    loop {
        let mut child_guard = child.lock().map_err(|e| e.to_string())?;
        if cancelled() || PREPARATION_SHUTDOWN.load(Ordering::SeqCst) {
            let _ = child_guard.kill();
            let _ = child_guard.wait();
            return Err("Video preparation cancelled".into());
        }
        match child_guard.try_wait() {
            Ok(Some(status)) => {
                return if status.success() {
                    Ok(())
                } else {
                    Err(format!("macOS video conversion failed ({status})"))
                }
            }
            Ok(None) => {
                drop(child_guard);
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(error) => {
                let _ = child_guard.kill();
                let _ = child_guard.wait();
                return Err(error.to_string());
            }
        }
    }
}
#[cfg(test)]
fn wait_for_video_conversion(
    child: Child,
    cancelled: &dyn Fn() -> bool,
    temporary: Option<&Path>,
) -> Result<(), String> {
    let child = Arc::new(Mutex::new(child));
    if let Ok(mut entries) = ACTIVE_CONVERTERS.lock() {
        entries.push(ActiveConverter {
            child: Arc::downgrade(&child),
            temporary: temporary.map(Path::to_path_buf),
        });
    }
    wait_for_registered_conversion(child, cancelled)
}
fn prepare_wkwebview_copy(source: &Path, cache: &Path) -> Result<PathBuf, String> {
    prepare_wkwebview_copy_cancellable(source, cache, &|| false)
}
fn prepare_wkwebview_copy_cancellable(
    source: &Path,
    cache: &Path,
    cancelled: &dyn Fn() -> bool,
) -> Result<PathBuf, String> {
    if cancelled() {
        return Err("Video preparation cancelled".into());
    }

    let inspection = inspect_media(source).map_err(|e| e.to_string())?;
    if !inspection.high_resolution_amf
        && !inspection.high_resolution_avc_level6
        && !inspection.unlabelled_4k_avc_high52
    {
        return prepare_copy(source, cache);
    }
    let _guard = loop {
        if cancelled() {
            return Err("Video preparation cancelled".into());
        }
        match PREPARATION.try_lock() {
            Ok(guard) => break guard,
            Err(std::sync::TryLockError::WouldBlock) => {
                std::thread::sleep(Duration::from_millis(50))
            }
            Err(error) => return Err(error.to_string()),
        }
    };
    let fingerprint = hash_file(source).map_err(|e| e.to_string())?;
    if cancelled() {
        return Err("Video preparation cancelled".into());
    }
    fs::create_dir_all(cache).map_err(|e| e.to_string())?;
    let destination = cache.join(format!("wk-hevc-v1-{}.mov", fingerprint.to_hex()));
    if destination.is_file() && inspect_media(&destination).map_err(|e| e.to_string())?.hevc {
        return Ok(destination);
    }
    let temporary = destination.with_extension("part.mov");
    let result = (|| {
        // Register creation under the same lock used by shutdown, so an exit
        // cannot pass between spawning the converter and tracking its process.
        let mut entries = ACTIVE_CONVERTERS.lock().map_err(|e| e.to_string())?;
        if cancelled() || PREPARATION_SHUTDOWN.load(Ordering::SeqCst) {
            return Err("Video preparation cancelled".into());
        }
        let child = Arc::new(Mutex::new(
            std::process::Command::new("/usr/bin/avconvert")
                .args(["--source"])
                .arg(source)
                .args(["--preset", "PresetHEVCHighestQuality", "--output"])
                .arg(&temporary)
                .arg("--replace")
                .stdout(Stdio::null())
                .stderr(Stdio::inherit())
                .spawn()
                .map_err(|e| e.to_string())?,
        ));
        entries.retain(|entry| entry.child.strong_count() > 0);
        entries.push(ActiveConverter {
            child: Arc::downgrade(&child),
            temporary: Some(temporary.clone()),
        });
        drop(entries);
        wait_for_registered_conversion(child.clone(), cancelled)?;
        if cancelled() {
            return Err("Video preparation cancelled".into());
        }
        if hash_file(source).map_err(|e| e.to_string())? != fingerprint {
            return Err("Video changed during preparation".into());
        }
        if !inspect_media(&temporary).map_err(|e| e.to_string())?.hevc {
            return Err("macOS video conversion produced an incomplete HEVC container".into());
        }
        if cancelled() || PREPARATION_SHUTDOWN.load(Ordering::SeqCst) {
            return Err("Video preparation cancelled".into());
        }
        fs::rename(&temporary, &destination).map_err(|e| e.to_string())?;
        Ok(destination)
    })();
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}
fn visual_video_source(connection: &rusqlite::Connection, id: &str) -> Result<PathBuf, String> {
    let (project, entry): (String, String) = connection.query_row(
        "SELECT project_directory,entry_file FROM visual_resources WHERE id=?1 AND kind='video'",
        rusqlite::params![id], |row| Ok((row.get(0)?, row.get(1)?))).map_err(|e| e.to_string())?;
    let project = fs::canonicalize(project).map_err(|e| e.to_string())?;
    let source = project
        .join(entry)
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if !source.starts_with(&project) || !source.is_file() {
        return Err("Video outside its project".into());
    }
    Ok(source)
}
fn is_avc_container(source: &Path) -> bool {
    source
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("mp4") || ext.eq_ignore_ascii_case("m4v"))
}
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoInspection {
    id: String,
    status: String,
    error: Option<String>,
}
#[tauri::command]
pub async fn inspect_macos_visual_videos(
    app: AppHandle,
    resource_ids: Vec<String>,
) -> Result<Vec<VideoInspection>, String> {
    if resource_ids.len() > 4096 {
        return Err("Too many video resources".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let connection = crate::library::database(&app)?;
        Ok(resource_ids
            .into_iter()
            .map(|id| {
                let result = visual_video_source(&connection, &id).and_then(|source| {
                    if !is_avc_container(&source) {
                        return Ok(false);
                    }
                    inspect_media(&source)
                        .map(|i| i.requires_compatibility())
                        .map_err(|e| e.to_string())
                });
                match result {
                    Ok(risk) => VideoInspection {
                        id,
                        status: if risk { "compatibility" } else { "direct" }.into(),
                        error: None,
                    },
                    Err(error) => VideoInspection {
                        id,
                        status: "failed".into(),
                        error: Some(error),
                    },
                }
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// App-owned extracted TEX videos share the verified WKWebView profiles.
pub(crate) fn prepare_embedded_scene_video(source: &Path, cache: &Path) -> Result<PathBuf, String> {
    prepare_wkwebview_copy(source, cache)
}

#[tauri::command]
pub async fn prepare_macos_visual_video(
    app: AppHandle,
    resource_id: String,
    compatibility_generation: Option<u64>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let connection = crate::library::database(&app)?;
        let source = visual_video_source(&connection, &resource_id)?;
        let destination = if is_avc_container(&source) {
            let inspection = inspect_media(&source).map_err(|e| e.to_string())?;
            if inspection.requires_compatibility() {
                let generation = compatibility_generation.ok_or(
                    "Mac video compatibility is disabled or preparation was not requested",
                )?;
                if compatibility_cancelled(generation) {
                    return Err("Video preparation cancelled or disabled".into());
                }
                let cache = app
                    .path()
                    .app_cache_dir()
                    .map_err(|e| e.to_string())?
                    .join("wallpaper-video");
                let path = prepare_wkwebview_copy_cancellable(&source, &cache, &|| {
                    compatibility_cancelled(generation)
                })?;
                if compatibility_cancelled(generation) {
                    return Err("Video preparation cancelled or disabled".into());
                }
                path
            } else {
                source
            }
        } else {
            source
        };
        app.asset_protocol_scope()
            .allow_file(&destination)
            .map_err(|e| e.to_string())?;
        Ok(destination.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    // Main-profile 1920x1080 SPS: 68 macroblock rows with eight cropped lines.
    const SPS: &[u8] = &[
        0x67, 0x4d, 0x40, 0x29, 0x95, 0xa0, 0x1e, 0x00, 0x89, 0xf9, 0x70, 0x11, 0x00, 0x00, 0x03,
        0x03, 0xe9, 0x00, 0x00, 0xea, 0x60, 0x0f, 0x1c, 0x2a, 0xa0,
    ];
    fn atom(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut b = ((body.len() + 8) as u32).to_be_bytes().to_vec();
        b.extend(kind);
        b.extend(body);
        b
    }
    fn movie(size: (u16, u16)) -> Vec<u8> {
        movie_with_sps(size, SPS)
    }
    fn movie_with_sps(size: (u16, u16), sps: &[u8]) -> Vec<u8> {
        let mut config = vec![1, 0x4d, 0x40, 0x29, 0xff, 0xe1];
        config.extend((sps.len() as u16).to_be_bytes());
        config.extend(sps);
        config.push(0);
        let mut entry = vec![0u8; 78];
        entry[24..26].copy_from_slice(&size.0.to_be_bytes());
        entry[26..28].copy_from_slice(&size.1.to_be_bytes());
        entry.extend(atom(b"avcC", &config));
        let mut stsd = vec![0, 0, 0, 0, 0, 0, 0, 1];
        stsd.extend(atom(b"avc1", &entry));
        let mut b = atom(b"ftyp", b"isom\0\0\0\0");
        b.extend(atom(b"mdat", b"unchanged compressed samples"));
        b.extend(atom(
            b"moov",
            &atom(
                b"trak",
                &atom(
                    b"mdia",
                    &atom(b"minf", &atom(b"stbl", &atom(b"stsd", &stsd))),
                ),
            ),
        ));
        b
    }
    #[test]
    fn compatibility_policy_defaults_off_and_stale_cancel_cannot_disable_a_new_queue() {
        let mut policy = CompatibilityPolicy::default();
        assert!(!policy.allows(0));
        let first = policy.configure(true);
        assert!(policy.allows(first));
        let next = policy.configure(true);
        policy.cancel(first);
        assert!(policy.allows(next));
        assert!(!policy.allows(first));
        policy.cancel(next);
        assert!(!policy.allows(next));
        let off = policy.configure(false);
        assert!(!policy.allows(off));
    }
    #[test]
    fn cancellation_terminates_and_reaps_the_converter_process() {
        use std::{cell::Cell, time::Instant};
        let child = std::process::Command::new("/bin/sleep")
            .arg("30")
            .spawn()
            .unwrap();
        let calls = Cell::new(0);
        let start = Instant::now();
        let error = wait_for_video_conversion(
            child,
            &|| {
                calls.set(calls.get() + 1);
                calls.get() > 2
            },
            None,
        )
        .unwrap_err();
        assert!(error.contains("cancelled"));
        assert!(start.elapsed() < Duration::from_secs(5));
    }
    #[test]
    fn shutdown_reaps_registered_children_and_removes_unpublished_output() {
        let child = Arc::new(Mutex::new(
            std::process::Command::new("/bin/sleep")
                .arg("30")
                .spawn()
                .unwrap(),
        ));
        let path =
            std::env::temp_dir().join(format!("nanomusic-exit-{}.part.mov", std::process::id()));
        fs::write(&path, b"unfinished video").unwrap();
        let registry = Mutex::new(vec![ActiveConverter {
            child: Arc::downgrade(&child),
            temporary: Some(path.clone()),
        }]);
        stop_converters(&registry);
        assert!(child.lock().unwrap().try_wait().unwrap().is_some());
        assert!(!path.exists());
    }
    #[test]
    fn sps_uses_crop_and_rejects_truncation() {
        assert_eq!(sps_dimensions(SPS), Some((1920, 1080)));
        for i in 0..8 {
            assert_eq!(sps_dimensions(&SPS[..i]), None);
        }
        assert_eq!(avcc_dimensions(&[1, 0, 0, 0, 0, 0xe1, 0xff, 0xff]), None);
    }
    #[test]
    fn sample_entries_patch_only_mismatched_avc_dimensions() {
        for (size, count) in [((2560, 1440), 1), ((1920, 1080), 0)] {
            let b = movie(size);
            let mut inspection = Inspection::default();
            assert_eq!(
                sample_entry_patches(&b, 0, b.len(), 0, 0, &mut inspection),
                Some(())
            );
            let patches = inspection.patches;
            assert_eq!(patches.len(), count);
            if count == 1 {
                assert_eq!(patches[0].size, (1920, 1080));
                assert_eq!(
                    &b[patches[0].offset as usize..patches[0].offset as usize + 4],
                    &[10, 0, 5, 160]
                );
            }
        }
    }
    #[test]
    fn cache_copy_is_lossless_except_for_four_header_bytes_and_source_stays_immutable() {
        let root = std::env::temp_dir().join(format!("nanomusic-avc-test-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let source = root.join("source.mp4");
        let bytes = movie((2560, 1440));
        fs::write(&source, &bytes).unwrap();
        let result = prepare_copy(&source, &root.join("cache")).unwrap();
        assert_ne!(result, source);
        assert_eq!(fs::read(&source).unwrap(), bytes);
        let repaired = fs::read(&result).unwrap();
        assert_eq!(
            bytes.iter().zip(&repaired).filter(|(a, b)| a != b).count(),
            4
        );
        assert!(inspect_patches(&result).unwrap().is_empty());
        assert_eq!(prepare_copy(&source, &root.join("cache")).unwrap(), result);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn non_mp4_and_truncated_boxes_are_not_rewritten() {
        for b in [b"not a movie".as_slice(), &movie((2560, 1440))[..50]] {
            let mut inspection = Inspection::default();
            assert!(sample_entry_patches(b, 0, b.len(), 0, 0, &mut inspection).is_none());
        }
    }
    #[test]
    fn amf_workaround_requires_verified_high_resolution_sps_and_encoder() {
        let sps = [
            0x67, 0x64, 0x00, 0x34, 0xac, 0x2c, 0xa5, 0x00, 0xf0, 0x01, 0x0f, 0xb0, 0x16, 0xa0,
            0x40, 0x40, 0x28, 0x00, 0x00, 0x1f, 0x40, 0x00, 0x0e, 0xa6, 0x07, 0x00, 0x00, 0x03,
            0x00, 0x0e, 0x4e, 0x1c, 0x00, 0x00, 0x03, 0x01, 0xc9, 0xc3, 0x81, 0x77, 0x97, 0x05,
        ];
        assert_eq!(sps_dimensions(&sps), Some((3840, 2160)));
        for (nal, encoder, expected) in [
            (sps.as_slice(), b"Lavc60.6.100 h264_amf".as_slice(), true),
            (SPS, b"h264_amf".as_slice(), false),
            (sps.as_slice(), b"other AVC encoder".as_slice(), false),
        ] {
            let mut bytes = movie_with_sps((3840, 2160), nal);
            let start = bytes.windows(4).position(|b| b == b"avc1").unwrap() - 4;
            bytes[start + 50] = encoder.len() as u8;
            bytes[start + 51..start + 51 + encoder.len()].copy_from_slice(encoder);
            let mut inspection = Inspection::default();
            sample_entry_patches(&bytes, 0, bytes.len(), 0, 0, &mut inspection).unwrap();
            assert_eq!(inspection.high_resolution_amf, expected);
            assert!(!inspection.hevc);
        }
    }
    #[test]
    fn level6_workaround_uses_verified_sps_size_and_avcc_level() {
        let sps = [
            0x67, 0x64, 0x00, 0x34, 0xac, 0x2c, 0xa5, 0x00, 0xf0, 0x01, 0x0f, 0xb0, 0x16, 0xa0,
            0x40, 0x40, 0x28, 0x00, 0x00, 0x1f, 0x40, 0x00, 0x0e, 0xa6, 0x07, 0x00, 0x00, 0x03,
            0x00, 0x0e, 0x4e, 0x1c, 0x00, 0x00, 0x03, 0x01, 0xc9, 0xc3, 0x81, 0x77, 0x97, 0x05,
        ];
        for (nal, level, expected) in [
            (sps.as_slice(), 60, true),
            (sps.as_slice(), 59, false),
            (SPS, 60, false),
        ] {
            let mut bytes = movie_with_sps((3840, 2160), nal);
            let config = bytes.windows(4).position(|b| b == b"avcC").unwrap() + 4;
            bytes[config + 3] = level;
            let mut inspection = Inspection::default();
            sample_entry_patches(&bytes, 0, bytes.len(), 0, 0, &mut inspection).unwrap();
            assert_eq!(inspection.high_resolution_avc_level6, expected);
            assert!(!inspection.high_resolution_amf);
        }
    }
    #[test]
    fn unlabelled_4k_high52_workaround_requires_the_verified_profile() {
        // SPS from the reported 3840x2160 asset; no source samples included.
        let sps = [
            0x67, 0x64, 0x00, 0x34, 0xac, 0x2b, 0x20, 0x07, 0x80, 0x08, 0x7d, 0x80, 0x88, 0x00,
            0x00, 0x1f, 0x40, 0x00, 0x0e, 0xa6, 0x07, 0x00, 0x00, 0x03, 0x00, 0x0e, 0x4e, 0x1c,
            0x00, 0x00, 0x03, 0x01, 0xc9, 0xc3, 0x81, 0x77, 0x97, 0x05,
        ];
        assert_eq!(sps_dimensions(&sps), Some((3840, 2160)));
        for (nal, profile, level, encoder, expected) in [
            (sps.as_slice(), 100, 52, b"".as_slice(), true),
            (sps.as_slice(), 100, 51, b"".as_slice(), false),
            (sps.as_slice(), 77, 52, b"".as_slice(), false),
            (sps.as_slice(), 100, 52, b"Lavc libx264".as_slice(), false),
            (SPS, 100, 52, b"".as_slice(), false),
        ] {
            let mut bytes = movie_with_sps((3840, 2160), nal);
            let entry = bytes.windows(4).position(|b| b == b"avc1").unwrap() - 4;
            bytes[entry + 50] = encoder.len() as u8;
            bytes[entry + 51..entry + 51 + encoder.len()].copy_from_slice(encoder);
            let config = bytes.windows(4).position(|b| b == b"avcC").unwrap() + 4;
            bytes[config + 1] = profile;
            bytes[config + 3] = level;
            let mut inspection = Inspection::default();
            sample_entry_patches(&bytes, 0, bytes.len(), 0, 0, &mut inspection).unwrap();
            assert_eq!(inspection.unlabelled_4k_avc_high52, expected);
        }
    }
    #[test]
    #[ignore = "requires the user's read-only unlabelled 4K AVC video"]
    fn real_unlabelled_4k_movie_copy() {
        let source =
            PathBuf::from(std::env::var_os("NANOMUSIC_VIDEO_FIXTURE").expect("fixture path"));
        let cache =
            PathBuf::from(std::env::var_os("NANOMUSIC_VIDEO_TEST_CACHE").expect("test cache"));
        let before = hash_file(&source).unwrap();
        let inspection = inspect_media(&source).unwrap();
        assert!(inspection.unlabelled_4k_avc_high52);
        assert!(inspection.patches.is_empty());
        assert!(!inspection.high_resolution_amf && !inspection.high_resolution_avc_level6);
        let result = prepare_wkwebview_copy(&source, &cache).unwrap();
        assert_ne!(result, source);
        assert!(inspect_media(&result).unwrap().hevc);
        assert_eq!(hash_file(&source).unwrap(), before);
        assert_eq!(prepare_wkwebview_copy(&source, &cache).unwrap(), result);
        println!("Normalized unlabelled 4K video: {}", result.display());
    }
    #[test]
    fn quicktime_hevc_alignment_padding_is_valid_but_truncation_is_not() {
        let mut config = vec![0; 23];
        config[0] = 1;
        let mut entry = vec![0; 78];
        entry[24..26].copy_from_slice(&3840u16.to_be_bytes());
        entry[26..28].copy_from_slice(&2160u16.to_be_bytes());
        entry.extend(atom(b"hvcC", &config));
        entry.extend([0; 4]);
        let mut stsd = vec![0, 0, 0, 0, 0, 0, 0, 1];
        stsd.extend(atom(b"hvc1", &entry));
        let good = atom(b"stsd", &stsd);
        let mut inspection = Inspection::default();
        sample_entry_patches(&good, 0, good.len(), 0, 0, &mut inspection).unwrap();
        assert!(inspection.hevc);
        let mut bad = good.clone();
        *bad.last_mut().unwrap() = 1;
        assert!(
            sample_entry_patches(&bad, 0, bad.len(), 0, 0, &mut Inspection::default()).is_none()
        );
        assert!(sample_entry_patches(
            &good[..good.len() - 1],
            0,
            good.len() - 1,
            0,
            0,
            &mut Inspection::default()
        )
        .is_none());
    }
    #[test]
    #[ignore = "requires the user's read-only high-resolution AMF video"]
    fn real_amf_movie_copy() {
        let source =
            PathBuf::from(std::env::var_os("NANOMUSIC_VIDEO_FIXTURE").expect("fixture path"));
        let cache =
            PathBuf::from(std::env::var_os("NANOMUSIC_VIDEO_TEST_CACHE").expect("test cache"));
        let before = hash_file(&source).unwrap();
        assert!(inspect_media(&source).unwrap().high_resolution_amf);
        let result = prepare_wkwebview_copy(&source, &cache).unwrap();
        assert_ne!(result, source);
        assert!(inspect_media(&result).unwrap().hevc);
        assert_eq!(hash_file(&source).unwrap(), before);
        assert_eq!(prepare_wkwebview_copy(&source, &cache).unwrap(), result);
        println!("Normalized AMF video: {}", result.display());
    }
    #[test]
    #[ignore = "requires the user's read-only video corpus"]
    fn real_movie_copy() {
        let source =
            PathBuf::from(std::env::var_os("NANOMUSIC_VIDEO_FIXTURE").expect("fixture path"));
        let cache =
            PathBuf::from(std::env::var_os("NANOMUSIC_VIDEO_TEST_CACHE").expect("test cache"));
        let before = hash_file(&source).unwrap();
        let patches = inspect_patches(&source).unwrap();
        assert_eq!(patches.len(), 1);
        assert_eq!(patches[0].size, (1920, 1080));
        let result = prepare_copy(&source, &cache).unwrap();
        assert_eq!(hash_file(&source).unwrap(), before);
        assert!(inspect_patches(&result).unwrap().is_empty());
        println!("Normalized video: {}", result.display());
    }
}
