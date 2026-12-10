use anyhow::{bail, Context, Result};
use std::{
    fs::{self, File, OpenOptions},
    path::{Path, PathBuf},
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

pub fn private_directory(path: &Path) -> Result<()> {
    #[cfg(windows)]
    {
        fs::create_dir_all(path)
            .with_context(|| format!("Cannot create private directory {}", path.display()))?;
        Ok(())
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, MetadataExt};
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(path)
            .with_context(|| format!("Cannot create private directory {}", path.display()))?;
        let stat = fs::symlink_metadata(path)?;
        if !stat.is_dir() || stat.uid() != unsafe { libc::geteuid() } || stat.mode() & 0o077 != 0 {
            bail!(
                "Directory must be private and owned by this user: {}",
                path.display()
            );
        }
        Ok(())
    }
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

pub fn lock_file_in_private_directory(path: &Path) -> Result<File> {
    lock_file(path)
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

pub fn process_alive(pid: u32) -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
        use windows_sys::Win32::System::Threading::{
            GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return false;
            }
            let mut code = 0u32;
            let alive = GetExitCodeProcess(handle, &mut code) != 0 && code == STILL_ACTIVE as u32;
            CloseHandle(handle);
            alive
        }
    }
    #[cfg(unix)]
    {
        (unsafe { libc::kill(pid as i32, 0) }) == 0
            || std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
    }
}

pub fn sync_directory(path: &Path) -> Result<()> {
    #[cfg(unix)]
    File::open(path)?.sync_all()?;
    #[cfg(windows)]
    let _ = path;
    Ok(())
}

pub fn link_directory(source: &Path, target: &Path) -> Result<()> {
    #[cfg(windows)]
    if source.exists() {
        junction::create(source, target)?;
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(source, target)?;
    Ok(())
}

pub fn simplified(path: &Path) -> PathBuf {
    let simplified = dunce::simplified(path);
    #[cfg(windows)]
    if let Some(std::path::Component::Prefix(prefix)) = simplified.components().next() {
        if matches!(prefix.kind(), std::path::Prefix::VerbatimUNC(_, _)) {
            if let Some(text) = simplified.to_str() {
                let unc = format!(r"\\{}", &text[8..]);
                if unc.encode_utf16().count() < 248 {
                    return PathBuf::from(unc);
                }
            }
        }
    }
    simplified.to_path_buf()
}

pub fn canonicalize(path: &Path) -> std::io::Result<PathBuf> {
    Ok(simplified(&dunce::canonicalize(path)?))
}

pub fn strip_within(path: &Path, root: &Path) -> Option<PathBuf> {
    if let Ok(relative) = path.strip_prefix(root) {
        return Some(relative.to_path_buf());
    }
    #[cfg(windows)]
    if let (Ok(verbatim_path), Ok(verbatim_root)) = (fs::canonicalize(path), fs::canonicalize(root))
    {
        if let Ok(relative) = verbatim_path.strip_prefix(&verbatim_root) {
            return Some(relative.to_path_buf());
        }
    }
    None
}

pub fn is_within(path: &Path, root: &Path) -> bool {
    strip_within(path, root).is_some()
}

pub fn portable_path(path: &Path) -> Result<String> {
    Ok(path
        .to_str()
        .context("Path must be UTF-8")?
        .replace(std::path::MAIN_SEPARATOR, "/"))
}

pub fn validate_relative(path: &str) -> Result<()> {
    #[cfg(windows)]
    for part in path.split('/') {
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        if part.ends_with([' ', '.'])
            || part.chars().any(|c| c < ' ' || "<>:\"|?*".contains(c))
            || ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"].contains(&stem.as_str())
            || stem
                .strip_prefix("COM")
                .or_else(|| stem.strip_prefix("LPT"))
                .is_some_and(|suffix| {
                    ["1", "2", "3", "4", "5", "6", "7", "8", "9", "¹", "²", "³"].contains(&suffix)
                })
        {
            bail!(
                "Filename cannot be written on Windows: {path}. Rename the file before importing."
            );
        }
    }
    #[cfg(unix)]
    let _ = path;
    Ok(())
}

pub fn lock_contended(error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::WouldBlock
        || cfg!(windows) && error.raw_os_error() == Some(33)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub fn rename_new(
    parent: &cap_std::fs::Dir,
    source: &std::ffi::OsStr,
    target: &std::ffi::OsStr,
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
    source: &std::ffi::OsStr,
    target: &std::ffi::OsStr,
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
    _source: &std::ffi::OsStr,
    _target: &std::ffi::OsStr,
) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "Atomic MotionHarness directory import currently supports macOS, Linux and Windows",
    ))
}

#[cfg(windows)]
pub fn replace_file(source: &Path, target: &Path) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };
    let encode = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect::<Vec<_>>()
    };
    let source_wide = encode(source);
    let target_wide = encode(target);
    let ok = unsafe {
        MoveFileExW(
            source_wide.as_ptr(),
            target_wide.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error())
            .with_context(|| format!("Replace {}", target.display()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonicalize_and_is_within_resolve_nested_and_reject_outside() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = canonicalize(dir.path())?;
        let nested = root.join("src").join("scene.ts");
        fs::create_dir_all(nested.parent().unwrap())?;
        fs::write(&nested, "export {};\n")?;
        let resolved = canonicalize(&nested)?;
        assert!(is_within(&resolved, &root));
        assert_eq!(
            portable_path(&strip_within(&resolved, &root).unwrap())?,
            "src/scene.ts"
        );
        let outside = tempfile::tempdir()?;
        assert!(!is_within(&canonicalize(outside.path())?, &root));
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn simplified_strips_safe_verbatim_prefixes_and_preserves_long_paths() {
        assert_eq!(
            simplified(Path::new(r"\\?\C:\中文 space\scene.js")),
            PathBuf::from(r"C:\中文 space\scene.js")
        );
        assert_eq!(
            simplified(Path::new(r"\\?\UNC\server\share\scene.js")),
            PathBuf::from(r"\\server\share\scene.js")
        );
        let long_path = format!(r"\\?\C:\{}", "a".repeat(260));
        assert_eq!(simplified(Path::new(&long_path)), PathBuf::from(&long_path));
    }
}
