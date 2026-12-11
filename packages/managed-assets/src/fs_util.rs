use anyhow::{bail, Context, Result};
use fs2::FileExt;
use std::{
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

pub fn is_link(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(unix)]
    {
        metadata.is_symlink()
    }
}

pub fn ensure_directory(path: &Path, strict_private: bool) -> Result<()> {
    #[cfg(windows)]
    {
        let _ = strict_private;
        fs::create_dir_all(path)
            .with_context(|| format!("Cannot create managed directory {}", path.display()))?;
        let stat = fs::symlink_metadata(path)?;
        if !stat.is_dir() || is_link(&stat) {
            bail!(
                "Managed directory must not be a link: {}",
                path.display()
            );
        }
        Ok(())
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, MetadataExt};
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(path)
            .with_context(|| format!("Cannot create managed directory {}", path.display()))?;
        let stat = fs::symlink_metadata(path)?;
        if !stat.is_dir() || stat.is_symlink() || stat.uid() != unsafe { libc::geteuid() } {
            bail!(
                "Directory must be owned by this user and not a symlink: {}",
                path.display()
            );
        }
        if strict_private && stat.mode() & 0o077 != 0 {
            bail!(
                "Directory must be private and owned by this user: {}",
                path.display()
            );
        }
        Ok(())
    }
}

pub fn private_directory(path: &Path) -> Result<()> {
    ensure_directory(path, true)
}

pub fn lock_file(path: &Path) -> Result<File> {
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000);
    }
    let file = options
        .open(path)
        .with_context(|| format!("Cannot open lock file {}", path.display()))?;
    validate_lock_file(path, file)
}

fn validate_lock_file(path: &Path, file: File) -> Result<File> {
    let metadata = file.metadata()?;
    if !metadata.is_file() || is_link(&metadata) {
        bail!("Invalid private lock: {}", path.display());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.uid() != unsafe { libc::geteuid() }
            || metadata.mode() & 0o077 != 0
            || metadata.nlink() != 1
        {
            bail!("Invalid private lock");
        }
    }
    Ok(file)
}

pub fn lock_contended(error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::WouldBlock
        || cfg!(windows) && error.raw_os_error() == Some(33)
}

pub fn acquire_lock(
    path: &Path,
    deadline: Option<Instant>,
    cancel: &AtomicBool,
    check_cancel: impl Fn() -> Result<()>,
) -> Result<File> {
    let file = lock_file(path)
        .with_context(|| format!("Open managed asset lock {}", path.display()))?;
    loop {
        if cancel.load(Ordering::Relaxed) {
            bail!("Managed asset operation cancelled");
        }
        check_cancel()?;
        if let Some(limit) = deadline {
            if Instant::now() >= limit {
                bail!("Timed out waiting for managed asset lock {}", path.display());
            }
        }
        match file.try_lock_exclusive() {
            Ok(()) => return Ok(file),
            Err(error)
                if lock_contended(&error) || error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error.into()),
        }
        thread::sleep(Duration::from_millis(20));
    }
}

pub fn is_usable_executable(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|metadata| {
        #[cfg(unix)]
        let executable = {
            use std::os::unix::fs::PermissionsExt;
            metadata.permissions().mode() & 0o111 != 0
        };
        #[cfg(windows)]
        let executable = path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"));
        metadata.is_file() && executable
    })
}

pub fn create_staging_dir(parent: &Path, prefix: &str) -> Result<tempfile::TempDir> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        Ok(tempfile::Builder::new()
            .prefix(prefix)
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir_in(parent)?)
    }
    #[cfg(windows)]
    {
        Ok(tempfile::Builder::new().prefix(prefix).tempdir_in(parent)?)
    }
}

pub fn hardlink_or_copy_tree(
    source_root: &Path,
    destination_root: &Path,
    skip_filename: Option<&str>,
    cancel: &AtomicBool,
) -> Result<()> {
    copy_tree_recursive(
        source_root,
        source_root,
        destination_root,
        skip_filename,
        cancel,
    )
}

fn copy_tree_recursive(
    source_root: &Path,
    current_source: &Path,
    destination_root: &Path,
    skip_filename: Option<&str>,
    cancel: &AtomicBool,
) -> Result<()> {
    for entry in fs::read_dir(current_source)? {
        if cancel.load(Ordering::Relaxed) {
            bail!("Managed asset seed copy cancelled");
        }
        let entry = entry?;
        let path = entry.path();
        let relative = path.strip_prefix(source_root)?;
        if let Some(skip) = skip_filename {
            if relative.as_os_str() == OsStr::new(skip) {
                continue;
            }
        }
        let stat = fs::symlink_metadata(&path)?;
        if is_link(&stat) {
            bail!(
                "Seed directory contains unexpected symlink: {}",
                path.display()
            );
        }
        let destination = destination_root.join(relative);
        if stat.is_dir() {
            fs::create_dir_all(&destination)?;
            copy_tree_recursive(source_root, &path, destination_root, skip_filename, cancel)?;
        } else if stat.is_file() {
            if let Some(parent) = destination.parent() {
                fs::create_dir_all(parent)?;
            }
            if fs::hard_link(&path, &destination).is_err() {
                fs::copy(&path, &destination)?;
                #[cfg(unix)]
                {
                    let _ = fs::set_permissions(&destination, stat.permissions());
                }
            }
        } else {
            bail!(
                "Seed directory contains non-regular entry: {}",
                path.display()
            );
        }
    }
    Ok(())
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub fn rename_new(
    parent: &cap_std::fs::Dir,
    source: &OsStr,
    target: &OsStr,
) -> std::io::Result<()> {
    use std::{
        ffi::CString,
        os::{fd::AsRawFd, unix::ffi::OsStrExt},
    };
    let source = CString::new(source.as_bytes())?;
    let target = CString::new(target.as_bytes())?;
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
pub fn rename_new(
    parent: &cap_std::fs::Dir,
    source: &OsStr,
    target: &OsStr,
) -> std::io::Result<()> {
    use cap_std::fs::{OpenOptions, OpenOptionsExt};
    use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::*;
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
pub fn rename_new(
    _parent: &cap_std::fs::Dir,
    _source: &OsStr,
    _target: &OsStr,
) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "Atomic directory publication supports macOS, Linux, and Windows",
    ))
}
