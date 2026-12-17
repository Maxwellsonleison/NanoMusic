//! Keep SQLite's FULL synchronous commit under the repository mutex. For a
//! large transaction, run the passive WAL checkpoint after releasing it.
use super::{super::commands::RepoHandle, Repository, Result};
use rusqlite::{Connection, OpenFlags};
use std::path::PathBuf;

impl Repository {
    // Skip opening a second connection for short queues. The package/state
    // index bounds this probe even with a full ledger. A count including
    // completed tasks is conservative and never used for authorization.
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    pub(in crate::extensions) fn large_queue(&self, package: Option<&str>) -> bool {
        let filter = if package.is_some() {
            "WHERE package_id=?1"
        } else {
            ""
        };
        let sql = format!("SELECT EXISTS(SELECT 1 FROM audio_tasks {filter} LIMIT 1 OFFSET 127)");
        self.db
            .query_row(&sql, rusqlite::params_from_iter(package), |row| row.get(0))
            .unwrap_or(false)
    }

    pub(in crate::extensions) fn large_install(&self, ticket: &str) -> bool {
        self.stages.get(ticket).is_some_and(|stage| {
            stage
                .package
                .content
                .values()
                .map(|file| file.len())
                .sum::<usize>()
                >= 4 * 1024 * 1024
        })
    }
}

impl RepoHandle {
    pub(in crate::extensions) fn with_checkpoint<T>(
        &self,
        large: impl FnOnce(&Repository) -> bool,
        work: impl FnOnce(&mut Repository) -> Result<T>,
    ) -> Result<T> {
        let (result, path) = self.with(|repo| {
            if !large(repo) {
                return Ok((work(repo), None));
            }
            let Some(path) = repo.db.path().filter(|p| !p.is_empty()).map(PathBuf::from) else {
                return Ok((work(repo), None));
            };
            let previous = repo
                .db
                .query_row("PRAGMA wal_autocheckpoint", [], |row| row.get::<_, i64>(0))
                .map_err(super::storage)?;
            repo.db
                .pragma_update(None, "wal_autocheckpoint", 0)
                .map_err(super::storage)?;
            let before = repo.db.total_changes();
            let result = work(repo);
            // Always restore, even on failed validation. A checkpoint failure
            // must never turn a committed install or maintenance intent into an error.
            if repo
                .db
                .pragma_update(None, "wal_autocheckpoint", previous)
                .is_err()
            {
                eprintln!("Could not restore automatic plugin repository checkpoints");
            }
            Ok((result, (before != repo.db.total_changes()).then_some(path)))
        })?;
        if let Some(path) = path {
            // PASSIVE never waits for a competing writer. Subsequent automatic
            // checkpoints pick up any remaining frames.
            let _ = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
                .and_then(|db| db.execute_batch("PRAGMA wal_checkpoint(PASSIVE)"));
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bulk_write_restores_checkpoint_policy_on_success_and_failure() {
        let dir = std::env::temp_dir().join(crate::extensions::authority::nonce().unwrap());
        let path = dir.join("checkpoints.sqlite");
        let repo = Repository::open_for_app(&path).unwrap();
        repo.db
            .pragma_update(None, "wal_autocheckpoint", 137)
            .unwrap();
        let store = RepoHandle::new(repo);
        let threshold = |repo: &mut Repository| -> Result<i64> {
            Ok(repo
                .db
                .query_row("PRAGMA wal_autocheckpoint", [], |row| row.get(0))
                .unwrap())
        };
        let result = store.with_checkpoint(
            |_| true,
            |repo| {
                assert_eq!(threshold(repo)?, 0);
                repo.install(repo.state.revision, "missing")
            },
        );
        assert_eq!(result.unwrap_err().code, "CANCELLED");
        assert_eq!(store.with(threshold).unwrap(), 137);
        store
            .with_checkpoint(|_| true, |repo| repo.safe(repo.state.revision, true))
            .unwrap();
        assert_eq!(store.with(threshold).unwrap(), 137);
        drop(store);
        assert!(Repository::open_for_app(&path).unwrap().state.safe_mode);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
