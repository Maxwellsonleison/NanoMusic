use serde::{Deserialize, Serialize};

const MAX_TEXTURE_DIMENSION: u32 = 16_384;
const MAX_TEXTURE_PAYLOAD: u64 = 512 * 1024 * 1024;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextureDescriptor {
    pub container_version: String,
    pub image_version: String,
    pub block_version: String,
    pub width: u32,
    pub height: u32,
    pub format: TextureFormat,
    pub image_count: u32,
    pub mipmap_count: Option<u32>,
    pub lz4_compressed: bool,
    pub payload_size: u64,
    pub decompressed_size: Option<u64>,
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
pub fn inspect_tex(bytes: &[u8]) -> Result<TextureDescriptor, String> {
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
    let width = read_u32(bytes, &mut offset, "纹理宽度")?;
    let height = read_u32(bytes, &mut offset, "纹理高度")?;
    if width == 0 || height == 0 || width > MAX_TEXTURE_DIMENSION || height > MAX_TEXTURE_DIMENSION
    {
        return Err(format!("纹理尺寸不合法：{width}×{height}"));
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
    skip(&mut offset, 8, bytes.len(), "mipmap 保留字段")?;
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
    Ok(TextureDescriptor {
        container_version,
        image_version,
        block_version,
        width,
        height,
        format,
        image_count,
        mipmap_count,
        lz4_compressed,
        payload_size,
        decompressed_size: lz4_compressed.then_some(decompressed_size),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tex_header(format: u32, block_version: &[u8; 8], payload_size: u32) -> Vec<u8> {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"TEXV0005");
        bytes.push(0);
        bytes.extend_from_slice(b"TEXI0002");
        bytes.push(0);
        bytes.extend_from_slice(&format.to_le_bytes());
        bytes.extend_from_slice(&[0; 4]);
        bytes.extend_from_slice(&1920_u32.to_le_bytes());
        bytes.extend_from_slice(&1080_u32.to_le_bytes());
        bytes.extend_from_slice(&[0; 12]);
        bytes.extend_from_slice(block_version);
        bytes.push(0);
        bytes.extend_from_slice(&1_u32.to_le_bytes());
        bytes.extend_from_slice(&[0; 8]);
        if block_version.ends_with(b"4") {
            bytes.extend_from_slice(&4_u32.to_le_bytes());
        }
        bytes.extend_from_slice(&[0; 8]);
        bytes.extend_from_slice(&0_u32.to_le_bytes());
        bytes.extend_from_slice(&0_u32.to_le_bytes());
        bytes.extend_from_slice(&payload_size.to_le_bytes());
        bytes.extend(std::iter::repeat_n(0, payload_size as usize));
        bytes
    }

    #[test]
    fn reads_bc3_metadata_without_decoding_the_payload() {
        let descriptor = inspect_tex(&tex_header(4, b"TEXB0004", 32)).unwrap();
        assert!(matches!(descriptor.format, TextureFormat::Bc3));
        assert_eq!(descriptor.mipmap_count, Some(4));
        assert_eq!(descriptor.width, 1920);
    }

    #[test]
    fn rejects_a_payload_outside_the_container() {
        let mut bytes = tex_header(9, b"TEXB0003", 2);
        bytes.pop();
        assert!(inspect_tex(&bytes).is_err());
    }
}
