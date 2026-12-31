//! Closed Schema 3 declarations and package validation.
use super::package::{fault, InspectedPackage, Result, ThemeFile};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
pub(crate) mod settings;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) mod impact;
use settings::Settings;

pub(crate) const HOST_API_MINOR: u32 = 1;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    schema_version: u32,
    pub id: String,
    pub version: String,
    pub(super) name: BTreeMap<String, String>,
    description: BTreeMap<String, String>,
    author: Author,
    pub icon: String,
    license: String,
    license_file: String,
    host_api: HostApi,
    platforms: Vec<Platform>,
    permissions: Permissions,
    pub settings: Settings,
    contributions: Vec<Contribution>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub network_domains: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub media_delivery: Vec<MediaDelivery>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MediaDelivery {
    pub domain: String,
    pub referer_origin: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct Author {
    name: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HostApi {
    major: u32,
    min_minor: u32,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Platform {
    Macos,
    Windows,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct Permissions {
    required: Vec<String>,
    optional: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "type", deny_unknown_fields)]
enum Contribution {
    #[serde(rename = "source.lyrics")]
    Lyrics {
        id: String,
        name: BTreeMap<String, String>,
        #[serde(rename = "dataVersion")]
        data_version: u32,
    },
    #[serde(rename = "source.download")]
    Audio {
        id: String,
        name: BTreeMap<String, String>,
        #[serde(rename = "dataVersion")]
        data_version: u32,
        #[serde(
            rename = "readableDataVersions",
            default,
            skip_serializing_if = "Vec::is_empty"
        )]
        readable_data_versions: Vec<u32>,
        formats: Vec<AudioFormat>,
    },
    #[serde(rename = "ui.theme")]
    Theme {
        id: String,
        name: BTreeMap<String, String>,
        palette: Palette,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        background: Option<String>,
        #[serde(default)]
        font: Font,
        #[serde(default, rename = "textSize")]
        text_size: TextSize,
        #[serde(default)]
        radius: Radius,
        #[serde(default)]
        spacing: Spacing,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AudioFormat {
    M4a,
    Mp3,
    Flac,
    Ogg,
    Opus,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct Palette {
    accent: String,
    base: String,
    chrome: String,
    panel: String,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Font {
    #[default]
    System,
    Serif,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum TextSize {
    #[default]
    Standard,
    Large,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Radius {
    #[default]
    Standard,
    Soft,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Spacing {
    #[default]
    Standard,
    Roomy,
}

fn invalid(field: &str, message: &str) -> super::package::ThemeFault {
    fault("INVALID_PACKAGE", field, message)
}

fn plain(value: &str, max: usize) -> bool {
    !value.trim().is_empty() && value.chars().count() <= max && !value.chars().any(char::is_control)
}

fn localized(value: &BTreeMap<String, String>, max: usize) -> bool {
    (1..=16).contains(&value.len())
        && value.iter().all(|(lang, text)| {
            (2..=35).contains(&lang.len())
                && lang.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                && plain(text, max)
        })
}

// Keep the host's light foreground readable on every themed surface.
fn color(value: &str) -> Option<f64> {
    let rgb = value.strip_prefix('#')?.as_bytes();
    if rgb.len() != 6 || !rgb.iter().all(u8::is_ascii_hexdigit) {
        return None;
    }
    let channel = |i| {
        let digits = std::str::from_utf8(&rgb[i..i + 2]).unwrap();
        let n = f64::from(u8::from_str_radix(digits, 16).unwrap()) / 255.;
        if n <= 0.04045 {
            n / 12.92
        } else {
            ((n + 0.055) / 1.055).powf(2.4)
        }
    };
    Some(0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4))
}

impl Manifest {
    pub fn inspect(text: &str, files: &[ThemeFile]) -> Result<Self> {
        let manifest = Self::validate(text, files)?;
        manifest.require_source_support()?;
        Ok(manifest)
    }

    fn validate(text: &str, files: &[ThemeFile]) -> Result<Self> {
        let manifest: Self = serde_json::from_str(text)
            .map_err(|err| fault("INVALID_PACKAGE", "manifest.json", err.to_string()))?;
        if manifest.schema_version != 3
            || manifest.host_api.major != 2
            || manifest.host_api.min_minor > HOST_API_MINOR
        {
            return Err(fault(
                "INCOMPATIBLE",
                "hostApi",
                "Schema 3 and a supported Host API 2.x version required",
            ));
        }
        if !manifest.supported() {
            return Err(fault(
                "INCOMPATIBLE",
                "platforms",
                "package does not support this platform",
            ));
        }
        if manifest.platforms.len() > 2
            || (manifest.platforms.len() == 2 && manifest.platforms[0] == manifest.platforms[1])
            || !localized(&manifest.name, 100)
            || !localized(&manifest.description, 1000)
            || !plain(&manifest.author.name, 100)
            || !plain(&manifest.license, 100)
        {
            return Err(invalid("manifest.json", "invalid metadata"));
        }
        let file = |path: &str| -> Result<&ThemeFile> {
            super::package::safe_path(path)?;
            files
                .iter()
                .find(|f| f.path == path)
                .ok_or_else(|| invalid(path, "missing declared resource"))
        };
        let icon = file(&manifest.icon)?;
        if !matches!(icon.mime.as_str(), "image/png" | "image/webp")
            || icon.size > 512 * 1024
            || icon.width.unwrap_or(u32::MAX) > 512
            || icon.height.unwrap_or(u32::MAX) > 512
        {
            return Err(invalid(
                "icon",
                "expected PNG/WebP up to 512×512 and 512 KiB",
            ));
        }
        if file(&manifest.license_file)?.mime != "text/plain" {
            return Err(invalid("licenseFile", "expected a UTF-8 license file"));
        }
        if !(1..=64).contains(&manifest.contributions.len()) {
            return Err(invalid(
                "contributions",
                "expected between 1 and 64 contributions",
            ));
        }
        let mut allowed = std::collections::HashSet::from([
            "manifest.json",
            manifest.icon.as_str(),
            manifest.license_file.as_str(),
        ]);
        let mut ids = std::collections::HashSet::new();
        let id_pattern = regex::Regex::new(r"^[a-z][a-z0-9-]{0,63}$").unwrap();
        for contribution in &manifest.contributions {
            let (id, name) = match contribution {
                Contribution::Theme {
                    id,
                    name,
                    palette,
                    background,
                    ..
                } => {
                    let surfaces = [
                        color(&palette.base),
                        color(&palette.chrome),
                        color(&palette.panel),
                    ];
                    let valid_dark = surfaces
                        .iter()
                        .all(|value| value.is_some_and(|luminance| luminance <= 0.08));
                    let valid_light = surfaces
                        .iter()
                        .all(|value| value.is_some_and(|luminance| luminance >= 0.65));
                    if color(&palette.accent).is_none() || (!valid_dark && !valid_light) {
                        return Err(invalid("ui.theme", "invalid theme palette"));
                    }
                    if let Some(path) = background {
                        let image = file(path)?;
                        if !matches!(
                            image.mime.as_str(),
                            "image/png" | "image/jpeg" | "image/webp"
                        ) || image.size > 2 * 1024 * 1024
                        {
                            return Err(invalid(
                                path,
                                "expected a UI background image up to 2 MiB",
                            ));
                        }
                        allowed.insert(path);
                    }
                    (id, name)
                }
                Contribution::Lyrics {
                    id,
                    name,
                    data_version,
                } => {
                    if *data_version == 0 {
                        return Err(invalid(
                            "dataVersion",
                            "source data version must be positive",
                        ));
                    }
                    (id, name)
                }
                Contribution::Audio {
                    id,
                    name,
                    data_version,
                    readable_data_versions,
                    formats,
                } => {
                    let versions: std::collections::HashSet<_> =
                        readable_data_versions.iter().copied().collect();
                    let distinct: std::collections::HashSet<_> = formats.iter().copied().collect();
                    if *data_version == 0
                        || versions.contains(&0)
                        || versions.contains(data_version)
                        || versions.len() > 16
                        || versions.len() != readable_data_versions.len()
                        || formats.is_empty()
                        || distinct.len() != formats.len()
                    {
                        return Err(invalid(
                            "source.download",
                            "invalid source versions or output formats",
                        ));
                    }
                    (id, name)
                }
            };
            if !id_pattern.is_match(id)
                || matches!(id.as_str(), "constructor" | "prototype")
                || !ids.insert(id)
                || !localized(name, 100)
            {
                return Err(invalid(
                    "contributions",
                    "invalid or duplicate contribution identity",
                ));
            }
        }
        if manifest.has_audio() && manifest.network_domains.is_empty() {
            return Err(invalid(
                "networkDomains",
                "audio sources must declare their HTTPS service and media domains",
            ));
        }
        if !manifest.media_delivery.is_empty() && !manifest.has_audio() {
            return Err(invalid(
                "mediaDelivery",
                "only audio sources may declare media delivery",
            ));
        }
        if manifest.has_executable() {
            let entry = manifest
                .entry
                .as_deref()
                .ok_or_else(|| invalid("entry", "missing source script"))?;
            if file(entry)?.mime != "application/javascript" {
                return Err(invalid("entry", "expected a bundled JavaScript entry"));
            }
            allowed.insert(entry);
        } else if manifest.entry.is_some() || !manifest.network_domains.is_empty() {
            return Err(invalid(
                "entry",
                "a theme-only package cannot execute scripts or use the network",
            ));
        }
        manifest.settings.validate()?;
        let mut required = Vec::new();
        if !manifest.network_domains.is_empty() {
            required.push("network.request");
        }
        if manifest.settings.has_fields() {
            if !manifest.has_executable() {
                return Err(invalid(
                    "settings",
                    "configuration fields require a source contribution",
                ));
            }
            required.push("settings.own");
        }
        if !manifest.permissions.optional.is_empty()
            || manifest.permissions.required.len() != required.len()
            || !required.iter().all(|name| {
                manifest
                    .permissions
                    .required
                    .iter()
                    .any(|value| value == name)
            })
        {
            return Err(invalid(
                "permissions",
                "required permissions must match declared network and settings",
            ));
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        if !manifest.network_domains.is_empty() {
            let distinct: std::collections::HashSet<_> = manifest.network_domains.iter().collect();
            if distinct.len() != manifest.network_domains.len()
                || super::worker::NetworkGrant::exact_domains(manifest.network_domains.clone())
                    .is_err()
            {
                return Err(invalid(
                    "networkDomains",
                    "expected unique exact HTTPS domains",
                ));
            }
            if !super::worker::NetworkGrant::valid_media_delivery(&manifest.media_delivery) {
                return Err(invalid(
                    "mediaDelivery",
                    "expected unique registrable domains and canonical HTTPS Referer origins",
                ));
            }
        }
        if files.iter().any(|f| !allowed.contains(f.path.as_str())) {
            return Err(invalid("files", "undeclared file in package"));
        }
        Ok(manifest)
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    pub(crate) fn preview_upgrade(
        &self,
        current: &Self,
        settings_version: u64,
        values: &serde_json::Value,
    ) -> Result<settings::Preview> {
        if self.id != current.id {
            return Err(invalid("id", "upgrade requires the same package ID"));
        }
        let next = super::package::plugin_version(&self.version)?;
        let old = super::package::plugin_version(&current.version)?;
        if !next.cmp_precedence(&old).is_gt() {
            return Err(fault("VERSION_CONFLICT", "version", "update version must be newer"));
        }
        self.require_source_support()?;
        current.require_source_support()?;
        self.settings.preview(&current.settings, settings_version, values)
    }

    pub(super) fn require_source_support(&self) -> Result<()> {
        if self.has_audio() && !super::CAPABILITIES.audio_sources {
            return Err(fault(
                "INCOMPATIBLE",
                "source.download",
                "audio sources require a build with plugin media enabled",
            ));
        }
        Ok(())
    }

    pub fn supported(&self) -> bool {
        self.platforms.iter().any(|platform| match platform {
            Platform::Macos => cfg!(target_os = "macos"),
            Platform::Windows => cfg!(target_os = "windows"),
        })
    }

    pub fn has_lyrics(&self) -> bool {
        self.contributions
            .iter()
            .any(|item| matches!(item, Contribution::Lyrics { .. }))
    }

    pub fn has_audio(&self) -> bool {
        self.contributions
            .iter()
            .any(|item| matches!(item, Contribution::Audio { .. }))
    }

    pub(crate) fn host_api_minor(&self) -> u32 {
        self.host_api.min_minor
    }

    pub fn has_executable(&self) -> bool {
        self.has_lyrics() || self.has_audio()
    }

    pub fn audio(&self, source_id: &str) -> Option<(u32, &[u32], &[AudioFormat])> {
        self.contributions.iter().find_map(|item| match item {
            Contribution::Audio {
                id,
                data_version,
                readable_data_versions,
                formats,
                ..
            } if id == source_id => Some((
                *data_version,
                readable_data_versions.as_slice(),
                formats.as_slice(),
            )),
            _ => None,
        })
    }

    pub fn lyrics_version(&self, source_id: &str) -> Option<u32> {
        self.contributions.iter().find_map(|item| match item {
            Contribution::Lyrics {
                id, data_version, ..
            } if id == source_id => Some(*data_version),
            _ => None,
        })
    }

    pub fn has_theme(&self, theme_id: &str) -> bool {
        self.contributions
            .iter()
            .any(|contribution| match contribution {
                Contribution::Theme { id, .. } => id == theme_id,
                _ => false,
            })
    }

    pub fn background(&self, theme_id: &str) -> Option<&str> {
        self.contributions
            .iter()
            .find_map(|contribution| match contribution {
                Contribution::Theme { id, background, .. } if id == theme_id => {
                    background.as_deref()
                }
                _ => None,
            })
    }

    pub fn verify(package: &InspectedPackage) -> Result<()> {
        let Some(expected) = &package.report.plugin else {
            return Ok(());
        };
        let bytes = package
            .content
            .get("manifest.json")
            .ok_or_else(|| invalid("manifest.json", "stored manifest is missing"))?;
        let text =
            std::str::from_utf8(bytes).map_err(|_| invalid("manifest.json", "expected UTF-8"))?;
        if &Self::validate(text, &package.report.files)? != expected {
            return Err(invalid(
                "manifest.json",
                "stored manifest differs from inspection",
            ));
        }
        Ok(())
    }
}
