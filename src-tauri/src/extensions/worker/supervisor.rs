use super::{limits, protocol::*, Fault, NetworkGrant, WORKER_ARG};
use crate::extensions::{authority::nonce, plugin::HOST_API_MINOR};
use serde_json::Value;
use std::{
    collections::HashMap,
    path::PathBuf,
    process::Stdio,
    sync::{Arc, Mutex, Weak},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdin, Command},
    sync::{oneshot, watch},
    time::{timeout, timeout_at, Instant},
};

pub struct Invocation {
    pub package_id: String,
    pub package_epoch: u64,
    pub host_api_minor: u32,
    pub script: Arc<Vec<u8>>,
    pub sources: Sources,
    pub operation: Operation,
    pub input: Value,
    pub settings: Value,
    pub network: Option<NetworkGrant>,
}

pub struct WorkerCall {
    result: oneshot::Receiver<Result<Value, Fault>>,
    cancellation: WorkerCancellation,
}
impl WorkerCall {
    pub(crate) fn cancellation(&self) -> WorkerCancellation {
        self.cancellation.clone()
    }

    pub async fn wait(self) -> Result<Value, Fault> {
        self.result.await.map_err(|_| Fault::Execution)?
    }
    pub(crate) async fn wait_cancellable(
        mut self,
        cancellation: &mut watch::Receiver<bool>,
    ) -> Result<Value, Fault> {
        if !*cancellation.borrow() {
            tokio::select! {
                biased;
                _ = cancellation.changed() => {},
                result = &mut self.result => return result.map_err(|_| Fault::Execution)?,
            }
        }
        let _ = self.cancellation.stop();
        let _ = self.result.await;
        Err(Fault::Cancelled)
    }
}

#[derive(Clone)]
pub(crate) struct WorkerCancellation(Weak<watch::Sender<bool>>);

impl WorkerCancellation {
    pub(crate) fn stop(&self) -> Option<WorkerStop> {
        self.0.upgrade().map(|cancel| signal_stop(&cancel))
    }
}

fn signal_stop(cancel: &watch::Sender<bool>) -> WorkerStop {
    let mut receiver = cancel.subscribe();
    cancel.send_replace(true);
    receiver.borrow_and_update();
    WorkerStop(receiver)
}

pub(crate) struct WorkerStop(watch::Receiver<bool>);
impl WorkerStop {
    pub async fn wait(mut self) -> Result<(), Fault> {
        timeout(Duration::from_millis(limits().stop_ms), async {
            while self.0.changed().await.is_ok() {}
        })
        .await
        .map_err(|_| Fault::Timeout)
    }
}

struct Slot {
    cancel: Arc<watch::Sender<bool>>,
}

type Active = Arc<Mutex<HashMap<String, Slot>>>;

/// A fresh process per call avoids depending on VM state across requests.
/// The package coordinator must separately validate its epoch before dispatch
/// and before transferring a result into a user-visible query or task.
pub struct WorkerPool {
    executable: PathBuf,
    active: Active,
    #[cfg(test)]
    next_spawn_gate: Mutex<Option<SpawnGate>>,
}

#[cfg(test)]
struct SpawnGate {
    spawned: oneshot::Sender<u32>,
    release: oneshot::Receiver<()>,
}

struct Lease {
    active: Active,
    package_id: String,
}

impl Drop for Lease {
    fn drop(&mut self) {
        if let Ok(mut active) = self.active.lock() {
            active.remove(&self.package_id);
        }
    }
}

impl WorkerPool {
    pub fn new() -> Result<Self, Fault> {
        Ok(Self::with_executable(
            std::env::current_exe().map_err(|_| Fault::Execution)?,
        ))
    }

    pub fn with_executable(executable: PathBuf) -> Self {
        Self {
            executable,
            active: Active::default(),
            #[cfg(test)]
            next_spawn_gate: Mutex::new(None),
        }
    }

    #[cfg(test)]
    pub(crate) fn gate_next_spawn(&self) -> (oneshot::Receiver<u32>, oneshot::Sender<()>) {
        let (spawned, observer) = oneshot::channel();
        let (unblock, release) = oneshot::channel();
        let mut gate = self.next_spawn_gate.lock().unwrap();
        assert!(gate.replace(SpawnGate { spawned, release }).is_none());
        (observer, unblock)
    }

    pub async fn invoke(&self, invocation: Invocation) -> Result<Value, Fault> {
        self.start(invocation)?.wait().await
    }
    pub fn start(&self, invocation: Invocation) -> Result<WorkerCall, Fault> {
        check_len(invocation.script.len(), limits().script_bytes)?;
        if invocation.host_api_minor > HOST_API_MINOR || !invocation.sources.allows(invocation.operation) {
            return Err(Fault::Protocol);
        }
        let deadline = Instant::now() + Duration::from_millis(limits().call_ms);
        let args = serde_json::to_vec(&invocation.input).map_err(|_| Fault::InvalidResult)?;
        check_len(args.len(), limits().content_bytes)?;
        let (cancel, cancellation) = watch::channel(false);
        let cancel = Arc::new(cancel);
        let cancel_handle = Arc::downgrade(&cancel);
        let lease = {
            let mut active = self.active.lock().map_err(|_| Fault::Execution)?;
            if active.len() >= limits().workers || active.contains_key(&invocation.package_id) {
                return Err(Fault::Busy);
            }
            active.insert(invocation.package_id.clone(), Slot { cancel });
            Lease {
                active: self.active.clone(),
                package_id: invocation.package_id.clone(),
            }
        };

        let (reply, result) = oneshot::channel();
        let executable = self.executable.clone();
        #[cfg(test)]
        let spawn_gate = self.next_spawn_gate.lock().unwrap().take();
        // Own the child outside of the caller's future so dropped IPC requests
        // still force cleanup and cannot prematurely release the package slot.
        tokio::spawn(async move {
            let mut reply = reply;
            let result = supervise(
                executable,
                invocation,
                args,
                deadline,
                cancellation,
                &mut reply,
                #[cfg(test)]
                spawn_gate,
            )
            .await;
            drop(lease);
            let _ = reply.send(result);
        });
        Ok(WorkerCall {
            result,
            cancellation: WorkerCancellation(cancel_handle),
        })
    }

    pub(crate) fn revoke(&self, package_id: &str) -> Option<WorkerStop> {
        let active = self.active.lock().ok()?;
        let slot = active.get(package_id)?;
        Some(signal_stop(&slot.cancel))
    }

    pub(crate) fn revoke_all(&self) -> Vec<WorkerStop> {
        self.active.lock().map_or_else(
            |_| Vec::new(),
            |active| {
                active
                    .values()
                    .map(|slot| signal_stop(&slot.cancel))
                    .collect()
            },
        )
    }

    pub fn busy(&self, package_id: &str) -> bool {
        self.active
            .lock()
            .map_or(true, |active| active.contains_key(package_id))
    }

    pub(crate) fn stopping(&self, package_id: &str) -> bool {
        self.active.lock().map_or(true, |active| {
            active.get(package_id).is_some_and(|slot| *slot.cancel.borrow())
        })
    }

    pub async fn stop(&self, package_id: &str) -> Result<(), Fault> {
        if let Some(stop) = self.revoke(package_id) {
            stop.wait().await?;
        }
        Ok(())
    }
}

async fn supervise(
    executable: PathBuf,
    invocation: Invocation,
    input: Vec<u8>,
    deadline: Instant,
    mut cancellation: watch::Receiver<bool>,
    reply: &mut oneshot::Sender<Result<Value, Fault>>,
    #[cfg(test)] spawn_gate: Option<SpawnGate>,
) -> Result<Value, Fault> {
    if *cancellation.borrow_and_update() || reply.is_closed() {
        return Err(Fault::Cancelled);
    }
    let request = Request {
        identity: Identity {
            protocol: PROTOCOL,
            package_epoch: invocation.package_epoch,
            worker_session_id: nonce().map_err(|_| Fault::Execution)?,
            request_id: nonce().map_err(|_| Fault::Execution)?,
        },
        host_api_minor: invocation.host_api_minor,
        operation: invocation.operation,
        sources: invocation.sources,
        network: invocation.network.is_some() && invocation.operation.handler().is_some(),
        settings: invocation.settings,
        budget_ms: deadline
            .saturating_duration_since(Instant::now())
            .as_millis() as u64,
    };
    let mut command = Command::new(executable);
    command
        .arg(WORKER_ARG)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = command.spawn().map_err(|_| Fault::Execution)?;

    let result = tokio::select! {
        biased;
        _ = cancellation.changed() => Err(Fault::Cancelled),
        _ = reply.closed() => Err(Fault::Cancelled),
        result = timeout_at(deadline, exchange(
            &mut child, request, &invocation.script, &input, invocation.network.as_ref(),
            #[cfg(test)]
            spawn_gate,
        )) => {
            result.unwrap_or(Err(Fault::Timeout))
        }
    };
    if result.is_err() {
        let _ = child.start_kill();
        child.wait().await.map_err(|_| Fault::Execution)?;
    }
    result
}

async fn exchange(
    child: &mut Child,
    request: Request,
    script: &[u8],
    input: &[u8],
    network: Option<&NetworkGrant>,
    #[cfg(test)] spawn_gate: Option<SpawnGate>,
) -> Result<Value, Fault> {
    #[cfg(test)]
    let pid = child.id();
    let mut write = child.stdin.take().ok_or(Fault::Execution)?;
    let mut read = child.stdout.take().ok_or(Fault::Execution)?;
    timeout(Duration::from_millis(limits().init_ms), async {
        write_frame(&mut write, &encode_control(&request)?).await?;
        write_frame(&mut write, script).await?;
        #[cfg(test)]
        if let Some(gate) = spawn_gate {
            // Leave the real worker blocked on the incomplete startup request.
            let _ = gate.spawned.send(pid.ok_or(Fault::Execution)?);
            let _ = gate.release.await;
        }
        write_frame(&mut write, input).await?;
        match read_control(&mut read).await? {
            Reply::Ready { identity } if identity == request.identity => Ok(()),
            Reply::Failed { identity, fault } if identity == request.identity => Err(fault),
            _ => Err(Fault::Protocol),
        }
    })
    .await
    .map_err(|_| Fault::Timeout)??;

    let mut network_index = 0;
    let payload = loop {
        match read_control(&mut read).await? {
            Reply::Result { identity, bytes } if identity == request.identity => {
                check_len(bytes, request.operation.result_limit()).map_err(|_| Fault::Protocol)?;
                let payload = read_frame(&mut read, bytes).await.map_err(|_| Fault::Protocol)?;
                if payload.len() != bytes {
                    return Err(Fault::Protocol);
                }
                break payload;
            }
            Reply::Network {
                identity,
                index,
                operation,
                url,
            } if identity == request.identity => {
                if !request.network || !operation.allowed(request.host_api_minor)
                    || index != network_index || index >= limits().network_requests
                {
                    return Err(Fault::Protocol);
                }
                let network = network.ok_or(Fault::PermissionDenied)?;
                network_index += 1;
                let result = match operation {
                    NetworkOperation::Get => network.get(&url).await,
                    NetworkOperation::Redirect => network.redirect(&url).await,
                };
                let (body, fault) = match result {
                    Ok(body) => (body, None),
                    Err(Fault::PermissionDenied) => return Err(Fault::PermissionDenied),
                    Err(fault) => (Vec::new(), Some(fault)),
                };
                let control = NetworkReply {
                    identity,
                    index,
                    bytes: body.len(),
                    fault,
                };
                write_frame(&mut write, &encode_control(&control)?).await?;
                if !body.is_empty() {
                    write_frame(&mut write, &body).await?;
                }
            }
            Reply::Failed { identity, fault } if identity == request.identity => return Err(fault),
            _ => return Err(Fault::Protocol),
        }
    };
    drop(write);
    let mut extra = [0; 1];
    if read.read(&mut extra).await.map_err(|_| Fault::Execution)? != 0 {
        return Err(Fault::Protocol);
    }
    if !child.wait().await.map_err(|_| Fault::Execution)?.success() {
        return Err(Fault::Execution);
    }
    let result: Value = serde_json::from_slice(&payload).map_err(|_| Fault::InvalidResult)?;
    if matches!(request.operation, Operation::LyricsFetch)
        && result.get("content").and_then(Value::as_str)
            .is_some_and(|content| content.len() > limits().lyrics_bytes)
    {
        return Err(Fault::ResourceLimit);
    }
    Ok(result)
}

async fn write_frame(write: &mut ChildStdin, bytes: &[u8]) -> Result<(), Fault> {
    let size = u32::try_from(bytes.len()).map_err(|_| Fault::ResourceLimit)?;
    write.write_u32(size).await.map_err(|_| Fault::Execution)?;
    write.write_all(bytes).await.map_err(|_| Fault::Execution)
}

async fn read_frame(read: &mut (impl AsyncRead + Unpin), max: usize) -> Result<Vec<u8>, Fault> {
    let size = read.read_u32().await.map_err(|_| Fault::Execution)? as usize;
    check_len(size, max).map_err(|_| Fault::Protocol)?;
    let mut bytes = vec![0; size];
    read.read_exact(&mut bytes)
        .await
        .map_err(|_| Fault::Execution)?;
    Ok(bytes)
}

async fn read_control(read: &mut (impl AsyncRead + Unpin)) -> Result<Reply, Fault> {
    decode_control(&read_frame(read, limits().control_bytes).await?)
}

#[cfg(test)]
pub(crate) mod test_process {
    #[cfg(target_os = "windows")]
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};

    pub(crate) struct ObservedProcess {
        #[cfg(target_os = "macos")]
        pid: u32,
        #[cfg(target_os = "windows")]
        handle: OwnedHandle,
    }

    impl ObservedProcess {
        pub(crate) fn open(pid: u32) -> Self {
            #[cfg(target_os = "macos")]
            return Self { pid };
            #[cfg(target_os = "windows")]
            {
                use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE};
                let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
                assert!(!handle.is_null(), "could not inspect worker {pid}: {}", std::io::Error::last_os_error());
                Self { handle: unsafe { OwnedHandle::from_raw_handle(handle) } }
            }
        }

        pub(crate) fn running(&self) -> bool {
            #[cfg(target_os = "macos")]
            {
                if unsafe { libc::kill(self.pid as libc::pid_t, 0) } == 0 {
                    return true;
                }
                assert_eq!(std::io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH));
                false
            }
            #[cfg(target_os = "windows")]
            {
                use windows_sys::Win32::{
                    Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT},
                    System::Threading::WaitForSingleObject,
                };
                match unsafe { WaitForSingleObject(self.handle.as_raw_handle(), 0) } {
                    WAIT_OBJECT_0 => false,
                    WAIT_TIMEOUT => true,
                    status => panic!("unexpected process wait status: {status}"),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{test_process::ObservedProcess, *};
    use serde_json::json;

    fn invocation(package: &str) -> Invocation {
        Invocation {
            package_id: package.into(),
            package_epoch: 1,
            host_api_minor: 0,
            script: Arc::new(br#"({
                activate: () => true,
                "lyrics.search": () => [],
                "lyrics.fetch": () => null
            })"#.to_vec()),
            sources: Sources { lyrics: true, audio: false },
            operation: Operation::LyricsSearch,
            input: Value::Null,
            settings: json!({}),
            network: None,
        }
    }

    #[tokio::test]
    async fn malformed_control_lengths_are_protocol_faults_before_reading_the_body() {
        for size in [0, limits().control_bytes as u32 + 1, u32::MAX] {
            let (mut sender, mut receiver) = tokio::io::duplex(4);
            sender.write_u32(size).await.unwrap();
            let result = timeout(Duration::from_secs(1), read_control(&mut receiver)).await.unwrap();
            assert!(matches!(result, Err(Fault::Protocol)));
        }
    }

    async fn start_at_gate(pool: &WorkerPool, package: &str) -> (WorkerCall, oneshot::Sender<()>, ObservedProcess) {
        let (spawned, release) = pool.gate_next_spawn();
        let call = pool.start(invocation(package)).unwrap();
        let pid = timeout(Duration::from_secs(3), spawned).await.unwrap().unwrap();
        let process = ObservedProcess::open(pid);
        assert!(process.running());
        (call, release, process)
    }

    #[tokio::test]
    #[ignore = "requires NANOMUSIC_WORKER_TEST_EXE pointing to the built desktop binary"]
    async fn saturated_real_workers_release_only_the_revoked_package() {
        let executable = std::env::var_os("NANOMUSIC_WORKER_TEST_EXE")
            .expect("path to the built NanoMusic executable");
        let pool = WorkerPool::with_executable(executable.into());
        let mut active = Vec::new();
        for index in 0..limits().workers {
            let package = format!("com.example.worker{index}");
            let (call, release, process) = start_at_gate(&pool, &package).await;
            active.push((package, call, release, process));
        }
        let replacement = "com.example.replacement";
        assert_eq!(pool.start(invocation(&active[0].0)).err(), Some(Fault::Busy));
        assert_eq!(pool.start(invocation(replacement)).err(), Some(Fault::Busy));

        let (package, call, gate, process) = active.remove(0);
        pool.stop(&package).await.unwrap();
        assert_eq!(call.wait().await, Err(Fault::Cancelled));
        drop(gate);
        assert!(!pool.busy(&package));
        assert!(!process.running());
        assert!(active.iter().all(|(id, _, _, child)| pool.busy(id) && child.running()));

        let (call, release, process) = start_at_gate(&pool, replacement).await;
        active.push((replacement.into(), call, release, process));
        assert_eq!(pool.start(invocation(&package)).err(), Some(Fault::Busy));
        for (package, call, release, process) in active {
            release.send(()).unwrap();
            assert_eq!(call.wait().await, Ok(json!([])));
            assert!(!pool.busy(&package));
            assert!(!process.running());
        }
    }
}
