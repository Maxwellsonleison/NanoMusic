//! Shared by NSIS and normal UI startup, before Tauri creates any windows.
use std::{
    env,
    ffi::OsString,
    fs,
    mem::size_of,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::MetadataExt,
    },
    path::{Path, PathBuf},
    ptr::null_mut,
};
use windows_sys::Win32::{
    Security::WinTrust::*,
    Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT,
    UI::Shell::{SHGetFolderPathW, CSIDL_PROGRAM_FILESX86},
};

const FOLDER: &str = "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER";

#[derive(Debug, PartialEq)]
#[repr(i32)]
enum Runtime {
    System = 0,
    Local = 10,
    Missing = 20,
    InvalidOverride = 21,
}

pub fn prepare() {
    let probe = env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--nanomusic-webview2-check");
    let runtime = resolve();
    if probe {
        std::process::exit(runtime as i32);
    }
    // Leave error reporting to Tauri if recovery failed. Never start an installer
    // on ordinary launches, and re-evaluate Evergreen on every new launch.
}

fn resolve() -> Runtime {
    if tauri::webview_version().is_ok_and(|version| !version.trim().is_empty()) {
        return Runtime::System;
    }
    if env::var_os(FOLDER).is_some() {
        return Runtime::InvalidOverride;
    }
    let Some((version, folder)) = machine_runtime() else {
        return Runtime::Missing;
    };
    // Windows process environment only. Do not edit EdgeUpdate registration.
    env::set_var(FOLDER, &folder);
    if tauri::webview_version().is_ok_and(|v| parse_version(&v) == Some(version)) {
        return Runtime::Local;
    }
    env::remove_var(FOLDER);
    Runtime::Missing
}

fn parse_version(name: &str) -> Option<[u32; 4]> {
    let mut parts = name.split('.');
    let mut version = [0; 4];
    for field in &mut version {
        let part = parts.next()?;
        *field = part.parse().ok()?;
        if field.to_string() != part {
            return None;
        }
    }
    (parts.next().is_none() && version[0] > 0).then_some(version)
}

fn plain_path(path: &Path, directory: bool) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| {
        m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
            && if directory { m.is_dir() } else { m.is_file() }
    })
}

fn machine_runtime() -> Option<([u32; 4], PathBuf)> {
    let mut buffer = [0u16; 260];
    // SAFETY: SHGetFolderPathW receives a writable MAX_PATH buffer.
    if unsafe {
        SHGetFolderPathW(
            null_mut(),
            CSIDL_PROGRAM_FILESX86 as i32,
            null_mut(),
            0,
            buffer.as_mut_ptr(),
        )
    } != 0
    {
        return None;
    }
    let end = buffer.iter().position(|c| *c == 0)?;
    let mut base = PathBuf::from(OsString::from_wide(&buffer[..end]));
    if !base.is_absolute() || !plain_path(&base, true) {
        return None;
    }
    for part in ["Microsoft", "EdgeWebView", "Application"] {
        base.push(part);
        if !plain_path(&base, true) {
            return None;
        }
    }
    // Never silently downgrade to an older build when the newest is incomplete.
    let (version, dir) = fs::read_dir(base)
        .ok()?
        .flatten()
        .filter_map(|entry| Some((parse_version(entry.file_name().to_str()?)?, entry.path())))
        .max_by_key(|(v, _)| *v)?;
    let arch = match env::consts::ARCH {
        "x86_64" => "x64",
        "x86" => "x86",
        "aarch64" => "arm64",
        _ => return None,
    };
    let embedded = dir.join("EBWebView");
    let native = embedded.join(arch);
    (plain_path(&dir, true)
        && plain_path(&embedded, true)
        && plain_path(&native, true)
        && trusted_file(&dir.join("msedgewebview2.exe"))
        && trusted_file(&native.join("EmbeddedBrowserWebView.dll")))
    .then_some((version, dir))
}

fn trusted_file(path: &Path) -> bool {
    if !plain_path(path, false) {
        return false;
    }
    let wide: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut file = WINTRUST_FILE_INFO {
        cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: wide.as_ptr(),
        ..Default::default()
    };
    let mut data = WINTRUST_DATA {
        cbStruct: size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut file },
        dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL,
        ..Default::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    // SAFETY: file and its terminated path live until the synchronous check returns.
    unsafe {
        WinVerifyTrust(
            null_mut(),
            &mut action,
            (&mut data as *mut WINTRUST_DATA).cast(),
        ) == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_canonical_evergreen_directories() {
        for name in [
            "",
            "0.0.0.0",
            "159.0.1",
            "159.0.1.1.deleting",
            "159.0.01.1",
            "+159.0.1.1",
            "159.0.1.1 beta",
            "159.0.1.4294967296",
        ] {
            assert_eq!(parse_version(name), None, "{name}");
        }
        assert_eq!(parse_version("159.0.4402.78"), Some([159, 0, 4402, 78]));
        assert!(parse_version("160.0.1.10") > parse_version("160.0.1.9"));
    }
}
