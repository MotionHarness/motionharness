use anyhow::{bail, Context, Result};
pub use mh_managed_assets::fs_util::{is_link, lock_contended, lock_file, rename_new};
use std::{
    fs::{self, File},
    path::{Path, PathBuf},
};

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

pub fn lock_file_in_private_directory(path: &Path) -> Result<File> {
    lock_file(path)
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
