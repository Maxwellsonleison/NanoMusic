//! Instance lifecycle for playback acceptance. The archive reader keeps the
//! startup recovery journal even in builds without this live session driver.
use super::super::{coexistence, playback_authority};
use super::{
    checkpoint, fault, json, nonce, Instance, PlaybackSlot, Repository, Result, StoreState, Value,
};

impl Repository {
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
            digest: digest.into(),
            slot,
        };
        let mut next = self.state.clone();
        // A remount supersedes only this slot. Late callbacks still carry the old nonce.
        next.recovery = Self::activity_for(
            self.instances
                .values()
                .filter(|i| i.slot != slot)
                .chain(std::iter::once(&record)),
        );
        self.save(next)?;
        checkpoint("playback-open");
        self.instances.retain(|_, i| i.slot != slot);
        self.instances.insert(instance.clone(), record);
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
        next.recovery = Self::activity_for(
            self.instances
                .iter()
                .filter_map(|(key, value)| (key != instance).then_some(value)),
        );
        self.save(next)?;
        self.instances.remove(instance);
        Ok(())
    }

    pub fn close(&mut self, instance: &str) -> Result<()> {
        self.require_playback_tools()?;
        if self.instances.contains_key(instance) {
            self.save_without_instance(self.state.clone(), instance)?;
        }
        Ok(())
    }
}
