//! Public author commands shared by the standalone SDK and the developer inspector.
#[cfg(any(target_os = "macos", target_os = "windows"))]
use nanomusic_lib::extensions::package::limits;
use nanomusic_lib::extensions::package::{
    fault, inspect_plugin_package, pack_plugin_directory, Result,
};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use serde_json::Value;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::io::Read;
use std::path::Path;

pub fn run(args: &[String]) -> Result<()> {
    if let [_, command, directory, output] = args {
        if command == "plugin-pack" {
            let report = pack_plugin_directory(Path::new(directory), Path::new(output))?;
            println!("{}", serde_json::to_string(&report).unwrap());
            return Ok(());
        }
    }
    if let [_, command, input, options @ ..] = args {
        if command == "plugin-check" {
            let readiness = match options {
                [] => None,
                [ready] if ready == "--ready" => Some(None),
                [ready, flag, settings] if ready == "--ready" && flag == "--settings" => {
                    Some(Some(Path::new(settings)))
                }
                _ => {
                    return Err(fault(
                        "INVALID_PACKAGE",
                        "args",
                        "plugin-check <package> [--ready [--settings <file.json>]]",
                    ))
                }
            };
            let package = inspect_plugin_package(Path::new(input))?;
            if let Some(settings) = readiness {
                check_ready(&package, settings)?;
            }
            println!("{}", serde_json::to_string(&package.report).unwrap());
            return Ok(());
        }
    }
    Err(fault(
        "INVALID_PACKAGE", "args",
        "plugin_sdk plugin-check <package> [--ready [--settings <file.json>]] | plugin-pack <directory> <output.nmplugin>",
    ))
}

fn check_ready(
    package: &nanomusic_lib::extensions::package::InspectedPackage,
    settings: Option<&Path>,
) -> nanomusic_lib::extensions::package::Result<()> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let settings = settings.map(read_settings).transpose()?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| {
                fault(
                    "RUNTIME_FAILED",
                    "entry",
                    "could not start the worker supervisor",
                )
            })?;
        runtime.block_on(nanomusic_lib::extensions::sdk::check_plugin_ready(
            package, settings,
        ))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (package, settings);
        Err(fault(
            "INCOMPATIBLE",
            "entry",
            "source readiness requires macOS or Windows",
        ))
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn read_settings(path: &Path) -> nanomusic_lib::extensions::package::Result<Value> {
    let limit = limits().settings_bytes;
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .and_then(|file| file.take(limit as u64 + 1).read_to_end(&mut bytes))
        .map_err(|_| {
            fault(
                "INVALID_PACKAGE",
                "settings",
                "could not read settings file",
            )
        })?;
    if bytes.len() > limit {
        return Err(fault(
            "RESOURCE_LIMIT",
            "settings",
            "settings file exceeds byte limit",
        ));
    }
    serde_json::from_slice(&bytes).map_err(|_| {
        fault(
            "INVALID_PACKAGE",
            "settings",
            "settings file must contain valid JSON",
        )
    })
}
