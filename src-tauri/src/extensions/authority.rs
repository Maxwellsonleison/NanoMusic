//! Narrow instance authority shared by the developer preview and future native host.
//! There is deliberately no generic invoke, file path, playback, network or installation operation.
use super::package::{fault, limits, safe_path, InspectedPackage, Result};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
    time::{Duration, Instant},
};
const CAPS: [&str; 6] = [
    "assets.read-own",
    "settings.own",
    "media.current",
    "lyrics.current",
    "audio.analysis",
    "artwork.current",
];
pub fn nonce() -> Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|_| fault("RUNTIME_FAILED", "nonce", "system entropy unavailable"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
struct Session {
    caller: String,
    grants: HashSet<String>,
    expires: Instant,
    settings: Value,
    handles: HashMap<String, String>,
    requests: usize,
    window: Instant,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetHandle {
    pub handle: String,
    pub size: u64,
    pub mime: String,
}
pub struct ThemeAuthority {
    package: Arc<InspectedPackage>,
    sessions: HashMap<String, Session>,
}
impl ThemeAuthority {
    pub fn new(package: InspectedPackage) -> Self {
        Self {
            package: Arc::new(package),
            sessions: HashMap::new(),
        }
    }
    pub fn shared(package: Arc<InspectedPackage>) -> Self { Self { package, sessions:HashMap::new() } }
    pub fn report(&self) -> &super::package::PackageReport {
        &self.package.report
    }
    fn manifest(&self) -> Result<Value> {
        serde_json::from_slice(&self.package.content["manifest.json"])
            .map_err(|_| fault("INVALID_PACKAGE", "manifest", "invalid manifest"))
    }
    pub fn open(&mut self, caller: &str, digest: &str, grants: &[String]) -> Result<String> {
        let l = limits();
        self.sessions.retain(|_, s| s.expires > Instant::now());
        if caller.is_empty()
            || self.sessions.len() >= l.inflight_requests
            || digest != self.package.report.digest
        {
            return Err(fault(
                "PERMISSION_DENIED",
                "session",
                "caller, capacity or digest mismatch",
            ));
        }
        let m = self.manifest()?;
        let package_id = m["id"]
            .as_str()
            .ok_or_else(|| fault("INVALID_PACKAGE", "id", "missing package id"))?;
        if package_id == "org.nanomusic" || package_id.starts_with("org.nanomusic.") {
            return Err(fault(
                "PERMISSION_DENIED",
                "id",
                "host namespace is reserved",
            ));
        }
        let required = m["capabilities"]["required"].as_array().ok_or_else(|| {
            fault(
                "INVALID_PACKAGE",
                "capabilities",
                "missing required capabilities",
            )
        })?;
        let optional = m["capabilities"]["optional"].as_array().ok_or_else(|| {
            fault(
                "INVALID_PACKAGE",
                "capabilities",
                "missing optional capabilities",
            )
        })?;
        let mut requested = HashSet::new();
        for capability in required.iter().chain(optional) {
            let cap = capability
                .as_str()
                .filter(|s| CAPS.contains(s))
                .ok_or_else(|| {
                    fault(
                        "CAPABILITY_UNAVAILABLE",
                        "capabilities",
                        "unknown capability",
                    )
                })?;
            if !requested.insert(cap.to_owned()) {
                return Err(fault(
                    "INVALID_PACKAGE",
                    "capabilities",
                    "duplicate capability",
                ));
            }
        }
        if required.iter().any(|v| {
            v == "artwork.current" || !grants.iter().any(|g| v.as_str() == Some(g.as_str()))
        }) || grants.iter().any(|g| !requested.contains(g))
        {
            return Err(fault(
                "PERMISSION_DENIED",
                "grants",
                "capability was not granted or requested",
            ));
        }
        let fields = m["settings"]["fields"]
            .as_array()
            .ok_or_else(|| fault("INVALID_PACKAGE", "settings", "missing fields"))?;
        if fields.len() > 32 {
            return Err(fault("RESOURCE_LIMIT", "settings", "too many fields"));
        }
        let mut values = serde_json::Map::new();
        for field in fields {
            let key = field["id"]
                .as_str()
                .ok_or_else(|| fault("INVALID_PACKAGE", "settings", "missing setting id"))?;
            if matches!(key, "__proto__" | "constructor" | "prototype") || values.contains_key(key)
            {
                return Err(fault(
                    "INVALID_PACKAGE",
                    "settings",
                    "duplicate or reserved field",
                ));
            }
            if !valid_setting(field, &field["default"]) {
                return Err(fault("INVALID_PACKAGE", "settings", "invalid default"));
            }
            values.insert(key.into(), field["default"].clone());
        }
        let token = nonce()?;
        self.sessions.insert(
            token.clone(),
            Session {
                caller: caller.into(),
                grants: grants.iter().cloned().collect(),
                expires: Instant::now() + Duration::from_millis(l.session_ttl_ms),
                settings: Value::Object(values),
                handles: HashMap::new(),
                requests: 0,
                window: Instant::now(),
            },
        );
        Ok(token)
    }
    fn session(&mut self, caller: &str, token: &str, cap: &str) -> Result<&mut Session> {
        let session = self
            .sessions
            .get_mut(token)
            .filter(|s| s.caller == caller && s.expires > Instant::now())
            .ok_or_else(|| {
                fault(
                    "PERMISSION_DENIED",
                    "session",
                    "invalid caller or expired session",
                )
            })?;
        if !session.grants.contains(cap) {
            return Err(fault("PERMISSION_DENIED", cap, "capability not granted"));
        }
        Ok(session)
    }
    fn check(&mut self, caller: &str, token: &str, cap: &str) -> Result<&mut Session> {
        let session = self.session(caller, token, cap)?;
        if session.window.elapsed() >= Duration::from_secs(1) {
            session.window = Instant::now();
            session.requests = 0;
        }
        session.requests += 1;
        if session.requests > 256 {
            return Err(fault("RESOURCE_LIMIT", "requests", "request rate limit"));
        }
        Ok(session)
    }
    pub fn asset(&mut self, caller: &str, token: &str, path: &str) -> Result<AssetHandle> {
        safe_path(path)?;
        self.check(caller, token, "assets.read-own")?;
        let file = self
            .package
            .report
            .files
            .iter()
            .find(|f| {
                f.path == path && (f.mime.starts_with("image/") || f.mime.starts_with("video/"))
            })
            .ok_or_else(|| fault("INVALID_REFERENCE", "asset", "asset is not owned media"))?
            .clone();
        let session = self.sessions.get_mut(token).unwrap();
        if let Some((handle, _)) = session.handles.iter().find(|(_, p)| p.as_str() == path) {
            return Ok(AssetHandle {
                handle: handle.clone(),
                size: file.size,
                mime: file.mime,
            });
        }
        if session.handles.len() >= 64 {
            return Err(fault("RESOURCE_LIMIT", "assets", "handle limit"));
        }
        let handle = nonce()?;
        session.handles.insert(handle.clone(), path.into());
        Ok(AssetHandle {
            handle,
            size: file.size,
            mime: file.mime,
        })
    }
    pub fn read(
        &mut self,
        caller: &str,
        token: &str,
        handle: &str,
        offset: usize,
        length: usize,
    ) -> Result<Vec<u8>> {
        if length == 0 || length > limits().asset_chunk_bytes {
            return Err(fault("RESOURCE_LIMIT", "asset", "chunk limit"));
        }
        let session = self.check(caller, token, "assets.read-own")?;
        let path = session
            .handles
            .get(handle)
            .ok_or_else(|| fault("PERMISSION_DENIED", "asset", "foreign or revoked handle"))?
            .clone();
        let bytes = self
            .package
            .content
            .get(&path)
            .ok_or_else(|| fault("RESOURCE_MISSING", "asset", "missing snapshot"))?;
        if offset > bytes.len() {
            return Err(fault("INVALID_REFERENCE", "asset", "invalid byte offset"));
        }
        let end = offset.saturating_add(length).min(bytes.len());
        Ok(bytes[offset..end].to_vec())
    }
    pub fn release_asset(&mut self, caller: &str, token: &str, handle: &str) -> Result<()> {
        // Cleanup cannot acquire data and must remain possible after the read
        // quota is exhausted. Caller, capability and session expiry still apply.
        let session = self.session(caller, token, "assets.read-own")?;
        session.handles.remove(handle).ok_or_else(|| {
            fault("PERMISSION_DENIED", "asset", "foreign or revoked handle")
        })?;
        Ok(())
    }
    pub fn write_settings(&mut self, caller: &str, token: &str, value: Value) -> Result<()> {
        self.check(caller, token, "settings.own")?;
        if serde_json::to_vec(&value)
            .map_err(|_| fault("INVALID_PACKAGE", "settings", "invalid JSON"))?
            .len()
            > limits().settings_bytes
        {
            return Err(fault("RESOURCE_LIMIT", "settings", "settings byte limit"));
        }
        let m = self.manifest()?;
        let fields = m["settings"]["fields"]
            .as_array()
            .ok_or_else(|| fault("INVALID_PACKAGE", "settings", "missing fields"))?;
        let object = value
            .as_object()
            .ok_or_else(|| fault("INVALID_PACKAGE", "settings", "settings must be a record"))?;
        for (key, v) in object {
            let field = fields
                .iter()
                .find(|f| f["id"].as_str() == Some(key.as_str()))
                .ok_or_else(|| fault("INVALID_REFERENCE", "settings", "undeclared field"))?;
            if !valid_setting(field, v) {
                return Err(fault(
                    "INVALID_PACKAGE",
                    "settings",
                    "invalid setting value",
                ));
            }
        }
        self.sessions.get_mut(token).unwrap().settings = value;
        Ok(())
    }
    pub fn revoke(&mut self, caller: &str, token: &str) -> Result<()> {
        if let Some(s) = self.sessions.get(token) {
            if s.caller != caller {
                return Err(fault("PERMISSION_DENIED", "session", "foreign caller"));
            }
        }
        self.sessions.remove(token);
        Ok(())
    }
    pub fn command(&mut self, caller: &str, input: &Value) -> Result<Value> {
        let token = input["session"].as_str().unwrap_or("");
        match input["op"].as_str().unwrap_or("") {
            "open" => {
                let grants = input["grants"]
                    .as_array()
                    .ok_or_else(|| fault("INVALID_PACKAGE", "grants", "missing grants"))?
                    .iter()
                    .map(|v| {
                        v.as_str()
                            .map(str::to_owned)
                            .ok_or_else(|| fault("INVALID_PACKAGE", "grants", "invalid grant"))
                    })
                    .collect::<Result<Vec<_>>>()?;
                Ok(
                    json!({"session":self.open(caller,input["digest"].as_str().unwrap_or(""),&grants)?}),
                )
            }
            "asset" => Ok(serde_json::to_value(self.asset(
                caller,
                token,
                input["path"].as_str().unwrap_or(""),
            )?)
            .unwrap()),
            "read" => {
                use base64::Engine;
                let offset = input["offset"]
                    .as_u64()
                    .and_then(|v| usize::try_from(v).ok())
                    .ok_or_else(|| fault("INVALID_REFERENCE", "asset", "invalid offset"))?;
                let length = input["length"]
                    .as_u64()
                    .and_then(|v| usize::try_from(v).ok())
                    .ok_or_else(|| fault("INVALID_REFERENCE", "asset", "invalid length"))?;
                Ok(
                    json!({"data":base64::engine::general_purpose::STANDARD.encode(self.read(caller,token,input["handle"].as_str().unwrap_or(""),offset,length)?)}),
                )
            }
            "settings" => {
                self.write_settings(caller, token, input["value"].clone())?;
                Ok(json!({"ok":true}))
            }
            "revoke" => {
                self.revoke(caller, token)?;
                Ok(json!({"ok":true}))
            }
            _ => Err(fault("PERMISSION_DENIED", "op", "operation is not exposed")),
        }
    }
}
pub fn validate_settings(m: &Value, value: &Value) -> Result<()> {
    if serde_json::to_vec(value).map_err(|_| fault("INVALID_PACKAGE", "settings", "invalid JSON"))?.len() > limits().settings_bytes {return Err(fault("RESOURCE_LIMIT", "settings", "settings byte limit"));}
    let fields=m["settings"]["fields"].as_array().ok_or_else(|| fault("INVALID_PACKAGE","settings","missing fields"))?;
    let object=value.as_object().ok_or_else(||fault("INVALID_PACKAGE","settings","settings must be an object"))?;
    if object.len()!=fields.len() || object.iter().any(|(key,v)| !fields.iter().any(|f| f["id"].as_str()==Some(key.as_str()) && valid_setting(f,v))) {return Err(fault("INVALID_PACKAGE","settings","unknown, missing or invalid setting"));}
    Ok(())
}
fn valid_setting(field: &Value, value: &Value) -> bool {
    match field["type"].as_str() {
        Some("boolean") => value.is_boolean(),
        Some("number") => value.as_f64().is_some_and(|v| {
            v.is_finite()
                && field["min"].as_f64().is_some_and(|m| v >= m)
                && field["max"].as_f64().is_some_and(|m| v <= m)
        }),
        Some("color") => value.as_str().is_some_and(|v| {
            (v.len() == 7 || v.len() == 9)
                && v.starts_with('#')
                && v[1..].bytes().all(|b| b.is_ascii_hexdigit())
        }),
        Some("enum") => {
            value.is_string()
                && field["options"]
                    .as_array()
                    .is_some_and(|values| values.contains(value))
        }
        _ => false,
    }
}
