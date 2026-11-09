//! Standalone package checker and packer for plugin authors.
#[path = "../plugin_author_commands.rs"]
mod plugin_author_commands;

fn main() {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if let Some(status) = nanomusic_lib::extensions::worker::run_from_args() {
        std::process::exit(status);
    }
    let args: Vec<_> = std::env::args().collect();
    if let Err(error) = plugin_author_commands::run(&args) {
        eprintln!("{}", serde_json::to_string(&error).unwrap());
        std::process::exit(1);
    }
}
