use base64::{engine::general_purpose::STANDARD, Engine};
use nano_audio_runtime::{run_worker, Envelope, Package, Worker, MAX_PACKAGE};
use ring::{
    rand::SystemRandom,
    signature::{Ed25519KeyPair, KeyPair},
};
use std::{env, fs, io::Write};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if let Some(code) = run_worker() {
        std::process::exit(code);
    }
    let args: Vec<_> = env::args().skip(1).collect();
    match args.as_slice() {
        [cmd, path] if cmd == "keygen" => {
            let key = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).map_err(|_| "keygen")?;
            fs::File::create_new(path)?.write_all(key.as_ref())?;
            let pair = Ed25519KeyPair::from_pkcs8(key.as_ref()).map_err(|_| "key")?;
            println!("Publisher {}", blake3::hash(pair.public_key().as_ref()));
        }
        [cmd, manifest, module, key, file] if cmd == "pack" => {
            let pair = Ed25519KeyPair::from_pkcs8(&fs::read(key)?).map_err(|_| "key")?;
            let mut bundle = Envelope {
                manifest: serde_json::from_slice(&fs::read(manifest)?)?,
                key: STANDARD.encode(pair.public_key()),
                signature: String::new(),
                wasm: STANDARD.encode(wat::parse_file(module)?),
            };
            bundle.signature = STANDARD.encode(pair.sign(&bundle.message()?).as_ref());
            let raw = serde_json::to_string(&bundle)?;
            let package = Package::parse(&raw)?;
            let _worker = Worker::start(&env::current_exe()?, &package)?;
            fs::File::create_new(file)?.write_all(raw.as_bytes())?;
            println!("{}", serde_json::to_string_pretty(package.info())?);
        }
        [cmd, file] if cmd == "inspect" => {
            if fs::metadata(file)?.len() > MAX_PACKAGE as u64 {
                return Err("too large".into());
            }
            println!(
                "{}",
                serde_json::to_string_pretty(Package::parse(&fs::read_to_string(file)?)?.info())?
            );
        }
        _ => return Err("keygen KEY | pack MANIFEST MODULE KEY NEW_FILE | inspect FILE".into()),
    }
    Ok(())
}
