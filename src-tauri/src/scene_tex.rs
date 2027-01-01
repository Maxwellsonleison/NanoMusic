use std::{
    fs,
    io::{BufWriter, Cursor},
    path::Path,
};

use serde::{Deserialize, Serialize};

const MAX_TEXTURE_DIMENSION: u32 = 16_384;
const MAX_TEXTURE_PAYLOAD: u64 = 512 * 1024 * 1024;
const MAX_DEBUG_PREVIEW_BYTES: u64 = 512 * 1024 * 1024;
const MAX_TEXTURE_ANIMATION_FRAMES: u32 = 4_096;
const MAX_TEXTURE_FRAME_DURATION: f32 = 60.0;
const MAX_TEXTURE_ANIMATION_DURATION: f32 = 3_600.0;
// Alpha-grid inference is part of the manifest contract. Bump this whenever
// its acceptance rules change so existing scene manifests are rebuilt instead
// of retaining stale "single sprite" descriptors.
pub const DECODER_SCHEMA_VERSION: u32 = 11;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextureAnimationFrame {
    pub image_index: u32,
    pub duration: f32,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextureAnimationDescriptor {
    pub version: String,
    pub frame_width: u32,
    pub frame_height: u32,
    pub total_duration: f32,
    pub frames: Vec<TextureAnimationFrame>,
}

/// A regular atlas layout evidenced by decoded alpha coverage, rather than by
/// a filename or a coincidental texture aspect ratio.  This is intentionally
/// narrow: it is emitted only for transparent PNG sprite sheets whose every
/// candidate cell contains a comparable amount of authored coverage.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextureAlphaGrid {
    pub columns: u32,
    pub rows: u32,
    pub frame_count: u32,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextureDescriptor {
    pub container_version: String,
    pub image_version: String,
    #[serde(default)]
    pub clamp_uv: bool,
    pub block_version: String,
    pub width: u32,
    pub height: u32,
    pub storage_width: u32,
    pub storage_height: u32,
    pub format: TextureFormat,
    pub image_count: u32,
    pub mipmap_count: Option<u32>,
    pub mip_level: u32,
    pub lz4_compressed: bool,
    pub payload_size: u64,
    pub decompressed_size: Option<u64>,
    pub channel_layout: String,
    pub color_space: String,
    pub alpha_mode: String,
    pub origin: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub embedded_mime: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub animation: Option<TextureAnimationDescriptor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub animation_diagnostic: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alpha_grid: Option<TextureAlphaGrid>,
}

#[derive(Debug, Clone)]
pub enum DecodedTexture {
    Embedded { bytes: Vec<u8>, mime: String },
    Rgba { pixels: Vec<u8> },
    Channels { pixels: Vec<u8>, channels: u8 },
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TextureFormat {
    EmbeddedImage,
    Bc1,
    Bc3,
    Rg88,
    R8,
    Unknown(u32),
}

fn read_u32(bytes: &[u8], offset: &mut usize, field: &str) -> Result<u32, String> {
    let end = offset
        .checked_add(4)
        .ok_or_else(|| format!("{field} 偏移溢出"))?;
    let value = bytes
        .get(*offset..end)
        .ok_or_else(|| format!("TEX 缺少 {field}"))?;
    *offset = end;
    Ok(u32::from_le_bytes(value.try_into().unwrap()))
}

fn read_f32(bytes: &[u8], offset: &mut usize, field: &str) -> Result<f32, String> {
    let value = f32::from_bits(read_u32(bytes, offset, field)?);
    if !value.is_finite() {
        return Err(format!("{field} 不是有限浮点数"));
    }
    Ok(value)
}

fn read_version(bytes: &[u8], offset: &mut usize, field: &str) -> Result<String, String> {
    let end = offset
        .checked_add(8)
        .ok_or_else(|| format!("{field} 偏移溢出"))?;
    let value = bytes
        .get(*offset..end)
        .ok_or_else(|| format!("TEX 缺少 {field}"))?;
    *offset = end;
    let version = std::str::from_utf8(value).map_err(|_| format!("{field} 不是 ASCII"))?;
    Ok(version.to_string())
}

fn skip(offset: &mut usize, count: usize, length: usize, field: &str) -> Result<(), String> {
    let end = offset
        .checked_add(count)
        .ok_or_else(|| format!("{field} 偏移溢出"))?;
    if end > length {
        return Err(format!("TEX 缺少 {field}"));
    }
    *offset = end;
    Ok(())
}

fn texture_format(value: u32) -> TextureFormat {
    match value {
        0 => TextureFormat::EmbeddedImage,
        7 => TextureFormat::Bc1,
        4 | 6 => TextureFormat::Bc3,
        8 => TextureFormat::Rg88,
        9 => TextureFormat::R8,
        value => TextureFormat::Unknown(value),
    }
}

// TEXS follows the last mip, not necessarily the image decoded for display.
// Walk declared records only. A missing optional tail must not invalidate
// the base image, and a marker inside compressed pixels is not a frame table.
fn animation_offset(bytes: &[u8], mut offset: usize, levels: u32) -> Option<usize> {
    if bytes.get(offset..)?.starts_with(b"TEXS") {
        return Some(offset);
    }
    if !(2..=16).contains(&levels) {
        return None;
    }
    for _ in 1..levels {
        let header = bytes.get(offset..offset.checked_add(20)?)?;
        let word = |i: usize| u32::from_le_bytes(header[i..i + 4].try_into().unwrap());
        if !(1..=MAX_TEXTURE_DIMENSION).contains(&word(0))
            || !(1..=MAX_TEXTURE_DIMENSION).contains(&word(4))
            || word(8) > 1
            || u64::from(word(16)) > MAX_TEXTURE_PAYLOAD
        {
            return None;
        }
        offset = offset.checked_add(20)?.checked_add(word(16) as usize)?;
    }
    bytes.get(offset..)?.starts_with(b"TEXS").then_some(offset)
}

fn parse_texture_animation(
    bytes: &[u8],
    mut offset: usize,
    image_count: u32,
    texture_width: u32,
    texture_height: u32,
) -> Result<Option<TextureAnimationDescriptor>, String> {
    let Some(marker) = bytes.get(offset..offset.saturating_add(4)) else {
        return Ok(None);
    };
    if marker != b"TEXS" {
        return Ok(None);
    }

    let version = read_version(bytes, &mut offset, "TEXS")?;
    if !matches!(version.as_str(), "TEXS0001" | "TEXS0002" | "TEXS0003") {
        return Err(format!("不支持的 TEX 动画头：{version}"));
    }
    skip(&mut offset, 1, bytes.len(), "TEXS 分隔符")?;
    let frame_count = read_u32(bytes, &mut offset, "TEXS 帧数")?;
    if frame_count == 0 || frame_count > MAX_TEXTURE_ANIMATION_FRAMES {
        return Err(format!("TEXS 帧数不合法：{frame_count}"));
    }

    let declared_size = if version == "TEXS0003" {
        Some((
            read_u32(bytes, &mut offset, "TEXS 帧宽")?,
            read_u32(bytes, &mut offset, "TEXS 帧高")?,
        ))
    } else {
        None
    };
    let records_size = (frame_count as usize)
        .checked_mul(32)
        .ok_or_else(|| "TEXS 帧表大小溢出".to_string())?;
    let records_end = offset
        .checked_add(records_size)
        .ok_or_else(|| "TEXS 帧表偏移溢出".to_string())?;
    if records_end > bytes.len() {
        return Err("TEXS 帧表超出文件范围".to_string());
    }

    let mut frames = Vec::with_capacity(frame_count as usize);
    let mut total_duration = 0.0_f32;
    for frame_index in 0..frame_count {
        let image_index = read_u32(bytes, &mut offset, "TEXS 图像索引")?;
        if image_count > 0 && image_index >= image_count {
            return Err(format!(
                "TEXS 第 {frame_index} 帧引用越界图像：{image_index}/{image_count}"
            ));
        }
        let duration = read_f32(bytes, &mut offset, "TEXS 帧时长")?;
        if duration <= 0.0 || duration > MAX_TEXTURE_FRAME_DURATION {
            return Err(format!("TEXS 第 {frame_index} 帧时长不合法：{duration}"));
        }
        let read_coordinate = |bytes: &[u8], offset: &mut usize, field: &str| {
            if version == "TEXS0001" {
                read_u32(bytes, offset, field).map(|value| value as f32)
            } else {
                read_f32(bytes, offset, field)
            }
        };
        let x = read_coordinate(bytes, &mut offset, "TEXS 帧 X")?;
        let y = read_coordinate(bytes, &mut offset, "TEXS 帧 Y")?;
        let width = read_coordinate(bytes, &mut offset, "TEXS 帧宽度")?;
        let _secondary_width = read_coordinate(bytes, &mut offset, "TEXS 次要宽度")?;
        let _secondary_height = read_coordinate(bytes, &mut offset, "TEXS 次要高度")?;
        let height = read_coordinate(bytes, &mut offset, "TEXS 帧高度")?;
        if x < 0.0 || y < 0.0 || width <= 0.0 || height <= 0.0 {
            return Err(format!(
                "TEXS 第 {frame_index} 帧矩形不合法：{x},{y} {width}×{height}"
            ));
        }
        let right = x + width;
        let bottom = y + height;
        if !right.is_finite()
            || !bottom.is_finite()
            || right > texture_width as f32 + 0.5
            || bottom > texture_height as f32 + 0.5
        {
            return Err(format!(
                "TEXS 第 {frame_index} 帧超出纹理范围：{x},{y} {width}×{height} / {texture_width}×{texture_height}"
            ));
        }
        total_duration += duration;
        if !total_duration.is_finite() || total_duration > MAX_TEXTURE_ANIMATION_DURATION {
            return Err("TEXS 总时长超过 1 小时限制".to_string());
        }
        frames.push(TextureAnimationFrame {
            image_index,
            duration,
            x,
            y,
            width,
            height,
        });
    }

    let first = frames
        .first()
        .ok_or_else(|| "TEXS 没有可用帧".to_string())?;
    let (frame_width, frame_height) =
        declared_size.unwrap_or((first.width.round() as u32, first.height.round() as u32));
    if frame_width == 0
        || frame_height == 0
        || frame_width > texture_width
        || frame_height > texture_height
    {
        return Err(format!(
            "TEXS 帧尺寸不合法：{frame_width}×{frame_height} / {texture_width}×{texture_height}"
        ));
    }

    Ok(Some(TextureAnimationDescriptor {
        version,
        frame_width,
        frame_height,
        total_duration,
        frames,
    }))
}

/// Inspects the untrusted Wallpaper Engine TEX container without decoding pixels.
/// Pixel conversion deliberately lives in a later module so cache analysis cannot
/// allocate image-sized buffers from arbitrary Workshop input.
fn parse_tex(bytes: &[u8]) -> Result<(TextureDescriptor, usize), String> {
    let mut offset = 0;
    let container_version = read_version(bytes, &mut offset, "TEXV")?;
    if !container_version.starts_with("TEXV") {
        return Err(format!("不支持的 TEX 容器：{container_version}"));
    }
    skip(&mut offset, 1, bytes.len(), "TEXV 分隔符")?;
    let image_version = read_version(bytes, &mut offset, "TEXI")?;
    if !image_version.starts_with("TEXI") {
        return Err(format!("不支持的 TEX 图像头：{image_version}"));
    }
    skip(&mut offset, 1, bytes.len(), "TEXI 分隔符")?;
    let format = texture_format(read_u32(bytes, &mut offset, "纹理格式")?);
    // TEXI flag 0x02 selects edge clamping. It affects normal/noise
    // lookups beyond UV 1 without changing the decoded image bytes.
    let clamp_uv = read_u32(bytes, &mut offset, "纹理标志")? & 0x02 != 0;
    // TEXI stores the allocated backing extent. TEXB stores the logical image
    // extent. Older TEXB0003 containers commonly use a power-of-two backing
    // image around a smaller embedded PNG, so treating TEXI as logical made
    // valid PKGV0018 textures look cropped or corrupt.
    let storage_width = read_u32(bytes, &mut offset, "纹理存储宽度")?;
    let storage_height = read_u32(bytes, &mut offset, "纹理存储高度")?;
    if storage_width == 0
        || storage_height == 0
        || storage_width > MAX_TEXTURE_DIMENSION
        || storage_height > MAX_TEXTURE_DIMENSION
    {
        return Err(format!(
            "纹理存储尺寸不合法：{storage_width}×{storage_height}"
        ));
    }
    // Legacy TEXB0002 stores the padded first-mip extent in TEXB and
    // the authored content extent here in TEXI. Newer exports may leave
    // these words zero, so retain their TEXB dimensions in that case.
    let content_width = read_u32(bytes, &mut offset, "纹理内容宽度")?;
    let content_height = read_u32(bytes, &mut offset, "纹理内容高度")?;
    skip(&mut offset, 4, bytes.len(), "纹理颜色保留字段")?;
    let block_version = read_version(bytes, &mut offset, "TEXB")?;
    if !block_version.starts_with("TEXB") {
        return Err(format!("不支持的 TEX 数据头：{block_version}"));
    }
    skip(&mut offset, 1, bytes.len(), "TEXB 分隔符")?;
    let image_count = read_u32(bytes, &mut offset, "图像数量")?;
    // TEXB0001 stores the mip count, logical extent and raw first-mip size
    // directly after image_count. Built-in engine textures such as
    // materials/util/white.tex and noflow.tex use this layout; interpreting
    // those words as the reserved/LZ4 fields of a newer block rejects valid
    // 32x32 RGBA data before decoding begins.
    //
    // TEXB0002 in turn predates the two reserved u32 fields used by
    // TEXB0003/0004. Keep both legacy layouts at the container boundary
    // instead of guessing from dimensions further down the decoder.
    let (mipmap_count, width, height, lz4_compressed, decompressed_size, payload_size) =
        if block_version.ends_with('1') {
            let mipmap_count = read_u32(bytes, &mut offset, "mipmap 数量")?;
            let width = read_u32(bytes, &mut offset, "纹理逻辑宽度")?;
            let height = read_u32(bytes, &mut offset, "纹理逻辑高度")?;
            let payload_size = read_u32(bytes, &mut offset, "数据大小")? as u64;
            (
                Some(mipmap_count),
                width,
                height,
                false,
                payload_size,
                payload_size,
            )
        } else {
            let reserved = match block_version.as_str() {
                "TEXB0002" => 0,
                "TEXB0004" => 8,
                _ => 4,
            };
            skip(&mut offset, reserved, bytes.len(), "图像保留字段")?;
            let mipmap_count = Some(read_u32(bytes, &mut offset, "mipmap 数量")?);
            let width = read_u32(bytes, &mut offset, "纹理逻辑宽度")?;
            let height = read_u32(bytes, &mut offset, "纹理逻辑高度")?;
            let lz4_compressed = read_u32(bytes, &mut offset, "LZ4 标志")? == 1;
            let decompressed_size = read_u32(bytes, &mut offset, "解压后大小")? as u64;
            let payload_size = read_u32(bytes, &mut offset, "数据大小")? as u64;
            (
                mipmap_count,
                width,
                height,
                lz4_compressed,
                decompressed_size,
                payload_size,
            )
        };
    let (width, height) = if block_version == "TEXB0002"
        && width == storage_width
        && height == storage_height
        && content_width > 0
        && content_height > 0
    {
        (content_width, content_height)
    } else {
        (width, height)
    };
    if width == 0
        || height == 0
        || width > MAX_TEXTURE_DIMENSION
        || height > MAX_TEXTURE_DIMENSION
        || width > storage_width
        || height > storage_height
    {
        return Err(format!(
            "纹理存储尺寸不合法：logical={width}×{height}, storage={storage_width}×{storage_height}"
        ));
    }
    if payload_size > MAX_TEXTURE_PAYLOAD {
        return Err("纹理数据超过 512 MiB 限制".to_string());
    }
    let payload_end = offset
        .checked_add(payload_size as usize)
        .ok_or_else(|| "纹理数据偏移溢出".to_string())?;
    if payload_end > bytes.len() {
        return Err("纹理数据超出文件范围".to_string());
    }
    let (channel_layout, color_space, alpha_mode) = match format {
        TextureFormat::EmbeddedImage => (
            "encoded".to_string(),
            "unknown".to_string(),
            "embedded".to_string(),
        ),
        TextureFormat::R8 => ("r".to_string(), "linear".to_string(), "none".to_string()),
        TextureFormat::Rg88 => (
            "rg".to_string(),
            "linear".to_string(),
            "straight".to_string(),
        ),
        _ => (
            "compressed".to_string(),
            "unknown".to_string(),
            "unknown".to_string(),
        ),
    };
    let tail = if image_count == 1 && !block_version.ends_with('1') {
        animation_offset(bytes, payload_end, mipmap_count.unwrap_or(1)).unwrap_or(payload_end)
    } else {
        payload_end
    };
    let (animation, animation_diagnostic) =
        match parse_texture_animation(bytes, tail, image_count, width, height) {
            Ok(animation) => (animation, None),
            Err(error) => (None, Some(error)),
        };
    Ok((
        TextureDescriptor {
            container_version,
            image_version,
            clamp_uv,
            block_version,
            width,
            height,
            storage_width,
            storage_height,
            format,
            image_count,
            mipmap_count,
            mip_level: 0,
            lz4_compressed,
            payload_size,
            decompressed_size: lz4_compressed.then_some(decompressed_size),
            channel_layout,
            color_space,
            alpha_mode,
            origin: "top-left".to_string(),
            embedded_mime: None,
            animation,
            animation_diagnostic,
            alpha_grid: None,
        },
        offset,
    ))
}

pub fn inspect_tex(bytes: &[u8]) -> Result<TextureDescriptor, String> {
    parse_tex(bytes).map(|(descriptor, _)| descriptor)
}

fn embedded_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 13, 10, 26, 10]) {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if is_embedded_mp4(bytes) {
        Some("video/mp4")
    } else {
        None
    }
}

// Validate top-level ISO BMFF box boundaries, not a coincidental `ftyp`
// substring in a raw pixel payload. Preserve the complete movie losslessly.
fn is_embedded_mp4(bytes: &[u8]) -> bool {
    let mut offset = 0usize;
    let mut movie = false;
    let mut media = false;
    while offset < bytes.len() {
        let Some(header) = bytes.get(offset..offset.saturating_add(8)) else {
            return false;
        };
        let size = u32::from_be_bytes(header[..4].try_into().unwrap());
        let kind = &header[4..8];
        let (length, header_size) = if size == 1 {
            let Some(extended) = bytes.get(offset + 8..offset + 16) else {
                return false;
            };
            (u64::from_be_bytes(extended.try_into().unwrap()), 16u64)
        } else if size == 0 {
            ((bytes.len() - offset) as u64, 8)
        } else {
            (size as u64, 8)
        };
        if length < header_size || length > (bytes.len() - offset) as u64 {
            return false;
        }
        if offset == 0 && (kind != b"ftyp" || length < 16) {
            return false;
        }
        movie |= kind == b"moov";
        media |= kind == b"mdat";
        offset += length as usize;
    }
    movie && media
}

fn rgb565(value: u16) -> [u8; 3] {
    let red = ((value >> 11) & 0x1f) as u8;
    let green = ((value >> 5) & 0x3f) as u8;
    let blue = (value & 0x1f) as u8;
    [
        (red << 3) | (red >> 2),
        (green << 2) | (green >> 4),
        (blue << 3) | (blue >> 2),
    ]
}

fn decode_bc_texture(
    payload: &[u8],
    width: u32,
    height: u32,
    bc3: bool,
) -> Result<Vec<u8>, String> {
    let blocks_wide = width
        .checked_add(3)
        .ok_or_else(|| "BC 纹理块宽度溢出".to_string())?
        / 4;
    let blocks_high = height
        .checked_add(3)
        .ok_or_else(|| "BC 纹理块高度溢出".to_string())?
        / 4;
    let bytes_per_block = if bc3 { 16_u64 } else { 8_u64 };
    let required = (blocks_wide as u64)
        .checked_mul(blocks_high as u64)
        .and_then(|value| value.checked_mul(bytes_per_block))
        .ok_or_else(|| "BC 纹理 payload 大小溢出".to_string())?;
    if required > MAX_TEXTURE_PAYLOAD || (payload.len() as u64) < required {
        return Err(format!(
            "BC 纹理数据不足：至少需要 {required} 字节，实际 {}",
            payload.len()
        ));
    }
    let output_size = (width as u64)
        .checked_mul(height as u64)
        .and_then(|value| value.checked_mul(4))
        .ok_or_else(|| "BC 解码像素数溢出".to_string())?;
    if output_size > MAX_TEXTURE_PAYLOAD {
        return Err("BC 解码结果超过 512 MiB 限制".to_string());
    }
    let mut output = vec![0_u8; output_size as usize];
    let block_stride = bytes_per_block as usize;
    for block_y in 0..blocks_high as usize {
        for block_x in 0..blocks_wide as usize {
            let block_index = block_y
                .checked_mul(blocks_wide as usize)
                .and_then(|value| value.checked_add(block_x))
                .and_then(|value| value.checked_mul(block_stride))
                .ok_or_else(|| "BC 块偏移溢出".to_string())?;
            let block = payload
                .get(block_index..block_index + block_stride)
                .ok_or_else(|| "BC 块超出 payload".to_string())?;

            let mut alpha_palette = [255_u8; 8];
            let mut alpha_indices = 0_u64;
            let color_offset = if bc3 {
                let alpha0 = block[0];
                let alpha1 = block[1];
                alpha_palette[0] = alpha0;
                alpha_palette[1] = alpha1;
                if alpha0 > alpha1 {
                    for index in 1..=6 {
                        alpha_palette[index + 1] = (((7 - index) as u16 * alpha0 as u16
                            + index as u16 * alpha1 as u16)
                            / 7) as u8;
                    }
                } else {
                    for index in 1..=4 {
                        alpha_palette[index + 1] = (((5 - index) as u16 * alpha0 as u16
                            + index as u16 * alpha1 as u16)
                            / 5) as u8;
                    }
                    alpha_palette[6] = 0;
                    alpha_palette[7] = 255;
                }
                for byte_index in 0..6 {
                    alpha_indices |= (block[2 + byte_index] as u64) << (byte_index * 8);
                }
                8
            } else {
                0
            };

            let color0 = u16::from_le_bytes([block[color_offset], block[color_offset + 1]]);
            let color1 = u16::from_le_bytes([block[color_offset + 2], block[color_offset + 3]]);
            let rgb0 = rgb565(color0);
            let rgb1 = rgb565(color1);
            let mut colors = [[0_u8; 4]; 4];
            colors[0] = [rgb0[0], rgb0[1], rgb0[2], 255];
            colors[1] = [rgb1[0], rgb1[1], rgb1[2], 255];
            if bc3 || color0 > color1 {
                for channel in 0..3 {
                    colors[2][channel] =
                        ((2 * rgb0[channel] as u16 + rgb1[channel] as u16) / 3) as u8;
                    colors[3][channel] =
                        ((rgb0[channel] as u16 + 2 * rgb1[channel] as u16) / 3) as u8;
                }
                colors[2][3] = 255;
                colors[3][3] = 255;
            } else {
                for channel in 0..3 {
                    colors[2][channel] = ((rgb0[channel] as u16 + rgb1[channel] as u16) / 2) as u8;
                }
                colors[2][3] = 255;
                colors[3] = [0, 0, 0, 0];
            }
            let color_indices = u32::from_le_bytes([
                block[color_offset + 4],
                block[color_offset + 5],
                block[color_offset + 6],
                block[color_offset + 7],
            ]);
            for pixel_y in 0..4_usize {
                let y = block_y * 4 + pixel_y;
                if y >= height as usize {
                    continue;
                }
                for pixel_x in 0..4_usize {
                    let x = block_x * 4 + pixel_x;
                    if x >= width as usize {
                        continue;
                    }
                    let local_index = pixel_y * 4 + pixel_x;
                    let color = colors[((color_indices >> (local_index * 2)) & 0x3) as usize];
                    let alpha = if bc3 {
                        alpha_palette[((alpha_indices >> (local_index * 3)) & 0x7) as usize]
                    } else {
                        color[3]
                    };
                    let output_index = y
                        .checked_mul(width as usize)
                        .and_then(|value| value.checked_add(x))
                        .and_then(|value| value.checked_mul(4))
                        .ok_or_else(|| "BC 输出像素偏移溢出".to_string())?;
                    output[output_index..output_index + 4]
                        .copy_from_slice(&[color[0], color[1], color[2], alpha]);
                }
            }
        }
    }
    Ok(output)
}

/// Finds a *regular* transparent PNG particle sheet without trusting the file
/// name.  A number of Workshop sheets have a logical extent such as 1603×616:
/// their 8×3 cells are real, but the encoder left a few pixels of trailing
/// padding, so dimension divisibility alone wrongly rejects them.
///
/// This is not image-content recognition.  It admits only small, near-square
/// grids (up to 64 cells) where every cell has comparable non-transparent
/// coverage. Most sheets have transparent gutters, but some authored leaf and
/// petal sheets intentionally let their silhouettes touch cell edges; those
/// are admitted only when the whole image is still sparse and every candidate
/// cell carries comparable alpha. Any opaque image, sparse/irregular packing,
/// non-alpha payload, or ambiguous candidate remains `None` and is isolated by
/// the scene compiler.
fn has_sparse_regular_alpha_coverage(
    total: u32,
    all_samples: u32,
    boundary_coverage: u32,
    boundary_samples: u32,
) -> bool {
    boundary_samples > 0
        && (total as u64).saturating_mul(100) <= (all_samples as u64).saturating_mul(70)
        // A false finer grid repeatedly cuts through the same sprite and has
        // boundary alpha markedly denser than the whole sheet. Authored
        // edge-touching leaves retain a comparable (or lower) boundary
        // density even without empty gutters.
        && boundary_coverage
            .saturating_mul(all_samples)
            .saturating_mul(5)
            <= total.saturating_mul(boundary_samples).saturating_mul(4)
}

/// Inspects decoded alpha pixels rather than the source container. Embedded
/// TEX assets may be PNG, GIF, or raw RGBA after LZ4 decompression; atlas
/// semantics must not depend on which of those encodings the author chose.
fn infer_alpha_grid_from_pixels(
    descriptor: &TextureDescriptor,
    pixels: &[u8],
    bytes_per_pixel: usize,
    alpha_offset: usize,
    row_stride: usize,
) -> Option<TextureAlphaGrid> {
    if descriptor.width < 128
        || descriptor.height < 128
        || descriptor.width > 4_096
        || descriptor.height > 4_096
    {
        return None;
    }
    if bytes_per_pixel == 0 || alpha_offset >= bytes_per_pixel {
        return None;
    }
    let width = descriptor.width as usize;
    let height = descriptor.height as usize;
    if row_stride < width.checked_mul(bytes_per_pixel)?
        || pixels.len()
            < height
                .checked_sub(1)?
                .checked_mul(row_stride)?
                .checked_add(width.checked_mul(bytes_per_pixel)?)?
    {
        return None;
    }
    let mut best: Option<(u32, u32, u32, u32)> = None;
    for columns in 2u32..=16 {
        for rows in 2u32..=16 {
            let frame_count = columns.checked_mul(rows)?;
            if frame_count > 64 {
                continue;
            }
            let cell_width = width / columns as usize;
            let cell_height = height / rows as usize;
            if !(64..=320).contains(&cell_width) || !(64..=320).contains(&cell_height) {
                continue;
            }
            // Cells should be approximately square. This rejects strip
            // sheets, which already have a safer dimension-based path.
            if cell_width * 10 < cell_height * 9 || cell_width * 10 > cell_height * 11 {
                continue;
            }
            let mut coverage = vec![0u32; frame_count as usize];
            let mut boundary_coverage = 0u32;
            let mut boundary_samples = 0u32;
            for y in (0..height).step_by(2) {
                let row = y * row_stride;
                let cell_y = ((y * rows as usize) / height).min(rows as usize - 1);
                for x in (0..width).step_by(2) {
                    let x_scaled = x * columns as usize;
                    let y_scaled = y * rows as usize;
                    let x_remainder = x_scaled % width;
                    let y_remainder = y_scaled % height;
                    // A true sheet keeps a small transparent gutter around
                    // each cell boundary.  A false, denser grid cuts through
                    // sprites and therefore has substantially more alpha in
                    // these boundary bands.
                    let near_boundary = x > 3
                        && x + 3 < width
                        && y > 3
                        && y + 3 < height
                        && (x_remainder <= columns as usize * 3
                            || width - x_remainder <= columns as usize * 3
                            || y_remainder <= rows as usize * 3
                            || height - y_remainder <= rows as usize * 3);
                    if near_boundary {
                        boundary_samples += 1;
                    }
                    let opaque = pixels
                        .get(row + x * bytes_per_pixel + alpha_offset)
                        .copied()
                        .unwrap_or(0)
                        > 12;
                    if near_boundary && opaque {
                        boundary_coverage += 1;
                    }
                    if !opaque {
                        continue;
                    }
                    let cell_x = ((x * columns as usize) / width).min(columns as usize - 1);
                    coverage[cell_y * columns as usize + cell_x] += 1;
                }
            }
            let total: u32 = coverage.iter().sum();
            let mean = total / frame_count;
            let minimum = coverage.iter().copied().min().unwrap_or(0);
            // Require every cell to carry substantial content. A split sprite
            // produces nearly empty cells and is rejected instead of becoming
            // a false high-frame-count atlas.
            let all_samples = ((width + 1) / 2).saturating_mul((height + 1) / 2) as u32;
            let has_transparent_gutters = boundary_samples > 0
                // Boundary density must stay below a quarter of the sheet's
                // overall alpha density.
                && boundary_coverage.saturating_mul(all_samples).saturating_mul(4) <= total.saturating_mul(boundary_samples);
            // A few legitimate sheets pack overlapping leaf/petal silhouettes
            // to the cell edges, so a gutter is not universal. Keep this
            // alternative deliberately strict: the complete sheet must be
            // mostly transparent and every cell must already pass the
            // comparable-coverage test below. This is texture structure, not
            // a filename/material exception.
            let sparse_regular_sheet = has_sparse_regular_alpha_coverage(
                total,
                all_samples,
                boundary_coverage,
                boundary_samples,
            );
            if mean < 64
                || minimum < 16
                || minimum.saturating_mul(100) < mean.saturating_mul(35)
                || !(has_transparent_gutters || sparse_regular_sheet)
            {
                continue;
            }
            let candidate = (frame_count, minimum, columns, rows);
            if best.is_none_or(|current| {
                candidate.0 > current.0 || (candidate.0 == current.0 && candidate.1 > current.1)
            }) {
                best = Some(candidate);
            }
        }
    }
    best.map(|(frame_count, _minimum, columns, rows)| TextureAlphaGrid {
        columns,
        rows,
        frame_count,
    })
}

fn infer_embedded_alpha_grid(
    descriptor: &TextureDescriptor,
    bytes: &[u8],
) -> Option<TextureAlphaGrid> {
    let decoder = png::Decoder::new(Cursor::new(bytes));
    let mut reader = decoder.read_info().ok()?;
    let mut buffer = vec![0; reader.output_buffer_size()];
    let frame = reader.next_frame(&mut buffer).ok()?;
    if frame.width != descriptor.width
        || frame.height != descriptor.height
        || frame.bit_depth != png::BitDepth::Eight
    {
        return None;
    }
    let bytes_per_pixel = match frame.color_type {
        png::ColorType::Rgba => 4usize,
        png::ColorType::GrayscaleAlpha => 2usize,
        _ => return None,
    };
    let pixels = &buffer[..frame.buffer_size()];
    infer_alpha_grid_from_pixels(
        descriptor,
        pixels,
        bytes_per_pixel,
        bytes_per_pixel - 1,
        frame.width as usize * bytes_per_pixel,
    )
}

pub fn decode_tex(bytes: &[u8]) -> Result<(TextureDescriptor, DecodedTexture), String> {
    let (mut descriptor, payload_offset) = parse_tex(bytes)?;
    let payload_end = payload_offset
        .checked_add(descriptor.payload_size as usize)
        .ok_or_else(|| "纹理数据偏移溢出".to_string())?;
    let payload = bytes
        .get(payload_offset..payload_end)
        .ok_or_else(|| "纹理数据超出文件范围".to_string())?;
    let payload = if descriptor.lz4_compressed {
        let size = descriptor
            .decompressed_size
            .ok_or_else(|| "缺少 LZ4 解压大小".to_string())?;
        if size > MAX_TEXTURE_PAYLOAD {
            return Err("解压后纹理超过 512 MiB 限制".to_string());
        }
        lz4_flex::block::decompress(payload, size as usize)
            .map_err(|error| format!("LZ4 解压失败：{error}"))?
    } else {
        payload.to_vec()
    };
    match descriptor.format {
        TextureFormat::EmbeddedImage => {
            if let Some(mime) = embedded_mime(&payload) {
                descriptor.embedded_mime = Some(mime.to_string());
                if mime == "video/mp4" {
                    descriptor.color_space = "srgb".to_string();
                    descriptor.alpha_mode = "opaque".to_string();
                }
                if mime == "image/png" {
                    descriptor.alpha_grid = infer_embedded_alpha_grid(&descriptor, &payload);
                }
                return Ok((
                    descriptor,
                    DecodedTexture::Embedded {
                        bytes: payload,
                        mime: mime.to_string(),
                    },
                ));
            }
            let required = (descriptor.storage_width as u64)
                .checked_mul(descriptor.storage_height as u64)
                .and_then(|value| value.checked_mul(4))
                .ok_or_else(|| "RGBA 纹理像素数溢出".to_string())?;
            if required > MAX_TEXTURE_PAYLOAD || payload.len() as u64 != required {
                return Err(format!(
                    "未知的 Embedded 图像格式，且不是完整 RGBA 数据：期望 {required} 字节，实际 {}",
                    payload.len()
                ));
            }
            descriptor.channel_layout = "rgba".to_string();
            descriptor.color_space = "srgb".to_string();
            descriptor.alpha_mode = "straight".to_string();
            descriptor.alpha_grid = infer_alpha_grid_from_pixels(
                &descriptor,
                &payload,
                4,
                3,
                descriptor.storage_width as usize * 4,
            );
            Ok((descriptor, DecodedTexture::Rgba { pixels: payload }))
        }
        TextureFormat::Bc1 | TextureFormat::Bc3 => {
            let bc3 = matches!(descriptor.format, TextureFormat::Bc3);
            let pixels = decode_bc_texture(
                &payload,
                descriptor.storage_width,
                descriptor.storage_height,
                bc3,
            )?;
            descriptor.channel_layout = "rgba".to_string();
            descriptor.color_space = "srgb".to_string();
            descriptor.alpha_mode = if bc3 { "straight" } else { "binary-or-opaque" }.to_string();
            Ok((descriptor, DecodedTexture::Rgba { pixels }))
        }
        TextureFormat::R8 | TextureFormat::Rg88 => {
            let channels: u8 = if matches!(descriptor.format, TextureFormat::R8) {
                1
            } else {
                2
            };
            let required = (descriptor.storage_width as u64)
                .checked_mul(descriptor.storage_height as u64)
                .and_then(|value| value.checked_mul(channels as u64))
                .ok_or_else(|| "纹理像素数溢出".to_string())?;
            if required > MAX_TEXTURE_PAYLOAD || payload.len() as u64 != required {
                return Err(format!(
                    "纹理通道数据大小不匹配：期望 {required} 字节，实际 {}",
                    payload.len()
                ));
            }
            Ok((
                descriptor,
                DecodedTexture::Channels {
                    pixels: payload,
                    channels,
                },
            ))
        }
        _ => Err("该 TEX 格式尚未纳入 S2A 像素解码".to_string()),
    }
}

pub fn write_debug_preview(
    path: &Path,
    descriptor: &TextureDescriptor,
    decoded: &DecodedTexture,
    profile: &str,
) -> Result<(), String> {
    let pixel_count = (descriptor.width as usize)
        .checked_mul(descriptor.height as usize)
        .ok_or_else(|| "预览尺寸溢出".to_string())?;
    let preview_bytes = pixel_count
        .checked_mul(4)
        .ok_or_else(|| "预览分配溢出".to_string())?;
    if preview_bytes as u64 > MAX_DEBUG_PREVIEW_BYTES {
        return Err("调试预览超过 512 MiB 分配限制".to_string());
    }
    let mut rgba = Vec::with_capacity(preview_bytes);
    match decoded {
        DecodedTexture::Embedded { .. } => {
            return Err("Embedded 图像不需要 PNG 调试转换".to_string());
        }
        DecodedTexture::Rgba { pixels } => {
            let storage_stride = (descriptor.storage_width as usize)
                .checked_mul(4)
                .ok_or_else(|| "RGBA 行跨度溢出".to_string())?;
            let logical_stride = (descriptor.width as usize)
                .checked_mul(4)
                .ok_or_else(|| "RGBA 行跨度溢出".to_string())?;
            for row in 0..descriptor.height as usize {
                let start = row
                    .checked_mul(storage_stride)
                    .ok_or_else(|| "RGBA 行偏移溢出".to_string())?;
                let end = start
                    .checked_add(logical_stride)
                    .ok_or_else(|| "RGBA 行偏移溢出".to_string())?;
                rgba.extend_from_slice(
                    pixels
                        .get(start..end)
                        .ok_or_else(|| "RGBA 数据不足".to_string())?,
                );
            }
        }
        DecodedTexture::Channels { pixels, channels } => {
            let storage_stride = (descriptor.storage_width as usize)
                .checked_mul(*channels as usize)
                .ok_or_else(|| "通道行跨度溢出".to_string())?;
            for row in 0..descriptor.height as usize {
                for column in 0..descriptor.width as usize {
                    let index = row
                        .checked_mul(storage_stride)
                        .and_then(|value| value.checked_add(column * *channels as usize))
                        .ok_or_else(|| "通道像素偏移溢出".to_string())?;
                    let r = *pixels
                        .get(index)
                        .ok_or_else(|| "通道数据不足".to_string())?;
                    let g = if *channels == 2 {
                        *pixels
                            .get(index + 1)
                            .ok_or_else(|| "通道数据不足".to_string())?
                    } else {
                        255
                    };
                    let color = match profile {
                        "r" => [r, r, r, 255],
                        "g" => [g, g, g, 255],
                        _ => [r, r, r, g],
                    };
                    rgba.extend_from_slice(&color);
                }
            }
        }
    }
    let temp = path.with_extension(format!(
        "{}.tmp",
        path.extension()
            .and_then(|value| value.to_str())
            .unwrap_or("png")
    ));
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("创建预览目录失败：{error}"))?;
    }
    {
        let file =
            fs::File::create(&temp).map_err(|error| format!("创建预览临时文件失败：{error}"))?;
        let mut encoder =
            png::Encoder::new(BufWriter::new(file), descriptor.width, descriptor.height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder
            .write_header()
            .map_err(|error| format!("写入 PNG 头失败：{error}"))?
            .write_image_data(&rgba)
            .map_err(|error| format!("写入 PNG 失败：{error}"))?;
    }
    fs::rename(&temp, path).map_err(|error| format!("提交预览文件失败：{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tex_bytes(
        format: u32,
        block_version: &[u8; 8],
        width: u32,
        height: u32,
        payload: &[u8],
    ) -> Vec<u8> {
        tex_bytes_with_extents(format, block_version, width, height, width, height, payload)
    }

    fn tex_bytes_with_extents(
        format: u32,
        block_version: &[u8; 8],
        storage_width: u32,
        storage_height: u32,
        width: u32,
        height: u32,
        payload: &[u8],
    ) -> Vec<u8> {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"TEXV0005");
        bytes.push(0);
        bytes.extend_from_slice(b"TEXI0002");
        bytes.push(0);
        bytes.extend_from_slice(&format.to_le_bytes());
        bytes.extend_from_slice(&[0; 4]);
        bytes.extend_from_slice(&storage_width.to_le_bytes());
        bytes.extend_from_slice(&storage_height.to_le_bytes());
        bytes.extend_from_slice(&[0; 12]);
        bytes.extend_from_slice(block_version);
        bytes.push(0);
        bytes.extend_from_slice(&1_u32.to_le_bytes());
        bytes.extend_from_slice(&[0; 8]);
        if block_version.ends_with(b"4") {
            bytes.extend_from_slice(&4_u32.to_le_bytes());
        }
        bytes.extend_from_slice(&width.to_le_bytes());
        bytes.extend_from_slice(&height.to_le_bytes());
        bytes.extend_from_slice(&0_u32.to_le_bytes());
        bytes.extend_from_slice(&0_u32.to_le_bytes());
        bytes.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        bytes.extend_from_slice(payload);
        bytes
    }

    fn texb2_lz4_r8_bytes(
        storage_width: u32,
        storage_height: u32,
        width: u32,
        height: u32,
        decompressed_payload: &[u8],
    ) -> Vec<u8> {
        let compressed = lz4_flex::block::compress(decompressed_payload);
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"TEXV0005");
        bytes.push(0);
        bytes.extend_from_slice(b"TEXI0001");
        bytes.push(0);
        bytes.extend_from_slice(&9_u32.to_le_bytes()); // R8
        bytes.extend_from_slice(&[0; 4]);
        bytes.extend_from_slice(&storage_width.to_le_bytes());
        bytes.extend_from_slice(&storage_height.to_le_bytes());
        bytes.extend_from_slice(&[0; 12]);
        bytes.extend_from_slice(b"TEXB0002");
        bytes.push(0);
        bytes.extend_from_slice(&1_u32.to_le_bytes());
        // TEXB0002 has exactly one u32 here. Newer TEXB versions have two.
        bytes.extend_from_slice(&6_u32.to_le_bytes());
        bytes.extend_from_slice(&width.to_le_bytes());
        bytes.extend_from_slice(&height.to_le_bytes());
        bytes.extend_from_slice(&1_u32.to_le_bytes());
        bytes.extend_from_slice(&(decompressed_payload.len() as u32).to_le_bytes());
        bytes.extend_from_slice(&(compressed.len() as u32).to_le_bytes());
        bytes.extend_from_slice(&compressed);
        bytes
    }

    fn texb1_raw_rgba_bytes(width: u32, height: u32, payload: &[u8]) -> Vec<u8> {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"TEXV0005");
        bytes.push(0);
        bytes.extend_from_slice(b"TEXI0001");
        bytes.push(0);
        bytes.extend_from_slice(&0_u32.to_le_bytes()); // raw/embedded RGBA
        bytes.extend_from_slice(&[0; 4]);
        bytes.extend_from_slice(&width.to_le_bytes());
        bytes.extend_from_slice(&height.to_le_bytes());
        bytes.extend_from_slice(&[0; 12]);
        bytes.extend_from_slice(b"TEXB0001");
        bytes.push(0);
        bytes.extend_from_slice(&1_u32.to_le_bytes()); // image count
        bytes.extend_from_slice(&1_u32.to_le_bytes()); // mip count
        bytes.extend_from_slice(&width.to_le_bytes());
        bytes.extend_from_slice(&height.to_le_bytes());
        bytes.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        bytes.extend_from_slice(payload);
        bytes
    }

    fn append_texs_v3(
        bytes: &mut Vec<u8>,
        frame_width: u32,
        frame_height: u32,
        frames: &[(u32, f32, f32, f32, f32, f32)],
    ) {
        bytes.extend_from_slice(b"TEXS0003");
        bytes.push(0);
        bytes.extend_from_slice(&(frames.len() as u32).to_le_bytes());
        bytes.extend_from_slice(&frame_width.to_le_bytes());
        bytes.extend_from_slice(&frame_height.to_le_bytes());
        for &(image_index, duration, x, y, width, height) in frames {
            bytes.extend_from_slice(&image_index.to_le_bytes());
            bytes.extend_from_slice(&duration.to_le_bytes());
            bytes.extend_from_slice(&x.to_le_bytes());
            bytes.extend_from_slice(&y.to_le_bytes());
            bytes.extend_from_slice(&width.to_le_bytes());
            bytes.extend_from_slice(&0_f32.to_le_bytes());
            bytes.extend_from_slice(&0_f32.to_le_bytes());
            bytes.extend_from_slice(&height.to_le_bytes());
        }
    }

    #[test]
    fn reads_sprite_frames_after_mip_chain_without_scanning_compressed_pixels() {
        let mut bytes = tex_bytes(0, b"TEXB0003", 16, 16, &[0; 16]);
        let levels = bytes.len() - 16 - 20 - 4;
        bytes[levels..levels + 4].copy_from_slice(&3_u32.to_le_bytes());
        for edge in [8_u32, 4] {
            for field in [edge, edge, 1, edge * edge * 4, 8] {
                bytes.extend_from_slice(&field.to_le_bytes());
            }
            bytes.extend_from_slice(b"TEXS0003");
        }
        assert!(inspect_tex(&bytes).unwrap().animation.is_none());
        append_texs_v3(
            &mut bytes,
            5,
            5,
            &[(0, 0.1, 0., 0., 5., 5.), (0, 0.1, 5., 0., 5., 5.)],
        );
        let descriptor = inspect_tex(&bytes).unwrap();
        assert_eq!(descriptor.mipmap_count, Some(3));
        assert_eq!(descriptor.animation.unwrap().frames.len(), 2);
    }

    #[test]
    fn reads_bc3_metadata_without_decoding_the_payload() {
        let descriptor = inspect_tex(&tex_bytes(4, b"TEXB0004", 1920, 1080, &[0; 32])).unwrap();
        assert!(matches!(descriptor.format, TextureFormat::Bc3));
        assert_eq!(descriptor.mipmap_count, Some(4));
        assert_eq!(descriptor.width, 1920);
    }

    #[test]
    fn texi_clamp_flag_is_independent_of_other_flags() {
        for flags in [0u32, 1, 2, 3, 4] {
            let mut bytes = texb1_raw_rgba_bytes(1, 1, &[255; 4]);
            bytes[22..26].copy_from_slice(&flags.to_le_bytes());
            let tex = inspect_tex(&bytes).unwrap();
            assert_eq!(tex.clamp_uv, matches!(flags, 2 | 3));
        }
    }

    #[test]
    fn decodes_texb2_lz4_r8_with_its_legacy_header_layout() {
        let raw = [1_u8, 3, 5, 7, 11, 13, 17, 19];
        let bytes = texb2_lz4_r8_bytes(4, 2, 4, 2, &raw);
        let (descriptor, decoded) = decode_tex(&bytes).unwrap();
        assert_eq!(descriptor.block_version, "TEXB0002");
        assert!(descriptor.lz4_compressed);
        assert_eq!((descriptor.width, descriptor.height), (4, 2));
        let DecodedTexture::Channels { pixels, channels } = decoded else {
            panic!("expected R8 channels");
        };
        assert_eq!(channels, 1);
        assert_eq!(pixels, raw);
    }

    #[test]
    fn texb2_preserves_texi_content_extent_inside_padded_mip() {
        let raw = [127_u8; 8];
        let mut bytes = texb2_lz4_r8_bytes(4, 2, 4, 2, &raw);
        bytes[34..38].copy_from_slice(&3_u32.to_le_bytes());
        bytes[38..42].copy_from_slice(&1_u32.to_le_bytes());
        let (descriptor, decoded) = decode_tex(&bytes).unwrap();
        assert_eq!((descriptor.width, descriptor.height), (3, 1));
        assert_eq!(
            (descriptor.storage_width, descriptor.storage_height),
            (4, 2)
        );
        let DecodedTexture::Channels { pixels, .. } = decoded else {
            panic!("expected channels")
        };
        assert_eq!(pixels, raw); // padding remains available, only its UV window changes
        bytes[34..38].copy_from_slice(&5_u32.to_le_bytes());
        assert!(inspect_tex(&bytes).is_err());
    }

    #[test]
    fn decodes_texb1_raw_rgba_with_its_builtin_texture_layout() {
        let pixels = [
            255, 255, 255, 255, 127, 127, 0, 255, 0, 0, 0, 255, 32, 64, 96, 128,
        ];
        let bytes = texb1_raw_rgba_bytes(2, 2, &pixels);
        let (descriptor, decoded) = decode_tex(&bytes).unwrap();
        assert_eq!(descriptor.block_version, "TEXB0001");
        assert_eq!(descriptor.mipmap_count, Some(1));
        assert!(!descriptor.lz4_compressed);
        assert_eq!((descriptor.width, descriptor.height), (2, 2));
        let DecodedTexture::Rgba { pixels: decoded } = decoded else {
            panic!("expected rgba");
        };
        assert_eq!(decoded, pixels);
    }

    #[test]
    fn decodes_bc1_rgb565_pixels() {
        let payload = [0x00, 0xf8, 0xe0, 0x07, 0, 0, 0, 0];
        let (descriptor, decoded) = decode_tex(&tex_bytes(7, b"TEXB0004", 4, 4, &payload)).unwrap();
        let DecodedTexture::Rgba { pixels } = decoded else {
            panic!("expected rgba");
        };
        assert_eq!(&pixels[0..4], &[255, 0, 0, 255]);
        assert_eq!(pixels.len(), 4 * 4 * 4);
        assert_eq!(descriptor.channel_layout, "rgba");
    }

    #[test]
    fn decodes_bc3_alpha_and_color_blocks() {
        let payload = [
            0, 255, 0, 0, 0, 0, 0, 0, // alpha index zero => alpha0
            0x1f, 0x00, 0xe0, 0x07, 0, 0, 0, 0, // blue color0
        ];
        let (descriptor, decoded) = decode_tex(&tex_bytes(4, b"TEXB0004", 4, 4, &payload)).unwrap();
        let DecodedTexture::Rgba { pixels } = decoded else {
            panic!("expected rgba");
        };
        assert_eq!(&pixels[0..4], &[0, 0, 255, 0]);
        assert_eq!(descriptor.alpha_mode, "straight");
        assert_eq!(descriptor.color_space, "srgb");
    }

    #[test]
    fn rejects_a_payload_outside_the_container() {
        let mut bytes = tex_bytes(9, b"TEXB0003", 1, 2, &[0; 2]);
        bytes.pop();
        assert!(inspect_tex(&bytes).is_err());
    }

    #[test]
    fn preserves_embedded_image_bytes_and_mime() {
        let payload = [0x89, b'P', b'N', b'G', 13, 10, 26, 10, 1, 2, 3];
        let (_, decoded) = decode_tex(&tex_bytes(0, b"TEXB0004", 2, 2, &payload)).unwrap();
        let DecodedTexture::Embedded { bytes, mime } = decoded else {
            panic!("expected embedded image");
        };
        assert_eq!(bytes, payload);
        assert_eq!(mime, "image/png");
    }

    #[test]
    fn preserves_a_complete_mp4_and_rejects_truncated_or_false_signatures() {
        let payload =
            b"\x00\x00\x00\x10ftypisom\x00\x00\x00\x00\x00\x00\x00\x08moov\x00\x00\x00\x0cmdatdata";
        let (descriptor, decoded) = decode_tex(&tex_bytes(0, b"TEXB0003", 2, 2, payload)).unwrap();
        assert_eq!(descriptor.embedded_mime.as_deref(), Some("video/mp4"));
        assert_eq!(descriptor.alpha_mode, "opaque");
        let DecodedTexture::Embedded { bytes, mime } = decoded else {
            panic!("expected movie");
        };
        assert_eq!(bytes, payload);
        assert_eq!(mime, "video/mp4");
        assert!(!is_embedded_mp4(&payload[..payload.len() - 1]));
        assert!(!is_embedded_mp4(b"xxxxftypisomxxxxxxxxxxxxxxxx"));
    }

    #[test]
    fn detects_a_padded_transparent_particle_grid_without_filename_hints() {
        let (width, height) = (800u32, 300u32);
        let mut pixels = vec![0u8; width as usize * height as usize * 4];
        // Eight columns by three rows. Their outer dimensions are exactly
        // regular, while the cell content is deliberately inset/padded.
        for row in 0..3usize {
            for column in 0..8usize {
                for y in row * 100 + 25..row * 100 + 75 {
                    for x in column * 100 + 25..column * 100 + 75 {
                        let offset = (y * width as usize + x) * 4;
                        pixels[offset..offset + 4].copy_from_slice(&[32, 64, 96, 255]);
                    }
                }
            }
        }
        let mut png_bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut png_bytes, width, height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            encoder
                .write_header()
                .unwrap()
                .write_image_data(&pixels)
                .unwrap();
        }
        let descriptor = TextureDescriptor {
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
            payload_size: png_bytes.len() as u64,
            decompressed_size: None,
            channel_layout: "encoded".to_string(),
            color_space: "unknown".to_string(),
            alpha_mode: "embedded".to_string(),
            origin: "top-left".to_string(),
            embedded_mime: None,
            animation: None,
            animation_diagnostic: None,
            alpha_grid: None,
        };
        let grid = infer_embedded_alpha_grid(&descriptor, &png_bytes);
        assert_eq!(
            grid.as_ref()
                .map(|value| (value.columns, value.rows, value.frame_count)),
            Some((8, 3, 24))
        );
    }

    #[test]
    fn detects_a_regular_low_density_particle_grid_without_filename_hints() {
        let (width, height) = (512u32, 512u32);
        let (columns, rows) = (6usize, 6usize);
        let mut pixels = vec![0u8; width as usize * height as usize * 4];
        // Six-by-six leaves. Every cell is a similarly populated transparent
        // sprite, so the decoder can safely retain it as an atlas.
        for row in 0..rows {
            let y0 = row * height as usize / rows;
            let y1 = (row + 1) * height as usize / rows;
            for column in 0..columns {
                let x0 = column * width as usize / columns;
                let x1 = (column + 1) * width as usize / columns;
                // Keep the silhouette smaller than a 7×7 candidate cell so
                // an incorrect finer grid leaves empty cells.
                let inset_x = (x1 - x0) / 3;
                let inset_y = (y1 - y0) / 3;
                for y in y0 + inset_y..y0 + inset_y * 2 {
                    for x in x0 + inset_x..x0 + inset_x * 2 {
                        let offset = (y * width as usize + x) * 4;
                        pixels[offset..offset + 4].copy_from_slice(&[96, 160, 96, 255]);
                    }
                }
            }
        }
        let mut png_bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut png_bytes, width, height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            encoder
                .write_header()
                .unwrap()
                .write_image_data(&pixels)
                .unwrap();
        }
        let descriptor = TextureDescriptor {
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
            payload_size: png_bytes.len() as u64,
            decompressed_size: None,
            channel_layout: "encoded".to_string(),
            color_space: "unknown".to_string(),
            alpha_mode: "embedded".to_string(),
            origin: "top-left".to_string(),
            embedded_mime: None,
            animation: None,
            animation_diagnostic: None,
            alpha_grid: None,
        };
        let grid = infer_embedded_alpha_grid(&descriptor, &png_bytes);
        assert_eq!(
            grid.as_ref()
                .map(|value| (value.columns, value.rows, value.frame_count)),
            Some((6, 6, 36))
        );
    }

    #[test]
    fn accepts_sparse_edge_touching_alpha_but_rejects_a_denser_false_grid() {
        // Representative coverage values: a sparse leaf sheet may carry
        // alpha at cell edges, while an overly fine grid cuts through each
        // leaf and therefore has much denser boundary coverage.
        assert!(has_sparse_regular_alpha_coverage(
            10_240, 65_536, 718, 7_365
        ));
        assert!(!has_sparse_regular_alpha_coverage(
            15_000, 60_000, 2_624, 8_447
        ));
    }

    #[test]
    fn accepts_legacy_embedded_images_with_a_smaller_logical_extent() {
        let payload = [0x89, b'P', b'N', b'G', 13, 10, 26, 10, 1, 2, 3];
        let bytes = tex_bytes_with_extents(0, b"TEXB0003", 2048, 2048, 1920, 1280, &payload);
        let (descriptor, decoded) = decode_tex(&bytes).unwrap();
        assert_eq!((descriptor.width, descriptor.height), (1920, 1280));
        assert_eq!(
            (descriptor.storage_width, descriptor.storage_height),
            (2048, 2048)
        );
        assert!(matches!(decoded, DecodedTexture::Embedded { .. }));
    }

    #[test]
    fn preserves_r8_source_channel() {
        let payload = [1, 2, 3, 4];
        let (descriptor, decoded) = decode_tex(&tex_bytes(9, b"TEXB0004", 2, 2, &payload)).unwrap();
        let DecodedTexture::Channels { pixels, channels } = decoded else {
            panic!("expected channels");
        };
        assert_eq!(pixels, payload);
        assert_eq!(channels, 1);
        assert_eq!(descriptor.channel_layout, "r");
    }

    #[test]
    fn preserves_rg88_source_channels() {
        let payload = [1, 11, 2, 12, 3, 13, 4, 14];
        let (_, decoded) = decode_tex(&tex_bytes(8, b"TEXB0004", 2, 2, &payload)).unwrap();
        let DecodedTexture::Channels { pixels, channels } = decoded else {
            panic!("expected channels");
        };
        assert_eq!(pixels, payload);
        assert_eq!(channels, 2);
    }

    #[test]
    fn decodes_format_zero_raw_rgba_variant() {
        let payload = [
            255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 64, 255, 255, 255, 0,
        ];
        let (descriptor, decoded) = decode_tex(&tex_bytes(0, b"TEXB0004", 2, 2, &payload)).unwrap();
        let DecodedTexture::Rgba { pixels } = decoded else {
            panic!("expected rgba");
        };
        assert_eq!(pixels, payload);
        assert_eq!(descriptor.channel_layout, "rgba");
    }

    #[test]
    fn detects_a_raw_rgba_embedded_particle_grid() {
        let (width, height) = (512u32, 512u32);
        let (columns, rows) = (6usize, 6usize);
        let mut pixels = vec![0u8; width as usize * height as usize * 4];
        for row in 0..rows {
            let y0 = row * height as usize / rows;
            let y1 = (row + 1) * height as usize / rows;
            for column in 0..columns {
                let x0 = column * width as usize / columns;
                let x1 = (column + 1) * width as usize / columns;
                let inset_x = (x1 - x0) / 3;
                let inset_y = (y1 - y0) / 3;
                for y in y0 + inset_y..y0 + inset_y * 2 {
                    for x in x0 + inset_x..x0 + inset_x * 2 {
                        let offset = (y * width as usize + x) * 4;
                        pixels[offset..offset + 4].copy_from_slice(&[96, 160, 96, 255]);
                    }
                }
            }
        }
        let (descriptor, decoded) =
            decode_tex(&tex_bytes(0, b"TEXB0004", width, height, &pixels)).unwrap();
        assert!(matches!(decoded, DecodedTexture::Rgba { .. }));
        assert_eq!(
            descriptor.alpha_grid.as_ref().map(|value| (
                value.columns,
                value.rows,
                value.frame_count
            )),
            Some((6, 6, 36))
        );
    }

    #[test]
    fn reads_texs_v3_frame_rectangles_and_variable_durations() {
        let mut bytes = tex_bytes(9, b"TEXB0004", 8, 2, &[0; 16]);
        append_texs_v3(
            &mut bytes,
            4,
            2,
            &[(0, 0.03, 0.0, 0.0, 4.0, 2.0), (0, 0.07, 4.0, 0.0, 4.0, 2.0)],
        );
        let descriptor = inspect_tex(&bytes).unwrap();
        let animation = descriptor.animation.expect("TEXS animation");
        assert_eq!(animation.version, "TEXS0003");
        assert_eq!((animation.frame_width, animation.frame_height), (4, 2));
        assert_eq!(animation.frames.len(), 2);
        assert!((animation.total_duration - 0.1).abs() < 0.0001);
        assert_eq!(
            (animation.frames[1].x, animation.frames[1].width),
            (4.0, 4.0)
        );
        assert_eq!(animation.frames[1].duration, 0.07);
        assert!(descriptor.animation_diagnostic.is_none());
    }

    #[test]
    fn isolates_a_malformed_texs_tail_without_invalidating_base_texture() {
        let mut bytes = tex_bytes(9, b"TEXB0004", 2, 2, &[0; 4]);
        append_texs_v3(&mut bytes, 2, 2, &[(0, 0.03, 1.0, 0.0, 2.0, 2.0)]);
        let (descriptor, decoded) = decode_tex(&bytes).unwrap();
        assert!(descriptor.animation.is_none());
        assert!(descriptor
            .animation_diagnostic
            .as_deref()
            .is_some_and(|message| message.contains("超出纹理范围")));
        assert!(matches!(
            decoded,
            DecodedTexture::Channels { channels: 1, .. }
        ));
    }
}
