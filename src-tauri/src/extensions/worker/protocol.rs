use super::{limits, Fault};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::io::{Read, Write};

pub const PROTOCOL: u8 = 1;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Identity {
    pub protocol: u8,
    pub package_epoch: u64,
    pub worker_session_id: String,
    pub request_id: String,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub enum Operation {
    Ready,
    #[serde(rename = "lyrics.search")]
    LyricsSearch,
    #[serde(rename = "lyrics.fetch")]
    LyricsFetch,
    #[serde(rename = "download.resolve")]
    DownloadResolve,
    #[serde(rename = "download.prepare")]
    DownloadPrepare,
    #[serde(rename = "download.refresh")]
    DownloadRefresh,
}

impl Operation {
    pub fn handler(self) -> Option<&'static str> {
        match self {
            Self::Ready => None,
            Self::LyricsSearch => Some("lyrics.search"),
            Self::LyricsFetch => Some("lyrics.fetch"),
            Self::DownloadResolve => Some("download.resolve"),
            Self::DownloadPrepare => Some("download.prepare"),
            Self::DownloadRefresh => Some("download.refresh"),
        }
    }

    pub fn result_limit(self) -> usize {
        if matches!(self, Self::LyricsFetch) {
            // JSON can escape a single text byte as six wire bytes.
            let envelope = br#"{"format":"lrc","content":""}"#.len();
            limits().lyrics_bytes * 6 + envelope
        } else {
            limits().content_bytes
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Sources {
    pub lyrics: bool,
    pub audio: bool,
}

impl Sources {
    pub fn allows(self, op: Operation) -> bool {
        match op {
            Operation::Ready => self.lyrics || self.audio,
            Operation::LyricsSearch | Operation::LyricsFetch => self.lyrics,
            _ => self.audio,
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub identity: Identity,
    pub host_api_minor: u32,
    pub operation: Operation,
    pub sources: Sources,
    pub budget_ms: u64,
    pub network: bool,
    pub settings: serde_json::Value,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NetworkOperation {
    Get,
    Redirect,
}

impl NetworkOperation {
    pub(crate) fn available(minor: u32) -> impl Iterator<Item = (&'static str, Self)> {
        [("get", Self::Get), ("redirect", Self::Redirect)]
            .into_iter()
            .filter(move |(_, method)| method.allowed(minor))
    }

    pub(super) fn allowed(self, host_api_minor: u32) -> bool {
        match self {
            Self::Get => true,
            Self::Redirect => host_api_minor >= 1,
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Reply {
    Ready {
        identity: Identity,
    },
    Result {
        identity: Identity,
        bytes: usize,
    },
    Network {
        identity: Identity,
        index: u32,
        operation: NetworkOperation,
        url: String,
    },
    Failed {
        identity: Identity,
        fault: Fault,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NetworkReply {
    pub identity: Identity,
    pub index: u32,
    pub bytes: usize,
    pub fault: Option<Fault>,
}

pub fn encode_control(value: &impl Serialize) -> Result<Vec<u8>, Fault> {
    let data = serde_json::to_vec(value).map_err(|_| Fault::Protocol)?;
    check_len(data.len(), limits().control_bytes)?;
    Ok(data)
}

pub fn decode_control<T: DeserializeOwned>(bytes: &[u8]) -> Result<T, Fault> {
    serde_json::from_slice(bytes).map_err(|_| Fault::Protocol)
}

pub fn check_len(length: usize, max: usize) -> Result<(), Fault> {
    if length == 0 || length > max {
        Err(Fault::ResourceLimit)
    } else {
        Ok(())
    }
}

pub fn read_frame(reader: &mut impl Read, max: usize) -> Result<Vec<u8>, Fault> {
    let mut length = [0; 4];
    reader
        .read_exact(&mut length)
        .map_err(|_| Fault::Protocol)?;
    let length = u32::from_be_bytes(length) as usize;
    check_len(length, max)?;
    let mut bytes = vec![0; length];
    reader.read_exact(&mut bytes).map_err(|_| Fault::Protocol)?;
    Ok(bytes)
}

pub fn write_frame(writer: &mut impl Write, bytes: &[u8]) -> Result<(), Fault> {
    let length = u32::try_from(bytes.len()).map_err(|_| Fault::ResourceLimit)?;
    writer
        .write_all(&length.to_be_bytes())
        .map_err(|_| Fault::Protocol)?;
    writer.write_all(bytes).map_err(|_| Fault::Protocol)?;
    writer.flush().map_err(|_| Fault::Protocol)
}
