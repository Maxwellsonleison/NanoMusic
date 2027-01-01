mod dsp;
#[cfg(nm_audio_extensions)]
pub(crate) mod extensions;
mod output;
mod source;

use cpal::traits::{DeviceTrait, HostTrait};
use dsp::{Chain, Settings};
use output::{Analysis, Analyzer, Shared};
use serde::{Deserialize, Serialize};
use source::Source;
use std::{
    fs::File,
    sync::{atomic::Ordering::*, mpsc, Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    #[cfg(nm_audio_extensions)]
    Configure {
        backend: Option<String>,
        processors: Vec<String>,
    },
    #[cfg(nm_audio_extensions)]
    Mix {
        amounts: Vec<f32>,
        bypass: bool,
    },
    Prepare {
        path: String,
    },
    Play,
    #[cfg(nm_audio_extensions)]
    ResumeBuiltIn,
    Pause,
    Stop,
    Seek {
        ms: u64,
    },
    Level {
        value: f32,
    },
    Effects {
        settings: Settings,
    },
    Read {
        visual: bool,
    },
    Release,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    #[cfg(nm_audio_extensions)]
    extension_error: Option<String>,
    #[cfg(nm_audio_extensions)]
    extensions: Option<extensions::Status>,
    position_ms: u64,
    duration_ms: u64,
    rate: u32,
    source_rate: u32,
    playing: bool,
    ended: bool,
    failed: bool,
    latency_ms: u32,
    underruns: u32,
    analysis: Option<Analysis>,
}

struct Player {
    #[cfg(nm_audio_extensions)]
    extension_error: Option<String>,
    #[cfg(nm_audio_extensions)]
    grant: Option<File>,
    // Fields drop in declaration order. Retire the decoder before its package lease.
    source: Source,
    #[cfg(nm_audio_extensions)]
    route: Option<extensions::Route>,
    _stream: cpal::Stream,
    shared: Arc<Shared>,
    analyzer: Analyzer,
    chain: Chain,
    rate: u32,
    ended: bool,
}

impl Player {
    fn open(file: File, extension: &str) -> Result<Self, String> {
        let device = cpal::default_host()
            .default_output_device()
            .ok_or("no-device")?;
        let format = device.default_output_config().map_err(|_| "no-format")?;
        let config = format.config();
        let rate = config.sample_rate.0;
        if config.channels != 2 || !(32000..=192000).contains(&rate) {
            return Err("unsupported-device".into());
        }
        #[cfg(nm_audio_extensions)]
        let grant = if extension == "wav" {
            file.try_clone().ok()
        } else {
            None
        };
        let source = Source::open(file, extension, rate)?;
        let shared = Arc::new(Shared::new(rate));
        let stream = match format.sample_format() {
            cpal::SampleFormat::F32 => output::stream::<f32>(&device, &config, shared.clone()),
            cpal::SampleFormat::I16 => output::stream::<i16>(&device, &config, shared.clone()),
            cpal::SampleFormat::I32 => output::stream::<i32>(&device, &config, shared.clone()),
            _ => return Err("unsupported-device".into()),
        }?;
        let mut player = Self {
            #[cfg(nm_audio_extensions)]
            extension_error: None,
            #[cfg(nm_audio_extensions)]
            grant,
            #[cfg(nm_audio_extensions)]
            route: None,
            source,
            _stream: stream,
            shared,
            analyzer: Analyzer::new(),
            chain: Chain::default(),
            rate,
            ended: false,
        };
        player.fill()?;
        Ok(player)
    }

    fn fill(&mut self) -> Result<(), String> {
        let s = &self.shared;
        if s.eof.load(Acquire) {
            return Ok(());
        }
        #[cfg(nm_audio_extensions)]
        if let Some(route) = self
            .route
            .as_mut()
            .filter(|r| !r.plan.processors.is_empty())
        {
            return route.fill(&mut self.source, s);
        }
        for _ in 0..s.fifo.capacity().saturating_sub(s.fifo.len()) {
            if let Some(frame) = self.source.next()? {
                let _ = s.fifo.push(output::BufferedFrame {
                    raw: frame,
                    #[cfg(nm_audio_extensions)]
                    processed: None,
                });
            } else {
                s.eof.store(true, Release);
                break;
            }
        }
        Ok(())
    }

    fn seek(&mut self, ms: u64) -> Result<(), String> {
        let playing = self.shared.running.load(Acquire);
        self.shared.freeze();
        #[cfg(nm_audio_extensions)]
        if let Some(route) = &self.route {
            let plan = route.plan.clone();
            if let Err(reason) = self.activate(Some(plan), ms, playing) {
                self.park_builtin(reason);
            }
            return Ok(());
        }
        self.refill(ms, playing)
            .inspect_err(|_| self.shared.fault.store(true, Release))
    }

    fn refill(&mut self, ms: u64, playing: bool) -> Result<(), String> {
        self.ended = false;
        let pos = ms.min(self.source.duration_ms);
        while self.shared.fifo.pop().is_some() {}
        self.shared
            .eof
            .store(pos == self.source.duration_ms, Release);
        if pos < self.source.duration_ms {
            self.source.seek(pos).and_then(|_| self.fill())?;
        }
        #[cfg(nm_audio_extensions)]
        if let Some(decoder) = self.source.plugin.as_mut() {
            decoder.transport(playing, pos)?;
        }
        self.shared
            .position
            .store(pos * self.rate as u64 / 1000, Release);
        self.shared.set_chain(self.chain, true);
        self.shared.running.store(playing, Release);
        Ok(())
    }

    fn snapshot(&mut self, visual: bool) -> Snapshot {
        let s = &self.shared;
        let playing = s.running.load(Acquire) && !s.fault.load(Acquire);
        let position_ms = if self.ended {
            self.source.duration_ms
        } else {
            (s.position.load(Acquire) * 1000 / self.rate as u64).min(self.source.duration_ms)
        };
        Snapshot {
            #[cfg(nm_audio_extensions)]
            extension_error: self.extension_error.clone(),
            #[cfg(nm_audio_extensions)]
            extensions: self.route.as_ref().map(|r| r.status(s)),
            position_ms,
            duration_ms: self.source.duration_ms,
            source_rate: self.source.rate,
            rate: self.rate,
            playing,
            failed: s.fault.load(Acquire),
            ended: self.ended,
            latency_ms: s.latency.load(Relaxed),
            underruns: s.underruns.load(Relaxed),
            analysis: if visual && playing {
                Some(self.analyzer.read(s))
            } else {
                None
            },
        }
    }

    fn handle(&mut self, req: Request) -> Result<Snapshot, String> {
        let mut visual = false;
        #[cfg(nm_audio_extensions)]
        if matches!(req, Request::ResumeBuiltIn) {
            if self.extension_error.is_none()
                || self.route.is_some()
                || self.shared.fault.load(Acquire)
            {
                return Err("no-recovery".into());
            }
            self.extension_error = None;
            return self.handle(Request::Play);
        }
        match req {
            #[cfg(nm_audio_extensions)]
            Request::Configure {
                backend,
                processors,
            } => self.configure(backend, processors)?,
            #[cfg(nm_audio_extensions)]
            Request::Mix { amounts, bypass } => self.change_mix(amounts, bypass)?,
            Request::Play => {
                #[cfg(nm_audio_extensions)]
                if self.extension_error.is_some() {
                    // A play sent before the fault may still be queued.
                    return Ok(self.snapshot(false));
                }
                if self.shared.fault.load(Acquire) {
                    return Err("device-lost".into());
                }
                if self.ended {
                    self.seek(0)?;
                }
                #[cfg(nm_audio_extensions)]
                if !self.transport(true) || self.extension_error.is_some() {
                    return Ok(self.snapshot(false));
                }
                self.shared.running.store(true, Release);
            }
            Request::Pause | Request::Stop => {
                self.shared.freeze();
                self.shared.set_chain(self.chain, true);
                if matches!(req, Request::Stop) {
                    #[cfg(nm_audio_extensions)]
                    {
                        self.source.plugin = None;
                        self.route = None;
                        self.extension_error = None;
                    }
                    self.seek(0)?;
                }
                #[cfg(nm_audio_extensions)]
                if matches!(req, Request::Pause) {
                    self.transport(false);
                }
            }
            Request::Seek { ms } => self.seek(ms)?,
            Request::Effects { settings } => {
                let chain = settings.build(self.rate)?;
                if chain != self.chain {
                    self.chain = chain;
                    self.shared
                        .set_chain(self.chain, !self.shared.running.load(Acquire));
                }
                self.shared.post.store(settings.post, Release);
            }
            Request::Level { value } => {
                if !(0.0..=1.0).contains(&value) {
                    return Err("invalid-level".into());
                }
                self.shared.volume.store(value.to_bits(), Release);
                if value == 0. {
                    self.shared.set_chain(self.chain, true);
                }
            }
            Request::Read { visual: want } => visual = want,
            _ => return Err("invalid-request".into()),
        }
        Ok(self.snapshot(visual))
    }
}

type Reply = Result<Snapshot, String>;
type Message = (Request, mpsc::Sender<Reply>);
struct Session {
    id: String,
    tx: mpsc::Sender<Message>,
    thread: thread::JoinHandle<()>,
}
static SESSION: Mutex<Option<Session>> = Mutex::new(None);

impl Session {
    fn close(self) -> Result<(), String> {
        drop(self.tx);
        self.thread.join().map_err(|_| "release-failed".to_string())
    }
}

fn serve(mut player: Player, rx: mpsc::Receiver<Message>, window: WebviewWindow, id: String) {
    let mut fault = false;
    let mut last = Instant::now();
    let mut previous = 0;
    let mut progress = Instant::now();
    loop {
        let s = &player.shared;
        if s.running.load(Acquire) {
            if let Err(_error) = player.fill() {
                #[cfg(nm_audio_extensions)]
                if player.route.is_some() {
                    player.park_builtin(_error);
                    let _ = window.emit("nanomusic://native-audio-state", &id);
                    continue;
                }
                player.shared.fault.store(true, Release);
            }
            let s = &player.shared;
            let frame = s.position.load(Acquire);
            if frame != previous {
                progress = Instant::now();
                previous = frame;
            }
            if !s.fault.load(Acquire)
                && s.eof.load(Acquire)
                && s.fifo.is_empty()
                && !s.busy.load(SeqCst)
            {
                s.freeze();
                player.ended = true;
                let _ = window.emit("nanomusic://native-audio-state", &id);
            } else if progress.elapsed() > Duration::from_secs(2) {
                s.fault.store(true, Release);
            }
        } else {
            progress = Instant::now();
        }
        if !fault && player.shared.fault.load(Acquire) {
            player.shared.freeze();
            #[cfg(nm_audio_extensions)]
            {
                player.source.plugin = None;
                player.route = None;
                while player.shared.fifo.pop().is_some() {}
            }
            fault = true;
            let _ = window.emit("nanomusic://native-audio-state", &id);
        }
        // An abandoned renderer must not leave an orphaned output stream.
        if last.elapsed() > Duration::from_secs(30) {
            player.shared.freeze();
            break;
        }
        let wait = if player.shared.running.load(Acquire) {
            5
        } else {
            250
        };
        match rx.recv_timeout(Duration::from_millis(wait)) {
            Ok((request, reply)) => {
                last = Instant::now();
                let _ = reply.send(player.handle(request));
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
    }
    player.shared.freeze();
}

fn dispatch(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    request: Request,
) -> Result<Option<Snapshot>, String> {
    let mut guard = SESSION.lock().map_err(|_| "native-busy")?;
    if guard.as_ref().is_some_and(|s| s.thread.is_finished()) {
        if let Some(session) = guard.take() {
            session.close()?;
        }
    }
    if let Request::Prepare { path } = request {
        if guard.is_some() {
            return Err("native-busy".into());
        }
        let canonical = std::fs::canonicalize(&path).map_err(|_| "unavailable")?;
        if !canonical.is_file() || !app.asset_protocol_scope().is_allowed(&canonical) {
            return Err("outside-media-scope".into());
        }
        let extension = canonical
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !matches!(extension.as_str(), "mp3" | "wav" | "flac" | "m4a" | "ogg") {
            return Err("unsupported-container".into());
        }
        let file = File::open(canonical).map_err(|_| "unavailable")?;
        let (tx, rx) = mpsc::channel();
        let (ready, init) = mpsc::channel();
        let token = id.clone();
        let thread = thread::Builder::new()
            .name("nano-audio".into())
            .spawn(move || match Player::open(file, &extension) {
                Ok(mut player) => {
                    if ready.send(Ok(player.snapshot(false))).is_ok() {
                        serve(player, rx, window, token);
                    }
                }
                Err(err) => {
                    let _ = ready.send(Err(err));
                }
            })
            .map_err(|_| "native-worker")?;
        let session = Session { id, tx, thread };
        let result = init
            .recv_timeout(Duration::from_secs(8))
            .map_err(|_| "native-timeout")??;
        *guard = Some(session);
        return Ok(Some(result));
    }
    if matches!(request, Request::Release) {
        if let Some(current) = guard.as_ref() {
            if current.id != id {
                return Err("stale-session".into());
            }
        }
        if let Some(session) = guard.take() {
            session.close()?;
        }
        return Ok(None);
    }
    let current = guard
        .as_ref()
        .filter(|s| s.id == id)
        .ok_or("stale-session")?;
    let (tx, rx) = mpsc::channel();
    current
        .tx
        .send((request, tx))
        .map_err(|_| "native-closed")?;
    rx.recv_timeout(Duration::from_secs(if cfg!(nm_audio_extensions) {
        18
    } else {
        5
    }))
    .map_err(|_| "native-timeout")?
    .map(Some)
}

pub fn shutdown() {
    if let Ok(mut slot) = SESSION.lock() {
        if let Some(session) = slot.take() {
            let _ = session.close();
        }
    }
}

#[tauri::command]
pub async fn native_audio(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    request: Request,
) -> Result<Option<Snapshot>, String> {
    if window.label() != "main" || id.is_empty() || id.len() > 64 {
        return Err("main-player-only".into());
    }
    tauri::async_runtime::spawn_blocking(move || dispatch(app, window, id, request))
        .await
        .map_err(|_| "native-worker".to_string())?
}
