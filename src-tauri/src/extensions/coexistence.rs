//! Closed production selection boundary. No background or playback commands.
use super::package::{fault, Result};
use serde::Deserialize;
#[cfg(any(test, all(debug_assertions, feature = "theme-tools")))]
use serde_json::json;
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
pub fn selection(value: &Value, preset_owner: Option<&str>) -> Result<()> {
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
                || preset_owner.is_some_and(|owner| owner != r.package_id)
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
    selection(previous, None)
}

pub(super) fn manual_selection(previous: &Value, desired: &Value) -> Result<()> {
    check_previous(previous)?;
    selection(desired, None)?;
    // Only preset() can assign the marker. A switch-only edit may retain it.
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

#[cfg(any(test, all(debug_assertions, feature = "theme-tools")))]
pub fn format(manifest: &Value) -> Result<()> {
    if manifest["schemaVersion"] != 2
        || manifest["themeFormatVersion"] != 2
        || manifest["hostApi"]["major"] != 1
        || manifest["hostApi"]["minMinor"] != 0
        || manifest["contributions"].get("visuals").is_some()
    {
        return Err(fault(
            "INCOMPATIBLE",
            "format",
            "playback packages require format 2 and host API 1.0",
        ));
    }
    Ok(())
}

#[cfg(any(test, all(debug_assertions, feature = "theme-tools")))]
pub(super) fn check_slot(
    manifest: &Value,
    slot: &str,
    target: &Value,
    grants: &[String],
) -> Result<()> {
    let invalid = || {
        fault(
            "INVALID_REFERENCE",
            "selection",
            "missing playback contribution",
        )
    };
    let group = match slot {
        "skin" => "skins",
        "effect" => "effects",
        "lyrics" => "lyrics",
        _ => return Err(invalid()),
    };
    if !target.is_string()
        || !manifest["contributions"][group]
            .as_array()
            .is_some_and(|items| items.iter().any(|item| item["id"] == *target))
    {
        return Err(invalid());
    }
    if slot == "lyrics" && !grants.iter().any(|grant| grant == "lyrics.current") {
        return Err(fault(
            "PERMISSION_DENIED",
            "lyrics",
            "lyrics access required",
        ));
    }
    Ok(())
}

// Resolve only declared contributions of the pinned package. The UI never
// supplies slot references, switches or setting values for a preset.
#[cfg(any(test, all(debug_assertions, feature = "theme-tools")))]
pub(super) fn preset(
    manifest: &Value,
    name: &str,
    previous: &Value,
    settings: &Value,
    grants: &[String],
) -> Result<(Value, Value)> {
    format(manifest)?;
    super::playback_authority::validate_grants(manifest, grants)?;
    let invalid = || fault("INVALID_REFERENCE", "preset", "unknown or invalid preset");
    let owner = manifest["id"].as_str().ok_or_else(invalid)?;
    let contributions = &manifest["contributions"];
    let preset = contributions["presets"]
        .as_array()
        .and_then(|items| items.iter().find(|p| p["id"] == name))
        .ok_or_else(invalid)?;
    check_previous(previous)?;
    let enabled = if previous["schemaVersion"] != 2 {
        json!({"skin":true, "effect":true, "lyrics":true})
    } else {
        previous["enabled"].clone()
    };
    let mut desired = json!({
        "schemaVersion": 2, "preset": format!("{owner}/{name}"), "enabled": enabled,
        "skin": null, "effect": null, "lyrics": null
    });
    for slot in ["skin", "effect", "lyrics"] {
        let Some(target) = preset.get(slot) else {
            continue;
        };
        check_slot(manifest, slot, target, grants)?;
        desired[slot] = json!({"packageId": owner, "kind": slot, "id": target});
    }
    selection(&desired, Some(owner))?;
    let mut merged = settings.clone();
    let overrides = preset["settings"].as_object().ok_or_else(invalid)?;
    merged
        .as_object_mut()
        .ok_or_else(invalid)?
        .extend(overrides.clone());
    super::playback_authority::validate_settings(manifest, &merged)?;
    Ok((desired, merged))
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
        selection(&v, None).unwrap();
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
            assert!(selection(&bad, None).is_err());
        }
        let mut bad = v.clone();
        bad["effect"] = json!({"packageId":"org.nanomusic.builtin","kind":"visual","id":"earth"});
        assert!(selection(&bad, None).is_err());
        bad = v.clone();
        bad["enabled"]["effect"] = json!("true");
        assert!(selection(&bad, None).is_err());
    }
    #[test]
    fn preset_uses_only_declared_targets_and_merges_valid_settings() {
        let mut manifest = json!({
            "id":"dev.one", "schemaVersion":2, "themeFormatVersion":2, "hostApi":{"major":1,"minMinor":0},
            "capabilities":{"required":["settings.own"],"optional":[]},
            "settings":{"fields":[{"id":"flag","type":"boolean"},{"id":"keep","type":"boolean"}]},
            "contributions":{"effects":[{"id":"dust"}],
                "presets":[{"id":"demo","effect":"dust","settings":{"flag":true}}]}
        });
        let values = json!({"flag":false,"keep":true});
        let grants = vec!["settings.own".to_owned()];
        let mut previous = selected();
        previous["enabled"]["effect"] = json!(false);
        previous["skin"] = json!({"packageId":"dev.other","kind":"skin","id":"other"});
        let apply = |m: &Value| preset(m, "demo", &previous, &values, &grants);
        let (next, merged) = apply(&manifest).unwrap();
        assert_eq!(next["enabled"], previous["enabled"]);
        assert_eq!(next["skin"], Value::Null);
        assert_eq!(next["effect"]["packageId"], "dev.one");
        assert_eq!(merged, json!({"flag":true,"keep":true}));
        assert!(preset(&manifest, "demo", &previous, &values, &[]).is_err());
        manifest["contributions"]["presets"][0]["settings"]["flag"] = json!(1);
        assert!(apply(&manifest).is_err());
        manifest["contributions"]["presets"][0]["settings"] = json!({});
        manifest["contributions"]["presets"][0]["effect"] = json!("missing");
        assert!(apply(&manifest).is_err());
    }

    #[test]
    fn preset_references_cannot_cross_packages() {
        let mut v = selected();
        v["effect"] = json!({"packageId":"dev.one","kind":"effect","id":"glow"});
        selection(&v, Some("dev.one")).unwrap();
        assert!(selection(&v, Some("dev.two")).is_err());
    }
    #[test]
    fn old_and_future_formats_do_not_activate() {
        let v = json!({"schemaVersion":2,"themeFormatVersion":2,"hostApi":{"major":1,"minMinor":0},"contributions":{}});
        format(&v).unwrap();
        for n in [0, 1, 3] {
            let mut bad = v.clone();
            bad["themeFormatVersion"] = json!(n);
            assert_eq!(format(&bad).unwrap_err().code, "INCOMPATIBLE");
        }
        let mut bad = v.clone();
        bad["contributions"]["visuals"] = json!([]);
        assert!(format(&bad).is_err());
    }
}
