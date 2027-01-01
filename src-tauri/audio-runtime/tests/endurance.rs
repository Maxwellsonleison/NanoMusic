#![cfg(feature = "sdk")]
// Opt-in accelerated render. No audio device or library access.
use nano_audio_runtime::{Chain, Decoder, Node, Package, BLOCK};
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    sync::Arc,
    time::Instant,
};

struct Fixture(PathBuf);
impl Drop for Fixture {
    fn drop(&mut self) {
        for name in ["test.key", "wave", "unity", "smooth", "samples.wav"] {
            let _ = fs::remove_file(self.0.join(name));
        }
        let _ = fs::remove_dir(&self.0);
    }
}

#[test]
#[ignore = "explicit hour-equivalent worker soak, use --release"]
fn hour_of_stereo_with_decoder_and_two_processors() {
    let exe = Path::new(env!("CARGO_BIN_EXE_audio-sdk"));
    let dir = std::env::temp_dir().join(format!("nm-render-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let _cleanup = Fixture(dir.clone());
    let key = dir.join("test.key");
    assert!(Command::new(exe)
        .arg("keygen")
        .arg(&key)
        .output()
        .unwrap()
        .status
        .success());
    let pack = |name: &str| {
        let source = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../examples/audio-extensions")
            .join(name);
        let out = dir.join(name);
        let status = Command::new(exe)
            .arg("pack")
            .arg(source.with_extension("json"))
            .arg(source.with_extension("wat"))
            .arg(&key)
            .arg(&out)
            .output()
            .unwrap();
        assert!(status.status.success(), "{:?}", status.stderr);
        Arc::new(Package::parse(&fs::read_to_string(out).unwrap()).unwrap())
    };
    let wave = pack("wave");
    let unity = pack("unity");
    let smooth = pack("smooth");
    // Keep signing in the SDK. Optionally render with the actual packaged worker.
    let worker = std::env::var_os("NM_AUDIO_TEST_WORKER").map(PathBuf::from);
    let exe = worker.as_deref().unwrap_or(exe);
    let path = dir.join("samples.wav");
    const RATE: u32 = 48000;
    const FRAMES: usize = RATE as usize * 60;
    let size = FRAMES as u32 * 4;
    let mut wav = b"RIFF".to_vec();
    wav.extend((size + 36).to_le_bytes());
    wav.extend(b"WAVEfmt ");
    for n in [16, 131073, RATE, RATE * 4, 1048580] {
        wav.extend(n.to_le_bytes());
    }
    wav.extend(b"data");
    wav.extend(size.to_le_bytes());
    for _ in 0..FRAMES / 2 {
        for sample in [4096i16, -8192, 12288, -8192] {
            wav.extend(sample.to_le_bytes());
        }
    }
    File::create_new(&path).unwrap().write_all(&wav).unwrap();
    drop(wav);
    let start = Instant::now();
    let mut blocks = 0;
    let mut late = 0;
    let mut worst = 0;
    let mut rendered = 0;
    for minute in 0..60 {
        let mut decoder = Decoder::open(exe, &wave, File::open(&path).unwrap(), RATE).unwrap();
        let mut chain = Chain::new(
            vec![
                Node::new(exe, unity.clone(), RATE, 1.).unwrap(),
                Node::new(exe, smooth.clone(), RATE, 1.).unwrap(),
            ],
            RATE,
        )
        .unwrap();
        decoder.seek(0).unwrap();
        decoder.transport(true, 0).unwrap();
        let mut block = [[0f32; 2]; BLOCK + 1];
        let mut pos = 0;
        assert_eq!(decoder.read(&mut block[..1]).unwrap(), 1);
        while pos < FRAMES {
            let n = (FRAMES - pos).min(BLOCK);
            let future = decoder.read(&mut block[1..=n]).unwrap();
            if pos + n == FRAMES {
                assert_eq!(future, n - 1);
                block[n] = [0., 0.];
            } else {
                assert_eq!(future, n);
            }
            chain.process(&mut block[..=n], n, pos as u64).unwrap();
            assert!(
                chain.metrics.faults.is_empty(),
                "minute {minute}, frame {pos}: {:?}",
                chain.metrics.faults
            );
            for (i, pair) in block[..n].iter().enumerate() {
                let frame = pos + i;
                if frame >= 480 {
                    let expected = if frame == FRAMES - 1 {
                        [0.1875, -0.125]
                    } else {
                        [0.25, -0.25]
                    };
                    assert_eq!(*pair, expected, "frame {frame}");
                }
            }
            block[0] = block[n];
            pos += n;
        }
        assert_eq!(decoder.read(&mut block).unwrap(), 0);
        decoder.transport(false, 60000).unwrap();
        blocks += chain.metrics.blocks;
        late += chain.metrics.late;
        worst = worst.max(chain.metrics.worst_us);
        rendered += pos;
    }
    assert_eq!(rendered, 172_800_000);
    println!(
        "frames={rendered} blocks={blocks} late={late} worstUs={worst} elapsed={:?}",
        start.elapsed()
    );
}
