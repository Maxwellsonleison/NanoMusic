use std::{collections::VecDeque, f64::consts::PI, fs::File, io::ErrorKind};
use symphonia::core::{
    audio::{Channels, SampleBuffer},
    codecs::Decoder,
    errors::Error,
    formats::{FormatReader, SeekMode, SeekTo},
    io::MediaSourceStream,
    probe::Hint,
    units::TimeBase,
};

const HALF: usize = 16;
type Frame = [f32; 2];

// Only the decoder thread touches files, packet buffers and the resampler.
pub(super) struct Source {
    #[cfg(nm_audio_extensions)]
    pub plugin: Option<nano_audio_runtime::Decoder>,
    reader: Box<dyn FormatReader>,
    decoder: Box<dyn Decoder>,
    track: u32,
    timebase: TimeBase,
    start: u64,
    pub rate: u32,
    pub duration_ms: u64,
    frames: VecDeque<Frame>,
    skip: usize,
    eof: bool,
    phase: u64,
    output: u32,
    kernel: Vec<[f32; HALF * 2]>,
}

impl Source {
    pub fn open(file: File, extension: &str, output: u32) -> Result<Self, String> {
        let stream = MediaSourceStream::new(Box::new(file), Default::default());
        let mut hint = Hint::new();
        hint.with_extension(extension);
        let reader = symphonia::default::get_probe()
            .format(&hint, stream, &Default::default(), &Default::default())
            .map_err(|_| "unsupported-container")?
            .format;
        let track = reader.default_track().ok_or("no-audio")?;
        let params = &track.codec_params;
        let decoder = symphonia::default::get_codecs()
            .make(params, &Default::default())
            .map_err(|_| "unsupported-codec")?;
        let rate = params
            .sample_rate
            .filter(|r| (8000..=192000).contains(r))
            .ok_or("unsupported-rate")?;
        let timebase = params.time_base.unwrap_or(TimeBase::new(1, rate));
        let time = timebase.calc_time(params.n_frames.ok_or("unknown-duration")?);
        let duration_ms = time
            .seconds
            .saturating_mul(1000)
            .saturating_add((time.frac * 1000.).round() as u64);
        if duration_ms == 0 || duration_ms > 604800000 {
            return Err("unsupported-duration".into());
        }
        let mut source = Self {
            #[cfg(nm_audio_extensions)]
            plugin: None,
            track: track.id,
            start: params.start_ts,
            timebase,
            rate,
            duration_ms,
            reader,
            decoder,
            frames: VecDeque::new(),
            skip: 0,
            eof: false,
            phase: 0,
            output,
            kernel: Vec::new(),
        };
        if output != rate {
            // Polyphase windowed sinc. Limit bandwidth when downsampling.
            let cutoff = (output as f64 / rate as f64).min(1.);
            for phase in 0..256 {
                let mut taps = std::array::from_fn(|i| {
                    let x = i as f64 - (HALF - 1) as f64 - phase as f64 / 256.;
                    let sinc = if x == 0. {
                        cutoff
                    } else {
                        (PI * x * cutoff).sin() / (PI * x)
                    };
                    (sinc * (0.5 + 0.5 * (PI * x / HALF as f64).cos())) as f32
                });
                let sum: f32 = taps.iter().sum();
                for tap in &mut taps {
                    *tap /= sum;
                }
                source.kernel.push(taps);
            }
        }
        source.prime()?;
        Ok(source)
    }

    fn prime(&mut self) -> Result<(), String> {
        self.frames.clear();
        self.eof = false;
        self.phase = 0;
        while self.frames.is_empty() && !self.eof {
            self.packet()?;
        }
        if self.frames.is_empty() {
            return Err("empty-source".into());
        }
        if !self.kernel.is_empty() {
            for _ in 1..HALF {
                self.frames.push_front([0.; 2]);
            }
        }
        Ok(())
    }

    pub fn seek(&mut self, ms: u64) -> Result<(), String> {
        #[cfg(nm_audio_extensions)]
        if let Some(decoder) = &mut self.plugin {
            decoder.seek(ms)?;
            return self.prime();
        }
        let ts = self
            .start
            .saturating_add(self.timebase.calc_timestamp((ms as f64 / 1000.).into()));
        let actual = self
            .reader
            .seek(
                SeekMode::Accurate,
                SeekTo::TimeStamp {
                    ts,
                    track_id: self.track,
                },
            )
            .map_err(|_| "seek-unavailable")?
            .actual_ts;
        self.decoder.reset();
        let delta = self.timebase.calc_time(ts.saturating_sub(actual));
        self.skip = ((delta.seconds as f64 + delta.frac) * self.rate as f64).round() as usize;
        self.prime()
    }

    fn packet(&mut self) -> Result<(), String> {
        #[cfg(nm_audio_extensions)]
        if let Some(decoder) = &mut self.plugin {
            let mut samples = [[0.; 2]; nano_audio_runtime::BLOCK];
            let count = decoder.read(&mut samples)?;
            self.eof = count == 0;
            self.frames.extend(&samples[..count]);
            return Ok(());
        }
        let packet = match self.reader.next_packet() {
            Ok(p) => p,
            Err(Error::IoError(e)) if e.kind() == ErrorKind::UnexpectedEof => {
                self.eof = true;
                return Ok(());
            }
            Err(_) => return Err("packet-error".into()),
        };
        if packet.track_id() != self.track {
            return Ok(());
        }
        let data = self.decoder.decode(&packet).map_err(|_| "decode-error")?;
        let spec = *data.spec();
        let mono = spec.channels.count() == 1;
        if spec.rate != self.rate
            || (!mono && spec.channels != (Channels::FRONT_LEFT | Channels::FRONT_RIGHT))
            || data.capacity() > 1048576
        {
            return Err("unsupported-layout".into());
        }
        let mut samples = SampleBuffer::<f32>::new(data.capacity() as u64, spec);
        samples.copy_interleaved_ref(data);
        for frame in samples.samples().chunks_exact(spec.channels.count()) {
            if self.skip > 0 {
                self.skip -= 1;
                continue;
            }
            if !frame.iter().all(|x| x.is_finite()) {
                return Err("invalid-sample".into());
            }
            self.frames
                .push_back([frame[0], frame[if mono { 0 } else { 1 }]]);
        }
        Ok(())
    }

    pub fn next(&mut self) -> Result<Option<Frame>, String> {
        let required = if self.kernel.is_empty() { 1 } else { HALF * 2 };
        while self.frames.len() < required && !self.eof {
            self.packet()?;
        }
        if required == 1 {
            return Ok(self.frames.pop_front());
        }
        if self.frames.len() < HALF {
            return Ok(None);
        }
        let taps = &self.kernel[(self.phase * 256 / self.output as u64) as usize];
        let mut result = [0.; 2];
        for (tap, frame) in taps.iter().zip(&self.frames) {
            result[0] += tap * frame[0];
            result[1] += tap * frame[1];
        }
        self.phase += self.rate as u64;
        while self.phase >= self.output as u64 {
            self.phase -= self.output as u64;
            self.frames.pop_front();
        }
        Ok(Some(result))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    #[test]
    fn decode_seek_and_resample() {
        let path = std::env::temp_dir().join(format!("nm-{}-resample.wav", std::process::id()));
        let mut file = File::create_new(&path).unwrap();
        let mut wav = b"RIFF".to_vec();
        wav.extend(16036u32.to_le_bytes());
        wav.extend(b"WAVEfmt ");
        for v in [16u32, 65537, 8000, 16000, 1048578] {
            wav.extend(v.to_le_bytes());
        }
        wav.extend(b"data");
        wav.extend(16000u32.to_le_bytes());
        for i in 0..8000 {
            wav.extend((if i < 4000 { 8192i16 } else { -8192i16 }).to_le_bytes());
        }
        file.write_all(&wav).unwrap();
        drop(file);
        for rate in [8000, 44100, 48000] {
            let mut src = Source::open(File::open(&path).unwrap(), "wav", rate).unwrap();
            assert_eq!(src.duration_ms, 1000);
            for _ in 0..200 {
                src.next().unwrap();
            }
            assert!((src.next().unwrap().unwrap()[0] - 0.25).abs() < 1e-5);
            src.seek(500).unwrap();
            let mut count = 0;
            while let Some(frame) = src.next().unwrap() {
                if count == 200 {
                    assert!((frame[1] + 0.25).abs() < 1e-5);
                }
                count += 1;
            }
            assert_eq!(count, rate / 2);
            src.seek(0).unwrap();
            assert!(src.next().unwrap().unwrap()[0] > 0.);
        }
        std::fs::remove_file(path).unwrap();
    }
}
