fn main() {
    #[cfg(target_os = "macos")]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/macos_media.m");
        println!("cargo:rerun-if-changed=src/macos_visual.m");
        cc::Build::new()
            .file("src/macos_media.m")
            .file("src/macos_visual.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .flag("-mmacosx-version-min=11.0")
            .compile("nanomusic_macos_media");
        for framework in ["Foundation", "AppKit", "MediaPlayer"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    tauri_build::build()
}
