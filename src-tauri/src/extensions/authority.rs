//! Opaque identifiers shared by host services.
use super::package::{fault, Result};

pub fn nonce() -> Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|_| fault("RUNTIME_FAILED", "nonce", "system entropy unavailable"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
