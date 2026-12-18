//! Format 2 permissions and settings, compiled only for developer fixtures.
use super::package::limits;
use super::package::{fault, Result};
use serde_json::Value;
use std::collections::HashSet;
const CAPS: [&str; 6] = [
    "assets.read-own",
    "settings.own",
    "media.current",
    "lyrics.current",
    "audio.analysis",
    "artwork.current",
];
pub(super) fn validate_grants(m: &Value, grants: &[String]) -> Result<()> {
    check_grants(m, grants, true)
}

// A configuration may revoke a required capability. Activation must require all of them.
pub(super) fn validate_configured_grants(m: &Value, grants: &[String]) -> Result<()> {
    check_grants(m, grants, false)
}

fn check_grants(m: &Value, grants: &[String], require_all: bool) -> Result<()> {
    let required = m["capabilities"]["required"].as_array().ok_or_else(|| {
        fault(
            "INVALID_PACKAGE",
            "capabilities",
            "missing required capabilities",
        )
    })?;
    let optional = m["capabilities"]["optional"].as_array().ok_or_else(|| {
        fault(
            "INVALID_PACKAGE",
            "capabilities",
            "missing optional capabilities",
        )
    })?;
    let mut requested = HashSet::new();
    for capability in required.iter().chain(optional) {
        let cap = capability
            .as_str()
            .filter(|s| CAPS.contains(s))
            .ok_or_else(|| {
                fault(
                    "CAPABILITY_UNAVAILABLE",
                    "capabilities",
                    "unknown capability",
                )
            })?;
        if !requested.insert(cap.to_owned()) {
            return Err(fault(
                "INVALID_PACKAGE",
                "capabilities",
                "duplicate capability",
            ));
        }
    }
    if grants.len() > CAPS.len()
        || grants.iter().collect::<HashSet<_>>().len() != grants.len()
        || grants
            .iter()
            .any(|g| g == "artwork.current" || !requested.contains(g))
        || (require_all
            && required
                .iter()
                .any(|v| !grants.iter().any(|g| v.as_str() == Some(g))))
    {
        return Err(fault(
            "PERMISSION_DENIED",
            "grants",
            "capability was not granted or requested",
        ));
    }
    Ok(())
}

pub(super) fn validate_settings(m: &Value, value: &Value) -> Result<()> {
    if serde_json::to_vec(value)
        .map_err(|_| fault("INVALID_PACKAGE", "settings", "invalid JSON"))?
        .len()
        > limits().settings_bytes
    {
        return Err(fault("RESOURCE_LIMIT", "settings", "settings byte limit"));
    }
    let fields = m["settings"]["fields"]
        .as_array()
        .ok_or_else(|| fault("INVALID_PACKAGE", "settings", "missing fields"))?;
    let object = value
        .as_object()
        .ok_or_else(|| fault("INVALID_PACKAGE", "settings", "settings must be an object"))?;
    if object.len() != fields.len()
        || object.iter().any(|(key, v)| {
            !fields
                .iter()
                .any(|f| f["id"].as_str() == Some(key.as_str()) && valid_setting(f, v))
        })
    {
        return Err(fault(
            "INVALID_PACKAGE",
            "settings",
            "unknown, missing or invalid setting",
        ));
    }
    Ok(())
}
fn valid_setting(field: &Value, value: &Value) -> bool {
    match field["type"].as_str() {
        Some("boolean") => value.is_boolean(),
        Some("number") => value.as_f64().is_some_and(|v| {
            v.is_finite()
                && field["min"].as_f64().is_some_and(|m| v >= m)
                && field["max"].as_f64().is_some_and(|m| v <= m)
        }),
        Some("color") => value.as_str().is_some_and(|v| {
            (v.len() == 7 || v.len() == 9)
                && v.starts_with('#')
                && v[1..].bytes().all(|b| b.is_ascii_hexdigit())
        }),
        Some("enum") => {
            value.is_string()
                && field["options"]
                    .as_array()
                    .is_some_and(|values| values.contains(value))
        }
        _ => false,
    }
}
