use cap_std::fs::Dir;

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(crate) fn rename_new(
    parent: &Dir,
    source: &std::ffi::OsStr,
    target: &std::ffi::OsStr,
) -> std::io::Result<()> {
    use std::{
        ffi::CString,
        os::{fd::AsRawFd, unix::ffi::OsStrExt},
    };
    let source = CString::new(source.as_bytes())?;
    let target = CString::new(target.as_bytes())?;
    // Both names are single components beneath the same open directory handle.
    // Unlike check-then-rename, these kernel operations cannot replace a target
    // created concurrently, including an empty directory or dangling symlink.
    #[cfg(target_os = "macos")]
    let result = unsafe {
        libc::renameatx_np(
            parent.as_raw_fd(),
            source.as_ptr(),
            parent.as_raw_fd(),
            target.as_ptr(),
            libc::RENAME_EXCL,
        )
    };
    #[cfg(target_os = "linux")]
    let result = unsafe {
        libc::renameat2(
            parent.as_raw_fd(),
            source.as_ptr(),
            parent.as_raw_fd(),
            target.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if result != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(windows)]
pub(crate) fn rename_new(
    parent: &Dir,
    source: &std::ffi::OsStr,
    target: &std::ffi::OsStr,
) -> std::io::Result<()> {
    use cap_std::fs::{OpenOptions, OpenOptionsExt};
    use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::*;
    // Keep both directories anchored to handles, and ask the kernel to reject
    // an existing destination in the same operation.
    let mut options = OpenOptions::new();
    options
        .read(true)
        .access_mode(0x10000 | 0x80)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT);
    let native = parent.open_with(source, &options)?;
    let name = target.encode_wide().collect::<Vec<_>>();
    let offset = std::mem::offset_of!(FILE_RENAME_INFO, FileName);
    let bytes = (offset + name.len() * 2).max(std::mem::size_of::<FILE_RENAME_INFO>());
    let mut storage = vec![0usize; bytes.div_ceil(std::mem::size_of::<usize>())];
    let info = storage.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    unsafe {
        (*info).Anonymous.ReplaceIfExists = false;
        (*info).RootDirectory = parent.as_raw_handle();
        (*info).FileNameLength = (name.len() * 2) as u32;
        std::ptr::copy_nonoverlapping(
            name.as_ptr(),
            std::ptr::addr_of_mut!((*info).FileName).cast(),
            name.len(),
        );
        // Win32's path conversion rejects a relative RootDirectory. The native
        // rename operation accepts the already open destination directory.
        #[repr(C)]
        struct IoStatusBlock {
            status: usize,
            information: usize,
        }
        #[link(name = "ntdll")]
        extern "system" {
            fn NtSetInformationFile(
                handle: *mut std::ffi::c_void,
                status: *mut IoStatusBlock,
                information: *const std::ffi::c_void,
                length: u32,
                class: u32,
            ) -> i32;
            fn RtlNtStatusToDosError(status: i32) -> u32;
        }
        let mut status = IoStatusBlock {
            status: 0,
            information: 0,
        };
        let result = NtSetInformationFile(
            native.as_raw_handle(),
            &mut status,
            info.cast(),
            bytes as u32,
            10,
        );
        if result < 0 {
            return Err(std::io::Error::from_raw_os_error(
                RtlNtStatusToDosError(result) as i32,
            ));
        }
    }
    Ok(())
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
pub(crate) fn rename_new(
    _parent: &Dir,
    _source: &std::ffi::OsStr,
    _target: &std::ffi::OsStr,
) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "Atomic MotionHarness directory import currently supports macOS and Linux",
    ))
}
