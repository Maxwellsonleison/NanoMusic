//! Windows Sandbox fixtures for the installed lab executable.
use super::*;
use std::{
    mem::size_of,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr::null_mut,
};
use windows_sys::Win32::{
    Security::*,
    System::{JobObjects::IsProcessInJob, Threading::*},
};

// The VM controller terminates only this fixture, while it owns three jobs,
// then checks the original process handles. Never leave the fixture unbounded.
#[test]
#[ignore = "controlled by windows-audio-installer-guest.ps1"]
fn worker_owner() {
    assert!(std::env::var_os("NM_AUDIO_TEST_WORKER").is_some());
    let _decoder = Worker::start(exe(), &package(WAVE)).unwrap();
    let _a = node(SMOOTH, 48000);
    let _b = node(UNITY, 48000);
    println!("three-workers-ready");
    std::io::stdout().flush().unwrap();
    std::thread::sleep(std::time::Duration::from_secs(60));
}

// Read back the policy independently of the worker's startup acknowledgement.
// The controller has already checked the image, command line and parent and
// holds the original process handles throughout this test.
#[test]
#[ignore = "controlled by windows-audio-installer-guest.ps1"]
fn worker_policies() {
    #[repr(C)]
    #[derive(Default)]
    struct Integrity {
        header: TOKEN_MANDATORY_LABEL,
        sid: [u32; SECURITY_MAX_SID_SIZE as usize / 4],
    }
    let ids: std::collections::BTreeSet<u32> = std::env::var("NM_AUDIO_TEST_WORKER_IDS")
        .unwrap()
        .split(',')
        .map(|s| s.parse().unwrap())
        .collect();
    assert_eq!(ids.len(), 3);
    for id in ids {
        // SAFETY: own each non-null handle once and use query-only access.
        // The integrity label and SID share a single aligned, live buffer.
        unsafe {
            let raw = OpenProcess(PROCESS_QUERY_INFORMATION, 0, id);
            assert!(!raw.is_null());
            let process = OwnedHandle::from_raw_handle(raw);
            let mut in_job = 0;
            assert_ne!(
                IsProcessInJob(process.as_raw_handle(), null_mut(), &mut in_job),
                0
            );
            assert_ne!(in_job, 0);
            let mut policy = 0u32;
            assert_ne!(
                GetProcessMitigationPolicy(
                    process.as_raw_handle(),
                    ProcessDynamicCodePolicy,
                    (&raw mut policy).cast(),
                    size_of::<u32>()
                ),
                0
            );
            assert_ne!(policy & 1, 0);
            let mut raw_token = null_mut();
            assert_ne!(
                OpenProcessToken(process.as_raw_handle(), TOKEN_QUERY, &mut raw_token),
                0
            );
            let token = OwnedHandle::from_raw_handle(raw_token);
            let mut label = Integrity::default();
            let mut bytes = 0;
            assert_ne!(
                GetTokenInformation(
                    token.as_raw_handle(),
                    TokenIntegrityLevel,
                    (&raw mut label).cast(),
                    size_of::<Integrity>() as u32,
                    &mut bytes
                ),
                0
            );
            assert_ne!(
                IsWellKnownSid(label.header.Label.Sid, WinUntrustedLabelSid),
                0
            );
        }
    }
}
