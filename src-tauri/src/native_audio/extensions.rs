//! Opt-in Windows lab. Installed, enabled and attached are different states.
use super::{output::BufferedFrame, Player, Shared, Source};
use nano_audio_runtime::{Chain, Decoder, Metrics, Node, Package, Worker, BLOCK, LOOKAHEAD};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    env::current_exe,
    sync::{atomic::Ordering::*, Arc, Mutex},
};
use tauri::{AppHandle, Manager, WebviewWindow};

type Module = Arc<Package>;
static ENABLED: Mutex<Vec<Module>> = Mutex::new(Vec::new());

#[cfg(test)]
mod device_validation;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn broken_storage_does_not_enable_or_load_a_guest() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        let mut enabled = Vec::new();
        registry(&db, &mut enabled, Action::List).unwrap();
        db.execute("INSERT INTO packages VALUES('bad.id','not-a-package')", [])
            .unwrap();
        let list = registry(&db, &mut enabled, Action::List).unwrap();
        assert_eq!(list, json!({"damaged":1,"items":[]}));
        assert_eq!(
            registry(
                &db,
                &mut enabled,
                Action::Enable {
                    digest: "bad.id".into()
                }
            )
            .unwrap_err(),
            "unknown-package"
        );
        assert!(enabled.is_empty());
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    List,
    Review {
        raw: String,
    },
    Install {
        raw: String,
        digest: String,
        signer: String,
    },
    Enable {
        digest: String,
    },
    Disable {
        digest: String,
    },
    Remove {
        digest: String,
    },
}

fn manage(app: AppHandle, action: Action) -> Result<Value, String> {
    if let Action::Review { raw } = action {
        return Ok(json!(Package::parse(&raw)?.info()));
    }
    let dir = app.path().app_data_dir().map_err(|_| "storage")?;
    std::fs::create_dir_all(&dir).map_err(|_| "storage")?;
    let mut enabled = ENABLED.lock().map_err(|_| "registry-busy")?;
    let db =
        rusqlite::Connection::open(dir.join("audio-extensions.sqlite3")).map_err(|_| "storage")?;
    registry(&db, &mut enabled, action)
}

fn registry(
    db: &rusqlite::Connection,
    enabled: &mut Vec<Module>,
    action: Action,
) -> Result<Value, String> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS packages (id TEXT PRIMARY KEY, raw TEXT NOT NULL)",
    )
    .map_err(|_| "storage")?;
    let mut installed = Vec::new();
    let mut damaged = 0;
    {
        let mut query = db
            .prepare("SELECT id,substr(raw,1,196609) FROM packages ORDER BY id LIMIT 17")
            .map_err(|_| "storage")?;
        let rows = query
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|_| "storage")?;
        for row in rows {
            let (id, raw) = row.map_err(|_| "storage")?;
            match Package::parse(&raw) {
                Ok(pack) if pack.info().manifest.id == id => installed.push(pack),
                _ => damaged += 1,
            }
        }
    }
    let lookup = |id: &str| enabled.iter().find(|p| p.info().manifest.id == id);
    let idle = |id: &str| {
        if lookup(id).is_some_and(|p| Arc::strong_count(p) > 1) {
            Err("in-use")
        } else {
            Ok(())
        }
    };
    match action {
        Action::List => {
            let items: Vec<_> = installed
                .iter()
                .map(|p| {
                    let info = p.info();
                    let active = lookup(&info.manifest.id);
                    json!({
                        "info": info,
                        "enabled": active.is_some(),
                        "attached": active.is_some_and(|p| Arc::strong_count(p)>1)
                    })
                })
                .collect();
            return Ok(json!({"items":items,"damaged":damaged}));
        }
        Action::Install {
            raw,
            digest,
            signer,
        } => {
            let new = Package::parse(&raw)?;
            let info = new.info();
            if info.signer != signer || info.digest != digest {
                return Err("review-changed".into());
            }
            let id = &info.manifest.id;
            idle(id)?;
            if let Some(old) = installed.iter().find(|p| p.info().manifest.id == *id) {
                new.upgrade_from(old.info())?;
            } else if installed.len() + damaged >= 16 {
                return Err("package-limit".into());
            }
            // Only a confirmed installation may initialise a guest, with no media.
            drop(Worker::start(
                &current_exe().map_err(|_| "worker-path")?,
                &new,
            )?);
            db.execute(
                "INSERT OR REPLACE INTO packages(id,raw) VALUES (?1,?2)",
                (id, raw),
            )
            .map_err(|_| "storage")?;
            enabled.retain(|p| p.info().manifest.id != *id);
        }
        Action::Enable { ref digest }
        | Action::Disable { ref digest }
        | Action::Remove { ref digest } => {
            let pack = installed
                .into_iter()
                .find(|p| p.info().digest == *digest)
                .ok_or("unknown-package")?;
            let id = &pack.info().manifest.id;
            idle(id)?;
            if matches!(action, Action::Remove { .. }) {
                db.execute("DELETE FROM packages WHERE id=?1", [id])
                    .map_err(|_| "storage")?;
            }
            enabled.retain(|p| p.info().manifest.id != *id);
            if matches!(action, Action::Enable { .. }) {
                enabled.push(Arc::new(pack));
            }
        }
        Action::Review { .. } => unreachable!(),
    }
    Ok(Value::Null)
}

#[tauri::command]
pub async fn audio_extensions(
    app: AppHandle,
    window: WebviewWindow,
    request: Action,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("main-player-only".into());
    }
    tauri::async_runtime::spawn_blocking(move || manage(app, request))
        .await
        .map_err(|_| "registry-busy".to_string())?
}

#[derive(Clone)]
pub(super) struct Plan {
    backend: Option<Module>,
    pub processors: Vec<Module>,
    amounts: Vec<f32>,
    bypass: bool,
    faults: Vec<(String, &'static str)>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Status {
    backend: Option<String>,
    processors: Vec<String>,
    amounts: Vec<f32>,
    bypass: bool,
    metrics: Metrics,
    queued_frames: usize,
}
type Frame = [f32; 2];
pub(super) struct Route {
    chain: Chain,
    pending: VecDeque<Frame>,
    block: Box<[Frame; BLOCK + LOOKAHEAD]>,
    position: u64,
    // Keep the package leases until all workers and buffers have been dropped.
    pub plan: Plan,
}

impl Route {
    pub fn status(&self, s: &Shared) -> Status {
        Status {
            backend: self.plan.backend.as_ref().map(|p| p.info().digest.clone()),
            processors: self
                .plan
                .processors
                .iter()
                .map(|p| p.info().digest.clone())
                .collect(),
            amounts: self.plan.amounts.clone(),
            bypass: self.plan.bypass,
            metrics: self.chain.metrics.clone(),
            queued_frames: s.fifo.len(),
        }
    }

    pub fn mix(&mut self, amounts: Vec<f32>, bypass: bool) -> Result<(), String> {
        self.chain.set(&amounts, bypass)?;
        self.plan.amounts = amounts;
        self.plan.bypass = bypass;
        Ok(())
    }

    pub fn fill(&mut self, src: &mut Source, s: &Shared) -> Result<(), String> {
        let ahead = self.chain.metrics.lookahead;
        let mut free = s.fifo.capacity().saturating_sub(s.fifo.len());
        // Accumulate a full producer block rather than doing two pipe round
        // trips per node for every small device callback. Top up on preroll.
        while free >= BLOCK || (free > 0 && !s.running.load(Acquire)) {
            let desired = free.min(BLOCK);
            while self.pending.len() < desired + ahead {
                let Some(frame) = src.next()? else { break };
                self.pending.push_back(frame);
            }
            let n = desired.min(self.pending.len());
            if n == 0 {
                s.eof.store(true, Release);
                break;
            }
            for (i, frame) in self.block[..n + ahead].iter_mut().enumerate() {
                *frame = self.pending.get(i).copied().unwrap_or_default();
            }
            self.chain
                .process(&mut self.block[..n + ahead], n, self.position)?;
            if self.plan.faults.len() != self.chain.metrics.faults.len() {
                self.plan.faults.clone_from(&self.chain.metrics.faults);
            }
            for (&processed, raw) in self.block[..n].iter().zip(self.pending.drain(..n)) {
                s.fifo
                    .push(BufferedFrame {
                        raw,
                        processed: Some(processed),
                    })
                    .map_err(|_| "buffer-full")?;
            }
            self.position += n as u64;
            free -= n;
        }
        Ok(())
    }
}

impl Player {
    // A failed guest never supplies the resume time or gets restarted here.
    // Park the same device and official reader, pending a fresh play intent.
    pub(super) fn park_builtin(&mut self, reason: String) {
        self.shared.freeze();
        let pos = self.snapshot(false).position_ms;
        self.extension_error = Some(reason);
        self.source.plugin = None;
        self.route = None;
        if self.shared.fault.load(Acquire) || self.refill(pos, false).is_err() {
            self.shared.fault.store(true, Release);
        }
    }

    pub(super) fn transport(&mut self, playing: bool) -> bool {
        let pos = self.shared.position.load(Acquire) * 1000 / self.rate as u64;
        if let Some(decoder) = &mut self.source.plugin {
            if let Err(error) = decoder.transport(playing, pos) {
                self.park_builtin(error.into());
                return false;
            }
        }
        true
    }

    pub(super) fn change_mix(&mut self, amounts: Vec<f32>, bypass: bool) -> Result<(), String> {
        let route = self.route.as_mut().ok_or("no-chain")?;
        if self.shared.running.load(Acquire) {
            return route.mix(amounts, bypass);
        }
        // The paused FIFO would otherwise still contain the old mix on resume.
        if amounts.len() != route.plan.processors.len()
            || amounts.iter().any(|v| !(0.0..=1.0).contains(v))
        {
            return Err("invalid-mix".into());
        }
        let plan = Plan {
            amounts,
            bypass,
            ..route.plan.clone()
        };
        let pos = self.snapshot(false).position_ms;
        self.activate(Some(plan), pos, false)
    }
    pub(super) fn configure(
        &mut self,
        backend: Option<String>,
        processors: Vec<String>,
    ) -> Result<(), String> {
        if self.shared.running.load(Acquire) || self.shared.fault.load(Acquire) {
            return Err("pause-required".into());
        }
        if processors.len() > 3
            || processors
                .iter()
                .enumerate()
                .any(|(i, p)| processors[..i].contains(p))
        {
            return Err("chain-limit".into());
        }
        let plan = if backend.is_none() && processors.is_empty() {
            None
        } else {
            let enabled = ENABLED.lock().map_err(|_| "registry-busy")?;
            let find = |digest: &String| {
                enabled
                    .iter()
                    .find(|p| p.info().digest == *digest)
                    .cloned()
                    .ok_or("not-enabled")
            };
            let amounts = processors
                .iter()
                .map(|p| {
                    self.route
                        .as_ref()
                        .and_then(|r| {
                            r.plan
                                .processors
                                .iter()
                                .position(|old| old.info().digest == *p)
                                .map(|i| r.plan.amounts[i])
                        })
                        .unwrap_or(1.)
                })
                .collect();
            Some(Plan {
                backend: backend.as_ref().map(find).transpose()?,
                processors: processors.iter().map(find).collect::<Result<_, _>>()?,
                amounts,
                bypass: self.route.as_ref().is_some_and(|r| r.plan.bypass),
                faults: Vec::new(),
            })
        };
        let pos = self.snapshot(false).position_ms;
        self.activate(plan, pos, false)?;
        self.extension_error = None;
        Ok(())
    }

    pub(super) fn activate(
        &mut self,
        plan: Option<Plan>,
        ms: u64,
        playing: bool,
    ) -> Result<(), String> {
        let mut decoder = None;
        let candidate = if let Some(plan) = plan {
            let exe = current_exe().map_err(|_| "worker-path")?;
            // A Rust test runner has no audio worker entry point.
            #[cfg(test)]
            let exe = std::env::var_os("NM_AUDIO_TEST_WORKER")
                .map(std::path::PathBuf::from)
                .unwrap_or(exe);
            if let Some(backend) = &plan.backend {
                let file = self
                    .grant
                    .as_ref()
                    .ok_or("wav-only")?
                    .try_clone()
                    .map_err(|_| "grant-unavailable")?;
                let guest = Decoder::open(&exe, backend, file, self.rate)?;
                if guest.rate != self.source.rate
                    || ((guest.length * 1000 + guest.rate as u64 / 2) / guest.rate as u64)
                        .abs_diff(self.source.duration_ms)
                        > 1
                {
                    return Err("stream-mismatch".into());
                }
                decoder = Some(guest);
            }
            let nodes = plan
                .processors
                .iter()
                .zip(&plan.amounts)
                .map(|(p, amount)| {
                    if plan
                        .faults
                        .iter()
                        .any(|(id, _)| *id == p.info().manifest.id)
                    {
                        Ok(Node::disabled(p.clone()))
                    } else {
                        Node::new(&exe, p.clone(), self.rate, *amount)
                    }
                })
                .collect::<Result<Vec<_>, _>>()?;
            let mut chain = Chain::new(nodes, self.rate)?;
            chain.set(&plan.amounts, plan.bypass)?;
            chain.metrics.faults.clone_from(&plan.faults);
            Some(Route {
                plan,
                chain,
                pending: VecDeque::with_capacity(BLOCK + LOOKAHEAD),
                block: Box::new([[0.; 2]; BLOCK + LOOKAHEAD]),
                position: ms.min(self.source.duration_ms) * self.rate as u64 / 1000,
            })
        } else {
            None
        };
        let old_route = std::mem::replace(&mut self.route, candidate);
        let old_decoder = std::mem::replace(&mut self.source.plugin, decoder);
        let pos = self.snapshot(false).position_ms;
        if let Err(err) = self.refill(ms, playing) {
            // A failed candidate must not contaminate the parked FIFO or seek cursor.
            self.source.plugin = old_decoder;
            self.route = old_route;
            if let Some(r) = &mut self.route {
                r.pending.clear();
                r.position = pos * self.rate as u64 / 1000;
            }
            self.refill(pos, false).map_err(|_| {
                self.shared.fault.store(true, Release);
                "rollback-failed"
            })?;
            return Err(err);
        }
        Ok(())
    }
}
