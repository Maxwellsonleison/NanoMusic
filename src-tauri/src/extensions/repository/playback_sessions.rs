//! Instance lifecycle for playback acceptance. The archive reader keeps the
//! startup recovery journal even in builds without this live session driver.
use super::super::{coexistence, playback_authority};
use super::{checkpoint, fault, json, nonce, Deserialize, Repository, Result, StoreState, Value};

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

// The selected package is already authoritative in StoreState. A fixture
// needs only one callback token and one change counter per fixed slot.
#[derive(Clone, Default)]
struct Slot {
    token: Option<String>,
    epoch: u64,
}

#[derive(Clone, Default)]
pub(super) struct Sessions([Slot; 2]);

impl Sessions {
    fn find(&self, token: &str) -> Option<PlaybackSlot> {
        PlaybackSlot::ALL
            .into_iter()
            .find(|slot| self.0[*slot as usize].token.as_deref() == Some(token))
    }

    fn count(&self) -> usize {
        self.0.iter().filter(|slot| slot.token.is_some()).count()
    }

    pub(super) fn diagnostics(&self) -> (usize, Value) {
        let mut epochs = json!({});
        for slot in PlaybackSlot::ALL {
            let epoch = self.0[slot as usize].epoch;
            if epoch != 0 {
                epochs[slot.key()] = json!(epoch);
            }
        }
        (self.count(), epochs)
    }

    fn invalidate(&mut self, slot: PlaybackSlot, revision: u64) {
        self.0[slot as usize] = Slot {
            token: None,
            epoch: revision,
        };
    }

    pub(super) fn reset(&mut self, revision: u64) {
        for slot in PlaybackSlot::ALL {
            self.invalidate(slot, revision);
        }
    }

    fn mark(&self, next: &mut StoreState) {
        next.recovery = (self.count() != 0).then(|| json!({"phase":"active"}));
    }

    pub(super) fn removing(&self, next: &mut StoreState, id: &str) -> Self {
        let mut slots = self.clone();
        for slot in PlaybackSlot::ALL {
            if next.desired[slot.key()]["packageId"] == id {
                slots.invalidate(slot, next.revision);
            }
        }
        slots.mark(next);
        slots
    }
}

impl Repository {
    // Publish token changes only after SQLite accepts the corresponding state.
    fn commit_slots(&mut self, mut next: StoreState, slots: Sessions) -> Result<()> {
        slots.mark(&mut next);
        self.save(next)?;
        self.playback = slots;
        Ok(())
    }

    fn callback(&self, token: &str) -> Result<(PlaybackSlot, &str)> {
        let revoked = || fault("CANCELLED", "instance", "instance revoked");
        let slot = self.playback.find(token).ok_or_else(revoked)?;
        let id = self.state.desired[slot.key()]["packageId"]
            .as_str()
            .ok_or_else(revoked)?;
        Ok((slot, id))
    }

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
        let mut slots = self.playback.clone();
        let mut changed = reconfigured.is_some();
        for slot in PlaybackSlot::ALL {
            let key = slot.key();
            if reset
                || next.desired[key] != desired[key]
                || (!desired[key].is_null()
                    && next.desired["enabled"][key] != desired["enabled"][key])
                || desired[key]["packageId"].as_str().is_some_and(|id| {
                    reconfigured
                        .as_ref()
                        .is_some_and(|change| change.affects(id, slot))
                })
            {
                slots.invalidate(slot, self.state.revision + 1);
                changed = true;
            }
        }
        next.desired = desired;
        if changed {
            next.generation += 1;
        }
        self.commit_slots(next, slots)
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
        let denied = || fault("PERMISSION_DENIED", "activation", "version not active");
        let entry = self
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
            .ok_or_else(denied)?;
        let v = entry
            .versions
            .iter()
            .find(|v| v.digest == digest)
            .ok_or_else(denied)?;
        let m = self.playback_manifest(id, digest)?;
        playback_authority::validate_grants(&m, &v.grants)?;
        coexistence::check_slot(&m, key, &self.state.desired[key]["id"], &v.grants)?;
        let instance = nonce()?;
        let mut slots = self.playback.clone();
        slots.0[slot as usize].token = Some(instance.clone());
        self.commit_slots(self.state.clone(), slots)?;
        checkpoint("playback-open");
        Ok(json!({"instance":instance,"revision":self.state.revision}))
    }

    pub(in crate::extensions) fn playback_failed(
        &mut self,
        revision: u64,
        instance: &str,
    ) -> Result<Value> {
        self.require_playback_tools()?;
        self.check(revision)?;
        let (slot, owner) = self.callback(instance)?;
        let id = owner.to_owned();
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
            self.release_slot(next, slot)?;
        }
        Ok(self.snapshot())
    }

    pub fn healthy(&mut self, revision: u64, instance: &str) -> Result<Value> {
        self.require_playback_tools()?;
        self.check(revision)?;
        let (_, id) = self.callback(instance)?;
        let mut next = self.state.clone();
        let p = next
            .packages
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| fault("INVALID_REFERENCE", "package", "removed"))?;
        if p.failures != 0 {
            p.failures = 0;
            p.last_error = None;
            self.save(next)?;
        }
        Ok(self.snapshot())
    }

    fn release_slot(&mut self, next: StoreState, slot: PlaybackSlot) -> Result<()> {
        let mut slots = self.playback.clone();
        slots.0[slot as usize].token = None;
        self.commit_slots(next, slots)
    }

    pub fn close(&mut self, instance: &str) -> Result<()> {
        self.require_playback_tools()?;
        if let Some(slot) = self.playback.find(instance) {
            self.release_slot(self.state.clone(), slot)?;
        }
        Ok(())
    }
}
