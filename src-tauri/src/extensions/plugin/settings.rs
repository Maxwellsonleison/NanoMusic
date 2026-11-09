//! Closed host configuration and data-only migration.
use super::{invalid, localized, plain, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

const MAX_FIELDS: usize = 16;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    pub version: u32,
    fields: Vec<Field>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    migrations: Vec<Migration>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum Field {
    Boolean {
        id: String,
        label: BTreeMap<String, String>,
        default: bool,
    },
    Number {
        id: String,
        label: BTreeMap<String, String>,
        default: f64,
        min: f64,
        max: f64,
    },
    Enum {
        id: String,
        label: BTreeMap<String, String>,
        default: String,
        options: Vec<String>,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Migration {
    from_version: u32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    rename: Vec<Rename>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    remove: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct Rename {
    from: String,
    to: String,
}

#[derive(Serialize)]
pub(crate) struct Preview {
    pub values: Map<String, Value>,
    pub conflicts: Vec<String>,
    pub removed: Vec<String>,
}

impl Field {
    fn id(&self) -> &str {
        match self {
            Self::Boolean { id, .. } | Self::Number { id, .. } | Self::Enum { id, .. } => id,
        }
    }

    fn valid_schema(&self) -> bool {
        let label = match self {
            Self::Boolean { label, .. } | Self::Number { label, .. } | Self::Enum { label, .. } => {
                label
            }
        };
        valid_id(self.id())
            && localized(label, 100)
            && match self {
                Self::Boolean { .. } => true,
                Self::Number {
                    min, max, default, ..
                } => {
                    (-1e9..=1e9).contains(min)
                        && (-1e9..=1e9).contains(max)
                        && (*min..=*max).contains(default)
                }
                Self::Enum {
                    options, default, ..
                } => {
                    (1..=MAX_FIELDS).contains(&options.len())
                        && options.iter().all(|option| plain(option, 64))
                        && options.iter().collect::<BTreeSet<_>>().len() == options.len()
                        && options.contains(default)
                }
            }
    }

    fn default_value(&self) -> Value {
        match self {
            Self::Boolean { default, .. } => Value::from(*default),
            Self::Number { default, .. } => Value::from(*default),
            Self::Enum { default, .. } => Value::from(default.as_str()),
        }
    }

    fn accepts(&self, value: &Value) -> bool {
        match self {
            Self::Boolean { .. } => value.is_boolean(),
            Self::Number { min, max, .. } => value
                .as_f64()
                .is_some_and(|value| (*min..=*max).contains(&value)),
            Self::Enum { options, .. } => value
                .as_str()
                .is_some_and(|value| options.iter().any(|option| option == value)),
        }
    }
}

fn valid_id(id: &str) -> bool {
    !matches!(id, "constructor" | "prototype")
        && id.len() <= 64
        && id.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

impl Settings {
    pub fn has_fields(&self) -> bool {
        !self.fields.is_empty()
    }

    #[cfg(all(feature = "theme-tools", any(target_os = "macos", target_os = "windows")))]
    pub(crate) fn defaults(&self) -> Value {
        Value::Object(
            self.fields
                .iter()
                .map(|field| (field.id().into(), field.default_value()))
                .collect(),
        )
    }

    pub(super) fn validate(&self) -> Result<()> {
        let ids: BTreeSet<_> = self.fields.iter().map(Field::id).collect();
        if self.version == 0
            || self.fields.len() > MAX_FIELDS
            || ids.len() != self.fields.len()
            || !self.fields.iter().all(Field::valid_schema)
            || self.migrations.len() > 8
        {
            return Err(invalid("settings", "invalid settings schema"));
        }
        let mut versions = BTreeSet::new();
        for migration in &self.migrations {
            let mut sources = BTreeSet::new();
            let mut targets = BTreeSet::new();
            if migration.from_version == 0
                || migration.from_version >= self.version
                || !versions.insert(migration.from_version)
                || migration.rename.len() + migration.remove.len() > MAX_FIELDS
                || !migration.rename.iter().all(|rule| {
                    valid_id(&rule.from)
                        && !ids.contains(rule.from.as_str())
                        && ids.contains(rule.to.as_str())
                        && sources.insert(rule.from.as_str())
                        && targets.insert(rule.to.as_str())
                })
                || !migration.remove.iter().all(|id| {
                    valid_id(id) && !ids.contains(id.as_str()) && sources.insert(id.as_str())
                })
            {
                return Err(invalid(
                    "settings.migrations",
                    "invalid rename or removal declaration",
                ));
            }
        }
        Ok(())
    }

    pub(crate) fn validate_values(&self, version: u64, values: &Value) -> Result<()> {
        if version != u64::from(self.version)
            || !values.as_object().is_some_and(|object| {
                object.len() == self.fields.len()
                    && self.fields.iter().all(|field| {
                        object
                            .get(field.id())
                            .is_some_and(|value| field.accepts(value))
                    })
            })
        {
            return Err(invalid("settings", "unknown, missing or invalid setting"));
        }
        Ok(())
    }

    pub(crate) fn preview(&self, old: &Settings, version: u64, values: &Value) -> Result<Preview> {
        old.validate_values(version, values)?;
        if self.version < old.version {
            return Err(invalid(
                "settings.version",
                "settings version cannot go backwards",
            ));
        }
        let original = values.as_object().unwrap();
        let migration = self
            .migrations
            .iter()
            .find(|item| item.from_version == old.version);
        let renames: BTreeMap<_, _> = migration
            .into_iter()
            .flat_map(|rule| &rule.rename)
            .map(|rule| (rule.to.as_str(), rule.from.as_str()))
            .collect();
        let removed: BTreeSet<_> = migration
            .into_iter()
            .flat_map(|rule| &rule.remove)
            .map(String::as_str)
            .chain(renames.values().copied())
            .collect();
        let destinations: BTreeSet<_> = self.fields.iter().map(Field::id).collect();
        if removed.iter().any(|id| !original.contains_key(*id))
            || original
                .keys()
                .any(|id| !destinations.contains(id.as_str()) && !removed.contains(id.as_str()))
        {
            return Err(invalid(
                "settings.migrations",
                "every discarded field must exist and be declared",
            ));
        }

        let mut preview = Preview {
            values: Map::new(),
            conflicts: Vec::new(),
            removed: migration.map_or_else(Vec::new, |rule| rule.remove.clone()),
        };
        for field in &self.fields {
            let id = field.id();
            let direct = original.get(id);
            let renamed = renames.get(id).and_then(|from| original.get(*from));
            let existing = direct.or(renamed);
            let value = match existing {
                Some(value) if (direct.is_none() || renamed.is_none()) && field.accepts(value) => {
                    value.clone()
                }
                Some(_) => {
                    preview.conflicts.push(id.into());
                    field.default_value()
                }
                None => field.default_value(),
            };
            preview.values.insert(id.into(), value);
        }
        Ok(preview)
    }

    pub(crate) fn resolve(
        &self,
        mut preview: Preview,
        overrides: Map<String, Value>,
    ) -> Result<Value> {
        if overrides.len() != preview.conflicts.len()
            || preview
                .conflicts
                .iter()
                .any(|id| !overrides.contains_key(id))
        {
            return Err(super::fault(
                "SETTINGS_REVIEW_REQUIRED",
                "settings",
                "review the conflicting settings before updating",
            ));
        }
        preview.values.extend(overrides);
        let values = Value::Object(preview.values);
        self.validate_values(u64::from(self.version), &values)?;
        Ok(values)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rename_cannot_overwrite_an_existing_value_or_silently_drop_another() {
        let old: Settings = serde_json::from_value(json!({
            "version":1,
            "fields":[
                {"id":"previous","label":{"en":"Previous"},"type":"boolean","default":false},
                {"id":"keep","label":{"en":"Keep"},"type":"boolean","default":false},
                {"id":"retired","label":{"en":"Retired"},"type":"boolean","default":false}
            ]
        }))
        .unwrap();
        let candidate = json!({
            "version":2,
            "fields":[{"id":"keep","label":{"en":"Keep"},"type":"boolean","default":false}],
            "migrations":[{"fromVersion":1,"rename":[{"from":"previous","to":"keep"}],"remove":["retired"]}]
        });
        let next: Settings = serde_json::from_value(candidate.clone()).unwrap();
        old.validate().unwrap();
        next.validate().unwrap();
        let values = json!({"previous":true,"keep":false,"retired":true});
        let preview = next.preview(&old, 1, &values).unwrap();
        assert_eq!(preview.conflicts, ["keep"]);
        assert_eq!(preview.removed, ["retired"]);
        assert_eq!(
            next.resolve(preview, json!({"keep":true}).as_object().unwrap().clone())
                .unwrap(),
            json!({"keep":true})
        );

        let mut undeclared = candidate.clone();
        undeclared["migrations"][0]["remove"] = json!([]);
        let settings: Settings = serde_json::from_value(undeclared).unwrap();
        assert!(settings.preview(&old, 1, &values).is_err());
        let mut duplicate = candidate;
        duplicate["migrations"][0]["rename"] = json!([
            {"from":"previous","to":"keep"}, {"from":"retired","to":"keep"}
        ]);
        assert!(serde_json::from_value::<Settings>(duplicate)
            .unwrap()
            .validate()
            .is_err());
    }
}
