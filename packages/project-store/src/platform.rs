use anyhow::{bail, Context, Result};
use std::{
    fs::{self, File, OpenOptions},
    path::Path,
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
