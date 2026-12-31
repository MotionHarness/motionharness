use anyhow::{bail, Context, Result};
use fs2::FileExt;
#[cfg(windows)]
use std::path::PathBuf;
use std::{
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io,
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

#[cfg(windows)]
pub fn extended_path(path: &Path) -> PathBuf {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    let absolute = std::path::absolute(path).unwrap_or_else(|_| path.to_owned());
    let wide: Vec<u16> = absolute.as_os_str().encode_wide().collect();
    let verbatim = [b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
    let unc = [b'\\' as u16, b'\\' as u16];
    if wide.starts_with(&verbatim) || !absolute.is_absolute() {
        return absolute;
    }
    let mut out = Vec::with_capacity(wide.len() + 8);
    if let Some(rest) = wide.strip_prefix(&unc) {
        out.extend(r"\\?\UNC\".encode_utf16());
        out.extend_from_slice(rest);
    } else {
        out.extend_from_slice(&verbatim);
        out.extend_from_slice(&wide);
    }
    PathBuf::from(OsString::from_wide(&out))
}

#[cfg(windows)]
pub fn is_remote_path(path: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    let absolute = std::path::absolute(path).unwrap_or_else(|_| path.to_owned());
    let text = absolute.to_string_lossy();
    if text.starts_with(r"\\?\UNC\") || (text.starts_with(r"\\") && !text.starts_with(r"\\?\")) {
        return true;
    }
    let stripped = text.strip_prefix(r"\\?\").unwrap_or(&text);
    let bytes = stripped.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        let root: Vec<u16> = OsStr::new(&format!("{}:\\", bytes[0] as char))
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        return unsafe { GetDriveTypeW(root.as_ptr()) } == 4;
    }
    false
}

pub fn is_network_path(path: &Path) -> bool {
    #[cfg(windows)]
    {
        if is_remote_path(path) {
            return true;
        }
        let existing = path
            .ancestors()
            .find(|candidate| candidate.exists())
            .unwrap_or(path);
        fs::canonicalize(existing).is_ok_and(|resolved| is_remote_path(&resolved))
    }
    #[cfg(target_os = "macos")]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        let existing = path
            .ancestors()
            .find(|candidate| candidate.exists())
            .unwrap_or(path);
        let Ok(c_path) = CString::new(existing.as_os_str().as_bytes()) else {
            return false;
        };
        let mut stat: libc::statfs = unsafe { std::mem::zeroed() };
        if unsafe { libc::statfs(c_path.as_ptr(), &mut stat) } != 0 {
            return false;
        }
        (stat.f_flags & libc::MNT_LOCAL as u32) == 0
    }
    #[cfg(target_os = "linux")]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        let existing = path
            .ancestors()
            .find(|candidate| candidate.exists())
            .unwrap_or(path);
        let Ok(c_path) = CString::new(existing.as_os_str().as_bytes()) else {
            return false;
        };
        let mut stat: libc::statfs = unsafe { std::mem::zeroed() };
        if unsafe { libc::statfs(c_path.as_ptr(), &mut stat) } != 0 {
            return false;
        }
        matches!(
            (stat.f_type as u64) & 0xFFFF_FFFF,
            0x6969
                | 0xFF534D42
                | 0xFE534D42
                | 0x517B
                | 0x01021997
                | 0x5346414F
                | 0x564C
                | 0x65735546
        )
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = path;
        false
    }
}

#[cfg(windows)]
pub fn handle_path(handle: std::os::windows::io::RawHandle) -> io::Result<PathBuf> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFinalPathNameByHandleW, FILE_NAME_NORMALIZED,
    };
    let mut buf = vec![0u16; 260];
    loop {
        let len = unsafe {
            GetFinalPathNameByHandleW(
                handle,
                buf.as_mut_ptr(),
                buf.len() as u32,
                FILE_NAME_NORMALIZED,
            )
        };
        if len == 0 {
            return Err(io::Error::last_os_error());
        }
        let len = len as usize;
        if len < buf.len() {
            return Ok(PathBuf::from(OsString::from_wide(&buf[..len])));
        }
        buf.resize(len + 1, 0);
    }
}

#[cfg(windows)]
pub fn open_directory_handle(path: &Path) -> io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
        FILE_SHARE_READ, FILE_SHARE_WRITE,
    };
    OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(extended_path(path))
}

#[cfg(windows)]
pub fn create_new_no_follow(path: &Path) -> io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(extended_path(path))
}

pub fn file_identity(path: &Path) -> io::Result<Option<String>> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let meta = fs::metadata(path)?;
        Ok(Some(format!("unix:{}:{}", meta.dev(), meta.ino())))
    }
    #[cfg(windows)]
    {
        use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS,
            FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        };
        let file = OpenOptions::new()
            .access_mode(0)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(extended_path(path))?;
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Ok(None);
        }
        let index = ((info.nFileIndexHigh as u64) << 32) | (info.nFileIndexLow as u64);
        if index == 0 {
            return Ok(None);
        }
        Ok(Some(format!("win:{}:{index}", info.dwVolumeSerialNumber)))
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = path;
        Ok(None)
    }
}

pub fn is_hardlinked(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        fs::symlink_metadata(path)
            .is_ok_and(|meta| meta.file_type().is_file() && meta.nlink() > 1)
    }
    #[cfg(windows)]
    {
        use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_FLAG_OPEN_REPARSE_POINT,
            FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        };
        let Ok(meta) = fs::symlink_metadata(path) else {
            return false;
        };
        if !meta.file_type().is_file() || is_link(&meta) {
            return false;
        }
        let Ok(file) = OpenOptions::new()
            .access_mode(0)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(extended_path(path))
        else {
            return false;
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) != 0 };
        ok && info.nNumberOfLinks > 1
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = path;
        false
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

pub fn is_unsupported_sync_error(error: &io::Error) -> bool {
    if error.kind() == io::ErrorKind::Unsupported {
        return true;
    }
    #[cfg(unix)]
    {
        error.raw_os_error().is_some_and(|code| {
            code == libc::ENOTSUP
                || code == libc::EOPNOTSUPP
                || code == libc::ENOTTY
                || code == libc::EINVAL
                || code == libc::ENOSYS
        })
    }
    #[cfg(windows)]
    {
        matches!(error.raw_os_error(), Some(1 | 50))
    }
    #[cfg(not(any(unix, windows)))]
    {
        false
    }
}

pub fn is_unsupported_hard_link_error(error: &io::Error) -> bool {
    if error.kind() == io::ErrorKind::Unsupported {
        return true;
    }
    #[cfg(unix)]
    {
        error.raw_os_error().is_some_and(|code| {
            code == libc::ENOTSUP
                || code == libc::EOPNOTSUPP
                || code == libc::ENOSYS
                || code == libc::EXDEV
                || code == libc::EPERM
                || code == libc::EINVAL
        })
    }
    #[cfg(windows)]
    {
        matches!(error.raw_os_error(), Some(1 | 17 | 50))
    }
    #[cfg(not(any(unix, windows)))]
    {
        false
    }
}

pub fn is_unsupported_lock_error(error: &io::Error) -> bool {
    if error.kind() == io::ErrorKind::Unsupported {
        return true;
    }
    #[cfg(unix)]
    {
        error.raw_os_error().is_some_and(|code| {
            code == libc::ENOTSUP
                || code == libc::EOPNOTSUPP
                || code == libc::ENOSYS
                || code == libc::ENOLCK
        })
    }
    #[cfg(windows)]
    {
        matches!(error.raw_os_error(), Some(1 | 50))
    }
    #[cfg(not(any(unix, windows)))]
    {
        false
    }
}

pub fn is_unsupported_symlink_error(error: &io::Error) -> bool {
    if error.kind() == io::ErrorKind::Unsupported {
        return true;
    }
    #[cfg(unix)]
    {
        error.raw_os_error().is_some_and(|code| {
            code == libc::ENOTSUP
                || code == libc::EOPNOTSUPP
                || code == libc::ENOSYS
        })
    }
    #[cfg(windows)]
    {
        matches!(error.raw_os_error(), Some(1 | 50 | 1314 | 4390 | 4392))
    }
    #[cfg(not(any(unix, windows)))]
    {
        false
    }
}

pub fn is_unsupported_permissions_error(error: &io::Error) -> bool {
    if error.kind() == io::ErrorKind::Unsupported {
        return true;
    }
    #[cfg(unix)]
    {
        error.raw_os_error().is_some_and(|code| {
            code == libc::ENOTSUP
                || code == libc::EOPNOTSUPP
                || code == libc::ENOSYS
                || code == libc::EINVAL
                || code == libc::EPERM
        })
    }
    #[cfg(windows)]
    {
        matches!(error.raw_os_error(), Some(1 | 50))
    }
    #[cfg(not(any(unix, windows)))]
    {
        false
    }
}

fn is_unsupported_rename_excl_error(error: &io::Error) -> bool {
    if error.kind() == io::ErrorKind::Unsupported {
        return true;
    }
    #[cfg(unix)]
    {
        error.raw_os_error().is_some_and(|code| {
            code == libc::ENOTSUP
                || code == libc::EOPNOTSUPP
                || code == libc::EINVAL
                || code == libc::ENOSYS
        })
    }
    #[cfg(windows)]
    {
        matches!(error.raw_os_error(), Some(1 | 50 | 87))
    }
    #[cfg(not(any(unix, windows)))]
    {
        false
    }
}

pub fn sync_file(file: &File) -> io::Result<()> {
    #[cfg(target_vendor = "apple")]
    {
        use std::os::fd::AsRawFd;
        let fd = file.as_raw_fd();
        loop {
            if unsafe { libc::fcntl(fd, libc::F_FULLFSYNC) } == 0 {
                return Ok(());
            }
            let error = io::Error::last_os_error();
            if error.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            if !is_unsupported_sync_error(&error) {
                return Err(error);
            }
            break;
        }
        loop {
            if unsafe { libc::fsync(fd) } == 0 {
                return Ok(());
            }
            let error = io::Error::last_os_error();
            if error.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            if is_unsupported_sync_error(&error) {
                return Ok(());
            }
            return Err(error);
        }
    }
    #[cfg(not(target_vendor = "apple"))]
    {
        match file.sync_all() {
            Ok(()) => Ok(()),
            Err(error) if is_unsupported_sync_error(&error) => Ok(()),
            Err(error) => Err(error),
        }
    }
}

pub fn sync_directory(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        let file = match File::open(path) {
            Ok(file) => file,
            Err(error) if is_unsupported_sync_error(&error) => return Ok(()),
            Err(error) => return Err(error),
        };
        sync_file(&file)
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        Ok(())
    }
}

pub fn lock_file(path: &Path) -> Result<File> {
    let file = open_lock_file(path)?;
    validate_lock_file(path, file)
}

pub fn project_lock_file(path: &Path) -> Result<File> {
    let file = open_lock_file(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || is_link(&metadata) {
        bail!("Invalid project lock: {}", path.display());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.nlink() > 1 {
            bail!("Invalid project lock: {}", path.display());
        }
    }
    Ok(file)
}

fn open_lock_file(path: &Path) -> Result<File> {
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
    options
        .open(path)
        .with_context(|| format!("Cannot open lock file {}", path.display()))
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
        let error = std::io::Error::last_os_error();
        if !is_unsupported_rename_excl_error(&error) {
            return Err(error);
        }
        let mut stat: libc::stat = unsafe { std::mem::zeroed() };
        let stat_result = unsafe {
            libc::fstatat(
                parent.as_raw_fd(),
                target.as_ptr(),
                &mut stat,
                libc::AT_SYMLINK_NOFOLLOW,
            )
        };
        if stat_result == 0 {
            return Err(std::io::Error::from_raw_os_error(libc::EEXIST));
        }
        let stat_error = std::io::Error::last_os_error();
        if stat_error.kind() != std::io::ErrorKind::NotFound {
            return Err(stat_error);
        }
        let fallback = unsafe {
            libc::renameat(
                parent.as_raw_fd(),
                source.as_ptr(),
                parent.as_raw_fd(),
                target.as_ptr(),
            )
        };
        if fallback != 0 {
            return Err(std::io::Error::last_os_error());
        }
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
            let error = std::io::Error::from_raw_os_error(RtlNtStatusToDosError(result) as i32);
            if !is_unsupported_rename_excl_error(&error) {
                return Err(error);
            }
            drop(native);
            let parent_path = handle_path(parent.as_raw_handle())?;
            let source_path = parent_path.join(source);
            let target_path = parent_path.join(target);
            match fs::symlink_metadata(&target_path) {
                Ok(_) => {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::AlreadyExists,
                        "target already exists",
                    ));
                }
                Err(meta_error) if meta_error.kind() == std::io::ErrorKind::NotFound => {}
                Err(meta_error) => return Err(meta_error),
            }
            return fs::rename(&source_path, &target_path);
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

fn copy_to_new_file(source: &Path, target: &Path) -> io::Result<()> {
    let mut reader = File::open(source)?;
    let mut writer = OpenOptions::new().write(true).create_new(true).open(target)?;
    if let Err(error) = io::copy(&mut reader, &mut writer).and_then(|_| sync_file(&writer)) {
        drop(writer);
        let _ = fs::remove_file(target);
        return Err(error);
    }
    Ok(())
}

pub fn persist_path_noclobber(temp: tempfile::TempPath, target: &Path) -> io::Result<()> {
    match temp.persist_noclobber(target) {
        Ok(()) => Ok(()),
        Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => Err(error.error),
        Err(error) if is_unsupported_hard_link_error(&error.error) => {
            let temp_path = error.path;
            let same_parent = temp_path.parent().is_some() && temp_path.parent() == target.parent();
            if same_parent {
                if let (Some(parent_dir), Some(src_name), Some(dst_name)) =
                    (target.parent(), temp_path.file_name(), target.file_name())
                {
                    let parent =
                        cap_std::fs::Dir::open_ambient_dir(parent_dir, cap_std::ambient_authority())?;
                    match rename_new(&parent, src_name, dst_name) {
                        Ok(()) => {
                            let _ = temp_path.keep();
                            return Ok(());
                        }
                        Err(rename_error)
                            if rename_error.kind() == io::ErrorKind::AlreadyExists =>
                        {
                            return Err(rename_error);
                        }
                        Err(rename_error) if is_unsupported_hard_link_error(&rename_error) => {}
                        Err(rename_error) => return Err(rename_error),
                    }
                }
            }
            copy_to_new_file(&temp_path, target)
        }
        Err(error) => Err(error.error),
    }
}

pub fn persist_file_noclobber(temp: tempfile::NamedTempFile, target: &Path) -> io::Result<()> {
    persist_path_noclobber(temp.into_temp_path(), target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn sync_file_and_directory_succeed() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("sample.txt");
        let mut file = File::create(&path)?;
        file.write_all(b"payload")?;
        sync_file(&file)?;
        sync_directory(dir.path())?;
        assert!(!is_network_path(&path));
        Ok(())
    }

    #[test]
    fn persist_file_noclobber_creates_once_and_rejects_existing() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let target = dir.path().join("output.bin");
        let mut first = tempfile::NamedTempFile::new_in(dir.path())?;
        first.write_all(b"v1")?;
        sync_file(first.as_file())?;
        persist_file_noclobber(first, &target)?;
        assert_eq!(fs::read(&target)?, b"v1");

        let mut second = tempfile::NamedTempFile::new_in(dir.path())?;
        second.write_all(b"v2")?;
        let error = persist_file_noclobber(second, &target).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(&target)?, b"v1");
        Ok(())
    }

    #[test]
    fn project_lock_file_allows_shared_mode_and_rejects_links() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let lock_path = dir.path().join("writer.lock");
        let lock = project_lock_file(&lock_path)?;
        drop(lock);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&lock_path, fs::Permissions::from_mode(0o777))?;
            let reopened = project_lock_file(&lock_path)?;
            drop(reopened);

            let alias = dir.path().join("writer-alias.lock");
            fs::hard_link(&lock_path, &alias)?;
            assert!(project_lock_file(&lock_path).is_err());
            fs::remove_file(&alias)?;

            let sym = dir.path().join("writer-sym.lock");
            std::os::unix::fs::symlink(&lock_path, &sym)?;
            assert!(project_lock_file(&sym).is_err());
        }
        Ok(())
    }

    #[test]
    fn unsupported_error_classifiers_cover_network_fs_codes() {
        assert!(is_unsupported_sync_error(&io::Error::new(
            io::ErrorKind::Unsupported,
            "unsupported"
        )));
        assert!(is_unsupported_hard_link_error(&io::Error::new(
            io::ErrorKind::Unsupported,
            "unsupported"
        )));
        assert!(is_unsupported_lock_error(&io::Error::new(
            io::ErrorKind::Unsupported,
            "unsupported"
        )));
        assert!(is_unsupported_symlink_error(&io::Error::new(
            io::ErrorKind::Unsupported,
            "unsupported"
        )));
        assert!(is_unsupported_permissions_error(&io::Error::new(
            io::ErrorKind::Unsupported,
            "unsupported"
        )));
        #[cfg(unix)]
        {
            assert!(is_unsupported_sync_error(&io::Error::from_raw_os_error(
                libc::ENOTSUP
            )));
            assert!(is_unsupported_sync_error(&io::Error::from_raw_os_error(
                libc::ENOTTY
            )));
            assert!(is_unsupported_hard_link_error(
                &io::Error::from_raw_os_error(libc::ENOTSUP)
            ));
            assert!(is_unsupported_rename_excl_error(
                &io::Error::from_raw_os_error(libc::ENOTSUP)
            ));
            assert!(!is_unsupported_sync_error(&io::Error::from_raw_os_error(
                libc::EIO
            )));
            assert!(!is_unsupported_sync_error(&io::Error::from_raw_os_error(
                libc::ENOSPC
            )));
        }
        #[cfg(windows)]
        {
            assert!(is_unsupported_sync_error(&io::Error::from_raw_os_error(50)));
            assert!(is_unsupported_symlink_error(&io::Error::from_raw_os_error(
                1314
            )));
            assert!(is_unsupported_symlink_error(&io::Error::from_raw_os_error(
                50
            )));
            assert!(!is_unsupported_sync_error(&io::Error::from_raw_os_error(
                112
            )));
        }
    }
}
