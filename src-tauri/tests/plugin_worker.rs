#![cfg(any(target_os = "macos", target_os = "windows"))]

use nanomusic_lib::extensions::worker::{Fault, Invocation, Operation, Sources, WorkerPool};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc};

fn executable() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_nanomusic"))
}

fn invocation(handler: &str, operation: Operation, input: Value) -> Invocation {
    Invocation {
        package_id: "com.example.lyrics".into(),
        package_epoch: 19,
        host_api_minor: 0,
        script: Arc::new(
            format!(
                r#"({{
                activate() {{ return true; }},
                "lyrics.search": {handler},
                "lyrics.fetch": {handler}
            }})"#
            )
            .into_bytes(),
        ),
        operation,
        sources: Sources {
            lyrics: true,
            audio: false,
        },
        input,
        settings: json!({}),
        network: None,
    }
}

#[tokio::test]
async fn real_child_rebuilds_from_input_and_returns_bounded_content() {
    let worker = WorkerPool::with_executable(executable());
    let handler = r#"async ({count}) => {
        if ([typeof process, typeof require, typeof fetch, typeof std, typeof os,
            typeof eval, typeof Function, typeof (() => {}).constructor,
            typeof (async () => {}).constructor, typeof (function*() {}).constructor,
            typeof (async function*() {}).constructor]
            .some(type => type !== 'undefined')) throw new Error('ambient authority');
        const fresh = !globalThis.previous;
        globalThis.previous = true;
        await Promise.resolve();
        return { fresh, format: 'lrc', content: '"'.repeat(count) };
    }"#;
    for _ in 0..2 {
        let result = worker
            .invoke(invocation(
                handler,
                Operation::LyricsFetch,
                json!({"count": 98304}),
            ))
            .await
            .unwrap();
        assert_eq!(result["fresh"], true);
        assert_eq!(result["content"].as_str().unwrap().len(), 98304);
    }
    let limit = 512 * 1024;
    let exact = worker
        .invoke(invocation(handler, Operation::LyricsFetch, json!({"count": limit})))
        .await.unwrap();
    assert_eq!(exact["content"].as_str().unwrap().len(), limit);
    let result = worker
        .invoke(invocation(
            handler,
            Operation::LyricsFetch,
            json!({"count": limit + 1}),
        ))
        .await;
    assert_eq!(result, Err(Fault::ResourceLimit));
}

#[tokio::test]
async fn real_child_rejects_missing_handlers_and_terminates_runaway_code() {
    let worker = WorkerPool::with_executable(executable());
    let mut invalid = invocation("() => []", Operation::Ready, Value::Null);
    invalid.script = Arc::new(b"({ activate: () => true })".to_vec());
    assert_eq!(worker.invoke(invalid).await, Err(Fault::Execution));
    for handler in [
        "() => { for (;;) {} }",
        "() => { const again = () => { Promise.resolve().then(again); }; again(); return new Promise(() => {}); }",
    ] {
        let result = worker
            .invoke(invocation(handler, Operation::LyricsSearch, Value::Null))
            .await;
        assert_eq!(result, Err(Fault::Timeout));
    }
    let heap = worker
        .invoke(invocation(
            "() => { new ArrayBuffer(64 * 1024 * 1024); return []; }",
            Operation::LyricsSearch,
            Value::Null,
        ))
        .await;
    assert_eq!(heap, Err(Fault::Execution));
    let result = worker
        .invoke(invocation("() => []", Operation::LyricsSearch, Value::Null))
        .await;
    assert_eq!(result, Ok(json!([])));
}

#[tokio::test]
async fn result_serialization_distinguishes_format_errors_from_execution_limits() {
    let worker = WorkerPool::with_executable(executable());
    for (handler, expected) in [
        ("() => { const cyclic = {}; cyclic.self = cyclic; return cyclic; }", Fault::InvalidResult),
        ("() => ({ unsupported: 1n })", Fault::InvalidResult),
        ("() => ({ toJSON() { new ArrayBuffer(64 * 1024 * 1024); return []; } })", Fault::Execution),
        ("() => ({ get value() { throw new Error('result getter failed'); } })", Fault::Execution),
        ("() => ({ toJSON() { for (;;) {} } })", Fault::Timeout),
    ] {
        assert_eq!(
            worker.invoke(invocation(handler, Operation::LyricsSearch, Value::Null)).await,
            Err(expected),
            "{handler}",
        );
        assert!(!worker.busy("com.example.lyrics"));
    }
}

#[tokio::test]
async fn source_business_errors_have_the_same_code_for_throws_and_rejections() {
    let worker = WorkerPool::with_executable(executable());
    for (code, expected) in [
        ("SOURCE_UNAVAILABLE", Fault::SourceUnavailable),
        ("AUTH_REQUIRED", Fault::AuthRequired),
        ("RESOURCE_LIMIT", Fault::ResourceLimit),
    ] {
        for prefix in ["", "async "] {
            let handler = format!("{prefix}() => {{ throw '{code}'; }}");
            assert_eq!(
                worker
                    .invoke(invocation(&handler, Operation::LyricsSearch, Value::Null))
                    .await,
                Err(expected)
            );
        }
    }
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn revocation_reaps_only_its_child_when_the_worker_pool_is_full() {
    use std::{fs, os::unix::fs::PermissionsExt, time::Duration};
    let dir = std::env::temp_dir().join(nanomusic_lib::extensions::authority::nonce().unwrap());
    fs::create_dir(&dir).unwrap();
    let binary = dir.join("stalled-worker");
    let marker = binary.with_extension("pids");
    fs::write(
        &binary,
        "#!/bin/sh\nprintf '%s\\n' \"$$\" >> \"$0.pids\"\nexec /bin/sleep 60\n",
    )
    .unwrap();
    fs::set_permissions(&binary, fs::Permissions::from_mode(0o700)).unwrap();
    let worker = WorkerPool::with_executable(binary);
    let start = |package: &str| {
        let mut call = invocation("() => []", Operation::LyricsSearch, Value::Null);
        call.package_id = package.into();
        worker.start(call)
    };
    let pid_at = |index| {
        let marker = &marker;
        tokio::time::timeout(Duration::from_secs(3), async move {
            loop {
                if let Ok(pids) = fs::read_to_string(marker) {
                    if let Some(pid) = pids.lines().nth(index).and_then(|pid| pid.parse::<u32>().ok()) {
                        break pid;
                    }
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
    };
    let alive = |pid: u32| {
        std::process::Command::new("/bin/kill")
            .args(["-0", &pid.to_string()])
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap()
            .success()
    };
    let packages = ["com.example.one", "com.example.two", "com.example.three", "com.example.four"];
    let mut active = Vec::new();
    for (index, package) in packages.into_iter().enumerate() {
        let call = start(package).unwrap();
        active.push((package, call, pid_at(index).await.unwrap()));
    }
    assert_eq!(start(packages[0]).err(), Some(Fault::Busy));
    assert_eq!(start("com.example.overflow").err(), Some(Fault::Busy));

    let (package, call, pid) = active.remove(0);
    worker.stop(package).await.unwrap();
    assert_eq!(call.wait().await, Err(Fault::Cancelled));
    assert!(!alive(pid));
    assert!(active.iter().all(|(package, _, pid)| worker.busy(package) && alive(*pid)));

    let replacement = start("com.example.overflow").unwrap();
    active.push(("com.example.overflow", replacement, pid_at(packages.len()).await.unwrap()));
    assert_eq!(start(packages[0]).err(), Some(Fault::Busy));
    for (package, call, pid) in active {
        worker.stop(package).await.unwrap();
        assert_eq!(call.wait().await, Err(Fault::Cancelled));
        assert!(!alive(pid));
    }
    fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn worker_network_is_available_only_during_an_authorized_handler() {
    use nanomusic_lib::extensions::worker::NetworkGrant;
    let worker = WorkerPool::with_executable(executable());
    let no_grant = invocation(
        "(_, context) => typeof context.network",
        Operation::LyricsSearch,
        Value::Null,
    );
    assert_eq!(worker.invoke(no_grant).await, Ok(json!("undefined")));

    for operation in ["get", "redirect"] {
        let handler = format!(
            r#"async (_, context) => {{
            try {{
                return await context.network.{operation}("https://127.0.0.1");
            }} catch {{
                return "escaped broker";
            }}
        }}"#
        );
        let mut denied = invocation(&handler, Operation::LyricsSearch, Value::Null);
        denied.host_api_minor = 1;
        denied.network = Some(NetworkGrant::exact_domains(["example.com".into()]).unwrap());
        assert_eq!(worker.invoke(denied).await, Err(Fault::PermissionDenied));
    }
}

#[tokio::test]
async fn worker_exposes_network_methods_for_the_declared_host_api_only() {
    use nanomusic_lib::extensions::worker::NetworkGrant;
    let worker = WorkerPool::with_executable(executable());
    for (minor, redirect) in [(0, "undefined"), (1, "function")] {
        let mut request = invocation(
            "(_, { network }) => [typeof network.get, typeof network.redirect, Object.isFrozen(network)]",
            Operation::LyricsSearch,
            Value::Null,
        );
        request.host_api_minor = minor;
        request.network = Some(NetworkGrant::exact_domains(["example.com".into()]).unwrap());
        assert_eq!(worker.invoke(request).await, Ok(json!(["function", redirect, true])));
    }
    let mut future = invocation("() => null", Operation::Ready, Value::Null);
    future.host_api_minor = 2;
    assert_eq!(worker.invoke(future).await, Err(Fault::Protocol));
}

#[tokio::test]
#[ignore = "requires direct public DNS and HTTPS to Bilibili short links"]
async fn public_redirect_requires_the_destination_grant() {
    use nanomusic_lib::extensions::worker::NetworkGrant;
    let worker = WorkerPool::with_executable(executable());
    let call = |domains: &[&str]| {
        let mut input = invocation(
            r#"(_, { network }) => network.redirect("https://b23.tv/BV1GJ411x7h7")"#,
            Operation::LyricsSearch,
            Value::Null,
        );
        input.host_api_minor = 1;
        input.network =
            Some(NetworkGrant::exact_domains(domains.iter().map(|host| (*host).into())).unwrap());
        input
    };
    assert_eq!(
        worker.invoke(call(&["b23.tv"])).await,
        Err(Fault::SourceUnavailable)
    );
    let result = worker
        .invoke(call(&["b23.tv", "www.bilibili.com"]))
        .await
        .unwrap();
    assert!(result
        .as_str()
        .unwrap()
        .starts_with("https://www.bilibili.com/video/BV1GJ411x7h7"));
}

#[tokio::test]
#[ignore = "requires direct public DNS and HTTPS"]
async fn approved_public_https_body_reaches_worker_through_broker() {
    use nanomusic_lib::extensions::worker::NetworkGrant;
    let worker = WorkerPool::with_executable(executable());
    let mut approved = invocation(
        r#"async (_, context) => (await context.network.get("https://example.com/")).includes("Example Domain")"#,
        Operation::LyricsSearch,
        Value::Null,
    );
    approved.network = Some(NetworkGrant::exact_domains(["example.com".into()]).unwrap());
    assert_eq!(worker.invoke(approved).await, Ok(json!(true)));
}
