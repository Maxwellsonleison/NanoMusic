//! Windows-only worker containment. No job handle is inherited by the child.
use crate::Result;
use std::{
    mem::size_of,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    process::Child,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Security::*,
    System::{JobObjects::*, SystemServices::SE_GROUP_INTEGRITY, Threading::*},
};

const LIMIT: usize = 96 * 1024 * 1024;
const CPU: u32 = 2500;
const ERROR: &str = "worker-isolation";

pub fn contain(child: &Child) -> Result<OwnedHandle> {
    let limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        BasicLimitInformation: JOBOBJECT_BASIC_LIMIT_INFORMATION {
            LimitFlags: JOB_OBJECT_LIMIT_ACTIVE_PROCESS
                | JOB_OBJECT_LIMIT_PROCESS_MEMORY
                | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            ActiveProcessLimit: 1,
            ..Default::default()
        },
        ProcessMemoryLimit: LIMIT,
        ..Default::default()
    };
    let cpu = JOBOBJECT_CPU_RATE_CONTROL_INFORMATION {
        ControlFlags: JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP,
        Anonymous: JOBOBJECT_CPU_RATE_CONTROL_INFORMATION_0 { CpuRate: CPU },
    };
    // SAFETY: non-inheritable anonymous handle, owned exactly once. Both
    // information buffers have the Win32 layout for the indicated class.
    unsafe {
        let raw = CreateJobObjectW(null(), null());
        if raw.is_null() {
            return Err(ERROR);
        }
        let job = OwnedHandle::from_raw_handle(raw);
        if SetInformationJobObject(
            raw,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) == 0
            || SetInformationJobObject(
                raw,
                JobObjectCpuRateControlInformation,
                (&raw const cpu).cast(),
                size_of::<JOBOBJECT_CPU_RATE_CONTROL_INFORMATION>() as u32,
            ) == 0
            || AssignProcessToJobObject(raw, child.as_raw_handle()) == 0
        {
            return Err(ERROR);
        }
        Ok(job)
    }
}

/// Called only in the clean interpreter process before loading the guest.
pub fn lock_down() -> Result<()> {
    let mut in_job = 0;
    let mut handle = null_mut();
    #[repr(C)]
    #[derive(Default)]
    struct Integrity {
        header: TOKEN_MANDATORY_LABEL,
        sid: [u32; SECURITY_MAX_SID_SIZE as usize / 4],
    }
    let mut label = Integrity::default();
    let mut actual = Integrity::default();
    let mut bytes = SECURITY_MAX_SID_SIZE;
    let prohibit_dynamic_code = 1u32;
    // SAFETY: Win32 receives a DWORD-aligned SID buffer and a live token.
    // All pointers remain valid for the duration of their synchronous call.
    unsafe {
        let process = GetCurrentProcess();
        if IsProcessInJob(process, null_mut(), &mut in_job) == 0
            || in_job == 0
            || SetProcessMitigationPolicy(
                ProcessDynamicCodePolicy,
                (&raw const prohibit_dynamic_code).cast(),
                4,
            ) == 0
            || OpenProcessToken(process, TOKEN_ADJUST_DEFAULT | TOKEN_QUERY, &mut handle) == 0
        {
            return Err(ERROR);
        }
        let token = OwnedHandle::from_raw_handle(handle);
        if CreateWellKnownSid(
            WinUntrustedLabelSid,
            null_mut(),
            label.sid.as_mut_ptr().cast(),
            &mut bytes,
        ) == 0
        {
            return Err(ERROR);
        }
        label.header.Label = SID_AND_ATTRIBUTES {
            Sid: label.sid.as_mut_ptr().cast(),
            Attributes: SE_GROUP_INTEGRITY as u32,
        };
        if SetTokenInformation(
            token.as_raw_handle(),
            TokenIntegrityLevel,
            (&raw const label).cast(),
            size_of::<TOKEN_MANDATORY_LABEL>() as u32 + bytes,
        ) == 0
        {
            return Err(ERROR);
        }
        let mut policy = 0u32;
        if GetTokenInformation(
            token.as_raw_handle(),
            TokenIntegrityLevel,
            (&raw mut actual).cast(),
            size_of::<Integrity>() as u32,
            &mut bytes,
        ) == 0
            || EqualSid(actual.header.Label.Sid, label.header.Label.Sid) == 0
            || GetProcessMitigationPolicy(
                process,
                ProcessDynamicCodePolicy,
                (&raw mut policy).cast(),
                4,
            ) == 0
            || policy & 1 == 0
        {
            return Err(ERROR);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{env, process::Command};

    #[test]
    fn idle_child() {
        if env::var_os("NM_AUDIO_TEST_JOB_CHILD").is_some() {
            std::thread::sleep(std::time::Duration::from_secs(15));
        }
    }

    #[test]
    fn job_enforces_resource_limits_and_ends_worker_when_owner_drops() {
        let mut child = Command::new(env::current_exe().unwrap())
            .args(["--exact", "isolation::tests::idle_child"])
            .env("NM_AUDIO_TEST_JOB_CHILD", "1")
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let job = contain(&child).unwrap();
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        let mut cpu = JOBOBJECT_CPU_RATE_CONTROL_INFORMATION::default();
        // SAFETY: query live job handles into corresponding fixed Win32 structs.
        unsafe {
            let mut handle_flags = 0;
            assert_ne!(
                windows_sys::Win32::Foundation::GetHandleInformation(
                    job.as_raw_handle(),
                    &mut handle_flags
                ),
                0
            );
            assert_eq!(
                handle_flags & windows_sys::Win32::Foundation::HANDLE_FLAG_INHERIT,
                0
            );
            for (process, expected) in [(child.as_raw_handle(), 1), (GetCurrentProcess(), 0)] {
                let mut member = 0;
                assert_ne!(IsProcessInJob(process, job.as_raw_handle(), &mut member), 0);
                assert_eq!(member, expected);
            }
            assert_ne!(
                QueryInformationJobObject(
                    job.as_raw_handle(),
                    JobObjectExtendedLimitInformation,
                    (&raw mut limits).cast(),
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                    null_mut()
                ),
                0
            );
            assert_ne!(
                QueryInformationJobObject(
                    job.as_raw_handle(),
                    JobObjectCpuRateControlInformation,
                    (&raw mut cpu).cast(),
                    size_of::<JOBOBJECT_CPU_RATE_CONTROL_INFORMATION>() as u32,
                    null_mut()
                ),
                0
            );
            assert_eq!(limits.ProcessMemoryLimit, LIMIT);
            assert_eq!(limits.BasicLimitInformation.ActiveProcessLimit, 1);
            assert_eq!(
                limits.BasicLimitInformation.LimitFlags,
                JOB_OBJECT_LIMIT_ACTIVE_PROCESS
                    | JOB_OBJECT_LIMIT_PROCESS_MEMORY
                    | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            );
            assert_eq!(
                cpu.ControlFlags,
                JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP
            );
            assert_eq!(cpu.Anonymous.CpuRate, CPU);
            // Verify the idle child remains alive with the job open. Windows
            // may report a zero exit status for kill-on-close.
            assert_eq!(
                WaitForSingleObject(child.as_raw_handle(), 100),
                windows_sys::Win32::Foundation::WAIT_TIMEOUT
            );
            drop(job);
            assert_eq!(WaitForSingleObject(child.as_raw_handle(), 3000), 0);
            child.wait().unwrap();
        }
    }
}
