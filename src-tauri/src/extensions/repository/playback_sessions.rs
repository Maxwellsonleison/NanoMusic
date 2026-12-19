//! Instance lifecycle for playback acceptance. The archive reader keeps the
//! startup recovery journal even in builds without this live session driver.
use super::super::{coexistence, playback_authority};
use super::{checkpoint, fault, json, nonce, Deserialize, Repository, Result, StoreState, Value};
use std::time::{Duration, Instant};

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

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PlaybackOutcome {
    Closed,
    Failed,
}

const STABILITY: Duration = Duration::from_secs(30);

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
    stable_after: Option<Instant>,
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
            epoch: revision,
            ..Slot::default()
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
        let active = &mut slots.0[slot as usize];
        active.token = Some(instance.clone());
        active.stable_after =
            (entry.failures > 0).then(|| Instant::now() + STABILITY);
        self.commit_slots(self.state.clone(), slots)?;
        checkpoint("playback-open");
        Ok(json!({"instance":instance,"revision":self.state.revision}))
    }

    #[cfg(test)]
    pub(in crate::extensions) fn playback_active(&self, instance: &str) -> bool {
        self.playback.find(instance).is_some()
    }

    // The random token, not the global revision, identifies a specific mount.
    // Unrelated edits cannot discard a real fault. Reconfiguration revokes
    // affected tokens atomically with the selection or permission change.
    pub(in crate::extensions) fn playback_result(
        &mut self,
        instance: &str,
        outcome: PlaybackOutcome,
        observed_ms: u64,
    ) -> Result<Value> {
        self.playback_result_at(instance, outcome, observed_ms, Instant::now())
    }

    pub(in crate::extensions) fn playback_result_at(
        &mut self,
        instance: &str,
        outcome: PlaybackOutcome,
        observed_ms: u64,
        now: Instant,
    ) -> Result<Value> {
        use PlaybackOutcome::*;
        self.require_playback_tools()?;
        self.check(self.state.revision)?;
        let Some(slot) = self.playback.find(instance) else {
            return if outcome != Failed {
                Ok(self.snapshot())
            } else {
                Err(fault("CANCELLED", "instance", "instance revoked"))
            };
        };
        // Settle a streak once, in the same transaction as the terminal
        // result. A queued report or a late open must not count time that
        // the renderer never observed. Native elapsed time is also required.
        let mut next = self.state.clone();
        let mut slots = self.playback.clone();
        let active = &mut slots.0[slot as usize];
        active.token = None;
        let stable = active.stable_after.take().is_some_and(|due| now >= due)
            && Duration::from_millis(observed_ms) >= STABILITY;
        if outcome == Failed || stable {
            let id = self.state.desired[slot.key()]["packageId"]
                .as_str()
                .ok_or_else(|| fault("CANCELLED", "instance", "instance revoked"))?;
            let package = next
                .packages
                .iter_mut()
                .find(|p| p.id == id && !p.api2)
                .ok_or_else(|| fault("INVALID_REFERENCE", "package", "removed"))?;
            if stable {
                package.failures = 0;
                package.last_error = None;
            }
            if outcome == Failed {
                package.failures = package.failures.saturating_add(1);
                package.last_error = Some("RUNTIME_FAILED".into());
                if package.failures >= 3 {
                    package.quarantined = true;
                    self.save_reconfigured(next, &id.to_owned())?;
                    return Ok(self.snapshot());
                }
            }
            // A sibling opened before this transition cannot clear a newer fault.
            for sibling in PlaybackSlot::ALL {
                if next.desired[sibling.key()]["packageId"] == id {
                    slots.0[sibling as usize].stable_after = None;
                }
            }
        }
        self.commit_slots(next, slots)?;
        Ok(self.snapshot())
    }
}
