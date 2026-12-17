//! A source call owns a private process and a bounded request/response channel.
mod broker;
mod child;
mod protocol;
mod supervisor;

pub use broker::NetworkGrant;
pub(crate) use broker::{media_resource_id, MediaResume};
pub use child::run_from_args;
pub use protocol::{Operation, Sources};
pub(crate) use protocol::NetworkOperation;
#[cfg(test)]
pub(crate) use supervisor::test_process::ObservedProcess;
pub(crate) use supervisor::{WorkerCancellation, WorkerStop};
pub use supervisor::{Invocation, WorkerCall, WorkerPool};

use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Limits {
    pub script_bytes: usize,
    heap_bytes: usize,
    stack_bytes: usize,
    control_bytes: usize,
    content_bytes: usize,
    network_inflight: usize,
    network_requests: u32,
    network_get_secs: u64,
    network_dns_answers: usize,
    network_redirects: usize,
    network_url_bytes: usize,
    pub lyrics_bytes: usize,
    pub source_data_bytes: usize,
    pub source_data_depth: usize,
    workers: usize,
    pub query_ttl_secs: u64,
    pub download_batch: usize,
    pub download_workers: usize,
    pub download_connect_secs: u64,
    pub download_idle_secs: u64,
    pub download_max_bytes: u64,
    pub download_retries: u8,
    pub download_refreshes: u8,
    init_ms: u64,
    call_ms: u64,
    slice_ms: u64,
    script_budget_ms: u64,
    stop_ms: u64,
}

pub(crate) fn limits() -> &'static Limits {
    static LIMITS: OnceLock<Limits> = OnceLock::new();
    LIMITS.get_or_init(|| {
        serde_json::from_str(include_str!(
            "../../../../src/extensions/contracts/plugin-api2-limits.json"
        ))
        .expect("valid bundled plugin limits")
    })
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Fault {
    Busy,
    Cancelled,
    Timeout,
    ResourceLimit,
    InvalidResult,
    Execution,
    Protocol,
    PermissionDenied,
    SourceUnavailable,
    AuthRequired,
}

const WORKER_ARG: &str = "--nanomusic-plugin-worker-v1";
