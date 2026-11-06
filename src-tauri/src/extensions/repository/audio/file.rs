use super::{
    fault,
    ledger::{Format, Partial, Publication, Task},
    Result,
};
use crate::desktop::native_file_identity;
use lofty::{
    file::{AudioFile, FileType},
    probe::Probe,
};
use std::{
    fs::{File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::Path,
};

pub(super) struct Writer {
    file: File,
    id: String,
    hasher: blake3::Hasher,
    pub bytes: u64,
}

fn disk(_: io::Error) -> crate::extensions::package::ThemeFault {
    fault("DISK_ERROR", "audio", "无法写入或同步音频临时文件")
}
fn changed() -> crate::extensions::package::ThemeFault {
    fault("RESTART_REQUIRED", "audio", "临时文件已变更，无法安全续传")
}
fn invalid() -> crate::extensions::package::ThemeFault {
    fault("INVALID_MEDIA", "audio", "文件内容与所选音频格式不符")
}

pub(super) fn protected_options() -> OpenOptions {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .mode(0o600);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    options
}

pub(super) fn regular_file(metadata: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return false;
        }
    }
    metadata.is_file()
}

impl Writer {
    pub fn open(task: &Task, total: u64) -> Result<Self> {
        let (part, _) = task.spec.paths()?;
        let directory = task.spec.directory.checked()?;
        if free_bytes(directory).map_err(disk)? < total.saturating_sub(task.downloaded) {
            return Err(fault("DISK_FULL", "audio", "下载目录可用空间不足"));
        }
        let mut options = protected_options();
        options.write(true);
        if task.partial.is_none() {
            if task.downloaded != 0 {
                return Err(changed());
            }
            options.create_new(true);
        }
        let mut file = options.open(&part).map_err(|error| match error.kind() {
            io::ErrorKind::AlreadyExists | io::ErrorKind::NotFound => changed(),
            _ => disk(error),
        })?;
        let metadata = file.metadata().map_err(disk)?;
        if !regular_file(&metadata) || metadata.len() < task.downloaded {
            return Err(changed());
        }
        task.spec.directory.checked()?;
        let id = native_file_identity(&file).map_err(disk)?;
        let mut hasher = blake3::Hasher::new();
        if let Some(expected) = &task.partial {
            if id != expected.file_id
                || io::copy(&mut (&mut file).take(task.downloaded), &mut hasher).map_err(disk)?
                    != task.downloaded
                || hasher.finalize().to_hex().as_str() != expected.hash
            {
                return Err(changed());
            }
            file.set_len(task.downloaded).map_err(disk)?;
        }
        file.seek(SeekFrom::Start(task.downloaded)).map_err(disk)?;
        Ok(Self {
            file,
            id,
            hasher,
            bytes: task.downloaded,
        })
    }

    pub fn write(&mut self, chunk: &[u8]) -> Result<()> {
        self.file.write_all(chunk).map_err(disk)?;
        self.hasher.update(chunk);
        self.bytes += chunk.len() as u64;
        Ok(())
    }

    pub fn checkpoint(&self) -> Result<Partial> {
        self.file.sync_data().map_err(disk)?;
        Ok(Partial {
            file_id: self.id.clone(),
            hash: self.hasher.finalize().to_hex().to_string(),
        })
    }

    pub fn finish(mut self, format: Format) -> Result<Publication> {
        let partial = self.checkpoint()?;
        let fragmented =
            format == Format::M4a && verify_audio_only_mp4(&mut self.file, self.bytes)?;
        self.file.seek(SeekFrom::Start(0)).map_err(disk)?;
        let probe = Probe::new(&mut self.file)
            .guess_file_type()
            .map_err(|_| invalid())?;
        let accepted = matches!(
            (format, probe.file_type()),
            (Format::Mp3, Some(FileType::Mpeg))
                | (Format::M4a, Some(FileType::Mp4))
                | (Format::Flac, Some(FileType::Flac))
                | (Format::Ogg, Some(FileType::Vorbis))
                | (Format::Opus, Some(FileType::Opus))
        );
        if !accepted {
            return Err(invalid());
        }
        let audio = probe.read().map_err(|_| invalid())?;
        let properties = audio.properties();
        if properties.duration().is_zero()
            && !(fragmented
                && properties.channels().is_some_and(|channels| channels > 0)
                && properties.sample_rate().is_some_and(|rate| rate > 0))
        {
            return Err(invalid());
        }
        Ok(Publication {
            bytes: self.bytes,
            hash: partial.hash,
            file_id: Some(partial.file_id),
        })
    }
}

fn discard_blocked() -> crate::extensions::package::ThemeFault {
    fault(
        "DISCARD_BLOCKED",
        "file",
        "无法确认临时文件归属或完成清理，请检查下载目录",
    )
}

fn verify_discard_file(path: &Path, task: &Task) -> Result<bool> {
    // Check the directory entry before opening so a symlink is never mistaken
    // for a missing file or opened as the task's target.
    match std::fs::symlink_metadata(path) {
        Ok(metadata) if regular_file(&metadata) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        _ => return Err(discard_blocked()),
    }
    let expected = task.partial.as_ref().ok_or_else(discard_blocked)?;
    let mut file = protected_options()
        .open(path)
        .map_err(|_| discard_blocked())?;
    let metadata = file.metadata().map_err(|_| discard_blocked())?;
    if !regular_file(&metadata)
        || metadata.len() < task.downloaded
        || metadata.len() > crate::extensions::worker::limits().download_max_bytes
        || native_file_identity(&file).map_err(|_| discard_blocked())? != expected.file_id
    {
        return Err(discard_blocked());
    }
    let mut hash = blake3::Hasher::new();
    if io::copy(&mut (&mut file).take(task.downloaded), &mut hash).map_err(|_| discard_blocked())?
        != task.downloaded
        || hash.finalize().to_hex().as_str() != expected.hash
    {
        return Err(discard_blocked());
    }
    Ok(true)
}

pub(super) fn discard_partial(task: &Task) -> Result<()> {
    let (part, _) = task.spec.paths()?;
    let staged = part.with_extension("discard");
    let mut staged_verified = verify_discard_file(&staged, task)?;
    if !staged_verified && verify_discard_file(&part, task)? {
        task.spec.directory.checked()?;
        // Stage without overwriting another file. Verify again after moving
        // before deleting anything at the staging path.
        move_without_replacing(&part, &staged).map_err(|_| discard_blocked())?;
        staged_verified = matches!(verify_discard_file(&staged, task), Ok(true));
        if !staged_verified {
            if task.spec.directory.checked().is_ok() {
                let _ = move_without_replacing(&staged, &part);
            }
            return Err(discard_blocked());
        }
    }
    task.spec.directory.checked()?;
    if staged_verified {
        match std::fs::remove_file(staged) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(discard_blocked()),
        }
    }
    #[cfg(unix)]
    File::open(task.spec.directory.checked()?)
        .and_then(|directory| directory.sync_all())
        .map_err(|_| discard_blocked())?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn move_without_replacing(from: &Path, to: &Path) -> io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let from = CString::new(from.as_os_str().as_bytes()).map_err(io::Error::other)?;
    let to = CString::new(to.as_os_str().as_bytes()).map_err(io::Error::other)?;
    // Both paths are NUL-terminated and within the checked download directory.
    if unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(windows)]
fn move_without_replacing(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};
    let from: Vec<u16> = from.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<u16> = to.as_os_str().encode_wide().chain(Some(0)).collect();
    // MOVEFILE_REPLACE_EXISTING is deliberately absent.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) } != 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[derive(Default)]
struct Mp4Layout {
    count: u16,
    audio: bool,
    movie_clock: bool,
    fragment_duration: bool,
    pending_fragment: bool,
    fragment_data: bool,
    media_data: bool,
}

// A fragmented MP4 can leave the track duration and sample table empty.
// Check for a movie-extends duration and actual fragment payload in that case.
fn verify_audio_only_mp4(file: &mut File, size: u64) -> Result<bool> {
    fn inspect(
        file: &mut File,
        mut cursor: u64,
        end: u64,
        depth: u8,
        layout: &mut Mp4Layout,
    ) -> Result<()> {
        while cursor < end {
            if layout.count >= 4096 || end - cursor < 8 {
                return Err(invalid());
            }
            layout.count += 1;
            file.seek(SeekFrom::Start(cursor)).map_err(disk)?;
            let mut header = [0; 8];
            file.read_exact(&mut header).map_err(|_| invalid())?;
            let mut length = u32::from_be_bytes(header[..4].try_into().unwrap()) as u64;
            let mut header_size = 8;
            if length == 1 {
                let mut extended = [0; 8];
                file.read_exact(&mut extended).map_err(|_| invalid())?;
                length = u64::from_be_bytes(extended);
                header_size = 16;
            } else if length == 0 {
                length = end - cursor;
            }
            if length < header_size || length > end - cursor {
                return Err(invalid());
            }
            match (depth, &header[4..]) {
                (0, b"moov") | (1, b"trak") | (2, b"mdia") => inspect(
                    file,
                    cursor + header_size,
                    cursor + length,
                    depth + 1,
                    layout,
                )?,
                (1, b"mvex") => inspect(file, cursor + header_size, cursor + length, 4, layout)?,
                (1, b"mvhd") if length >= header_size + 16 => {
                    let mut prefix = [0; 24];
                    let available = (length - header_size).min(prefix.len() as u64) as usize;
                    file.read_exact(&mut prefix[..available])
                        .map_err(|_| invalid())?;
                    layout.movie_clock |= match prefix[0] {
                        0 => prefix[12..16] != [0; 4],
                        1 if available >= 24 => prefix[20..24] != [0; 4],
                        _ => false,
                    };
                }
                (4, b"mehd") => {
                    let payload = length - header_size;
                    let mut duration = [0; 12];
                    if !matches!(payload, 8 | 12) {
                        return Err(invalid());
                    }
                    file.read_exact(&mut duration[..payload as usize])
                        .map_err(|_| invalid())?;
                    layout.fragment_duration |= matches!((duration[0], payload), (0, 8) | (1, 12))
                        && duration[4..payload as usize].iter().any(|byte| *byte != 0);
                }
                (0, b"moof") => {
                    if layout.pending_fragment || length == header_size {
                        return Err(invalid());
                    }
                    layout.pending_fragment = true;
                }
                (0, b"mdat") if length > header_size => {
                    layout.media_data = true;
                    layout.fragment_data |= layout.pending_fragment;
                    layout.pending_fragment = false;
                }
                (3, b"hdlr") if length >= header_size + 12 => {
                    let mut handler = [0; 12];
                    file.read_exact(&mut handler).map_err(|_| invalid())?;
                    if &handler[8..] == b"vide" {
                        return Err(invalid());
                    }
                    layout.audio |= &handler[8..] == b"soun";
                }
                _ => {}
            }
            cursor += length;
        }
        Ok(())
    }
    let mut layout = Mp4Layout::default();
    inspect(file, 0, size, 0, &mut layout)?;
    if layout.audio && layout.media_data && !layout.pending_fragment {
        Ok(layout.movie_clock && layout.fragment_duration && layout.fragment_data)
    } else {
        Err(invalid())
    }
}

#[cfg(unix)]
pub(super) fn directory_identity(path: &Path) -> io::Result<String> {
    use std::os::unix::fs::MetadataExt;
    let metadata = std::fs::symlink_metadata(path)?;
    if !metadata.is_dir() {
        return Err(io::Error::other("download target is not a directory"));
    }
    Ok(format!("{}:{}", metadata.dev(), metadata.ino()))
}

#[cfg(windows)]
pub(super) fn directory_identity(path: &Path) -> io::Result<String> {
    native_file_identity(&open_directory(path)?)
}

#[cfg(windows)]
fn open_directory(path: &Path) -> io::Result<File> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
    };
    let directory = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let metadata = directory.metadata()?;
    if !metadata.is_dir() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::Error::other("download target is not a regular directory"));
    }
    Ok(directory)
}

#[cfg(unix)]
pub(super) fn volume_disallows_hard_links(path: &Path) -> bool {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let Ok(path) = CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    // An explicit limit of one link excludes atomic publication by hard link.
    // A failed or indeterminate query leaves the normal publication check in place.
    (unsafe { libc::pathconf(path.as_ptr(), libc::_PC_LINK_MAX) }) == 1
}

#[cfg(windows)]
pub(super) fn volume_disallows_hard_links(path: &Path) -> bool {
    use std::{os::windows::io::AsRawHandle, ptr::null_mut};
    use windows_sys::Win32::Storage::FileSystem::GetVolumeInformationByHandleW;
    // Documented value of FILE_SUPPORTS_HARD_LINKS in the Win32 volume flags.
    const FILE_SUPPORTS_HARD_LINKS: u32 = 0x0040_0000;
    let Ok(directory) = open_directory(path) else {
        return false;
    };
    let mut flags = 0;
    let known = unsafe {
        GetVolumeInformationByHandleW(
            directory.as_raw_handle(), null_mut(), 0, null_mut(), null_mut(), &mut flags, null_mut(), 0,
        )
    } != 0;
    known && flags & FILE_SUPPORTS_HARD_LINKS == 0
}

#[cfg(unix)]
fn free_bytes(path: &Path) -> io::Result<u64> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(path.as_os_str().as_bytes()).map_err(io::Error::other)?;
    let mut info = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // statvfs initializes the buffer on success.
    if unsafe { libc::statvfs(path.as_ptr(), info.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    let info = unsafe { info.assume_init() };
    Ok((info.f_bavail as u64).saturating_mul(info.f_frsize as u64))
}

#[cfg(windows)]
fn free_bytes(path: &Path) -> io::Result<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut free = 0;
    // The input is a NUL-terminated wide path and free is a live output.
    if unsafe {
        GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(free)
}
