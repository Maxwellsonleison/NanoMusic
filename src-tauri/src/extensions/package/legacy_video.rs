//! Bounded MP4 metadata inspection for historical offline fixtures only.
use super::{fault, Result};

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
pub(super) fn inspect_mp4(bytes: &[u8]) -> Result<(u32, u32, f64)> {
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
