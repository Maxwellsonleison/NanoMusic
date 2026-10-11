use std::{
    fs::{self, File, FileTimes},
    io::Read,
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, WebviewWindow};

// WKWebView's native Ogg clock/seek table can disagree with its granule count.
// Core Audio decodes once to float PCM; only this app-owned cache is written.
static PREPARATION: Mutex<()> = Mutex::new(());
const CACHE_BUDGET: u64 = 512 * 1024 * 1024;

fn cache_name(source: &Path, metadata: &fs::Metadata) -> Result<String, String> {
    let modified = metadata.modified().map_err(|e| e.to_string())?
        .duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?;
    let identity = format!("{}\0{}\0{}", source.to_string_lossy(), metadata.len(), modified.as_nanos());
    Ok(format!("v1-{}.wav", blake3::hash(identity.as_bytes()).to_hex()))
}

fn valid_wave(path: &Path) -> bool {
    let Ok(mut file) = File::open(path) else { return false; };
    if file.metadata().map(|m| m.len() <= 44).unwrap_or(true) { return false; }
    let mut header = [0u8; 12];
    file.read_exact(&mut header).is_ok() && &header[0..4] == b"RIFF" && &header[8..12] == b"WAVE"
}

fn owned_cache_file(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else { return false; };
    name.len() == 71 && name.starts_with("v1-") && name.ends_with(".wav")
        && name[3..67].bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn trim_cache(directory: &Path, protected: &[PathBuf], budget: u64) -> Result<(), String> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(directory).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.file_type().map_err(|e| e.to_string())?.is_file() || !owned_cache_file(&entry.path()) { continue; }
        let metadata = entry.metadata().map_err(|e| e.to_string())?;
        entries.push((metadata.modified().unwrap_or(UNIX_EPOCH), metadata.len(), entry.path()));
    }
    entries.sort_by_key(|entry| entry.0);
    let mut total: u64 = entries.iter().map(|entry| entry.1).sum();
    for (_, length, path) in entries {
        if total <= budget { break; }
        // The current audio may request more byte ranges while the next song is
        // being prepared. Never evict it or the newly prepared file.
        if protected.contains(&path) { continue; }
        if fs::remove_file(&path).is_ok() { total = total.saturating_sub(length); }
    }
    Ok(())
}

fn prepare_cached(source: &Path, destination: &Path, convert: impl FnOnce(&Path, &Path) -> Result<(), String>) -> Result<(), String> {
    if valid_wave(destination) {
        if let Ok(file) = File::open(destination) {
            let _ = file.set_times(FileTimes::new().set_modified(SystemTime::now()));
        }
        return Ok(());
    }
    let temporary = destination.with_extension("part.wav");
    let result = convert(source, &temporary).and_then(|_| {
        if !valid_wave(&temporary) { return Err("Core Audio did not produce a complete WAV file".into()); }
        fs::rename(&temporary, destination).map_err(|e| e.to_string())
    });
    if result.is_err() { let _ = fs::remove_file(&temporary); }
    result
}

#[tauri::command]
pub async fn prepare_macos_ogg_playback(app: AppHandle, window: WebviewWindow, path: String, protected_path: Option<String>) -> Result<String, String> {
    if window.label() != "main" { return Err("Playback preparation is only available to the main player".into()); }
    tauri::async_runtime::spawn_blocking(move || {
        let source = fs::canonicalize(&path).map_err(|e| e.to_string())?;
        if !source.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("ogg"))
            || !app.asset_protocol_scope().is_allowed(&source) {
            return Err("The selected Ogg file is outside the imported media scope".into());
        }
        let metadata = source.metadata().map_err(|e| e.to_string())?;
        if !metadata.is_file() { return Err("The selected media is not a file".into()); }
        let directory = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("ogg-playback");
        let _lock = PREPARATION.lock().map_err(|_| "Audio preparation lock unavailable")?;
        fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
        let destination = directory.join(cache_name(&source, &metadata)?);
        prepare_cached(&source, &destination, |source, output| {
            let result = Command::new("/usr/bin/afconvert").args(["-f", "WAVE", "-d", "LEF32"])
                .arg(source).arg(output).output().map_err(|e| e.to_string())?;
            if !result.status.success() {
                return Err(format!("Core Audio decoding failed: {}", String::from_utf8_lossy(&result.stderr).trim()));
            }
            Ok(())
        })?;
        app.asset_protocol_scope().allow_file(&destination).map_err(|e| e.to_string())?;
        let mut protected = vec![destination.clone()];
        if let Some(path) = protected_path { protected.push(PathBuf::from(path)); }
        // A pair of active/next files may temporarily exceed the cache budget.
        // Cache cleanup failure must not turn valid media into an unavailable track.
        if let Err(error) = trim_cache(&directory, &protected, CACHE_BUDGET) { eprintln!("Ogg cache cleanup: {error}"); }
        Ok(destination.to_string_lossy().into_owned())
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    struct TestDirectory(PathBuf);
    impl TestDirectory {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("nanomusic-ogg-test-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
            fs::create_dir_all(&path).unwrap(); Self(path)
        }
    }
    impl Drop for TestDirectory { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
    fn wave(path: &Path) {
        let mut bytes = vec![0; 100]; bytes[0..4].copy_from_slice(b"RIFF"); bytes[8..12].copy_from_slice(b"WAVE");
        fs::write(path, bytes).unwrap();
    }
    #[test]
    fn cache_identity_changes_when_source_changes() {
        let directory = TestDirectory::new(); let source = directory.0.join("曲目.ogg");
        fs::write(&source, b"original").unwrap(); let before = cache_name(&source, &source.metadata().unwrap()).unwrap();
        fs::write(&source, b"changed content").unwrap(); let after = cache_name(&source, &source.metadata().unwrap()).unwrap();
        assert_ne!(before, after); assert!(owned_cache_file(Path::new(&after)));
    }
    #[test]
    fn complete_cache_is_reused_without_decoding_or_writing_source() {
        let directory = TestDirectory::new(); let source = directory.0.join("original.ogg"); let destination = directory.0.join("audio.wav");
        fs::write(&source, b"untouched").unwrap(); wave(&destination);
        prepare_cached(&source, &destination, |_, _| panic!("cached audio must not decode again")).unwrap();
        assert_eq!(fs::read(source).unwrap(), b"untouched");
    }
    #[test]
    fn partial_decode_failure_never_publishes_or_leaves_temporary_audio() {
        let directory = TestDirectory::new(); let destination = directory.0.join("audio.wav");
        let result = prepare_cached(Path::new("source.ogg"), &destination, |_, temporary| { fs::write(temporary, b"partial").unwrap(); Err("decode failure".into()) });
        assert!(result.is_err()); assert!(!destination.exists()); assert!(!destination.with_extension("part.wav").exists());
    }
    #[test]
    fn invalid_successful_output_is_rejected() {
        let directory = TestDirectory::new(); let destination = directory.0.join("audio.wav");
        assert!(prepare_cached(Path::new("source.ogg"), &destination, |_, temporary| { fs::write(temporary, b"not audio").unwrap(); Ok(()) }).is_err());
        assert!(!destination.exists());
    }
    #[test]
    fn cache_eviction_protects_current_next_and_unrelated_files() {
        let directory = TestDirectory::new();
        let paths: Vec<_> = ['a', 'b', 'c'].iter().map(|c| directory.0.join(format!("v1-{}.wav", c.to_string().repeat(64)))).collect();
        for path in &paths { wave(path); }
        let unrelated = directory.0.join("user.wav"); wave(&unrelated);
        trim_cache(&directory.0, &paths[0..2], 100).unwrap();
        assert!(paths[0].exists()); assert!(paths[1].exists()); assert!(!paths[2].exists()); assert!(unrelated.exists());
    }
}
