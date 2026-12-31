//! Fragmented M4A can have zero track duration (mdhd) and a valid movie
//! duration (mvhd). Walk container headers only, never read the audio payload.
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

fn find_box(file: &mut File, mut start: u64, end: u64, kind: &[u8; 4]) -> Option<(u64, u64)> {
    for _ in 0..512 {
        if end.checked_sub(start)? < 8 {
            return None;
        }
        file.seek(SeekFrom::Start(start)).ok()?;
        let mut header = [0; 8];
        file.read_exact(&mut header).ok()?;
        let (size, offset) = match u32::from_be_bytes(header[..4].try_into().ok()?) {
            0 => (end - start, 8),
            1 => {
                if end - start < 16 {
                    return None;
                }
                let mut extended = [0; 8];
                file.read_exact(&mut extended).ok()?;
                (u64::from_be_bytes(extended), 16)
            }
            size => (u64::from(size), 8),
        };
        if size < offset || size > end - start {
            return None;
        }
        if &header[4..] == kind {
            return Some((start + offset, start + size));
        }
        start += size;
    }
    None
}

pub(super) fn read(path: &Path) -> Option<u64> {
    if !path.extension()?.to_str()?.eq_ignore_ascii_case("m4a") {
        return None;
    }
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let (start, end) = find_box(&mut file, 0, len, b"moov")?;
    let (start, end) = find_box(&mut file, start, end, b"mvhd")?;
    let mut data = [0u8; 32];
    let n = (end - start).min(32) as usize;
    file.read_exact(&mut data[..n]).ok()?;
    let (offset, ticks) = match data[0] {
        0 if n >= 20 => {
            let ticks = u32::from_be_bytes(data[16..20].try_into().ok()?);
            if ticks == u32::MAX {
                return None;
            }
            (12, u64::from(ticks))
        }
        1 if n >= 32 => (20, u64::from_be_bytes(data[24..32].try_into().ok()?)),
        _ => return None,
    };
    let scale = u32::from_be_bytes(data[offset..offset + 4].try_into().ok()?);
    let ms = ticks.checked_mul(1000)?.checked_div(scale.into())?;
    (ms > 0 && ms <= i64::MAX as u64).then_some(ms)
}
