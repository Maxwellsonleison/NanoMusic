use serde::Deserialize;
use std::f64::consts::TAU;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Peaking,
    Lowshelf,
    Highshelf,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
struct Band {
    #[serde(rename = "type")]
    kind: Kind,
    enabled: bool,
    frequency: f64,
    gain: f64,
    q: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    enabled: bool,
    preamp: f64,
    bands: [Band; 10],
    pub post: bool,
}

#[derive(Clone, Copy, Default, PartialEq)]
struct Filter {
    coeff: [f64; 5],
    delay: [[f64; 2]; 2],
}

impl Filter {
    // Normalized RBJ coefficients, identical shelf slope and Q convention to A4.
    fn new(b: Band, rate: f64) -> Self {
        let a = 10_f64.powf(b.gain / 40.);
        let (s, c) = (TAU * b.frequency / rate).sin_cos();
        let k = s / (2. * b.q);
        let h = if matches!(b.kind, Kind::Highshelf) {
            1.
        } else {
            -1.
        };
        let (p, m, t) = (a + 1., a - 1., (2. * a).sqrt() * s);
        let [b0, b1, b2, a0, a1, a2] = if matches!(b.kind, Kind::Peaking) {
            [
                1. + k * a,
                -2. * c,
                1. - k * a,
                1. + k / a,
                -2. * c,
                1. - k / a,
            ]
        } else {
            [
                a * (p + h * m * c + t),
                -2. * a * (h * m + p * c),
                a * (p + h * m * c - t),
                p - h * m * c + t,
                2. * (h * m - p * c),
                p - h * m * c - t,
            ]
        };
        Self {
            coeff: [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0],
            ..Default::default()
        }
    }
    fn apply(&mut self, channel: usize, x: f64) -> f64 {
        let [b0, b1, b2, a1, a2] = self.coeff;
        let z = &mut self.delay[channel];
        let y = b0 * x + z[0];
        z[0] = b1 * x - a1 * y + z[1];
        z[1] = b2 * x - a2 * y;
        y
    }
}

#[derive(Default, Clone, Copy, PartialEq)]
pub(super) struct Chain {
    preamp: f64,
    filters: [Filter; 10],
    count: usize,
}

impl Settings {
    pub(super) fn build(&self, rate: u32) -> Result<Chain, String> {
        let mut chain = Chain::default();
        if !(-24.0..=0.0).contains(&self.preamp) {
            return Err("invalid-preamp".into());
        }
        for b in self.bands {
            if !(20.0..=20000.0).contains(&b.frequency)
                || !(-12.0..=12.0).contains(&b.gain)
                || !(0.1..=12.0).contains(&b.q)
            {
                return Err("invalid-band".into());
            }
            if !self.enabled || !b.enabled {
                continue;
            }
            if b.frequency * 2. >= rate as f64 {
                return Err("incompatible-rate".into());
            }
            if b.gain != 0. {
                chain.filters[chain.count] = Filter::new(b, rate as f64);
                chain.count += 1;
            }
        }
        if self.enabled && (chain.count > 0 || self.preamp != 0.) {
            chain.preamp = 10_f64.powf(self.preamp / 20.);
        }
        Ok(chain)
    }
}

impl Chain {
    fn process(&mut self, mut frame: [f32; 2]) -> [f32; 2] {
        if self.preamp == 0. {
            return frame;
        }
        for (ch, sample) in frame.iter_mut().enumerate() {
            let mut x = *sample as f64 * self.preamp;
            for filter in &mut self.filters[..self.count] {
                x = filter.apply(ch, x);
            }
            *sample = if !x.is_finite() {
                0.
            } else if x.abs() <= 0.9 {
                x as f32
            } else {
                (x.signum() * (0.9 + 0.08 * ((x.abs() - 0.9) / 0.08).tanh())) as f32
            };
        }
        frame
    }
}

// Fixed storage. Consume the newest prepared chain only at a block boundary.
#[derive(Default)]
pub(super) struct Mixer {
    active: Chain,
    previous: Chain,
    left: u32,
    length: u32,
}
impl Mixer {
    pub fn ready(&self) -> bool {
        self.left == 0
    }
    pub fn replace(&mut self, chain: Chain, rate: u32, immediate: bool) {
        self.previous = self.active;
        self.active = chain;
        self.length = rate * 18 / 1000;
        self.left = if immediate { 0 } else { self.length };
    }
    pub fn sample(&mut self, frame: [f32; 2]) -> [f32; 2] {
        let wet = self.active.process(frame);
        if self.left == 0 {
            return wet;
        }
        let old = self.previous.process(frame);
        let mix = self.left as f32 / self.length as f32;
        self.left -= 1;
        std::array::from_fn(|i| wet[i] + mix * (old[i] - wet[i]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn response_stereo_and_limits() {
        for rate in [44100, 48000, 96000] {
            for (kind, hz, gain) in [
                (Kind::Peaking, 1000., 6.),
                (Kind::Peaking, 1000., -9.),
                (Kind::Lowshelf, 100., 8.),
                (Kind::Highshelf, 10000., -8.),
            ] {
                let mut cfg = Settings {
                    enabled: true,
                    preamp: 0.,
                    post: false,
                    bands: [Band {
                        kind,
                        enabled: false,
                        frequency: 1000.,
                        gain,
                        q: 1.4,
                    }; 10],
                };
                cfg.bands[0].enabled = true;
                let mut filter = cfg.build(rate).unwrap();
                let mut sum = 0.;
                for i in 0..rate {
                    let x = (0.05 * (TAU * hz * i as f64 / rate as f64).sin()) as f32;
                    let [l, r] = filter.process([x, -x]);
                    assert!((l + r).abs() < 1e-6);
                    if i >= rate / 2 {
                        sum += (l as f64).powi(2);
                    }
                }
                let db = 10. * (sum * 4. / rate as f64 / 0.05_f64.powi(2)).log10();
                assert!((db - gain).abs() < 0.05, "{db} dB");
                assert!(cfg.build(2000).is_err());
                for b in &mut cfg.bands {
                    b.enabled = true;
                    b.gain = 12.;
                }
                let mut loud = cfg.build(rate).unwrap();
                for i in 0..4096 {
                    let x = (TAU * 1000. * i as f64 / rate as f64).sin() as f32;
                    assert!(loud.process([x, x])[0].abs() <= 0.981);
                }
                cfg.enabled = false;
                assert_eq!(cfg.build(rate).unwrap().process([1., -1.]), [1., -1.]);
            }
        }
    }
}
