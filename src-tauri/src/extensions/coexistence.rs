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
            "legacy package retained for migration; coexistence format 2 required",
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
