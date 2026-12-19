//! Closed production selection boundary. No background or playback commands.
use super::package::{fault, Result};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Reference {
    package_id: String,
    kind: String,
    id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Enabled {
    skin: bool,
    effect: bool,
    lyrics: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Selection {
    schema_version: u32,
    skin: Option<Reference>,
    effect: Option<Reference>,
    lyrics: Option<Reference>,
    enabled: Enabled,
    preset: Option<String>,
}
pub fn selection(value: &Value) -> Result<()> {
    let selected: Selection = serde_json::from_value(value.clone()).map_err(|_| {
        fault(
            "INVALID_PACKAGE",
            "selection",
            "closed plugin selection 2 required",
        )
    })?;
    if selected.schema_version != 2
        || value.as_object().map(|v| v.len()) != Some(6)
        || selected.preset.as_ref().is_some_and(|p| p.len() > 256)
    {
        return Err(fault(
            "INCOMPATIBLE",
            "selection",
            "plugin selection 2 required",
        ));
    }
    let package = regex::Regex::new(r"^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$").unwrap();
    let local = regex::Regex::new(r"^[a-z][a-z0-9-]{0,63}$").unwrap();
    for (kind, reference) in [
        ("skin", selected.skin),
        ("effect", selected.effect),
        ("lyrics", selected.lyrics),
    ] {
        if let Some(r) = reference {
            if r.kind != kind
                || r.package_id.len() > 128
                || !package.is_match(&r.package_id)
                || r.package_id == "org.nanomusic"
                || r.package_id.starts_with("org.nanomusic.")
                || matches!(r.id.as_str(), "constructor" | "prototype")
                || !local.is_match(&r.id)
            {
                return Err(fault(
                    "INVALID_REFERENCE",
                    "selection",
                    "invalid or foreign plugin slot",
                ));
            }
        }
    }
    // Deserialize enforces Boolean types and exact enabled keys; values do not
    // grant permissions and never affect the original background.
    let _ = (
        selected.enabled.skin,
        selected.enabled.effect,
        selected.enabled.lyrics,
    );
    Ok(())
}
// Protect unknown or damaged saved choices from silent replacement by a
// default UI view. A legacy selection can be replaced by explicit user input.
fn check_previous(previous: &Value) -> Result<()> {
    if previous.is_null() || previous["schemaVersion"] == 1 {
        return Ok(());
    }
    selection(previous)
}

pub(super) fn manual_selection(previous: &Value, desired: &Value) -> Result<()> {
    check_previous(previous)?;
    selection(desired)?;
    // A saved marker can be cleared, never created or reassigned.
    if !desired["preset"].is_null()
        && (previous["schemaVersion"] != 2
            || previous["preset"] != desired["preset"]
            || ["skin", "effect", "lyrics"]
                .iter()
                .any(|key| previous[*key] != desired[*key]))
    {
        return Err(fault(
            "INVALID_REFERENCE",
            "preset",
            "apply a declared preset",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn selected() -> Value {
        json!({"schemaVersion":2,"skin":null,"effect":null,"lyrics":null,"enabled":{"skin":true,"effect":true,"lyrics":true},"preset":null})
    }
    #[test]
    fn selection_has_no_background_or_playback_write() {
        let v = selected();
        selection(&v).unwrap();
        for key in [
            "visual",
            "background",
            "automatic",
            "volume",
            "queue",
            "currentTime",
        ] {
            let mut bad = v.clone();
            bad[key] = json!(true);
            assert!(selection(&bad).is_err());
        }
        let mut bad = v.clone();
        bad["effect"] = json!({"packageId":"org.nanomusic.builtin","kind":"visual","id":"earth"});
        assert!(selection(&bad).is_err());
        bad = v.clone();
        bad["enabled"]["effect"] = json!("true");
        assert!(selection(&bad).is_err());
    }
}
