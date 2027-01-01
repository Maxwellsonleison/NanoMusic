#![cfg(feature = "sdk")]
use base64::{engine::general_purpose::STANDARD, Engine};
use nano_audio_runtime::*;
use ring::{
    rand::SystemRandom,
    signature::{Ed25519KeyPair, KeyPair},
};
use std::{
    fs::{self, File},
    io::Write,
    path::Path,
    sync::Arc,
};

#[cfg(windows)]
#[path = "contract/installed.rs"]
mod installed;

const UNITY: &str = include_str!("../../../examples/audio-extensions/unity.wat");
const SMOOTH: &str = include_str!("../../../examples/audio-extensions/smooth.wat");
const WAVE: &str = include_str!("../../../examples/audio-extensions/wave.wat");
fn exe() -> &'static Path {
    // Only the test harness can select the installed worker in a disposable VM.
    static WORKER: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();
    WORKER.get_or_init(|| {
        std::env::var_os("NM_AUDIO_TEST_WORKER")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| env!("CARGO_BIN_EXE_audio-sdk").into())
    })
}
fn key() -> Ed25519KeyPair {
    Ed25519KeyPair::from_pkcs8(
        Ed25519KeyPair::generate_pkcs8(&SystemRandom::new())
            .unwrap()
            .as_ref(),
    )
    .unwrap()
}
fn envelope(wat: &str, pair: &Ed25519KeyPair, rev: u32) -> String {
    let manifest = match wat {
        WAVE => include_str!("../../../examples/audio-extensions/wave.json"),
        SMOOTH => include_str!("../../../examples/audio-extensions/smooth.json"),
        _ => include_str!("../../../examples/audio-extensions/unity.json"),
    };
    let mut data = Envelope {
        manifest: serde_json::from_str(manifest).unwrap(),
        key: STANDARD.encode(pair.public_key()),
        signature: String::new(),
        wasm: STANDARD.encode(wat::parse_str(wat).unwrap()),
    };
    data.manifest.revision = rev;
    data.signature = STANDARD.encode(pair.sign(&data.message().unwrap()));
    serde_json::to_string(&data).unwrap()
}
fn package(wat: &str) -> Arc<Package> {
    Arc::new(Package::parse(&envelope(wat, &key(), 1)).unwrap())
}
fn node(wat: &str, rate: u32) -> Node {
    Node::new(exe(), package(wat), rate, 1.).unwrap()
}

#[test]
fn verified_identity_revision_and_closed_schema() {
    let pair = key();
    let raw = envelope(UNITY, &pair, 1);
    let old = Package::parse(&raw).unwrap();
    assert!(Package::parse(&raw.replace("Studio A", "Studio B")).is_err());
    assert!(Package::parse(&raw.replace("\"abi\":1", "\"abi\":2")).is_err());
    assert!(Package::parse(&raw.replace("windows-x86_64", "linux-x86_64")).is_err());
    assert!(Package::parse(&raw.replacen("{", "{\"permissions\":[],", 1)).is_err());
    assert!(old.upgrade_from(old.info()).is_err());
    assert!(Package::parse(&envelope(UNITY, &key(), 2))
        .unwrap()
        .upgrade_from(old.info())
        .is_err());
    Package::parse(&envelope(UNITY, &pair, 2))
        .unwrap()
        .upgrade_from(old.info())
        .unwrap();
}

#[test]
fn imports_memory_and_role_fail_closed() {
    for wat in [
        UNITY.replace("(module", "(module (import \"env\" \"log\" (func))"),
        UNITY.replace("1 1)", "40 40)"),
        UNITY.replace("(i32.const 1)", "(i32.const 2)"),
    ] {
        assert!(Worker::start(exe(), &package(&wat)).is_err());
    }
    assert!(Node::new(exe(), package(WAVE), 48000, 1.).is_err());
    assert!(Node::new(exe(), package(UNITY), 8000, 1.).is_err());
}

#[test]
fn unity_preserves_every_frame_and_channel() {
    for rate in [44100, 48000, 96000] {
        let mut chain = Chain::new(vec![node(UNITY, rate)], rate).unwrap();
        assert!(chain.set(&[f32::NAN], false).is_err());
        assert!(chain.process(&mut [[0.; 2]], 2, 0).is_err());
        for n in [1, 64, 255, 256, 512, 1024] {
            let mut data = (0..n)
                .map(|i| [i as f32 / 1024., -0.23])
                .collect::<Vec<_>>();
            let dry = data.clone();
            chain.process(&mut data, n, 0).unwrap();
            assert_eq!(dry, data);
        }
        assert_eq!(chain.metrics.blocks, 6);
        assert_eq!(chain.metrics.buckets.iter().sum::<u64>(), 6);
        assert!(chain.metrics.faults.is_empty());
    }
}

#[test]
fn lookahead_alignment_and_ramped_bypass() {
    let mut c = Chain::new(vec![node(SMOOTH, 48000), node(UNITY, 48000)], 48000).unwrap();
    let mut data = [[0., 0.]; 1025];
    data[1024] = [1., -1.];
    c.process(&mut data, 1024, 0).unwrap();
    assert_eq!(data[1023], [0.5, -0.5]);
    assert_eq!(data[1022], [0., 0.]);
    c.set(&[1., 1.], true).unwrap();
    data[0] = [1., -1.];
    c.process(&mut data, 1024, 1024).unwrap();
    assert!((0.5..0.51).contains(&data[0][0]));
    assert_eq!(data[1023], [0.5, -0.5]);
    assert_eq!(c.metrics.lookahead, 1);
    assert!(c.metrics.faults.is_empty());
}

#[test]
fn topology_limits_and_actual_order() {
    let p = package(UNITY);
    assert!(Chain::new((0..4).map(|_| Node::disabled(p.clone())).collect(), 48000).is_err());
    assert!(Chain::new(vec![Node::disabled(package(WAVE))], 48000).is_err());
    let square=UNITY.replace(
        "(memory.copy (i32.const 32768) (i32.const 0) (i32.mul (local.get $n) (i32.const 8)))",
        "(local.set $op (i32.const 0))
         (loop $square
           (f32.store offset=32768 (local.get $op) (f32.mul (f32.load (local.get $op)) (f32.load (local.get $op))))
           (local.set $op (i32.add (local.get $op) (i32.const 4)))
           (br_if $square (i32.lt_u (local.get $op) (i32.mul (local.get $n) (i32.const 8)))))"
    );
    for (a, b, expected) in [
        (SMOOTH, square.as_str(), 0.25),
        (square.as_str(), SMOOTH, 0.5),
    ] {
        let mut c = Chain::new(vec![node(a, 48000), node(b, 48000)], 48000).unwrap();
        let mut data = [[0., 0.]; 1025];
        data[1024] = [1., -1.];
        c.process(&mut data, 1024, 0).unwrap();
        assert!(c.metrics.faults.is_empty());
        assert_eq!(data[1023], [expected, expected]);
    }
}

#[test]
fn broken_node_never_discards_other_nodes_or_audio() {
    for (op, reason) in [
        ("i32.const 0", "wrong-count"),
        ("unreachable", "guest-trap"),
        ("(loop $spin br $spin) unreachable", "guest-trap"),
        (
            "(f32.store (i32.const 32768) (f32.const nan)) local.get $n",
            "invalid-pcm",
        ),
        (
            "(f32.store (i32.const 32768) (f32.const inf)) local.get $n",
            "invalid-pcm",
        ),
    ] {
        let broken = UNITY.replace("local.get $n))", &format!("{op}))"));
        let mut chain = Chain::new(vec![node(&broken, 48000), node(SMOOTH, 48000)], 48000).unwrap();
        for i in 0..2 {
            let mut data = [[0.25, -0.25]; 1025];
            data[1024] = [0.75, -0.75];
            chain.process(&mut data, 1024, i * 1024).unwrap();
            assert_eq!(data[1023], [0.5, -0.5]);
            assert_eq!(data[100], [0.25, -0.25]);
        }
        assert_eq!(chain.metrics.bypasses, 1);
        let actual = chain.metrics.faults[0].1;
        assert!(actual == reason || actual == "worker-timeout", "{actual}");
    }
}

#[test]
fn decoder_bounded_read_seek_eof_and_stream_loss() {
    let path = std::env::temp_dir().join(format!("nm-a8-{}.wav", std::process::id()));
    let mut out = File::create_new(&path).unwrap();
    let mut wav = b"RIFF".to_vec();
    wav.extend(32036u32.to_le_bytes());
    wav.extend(b"WAVEfmt ");
    for v in [16u32, 131073, 8000, 32000, 1048580] {
        wav.extend(v.to_le_bytes());
    }
    wav.extend(b"data");
    wav.extend(32000u32.to_le_bytes());
    for i in 0..8000 {
        wav.extend((if i < 4000 { 8192i16 } else { -8192i16 }).to_le_bytes());
        wav.extend(16384i16.to_le_bytes());
    }
    out.write_all(&wav).unwrap();
    let open = || Decoder::open(exe(), &package(WAVE), File::open(&path).unwrap(), 48000);
    let mut d = open().unwrap();
    assert_eq!((d.rate, d.length), (8000, 8000));
    d.transport(true, 0).unwrap();
    let mut frames = [[0.; 2]; 2048];
    assert_eq!(d.read(&mut frames).unwrap(), 1024);
    assert_eq!(frames[0], [0.25, 0.5]);
    d.transport(false, 128).unwrap();
    d.seek(500).unwrap();
    d.transport(true, 500).unwrap();
    assert_eq!(d.read(&mut frames).unwrap(), 1024);
    assert_eq!(frames[0], [-0.25, 0.5]);
    d.seek(999).unwrap();
    assert_eq!(d.read(&mut frames).unwrap(), 8);
    assert_eq!(d.read(&mut frames).unwrap(), 0);
    assert!(d.seek(1001).is_err());
    d.seek(0).unwrap();
    out.set_len(44).unwrap();
    assert_eq!(d.read(&mut frames), Err("stream-truncated"));
    assert!(open().is_err());
    drop((d, out));
    fs::remove_file(path).unwrap();
}
