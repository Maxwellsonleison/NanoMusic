//! Read-only theme inspection. No extraction into application storage and no installation commands.
use image::{ImageReader, Limits as ImageLimits};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File},
    io::{Cursor, Read},
    path::Path,
    sync::Arc,
};
use unicode_normalization::UnicodeNormalization;

#[derive(Debug, Serialize)]
pub struct ThemeFault {
    pub code: &'static str,
    pub field: String,
    pub message: String,
}
pub type Result<T> = std::result::Result<T, ThemeFault>;
pub fn fault(
    code: &'static str,
    field: impl Into<String>,
    message: impl Into<String>,
) -> ThemeFault {
    ThemeFault {
        code,
        field: field.into(),
        message: message.into(),
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub archive_bytes: u64,
    pub expanded_bytes: u64,
    pub file_count: usize,
    pub file_bytes: u64,
    pub json_bytes: u64,
    pub json_depth: usize,
    pub image_side: u32,
    pub inspection_decoded_bytes: u64,
    pub video_width: u32,
    pub video_height: u32,
    pub video_fps: f64,
    pub settings_bytes: usize,
    pub asset_chunk_bytes: usize,
    pub session_ttl_ms: u64,
    pub inflight_requests: usize,
}
pub fn limits() -> Limits {
    serde_json::from_str(include_str!(
        "../../../src/extensions/contracts/limits.json"
    ))
    .expect("checked-in limits")
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThemeFile {
    pub path: String,
    pub size: u64,
    pub mime: String,
    pub hash: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fps: Option<f64>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct PackageReport {
    pub digest: String,
    pub files: Vec<ThemeFile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin: Option<super::plugin::Manifest>,
}
pub struct InspectedPackage {
    pub report: PackageReport,
    pub(crate) content: BTreeMap<String, Arc<Vec<u8>>>,
}

pub(super) fn file_index_digest(files: &[ThemeFile]) -> blake3::Hash {
    let mut hash = blake3::Hasher::new();
    for file in files {
        hash.update(file.path.as_bytes());
        hash.update(&[0]);
        hash.update(file.hash.as_bytes());
        hash.update(&[0]);
    }
    hash.finalize()
}

pub fn safe_path(value: &str) -> Result<String> {
    if value.is_empty()
        || value.len() > 512
        || value.nfc().collect::<String>() != value
        || value
            .chars()
            .any(|c| c.is_control() || matches!(c, '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*'))
    {
        return Err(fault("INVALID_REFERENCE", value, "invalid portable path"));
    }
    for part in value.split('/') {
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (stem.len() == 4
                && (stem.starts_with("COM") || stem.starts_with("LPT"))
                && matches!(stem.as_bytes()[3], b'1'..=b'9'));
        if part.len() > 255
            || part.is_empty()
            || part == "."
            || part == ".."
            || part.ends_with('.')
            || part.ends_with(' ')
            || device
        {
            return Err(fault(
                "INVALID_REFERENCE",
                value,
                "path escapes package or is not portable",
            ));
        }
    }
    Ok(value.to_owned())
}
fn json_depth(value: &serde_json::Value, depth: usize, max: usize) -> bool {
    if depth > max {
        return false;
    }
    match value {
        serde_json::Value::Array(a) => a.iter().all(|v| json_depth(v, depth + 1, max)),
        serde_json::Value::Object(o) => o.iter().all(|(k, v)| {
            !matches!(k.as_str(), "__proto__" | "constructor" | "prototype")
                && json_depth(v, depth + 1, max)
        }),
        _ => true,
    }
}
fn read_bounded(mut reader: impl Read, maximum: u64, path: &str) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader
        .by_ref()
        .take(maximum + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| fault("INVALID_PACKAGE", path, "read or archive integrity failure"))?;
    if bytes.len() as u64 > maximum {
        return Err(fault("RESOURCE_LIMIT", path, "file byte limit"));
    }
    Ok(bytes)
}
fn boxes(bytes: &[u8]) -> Result<Vec<([u8; 4], &[u8])>> {
    let mut output = Vec::new();
    let mut offset = 0usize;
    while offset < bytes.len() {
        if bytes.len() - offset < 8 || output.len() >= 10000 {
            return Err(fault(
                "INVALID_PACKAGE",
                "video",
                "truncated or excessive MP4 boxes",
            ));
        }
        let n = u32::from_be_bytes(bytes[offset..offset + 4].try_into().unwrap()) as u64;
        let (size, head) = if n == 1 {
            if bytes.len() - offset < 16 {
                return Err(fault("INVALID_PACKAGE", "video", "truncated wide box"));
            }
            (
                u64::from_be_bytes(bytes[offset + 8..offset + 16].try_into().unwrap()),
                16,
            )
        } else if n == 0 {
            ((bytes.len() - offset) as u64, 8)
        } else {
            (n, 8)
        };
        if size < head as u64 || size > (bytes.len() - offset) as u64 {
            return Err(fault("INVALID_PACKAGE", "video", "invalid box size"));
        }
        output.push((
            bytes[offset + 4..offset + 8].try_into().unwrap(),
            &bytes[offset + head..offset + size as usize],
        ));
        offset += size as usize;
    }
    Ok(output)
}
fn child<'a>(bytes: &'a [u8], name: &[u8; 4]) -> Result<&'a [u8]> {
    boxes(bytes)?
        .into_iter()
        .find(|(kind, _)| kind == name)
        .map(|(_, v)| v)
        .ok_or_else(|| fault("INVALID_PACKAGE", "video", "required MP4 box missing"))
}
fn u32_at(bytes: &[u8], offset: usize) -> Result<u32> {
    bytes
        .get(offset..offset + 4)
        .map(|v| u32::from_be_bytes(v.try_into().unwrap()))
        .ok_or_else(|| fault("INVALID_PACKAGE", "video", "truncated metadata"))
}
fn inspect_mp4(bytes: &[u8]) -> Result<(u32, u32, f64)> {
    let top = boxes(bytes)?;
    if top.first().map(|(kind, _)| kind) != Some(b"ftyp")
        || !top
            .iter()
            .any(|(kind, data)| kind == b"mdat" && !data.is_empty())
    {
        return Err(fault("INVALID_PACKAGE", "video", "not a complete MP4"));
    }
    let moov = child(bytes, b"moov")?;
    let mut video = None;
    for (kind, track) in boxes(moov)? {
        if kind != *b"trak" {
            continue;
        }
        let mdia = child(track, b"mdia")?;
        let hdlr = child(mdia, b"hdlr")?;
        if hdlr.get(8..12) != Some(b"vide") {
            continue;
        }
        if video.is_some() {
            return Err(fault("RESOURCE_LIMIT", "video", "multiple video tracks"));
        }
        let tkhd = child(track, b"tkhd")?;
        if tkhd.len() < 8 {
            return Err(fault(
                "INVALID_PACKAGE",
                "video",
                "invalid track dimensions",
            ));
        }
        let width = u32_at(tkhd, tkhd.len() - 8)? >> 16;
        let height = u32_at(tkhd, tkhd.len() - 4)? >> 16;
        let stbl = child(child(mdia, b"minf")?, b"stbl")?;
        let stsd = child(stbl, b"stsd")?;
        if u32_at(stsd, 4)? != 1 {
            return Err(fault(
                "INVALID_PACKAGE",
                "video",
                "one AVC sample entry required",
            ));
        }
        let entries = boxes(
            stsd.get(8..)
                .ok_or_else(|| fault("INVALID_PACKAGE", "video", "missing sample entry"))?,
        )?;
        let (codec, data) = entries
            .first()
            .ok_or_else(|| fault("INVALID_PACKAGE", "video", "missing codec"))?;
        if codec != b"avc1" || data.len() < 78 || child(&data[78..], b"avcC")?.len() < 7 {
            return Err(fault(
                "INCOMPATIBLE",
                "video",
                "P2 accepts AVC avc1 MP4 only",
            ));
        }
        let sample_width = u16::from_be_bytes(data[24..26].try_into().unwrap()) as u32;
        let sample_height = u16::from_be_bytes(data[26..28].try_into().unwrap()) as u32;
        if sample_width != width || sample_height != height || width == 0 || height == 0 {
            return Err(fault(
                "INVALID_PACKAGE",
                "video",
                "inconsistent video dimensions",
            ));
        }
        let mdhd = child(mdia, b"mdhd")?;
        let scale = u32_at(mdhd, if mdhd.first() == Some(&1) { 20 } else { 12 })?;
        let stts = child(stbl, b"stts")?;
        let count = u32_at(stts, 4)? as usize;
        if count == 0 || count > 10000 || stts.len() != 8 + count * 8 || scale == 0 {
            return Err(fault("INVALID_PACKAGE", "video", "invalid sample timing"));
        }
        let mut minimum = u32::MAX;
        for index in 0..count {
            if u32_at(stts, 8 + index * 8)? == 0 {
                return Err(fault("INVALID_PACKAGE", "video", "empty sample run"));
            }
            minimum = minimum.min(u32_at(stts, 12 + index * 8)?);
        }
        if minimum == 0 {
            return Err(fault("INVALID_PACKAGE", "video", "zero sample delta"));
        }
        video = Some((width, height, scale as f64 / minimum as f64));
    }
    video.ok_or_else(|| fault("INVALID_PACKAGE", "video", "no supported video track"))
}
fn inspect_file(path: String, bytes: &[u8], decoded_bytes: &mut u64) -> Result<ThemeFile> {
    let l = limits();
    let extension = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let mut file = ThemeFile {
        path: path.clone(),
        size: bytes.len() as u64,
        mime: String::new(),
        hash: blake3::hash(bytes).to_hex().to_string(),
        text: None,
        width: None,
        height: None,
        fps: None,
    };
    match extension.as_str() {
        "json" | "txt" => {
            let max = if extension == "json" {
                l.json_bytes
            } else {
                65536
            };
            if bytes.len() as u64 > max {
                return Err(fault("RESOURCE_LIMIT", path, "text byte limit"));
            }
            let text = std::str::from_utf8(bytes)
                .map_err(|_| fault("INVALID_PACKAGE", &path, "text must be UTF-8"))?
                .to_owned();
            if extension == "json" {
                let v: serde_json::Value = serde_json::from_str(&text)
                    .map_err(|_| fault("INVALID_PACKAGE", &path, "invalid JSON"))?;
                if !json_depth(&v, 0, l.json_depth) {
                    return Err(fault("RESOURCE_LIMIT", path, "JSON depth or member limit"));
                }
            }
            file.mime = if extension == "json" {
                "application/json"
            } else {
                "text/plain"
            }
            .into();
            file.text = Some(text);
        }
        "png" | "jpg" | "jpeg" | "webp" => {
            let format = image::guess_format(bytes)
                .map_err(|_| fault("INVALID_PACKAGE", &path, "invalid image signature"))?;
            let matches = matches!(
                (extension.as_str(), format),
                ("png", image::ImageFormat::Png)
                    | ("jpg" | "jpeg", image::ImageFormat::Jpeg)
                    | ("webp", image::ImageFormat::WebP)
            );
            if !matches {
                return Err(fault(
                    "INVALID_PACKAGE",
                    path,
                    "image type differs from extension",
                ));
            }
            if format == image::ImageFormat::Png {
                let mut offset = 8usize;
                while offset + 12 <= bytes.len() {
                    let length =
                        u32::from_be_bytes(bytes[offset..offset + 4].try_into().unwrap()) as usize;
                    if bytes.get(offset + 4..offset + 8) == Some(b"acTL") {
                        return Err(fault(
                            "INCOMPATIBLE",
                            path,
                            "animated PNG is not a v1 image",
                        ));
                    }
                    offset = offset.saturating_add(length).saturating_add(12);
                }
            }
            if format == image::ImageFormat::WebP
                && bytes.get(12..16) == Some(b"VP8X")
                && bytes.get(20).is_some_and(|b| b & 2 != 0)
            {
                return Err(fault(
                    "INCOMPATIBLE",
                    path,
                    "animated WebP is not a v1 image",
                ));
            }
            let (width, height) = ImageReader::with_format(Cursor::new(bytes), format)
                .into_dimensions()
                .map_err(|_| fault("INVALID_PACKAGE", &path, "image metadata decode failed"))?;
            if width > l.image_side || height > l.image_side {
                return Err(fault(
                    "RESOURCE_LIMIT",
                    &path,
                    "image dimensions exceed limits",
                ));
            }
            let estimate = u64::from(width)
                .saturating_mul(u64::from(height))
                .saturating_mul(4);
            if estimate > l.inspection_decoded_bytes.saturating_sub(*decoded_bytes) {
                return Err(fault(
                    "RESOURCE_LIMIT",
                    &path,
                    "package image decode budget exceeded",
                ));
            }
            *decoded_bytes += estimate;
            let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
            let mut decode_limits = ImageLimits::default();
            decode_limits.max_image_width = Some(l.image_side);
            decode_limits.max_image_height = Some(l.image_side);
            decode_limits.max_alloc = Some(128 * 1024 * 1024);
            reader.limits(decode_limits);
            let image = reader.decode().map_err(|_| {
                fault(
                    "INVALID_PACKAGE",
                    &path,
                    "image decode failed or dimensions exceed limits",
                )
            })?;
            if image.width() == 0 || image.height() == 0 {
                return Err(fault("INVALID_PACKAGE", path, "empty image"));
            }
            file.width = Some(image.width());
            file.height = Some(image.height());
            file.mime = match format {
                image::ImageFormat::Png => "image/png",
                image::ImageFormat::Jpeg => "image/jpeg",
                _ => "image/webp",
            }
            .into();
        }
        "mp4" => {
            let (w, h, fps) = inspect_mp4(bytes)?;
            if w > l.video_width || h > l.video_height || fps > l.video_fps + 0.001 {
                return Err(fault(
                    "RESOURCE_LIMIT",
                    path,
                    "video exceeds dimensions or frame rate",
                ));
            }
            file.width = Some(w);
            file.height = Some(h);
            file.fps = Some(fps);
            file.mime = "video/mp4".into();
        }
        _ => {
            return Err(fault(
                "INVALID_PACKAGE",
                path,
                "file type is not allowed in declarative packages",
            ))
        }
    }
    Ok(file)
}
fn portable_path_prefixes(
    paths: &mut std::collections::HashMap<String, String>,
    name: &str,
) -> Result<()> {
    let mut prefix = String::new();
    for part in name.split('/') {
        if !prefix.is_empty() {
            prefix.push('/');
        }
        prefix.push_str(part);
        let folded = prefix.to_lowercase();
        if paths.get(&folded).is_some_and(|value| value != &prefix) {
            return Err(fault(
                "INVALID_PACKAGE",
                name,
                "case-conflicting path prefix",
            ));
        }
        paths.insert(folded, prefix.clone());
    }
    Ok(())
}

pub(super) fn identity(m: &serde_json::Value) -> Result<(String, String)> {
    let id = m["id"].as_str().unwrap_or("");
    let version = m["version"].as_str().unwrap_or("");
    let version_pattern = if m["schemaVersion"] == 3 {
        r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$"
    } else {
        r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$"
    };
    if !regex::Regex::new(r"^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$")
        .unwrap()
        .is_match(id)
        || id.len() > 128
        || id == "org.nanomusic"
        || id.starts_with("org.nanomusic.")
        || !regex::Regex::new(version_pattern)
            .unwrap()
            .is_match(version)
        || version.len() > 64
    {
        return Err(fault(
            "INVALID_PACKAGE",
            "identity",
            "invalid or reserved identity",
        ));
    }
    Ok((id.into(), version.into()))
}
pub fn inspect_package(path: &Path) -> Result<InspectedPackage> {
    let l = limits();
    let metadata = fs::symlink_metadata(path)
        .map_err(|_| fault("RESOURCE_MISSING", "package", "package not readable"))?;
    if metadata.file_type().is_symlink() {
        return Err(fault("INVALID_PACKAGE", "package", "linked package root"));
    }
    let plugin_archive = path.extension().and_then(|v| v.to_str()) == Some("nmplugin");
    if metadata.is_dir() && !cfg!(any(debug_assertions, feature = "theme-tools")) {
        return Err(fault(
            "PERMISSION_DENIED",
            "package",
            "directory imports require a development build",
        ));
    }
    let mut portable_prefixes = std::collections::HashMap::<String, String>::new();
    let mut content = BTreeMap::new();
    let mut folded = HashSet::new();
    let mut total = 0u64;
    let mut accept = |name: String, bytes: Vec<u8>| -> Result<()> {
        safe_path(&name)?;
        portable_path_prefixes(&mut portable_prefixes, &name)?;
        if !folded.insert(name.to_lowercase()) {
            return Err(fault(
                "INVALID_PACKAGE",
                name,
                "duplicate or case-conflicting entry",
            ));
        }
        total = total
            .checked_add(bytes.len() as u64)
            .ok_or_else(|| fault("RESOURCE_LIMIT", "package", "size overflow"))?;
        if total > l.expanded_bytes || content.len() >= l.file_count {
            return Err(fault(
                "RESOURCE_LIMIT",
                "package",
                "expanded size or file count limit",
            ));
        }
        content.insert(name, Arc::new(bytes));
        Ok(())
    };
    if metadata.is_dir() {
        let root = path
            .canonicalize()
            .map_err(|_| fault("INVALID_PACKAGE", "package", "invalid root"))?;
        let mut visited = 0;
        let mut read_total = 0u64;
        let mut names = HashSet::new();
        for entry in walkdir::WalkDir::new(&root)
            .follow_links(false)
            .min_depth(1)
        {
            let entry = entry
                .map_err(|_| fault("INVALID_PACKAGE", "package", "directory traversal failed"))?;
            visited += 1;
            if visited > l.file_count * 2 || entry.depth() > 16 || entry.file_type().is_symlink() {
                return Err(fault(
                    "RESOURCE_LIMIT",
                    "package",
                    "directory depth, count or link limit",
                ));
            }
            let relative = entry
                .path()
                .strip_prefix(&root)
                .unwrap()
                .components()
                .map(|component| {
                    component
                        .as_os_str()
                        .to_str()
                        .map(str::to_owned)
                        .ok_or_else(|| fault("INVALID_PACKAGE", "path", "non UTF-8 path"))
                })
                .collect::<Result<Vec<_>>>()?
                .join("/");
            safe_path(&relative)?;
            if !names.insert(relative.to_lowercase()) {
                return Err(fault("INVALID_PACKAGE", relative, "case-conflicting path"));
            }
            if entry.file_type().is_dir() {
                continue;
            }
            if !entry.file_type().is_file() {
                return Err(fault("INVALID_PACKAGE", relative, "special file"));
            }
            let canonical = entry
                .path()
                .canonicalize()
                .map_err(|_| fault("INVALID_PACKAGE", &relative, "missing file"))?;
            if !canonical.starts_with(&root) {
                return Err(fault("INVALID_PACKAGE", relative, "file escaped root"));
            }
            let file = File::open(entry.path())
                .map_err(|_| fault("RESOURCE_MISSING", &relative, "file unreadable"))?;
            let opened = file
                .metadata()
                .map_err(|_| fault("INVALID_PACKAGE", &relative, "file metadata unavailable"))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                if opened.nlink() != 1 {
                    return Err(fault("INVALID_PACKAGE", relative, "hard linked file"));
                }
            }
            if opened.len() > l.file_bytes
                || opened.len() > l.expanded_bytes.saturating_sub(read_total)
            {
                return Err(fault("RESOURCE_LIMIT", relative, "file byte limit"));
            }
            let bytes = read_bounded(
                file,
                l.file_bytes
                    .min(l.expanded_bytes.saturating_sub(read_total)),
                &relative,
            )?;
            read_total += bytes.len() as u64;
            if entry.path().canonicalize().ok().as_ref() != Some(&canonical) {
                return Err(fault(
                    "INVALID_PACKAGE",
                    relative,
                    "file changed during inspection",
                ));
            }
            accept(relative, bytes)?;
        }
    } else if metadata.is_file() {
        if (!plugin_archive && path.extension().and_then(|v| v.to_str()) != Some("nmtheme"))
            || metadata.len() > l.archive_bytes
        {
            return Err(fault(
                "INVALID_PACKAGE",
                "package",
                "expected a bounded .nmtheme or .nmplugin archive",
            ));
        }
        let file = File::open(path)
            .map_err(|_| fault("RESOURCE_MISSING", "package", "archive unreadable"))?;
        let mut archive = zip::ZipArchive::new(file)
            .map_err(|_| fault("INVALID_PACKAGE", "package", "invalid ZIP directory"))?;
        if archive.len() > l.file_count {
            return Err(fault(
                "RESOURCE_LIMIT",
                "package",
                "archive file count limit",
            ));
        }
        let mut directory_names = HashSet::new();
        let mut zip_prefixes = std::collections::HashMap::new();
        let mut declared_total = 0u64;
        for index in 0..archive.len() {
            let entry = archive.by_index(index).map_err(|_| {
                fault(
                    "INVALID_PACKAGE",
                    "archive",
                    "encrypted or invalid ZIP entry",
                )
            })?;
            let name = entry.name().trim_end_matches('/').to_owned();
            safe_path(&name)?;
            portable_path_prefixes(&mut zip_prefixes, &name)?;
            if !directory_names.insert(name.to_lowercase()) {
                return Err(fault(
                    "INVALID_PACKAGE",
                    name,
                    "duplicate or conflicting entry",
                ));
            }
            if entry.unix_mode().is_some_and(|mode| {
                mode & 0o170000 != 0 && mode & 0o170000 != 0o100000 && mode & 0o170000 != 0o040000
            }) {
                return Err(fault(
                    "INVALID_PACKAGE",
                    name,
                    "linked or special ZIP entry",
                ));
            }
            if entry.is_dir() {
                continue;
            }
            if entry.size() > l.file_bytes
                || entry.size() > l.expanded_bytes.saturating_sub(declared_total)
            {
                return Err(fault("RESOURCE_LIMIT", name, "ZIP expanded size limit"));
            }
            let remaining = l.expanded_bytes.saturating_sub(declared_total);
            declared_total += entry.size();
            let bytes = read_bounded(entry, l.file_bytes.min(remaining), &name)?;
            accept(name, bytes)?;
        }
    } else {
        return Err(fault("INVALID_PACKAGE", "package", "not a regular package"));
    }
    inspect_content(content, plugin_archive, metadata.is_dir(), &l)
}

fn inspect_content(
    content: BTreeMap<String, Arc<Vec<u8>>>,
    plugin_archive: bool,
    directory: bool,
    l: &Limits,
) -> Result<InspectedPackage> {
    for name in content.keys() {
        let mut parent = Path::new(name).parent();
        while let Some(value) = parent {
            if let Some(key) = value.to_str() {
                if content.contains_key(key) {
                    return Err(fault("INVALID_PACKAGE", name, "file used as a directory"));
                }
            }
            parent = value.parent();
        }
    }
    if !content.contains_key("manifest.json") {
        return Err(fault(
            "INVALID_PACKAGE",
            "manifest.json",
            "manifest must be at archive root",
        ));
    }
    let manifest_bytes = &content["manifest.json"];
    if manifest_bytes.len() as u64 > l.json_bytes {
        return Err(fault("RESOURCE_LIMIT", "manifest.json", "manifest too large"));
    }
    let manifest_text = std::str::from_utf8(manifest_bytes)
        .map_err(|_| fault("INVALID_PACKAGE", "manifest.json", "expected UTF-8"))?;
    let declaration = serde_json::from_str::<serde_json::Value>(manifest_text)
        .map_err(|_| fault("INVALID_PACKAGE", "manifest.json", "invalid manifest"))?;
    let schema3 = declaration["schemaVersion"] == 3;
    if schema3 {
        identity(&declaration)?;
    }
    let mut files = Vec::new();
    let mut decoded_bytes = 0u64;
    for (name, bytes) in &content {
        let file = if schema3 && (plugin_archive || directory) && name.ends_with(".js") {
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            {
                if bytes.is_empty() || bytes.len() > super::worker::limits().script_bytes {
                    return Err(fault("RESOURCE_LIMIT", name, "source script byte limit"));
                }
                std::str::from_utf8(bytes).map_err(|_| fault("INVALID_PACKAGE", name, "script must be UTF-8"))?;
                ThemeFile {
                    path: name.clone(), size: bytes.len() as u64, mime: "application/javascript".into(),
                    hash: blake3::hash(bytes).to_hex().to_string(), text: None, width: None, height: None, fps: None,
                }
            }
            #[cfg(not(any(target_os = "macos", target_os = "windows")))]
            return Err(fault("INCOMPATIBLE", name, "no isolated source worker on this platform"));
        } else {
            inspect_file(name.clone(), bytes, &mut decoded_bytes)?
        };
        files.push(file);
    }
    let plugin = if plugin_archive || (directory && schema3) {
        Some(super::plugin::Manifest::inspect(manifest_text, &files)?)
    } else if schema3 {
        return Err(fault(
            "INCOMPATIBLE",
            "manifest.json",
            "Schema 3 requires .nmplugin",
        ));
    } else {
        None
    };
    Ok(InspectedPackage {
        report: PackageReport {
            digest: file_index_digest(&files).to_hex().to_string(),
            files,
            plugin,
        },
        content,
    })
}

pub(super) const BUNDLED_BILIBILI_ID: &str = "com.example.nanomusic.bilibili-audio";
pub(super) const BUNDLED_DAYLIGHT_ID: &str = "com.example.nanomusic.daylight";

pub(super) fn inspect_bundled_daylight() -> Result<InspectedPackage> {
    let files: [(&str, &[u8]); 3] = [
        (
            "manifest.json",
            include_bytes!("../../../examples/plugins/daylight/manifest.json"),
        ),
        (
            "icon.png",
            include_bytes!("../../../examples/plugins/daylight/icon.png"),
        ),
        (
            "LICENSE.txt",
            include_bytes!("../../../examples/plugins/daylight/LICENSE.txt"),
        ),
    ];
    let l = limits();
    if files.len() > l.file_count
        || files
            .iter()
            .any(|(_, bytes)| bytes.len() as u64 > l.file_bytes)
        || files
            .iter()
            .map(|(_, bytes)| bytes.len() as u64)
            .sum::<u64>()
            > l.expanded_bytes
    {
        return Err(fault(
            "RESOURCE_LIMIT",
            "package",
            "bundled package size limit",
        ));
    }
    let package = inspect_content(
        files
            .into_iter()
            .map(|(name, bytes)| (name.into(), Arc::new(bytes.to_vec())))
            .collect(),
        true,
        false,
        &l,
    )?;
    if package
        .report
        .plugin
        .as_ref()
        .is_none_or(|manifest| manifest.id != BUNDLED_DAYLIGHT_ID)
    {
        return Err(fault(
            "INTEGRITY_ERROR",
            "manifest.json",
            "unexpected bundled package identity",
        ));
    }
    Ok(package)
}

pub(super) fn inspect_bundled_bilibili() -> Result<InspectedPackage> {
    let files: [(&str, &[u8]); 4] = [
        (
            "manifest.json",
            include_bytes!("../../../examples/plugins/bilibili-audio/manifest.json"),
        ),
        (
            "source.js",
            include_bytes!("../../../examples/plugins/bilibili-audio/source.js"),
        ),
        (
            "icon.png",
            include_bytes!("../../../examples/plugins/bilibili-audio/icon.png"),
        ),
        (
            "LICENSE.txt",
            include_bytes!("../../../examples/plugins/bilibili-audio/LICENSE.txt"),
        ),
    ];
    let l = limits();
    if files.len() > l.file_count
        || files
            .iter()
            .any(|(_, bytes)| bytes.len() as u64 > l.file_bytes)
        || files
            .iter()
            .map(|(_, bytes)| bytes.len() as u64)
            .sum::<u64>()
            > l.expanded_bytes
    {
        return Err(fault(
            "RESOURCE_LIMIT",
            "package",
            "bundled package size limit",
        ));
    }
    let package = inspect_content(
        files
            .into_iter()
            .map(|(name, bytes)| (name.into(), Arc::new(bytes.to_vec())))
            .collect(),
        true,
        false,
        &l,
    )?;
    if package
        .report
        .plugin
        .as_ref()
        .is_none_or(|manifest| manifest.id != BUNDLED_BILIBILI_ID)
    {
        return Err(fault(
            "INTEGRITY_ERROR",
            "manifest.json",
            "unexpected bundled package identity",
        ));
    }
    Ok(package)
}

#[cfg(feature = "theme-tools")]
pub fn inspect_plugin_package(path: &Path) -> Result<InspectedPackage> {
    let package = inspect_package(path)?;
    if package.report.plugin.is_none() {
        return Err(fault(
            "INCOMPATIBLE",
            "manifest.json",
            "expected a Schema 3 plugin",
        ));
    }
    Ok(package)
}

#[cfg(feature = "theme-tools")]
pub fn pack_plugin_directory(source: &Path, output: &Path) -> Result<PackageReport> {
    use std::{fs::OpenOptions, io::Write};
    if output.extension().and_then(|part| part.to_str()) != Some("nmplugin")
        || !fs::symlink_metadata(source).is_ok_and(|metadata| metadata.is_dir())
    {
        return Err(fault(
            "INVALID_PACKAGE",
            "args",
            "expected a source directory and a .nmplugin output",
        ));
    }
    let parent = output
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let source_root = source.canonicalize().map_err(|_| {
        fault(
            "RESOURCE_MISSING",
            "source",
            "source directory not readable",
        )
    })?;
    let output_root = parent.canonicalize().map_err(|_| {
        fault(
            "RESOURCE_MISSING",
            "output",
            "output directory not readable",
        )
    })?;
    if output_root.starts_with(&source_root) {
        return Err(fault(
            "INVALID_REFERENCE",
            "output",
            "place the archive outside the source directory",
        ));
    }
    let package = inspect_plugin_package(source)?;
    let temporary = parent.join(format!(
        ".nanomusic-{}.nmplugin",
        super::authority::nonce()?
    ));
    let write_error =
        |error: &dyn std::fmt::Display| fault("STORAGE_FAILED", "output", error.to_string());
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|error| write_error(&error))?;
    let result = (|| {
        let mut archive = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (path, bytes) in package.content {
            archive
                .start_file(path, options)
                .map_err(|error| write_error(&error))?;
            archive
                .write_all(&bytes)
                .map_err(|error| write_error(&error))?;
        }
        archive
            .finish()
            .map_err(|error| write_error(&error))?
            .sync_all()
            .map_err(|error| write_error(&error))?;
        let verified = inspect_plugin_package(&temporary)?;
        if verified.report.digest != package.report.digest {
            return Err(fault(
                "INTEGRITY_ERROR",
                "output",
                "archive differs from the inspected directory",
            ));
        }
        fs::hard_link(&temporary, output).map_err(|error| {
            if error.kind() == std::io::ErrorKind::AlreadyExists {
                fault("VERSION_CONFLICT", "output", "output already exists")
            } else {
                write_error(&error)
            }
        })?;
        Ok(verified.report)
    })();
    let _ = fs::remove_file(temporary);
    result
}

#[cfg(test)]
mod bounded_decode_tests {
    use super::*;
    #[test]
    fn cumulative_image_budget_rejects_before_decode_allocation() {
        let mut used = limits().inspection_decoded_bytes - 1;
        let image = include_bytes!("../../../examples/themes/integrated-lyrics/assets/poster.png");
        let error = inspect_file("poster.png".into(), image, &mut used).unwrap_err();
        assert_eq!(error.code, "RESOURCE_LIMIT");
        assert!(error.message.contains("decode budget"));
    }
}
