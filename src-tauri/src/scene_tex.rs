use std::{fs, io::BufWriter, path::Path};

use serde::{Deserialize, Serialize};

const MAX_TEXTURE_DIMENSION: u32 = 16_384;
const MAX_TEXTURE_PAYLOAD: u64 = 512 * 1024 * 1024;
const MAX_DEBUG_PREVIEW_BYTES: u64 = 512 * 1024 * 1024;
pub const DECODER_SCHEMA_VERSION: u32 = 3;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextureDescriptor {
    pub container_version: String,
    pub image_version: String,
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
    skip(&mut offset, 4, bytes.len(), "纹理保留字段")?;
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
    skip(&mut offset, 12, bytes.len(), "纹理尺寸保留字段")?;
    let block_version = read_version(bytes, &mut offset, "TEXB")?;
    if !block_version.starts_with("TEXB") {
        return Err(format!("不支持的 TEX 数据头：{block_version}"));
    }
    skip(&mut offset, 1, bytes.len(), "TEXB 分隔符")?;
    let image_count = read_u32(bytes, &mut offset, "图像数量")?;
    skip(&mut offset, 8, bytes.len(), "图像保留字段")?;
    let mipmap_count = block_version
        .ends_with('4')
        .then(|| read_u32(bytes, &mut offset, "mipmap 数量"))
        .transpose()?;
    let width = read_u32(bytes, &mut offset, "纹理逻辑宽度")?;
    let height = read_u32(bytes, &mut offset, "纹理逻辑高度")?;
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
    let lz4_compressed = read_u32(bytes, &mut offset, "LZ4 标志")? == 1;
    let decompressed_size = read_u32(bytes, &mut offset, "解压后大小")? as u64;
    let payload_size = read_u32(bytes, &mut offset, "数据大小")? as u64;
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
    Ok((
        TextureDescriptor {
            container_version,
            image_version,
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
    } else {
        None
    }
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
            Ok((descriptor, DecodedTexture::Rgba { pixels: payload }))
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

    #[test]
    fn reads_bc3_metadata_without_decoding_the_payload() {
        let descriptor = inspect_tex(&tex_bytes(4, b"TEXB0004", 1920, 1080, &[0; 32])).unwrap();
        assert!(matches!(descriptor.format, TextureFormat::Bc3));
        assert_eq!(descriptor.mipmap_count, Some(4));
        assert_eq!(descriptor.width, 1920);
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
}
