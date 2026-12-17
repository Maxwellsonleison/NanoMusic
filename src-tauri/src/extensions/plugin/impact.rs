//! Compare verified declarations independently of which sources have saved tasks.
use super::{AudioFormat, Contribution, Manifest};
use crate::extensions::worker::NetworkOperation;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize)]
pub(crate) struct Impact {
    current: Profile,
    candidate: Profile,
    contributions: Vec<Change>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Profile {
    version: String,
    author: String,
    host_api: String,
    network_methods: Vec<&'static str>,
}

#[derive(Serialize)]
struct Change {
    kind: &'static str,
    id: String,
    before: Option<Contract>,
    after: Option<Contract>,
}

#[derive(Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Contract {
    data_version: Option<u32>,
    readable_data_versions: BTreeSet<u32>,
    formats: BTreeSet<AudioFormat>,
}

impl Manifest {
    fn profile(&self) -> Profile {
        let network_methods = NetworkOperation::available(self.host_api_minor())
            .filter(|_| self.has_executable() && !self.network_domains.is_empty())
            .map(|(name, _)| name)
            .collect();
        Profile {
            version: self.version.clone(),
            author: self.author.name.clone(),
            host_api: format!("{}.{}", self.host_api.major, self.host_api.min_minor),
            network_methods,
        }
    }

    fn contracts(&self) -> BTreeMap<(&'static str, &str), Contract> {
        self.contributions
            .iter()
            .map(|item| match item {
                Contribution::Theme { id, .. } => (("ui.theme", id.as_str()), Contract::default()),
                Contribution::Lyrics {
                    id, data_version, ..
                } => (
                    ("source.lyrics", id.as_str()),
                    Contract {
                        data_version: Some(*data_version),
                        ..Default::default()
                    },
                ),
                Contribution::Audio {
                    id,
                    data_version,
                    readable_data_versions,
                    formats,
                    ..
                } => (
                    ("source.download", id.as_str()),
                    Contract {
                        data_version: Some(*data_version),
                        readable_data_versions: readable_data_versions.iter().copied().collect(),
                        formats: formats.iter().copied().collect(),
                    },
                ),
            })
            .collect()
    }

    pub(crate) fn impact_from(&self, current: &Self) -> Impact {
        let mut before = current.contracts();
        let mut after = self.contracts();
        let keys: BTreeSet<_> = before.keys().chain(after.keys()).copied().collect();
        let contributions = keys
            .into_iter()
            .filter_map(|(kind, id)| {
                let old = before.remove(&(kind, id));
                let new = after.remove(&(kind, id));
                (old != new).then(|| Change {
                    kind,
                    id: id.into(),
                    before: old,
                    after: new,
                })
            })
            .collect();
        Impact {
            current: current.profile(),
            candidate: self.profile(),
            contributions,
        }
    }
}
