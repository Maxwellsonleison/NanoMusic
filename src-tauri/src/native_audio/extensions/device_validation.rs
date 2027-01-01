//! Opt-in smoke test on a real shared output. Never changes the system endpoint.
use super::super::Request;
use super::*;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::{
    fs::{self, File},
    io::Write,
    os::windows::process::CommandExt,
    path::PathBuf,
    process::Command,
    thread::sleep,
    time::{Duration, Instant},
};

struct Fixtures(PathBuf);

impl Drop for Fixtures {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

impl Fixtures {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("nm-endpoint-{}", std::process::id()));
        fs::create_dir(&path).unwrap();
        let fixtures = Self(path);
        let mut wav = File::create_new(fixtures.0.join("silent.wav")).unwrap();
        wav.write_all(b"RIFF").unwrap();
        wav.write_all(&320036u32.to_le_bytes()).unwrap();
        wav.write_all(b"WAVEfmt ").unwrap();
        for v in [16u32, 65537, 8000, 16000, 1048578] {
            wav.write_all(&v.to_le_bytes()).unwrap();
        }
        wav.write_all(b"data").unwrap();
        wav.write_all(&320000u32.to_le_bytes()).unwrap();
        wav.set_len(320044).unwrap();
        fixtures
    }

    fn player(&self) -> Player {
        let file = File::open(self.0.join("silent.wav")).unwrap();
        let mut player = Player::open(file, "wav").unwrap();
        let state = player.handle(Request::Level { value: 0. }).unwrap();
        assert!(!state.playing && !state.failed && state.extensions.is_none());
        player
    }

    fn package(&self, name: &str) -> Module {
        let examples =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../examples/audio-extensions");
        let sdk = std::env::var_os("NM_AUDIO_ACCEPT_SDK").unwrap();
        let run = || {
            let mut cmd = Command::new(&sdk);
            cmd.creation_flags(0x08000000);
            cmd
        };
        let key = self.0.join("publisher.key");
        let path = self.0.join(format!("{name}.nmaudio"));
        assert!(run()
            .arg("keygen")
            .arg(&key)
            .output()
            .unwrap()
            .status
            .success());
        let pack = run()
            .arg("pack")
            .arg(examples.join(format!("{name}.json")))
            .arg(examples.join(format!("{name}.wat")))
            .arg(&key)
            .arg(&path)
            .output()
            .unwrap();
        fs::remove_file(key).unwrap();
        assert!(
            pack.status.success(),
            "{}",
            String::from_utf8_lossy(&pack.stderr)
        );
        Arc::new(Package::parse(&fs::read_to_string(path).unwrap()).unwrap())
    }
}

fn play(player: &mut Player) {
    let state = player.handle(Request::Play).unwrap();
    assert!(state.playing);
    let start = Instant::now();
    while start.elapsed() < Duration::from_millis(400) {
        player.fill().unwrap();
        sleep(Duration::from_millis(5));
    }
    let live = player.snapshot(false);
    assert!(live.playing && !live.failed && live.position_ms > state.position_ms);
    assert_eq!(live.underruns, 0);
    if let Some(route) = live.extensions {
        assert!(route.metrics.blocks > 5 && route.metrics.faults.is_empty());
    }
}

#[test]
#[ignore = "requires shared stereo Windows output, signed examples and a QA worker executable"]
fn output_interruption_and_explicit_reopen() {
    assert!(std::env::var_os("NM_AUDIO_TEST_WORKER").is_some());
    let device = cpal::default_host().default_output_device().unwrap();
    println!("Output: {}", device.name().unwrap());
    let fixtures = Fixtures::new();
    let modules = ["wave", "smooth", "unity"].map(|name| fixtures.package(name));
    for gap in [true, false] {
        for paused in [false, true] {
            let mut player = fixtures.player();
            player
                .activate(
                    Some(Plan {
                        backend: Some(modules[0].clone()),
                        processors: modules[1..].to_vec(),
                        amounts: vec![1.; 2],
                        bypass: false,
                        faults: vec![],
                    }),
                    0,
                    false,
                )
                .unwrap();
            play(&mut player);
            if paused {
                assert!(!player.handle(Request::Pause).unwrap().playing);
            }
            if gap {
                // Pause only this WASAPI client. Exercise the actual callback's
                // gap detector without sleeping the computer or changing clocks.
                player._stream.pause().unwrap();
                sleep(Duration::from_millis(100));
                let before = player.snapshot(false);
                sleep(Duration::from_millis(2200));
                assert_eq!(player.snapshot(false).position_ms, before.position_ms);
                assert!(!player.snapshot(false).failed);
                player._stream.play().unwrap();
                sleep(Duration::from_millis(200));
                assert_eq!(player.snapshot(false).position_ms, before.position_ms);
            } else {
                // Inject the signal set by output::stream's CPAL error callback.
                player.shared.fault.store(true, Release);
                sleep(Duration::from_millis(100));
            }
            let lost = player.snapshot(false);
            assert!(lost.failed && !lost.playing && !lost.ended);
            assert_eq!(
                player.handle(Request::Play).err().as_deref(),
                Some("device-lost")
            );
            assert_eq!(
                player.handle(Request::ResumeBuiltIn).err().as_deref(),
                Some("no-recovery")
            );
            sleep(Duration::from_millis(150));
            assert_eq!(player.snapshot(false).position_ms, lost.position_ms);
            drop(player);
            assert!(modules.iter().all(|module| Arc::strong_count(module) == 1));

            let mut fresh = fixtures.player();
            let seek = fresh
                .handle(Request::Seek {
                    ms: lost.position_ms,
                })
                .unwrap();
            assert!(!seek.playing && !seek.failed && seek.extensions.is_none());
            assert!(seek.position_ms.abs_diff(lost.position_ms) <= 1);
            sleep(Duration::from_millis(150));
            assert_eq!(fresh.snapshot(false).position_ms, seek.position_ms);
            play(&mut fresh);
            let recovered = fresh.handle(Request::Pause).unwrap();
            println!(
                "gap={gap} paused={paused} rate={} parked={} resumed={}",
                lost.rate, lost.position_ms, recovered.position_ms
            );
        }
    }
}
