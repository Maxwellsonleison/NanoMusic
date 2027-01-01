//! Experimental, capability-free guest ABI. Only the worker instantiates Wasm.
mod guest;
#[cfg(windows)]
mod isolation;
mod pipeline;
mod process;
pub use pipeline::{Chain, Decoder, Metrics, Node};
pub use process::{run_worker, Worker};

use base64::{engine::general_purpose::STANDARD, Engine};
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};

pub type Result<T> = std::result::Result<T, &'static str>;
pub const MAX_PACKAGE: usize = 192 * 1024;
const MAX_MODULE: usize = 128 * 1024;
pub const BLOCK: usize = 1024;
pub const LOOKAHEAD: usize = 256;
pub const INPUT: usize = 16384;
const OUTPUT: usize = (BLOCK + LOOKAHEAD) * 8;
pub const ABI: u32 = 1;
pub const PLATFORM: &str = "windows-x86_64";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Role {
    #[serde(rename = "audio.processor")]
    Processor,
    #[serde(rename = "audio.backend")]
    Backend,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Manifest {
    pub abi: u32,
    pub id: String,
    pub name: String,
    pub author: String,
    pub revision: u32,
    pub role: Role,
    pub platform: String,
    pub rates: Vec<u32>,
    pub lookahead: u32,
    pub config_version: u32,
}

impl Manifest {
    pub fn check(&self) -> Result<()> {
        let label = |v: &str| {
            !v.trim().is_empty()
                && v.len() <= 96
                && !v.chars().any(|c| {
                    c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
                })
        };
        if self.abi != ABI || self.config_version != 1 || self.platform != PLATFORM {
            return Err("unsupported-abi");
        }
        if self.id.len() > 64
            || !self.id.contains('.')
            || self.id.split('.').any(|part| {
                !part.starts_with(|c: char| c.is_ascii_lowercase())
                    || !part
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            })
            || !label(&self.author)
            || !label(&self.name)
            || self.revision == 0
        {
            return Err("invalid-manifest");
        }
        if self.rates.is_empty()
            || self.rates.len() > 3
            || self
                .rates
                .iter()
                .enumerate()
                .any(|(i, r)| self.rates[..i].contains(r))
            || self
                .rates
                .iter()
                .any(|r| !matches!(r, 44100 | 48000 | 96000))
            || self.lookahead > LOOKAHEAD as u32
            || self.role == Role::Backend && self.lookahead != 0
        {
            return Err("unsupported-format");
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Envelope {
    pub manifest: Manifest,
    pub key: String,
    pub signature: String,
    pub wasm: String,
}

impl Envelope {
    pub fn message(&self) -> Result<Vec<u8>> {
        self.manifest.check()?;
        serde_json::to_vec(&("nanomusic-audio-v1", &self.manifest, &self.key, &self.wasm))
            .map_err(|_| "invalid-envelope")
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Descriptor {
    pub manifest: Manifest,
    pub signer: String,
    pub digest: String,
}

pub struct Package {
    info: Descriptor,
    module: Vec<u8>,
}
impl Package {
    pub fn parse(raw: &str) -> Result<Self> {
        if raw.len() > MAX_PACKAGE {
            return Err("package-size");
        }
        let data: Envelope = serde_json::from_str(raw).map_err(|_| "invalid-envelope")?;
        let bytes = data.message()?;
        let key = STANDARD.decode(data.key).map_err(|_| "invalid-key")?;
        let sig = STANDARD
            .decode(data.signature)
            .map_err(|_| "invalid-signature")?;
        UnparsedPublicKey::new(&ED25519, &key)
            .verify(&bytes, &sig)
            .map_err(|_| "invalid-signature")?;
        let module = STANDARD.decode(data.wasm).map_err(|_| "invalid-module")?;
        if module.len() > MAX_MODULE || !module.starts_with(b"\0asm\x01\0\0\0") {
            return Err("invalid-module");
        }
        Ok(Self {
            info: Descriptor {
                manifest: data.manifest,
                signer: blake3::hash(&key).to_hex().to_string(),
                digest: blake3::hash(&bytes).to_hex().to_string(),
            },
            module,
        })
    }
    pub fn info(&self) -> &Descriptor {
        &self.info
    }
    pub fn upgrade_from(&self, old: &Descriptor) -> Result<()> {
        if old.signer != self.info.signer
            || old.manifest.id != self.info.manifest.id
            || old.manifest.role != self.info.manifest.role
            || old.manifest.revision >= self.info.manifest.revision
        {
            return Err("incompatible-update");
        }
        Ok(())
    }
}
