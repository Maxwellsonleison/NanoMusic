//! Only accept the matching executable, user SID and Windows login session.
use std::{
    ffi::OsString,
    io,
    os::windows::{
        ffi::OsStringExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    ptr::null_mut,
};
use tokio::net::windows::named_pipe::{
    ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions,
};
use windows_sys::Win32::{
    Foundation::{LocalFree, HANDLE},
    Security::{Authorization::*, *},
    System::{Pipes::*, Threading::*},
};

fn check(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
fn identity(pid: u32) -> io::Result<(String, u32, OsString)> {
    // SAFETY: handles returned here are owned, and token buffers stay alive
    // until the SID has been copied into the Rust string.
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return Err(io::Error::last_os_error());
        }
        let _process = OwnedHandle::from_raw_handle(h);
        let mut path = [0u16; 32768];
        let mut len = path.len() as u32;
        check(QueryFullProcessImageNameW(
            h,
            0,
            path.as_mut_ptr(),
            &mut len,
        ))?;
        let mut t = null_mut();
        check(OpenProcessToken(h, TOKEN_QUERY, &mut t))?;
        let _token = OwnedHandle::from_raw_handle(t);
        let mut size = 0;
        let mut session = 0u32;
        check(GetTokenInformation(
            t,
            TokenSessionId,
            (&mut session as *mut u32).cast(),
            4,
            &mut size,
        ))?;
        let mut data = [0usize; 128];
        check(GetTokenInformation(
            t,
            TokenUser,
            data.as_mut_ptr().cast(),
            std::mem::size_of_val(&data) as u32,
            &mut size,
        ))?;
        let mut sid = null_mut();
        check(ConvertSidToStringSidW(
            (*(data.as_ptr() as *const TOKEN_USER)).User.Sid,
            &mut sid,
        ))?;
        let mut n = 0;
        while *sid.add(n) != 0 {
            n += 1
        }
        let text = String::from_utf16_lossy(std::slice::from_raw_parts(sid, n));
        LocalFree(sid.cast());
        Ok((text, session, OsString::from_wide(&path[..len as usize])))
    }
}
fn address() -> io::Result<(String, String)> {
    let (sid, session, path) = identity(std::process::id())?;
    let key = blake3::hash(format!("{sid}/{session}/{path:?}").as_bytes());
    Ok((format!(r"\\.\pipe\NanoMusic-{}", key.to_hex()), sid))
}
fn verify(pipe: HANDLE, server: bool) -> io::Result<u32> {
    let mut pid = 0;
    // SAFETY: a connected Tokio pipe owns this handle throughout verification.
    unsafe {
        check(if server {
            GetNamedPipeServerProcessId(pipe, &mut pid)
        } else {
            GetNamedPipeClientProcessId(pipe, &mut pid)
        })?;
    }
    if identity(pid)? != identity(std::process::id())? {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(pid)
}
pub fn bind(first: bool) -> io::Result<NamedPipeServer> {
    let (addr, sid) = address()?;
    let sddl: Vec<_> = format!("D:P(A;;GA;;;{sid})\0").encode_utf16().collect();
    // SAFETY: Windows copies the descriptor during synchronous creation.
    unsafe {
        let mut descriptor = null_mut();
        check(ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            1,
            &mut descriptor,
            null_mut(),
        ))?;
        let mut attr = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor,
            bInheritHandle: 0,
        };
        let result = ServerOptions::new()
            .first_pipe_instance(first)
            .reject_remote_clients(true)
            .create_with_security_attributes_raw(
                addr,
                (&mut attr as *mut SECURITY_ATTRIBUTES).cast(),
            );
        LocalFree(descriptor);
        result
    }
}
pub async fn accept(pipe: &NamedPipeServer) -> io::Result<u32> {
    pipe.connect().await?;
    verify(pipe.as_raw_handle(), false)
}
pub fn connect() -> io::Result<NamedPipeClient> {
    let client = ClientOptions::new().open(address()?.0)?;
    verify(client.as_raw_handle(), true)?;
    Ok(client)
}
