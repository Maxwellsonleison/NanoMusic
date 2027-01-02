use super::*;

pub const CLIENTS: usize = 4;
pub const IN_FLIGHT: usize = 8;
pub const RECORDS: usize = 2048;
pub const READS: usize = 10;
pub const WRITES: usize = 2;
pub const PAIR: u64 = 60;
pub const READ: u64 = 3;
pub const WRITE: u64 = 5;
pub const REVIEW: u64 = 120;
pub const TRACK: u64 = 150;
pub const RETAIN: u64 = 600;

pub fn connection(connected: bool, scopes: &[String]) -> Value {
    json!({"status":"succeeded","observedAt":clock(),"data":{
        "connected":connected,"authorized":!scopes.is_empty(),"scopes":scopes,"apiVersion":VERSION,
        "limits":{"maxConnections":CLIENTS,"maxInFlight":IN_FLIGHT,"maxFrameBytes":MAX,
            "readsPerSecond":READS,"writesPerSecond":WRITES,"maxOperations":RECORDS,
            "pageSize":20,"maxPageSize":100,"maxBatchSize":100,"cursorTtlMs":60000,
            "pairingMs":PAIR*1000,"readTimeoutMs":READ*1000,"writeWaitMs":WRITE*1000,
            "confirmationMs":REVIEW*1000,"trackingMs":TRACK*1000,"operationRetentionMs":RETAIN*1000}
    }})
}

pub fn rfc3339(time: time::OffsetDateTime) -> String {
    time.format(&time::format_description::well_known::Rfc3339)
        .expect("UTC system time")
}

// Only constant messages cross the protocol boundary. Never interpolate OS errors or inputs.
fn advice(code: &str) -> (&'static str, &'static str) {
    match code {
        "KEY_CONFLICT" => (
            "This operation key belongs to different arguments.",
            "Inspect the original operation before starting a new action.",
        ),
        "RATE_LIMITED" => (
            "Request rate exceeded.",
            "Wait at least one second. Keep the original key for a retry.",
        ),
        "PERMISSION_DENIED" | "REVOKED" => (
            "The connection lacks the required access.",
            "Check connection status and refresh tools. Access changes require the user.",
        ),
        "HOST_UNAVAILABLE" | "HOST_NOT_READY" => (
            "The player is unavailable or still starting.",
            "Check NanoMusic and pairing before reading state again.",
        ),
        "VERSION_MISMATCH" => (
            "Incompatible player and adapter versions.",
            "Use the configuration copied from this player.",
        ),
        "INVALID_ARGUMENT" => (
            "Arguments do not match the tool contract.",
            "Check the current tool schema and required fields.",
        ),
        "NOT_FOUND" => (
            "Reference or operation not found in this connection.",
            "Refresh the list. For missing operations verify actual state before writing again.",
        ),
        "STALE_CURSOR" => (
            "The page has expired or the collection changed.",
            "Restart the query without a cursor.",
        ),
        "REVISION_CONFLICT" | "SUPERSEDED" => (
            "The target changed while the request was pending.",
            "Read the latest state and check intent before making another change.",
        ),
        "BUSY" => (
            "The player is busy or a conflicting action is pending.",
            "Wait for the active action or preview to finish.",
        ),
        "LIMIT_EXCEEDED" => (
            "The connection or request reached a limit.",
            "Check connection limits and reduce the request size.",
        ),
        "EMPTY_PLAYLIST" => ("The playlist has no tracks.", "Select a nonempty playlist."),
        "NO_MEDIA" => ("No media is loaded.", "Select a track first."),
        "CURRENT_ITEM" => (
            "The current queue item is protected.",
            "Select another queue item.",
        ),
        "QUEUE_BOUNDARY" => (
            "The queue boundary was reached.",
            "Inspect the queue and repeat mode.",
        ),
        "PLAYBACK_BLOCKED" => (
            "Playback requires a user gesture.",
            "Ask the user to resume in NanoMusic.",
        ),
        "UNAVAILABLE" | "PLAYBACK_FAILED" => (
            "The player could not play this media.",
            "Check playback state and media availability in NanoMusic.",
        ),
        "USER_DECLINED" | "EXPIRED" | "CANCELLED" => (
            "The operation was declined, expired or cancelled.",
            "Do not request it again without a new user instruction.",
        ),
        "TIMEOUT" => (
            "The request timed out before a result was available.",
            "Read current state before retrying.",
        ),
        "UNSUPPORTED" => ("This action is unavailable.", "Refresh the tool list."),
        "OUTCOME_UNKNOWN" => (
            "The effect of this action could not be confirmed.",
            "Check actual state. Do not repeat the write automatically.",
        ),
        _ => (
            "The player could not confirm a valid result.",
            "Check the current state in NanoMusic.",
        ),
    }
}

pub fn public(mut value: Value) -> Value {
    let now = clock();
    if value.get("observedAt").is_none() {
        value["observedAt"] = json!(now);
    }
    value["respondedAt"] = json!(now);
    if let Some(code) = value["error"]["code"].as_str() {
        let (message, next) = advice(code);
        if code == "RATE_LIMITED" {
            value["error"]["retryAfterMs"] = json!(1000);
        }
        value["error"]["message"] = json!(message);
        value["error"]["recovery"] = json!(next);
    } else if matches!(
        value["status"].as_str(),
        Some("pending_confirmation" | "running")
    ) {
        value["pollAfterMs"] = json!(1000);
        value["nextAction"] =
            json!("Check get_operation with this operationId. Do not submit the write again.");
    }
    value
}
