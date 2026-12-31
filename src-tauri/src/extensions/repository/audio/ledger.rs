//! Durable host task state. Package code never receives a database handle,
//! directory, final path, confirmation token or operation ID.
use super::super::{fault, sources::valid_source_data, storage, Result};
use crate::{
    desktop::native_file_identity,
    extensions::{authority::nonce, worker::limits},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

pub(crate) use crate::extensions::plugin::AudioFormat as Format;

impl Format {
    pub(crate) fn extension(self) -> &'static str {
        match self {
            Self::M4a => "m4a",
            Self::Mp3 => "mp3",
            Self::Flac => "flac",
            Self::Ogg => "ogg",
            Self::Opus => "opus",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Quality {
    pub id: String,
    pub label: String,
    pub format: Format,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Item {
    pub media_id: String,
    pub title: String,
    #[serde(default)]
    pub artist: String,
    pub source_data: Value,
    pub qualities: Vec<Quality>,
}

impl Item {
    pub fn validate(&self) -> bool {
        text(&self.media_id, 256)
            && text(&self.title, 512)
            && (self.artist.is_empty() || text(&self.artist, 512))
            && valid_source_data(&self.source_data)
            && (1..=8).contains(&self.qualities.len())
            && self
                .qualities
                .iter()
                .map(|quality| &quality.id)
                .collect::<HashSet<_>>()
                .len()
                == self.qualities.len()
            && self
                .qualities
                .iter()
                .all(|quality| text(&quality.label, 120) && identifier(&quality.id, 64))
    }
}

fn text(value: &str, max: usize) -> bool {
    !value.trim().is_empty() && value.len() <= max && !value.chars().any(char::is_control)
}

fn identifier(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct Directory {
    path: PathBuf,
    identity: String,
}

impl Directory {
    pub fn capture(path: &Path) -> Result<Self> {
        let path = path.canonicalize().map_err(|_| invalid_target())?;
        if path.to_str().is_none_or(|text| text.len() > 8192) {
            return Err(invalid_target());
        }
        let identity = super::file::directory_identity(&path).map_err(|_| invalid_target())?;
        Ok(Self { path, identity })
    }

    pub fn checked(&self) -> Result<&Path> {
        self.check_path()?;
        let identity = super::file::directory_identity(&self.path).map_err(|_| invalid_target())?;
        if identity != self.identity {
            return Err(changed_target());
        }
        Ok(&self.path)
    }

    fn check_path(&self) -> Result<()> {
        if self.path.canonicalize().map_err(|_| invalid_target())? != self.path {
            return Err(changed_target());
        }
        Ok(())
    }

    fn checked_for_import(&self) -> Result<&Path> {
        #[cfg(windows)]
        if !self.identity.is_empty() && self.identity.bytes().all(|byte| byte.is_ascii_digit()) {
            // Old Windows approvals recorded only the directory creation time.
            // Only completed media may use this read path, with a full digest check.
            self.check_path()?;
            super::file::directory_identity(&self.path).map_err(|_| invalid_target())?;
            return Ok(&self.path);
        }
        self.checked()
    }

    pub fn display(&self) -> &Path {
        &self.path
    }
}

fn invalid_target() -> super::super::super::package::ThemeFault {
    fault("INVALID_REFERENCE", "target", "下载目录暂不可用，请检查后重试")
}

fn changed_target() -> super::super::super::package::ThemeFault {
    fault("RESTART_REQUIRED", "target", "下载目录已变更，请重新选择并确认下载")
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ApprovedItem {
    pub media_id: String,
    pub title: String,
    pub artist: String,
    pub source_data: Value,
    pub quality: Quality,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filename: Option<String>,
}

impl ApprovedItem {
    pub fn choose(item: &Item, quality_id: &str) -> Result<Self> {
        let quality = item
            .qualities
            .iter()
            .find(|q| q.id == quality_id)
            .ok_or_else(|| fault("INVALID_REFERENCE", "quality", "所选音质不可用"))?;
        Ok(Self {
            media_id: item.media_id.clone(),
            title: item.title.clone(),
            artist: item.artist.clone(),
            source_data: item.source_data.clone(),
            quality: quality.clone(),
            filename: None,
        })
    }
}

pub(crate) fn sanitize_filename_stem(raw: &str) -> String {
    let mut cleaned = String::new();
    let mut last_space = false;
    for ch in raw.chars() {
        if ch.is_control() || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
            if !last_space && !cleaned.is_empty() {
                cleaned.push(' ');
                last_space = true;
            }
            continue;
        }
        if ch.is_whitespace() {
            if !last_space && !cleaned.is_empty() {
                cleaned.push(' ');
                last_space = true;
            }
            continue;
        }
        cleaned.push(ch);
        last_space = false;
    }
    let trimmed = cleaned.trim_matches(|c: char| c.is_whitespace() || c == '.');
    let mut bounded = String::new();
    for ch in trimmed.chars() {
        if bounded.len() + ch.len_utf8() > 180 {
            break;
        }
        bounded.push(ch);
    }
    let stem = bounded.trim_matches(|c: char| c.is_whitespace() || c == '.');
    if stem.is_empty() {
        return "Audio".to_owned();
    }
    let upper = stem.to_ascii_uppercase();
    let reserved = matches!(
        upper.as_str(),
        "CON" | "PRN" | "AUX" | "NUL"
            | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9"
            | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9"
    );
    if reserved {
        format!("_{stem}")
    } else {
        stem.to_owned()
    }
}

pub(crate) fn booked_filenames(db: &Connection, directory: &Path) -> HashSet<String> {
    let mut used = HashSet::new();
    let Ok(mut stmt) = db.prepare("SELECT spec FROM audio_tasks WHERE state != 'completed'") else {
        return used;
    };
    let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(0)) else {
        return used;
    };
    for raw in rows.flatten() {
        if let Ok(spec) = serde_json::from_str::<TaskSpec>(&raw) {
            if spec.directory.display() == directory {
                if let Some(stem) = spec.item.filename.as_deref() {
                    let ext = spec.item.quality.format.extension();
                    used.insert(format!("{}.{ext}", sanitize_filename_stem(stem)).to_lowercase());
                }
            }
        }
    }
    used
}

pub(crate) fn allocate_unique_filename(
    directory: &Path,
    desired: &str,
    ext: &str,
    used: &mut HashSet<String>,
) -> String {
    let base = sanitize_filename_stem(desired);
    let candidate_free = |stem: &str, used: &HashSet<String>| {
        let filename = format!("{stem}.{ext}");
        let key = filename.to_lowercase();
        !used.contains(&key) && !directory.join(&filename).exists()
    };
    if candidate_free(&base, used) {
        used.insert(format!("{base}.{ext}").to_lowercase());
        return base;
    }
    for index in 2u32..10000 {
        let candidate = format!("{base} ({index})");
        if candidate_free(&candidate, used) {
            used.insert(format!("{candidate}.{ext}").to_lowercase());
            return candidate;
        }
    }
    let fallback = format!("{base} - {}", now().unwrap_or(0));
    used.insert(format!("{fallback}.{ext}").to_lowercase());
    fallback
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Confirmation {
    pub query_id: String,
    #[serde(default)]
    pub query_instance: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replacement_for: Option<String>,
    pub package_id: String,
    pub package_digest: String,
    pub package_epoch: u64,
    pub package_version: String,
    pub source_id: String,
    pub source_data_version: u32,
    pub directory: Directory,
    pub items: Vec<ApprovedItem>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TaskSpec {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replacement_for: Option<String>,
    pub operation_id: String,
    pub package_id: String,
    pub created_package_version: String,
    pub source_id: String,
    pub source_data_version: u32,
    pub item: ApprovedItem,
    pub directory: Directory,
}

impl TaskSpec {
    pub fn paths(&self) -> Result<(PathBuf, PathBuf)> {
        self.paths_in(self.directory.checked()?)
    }

    pub(super) fn completed_path(&self) -> Result<PathBuf> {
        self.paths_in(self.directory.checked_for_import()?).map(|(_, output)| output)
    }

    fn paths_in(&self, directory: &Path) -> Result<(PathBuf, PathBuf)> {
        if self.id.len() != 64 || !self.id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(fault("INTEGRITY_ERROR", "task", "invalid task identity"));
        }
        let part = directory.join(format!(".nanomusic-{}.part", self.id));
        let final_path = if let Some(stem) = self
            .item
            .filename
            .as_deref()
            .map(sanitize_filename_stem)
            .filter(|value| !value.is_empty())
        {
            directory.join(format!("{stem}.{}", self.item.quality.format.extension()))
        } else {
            let title: String = self
                .item
                .title
                .chars()
                .filter(|c| {
                    !c.is_control()
                        && !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
                })
                .take(40)
                .collect();
            let title = title.trim_matches(|c: char| c.is_whitespace() || c == '.');
            let title = if title.is_empty() { "Audio" } else { title };
            directory.join(format!(
                "{title} - {}.{}",
                self.id,
                self.item.quality.format.extension()
            ))
        };
        Ok((part, final_path))
    }
}

pub(crate) fn initialize(db: &Connection) -> Result<()> {
    // A pause rewrites thousands of rows in one transaction. Keep immutable
    // source data and target paths out of the pages dirtied by state changes.
    // Both tables use the same stable integer key so reading a queue page
    // does not require random UUID index lookups for each spec.
    let tx = db.unchecked_transaction().map_err(storage)?;
    let inline = tx.column_exists(None, "audio_tasks", "spec").map_err(storage)?;
    if inline {
        if !tx.column_exists(None, "audio_tasks", "partial").map_err(storage)? {
            tx.execute_batch("ALTER TABLE audio_tasks ADD COLUMN partial TEXT").map_err(storage)?;
        }
        tx.execute_batch("ALTER TABLE audio_tasks RENAME TO audio_tasks_inline").map_err(storage)?;
    }
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS audio_confirmations (
            proof TEXT PRIMARY KEY,
            expires INTEGER NOT NULL,
            plan TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS audio_batches (
            operation_id TEXT PRIMARY KEY,
            proof TEXT NOT NULL UNIQUE,
            input_digest TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS audio_tasks (
            queue_seq INTEGER PRIMARY KEY,
            id TEXT NOT NULL UNIQUE,
            operation_id TEXT NOT NULL REFERENCES audio_batches(operation_id),
            package_id TEXT NOT NULL,
            position INTEGER NOT NULL,
            state TEXT NOT NULL CHECK(state IN ('queued','preparing','transferring','stopping','paused','publishing','completed','attention')),
            reason TEXT,
            attempt INTEGER NOT NULL DEFAULT 0,
            downloaded INTEGER NOT NULL DEFAULT 0,
            total INTEGER,
            validator TEXT,
            retries INTEGER NOT NULL DEFAULT 0,
            refreshes INTEGER NOT NULL DEFAULT 0,
            publication TEXT,
            partial TEXT,
            UNIQUE(operation_id, position)
        );
        CREATE TABLE IF NOT EXISTS audio_task_specs (
            queue_seq INTEGER PRIMARY KEY REFERENCES audio_tasks(queue_seq) ON DELETE CASCADE,
            spec TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS audio_retired_tasks (
            id TEXT PRIMARY KEY,
            operation_id TEXT NOT NULL REFERENCES audio_batches(operation_id),
            position INTEGER NOT NULL,
            UNIQUE(operation_id, position)
        );",
    ).map_err(storage)?;
    if inline {
        // Preserve queue order and copy the exact bytes, including old source
        // formats that may require re-resolution. Never touch partial files here.
        tx.execute_batch(
            "INSERT INTO audio_tasks(queue_seq,id,operation_id,package_id,position,state,reason,
                 attempt,downloaded,total,validator,retries,refreshes,publication,partial)
             SELECT rowid,id,operation_id,package_id,position,state,reason,
                 attempt,downloaded,total,validator,retries,refreshes,publication,partial
             FROM audio_tasks_inline ORDER BY rowid;
             INSERT INTO audio_task_specs(queue_seq,spec)
             SELECT rowid,spec FROM audio_tasks_inline ORDER BY rowid;
             DROP TABLE audio_tasks_inline;"
        ).map_err(storage)?;
    }
    tx.execute_batch("CREATE INDEX IF NOT EXISTS audio_tasks_package ON audio_tasks(package_id)")
        .map_err(storage)?;
    tx.commit().map_err(storage)
}

pub(crate) fn recover_interrupted_transfers(db: &Connection) -> Result<()> {
    let tx = db.unchecked_transaction().map_err(storage)?;
    tx.execute_batch(
        "DELETE FROM audio_confirmations;
        UPDATE audio_tasks SET state='paused',
          reason=CASE WHEN state='stopping' THEN COALESCE(reason, 'APP_RESTART') ELSE 'APP_RESTART' END
          WHERE state IN ('queued','preparing','transferring','stopping');",
    ).map_err(storage)?;
    tx.commit().map_err(storage)
}

fn now() -> Result<i64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|time| i64::try_from(time.as_secs()).ok())
        .ok_or_else(|| fault("STORAGE_FAILED", "clock", "host clock is unavailable"))
}

pub(crate) fn propose(db: &Connection, plan: &Confirmation) -> Result<String> {
    if plan.items.is_empty()
        || plan.items.len() > limits().download_batch
        || plan
            .items
            .iter()
            .map(|item| &item.media_id)
            .collect::<HashSet<_>>()
            .len()
            != plan.items.len()
    {
        return Err(fault(
            "RESOURCE_LIMIT",
            "batch",
            "请选择有限且不重复的音频条目",
        ));
    }
    if super::file::volume_disallows_hard_links(plan.directory.checked()?) {
        return Err(fault(
            "UNSUPPORTED_DOWNLOAD_VOLUME",
            "target",
            "此磁盘格式不支持安全保存音频，请选择其他下载目录",
        ));
    }
    let time = now()?;
    let tx = db.unchecked_transaction().map_err(storage)?;
    tx.execute("DELETE FROM audio_confirmations WHERE expires<=?1", [time])
        .map_err(storage)?;
    forget_confirmations(&tx, &plan.query_id)?;
    let pending: i64 = tx
        .query_row("SELECT COUNT(*) FROM audio_confirmations", [], |row| {
            row.get(0)
        })
        .map_err(storage)?;
    if pending >= 16 {
        return Err(fault("BUSY", "batch", "存在过多待确认批次"));
    }
    let proof = nonce()?;
    tx.execute(
        "INSERT INTO audio_confirmations(proof,expires,plan) VALUES(?1,?2,?3)",
        params![
            proof,
            time + 300,
            serde_json::to_string(plan).map_err(storage)?
        ],
    )
    .map_err(storage)?;
    tx.commit().map_err(storage)?;
    Ok(proof)
}

pub(super) fn dismiss_confirmation(db: &Connection, proof: &str) -> Result<()> {
    if !identifier(proof, 64) {
        return Err(fault("INVALID_REFERENCE", "batch", "批次标识无效"));
    }
    db.execute("DELETE FROM audio_confirmations WHERE proof=?1", [proof])
        .map_err(storage)?;
    Ok(())
}

pub(super) fn forget_confirmations(db: &Connection, query: &str) -> Result<()> {
    db.execute(
        "DELETE FROM audio_confirmations WHERE json_extract(plan,'$.queryId')=?1",
        [query],
    )
    .map_err(storage)?;
    Ok(())
}

/// Check package authority while holding the repository coordinator. The proof,
/// operation ID and all tasks are committed by the same SQLite transaction.
pub(crate) fn confirm(
    db: &mut Connection,
    operation_id: &str,
    proof: &str,
    authorized: impl FnOnce(&Confirmation) -> bool,
) -> Result<Vec<String>> {
    if !identifier(operation_id, 64) || !identifier(proof, 64) {
        return Err(fault("INVALID_REFERENCE", "batch", "批次标识无效"));
    }
    let transaction = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(storage)?;
    let recorded: Option<String> = transaction
        .query_row(
            "SELECT proof FROM audio_batches WHERE operation_id=?1",
            [operation_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage)?;
    if let Some(recorded) = recorded {
        if recorded != proof {
            return Err(fault(
                "REVISION_CONFLICT",
                "batch",
                "批次标识已用于另一组确认内容",
            ));
        }
        let mut query = transaction
            .prepare(
                "SELECT id FROM (
                    SELECT id, position FROM audio_tasks WHERE operation_id=?1
                    UNION ALL
                    SELECT id, position FROM audio_retired_tasks WHERE operation_id=?1
                ) ORDER BY position",
            )
            .map_err(storage)?;
        let rows = query
            .query_map([operation_id], |row| row.get(0))
            .map_err(storage)?;
        return rows
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(storage);
    }
    let body: String = transaction
        .query_row(
            "SELECT plan FROM audio_confirmations WHERE proof=?1 AND expires>?2",
            params![proof, now()?],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage)?
        .ok_or_else(|| fault("REVIEW_EXPIRED", "proof", "下载确认已失效，请重新审核"))?;
    let plan: Confirmation = serde_json::from_str(&body).map_err(storage)?;
    if !authorized(&plan) {
        return Err(fault("CANCELLED", "batch", "来源授权已变更，请重新解析"));
    }
    if let Err(error) = plan.directory.checked() {
        if error.code == "RESTART_REQUIRED" {
            dismiss_confirmation(&transaction, proof)?;
            transaction.commit().map_err(storage)?;
        }
        return Err(error);
    }
    let count: i64 = transaction
        .query_row("SELECT COUNT(*) FROM audio_tasks", [], |row| row.get(0))
        .map_err(storage)?;
    if count + plan.items.len() as i64 > 4096 {
        return Err(fault(
            "RESOURCE_LIMIT",
            "batch",
            "宿主下载任务已达到容量上限",
        ));
    }
    let digest = blake3::hash(body.as_bytes()).to_hex().to_string();
    transaction
        .execute(
            "INSERT INTO audio_batches(operation_id,proof,input_digest) VALUES(?1,?2,?3)",
            params![operation_id, proof, digest],
        )
        .map_err(storage)?;
    let mut ids = Vec::with_capacity(plan.items.len());
    for (position, item) in plan.items.into_iter().enumerate() {
        let id = nonce()?;
        let task = TaskSpec {
            id: id.clone(),
            replacement_for: plan.replacement_for.clone(),
            operation_id: operation_id.into(),
            package_id: plan.package_id.clone(),
            created_package_version: plan.package_version.clone(),
            source_id: plan.source_id.clone(),
            source_data_version: plan.source_data_version,
            item,
            directory: plan.directory.clone(),
        };
        let queue_seq: i64 = transaction
            .query_row(
                "INSERT INTO audio_tasks(id,operation_id,package_id,position,state)
                 VALUES(?1,?2,?3,?4,'queued') RETURNING queue_seq",
                params![id, operation_id, plan.package_id, position as i64],
                |row| row.get(0),
            )
            .map_err(storage)?;
        transaction
            .execute(
                "INSERT INTO audio_task_specs(queue_seq,spec) VALUES(?1,?2)",
                params![queue_seq, serde_json::to_string(&task).map_err(storage)?],
            )
            .map_err(storage)?;
        ids.push(id);
    }
    transaction
        .execute("DELETE FROM audio_confirmations WHERE proof=?1", [proof])
        .map_err(storage)?;
    transaction.commit().map_err(storage)?;
    Ok(ids)
}

pub(crate) fn revoke(db: &Connection, package_id: &str, reason: &str) -> Result<()> {
    db.execute(
        "UPDATE audio_tasks SET state=CASE WHEN state='queued' THEN 'paused' ELSE 'stopping' END, reason=?2
         WHERE package_id=?1 AND state IN ('queued','preparing','transferring')",
        params![package_id, reason],
    ).map_err(storage)?;
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum State {
    Queued,
    Preparing,
    Transferring,
    Stopping,
    Paused,
    Publishing,
    Completed,
    Attention,
}

impl State {
    fn parse(state: &str) -> Result<Self> {
        match state {
            "queued" => Ok(Self::Queued),
            "preparing" => Ok(Self::Preparing),
            "transferring" => Ok(Self::Transferring),
            "stopping" => Ok(Self::Stopping),
            "paused" => Ok(Self::Paused),
            "publishing" => Ok(Self::Publishing),
            "completed" => Ok(Self::Completed),
            "attention" => Ok(Self::Attention),
            _ => Err(fault("INTEGRITY_ERROR", "task", "unknown audio task state")),
        }
    }
}

/// The stable stream key comes from the source and is scoped to the confirmed
/// media and quality. The strong validator is observed by the host, never
/// supplied by the script.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Validator {
    pub stream_key: String,
    pub etag: String,
    #[serde(default)]
    pub resource: String,
    pub total: u64,
}

impl Validator {
    pub fn is_strong(&self) -> bool {
        self.etag.len() >= 2
            && self.etag.len() <= 256
            && self.etag.starts_with('"')
            && self.etag.ends_with('"')
            && self.etag[1..self.etag.len() - 1]
                .bytes()
                .all(|b| matches!(b, 0x21 | 0x23..=0x7e))
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Publication {
    pub bytes: u64,
    pub hash: String,
    // The existing partial checkpoint stores the identity alongside the journal.
    #[serde(skip)]
    pub file_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Partial {
    pub file_id: String,
    pub hash: String,
}

pub(crate) struct Task {
    pub spec: TaskSpec,
    pub state: State,
    pub reason: Option<String>,
    pub attempt: u64,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub validator: Option<Validator>,
    pub retries: u8,
    pub refreshes: u8,
    pub publication: Option<Publication>,
    pub partial: Option<Partial>,
}

impl Task {
    pub(super) fn publication_artifact(&self) -> Option<Publication> {
        let mut artifact = self.publication.clone()?;
        artifact.file_id = self.partial.as_ref().map(|partial| partial.file_id.clone());
        Some(artifact)
    }
}

// A missing spec must fail decoding, never silently omit a task from an upgrade review.
const TASK_COLUMNS: &str = "(SELECT spec FROM audio_task_specs WHERE queue_seq=audio_tasks.queue_seq),
    state,reason,attempt,downloaded,total,validator,retries,refreshes,publication,partial";
type TaskRow = (
    String,
    String,
    Option<String>,
    i64,
    i64,
    Option<i64>,
    Option<String>,
    u8,
    u8,
    Option<String>,
    Option<String>,
);

fn task_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<TaskRow> {
    Ok((
        row.get(0)?,
        row.get(1)?,
        row.get(2)?,
        row.get(3)?,
        row.get(4)?,
        row.get(5)?,
        row.get(6)?,
        row.get(7)?,
        row.get(8)?,
        row.get(9)?,
        row.get(10)?,
    ))
}

fn decode(row: TaskRow) -> Result<Task> {
    let (
        spec,
        state,
        reason,
        attempt,
        downloaded,
        total,
        validator,
        retries,
        refreshes,
        publication,
        partial,
    ) = row;
    Ok(Task {
        spec: serde_json::from_str(&spec).map_err(storage)?,
        state: State::parse(&state)?,
        reason,
        attempt: u64::try_from(attempt).map_err(storage)?,
        downloaded: u64::try_from(downloaded).map_err(storage)?,
        total: total.map(u64::try_from).transpose().map_err(storage)?,
        retries,
        refreshes,
        validator: validator
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(storage)?,
        partial: partial
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(storage)?,
        publication: publication
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(storage)?,
    })
}

pub(crate) fn task(db: &Connection, id: &str) -> Result<Task> {
    let row = db
        .query_row(
            &format!("SELECT {TASK_COLUMNS} FROM audio_tasks WHERE id=?1"),
            [id],
            task_row,
        )
        .optional()
        .map_err(storage)?
        .ok_or_else(|| fault("INVALID_REFERENCE", "task", "下载任务不存在"))?;
    let task = decode(row)?;
    if task.spec.id != id {
        return Err(fault(
            "INTEGRITY_ERROR",
            "task",
            "download task identity mismatch",
        ));
    }
    Ok(task)
}

pub(super) fn visit_unfinished(
    db: &Connection,
    package: &str,
    mut visit: impl FnMut(Task),
) -> Result<()> {
    let mut query = db.prepare(&format!(
        "SELECT {TASK_COLUMNS} FROM audio_tasks WHERE package_id=?1
         AND state IN ('queued','preparing','transferring','stopping','paused')
         ORDER BY queue_seq"
    )).map_err(storage)?;
    for row in query.query_map([package], task_row).map_err(storage)? {
        visit(decode(row.map_err(storage)?)?);
    }
    Ok(())
}

pub(super) fn list(
    db: &Connection,
    offset: u32,
    mut compatibility: impl FnMut(&Task) -> Option<(String, super::Compatibility)>,
) -> Result<Value> {
    let mut query = db
        .prepare(&format!(
            "SELECT {TASK_COLUMNS} FROM audio_tasks ORDER BY queue_seq DESC LIMIT 64 OFFSET ?1"
        ))
        .map_err(storage)?;
    let rows = query.query_map([offset], task_row).map_err(storage)?;
    let mut visible = Vec::new();
    for row in rows {
        let task = decode(row.map_err(storage)?)?;
        let (digest, class) = compatibility(&task).unzip();
        visible.push(serde_json::json!({
            "id": task.spec.id, "operationId": task.spec.operation_id, "packageId": task.spec.package_id,
            "sourceId": task.spec.source_id, "compatibility": class, "sourceDigest": digest,
            "replacementFor": task.spec.replacement_for,
            "discardable": task.publication.is_none() && (task.state == State::Paused
                || task.reason.as_deref() == Some("DISCARD_BLOCKED")),
            "title": task.spec.item.title, "artist": task.spec.item.artist, "quality": task.spec.item.quality,
            "filename": task.spec.item.filename.as_deref().map(|stem| format!("{stem}.{}", task.spec.item.quality.format.extension())),
            "state": task.state, "reason": task.reason, "downloaded": task.downloaded, "total": task.total,
            "directory": task.spec.directory.display(),
            "savedPath": (task.state == State::Completed).then(|| task.spec.completed_path().ok()).flatten(),
            "refreshes": task.refreshes
        }));
    }
    Ok(Value::Array(visible))
}

fn changed(count: usize) -> Result<()> {
    if count == 1 {
        Ok(())
    } else {
        Err(fault("CANCELLED", "task", "下载任务已更改"))
    }
}

fn bytes_arg(bytes: u64) -> Result<i64> {
    i64::try_from(bytes).map_err(|_| fault("RESOURCE_LIMIT", "task", "下载体积超限"))
}

/// Claim only after checking the active source and locator version.
pub(crate) fn claim(db: &Connection, id: &str) -> Result<Task> {
    changed(db.execute(
        "UPDATE audio_tasks SET state='preparing', attempt=attempt+1, reason=NULL
         WHERE id=?1 AND state='queued' AND
         (SELECT count(*) FROM audio_tasks WHERE state IN ('preparing','transferring','stopping','publishing')) < ?2",
        params![id, limits().download_workers as i64],
    ).map_err(storage)?)?;
    task(db, id)
}

pub(crate) fn release_preparing(db: &Connection, current: &Task) -> Result<()> {
    changed(db.execute(
        "UPDATE audio_tasks SET state='queued' WHERE id=?1 AND attempt=?2 AND state='preparing'",
        params![current.spec.id, bytes_arg(current.attempt)?],
    ).map_err(storage)?)
}

pub(crate) fn pause(db: &Connection, id: &str) -> Result<()> {
    changed(db.execute(
        "UPDATE audio_tasks SET state=CASE WHEN state='queued' THEN 'paused' ELSE 'stopping' END, reason='USER_PAUSED'
         WHERE id=?1 AND state IN ('queued','preparing','transferring')",
        [id],
    ).map_err(storage)?)
}

pub(crate) fn finish_stop(db: &Connection, id: &str, attempt: u64) -> Result<()> {
    changed(
        db.execute(
            "UPDATE audio_tasks SET state='paused' WHERE id=?1 AND attempt=?2 AND state='stopping'",
            params![id, bytes_arg(attempt)?],
        )
        .map_err(storage)?,
    )
}

/// Call after checking that the current enabled source supports the locator.
/// A manual continue grants a fresh transfer retry budget, not a new URL
/// refresh budget or permission to replace existing bytes.
pub(crate) fn continue_task(db: &Connection, id: &str) -> Result<()> {
    changed(
        db.execute(
            "UPDATE audio_tasks SET state='queued', reason=NULL, retries=0
         WHERE id=?1 AND state='paused' AND publication IS NULL",
            [id],
        )
        .map_err(storage)?,
    )
}

pub(crate) fn note_paused(db: &Connection, id: &str, reason: &str) -> Result<()> {
    changed(db.execute(
        "UPDATE audio_tasks SET reason=?2 WHERE id=?1 AND state='paused' AND publication IS NULL",
        params![id, reason],
    ).map_err(storage)?)
}

pub(crate) fn begin_transfer(db: &Connection, current: &Task, validator: &Validator) -> Result<()> {
    if !text(&validator.stream_key, 256)
        || validator.total == 0
        || validator.total > limits().download_max_bytes
    {
        return Err(fault("INVALID_RESULT", "stream", "无效的媒体流校验信息"));
    }
    if current.downloaded > 0
        && (current.validator.as_ref() != Some(validator)
            || !validator.is_strong()
            || current.downloaded >= validator.total)
    {
        return Err(fault(
            "RESTART_REQUIRED",
            "stream",
            "媒体资源已变更，无法安全续传",
        ));
    }
    changed(
        db.execute(
            "UPDATE audio_tasks SET state='transferring', total=?3, validator=?4
         WHERE id=?1 AND attempt=?2 AND state='preparing' AND downloaded=?5",
            params![
                current.spec.id,
                bytes_arg(current.attempt)?,
                bytes_arg(validator.total)?,
                serde_json::to_string(validator).map_err(storage)?,
                bytes_arg(current.downloaded)?
            ],
        )
        .map_err(storage)?,
    )
}

pub(super) fn accept_complete_checkpoint(db: &Connection, current: &Task) -> Result<()> {
    changed(db.execute(
        "UPDATE audio_tasks SET state='transferring'
         WHERE id=?1 AND attempt=?2 AND state='preparing' AND downloaded=total AND downloaded>0 AND partial IS NOT NULL",
        params![current.spec.id, bytes_arg(current.attempt)?],
    ).map_err(storage)?)
}

pub(crate) fn checkpoint_bytes(
    db: &Connection,
    id: &str,
    attempt: u64,
    bytes: u64,
    partial: Option<&Partial>,
) -> Result<()> {
    changed(db.execute(
        "UPDATE audio_tasks SET downloaded=?3, partial=?4
         WHERE id=?1 AND attempt=?2 AND state IN ('transferring','stopping') AND downloaded<=?3 AND total>=?3",
        params![id, bytes_arg(attempt)?, bytes_arg(bytes)?,
            partial.map(serde_json::to_string).transpose().map_err(storage)?],
    ).map_err(storage)?)
}

pub(super) fn queued_heads(db: &Connection) -> Result<Vec<String>> {
    // A busy source must not hide other sources behind a large batch.
    let mut statement = db
        .prepare(
            "SELECT id FROM audio_tasks WHERE queue_seq IN (
               SELECT MIN(queue_seq) FROM audio_tasks WHERE state='queued' GROUP BY package_id
             ) ORDER BY queue_seq",
        )
        .map_err(storage)?;
    let rows = statement.query_map([], |row| row.get(0)).map_err(storage)?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(storage)
}

pub(crate) fn has_queued(db: &Connection) -> Result<bool> {
    db.query_row("SELECT EXISTS(SELECT 1 FROM audio_tasks WHERE state='queued')", [], |row| row.get(0))
        .map_err(storage)
}

pub(crate) fn pause_queued(db: &Connection, id: &str, reason: &str) -> Result<()> {
    changed(
        db.execute(
            "UPDATE audio_tasks SET state='paused', reason=?2 WHERE id=?1 AND state='queued'",
            params![id, reason],
        )
        .map_err(storage)?,
    )
}

pub(crate) fn consume_retry(db: &Connection, current: &Task) -> Result<()> {
    changed(
        db.execute(
            "UPDATE audio_tasks SET retries=retries+1, state='preparing', reason='MEDIA_RETRY_WAIT'
         WHERE id=?1 AND attempt=?2 AND state IN ('preparing','transferring') AND retries<?3",
            params![
                current.spec.id,
                bytes_arg(current.attempt)?,
                limits().download_retries
            ],
        )
        .map_err(storage)?,
    )
}

pub(super) fn clear_retry_wait(db: &Connection, current: &Task) -> Result<()> {
    changed(db.execute(
        "UPDATE audio_tasks SET reason=NULL
         WHERE id=?1 AND attempt=?2 AND state='preparing' AND reason='MEDIA_RETRY_WAIT'",
        params![current.spec.id, bytes_arg(current.attempt)?],
    ).map_err(storage)?)
}

pub(crate) fn consume_refresh(db: &Connection, current: &Task) -> Result<()> {
    changed(
        db.execute(
            "UPDATE audio_tasks SET refreshes=refreshes+1, state='preparing'
         WHERE id=?1 AND attempt=?2 AND state IN ('preparing','transferring') AND refreshes<?3",
            params![
                current.spec.id,
                bytes_arg(current.attempt)?,
                limits().download_refreshes
            ],
        )
        .map_err(storage)?,
    )
}

pub(crate) fn fail(db: &Connection, id: &str, attempt: u64, reason: &str) -> Result<()> {
    changed(
        db.execute(
            "UPDATE audio_tasks SET state='paused', reason=?3
         WHERE id=?1 AND attempt=?2 AND state IN ('preparing','transferring')",
            params![id, bytes_arg(attempt)?, reason],
        )
        .map_err(storage)?,
    )
}

/// A verified temporary file becomes a journal entry before publication.
/// This short database operation is serialized with package revocation.
pub(crate) fn prepare_publication(
    db: &Connection,
    current: &Task,
    publication: &Publication,
) -> Result<()> {
    if publication.bytes == 0
        || publication.hash.len() != 64
        || !publication.hash.bytes().all(|b| b.is_ascii_hexdigit())
        || current.partial.as_ref().is_none_or(|partial| {
            Some(&partial.file_id) != publication.file_id.as_ref() || partial.hash != publication.hash
        })
    {
        return Err(fault("INVALID_RESULT", "file", "无效的下载文件校验结果"));
    }
    changed(
        db.execute(
            "UPDATE audio_tasks SET state='publishing', publication=?3
         WHERE id=?1 AND attempt=?2 AND state='transferring' AND downloaded=?4 AND total=?4",
            params![
                current.spec.id,
                bytes_arg(current.attempt)?,
                serde_json::to_string(publication).map_err(storage)?,
                bytes_arg(publication.bytes)?
            ],
        )
        .map_err(storage)?,
    )
}

#[cfg(test)]
pub(crate) fn publish(db: &Connection, current: &Task) -> Result<()> {
    let persisted = task(db, &current.spec.id)?;
    if persisted.state != State::Publishing || persisted.attempt != current.attempt {
        return Err(fault("CANCELLED", "task", "下载任务不可发布"));
    }
    let (part, output) = publish_file(&persisted, || false)?;
    finish_published_file(&persisted, &part, &output)?;
    settle_publication(db, &persisted, PublicationOutcome::Complete)
}

pub(super) fn publish_file(
    persisted: &Task,
    stopped: impl Fn() -> bool,
) -> Result<(PathBuf, PathBuf)> {
    let cancelled = || fault("CANCELLED", "task", "音频发布已暂停");
    if stopped() {
        return Err(cancelled());
    }
    let artifact = persisted
        .publication_artifact()
        .ok_or_else(|| fault("INTEGRITY_ERROR", "file", "缺少发布记录"))?;
    let (part, output) = persisted.spec.paths()?;
    if artifact.file_id.is_none() || !matches_artifact_while(&part, &artifact, &stopped) {
        if stopped() {
            return Err(cancelled());
        }
        return Err(fault("INTEGRITY_ERROR", "file", "临时文件与发布记录不符"));
    }
    persisted.spec.directory.checked()?;
    if stopped() {
        return Err(cancelled());
    }
    // Same-directory hard-link is an atomic no-replace publish. A target
    // filesystem without hard links must surface a recoverable error.
    fs::hard_link(&part, &output).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            fault("PUBLICATION_CONFLICT", "file", "目标文件已存在，请检查下载目录")
        } else {
            fault("STORAGE_FAILED", "file", "无法原子发布音频文件")
        }
    })?;
    if !matches_artifact_while(&output, &artifact, &stopped) {
        if stopped() {
            return Err(cancelled());
        }
        return Err(fault("INTEGRITY_ERROR", "file", "发布文件与日志不符"));
    }
    Ok((part, output))
}

fn matches_artifact_while(path: &Path, artifact: &Publication, stopped: impl Fn() -> bool) -> bool {
    open_matching_artifact(path, artifact, stopped).is_some()
}

pub(super) fn open_matching_artifact(
    path: &Path,
    artifact: &Publication,
    stopped: impl Fn() -> bool,
) -> Option<(fs::File, fs::Metadata)> {
    use std::io::{ErrorKind, Read};
    if artifact.bytes > limits().download_max_bytes {
        return None;
    }
    let mut file = super::file::protected_options().open(path).ok()?;
    let metadata = file.metadata().ok()?;
    if !super::file::regular_file(&metadata) || metadata.len() != artifact.bytes {
        return None;
    }
    if artifact
        .file_id
        .as_ref()
        .is_some_and(|id| !native_file_identity(&file).is_ok_and(|actual| actual == *id))
    {
        return None;
    }
    let mut hash = blake3::Hasher::new();
    let mut bounded = (&mut file).take(artifact.bytes.saturating_add(1));
    let mut buffer = [0; 64 * 1024];
    while !stopped() {
        match bounded.read(&mut buffer) {
            Ok(0) => {
                return (bounded.limit() == 1 && hash.finalize().to_hex().as_str() == artifact.hash)
                    .then_some((file, metadata));
            }
            Ok(bytes) => {
                hash.update(&buffer[..bytes]);
            }
            Err(error) if error.kind() == ErrorKind::Interrupted => {}
            Err(_) => return None,
        }
    }
    None
}

pub(super) fn finish_published_file(current: &Task, part: &Path, output: &Path) -> Result<()> {
    // Both a fresh publish and crash recovery must make the final name
    // durable before removing the temporary link or committing completion.
    sync_publication_directory(current)?;
    let expected = current
        .partial
        .as_ref()
        .filter(|partial| file_has_identity(output, &partial.file_id))
        .ok_or_else(publication_identity_error)?;
    // Clean only the exact temporary link for this completed file. An unknown
    // file at the temporary path belongs to the user and is left in place.
    if file_has_identity(part, &expected.file_id) {
        fs::remove_file(part).map_err(|_| {
            fault(
                "PUBLICATION_PENDING",
                "file",
                "无法清理临时音频链接，请检查下载目录",
            )
        })?;
        sync_publication_directory(current)?;
        if !file_has_identity(output, &expected.file_id) {
            return Err(publication_identity_error());
        }
    }
    Ok(())
}

fn sync_publication_directory(current: &Task) -> Result<()> {
    let directory = current.spec.directory.checked()?;
    #[cfg(unix)]
    fs::File::open(directory)
        .and_then(|handle| handle.sync_all())
        .map_err(|_| fault(
            "PUBLICATION_PENDING",
            "file",
            "无法同步下载目录，请检查目录权限后重试保存",
        ))?;
    #[cfg(not(unix))]
    let _ = directory;
    Ok(())
}

fn file_has_identity(path: &Path, expected: &str) -> bool {
    super::file::protected_options()
        .open(path)
        .is_ok_and(|file| {
            file.metadata()
                .is_ok_and(|info| super::file::regular_file(&info))
                && native_file_identity(&file).is_ok_and(|actual| actual == expected)
        })
}

fn publication_identity_error() -> super::super::super::package::ThemeFault {
    fault("INTEGRITY_ERROR", "file", "发布文件身份与日志不符")
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum PublicationOutcome {
    Complete,
    Pending,
    TargetChanged,
    Conflict,
}

pub(super) fn settle_publication(
    db: &Connection,
    current: &Task,
    outcome: PublicationOutcome,
) -> Result<()> {
    let (state, reason) = match outcome {
        PublicationOutcome::Complete => ("completed", None),
        PublicationOutcome::Pending => ("paused", Some("PUBLICATION_PENDING")),
        PublicationOutcome::TargetChanged => ("paused", Some("RESTART_REQUIRED")),
        PublicationOutcome::Conflict => ("attention", Some("PUBLICATION_CONFLICT")),
    };
    changed(
        db.execute(
            "UPDATE audio_tasks SET state=?3, reason=?4
             WHERE id=?1 AND attempt=?2 AND state='publishing'",
            params![current.spec.id, bytes_arg(current.attempt)?, state, reason],
        )
        .map_err(storage)?,
    )
}

pub(super) fn claim_publication(db: &Connection, id: &str) -> Result<Task> {
    changed(db.execute(
        "UPDATE audio_tasks SET state='publishing', attempt=attempt+1 WHERE id=?1
         AND ((state='paused' AND reason='PUBLICATION_PENDING')
              OR (state='attention' AND reason='PUBLICATION_CONFLICT'))
         AND publication IS NOT NULL AND
         (SELECT count(*) FROM audio_tasks WHERE state IN ('preparing','transferring','stopping','publishing')) < ?2",
        params![id, limits().download_workers as i64],
    ).map_err(storage)?)?;
    task(db, id)
}

#[cfg(test)]
pub(super) fn resume_publication(db: &Connection, id: &str) -> Result<()> {
    let current = claim_publication(db, id)?;
    match publish(db, &current) {
        Ok(()) => Ok(()),
        Err(error) => {
            recover_publication(db, &current)?;
            if task(db, id)?.state == State::Completed {
                Ok(())
            } else {
                Err(error)
            }
        }
    }
}

pub(crate) fn recover_publications(db: &Connection) -> Result<()> {
    for task in interrupted_publications(db)? {
        recover_publication(db, &task)?;
    }
    Ok(())
}

fn retired(db: &Connection, id: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM audio_retired_tasks WHERE id=?1)",
        [id],
        |row| row.get(0),
    )
    .map_err(storage)
}

pub(super) fn prepare_discard(db: &Connection, id: &str) -> Result<Option<Task>> {
    if retired(db, id)? {
        return Ok(None);
    }
    let pending: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM audio_tasks WHERE state='attention' AND reason='DISCARD_PENDING'",
            [],
            |row| row.get(0),
        )
        .map_err(storage)?;
    if pending >= limits().download_workers as i64 {
        return Err(fault("BUSY", "task", "临时文件清理已达到并发上限"));
    }
    let current = task(db, id)?;
    changed(
        db.execute(
            "UPDATE audio_tasks SET state='attention', reason='DISCARD_PENDING'
         WHERE id=?1 AND publication IS NULL AND
         (state='paused' OR (state='attention' AND reason='DISCARD_BLOCKED'))",
            [id],
        )
        .map_err(storage)?,
    )?;
    Ok(Some(current))
}

pub(super) fn settle_discard(db: &mut Connection, id: &str, outcome: Result<()>) -> Result<()> {
    match outcome.and_then(|_| retire_task(db, id, "DISCARD_PENDING")) {
        Ok(()) => Ok(()),
        Err(error) => {
            changed(
                db.execute(
                    "UPDATE audio_tasks SET reason='DISCARD_BLOCKED'
                 WHERE id=?1 AND state='attention' AND reason='DISCARD_PENDING'",
                    [id],
                )
                .map_err(storage)?,
            )?;
            Err(error)
        }
    }
}

pub(super) fn forget_discard(db: &mut Connection, id: &str) -> Result<()> {
    if retired(db, id)? {
        return Ok(());
    }
    let current = task(db, id)?;
    match current.reason.as_deref() {
        Some(reason @ ("DISCARD_BLOCKED" | "PUBLICATION_CONFLICT")) => retire_task(db, id, reason),
        _ => Err(fault("CANCELLED", "task", "此任务当前不能仅移除记录")),
    }
}

fn retire_task(db: &mut Connection, id: &str, reason: &str) -> Result<()> {
    let tx = db.transaction().map_err(storage)?;
    changed(
        tx.execute(
            "INSERT INTO audio_retired_tasks(id,operation_id,position)
         SELECT id,operation_id,position FROM audio_tasks
         WHERE id=?1 AND state='attention' AND reason=?2
         AND (publication IS NOT NULL) = (?2='PUBLICATION_CONFLICT')",
            params![id, reason],
        )
        .map_err(storage)?,
    )?;
    changed(
        tx.execute("DELETE FROM audio_tasks WHERE id=?1", [id])
            .map_err(storage)?,
    )?;
    tx.commit().map_err(storage)
}

pub(crate) fn clear_completed(db: &mut Connection, id: Option<&str>) -> Result<usize> {
    let tx = db.transaction().map_err(storage)?;
    let removed = if let Some(task_id) = id {
        tx.execute(
            "INSERT OR IGNORE INTO audio_retired_tasks(id,operation_id,position)
             SELECT id,operation_id,position FROM audio_tasks
             WHERE id=?1 AND state='completed'",
            [task_id],
        )
        .map_err(storage)?;
        tx.execute(
            "DELETE FROM audio_tasks WHERE id=?1 AND state='completed'",
            [task_id],
        )
        .map_err(storage)?
    } else {
        tx.execute(
            "INSERT OR IGNORE INTO audio_retired_tasks(id,operation_id,position)
             SELECT id,operation_id,position FROM audio_tasks
             WHERE state='completed'",
            [],
        )
        .map_err(storage)?;
        tx.execute("DELETE FROM audio_tasks WHERE state='completed'", [])
            .map_err(storage)?
    };
    tx.commit().map_err(storage)?;
    Ok(removed)
}

pub(crate) fn recover_discards(db: &mut Connection) -> Result<()> {
    for current in interrupted_discards(db)? {
        let outcome = super::file::discard_partial(&current);
        let id = current.spec.id;
        if let Err(error) = settle_discard(db, &id, outcome) {
            if task(db, &id)?.reason.as_deref() != Some("DISCARD_BLOCKED") {
                return Err(error);
            }
        }
    }
    Ok(())
}

pub(super) fn interrupted_publications(db: &Connection) -> Result<Vec<Task>> {
    recovery_tasks(db, "state='publishing'")
}

pub(super) fn interrupted_discards(db: &Connection) -> Result<Vec<Task>> {
    recovery_tasks(db, "state='attention' AND reason='DISCARD_PENDING'")
}

fn recovery_tasks(db: &Connection, predicate: &str) -> Result<Vec<Task>> {
    let mut statement = db
        .prepare(&format!(
            "SELECT {TASK_COLUMNS} FROM audio_tasks WHERE {predicate} ORDER BY queue_seq"
        ))
        .map_err(storage)?;
    let rows = statement.query_map([], task_row).map_err(storage)?;
    rows.map(|row| decode(row.map_err(storage)?)).collect()
}

pub(super) fn recover_publication(db: &Connection, current: &Task) -> Result<()> {
    settle_publication(db, current, inspect_publication(current, || false))
}

pub(super) fn inspect_publication(
    current: &Task,
    stopped: impl Fn() -> bool,
) -> PublicationOutcome {
    use PublicationOutcome::*;
    let Some(artifact) = current
        .publication_artifact()
        .filter(|artifact| artifact.file_id.is_some())
    else {
        return Conflict;
    };
    let path_error = |error: super::super::super::package::ThemeFault| match (
        error.field.as_str(),
        error.code,
    ) {
        ("target", "RESTART_REQUIRED") => TargetChanged,
        ("target", "INVALID_REFERENCE") | ("file", "PUBLICATION_PENDING") => Pending,
        _ => Conflict,
    };
    let (part, output) = match current.spec.paths() {
        Ok(paths) => paths,
        Err(error) => return path_error(error),
    };
    if matches_artifact_while(&output, &artifact, &stopped) {
        return finish_published_file(current, &part, &output)
            .map_or_else(path_error, |_| Complete);
    }
    if matches!(fs::symlink_metadata(&output), Err(error) if error.kind() == std::io::ErrorKind::NotFound)
        && matches_artifact_while(&part, &artifact, &stopped)
    {
        return Pending;
    }
    Conflict
}
