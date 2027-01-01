include!("app_commands.rs");
fn main() {
    println!("cargo:rustc-check-cfg=cfg(nm_audio_extensions)");
    if std::env::var_os("CARGO_FEATURE_AUDIO_EXTENSIONS").is_some()
        && std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("x86_64")
    {
        println!("cargo:rustc-cfg=nm_audio_extensions");
    }
    println!("cargo:rerun-if-env-changed=VITE_NANOMUSIC_SCENE_DIAGNOSTICS");
    let scene_diagnostics = std::env::var("VITE_NANOMUSIC_SCENE_DIAGNOSTICS").as_deref() == Ok("1");
    println!(
        "cargo:rustc-env=NANOMUSIC_BUILD_SCENE_DIAGNOSTICS={}",
        u8::from(scene_diagnostics)
    );
    #[cfg(target_os = "macos")]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/macos_media.m");
        println!("cargo:rerun-if-changed=src/macos_visual.m");
        println!("cargo:rerun-if-changed=src/macos_ipc_guard.m");
        cc::Build::new()
            .file("src/macos_media.m")
            .file("src/macos_visual.m")
            .file("src/macos_ipc_guard.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .flag("-mmacosx-version-min=11.0")
            .compile("nanomusic_macos_media");
        for framework in ["Foundation", "AppKit", "MediaPlayer", "WebKit"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    println!("cargo:rerun-if-changed=app_commands.rs");
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(APP_COMMANDS)),
    )
    .expect("application command ACL");
}
