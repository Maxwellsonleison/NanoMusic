//! Feature-gated developer inspector, instance broker and repository test driver.
//! This CLI is never registered as a product Tauri command.
use nanomusic_lib::extensions::{
    authority::ThemeAuthority,
    package::{fault, inspect_package},
};
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, Read, Write},
    path::Path,
};
#[path = "../plugin_author_commands.rs"]
mod plugin_author_commands;

fn main() {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if let Some(status) = nanomusic_lib::extensions::worker::run_from_args() {
        std::process::exit(status);
    }
    if let Err(error) = run() {
        eprintln!("{}", serde_json::to_string(&error).unwrap());
        std::process::exit(1);
    }
}
fn run() -> std::result::Result<(), nanomusic_lib::extensions::package::ThemeFault> {
    let args: Vec<_> = std::env::args().collect();
    if matches!(
        args.get(1).map(String::as_str),
        Some("plugin-check" | "plugin-pack")
    ) {
        return plugin_author_commands::run(&args);
    }
    if args.len() != 3 || !matches!(args[1].as_str(), "inspect" | "runtime" | "repository") {
        return Err(fault(
            "INVALID_PACKAGE",
            "args",
            "theme_tool inspect|runtime <package> | repository <state.sqlite> | plugin-check <package> [--ready | --from <previous.nmplugin>] [--settings <file.json>] | plugin-pack <directory> <output.nmplugin>",
        ));
    }
    if args[1] == "repository" {
        let mut repository =
            nanomusic_lib::extensions::repository::Repository::open(Path::new(&args[2]))?;
        nanomusic_lib::extensions::test_hooks::register(|phase| {
            if std::env::var("NANOMUSIC_THEME_TEST_CRASH_AT").as_deref() == Ok(phase) {
                if let Ok(path) = std::env::var("NANOMUSIC_THEME_TEST_CHECKPOINT") {
                    if let Ok(mut file) = std::fs::File::create(path) {
                        let _ = file.write_all(phase.as_bytes());
                        let _ = file.sync_all();
                    }
                    loop {
                        std::thread::park();
                    }
                }
            }
        });
        let input = io::stdin();
        let mut output = io::stdout().lock();
        let mut reader = input.lock();
        loop {
            let mut line = Vec::new();
            let count = (&mut reader)
                .take(65537)
                .read_until(b'\n', &mut line)
                .map_err(|_| fault("RUNTIME_FAILED", "stdin", "read failed"))?;
            if count == 0 {
                break;
            }
            if line.len() > 65536 {
                return Err(fault("RESOURCE_LIMIT", "request", "message too large"));
            }
            let value: Value = serde_json::from_slice(&line)
                .map_err(|_| fault("INVALID_PACKAGE", "request", "invalid JSON"))?;
            let result = serde_json::from_value::<nanomusic_lib::extensions::commands::Request>(
                value["request"].clone(),
            )
            .map_err(|_| fault("INVALID_PACKAGE", "request", "invalid command"))
            .and_then(|request| request.execute(&mut repository));
            let response = match result {
                Ok(result) => json!({"id":value["id"],"result":result}),
                Err(error) => json!({"id":value["id"],"error":error}),
            };
            serde_json::to_writer(&mut output, &response)
                .map_err(|_| fault("RUNTIME_FAILED", "stdout", "write failed"))?;
            writeln!(output).ok();
            output.flush().ok();
        }
        repository.shutdown()?;
        return Ok(());
    }
    let package = inspect_package(Path::new(&args[2]))?;
    if args[1] == "inspect" {
        println!("{}", serde_json::to_string(&package.report).unwrap());
        return Ok(());
    }
    let mut authority = ThemeAuthority::new(package);
    let input = io::stdin();
    let mut reader = input.lock();
    let mut output = io::stdout().lock();
    loop {
        let mut line = Vec::new();
        let count = (&mut reader)
            .take(65537)
            .read_until(b'\n', &mut line)
            .map_err(|_| fault("RUNTIME_FAILED", "stdin", "input unavailable"))?;
        if count == 0 {
            break;
        }
        if line.len() > 65536 {
            return Err(fault("RESOURCE_LIMIT", "message", "message byte limit"));
        }
        let request: Value = serde_json::from_slice(&line)
            .map_err(|_| fault("INVALID_PACKAGE", "message", "invalid JSON"))?;
        let response = match authority.command("theme-preview", &request) {
            Ok(value) => json!({"id":request["id"],"result":value}),
            Err(error) => json!({"id":request["id"],"error":error}),
        };
        serde_json::to_writer(&mut output, &response)
            .map_err(|_| fault("RUNTIME_FAILED", "stdout", "output unavailable"))?;
        writeln!(output).ok();
        output.flush().ok();
    }
    Ok(())
}
