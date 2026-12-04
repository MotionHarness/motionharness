//! Host-specific mechanisms. Authored projects retain portable paths and semantics.
use anyhow::{bail, Context, Result};
use std::{
    fs::{self, File, OpenOptions},
    path::{Path, PathBuf},
};

#[cfg(windows)]
pub mod windows;
#[cfg(all(test, windows))]
mod windows_tests;

pub fn home() -> Result<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .context("User home is unavailable")
}

pub fn user_directory(purpose: &str, unix_path: &str) -> Result<PathBuf> {
    #[cfg(windows)]
    let path = PathBuf::from(
        std::env::var_os("LOCALAPPDATA")
            .context("LOCALAPPDATA is unavailable; configure the MotionHarness directory explicitly")?,
    )
    .join("mh")
    .join(purpose);
    #[cfg(unix)]
    let path = {
        let _ = purpose;
        home()?.join(unix_path)
    };
    #[cfg(windows)]
    let _ = unix_path;
    if !path.is_absolute() {
        bail!("MotionHarness user directory must be absolute");
    }
    Ok(path)
}

pub fn settings_directory() -> Result<PathBuf> {
    let path = match std::env::var_os("MH_SETTINGS_DIR") {
        Some(path) => PathBuf::from(path),
        None => user_directory("settings", ".config/mh")?,
    };
    if !path.is_absolute() { bail!("MH_SETTINGS_DIR must be absolute"); }
    Ok(path)
}

/// Where a disposable host directory was placed for this process.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StateDirectory {
    pub purpose: &'static str,
    pub path: PathBuf,
    /// "default", "environment" or "fallback".
    pub source: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_from: Option<PathBuf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_reason: Option<String>,
}

fn writable_private_directory(path: &Path) -> Result<()> {
    private_directory(path)?;
    tempfile::Builder::new()
        .prefix(".mh-write-check-")
        .tempfile_in(path)
        .with_context(|| format!("Cannot write in {}", path.display()))?;
    Ok(())
}

/// Check whether `path` (or, before it exists, its nearest existing parent)
/// accepts new files without creating the directory itself.
pub fn probe_writable(path: &Path) -> Result<()> {
    let existing = path.ancestors().find(|candidate| candidate.is_dir()).context("No existing parent directory")?;
    tempfile::Builder::new()
        .prefix(".mh-write-check-")
        .tempfile_in(existing)
        .with_context(|| format!("Cannot write in {}", existing.display()))?;
    Ok(())
}

/// Resolve a directory whose contents the host can rebuild (runtime cache,
/// daemon registration). An explicit environment path is authoritative. When an
/// agent sandbox denies writes to the default location, use a private directory
/// under the process temporary directory instead of failing every command.
/// Settings, credentials and telemetry consent never fall back: a fresh copy
/// would silently replace the user's choices.
pub fn state_directory(purpose: &'static str, variable: &str, default: impl FnOnce() -> Result<PathBuf>) -> Result<StateDirectory> {
    static RESOLVED: std::sync::Mutex<Vec<StateDirectory>> = std::sync::Mutex::new(Vec::new());
    if let Some(path) = std::env::var_os(variable) {
        let path = PathBuf::from(path);
        if !path.is_absolute() { bail!("{variable} must be absolute"); }
        private_directory(&path).with_context(|| format!("Cannot prepare {variable}; choose an absolute writable private directory"))?;
        return Ok(StateDirectory { purpose, path, source: "environment", fallback_from: None, fallback_reason: None });
    }
    let mut resolved = RESOLVED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(found) = resolved.iter().find(|entry| entry.purpose == purpose) {
        return Ok(found.clone());
    }
    let path = default()?;
    let entry = match writable_private_directory(&path) {
        Ok(()) => StateDirectory { purpose, path, source: "default", fallback_from: None, fallback_reason: None },
        Err(error) if crate::sandbox::denied(&error) => {
            // Unix may share /tmp between users; Windows TEMP is per user, and
            // Codex's Windows sandbox gives each sandbox its own writable TEMP.
            #[cfg(unix)]
            let owner = format!("mh-{}", unsafe { libc::geteuid() });
            #[cfg(windows)]
            let owner = "mh".to_owned();
            let fallback = std::env::temp_dir().join(owner).join(purpose);
            writable_private_directory(&fallback)
                .with_context(|| format!("{error:#}; the fallback {} is not writable either", fallback.display()))?;
            eprintln!("MotionHarness: {} is not writable here ({}); using {} for this process. {}.", path.display(), error.root_cause(), fallback.display(), crate::sandbox::DOCTOR_NEXT);
            StateDirectory { purpose, path: fallback, source: "fallback", fallback_from: Some(path), fallback_reason: Some(format!("{error:#}")) }
        }
        Err(error) => return Err(error),
    };
    resolved.push(entry.clone());
    Ok(entry)
}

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

/// Copying or moving a project as an administrator (for example to another
/// drive) can leave `.mh` owned by the Administrators group.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn ownership_hint(path: &Path, account: &str) -> String {
    let path = path.display().to_string();
    let path = path.strip_prefix(r"\\?\").unwrap_or(&path);
    format!("MotionHarness project state directory is owned by another user: {path}. If you copied or moved this project, make your account its owner, then retry: icacls \"{path}\" /setowner \"{account}\" /T")
}

pub fn private_directory(path: &Path) -> Result<()> {
    #[cfg(windows)]
    {
        windows::private_directory(path)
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
    let file = options.open(path).with_context(|| format!("Cannot open lock file {}", path.display()))?;
    validate_lock_file(path, file)
}

// Callers must have already validated the parent. A private file does not
// make a shared parent safe for locking.
pub fn lock_file_in_private_directory(path: &Path) -> Result<File> {
    #[cfg(windows)]
    return windows::open_private_lock(path);
    #[cfg(unix)]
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
    #[cfg(windows)]
    windows::validate_private_handle(&file)?;
    Ok(file)
}

pub fn process_alive(pid: u32) -> bool {
    #[cfg(windows)]
    {
        windows::process_alive(pid)
    }
    #[cfg(unix)]
    {
        (unsafe { libc::kill(pid as i32, 0) }) == 0
            || std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
    }
}

pub fn lock_contended(error: &std::io::Error) -> bool {
    error.raw_os_error() == fs2::lock_contended_error().raw_os_error()
}

pub fn sync_directory(path: &Path) -> Result<()> {
    #[cfg(unix)]
    File::open(path)?.sync_all()?;
    // Windows persists the replacement using a write-through rename. Directory
    // handles do not support the Unix fsync contract.
    #[cfg(windows)]
    let _ = path;
    Ok(())
}

/// Move `source` to the new path `target` without replacing an existing file.
/// `Ok(false)` means no move is possible here (another volume, or a file system
/// without links); the caller copies instead.
pub fn move_new_file(source: &Path, target: &Path) -> Result<bool> {
    #[cfg(windows)]
    let moved = windows::move_new_file(source, target);
    // Link, then unlink: a rename that never replaces (as tempfile's persist_noclobber).
    #[cfg(unix)]
    let moved = match std::fs::hard_link(source, target) {
        Ok(()) => {
            let _ = std::fs::remove_file(source);
            Ok(true)
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Err(error),
        Err(_) => Ok(false),
    };
    match moved {
        Ok(moved) => Ok(moved),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            bail!("Output already exists: {}. Choose a new output path.", target.display())
        }
        Err(error) => Err(error).with_context(|| format!("Save output {}", target.display())),
    }
}

pub fn persist_new_file(temporary: tempfile::NamedTempFile, target: &Path) -> Result<()> {
    #[cfg(windows)]
    let result = windows::publish_file(temporary.path(), target);
    #[cfg(unix)]
    let result: Result<()> = temporary
        .persist_noclobber(target)
        .map(|_| ())
        .map_err(|error| error.error.into());
    match result {
        Ok(()) => Ok(()),
        Err(error) => {
            if error
                .downcast_ref::<std::io::Error>()
                .is_some_and(|error| error.kind() == std::io::ErrorKind::AlreadyExists)
            {
                bail!(
                    "Output already exists: {}. Choose a new output path.",
                    target.display()
                );
            }
            Err(error).with_context(|| format!("Save output {}", target.display()))
        }
    }
}

#[cfg(target_os = "macos")]
fn macos_url_command(url: &str, handler: Option<&Path>, renderer: Option<&Path>) -> std::process::Command {
    let mut command = std::process::Command::new("/usr/bin/open");
    if let Some(app) = handler.filter(|app| {
        renderer.and_then(Path::parent).is_some_and(|dir| dir == app.join("Contents/MacOS"))
    }) {
        // A URL Apple event can activate our headless instance of this very app.
        // Launch Chromium with the URL on its command line so its normal profile
        // receives it, including when a user browser is already running.
        command.arg("-n").arg("-a").arg(app).arg("--args");
    }
    command.arg(url);
    command
}

pub fn open_url(url: &str) -> Result<()> {
    #[cfg(windows)]
    {
        windows::open_url(url)
    }
    #[cfg(unix)]
    {
        #[cfg(target_os = "macos")]
        let mut command = {
            use objc2_app_kit::NSWorkspace;
            use objc2_foundation::{NSString, NSURL};
            let handler = NSURL::URLWithString(&NSString::from_str(url))
                .and_then(|url| NSWorkspace::sharedWorkspace().URLForApplicationToOpenURL(&url))
                .and_then(|app| app.to_file_path()?.canonicalize().ok());
            macos_url_command(url, handler.as_deref(), crate::host::browser::executable().ok().as_deref())
        };
        #[cfg(not(target_os = "macos"))]
        let mut command = {
            let mut command = std::process::Command::new("xdg-open");
            command.arg(url);
            command
        };
        let status = command
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()?;
        if !status.success() {
            bail!("Could not open the default browser");
        }
        Ok(())
    }
}

pub fn reveal_directory(path: &Path) -> Result<()> {
    if !path.is_dir() {
        bail!("Project directory does not exist: {}", path.display());
    }
    #[cfg(windows)]
    {
        windows::reveal_directory(path)
    }
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("/usr/bin/open")
            .arg("-R")
            .arg(path)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()?;
        if !status.success() {
            bail!("Could not reveal project directory in Finder");
        }
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let status = std::process::Command::new("xdg-open")
            .arg(path)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()?;
        if !status.success() {
            bail!("Could not open project directory in file manager");
        }
        Ok(())
    }
}

fn move_to_directory(source: &Path, trash_root: &Path) -> Result<PathBuf> {
    fs::create_dir_all(trash_root)?;
    let base_name = source
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("project");
    let mut target = trash_root.join(base_name);
    if target.exists() {
        target = trash_root.join(format!("{base_name}-{}", uuid::Uuid::new_v4().simple()));
    }
    match fs::rename(source, &target) {
        Ok(()) => Ok(target),
        Err(error) => Err(error).with_context(|| {
            format!(
                "Could not move {} into {}",
                source.display(),
                trash_root.display()
            )
        }),
    }
}

pub fn trash_directory(path: &Path) -> Result<()> {
    if !path.is_dir() {
        bail!("Project directory does not exist: {}", path.display());
    }
    if let Some(override_dir) = std::env::var_os("MH_TRASH_DIR") {
        let override_dir = PathBuf::from(override_dir);
        if !override_dir.is_absolute() {
            bail!("MH_TRASH_DIR must be an absolute path");
        }
        move_to_directory(path, &override_dir)?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        use objc2_foundation::{NSFileManager, NSString, NSURL};
        let path_str = path
            .to_str()
            .context("Project directory path is not valid UTF-8")?;
        let url = NSURL::fileURLWithPath_isDirectory(&NSString::from_str(path_str), true);
        let manager = NSFileManager::defaultManager();
        manager
            .trashItemAtURL_resultingItemURL_error(&url, None)
            .map_err(|error| anyhow::anyhow!("Could not move project to Trash: {error}"))?;
        Ok(())
    }
    #[cfg(windows)]
    {
        windows::trash_directory(path)
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Ok(status) = std::process::Command::new("gio")
            .arg("trash")
            .arg(path)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
        {
            if status.success() {
                return Ok(());
            }
        }
        let data_home = std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .filter(|dir| dir.is_absolute())
            .unwrap_or_else(|| home().unwrap_or_else(|_| PathBuf::from("/tmp")).join(".local/share"));
        let trash = data_home.join("Trash");
        let files_dir = trash.join("files");
        let info_dir = trash.join("info");
        fs::create_dir_all(&files_dir)?;
        fs::create_dir_all(&info_dir)?;
        let moved = move_to_directory(path, &files_dir)?;
        if let Some(name) = moved.file_name().and_then(|name| name.to_str()) {
            let original_path = path.to_string_lossy();
            let encoded = percent_encoding::utf8_percent_encode(
                &original_path,
                percent_encoding::CONTROLS,
            );
            let info = format!("[Trash Info]\nPath={encoded}\n");
            let _ = fs::write(info_dir.join(format!("{name}.trashinfo")), info);
        }
        Ok(())
    }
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
            || stem.strip_prefix("COM").or_else(||stem.strip_prefix("LPT"))
                .is_some_and(|suffix|["1","2","3","4","5","6","7","8","9","¹","²","³"].contains(&suffix))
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

pub fn termination() -> impl std::future::Future<Output = Result<i32>> {
    #[cfg(unix)]
    {
        let interrupt = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt());
        let terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate());
        async move {
            let (mut interrupt, mut terminate) = (interrupt?, terminate?);
            Ok(tokio::select! {_=interrupt.recv()=>libc::SIGINT,_=terminate.recv()=>libc::SIGTERM})
        }
    }
    #[cfg(windows)]
    {
        let interrupt = tokio::signal::windows::ctrl_c();
        let close = tokio::signal::windows::ctrl_close();
        let shutdown = tokio::signal::windows::ctrl_shutdown();
        async move {
            let (mut interrupt, mut close, mut shutdown) = (interrupt?, close?, shutdown?);
            Ok(tokio::select! {_=interrupt.recv()=>libc::SIGINT,_=close.recv()=>libc::SIGTERM,_=shutdown.recv()=>libc::SIGTERM})
        }
    }
}

pub fn command_line(
    program: &std::ffi::OsStr,
    args: &[std::ffi::OsString],
) -> Result<(std::ffi::OsString, Vec<std::ffi::OsString>)> {
    #[cfg(windows)]
    if ["npm", "npm.cmd", "pnpm", "pnpm.cmd"]
        .iter()
        .any(|name| program.eq_ignore_ascii_case(std::ffi::OsStr::new(name)))
    {
        let name = program
            .to_string_lossy()
            .to_ascii_lowercase();
        let name = name.trim_end_matches(".cmd");
        for directory in std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()) {
            if !directory.join(format!("{name}.cmd")).is_file() {
                continue;
            }
            let mut candidates = if name == "npm" {
                vec![
                    "node_modules/npm/bin/npm-cli.js",
                    "node_modules/corepack/dist/npm.js",
                ]
            } else {
                vec![
                    "node_modules/pnpm/bin/pnpm.cjs",
                    "node_modules/corepack/dist/pnpm.js",
                ]
            };
            if fs::read_to_string(directory.join(format!("{name}.cmd")))
                .is_ok_and(|shim| shim.contains("corepack"))
            {
                candidates.reverse();
            }
            for candidate in candidates {
                let script = directory.join(candidate);
                if script.is_file() {
                    let mut arguments = vec![script.into_os_string()];
                    arguments.extend_from_slice(args);
                    let node = directory.join("node.exe");
                    return Ok((
                        if node.is_file() {
                            node.into_os_string()
                        } else {
                            "node.exe".into()
                        },
                        arguments,
                    ));
                }
            }
        }
        bail!("Cannot locate {name}'s JavaScript entry. Install Node/npm or pnpm/Corepack with their standard executable shims.");
    }
    Ok((program.to_owned(), args.to_vec()))
}

pub fn resource_options(options: &mut OpenOptions) {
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
}

pub fn resource_metadata(path: &Path, metadata: &fs::Metadata, mode: Option<u32>) -> Result<()> {
    if is_link(metadata) {
        bail!(
            "Resource cannot be a symlink or reparse point: {}",
            path.display()
        );
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.uid() != unsafe { libc::geteuid() }
            || metadata.is_dir() && metadata.mode() & 0o7777 != 0o700
            || metadata.mode() & 0o022 != 0
            || mode.is_some_and(|mode| metadata.mode() & 0o7777 != mode)
            || metadata.is_file() && metadata.nlink() != 1
        {
            bail!("Resource permissions differ: {}", path.display());
        }
    }
    #[cfg(windows)]
    {
        let _ = mode;
        use std::os::windows::fs::OpenOptionsExt;
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(0x00200000 | 0x02000000)
            .open(path)?;
        windows::validate_private_handle(&file)?;
    }
    Ok(())
}

pub fn resource_mode(file: &File, mode: u32) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(mode))?;
    }
    #[cfg(windows)]
    let _ = (file, mode);
    Ok(())
}

pub fn utc_timestamp() -> String {
    // httpdate already supplies a portable UTC calendar conversion.
    let now = std::time::SystemTime::now();
    let date = httpdate::fmt_http_date(now);
    let months = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let month = months.iter().position(|m| *m == &date[8..11]).unwrap() + 1;
    let millis = now
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .subsec_millis();
    format!(
        "{}-{month:02}-{}T{}.{millis:03}Z",
        &date[12..16],
        &date[5..7],
        &date[17..25]
    )
}

#[cfg(test)]
mod transfer_tests {
    use super::*;

    #[test]
    fn ownership_hint_names_the_directory_and_the_repair_command() {
        let hint = ownership_hint(Path::new(r"\\?\D:\videos\night\.mh"), r"STAR\administrator");
        assert!(hint.contains(r"owned by another user: D:\videos\night\.mh"), "{hint}");
        assert!(hint.ends_with(r#"icacls "D:\videos\night\.mh" /setowner "STAR\administrator" /T"#), "{hint}");
    }

    #[cfg(unix)]
    #[test]
    fn moving_an_artifact_never_replaces_and_reports_impossible_moves() -> Result<()> {
        let root = tempfile::tempdir()?;
        let (source, target) = (root.path().join("artifact.mp4"), root.path().join("out.mp4"));
        fs::write(&source, b"video")?;
        assert!(move_new_file(&source, &target)?);
        assert!(!source.exists());
        assert_eq!(fs::read(&target)?, b"video");
        fs::write(&source, b"second")?;
        assert!(move_new_file(&source, &target).unwrap_err().to_string().contains("Output already exists"));
        assert_eq!(fs::read(&target)?, b"video", "an existing output is never replaced");
        assert!(source.exists());
        // A missing source cannot be linked; the caller then copies and reports the real error.
        assert!(!move_new_file(&root.path().join("missing.mp4"), &root.path().join("other.mp4"))?);
        Ok(())
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_opens_urls_in_the_normal_browser_profile() {
        let app = Path::new("/Applications/Google Chrome.app");
        let renderer = app.join("Contents/MacOS/Google Chrome");
        let other = Path::new("/Applications/Microsoft Edge.app");
        let url = "http://127.0.0.1:8000/studio/project?view=1&frame=2";
        let command = macos_url_command(url, Some(app), Some(&renderer));
        assert_eq!(command.get_args().collect::<Vec<_>>(), ["-n", "-a", app.to_str().unwrap(), "--args", url]);
        for (handler, renderer) in [(Some(other), Some(renderer.as_path())), (Some(app), None), (None, None)] {
            let command = macos_url_command(url, handler, renderer);
            assert_eq!(command.get_args().collect::<Vec<_>>(), [url]);
        }
    }
}
