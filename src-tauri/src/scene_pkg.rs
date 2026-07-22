use std::{
    fs::{self, File},
    io::{self, BufReader, BufWriter, Read, Seek, SeekFrom, Write},
    path::{Component, Path, PathBuf},
};

use serde::{Deserialize, Serialize};

const MAX_MAGIC_BYTES: usize = 64;
const MAX_ENTRY_COUNT: usize = 200_000;
const MAX_PATH_BYTES: usize = 16 * 1024;
const MAX_EXTRACTED_BYTES: u64 = 8 * 1024 * 1024 * 1024;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PkgEntry {
    pub path: String,
    pub offset: u64,
    pub size: u64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PkgManifest {
    pub magic: String,
    pub entries: Vec<PkgEntry>,
}

fn invalid(message: impl Into<String>) -> String {
    format!("无效的 Wallpaper Engine PKG：{}", message.into())
}

fn read_i32(reader: &mut impl Read, field: &str) -> Result<i32, String> {
    let mut bytes = [0_u8; 4];
    reader
        .read_exact(&mut bytes)
        .map_err(|error| format!("读取 {field} 失败：{error}"))?;
    Ok(i32::from_le_bytes(bytes))
}

fn read_len_string(reader: &mut impl Read, maximum: usize, field: &str) -> Result<String, String> {
    let length = read_i32(reader, &format!("{field} 长度"))?;
    if length < 0 || length as usize > maximum {
        return Err(invalid(format!("{field} 长度不合法：{length}")));
    }
    let mut bytes = vec![0_u8; length as usize];
    reader
        .read_exact(&mut bytes)
        .map_err(|error| format!("读取 {field} 失败：{error}"))?;
    String::from_utf8(bytes).map_err(|_| invalid(format!("{field} 不是 UTF-8")))
}

fn is_windows_device_name(value: &str) -> bool {
    let base = value
        .split('.')
        .next()
        .unwrap_or(value)
        .to_ascii_uppercase();
    matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (base.len() == 4
            && (base.starts_with("COM") || base.starts_with("LPT"))
            && matches!(base.as_bytes()[3], b'1'..=b'9'))
}

pub fn safe_output_path(root: &Path, raw_path: &str) -> Result<PathBuf, String> {
    if raw_path.is_empty() || raw_path.contains('\0') {
        return Err(invalid("包内路径为空或包含 NUL"));
    }
    let normalized = raw_path.replace('\\', "/");
    let path = Path::new(&normalized);
    if path.is_absolute() {
        return Err(invalid(format!("不允许绝对路径：{raw_path}")));
    }

    let mut output = root.to_path_buf();
    let mut count = 0;
    for component in path.components() {
        match component {
            Component::Normal(name) => {
                let text = name.to_string_lossy();
                if text.is_empty() || text.contains(':') || is_windows_device_name(&text) {
                    return Err(invalid(format!("不安全的路径段：{raw_path}")));
                }
                output.push(name);
                count += 1;
            }
            _ => return Err(invalid(format!("不安全的包内路径：{raw_path}"))),
        }
    }
    if count == 0 {
        return Err(invalid("包内路径为空"));
    }
    Ok(output)
}

pub fn extract_pkg(pkg_path: &Path, output_dir: &Path) -> Result<PkgManifest, String> {
    let file = File::open(pkg_path).map_err(|error| format!("无法打开 scene.pkg：{error}"))?;
    let package_length = file
        .metadata()
        .map_err(|error| format!("无法读取 scene.pkg 信息：{error}"))?
        .len();
    let mut reader = BufReader::new(file);

    let magic = read_len_string(&mut reader, MAX_MAGIC_BYTES, "魔数")?;
    if !magic.starts_with("PKGV") {
        return Err(invalid(format!("不支持的魔数：{magic}")));
    }

    let entry_count = read_i32(&mut reader, "文件数量")?;
    if entry_count < 0 || entry_count as usize > MAX_ENTRY_COUNT {
        return Err(invalid(format!("文件数量不合法：{entry_count}")));
    }

    let mut entries = Vec::with_capacity(entry_count as usize);
    let mut total_size = 0_u64;
    for _ in 0..entry_count {
        let path = read_len_string(&mut reader, MAX_PATH_BYTES, "文件路径")?;
        let offset = read_i32(&mut reader, "文件偏移")?;
        let size = read_i32(&mut reader, "文件大小")?;
        if offset < 0 || size < 0 {
            return Err(invalid(format!("文件偏移或大小为负数：{path}")));
        }
        total_size = total_size
            .checked_add(size as u64)
            .ok_or_else(|| invalid("文件总大小溢出"))?;
        if total_size > MAX_EXTRACTED_BYTES {
            return Err(invalid("解包总大小超过 8 GiB 限制"));
        }
        entries.push(PkgEntry {
            path,
            offset: offset as u64,
            size: size as u64,
        });
    }

    let data_start = reader
        .stream_position()
        .map_err(|error| format!("读取数据区偏移失败：{error}"))?;
    for entry in &entries {
        let start = data_start
            .checked_add(entry.offset)
            .ok_or_else(|| invalid("文件偏移溢出"))?;
        let end = start
            .checked_add(entry.size)
            .ok_or_else(|| invalid("文件大小溢出"))?;
        if end > package_length {
            return Err(invalid(format!("文件超出包范围：{}", entry.path)));
        }
        safe_output_path(output_dir, &entry.path)?;
    }

    fs::create_dir_all(output_dir).map_err(|error| format!("无法创建解包目录：{error}"))?;
    for entry in &entries {
        let output_path = safe_output_path(output_dir, &entry.path)?;
        if let Some(parent) = output_path.parent() {
            fs::create_dir_all(parent).map_err(|error| format!("无法创建资源目录：{error}"))?;
        }
        reader
            .seek(SeekFrom::Start(data_start + entry.offset))
            .map_err(|error| format!("定位资源数据失败：{error}"))?;
        let output =
            File::create(&output_path).map_err(|error| format!("无法创建资源文件：{error}"))?;
        let mut writer = BufWriter::new(output);
        let copied = io::copy(&mut reader.by_ref().take(entry.size), &mut writer)
            .map_err(|error| format!("解包 {} 失败：{error}", entry.path))?;
        if copied != entry.size {
            return Err(invalid(format!("资源数据不完整：{}", entry.path)));
        }
        writer
            .flush()
            .map_err(|error| format!("写入资源文件失败：{error}"))?;
    }

    Ok(PkgManifest { magic, entries })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> PathBuf {
        let value = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("nanomusic-scene-pkg-{name}-{value}"))
    }

    fn write_package(path: &Path, entries: &[(&str, &[u8])]) {
        let magic = b"PKGV0005";
        let mut header = Vec::new();
        header.extend_from_slice(&(magic.len() as i32).to_le_bytes());
        header.extend_from_slice(magic);
        header.extend_from_slice(&(entries.len() as i32).to_le_bytes());
        let mut offset = 0_i32;
        for (name, bytes) in entries {
            header.extend_from_slice(&(name.len() as i32).to_le_bytes());
            header.extend_from_slice(name.as_bytes());
            header.extend_from_slice(&offset.to_le_bytes());
            header.extend_from_slice(&(bytes.len() as i32).to_le_bytes());
            offset += bytes.len() as i32;
        }
        for (_, bytes) in entries {
            header.extend_from_slice(bytes);
        }
        fs::write(path, header).unwrap();
    }

    #[test]
    fn extracts_entries_using_the_data_section_offset() {
        let root = temp_dir("extract");
        fs::create_dir_all(&root).unwrap();
        let package = root.join("scene.pkg");
        write_package(
            &package,
            &[
                ("scene.json", br#"{"objects":[]}"#),
                ("materials/a.tex", b"texture"),
            ],
        );
        let output = root.join("out");

        let manifest = extract_pkg(&package, &output).unwrap();
        assert_eq!(manifest.magic, "PKGV0005");
        assert_eq!(manifest.entries.len(), 2);
        assert_eq!(
            fs::read_to_string(output.join("scene.json")).unwrap(),
            r#"{"objects":[]}"#
        );
        assert_eq!(
            fs::read(output.join("materials/a.tex")).unwrap(),
            b"texture"
        );

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_path_traversal_and_windows_devices() {
        let root = Path::new("C:/cache");
        assert!(safe_output_path(root, "../outside").is_err());
        assert!(safe_output_path(root, "C:/outside").is_err());
        assert!(safe_output_path(root, "NUL/file").is_err());
        assert!(safe_output_path(root, "textures/file.png").is_ok());
    }
}
