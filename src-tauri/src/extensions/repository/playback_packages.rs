//! Management of installed format 2 versions. Playback sessions and recovery
//! stay in the repository, independent of configuration and preset migration.
use super::super::{coexistence, playback_authority};
use super::{
    checkpoint, fault, identity, manifest, PlaybackChange, PlaybackSlot, Repository, Result, Value,
};

impl Repository {
    pub(super) fn playback_manifest(&self, id: &str, digest: &str) -> Result<Value> {
        self.require_playback_tools()?;
        let version = self.state.packages.iter()
            .find(|entry| !entry.api2 && entry.id == id)
            .and_then(|entry| entry.versions.iter().find(|v| v.digest == digest))
            .ok_or_else(|| fault("INVALID_REFERENCE", "version", "playback version not installed"))?;
        // Reject retired records before reading a potentially damaged inventory.
        if self.read_format(id, version)? != Some(2) {
            return Err(fault("INCOMPATIBLE", "format", "archived playback version is read-only"));
        }
        let m = manifest(&self.load(digest)?)?;
        coexistence::format(&m)?;
        if identity(&m)?.0 != id {
            return Err(fault("PERMISSION_DENIED", "package", "identity mismatch"));
        }
        Ok(m)
    }

    pub fn configure(
        &mut self,
        revision: u64,
        id: &str,
        digest: &str,
        grants: Vec<String>,
        settings: Value,
    ) -> Result<Value> {
        self.check(revision)?;
        let m = self.playback_manifest(id, digest)?;
        playback_authority::validate_configured_grants(&m, &grants)?;
        playback_authority::validate_settings(&m, &settings)?;
        let mut next = self.state.clone();
        let p = next
            .packages
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| fault("INVALID_REFERENCE", "package", "unknown package"))?;
        let v = p
            .versions
            .iter_mut()
            .find(|v| v.digest == digest)
            .ok_or_else(|| fault("INVALID_REFERENCE", "version", "unknown version"))?;
        // Grant order is immaterial. The first explicit candidate approval
        // still freezes its values even when they happen to match defaults.
        if v.prepared
            && v.settings == settings
            && v.grants.len() == grants.len()
            && grants.iter().all(|grant| v.grants.contains(grant))
        {
            return Ok(self.snapshot());
        }
        // Effects use no lyric data. Only narrow the invalidation when all
        // other grants and settings match and lyrics are genuinely optional.
        let lyrics_only = v.prepared
            && v.settings == settings
            && m["capabilities"]["optional"]
                .as_array()
                .is_some_and(|caps| caps.iter().any(|c| c == "lyrics.current"))
            && v.grants
                .iter()
                .all(|g| g == "lyrics.current" || grants.contains(g))
            && grants
                .iter()
                .all(|g| g == "lyrics.current" || v.grants.contains(g));
        v.grants = grants;
        v.settings = settings;
        v.prepared = true;
        let current = p.current.as_deref() == Some(digest);
        checkpoint("migration-copy");
        if !current {
            self.save(next)?;
        } else if lyrics_only {
            let desired = next.desired.clone();
            self.save_selection(
                next,
                desired,
                Some(PlaybackChange::Slot(id, PlaybackSlot::Lyrics)),
            )?;
        } else {
            self.save_reconfigured(next, id)?;
        }
        checkpoint("candidate-saved");
        Ok(self.snapshot())
    }
    pub(in crate::extensions) fn activate(
        &mut self,
        revision: u64,
        id: &str,
        digest: &str,
        settings: Value,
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
        let mut next = self.state.clone();
        let p = next
            .packages
            .iter_mut()
            .find(|p| p.id == id && !p.api2 && !p.quarantined)
            .ok_or_else(|| fault("PERMISSION_DENIED", "activation", "unavailable package"))?;
        let version = p
            .versions
            .iter_mut()
            .find(|v| v.digest == digest)
            .ok_or_else(|| fault("INVALID_REFERENCE", "version", "unknown version"))?;
        let m = self.playback_manifest(id, digest)?;
        playback_authority::validate_grants(&m, &version.grants)?;
        playback_authority::validate_settings(&m, &settings)?;
        // Only an unprepared candidate may receive migrated settings. A
        // rollback or retry reuses the version's own approved configuration.
        if (p.candidate.as_deref() != Some(digest) || version.prepared)
            && settings != version.settings
        {
            return Err(fault(
                "INVALID_REFERENCE",
                "settings",
                "version settings changed",
            ));
        }
        version.settings = settings;
        version.prepared = true;
        if p.current.as_deref() != Some(digest) {
            p.previous = p.current.replace(digest.to_owned());
        }
        p.candidate = None;
        p.enabled = true;
        p.failures = 0;
        p.last_error = None;
        p.versions
            .retain(|v| v.digest == digest || Some(&v.digest) == p.previous.as_ref());
        checkpoint("before-version-commit");
        self.save_reconfigured(next, id)?;
        checkpoint("after-version-commit");
        let _ = self.collect();
        Ok(self.snapshot())
    }

    pub fn preset(&mut self, revision: u64, id: &str, digest: &str, preset: &str) -> Result<Value> {
        self.check(revision)?;
        self.require_playback_tools()?;
        if self.state.safe_mode {
            return Err(fault(
                "SAFE_MODE",
                "preset",
                "resume explicitly from management",
            ));
        }
        let mut next = self.state.clone();
        let version = next
            .packages
            .iter_mut()
            .find(|p| {
                !p.api2
                    && p.id == id
                    && p.current.as_deref() == Some(digest)
                    && p.enabled
                    && !p.quarantined
            })
            .and_then(|p| p.versions.iter_mut().find(|v| v.digest == digest))
            .ok_or_else(|| fault("PERMISSION_DENIED", "preset", "version not active"))?;
        let manifest = self.playback_manifest(id, digest)?;
        let (desired, settings) = coexistence::preset(
            &manifest,
            preset,
            &next.desired,
            &version.settings,
            &version.grants,
        )?;
        let reconfigured = (version.settings != settings).then_some(PlaybackChange::Package(id));
        version.settings = settings;
        self.save_selection(next, desired, reconfigured)?;
        Ok(self.snapshot())
    }
}
