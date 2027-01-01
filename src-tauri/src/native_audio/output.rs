use super::dsp::{Chain, Mixer};
use cpal::traits::{DeviceTrait, StreamTrait};
use crossbeam_queue::ArrayQueue;
use rustfft::{num_complex::Complex32, Fft, FftPlanner};
use serde::Serialize;
use std::{
    sync::{
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering::*},
        Arc,
    },
    time::Instant,
};

pub(super) struct BufferedFrame {
    pub raw: [f32; 2],
    #[cfg(nm_audio_extensions)]
    pub processed: Option<[f32; 2]>,
}

pub(super) struct Shared {
    pub fifo: ArrayQueue<BufferedFrame>,
    pub position: AtomicU64,
    pub running: AtomicBool,
    pub eof: AtomicBool,
    pub fault: AtomicBool,
    pub volume: AtomicU32,
    pub post: AtomicBool,
    pub latency: AtomicU32,
    pub underruns: AtomicU32,
    pub busy: AtomicBool,
    changes: ArrayQueue<Chain>,
    reset: AtomicBool,
    history: [AtomicU32; 2048],
    cursor: AtomicU32,
}

impl Shared {
    pub fn new(rate: u32) -> Self {
        Self {
            fifo: ArrayQueue::new(rate as usize / 10),
            position: 0.into(),
            running: false.into(),
            eof: false.into(),
            fault: false.into(),
            volume: 0.into(),
            post: false.into(),
            latency: 0.into(),
            underruns: 0.into(),
            busy: false.into(),
            changes: ArrayQueue::new(1),
            reset: false.into(),
            history: std::array::from_fn(|_| 0.into()),
            cursor: 0.into(),
        }
    }
    pub fn set_chain(&self, chain: Chain, reset: bool) {
        self.changes.force_push(chain);
        if reset {
            self.reset.store(true, Release);
        }
    }
    pub fn freeze(&self) {
        self.running.store(false, SeqCst);
        while self.busy.load(SeqCst) {
            std::thread::yield_now();
        }
        for x in &self.history {
            x.store(0, Relaxed);
        }
    }
}

pub(super) fn stream<T: cpal::SizedSample + cpal::FromSample<f32>>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    shared: Arc<Shared>,
) -> Result<cpal::Stream, String> {
    let rate = config.sample_rate.0;
    let channels = config.channels as usize;
    let mut mixer = Mixer::default();
    let error = shared.clone();
    let mut previous = Instant::now();
    let mut level = 0f32;
    let stream = device
        .build_output_stream(
            config,
            move |out: &mut [T], info| {
                // No IPC, locks, file access, dynamic buffers or FFT on the device thread.
                let now = Instant::now();
                if now.duration_since(previous).as_secs() >= 2 {
                    shared.fault.store(true, Release);
                }
                previous = now;
                shared.busy.store(true, SeqCst);
                if !shared.running.load(SeqCst) || shared.fault.load(Acquire) {
                    level = 0.;
                    out.fill(T::from_sample(0.));
                    shared.busy.store(false, SeqCst);
                    return;
                }
                let ts = info.timestamp();
                if let Some(latency) = ts.playback.duration_since(&ts.callback) {
                    shared
                        .latency
                        .store(latency.as_millis().min(500) as u32, Relaxed);
                }
                let reset = shared.reset.swap(false, Acquire);
                if reset || mixer.ready() {
                    if let Some(chain) = shared.changes.pop() {
                        mixer.replace(chain, rate, reset);
                    }
                }
                let target = f32::from_bits(shared.volume.load(Acquire));
                let post = shared.post.load(Acquire);
                let mut cursor = shared.cursor.load(Relaxed);
                let mut consumed = 0;
                let mut empty = false;
                for frame in out.chunks_exact_mut(channels) {
                    let Some(input) = shared.fifo.pop() else {
                        frame.fill(T::from_sample(0.));
                        empty = true;
                        continue;
                    };
                    consumed += 1;
                    level = if target == 0. {
                        0.
                    } else {
                        level + (target - level).clamp(-200. / rate as f32, 200. / rate as f32)
                    };
                    let raw = input.raw.map(|x| x * level);
                    #[cfg(nm_audio_extensions)]
                    let signal = input
                        .processed
                        .map_or(raw, |pair| pair.map(|x| x.clamp(-1., 1.) * level));
                    #[cfg(not(nm_audio_extensions))]
                    let signal = raw;
                    let mut sound = mixer.sample(signal);
                    if target == 0. {
                        sound = [0.; 2];
                    }
                    let tap = if post { sound } else { raw };
                    shared.history[cursor as usize % 2048]
                        .store(((tap[0] + tap[1]) * 0.5).to_bits(), Relaxed);
                    cursor = cursor.wrapping_add(1);
                    for (sample, x) in frame.iter_mut().zip(sound) {
                        *sample = T::from_sample(x.clamp(-1., 1.));
                    }
                }
                if empty && !shared.eof.load(Acquire) {
                    shared.underruns.fetch_add(1, Relaxed);
                }
                shared.cursor.store(cursor, Release);
                shared.position.fetch_add(consumed, Release);
                shared.busy.store(false, SeqCst);
            },
            move |_| {
                error.fault.store(true, Release);
            },
            None,
        )
        .map_err(|_| "device-open")?;
    stream.play().map_err(|_| "device-play")?;
    Ok(stream)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Analysis {
    frequency: Vec<u8>,
    time_domain: Vec<u8>,
    rms: f32,
}
pub(super) struct Analyzer {
    fft: Arc<dyn Fft<f32>>,
    buffer: Vec<Complex32>,
    scratch: Vec<Complex32>,
}
impl Analyzer {
    pub fn new() -> Self {
        let fft = FftPlanner::<f32>::new().plan_fft_forward(2048);
        let scratch = vec![Complex32::default(); fft.get_inplace_scratch_len()];
        Self {
            fft,
            buffer: vec![Complex32::default(); 2048],
            scratch,
        }
    }
    pub fn read(&mut self, state: &Shared) -> Analysis {
        let mut sum = 0.;
        let mut time_domain = Vec::with_capacity(1024);
        let start = state.cursor.load(Acquire) as usize;
        for (i, x) in self.buffer.iter_mut().enumerate() {
            let sample = f32::from_bits(state.history[(start + i) % 2048].load(Relaxed));
            sum += sample * sample;
            if i % 2 == 0 {
                time_domain.push((128. + sample * 128.) as u8);
            }
            *x = Complex32::new(
                sample * (0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / 2048.).cos()),
                0.,
            );
        }
        self.fft
            .process_with_scratch(&mut self.buffer, &mut self.scratch);
        let frequency = self.buffer[..1024]
            .iter()
            .map(|x| {
                let db = 20. * (x.norm() / 2048.).max(1e-6).log10();
                ((db + 100.) * 255. / 70.) as u8
            })
            .collect();
        Analysis {
            frequency,
            time_domain,
            rms: (sum / 2048.).sqrt(),
        }
    }
}
