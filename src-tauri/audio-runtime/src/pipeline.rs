use crate::{Package, Result, Role, Worker, BLOCK, INPUT, LOOKAHEAD, OUTPUT};
use serde::Serialize;
use std::sync::Arc;
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
    time::Instant,
};

type Frame = [f32; 2];
fn frames(bytes: &[u8]) -> impl Iterator<Item = Frame> + '_ {
    bytes.chunks_exact(8).map(|pair| {
        std::array::from_fn(|i| f32::from_le_bytes(pair[i * 4..i * 4 + 4].try_into().unwrap()))
    })
}
fn checked(bytes: &[u8]) -> Result<()> {
    if frames(bytes)
        .flatten()
        .all(|x| x.is_finite() && x.abs() <= 8.)
    {
        Ok(())
    } else {
        Err("invalid-pcm")
    }
}

#[derive(Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    pub buckets: [u64; 6],
    pub blocks: u64,
    pub total_us: u64,
    pub worst_us: u64,
    pub late: u64,
    pub rejected: u64,
    pub bypasses: u64,
    pub lookahead: usize,
    pub faults: Vec<(String, &'static str)>,
}

pub struct Node {
    package: Arc<Package>,
    overruns: u8,
    worker: Option<Worker>,
    amount: f32,
    target: f32,
    last: [f32; 2],
    fade: u32,
}

impl Node {
    pub fn disabled(package: Arc<Package>) -> Self {
        Self {
            package,
            overruns: 0,
            worker: None,
            amount: 0.,
            target: 0.,
            last: [0.; 2],
            fade: 0,
        }
    }
    pub fn new(exe: &Path, package: Arc<Package>, rate: u32, amount: f32) -> Result<Self> {
        let m = &package.info.manifest;
        if m.role != Role::Processor || !m.rates.contains(&rate) || !(0.0..=1.0).contains(&amount) {
            return Err("incompatible-dsp");
        }
        let worker = Worker::start(exe, &package)?;
        Ok(Self {
            package,
            overruns: 0,
            worker: Some(worker),
            amount: 0.,
            target: amount,
            last: [0.; 2],
            fade: 0,
        })
    }
}

pub struct Chain {
    nodes: Vec<Node>,
    rate: u32,
    pub metrics: Metrics,
    input: Box<[u8; OUTPUT]>,
    bypass: bool,
}

impl Chain {
    pub fn new(nodes: Vec<Node>, rate: u32) -> Result<Self> {
        let lookahead = nodes
            .iter()
            .map(|n| n.package.info.manifest.lookahead as usize)
            .sum();
        if nodes.len() > 3
            || lookahead > LOOKAHEAD
            || !matches!(rate, 44100 | 48000 | 96000)
            || nodes.iter().any(|n| {
                n.package.info.manifest.role != Role::Processor
                    || !n.package.info.manifest.rates.contains(&rate)
            })
        {
            return Err("chain-limit");
        }
        Ok(Self {
            nodes,
            rate,
            metrics: Metrics {
                lookahead,
                ..Default::default()
            },
            input: Box::new([0; OUTPUT]),
            bypass: false,
        })
    }
    pub fn set(&mut self, amounts: &[f32], bypass: bool) -> Result<()> {
        if amounts.len() != self.nodes.len() || !amounts.iter().all(|v| (0.0..=1.0).contains(v)) {
            return Err("invalid-mix");
        }
        for (n, v) in self.nodes.iter_mut().zip(amounts) {
            n.target = *v;
        }
        self.bypass = bypass;
        Ok(())
    }

    // The producer supplies actual future samples. No delay or guest tail is
    // inserted in the device FIFO. Each stage consumes its own lookahead only.
    pub fn process(&mut self, block: &mut [Frame], count: usize, pos: u64) -> Result<()> {
        if count == 0 || count > BLOCK || block.len() != count + self.metrics.lookahead {
            return Err("block-size");
        }
        let started = Instant::now();
        let mut size = block.len();
        let ramp = self.rate / 100;
        let per_node = count as u64 * 800_000 / (self.rate as u64 * self.nodes.len().max(1) as u64);
        for node in &mut self.nodes {
            let begin = Instant::now();
            let input_len = size;
            size -= node.package.info.manifest.lookahead as usize;
            let target = if self.bypass { 0. } else { node.target };
            if node.worker.is_some() && (target > 0. || node.amount > 0.) {
                for (dst, x) in self
                    .input
                    .chunks_exact_mut(4)
                    .zip(block[..input_len].iter().flatten())
                {
                    dst.copy_from_slice(&x.to_le_bytes());
                }
                let result = node
                    .worker
                    .as_mut()
                    .unwrap()
                    .call(
                        2,
                        size,
                        self.rate,
                        pos,
                        target,
                        &self.input[..input_len * 8],
                        size * 8,
                    )
                    .and_then(|bytes| checked(bytes).map(|_| bytes));
                node.overruns = if count >= 256 && begin.elapsed().as_micros() as u64 > per_node {
                    node.overruns + 1
                } else {
                    0
                };
                match result.and_then(|bytes| {
                    if node.overruns >= 4 {
                        Err("over-budget")
                    } else {
                        Ok(bytes)
                    }
                }) {
                    Ok(bytes) => {
                        let mut mix = node.amount;
                        for (i, (dry, wet)) in
                            block[..size].iter_mut().zip(frames(bytes)).enumerate()
                        {
                            let step = 1. / ramp as f32;
                            mix += (target - mix).clamp(-step, step);
                            let delta = std::array::from_fn::<_, 2, _>(|c| (wet[c] - dry[c]) * mix);
                            for c in 0..2 {
                                dry[c] += delta[c];
                            }
                            if i + 1 == count {
                                node.last = delta;
                                node.amount = mix;
                            }
                        }
                        continue;
                    }
                    Err(error) => {
                        node.worker.take();
                        node.fade = ramp;
                        self.metrics.rejected += 1;
                        self.metrics.bypasses += 1;
                        self.metrics
                            .faults
                            .push((node.package.info.manifest.id.clone(), error));
                    }
                }
            }
            // Fade out the last valid correction rather than splicing stale PCM.
            if node.fade > 0 {
                for (i, dry) in block[..size].iter_mut().enumerate() {
                    let scale = node.fade.saturating_sub(i as u32) as f32 / ramp as f32;
                    for c in 0..2 {
                        dry[c] += node.last[c] * scale;
                    }
                }
                node.fade = node.fade.saturating_sub(count as u32);
            }
        }
        let us = started.elapsed().as_micros() as u64;
        self.metrics.blocks += 1;
        self.metrics.total_us += us;
        self.metrics.buckets[[250, 500, 1000, 2000, 5000].partition_point(|v| *v < us)] += 1;
        self.metrics.worst_us = self.metrics.worst_us.max(us);
        if us * self.rate as u64 > count as u64 * 1_000_000 {
            self.metrics.late += 1;
        }
        Ok(())
    }
}

// The host retains the only file handle. A guest sees a bounded header and
// contiguous chunks of a single constant-stride stream, never a path or fd.
pub struct Decoder {
    worker: Worker,
    file: File,
    start: u64,
    stride: usize,
    index: u64,
    pub rate: u32,
    pub length: u64,
    input: Box<[u8; INPUT]>,
}

fn read_at(file: &mut File, offset: u64, buf: &mut [u8]) -> Result<()> {
    // try_clone shares a cursor with the parked host decoder on this thread.
    let saved = file.stream_position().map_err(|_| "grant-unavailable")?;
    let read = file
        .seek(SeekFrom::Start(offset))
        .and_then(|_| file.read_exact(buf));
    file.seek(SeekFrom::Start(saved))
        .map_err(|_| "grant-unavailable")?;
    read.map_err(|_| "stream-truncated")
}

impl Decoder {
    pub fn open(exe: &Path, pack: &Package, mut file: File, output: u32) -> Result<Self> {
        let meta = &pack.info.manifest;
        if meta.role != Role::Backend || !meta.rates.contains(&output) {
            return Err("incompatible-backend");
        }
        let mut worker = Worker::start(exe, pack)?;
        let size = file.metadata().map_err(|_| "grant-unavailable")?.len();
        let mut input = Box::new([0; INPUT]);
        let bytes = size.min(INPUT as u64) as usize;
        if bytes == 0 {
            return Err("empty-stream");
        }
        read_at(&mut file, 0, &mut input[..bytes])?;
        let info = worker.call(1, bytes, output, 0, 0., &input[..bytes], 16)?;
        let [rate, offset, stride, count] =
            std::array::from_fn(|i| u32::from_le_bytes(info[i * 4..i * 4 + 4].try_into().unwrap()));
        if !(8000..=192000).contains(&rate)
            || !(1..=16).contains(&stride)
            || count == 0
            || offset as u64 + stride as u64 * count as u64 > size
        {
            return Err("invalid-stream");
        }
        Ok(Self {
            worker,
            file,
            start: offset as u64,
            stride: stride as usize,
            rate,
            length: count as u64,
            index: 0,
            input,
        })
    }
    pub fn seek(&mut self, ms: u64) -> Result<()> {
        let index = ms.checked_mul(self.rate as u64).ok_or("invalid-position")? / 1000;
        if index > self.length {
            return Err("invalid-position");
        }
        self.worker.call(6, 1, self.rate, index, 0., &[], 0)?;
        self.index = index;
        Ok(())
    }
    // The authoritative clock is the host's consumed position, never the
    // decoder's read-ahead cursor. Commands require an explicit one-item ACK.
    pub fn transport(&mut self, playing: bool, ms: u64) -> Result<()> {
        let frame = ms.saturating_mul(self.rate as u64) / 1000;
        self.worker.call(
            if playing { 4 } else { 5 },
            1,
            self.rate,
            frame.min(self.length),
            0.,
            &[],
            0,
        )?;
        Ok(())
    }
    pub fn read(&mut self, output: &mut [Frame]) -> Result<usize> {
        let n = output
            .len()
            .min(BLOCK)
            .min((self.length - self.index) as usize);
        if n == 0 {
            return Ok(0);
        }
        let data = &mut self.input[..n * self.stride];
        read_at(
            &mut self.file,
            self.start + self.index * self.stride as u64,
            data,
        )?;
        let bytes = self
            .worker
            .call(3, n, self.rate, self.index, 0., data, n * 8)?;
        checked(bytes)?;
        for (dst, frame) in output.iter_mut().zip(frames(bytes)) {
            *dst = frame;
        }
        self.index += n as u64;
        Ok(n)
    }
}
impl Drop for Decoder {
    fn drop(&mut self) {
        // Revocation is unconditional, including when the guest is unresponsive.
        let _ = self.worker.call(7, 1, self.rate, 0, 0., &[], 0);
    }
}
