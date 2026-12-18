//! Instance lifecycle for playback acceptance. The archive reader keeps the
//! startup recovery journal even in builds without this live session driver.
use super::super::{coexistence, playback_authority};
use super::{checkpoint, fault, json, nonce, Deserialize, Repository, Result, StoreState, Value};

use std::collections::{BTreeMap, HashMap};

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PlaybackSlot {
    Effect,
    Lyrics,
}

impl PlaybackSlot {
    const ALL: [Self; 2] = [Self::Effect, Self::Lyrics];

    fn key(self) -> &'static str {
        match self {
            Self::Effect => "effect",
            Self::Lyrics => "lyrics",
        }
    }
}

// A configuration edit can invalidate one capability or the entire package.
pub(super) enum PlaybackChange<'a> {
    Package(&'a str),
    Slot(&'a str, PlaybackSlot),
}

impl PlaybackChange<'_> {
    fn affects(&self, id: &str, slot: PlaybackSlot) -> bool {
        match *self {
            Self::Package(package) => package == id,
            Self::Slot(package, target) => package == id && target == slot,
        }
    }
}

// A playback instance is a revocable health/recovery record. It owns no
// package bytes, media handles, capability tokens or mutable settings.
struct Instance {
    id: String,
    slot: PlaybackSlot,
}

#[derive(Default)]
pub(super) struct Sessions {
    instances: HashMap<String, Instance>,
    epochs: BTreeMap<&'static str, u64>,
}

// Persist only an interruption marker, never instance identities or slot data.
fn activity(active: bool) -> Option<Value> {
    active.then(|| json!({"phase":"active"}))
}

impl Sessions {
    pub(super) fn diagnostics(&self) -> (usize, Value) {
        (self.instances.len(), json!(self.epochs))
    }

    pub(super) fn prepare_removal(&self, next: &mut StoreState, id: &str) {
        next.recovery = activity(self.instances.values().any(|i| i.id != id));
    }

    pub(super) fn removed(&mut self, previous: &StoreState, id: &str) {
        self.instances.retain(|_, i| i.id != id);
        for slot in PlaybackSlot::ALL {
            if previous.desired[slot.key()]["packageId"] == id {
                self.epochs.insert(slot.key(), previous.revision + 1);
            }
        }
    }

    pub(super) fn reset(&mut self, revision: u64) {
        self.instances.clear();
        for slot in PlaybackSlot::ALL {
            self.epochs.insert(slot.key(), revision);
        }
    }
}

impl Repository {
    pub(super) fn save_selection(
        &mut self,
        mut next: StoreState,
        desired: Value,
        reconfigured: Option<PlaybackChange<'_>>,
    ) -> Result<()> {
        if reconfigured.is_none() && next.desired == desired {
            return Ok(());
        }
        let reset = desired["schemaVersion"] != 2
            || (!next.desired.is_null() && next.desired["schemaVersion"] != 2);
        let affected = |id: &str, slot| {
            reconfigured
                .as_ref()
                .is_some_and(|change| change.affects(id, slot))
        };
        let changed: Vec<_> = PlaybackSlot::ALL
            .into_iter()
            .filter(|slot| {
                let key = slot.key();
                reset
                    || next.desired[key] != desired[key]
                    || (!desired[key].is_null()
                        && next.desired["enabled"][key] != desired["enabled"][key])
                    || desired[key]["packageId"]
                        .as_str()
                        .is_some_and(|id| affected(id, *slot))
            })
            .collect();
        next.desired = desired;
        if changed.is_empty() && reconfigured.is_none() {
            return self.save(next);
        }
        let keep = |i: &Instance| !affected(&i.id, i.slot) && !changed.contains(&i.slot);
        next.generation += 1;
        next.recovery = activity(self.playback.instances.values().any(keep));
        // A failed SQLite commit must leave both existing sessions usable.
        self.save(next)?;
        self.playback.instances.retain(|_, i| keep(i));
        for slot in changed {
            self.playback.epochs.insert(slot.key(), self.state.revision);
        }
        Ok(())
    }
    // Revoke only after durable commit. A failed change must leave the live
    // version, sibling slots and recovery record consistent with SQLite.
    pub(super) fn save_reconfigured(&mut self, next: StoreState, id: &str) -> Result<()> {
        let desired = next.desired.clone();
        self.save_selection(next, desired, Some(PlaybackChange::Package(id)))
    }

    pub(in crate::extensions) fn open_playback(
        &mut self,
        revision: u64,
        id: &str,
        digest: &str,
        slot: PlaybackSlot,
    ) -> Result<Value> {
        self.check(revision)?;
        self.require_playback_tools()?;
        if self.state.safe_mode {
            return Err(fault(
                "SAFE_MODE",
                "activation",
                "resume explicitly from management",
            ));
        }
        let key = slot.key();
        if self.state.desired[key]["packageId"] != id || self.state.desired["enabled"][key] != true
        {
            return Err(fault(
                "CANCELLED",
                key,
                "playback slot is no longer selected",
            ));
        }
        let v = self
            .state
            .packages
            .iter()
            .find(|p| {
                p.id == id
                    && !p.api2
                    && p.enabled
                    && !p.quarantined
                    && p.current.as_deref() == Some(digest)
            })
            .and_then(|p| p.versions.iter().find(|v| v.digest == digest))
            .ok_or_else(|| fault("PERMISSION_DENIED", "activation", "version not active"))?;
        let m = self.playback_manifest(id, digest)?;
        playback_authority::validate_grants(&m, &v.grants)?;
        coexistence::check_slot(&m, key, &self.state.desired[key]["id"], &v.grants)?;
        let instance = nonce()?;
        let record = Instance {
            id: id.into(),
            slot,
        };
        let mut next = self.state.clone();
        // A remount supersedes only this slot. Late callbacks still carry the old nonce.
        next.recovery = activity(true);
        self.save(next)?;
        checkpoint("playback-open");
        self.playback.instances.retain(|_, i| i.slot != slot);
        self.playback.instances.insert(instance.clone(), record);
        Ok(json!({"instance":instance,"revision":self.state.revision}))
    }

    pub(in crate::extensions) fn playback_failed(
        &mut self,
        revision: u64,
        instance: &str,
    ) -> Result<Value> {
        self.require_playback_tools()?;
        self.check(revision)?;
        let id = self
            .playback
            .instances
            .get(instance)
            .ok_or_else(|| fault("CANCELLED", "instance", "instance revoked"))?
            .id
            .clone();
        let mut next = self.state.clone();
        let p = next
            .packages
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| fault("INVALID_REFERENCE", "package", "removed"))?;
        p.failures = p.failures.saturating_add(1);
        p.quarantined = p.failures >= 3;
        p.last_error = Some("RUNTIME_FAILED".into());
        if p.quarantined {
            self.save_reconfigured(next, &id)?;
        } else {
            self.save_without_instance(next, instance)?;
        }
        Ok(self.snapshot())
    }

    pub fn healthy(&mut self, revision: u64, instance: &str) -> Result<Value> {
        self.require_playback_tools()?;
        self.check(revision)?;
        let i = self
            .playback
            .instances
            .get(instance)
            .ok_or_else(|| fault("CANCELLED", "instance", "revoked"))?;
        let mut next = self.state.clone();
        if let Some(p) = next.packages.iter_mut().find(|p| p.id == i.id) {
            p.failures = 0;
            p.last_error = None;
        }
        self.save(next)?;
        Ok(self.snapshot())
    }
    fn save_without_instance(&mut self, mut next: StoreState, instance: &str) -> Result<()> {
        next.recovery = activity(self.playback.instances.keys().any(|key| key != instance));
        self.save(next)?;
        self.playback.instances.remove(instance);
        Ok(())
    }

    pub fn close(&mut self, instance: &str) -> Result<()> {
        self.require_playback_tools()?;
        if self.playback.instances.contains_key(instance) {
            self.save_without_instance(self.state.clone(), instance)?;
        }
        Ok(())
    }
}
