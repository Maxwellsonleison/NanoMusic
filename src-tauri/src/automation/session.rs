use super::*;
use catalog::{allowed, Tool, TOOLS};
use futures_util::{SinkExt, StreamExt};
use std::io;
use tokio::{
    net::windows::named_pipe::NamedPipeServer,
    time::{interval, timeout},
};

struct Job {
    tool: &'static Tool,
    args: Value,
    result: Value,
    created: Instant,
    submitted: time::OffsetDateTime,
    observed: time::OffsetDateTime,
    finished: Option<Instant>,
    request: Option<u64>,
    claimed: bool,
    approved: bool,
}
impl Job {
    fn view(&self, key: &str) -> Value {
        let mut result = self.result.clone();
        result["observedAt"] = json!(receipts::rfc3339(self.observed));
        if self.tool.write {
            result["submittedAt"] = json!(receipts::rfc3339(self.submitted));
            if result["status"] == "pending_confirmation" {
                result["confirmationDeadline"] = json!(receipts::rfc3339(
                    self.submitted + time::Duration::seconds(receipts::REVIEW as i64)
                ));
            }
        }
        if self.tool.write {
            result["operationId"] = json!(key)
        }
        result
    }
    fn expire(&mut self) {
        if self.finished.is_some() {
            return;
        }
        let elapsed = self.created.elapsed().as_secs();
        if sensitive(self.tool.name) && !self.claimed {
            if elapsed >= receipts::REVIEW {
                self.finish(json!({"status":"expired","error":{"code":"EXPIRED"}}));
            }
        } else if (!self.claimed || !self.tool.write) && elapsed >= self.wait_seconds() {
            self.finish(failure("TIMEOUT"));
        } else if elapsed >= receipts::TRACK {
            self.finish(json!({"status":"unknown","error":{"code":"OUTCOME_UNKNOWN"}}));
        }
    }
    fn wait_seconds(&self) -> u64 {
        if self.tool.write {
            receipts::WRITE
        } else {
            receipts::READ
        }
    }
    fn finish(&mut self, result: Value) {
        self.observed = time::OffsetDateTime::now_utc();
        self.result = result;
        self.finished = Some(Instant::now());
    }
}
fn sensitive(name: &str) -> bool {
    name == "delete_playlist"
}
struct Session {
    scopes: Vec<String>,
    jobs: HashMap<String, Job>,
    reads: Vec<Instant>,
    writes: Vec<Instant>,
}
fn result_safe(val: &Value) -> bool {
    match val {
        Value::Object(map) => map.iter().all(|(k, v)| {
            matches!(
                k.as_str(),
                "status"
                    | "data"
                    | "error"
                    | "code"
                    | "revision"
                    | "observedAt"
                    | "phase"
                    | "volume"
                    | "muted"
                    | "mode"
                    | "preview"
                    | "current"
                    | "positionMs"
                    | "durationMs"
                    | "title"
                    | "artist"
                    | "album"
                    | "trackId"
                    | "playlistId"
                    | "themeId"
                    | "effectId"
                    | "itemId"
                    | "description"
                    | "available"
                    | "name"
                    | "kind"
                    | "selected"
                    | "active"
                    | "restricted"
                    | "selectedEffectId"
                    | "displayedEffectId"
                    | "renderState"
                    | "items"
                    | "nextCursor"
                    | "count"
                    | "changed"
                    | "skipped"
                    | "favorite"
                    | "action"
                    | "refreshPending"
                    | "state"
                    | "playing"
                    | "index"
                    | "reason"
                    | "deferred"
                    | "outcome"
            ) && result_safe(v)
        }),
        Value::Array(a) => a.len() <= 100 && a.iter().all(result_safe),
        Value::String(s) => {
            s.len() <= 1024
                && !s.contains(['\\', '/'])
                && !s.contains("://")
                && !s.chars().any(char::is_control)
        }
        _ => true,
    }
}
impl Session {
    fn new() -> Self {
        Self {
            scopes: vec![],
            jobs: HashMap::new(),
            reads: vec![],
            writes: vec![],
        }
    }
    fn permit(&mut self, write: bool) -> bool {
        let times = if write {
            &mut self.writes
        } else {
            &mut self.reads
        };
        times.retain(|t| t.elapsed() < Duration::from_secs(1));
        if times.len()
            >= if write {
                receipts::WRITES
            } else {
                receipts::READS
            }
        {
            return false;
        }
        times.push(Instant::now());
        true
    }
    fn submit(
        &mut self,
        msg: &Value,
        request: u64,
        dispatch: impl FnOnce(Value) -> bool,
    ) -> Option<Value> {
        let Some(tool) = TOOLS.iter().find(|t| msg["name"] == t.name) else {
            return Some(failure("UNSUPPORTED"));
        };
        if !allowed(tool, &self.scopes) {
            return Some(failure("PERMISSION_DENIED"));
        }
        let args = &msg["arguments"];
        if !tool.valid(args, &self.scopes) {
            return Some(failure("INVALID_ARGUMENT"));
        }
        if !tool.write && !self.permit(false) {
            return Some(failure("RATE_LIMITED"));
        }
        if tool.name == "get_connection_status" {
            return Some(receipts::connection(true, &self.scopes));
        }
        if tool.name == "get_operation" || tool.write {
            if let Some((key, old)) = self.jobs.iter_mut().find(|(key, job)| {
                job.tool.write
                    && (args["operationId"] == key.as_str()
                        || args["operationKey"].is_string()
                            && args["operationKey"] == job.args["operationKey"])
            }) {
                if tool.write && (tool.name != old.tool.name || args != &old.args) {
                    return Some(failure("KEY_CONFLICT"));
                }
                if !allowed(old.tool, &self.scopes) || !old.tool.valid(&old.args, &self.scopes) {
                    return Some(failure("PERMISSION_DENIED"));
                }
                old.expire();
                return Some(old.view(key));
            }
            if tool.name == "get_operation" {
                return Some(failure("NOT_FOUND"));
            }
        }
        if tool.write && !self.permit(true) {
            return Some(failure("RATE_LIMITED"));
        }
        let confirm = sensitive(tool.name);
        let mut active = self.jobs.values().filter(|j| j.finished.is_none());
        if self.jobs.len() >= receipts::RECORDS
            || active.clone().count() >= receipts::IN_FLIGHT
            || confirm && active.any(|j| !j.approved)
        {
            return Some(failure("BUSY"));
        }
        let key = id();
        let created = Instant::now();
        let submitted = time::OffsetDateTime::now_utc();
        let budget_ms = 1000
            * if confirm {
                receipts::REVIEW
            } else if tool.write {
                receipts::WRITE
            } else {
                receipts::READ
            };
        if !dispatch(
            json!({"type":"job","id":key,"name":tool.name,"args":args,"confirm":confirm,"budgetMs":budget_ms,"expiresAtMs":(submitted.unix_timestamp_nanos()/1_000_000) as i64 + budget_ms as i64}),
        ) {
            return Some(failure("HOST_NOT_READY"));
        }
        let job = Job {
            tool,
            args: args.clone(),
            result: json!({"status":if confirm{"pending_confirmation"}else{"running"}}),
            created,
            submitted,
            observed: submitted,
            finished: None,
            request: (!confirm).then_some(request),
            claimed: false,
            approved: !confirm,
        };
        let response = confirm.then(|| job.view(&key));
        self.jobs.insert(key, job);
        response
    }
    fn handle(&mut self, r: &Value) -> bool {
        if r["op"] == "grant" {
            let Ok(scopes) = serde_json::from_value::<Vec<String>>(r["scopes"].clone()) else {
                return false;
            };
            if scopes.is_empty()
                || scopes.len() > catalog::SCOPES.len()
                || scopes.iter().any(|s| {
                    !catalog::SCOPES.contains(&s.as_str())
                        || (!self.scopes.is_empty() && !self.scopes.contains(s))
                })
            {
                return false;
            }
            self.scopes = scopes;
            for job in self.jobs.values_mut() {
                if job.finished.is_none()
                    && (!allowed(job.tool, &self.scopes)
                        || !job.tool.valid(&job.args, &self.scopes))
                {
                    job.finish(if job.tool.write && job.claimed {
                        json!({"status":"unknown","error":{"code":"OUTCOME_UNKNOWN"}})
                    } else {
                        failure("REVOKED")
                    });
                }
            }
            return true;
        }
        let Some(job) = r["id"].as_str().and_then(|key| self.jobs.get_mut(key)) else {
            return false;
        };
        job.expire();
        if job.finished.is_some() {
            return false;
        }
        match r["op"].as_str() {
            Some("claim") if !job.claimed => {
                job.approved = true;
                job.observed = time::OffsetDateTime::now_utc();
                job.claimed = true;
                job.result = json!({"status":"running"});
                true
            }
            Some("complete") => {
                let result = &r["result"];
                let valid = matches!(
                    result["status"].as_str(),
                    Some("failed" | "cancelled" | "unknown" | "expired")
                ) || job.claimed && result["status"] == "succeeded";
                if !valid {
                    return false;
                }
                if !result_safe(result) || result.to_string().len() > MAX / 3 {
                    job.finish(if job.claimed && job.tool.write {
                        json!({"status":"unknown","error":{"code":"OUTCOME_UNKNOWN"}})
                    } else {
                        failure("INVALID_RESULT")
                    })
                } else {
                    job.finish(result.clone())
                }
                true
            }
            _ => false,
        }
    }
    fn cancel(&mut self, n: u64) {
        if let Some(j) = self.jobs.values_mut().find(|j| j.request == Some(n)) {
            j.request = None;
            if !j.claimed {
                j.finish(json!({"status":"cancelled","error":{"code":"CANCELLED"}}))
            }
        }
    }
    fn collect(&mut self) -> Vec<Value> {
        let mut out = vec![];
        self.jobs.retain(|id, j| {
            let elapsed = j.created.elapsed();
            j.expire();
            if j.finished.is_some() || elapsed.as_secs() >= j.wait_seconds() {
                if let Some(n) = j.request.take() {
                    out.push(json!({"n":n,"result":j.view(id)}))
                }
            }
            j.finished.is_none()
                || j.tool.write
                    && j.finished
                        .is_some_and(|t| t.elapsed() < Duration::from_secs(receipts::RETAIN))
        });
        out
    }
}
pub async fn run(
    pipe: NamedPipeServer,
    pid: u32,
    client: &str,
    channel: &Channel<Value>,
    mut rx: mpsc::Receiver<Control>,
) -> io::Result<()> {
    let mut conn = wire(pipe);
    let Some(Ok(first)) = timeout(Duration::from_secs(3), conn.next()).await? else {
        return Ok(());
    };
    let hello: Value = serde_json::from_slice(&first)?;
    if hello != json!({"api":VERSION}) {
        return Ok(());
    }
    if channel
        .send(json!({"type":"connect","client":client,"pid":pid}))
        .is_err()
    {
        return Ok(());
    }
    let mut session = Session::new();
    let mut expiry = interval(Duration::from_millis(250));
    let start = Instant::now();
    let mut last = 0;
    let mut out = vec![json!({"api":VERSION,"scopes":[]})];
    loop {
        for response in out.drain(..) {
            timeout(
                Duration::from_secs(2),
                conn.send(serde_json::to_vec(&response)?.into()),
            )
            .await??;
        }
        if rx.is_closed()
            || session.scopes.is_empty() && start.elapsed() >= Duration::from_secs(receipts::PAIR)
        {
            return Ok(());
        }
        let input = tokio::select! {
            biased;
            cmd = rx.recv() => Ok(cmd),
            frame = conn.next() => Err(frame),
            _ = expiry.tick() => { out.extend(session.collect()); continue }
        };
        match input {
            Ok(cmd) => {
                let Some(cmd) = cmd else { return Ok(()) };
                if cmd.reply.is_closed() {
                    continue;
                }
                let accepted = session.handle(&cmd.request);
                if accepted && cmd.request["op"] == "grant" {
                    out.push(json!({"api":VERSION,"scopes":session.scopes}))
                }
                let _ = cmd.reply.send(accepted);
            }
            Err(frame) => {
                let Some(frame) = frame else { return Ok(()) };
                let msg: Value = serde_json::from_slice(&frame?)?;
                if let Some(n) = msg["cancel"].as_u64() {
                    session.cancel(n);
                    continue;
                }
                let Some(n) = msg["n"].as_u64().filter(|n| *n > last) else {
                    return Ok(());
                };
                last = n;
                let result = session.submit(&msg, n, |mut event| {
                    event["client"] = json!(client);
                    channel.send(event).is_ok()
                });
                if let Some(value) = result {
                    out.push(json!({"n":n,"result":value}))
                }
            }
        }
        out.extend(session.collect());
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn grant(s: &mut Session, scopes: &[&str]) -> bool {
        s.handle(&json!({"op":"grant","scopes":scopes}))
    }
    #[test]
    fn read_throttling_and_write_expiry_are_connection_local() {
        let mut session = Session::new();
        let msg = json!({"name":"get_connection_status","arguments":{}});
        for n in 0..receipts::READS {
            let status = session.submit(&msg, n as u64, |_| panic!()).unwrap();
            assert_eq!(status["status"], "succeeded");
        }
        let limit = receipts::public(session.submit(&msg, 100, |_| panic!()).unwrap());
        assert_eq!(limit["error"]["code"], "RATE_LIMITED");
        assert_eq!(limit["error"]["retryAfterMs"], 1000);
        assert_eq!(
            Session::new().submit(&msg, 101, |_| panic!()).unwrap()["status"],
            "succeeded"
        );
        assert!(grant(&mut session, &["playback.control"]));
        let key = id();
        let write = json!({"name":"pause","arguments":{"operationKey":key}});
        let mut operation = String::new();
        assert!(session
            .submit(&write, 102, |event| {
                operation = event["id"].as_str().unwrap().to_owned();
                true
            })
            .is_none());
        session.cancel(102);
        let cancelled = session.submit(&write, 103, |_| panic!()).unwrap();
        assert_eq!(cancelled["status"], "cancelled");
        assert!(!session.handle(&json!({"op":"claim","id":operation})));
        session.jobs.get_mut(&operation).unwrap().finished =
            Some(Instant::now() - Duration::from_secs(receipts::RETAIN));
        session.collect();
        assert!(session.jobs.is_empty());
    }

    #[test]
    fn public_limits_errors_and_deadlines_are_consistent() {
        let mut s = Session::new();
        assert!(grant(&mut s, &["playlists.delete", "playlists.read"]));
        let status = s
            .submit(
                &json!({"name":"get_connection_status","arguments":{}}),
                1,
                |_| panic!(),
            )
            .unwrap();
        assert_eq!(
            status["data"]["limits"]["maxConnections"],
            receipts::CLIENTS
        );
        let msg = json!({"name":"delete_playlist","arguments":{"playlistId":id(),"expectedRevision":id(),"operationKey":id()}});
        let pending = s
            .submit(&msg, 2, |event| {
                event["budgetMs"] == 120000 && event["expiresAtMs"].is_number()
            })
            .unwrap();
        let key = pending["operationId"].as_str().unwrap();
        assert!(pending["confirmationDeadline"].is_string());
        assert_eq!(pending["submittedAt"], pending["observedAt"]);
        s.jobs.get_mut(key).unwrap().created -= Duration::from_secs(receipts::REVIEW);
        assert!(!s.handle(&json!({"id":key,"op":"claim"})));
        let expired = receipts::public(s.submit(&msg, 3, |_| panic!()).unwrap());
        assert_eq!(expired["status"], "expired");
        assert_eq!(expired["error"]["code"], "EXPIRED");
        assert!(expired.get("confirmationDeadline").is_none());
        assert!(
            expired["error"]["message"].is_string() && expired["error"]["recovery"].is_string()
        );
        let observed = expired["observedAt"].clone();
        assert_eq!(
            s.submit(&msg, 4, |_| panic!()).unwrap()["observedAt"],
            observed
        );
        let rate = receipts::public(failure("RATE_LIMITED"));
        assert_eq!(rate["error"]["retryAfterMs"], 1000);
    }
    #[test]
    fn dispatched_writes_remain_queryable_and_never_redispatch_after_timeout() {
        let mut s = Session::new();
        assert!(grant(&mut s, &["playback.control"]));
        let msg = json!({"name":"pause","arguments":{"operationKey":id()}});
        let mut key = String::new();
        s.submit(&msg, 1, |e| {
            key = e["id"].as_str().unwrap().into();
            true
        });
        assert!(s.handle(&json!({"id":key,"op":"claim"})));
        s.jobs.get_mut(&key).unwrap().created -= Duration::from_secs(receipts::WRITE);
        assert_eq!(s.collect()[0]["result"]["status"], "running");
        s.jobs.get_mut(&key).unwrap().created -= Duration::from_secs(receipts::TRACK);
        let old = receipts::public(s.submit(&msg, 2, |_| panic!()).unwrap());
        assert_eq!(old["status"], "unknown");
        assert_eq!(old["error"]["code"], "OUTCOME_UNKNOWN");
        assert!(!s.handle(&json!({"op":"complete","id":key,"result":{"status":"succeeded"}})));
        assert_eq!(
            s.submit(&msg, 3, |_| panic!()).unwrap()["observedAt"],
            old["observedAt"]
        );
    }
    #[test]
    fn keyed_write_roundtrip_and_revoke() {
        let mut s = Session::new();
        let mut msg = json!({"name":"set_volume","arguments":{"percent":23,"operationKey":id()}});
        assert_eq!(
            s.submit(&msg, 1, |_| panic!()).unwrap()["error"]["code"],
            "PERMISSION_DENIED"
        );
        assert!(grant(&mut s, &["playback.control", "playback.read"]));
        let mut key = Value::Null;
        assert!(s
            .submit(&msg, 2, |event| {
                key = event["id"].clone();
                true
            })
            .is_none());
        let claim = json!({"op":"claim","id":key});
        assert!(s.handle(&claim));
        assert!(!s.handle(&claim));
        assert!(s.handle(
            &json!({"op":"complete","id":key,"result":{"status":"succeeded","data":{"volume":23}}})
        ));
        assert_eq!(s.collect()[0]["result"]["data"]["volume"], 23);
        assert_eq!(s.submit(&msg, 3, |_| panic!()).unwrap()["operationId"], key);
        msg["arguments"]["percent"] = json!(24);
        assert_eq!(
            s.submit(&msg, 4, |_| panic!()).unwrap()["error"]["code"],
            "KEY_CONFLICT"
        );
        assert!(grant(&mut s, &["playback.read"]));
        assert!(!grant(&mut s, &["playback.control"]));
        let query = json!({"name":"get_operation","arguments":{"operationId":key}});
        assert_eq!(
            s.submit(&query, 5, |_| panic!()).unwrap()["error"]["code"],
            "PERMISSION_DENIED"
        );
    }
    #[test]
    fn user_review_cancel_timeout_and_filtered_responses() {
        let mut s = Session::new();
        assert!(grant(&mut s, &["playlists.delete", "playlists.read"]));
        let msg = json!({"name":"delete_playlist","arguments":{"playlistId":id(),"expectedRevision":id(),"operationKey":id()}});
        let pending = s.submit(&msg, 1, |e| e["confirm"] == true).unwrap();
        let key = pending["operationId"].as_str().unwrap();
        assert_eq!(pending["status"], "pending_confirmation");
        assert!(!s.handle(&json!({"op":"complete","id":key,"result":{"status":"succeeded"}})));
        assert!(grant(&mut s, &["playlists.read"]));
        assert!(!s.handle(&json!({"op":"claim","id":key})));
        let read = json!({"name":"list_playlists","arguments":{}});
        for n in 2..=4 {
            let mut job = String::new();
            assert!(s
                .submit(&read, n, |e| {
                    job = e["id"].as_str().unwrap().to_owned();
                    true
                })
                .is_none());
            if n == 2 {
                s.cancel(n);
                assert!(!s.handle(&json!({"op":"claim","id":job})));
                assert!(s.collect().is_empty());
            } else if n == 3 {
                s.jobs.get_mut(&job).unwrap().created -= Duration::from_secs(6);
                assert_eq!(s.collect()[0]["result"]["error"]["code"], "TIMEOUT");
            } else {
                assert!(s.handle(&json!({"op":"claim","id":job})));
                assert!(s.handle(&json!({"op":"complete","id":job,"result":{"status":"succeeded","data":{"title":"file:///music"}}})));
                assert_eq!(s.collect()[0]["result"]["error"]["code"], "INVALID_RESULT");
            }
        }
        assert!(!result_safe(&json!({"path":"hidden"})));
    }
}

#[cfg(test)]
mod excluded_tools {
    use super::*;

    #[test]
    fn old_plugin_scopes_and_direct_calls_are_rejected() {
        let mut session = Session::new();
        for scope in ["plugins.read", "plugins.toggle", "plugins.manage"] {
            assert!(!session.handle(&json!({"op":"grant","scopes":["appearance.read",scope]})));
            assert!(session.scopes.is_empty());
        }
        assert!(session.handle(&json!({"op":"grant","scopes":catalog::SCOPES})));
        for name in [
            "list_plugins",
            "enable_plugin",
            "disable_plugin",
            "request_install_plugin",
            "request_uninstall_plugin",
            "request_update_plugin",
        ] {
            let response = session
                .submit(&json!({"name":name,"arguments":{}}), 1, |_| {
                    panic!("obsolete tool dispatched")
                })
                .unwrap();
            assert_eq!(response["error"]["code"], "UNSUPPORTED");
        }
        assert!(session.jobs.is_empty());
        assert!(!result_safe(&json!({"pluginId":"hidden"})));
    }
}
