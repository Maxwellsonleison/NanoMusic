use crate::{guest::Guest, Package, Result, Role, BLOCK, INPUT, LOOKAHEAD, MAX_MODULE, OUTPUT};
use std::{
    io::{Read, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc::{self, Receiver, SyncSender},
    },
    thread,
    time::Duration,
};

const ARG: &str = "--nanomusic-audio-wasm-v1";
static STREAM: AtomicU64 = AtomicU64::new(1);
const READY: u8 = 0x47;
const HEADER: usize = 64;
const DEADLINE: Duration = Duration::from_millis(16);
struct Packet {
    header: [u8; HEADER],
    body: [u8; INPUT],
}
fn transfer(_: std::io::Error) -> &'static str {
    "worker-exit"
}

// No module path, media path or host handles are passed to guest code.
pub fn run_worker() -> Option<i32> {
    if std::env::args_os().nth(1)?.as_os_str() != ARG {
        return None;
    }
    Some(if serve().is_ok() { 0 } else { 1 })
}
fn serve() -> Result<()> {
    let mut input = std::io::stdin().lock();
    let mut output = std::io::stdout().lock();
    let mut prefix = [0; 5];
    input.read_exact(&mut prefix).map_err(transfer)?;
    // The parent sends the prefix only after assigning the job. Confirm
    // worker-only restrictions before accepting any module bytes.
    #[cfg(windows)]
    if crate::isolation::lock_down().is_err() {
        output
            .write_all(&[0])
            .and_then(|_| output.flush())
            .map_err(transfer)?;
        return Err("worker-isolation");
    }
    output
        .write_all(&[READY])
        .and_then(|_| output.flush())
        .map_err(transfer)?;
    let role = match prefix[0] {
        1 => Role::Processor,
        2 => Role::Backend,
        _ => return Err("role"),
    };
    let size = u32::from_le_bytes(prefix[1..].try_into().unwrap()) as usize;
    if size > MAX_MODULE {
        return Err("module-size");
    }
    let mut wasm = vec![0; size];
    input.read_exact(&mut wasm).map_err(transfer)?;
    let mut guest = Guest::load(&wasm, role)?;
    output
        .write_all(&[READY])
        .and_then(|_| output.flush())
        .map_err(transfer)?;
    let mut header = [0; HEADER];
    let mut data = [0; INPUT];
    let mut reply = [0; OUTPUT];
    while input.read_exact(&mut header).is_ok() {
        let [_, _, pos, op, count, rate, len, value] = std::array::from_fn(|i| {
            u64::from_le_bytes(header[i * 8..i * 8 + 8].try_into().unwrap())
        });
        if len > INPUT as u64 || count == 0 || rate > 192000 {
            return Err("packet-size");
        }
        let bytes = match (role, op) {
            (Role::Backend, 1) if count == len => 16,
            (Role::Backend, 3) if count <= BLOCK as u64 => count as usize * 8,
            (Role::Backend, 4..=7) if count == 1 && len == 0 => 0,
            (Role::Processor, 2) if count <= (BLOCK + LOOKAHEAD) as u64 && len >= count * 8 => {
                count as usize * 8
            }
            _ => return Err("packet-format"),
        };
        input
            .read_exact(&mut data[..len as usize])
            .map_err(transfer)?;
        let result = guest.execute(
            op as i32,
            count as i32,
            rate as i32,
            pos as i64,
            f32::from_bits(value as u32),
            &data[..len as usize],
            &mut reply[..bytes],
        );
        let code = match result {
            Ok(()) => 0,
            Err("wrong-count") => 1,
            Err(_) => 2,
        };
        output
            .write_all(&header)
            .and_then(|_| output.write_all(&[code]))
            .map_err(transfer)?;
        if code == 0 {
            output.write_all(&reply[..bytes]).map_err(transfer)?;
        }
        output.flush().map_err(transfer)?;
        if code != 0 {
            return Ok(());
        }
    }
    Ok(())
}

struct Job {
    packet: Box<Packet>,
    len: usize,
    reply: usize,
}
type Response = Result<Box<Packet>>;

pub struct Worker {
    #[cfg(windows)]
    _job: std::os::windows::io::OwnedHandle,
    child: Child,
    tx: Option<SyncSender<Job>>,
    rx: Receiver<Response>,
    task: Option<thread::JoinHandle<()>>,
    packet: Option<Box<Packet>>,
    stream: u64,
    seq: u64,
}
impl Worker {
    pub fn start(exe: &Path, package: &Package) -> Result<Self> {
        let mut cmd = Command::new(exe);
        cmd.arg(ARG)
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let mut child = cmd.spawn().map_err(|_| "worker-start")?;
        #[cfg(windows)]
        let job = match crate::isolation::contain(&child) {
            Ok(job) => job,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
        };
        let mut writer = child.stdin.take().unwrap();
        let mut reader = child.stdout.take().unwrap();
        let role = if package.info.manifest.role == Role::Processor {
            1
        } else {
            2
        };
        let module = package.module.clone();
        let (tx, commands) = mpsc::sync_channel::<Job>(1);
        let (results, rx) = mpsc::sync_channel(1);
        let task = thread::Builder::new()
            .name("audio-guest-io".into())
            .spawn(move || {
                let run = || -> Result<()> {
                    writer
                        .write_all(&[role])
                        .and_then(|_| writer.write_all(&(module.len() as u32).to_le_bytes()))
                        .and_then(|_| writer.flush())
                        .map_err(transfer)?;
                    let mut ready = [0];
                    reader.read_exact(&mut ready).map_err(transfer)?;
                    if ready[0] != READY {
                        return Err("worker-isolation");
                    }
                    writer
                        .write_all(&module)
                        .and_then(|_| writer.flush())
                        .map_err(transfer)?;
                    reader.read_exact(&mut ready).map_err(transfer)?;
                    if ready[0] != READY {
                        return Err("worker-init");
                    }
                    results
                        .send(Ok(Box::new(Packet {
                            header: [0; HEADER],
                            body: [0; INPUT],
                        })))
                        .map_err(|_| "shutdown")?;
                    for Job {
                        mut packet,
                        len,
                        reply,
                    } in commands
                    {
                        writer
                            .write_all(&packet.header)
                            .and_then(|_| writer.write_all(&packet.body[..len]))
                            .and_then(|_| writer.flush())
                            .map_err(transfer)?;
                        let mut header = [0; HEADER];
                        let mut status = [0];
                        reader
                            .read_exact(&mut header)
                            .and_then(|_| reader.read_exact(&mut status))
                            .map_err(transfer)?;
                        validate_header(&packet.header, &header)?;
                        match status[0] {
                            0 => {}
                            1 => return Err("wrong-count"),
                            _ => return Err("guest-trap"),
                        }
                        reader
                            .read_exact(&mut packet.body[..reply])
                            .map_err(transfer)?;
                        results.send(Ok(packet)).map_err(|_| "shutdown")?;
                    }
                    Ok(())
                };
                if let Err(error) = run() {
                    let _ = results.try_send(Err(error));
                }
            });
        let task = match task {
            Ok(t) => t,
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("worker-thread");
            }
        };
        let mut worker = Self {
            #[cfg(windows)]
            _job: job,
            child,
            tx: Some(tx),
            rx,
            task: Some(task),
            packet: None,
            stream: STREAM.fetch_add(1, Ordering::Relaxed),
            seq: 0,
        };
        worker.packet = Some(
            worker
                .rx
                .recv_timeout(Duration::from_secs(3))
                .map_err(|_| "worker-init")?
                .map_err(|e| {
                    if e == "worker-isolation" {
                        e
                    } else {
                        "invalid-module"
                    }
                })?,
        );
        Ok(worker)
    }

    pub(crate) fn call(
        &mut self,
        op: u64,
        count: usize,
        rate: u32,
        pos: u64,
        value: f32,
        input: &[u8],
        reply: usize,
    ) -> Result<&[u8]> {
        if input.len() > INPUT || reply > OUTPUT {
            return Err("packet-size");
        }
        let mut packet = self.packet.take().ok_or("revoked")?;
        self.seq += 1;
        for (part, number) in packet.header.chunks_exact_mut(8).zip([
            self.stream,
            self.seq,
            pos,
            op,
            count as u64,
            rate as u64,
            input.len() as u64,
            value.to_bits() as u64,
        ]) {
            part.copy_from_slice(&number.to_le_bytes());
        }
        packet.body[..input.len()].copy_from_slice(input);
        self.tx
            .as_ref()
            .ok_or("revoked")?
            .try_send(Job {
                packet,
                len: input.len(),
                reply,
            })
            .map_err(|_| "worker-exit")?;
        let packet = receive(&self.rx)?;
        self.packet = Some(packet);
        Ok(&self.packet.as_ref().unwrap().body[..reply])
    }
}
fn validate_header(sent: &[u8; HEADER], received: &[u8; HEADER]) -> Result<()> {
    if sent != received {
        return Err("stale-block");
    }
    Ok(())
}
fn receive(rx: &Receiver<Response>) -> Response {
    rx.recv_timeout(DEADLINE).map_err(|e| match e {
        mpsc::RecvTimeoutError::Timeout => "worker-timeout",
        _ => "worker-exit",
    })?
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.tx.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(task) = self.task.take() {
            let _ = task.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_old_generation_sequence_position_and_format() {
        let current = [0; HEADER];
        for i in 0..HEADER {
            let mut stale = current;
            stale[i] = 1;
            assert_eq!(validate_header(&current, &stale), Err("stale-block"));
        }
    }
    #[test]
    fn missed_deadline_and_disconnected_worker_are_distinct() {
        let (tx, rx) = mpsc::sync_channel(1);
        assert_eq!(receive(&rx).err(), Some("worker-timeout"));
        drop(tx);
        assert_eq!(receive(&rx).err(), Some("worker-exit"));
    }
}
