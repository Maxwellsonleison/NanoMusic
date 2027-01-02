//! Desktop automation. One process per MCP client, no network and no saved grants.
mod catalog;
mod pipe;
mod receipts;
mod session;
mod stdio;

use serde_json::{json, Value};
use std::{collections::HashMap, sync::Mutex, time::Duration};
use tauri::{ipc::Channel, Manager, Webview};
use tokio::sync::{mpsc, oneshot};
use tokio::time::Instant;
use tokio_util::codec::{Framed, LengthDelimitedCodec};

const MAX: usize = 256 * 1024;
const VERSION: &str = "1.0";

fn wire<T: tokio::io::AsyncRead + tokio::io::AsyncWrite>(
    stream: T,
) -> Framed<T, LengthDelimitedCodec> {
    LengthDelimitedCodec::builder()
        .max_frame_length(MAX)
        .new_framed(stream)
}
fn id() -> String {
    let mut buf = [0; 16];
    getrandom::fill(&mut buf).expect("system RNG");
    buf.iter().map(|b| format!("{b:02x}")).collect()
}
fn clock() -> String {
    receipts::rfc3339(time::OffsetDateTime::now_utc())
}
fn failure(code: &str) -> Value {
    json!({"status":"failed","error":{"code":code}})
}
pub fn run_stdio() {
    if std::env::args_os().nth(1).as_deref() != Some("--nanomusic-mcp".as_ref()) {
        return;
    }
    let wait_for_pairing =
        std::env::args_os().nth(2).as_deref() == Some("--wait-for-pairing".as_ref());
    let ok = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .is_ok_and(|rt| rt.block_on(stdio::serve(wait_for_pairing)).is_ok());
    std::process::exit(if ok { 0 } else { 1 })
}

pub(super) struct Control {
    request: Value,
    reply: oneshot::Sender<bool>,
}
#[derive(Default)]
pub struct Hub(Mutex<Option<Host>>);
struct Host {
    generation: String,
    channel: Channel<Value>,
    listener: tauri::async_runtime::JoinHandle<()>,
    pairing: Option<Instant>,
    clients: HashMap<String, mpsc::Sender<Control>>,
}
impl Drop for Host {
    fn drop(&mut self) {
        self.listener.abort();
    }
}
pub fn reset(app: &tauri::AppHandle) {
    if let Some(hub) = app.try_state::<Hub>() {
        hub.0.lock().unwrap().take();
    }
}
async fn listen(
    app: tauri::AppHandle,
    generation: String,
    mut server: tokio::net::windows::named_pipe::NamedPipeServer,
) {
    loop {
        let pid = pipe::accept(&server).await;
        let Ok(next) = pipe::bind(false) else {
            reset(&app);
            return;
        };
        let incoming = std::mem::replace(&mut server, next);
        let Ok(pid) = pid else { continue };
        let client = id();
        let (tx, rx) = mpsc::channel(16);
        let channel = {
            let state = app.state::<Hub>();
            let mut locked = state.0.lock().unwrap();
            let Some(host) = locked.as_mut().filter(|h| h.generation == generation) else {
                return;
            };
            if host.clients.len() >= receipts::CLIENTS
                || !host.pairing.is_some_and(|end| end > Instant::now())
            {
                continue;
            }
            host.pairing = None;
            host.clients.insert(client.clone(), tx);
            host.channel.clone()
        };
        let owner = app.clone();
        tokio::spawn(async move {
            let _ = session::run(incoming, pid, &client, &channel, rx).await;
            if let Some(host) = owner.state::<Hub>().0.lock().unwrap().as_mut() {
                host.clients.remove(&client);
            }
            let _ = channel.send(json!({"type":"closed","client":client}));
        });
    }
}

#[tauri::command]
pub async fn automation(
    webview: Webview,
    request: Value,
    channel: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<Value, &'static str> {
    if webview.label() != "main" {
        return Err("DENIED");
    }
    let op = request["op"].as_str().ok_or("INVALID")?;
    let state = webview.state::<Hub>();
    let (tx, rx) = oneshot::channel();
    {
        let mut lock = state.0.lock().unwrap();
        if op == "config" {
            let path = std::env::current_exe().map_err(|_| "NO_PATH")?;
            return Ok(
                json!({"mcpServers":{"nanomusic":{"command":path,"args":["--nanomusic-mcp"]}}}),
            );
        }
        if op == "enable" {
            let channel = channel.ok_or("NO_CHANNEL")?.channel_on(webview.clone());
            if lock.is_some() {
                return Err("IN_USE");
            }
            let server = pipe::bind(true).map_err(|_| "ENDPOINT_BUSY")?;
            let generation = id();
            let listener = tauri::async_runtime::spawn(listen(
                webview.app_handle().clone(),
                generation.clone(),
                server,
            ));
            *lock = Some(Host {
                channel,
                generation: generation.clone(),
                listener,
                pairing: None,
                clients: HashMap::new(),
            });
            return Ok(json!({"generation":generation,"scopes":catalog::SCOPES}));
        }
        let host = lock
            .as_mut()
            .filter(|h| request["generation"] == h.generation)
            .ok_or("REVOKED")?;
        match op {
            "off" => {
                lock.take();
                return Ok(json!(true));
            }
            "pair" => {
                if host.clients.len() >= receipts::CLIENTS {
                    return Err("LIMIT_EXCEEDED");
                }
                host.pairing = Some(Instant::now() + Duration::from_secs(receipts::PAIR));
                return Ok(json!(true));
            }
            "cancelPair" => {
                host.pairing = None;
                return Ok(json!(true));
            }
            _ => {}
        }
        let key = request["client"].as_str().ok_or("INVALID")?;
        if op == "revoke" {
            host.clients.remove(key);
            return Ok(json!(true));
        }
        host.clients
            .get(key)
            .ok_or("REVOKED")?
            .try_send(Control { request, reply: tx })
            .map_err(|_| "BUSY")?;
    }
    match tokio::time::timeout(Duration::from_secs(2), rx).await {
        Ok(Ok(true)) => Ok(json!(true)),
        _ => Err("REVOKED"),
    }
}
#[cfg(test)]
mod tests;
