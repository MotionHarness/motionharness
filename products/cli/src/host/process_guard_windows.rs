//! A separate guard owns the Job handle and watches its parent by handle.
//! The worker is suspended until assigned, so descendants cannot escape cleanup.
use crate::platform::windows::Handle;
use anyhow::{bail, Context, Result};
use std::{
    ffi::{OsStr, OsString},
    os::windows::{io::AsRawHandle, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::*,
    System::{Diagnostics::ToolHelp::*, JobObjects::*, Threading::*},
};

pub fn enable() {}
pub struct PreparedCommand {
    command: tokio::process::Command,
}
impl std::ops::Deref for PreparedCommand {
    type Target = tokio::process::Command;
    fn deref(&self) -> &Self::Target {
        &self.command
    }
}
impl std::ops::DerefMut for PreparedCommand {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.command
    }
}

fn is_node(program: &OsStr) -> bool {
    matches!(
        Path::new(program)
            .file_name()
            .and_then(|name| name.to_str())
            .map(|name| name.to_ascii_lowercase())
            .as_deref(),
        Some("node" | "node.exe")
    )
}

/// Node 22.7–24.20 resolves a `\\?\` script path by calling `lstat` on the bare
/// drive (`C:`), which fails with EISDIR. Win32 still accepts the plain path.
fn strip_verbatim(value: &str) -> Option<String> {
    let rest = value.strip_prefix(r"\\?\")?;
    Some(match rest.strip_prefix(r"UNC\") {
        Some(unc) => format!(r"\\{unc}"),
        None => rest.to_owned(),
    })
}

fn node_script_arguments(program: &OsStr, mut arguments: Vec<OsString>) -> Vec<OsString> {
    if !is_node(program) {
        return arguments;
    }
    if let Some(script) = arguments.first_mut() {
        if let Some(value) = script.to_str() {
            if let Some(plain) = strip_verbatim(value) {
                *script = OsString::from(plain);
            }
        }
    }
    arguments
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_verbatim_prefixes_from_node_script_paths() {
        let args = node_script_arguments(
            OsStr::new(r"C:\Program Files\nodejs\node.exe"),
            vec![
                OsString::from(r"\\?\C:\work\build-tool.mjs"),
                OsString::from(r"\\?\C:\keep-later-args"),
            ],
        );
        assert_eq!(args[0], OsString::from(r"C:\work\build-tool.mjs"));
        assert_eq!(args[1], OsString::from(r"\\?\C:\keep-later-args"));
        assert_eq!(
            strip_verbatim(r"\\?\UNC\server\share\tool.mjs").as_deref(),
            Some(r"\\server\share\tool.mjs")
        );
        assert!(strip_verbatim(r"C:\plain").is_none());
        assert_eq!(
            node_script_arguments(OsStr::new("chrome.exe"), vec![OsString::from(r"\\?\C:\a")]),
            vec![OsString::from(r"\\?\C:\a")]
        );
    }
}

fn node_working_directory(program: &OsStr) -> Option<PathBuf> {
    if !is_node(program) {
        return None;
    }
    let cwd = std::env::current_dir().ok()?;
    strip_verbatim(&cwd.to_string_lossy()).map(PathBuf::from)
}

pub fn command(program: impl AsRef<OsStr>) -> Result<PreparedCommand> {
    let current = std::env::current_exe()?;
    let helper = if current
        .parent()
        .is_some_and(|parent| parent.ends_with("deps"))
    {
        current.parent().unwrap().parent().unwrap().join("MotionHarness.exe")
    } else {
        current
    };
    let mut command = tokio::process::Command::new(helper);
    command
        .arg("--internal-process-guard")
        .arg(std::process::id().to_string())
        .arg(program);
    command.creation_flags(CREATE_NO_WINDOW);
    Ok(PreparedCommand { command })
}

pub fn run(args: &[OsString]) -> Result<i32> {
    let pid = args
        .first()
        .and_then(|s| s.to_str())
        .context("Missing parent PID")?
        .parse::<u32>()?;
    if args.len() < 2 {
        bail!("Missing guarded executable");
    }
    unsafe {
        let parent = OpenProcess(0x00100000, 0, pid);
        if parent.is_null() {
            bail!("Process owner exited before guard startup");
        }
        let parent = Handle(parent);
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return Err(std::io::Error::last_os_error().into());
        }
        let job = Handle(job);
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job.0,
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            std::mem::size_of_val(&limits) as u32,
        ) == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        let (program, arguments) = crate::platform::command_line(&args[1], &args[2..])?;
        let mut command = Command::new(&program);
        if let Some(directory) = node_working_directory(&program) {
            command.current_dir(directory);
        }
        let mut child = command
            .args(node_script_arguments(&program, arguments))
            .stdin(Stdio::inherit())
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit())
            .creation_flags(CREATE_SUSPENDED | CREATE_NO_WINDOW)
            .spawn()
            .context("Could not start guarded subprocess")?;
        let attached = (|| {
            if AssignProcessToJobObject(job.0, child.as_raw_handle()) == 0 {
                return Err(std::io::Error::last_os_error().into());
            }
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return Err(std::io::Error::last_os_error().into());
            }
            let snapshot = Handle(snapshot);
            let mut entry: THREADENTRY32 = std::mem::zeroed();
            entry.dwSize = std::mem::size_of_val(&entry) as u32;
            let mut found = Thread32First(snapshot.0, &mut entry);
            while found != 0 {
                if entry.th32OwnerProcessID == child.id() {
                    let thread = OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID);
                    if thread.is_null() {
                        return Err(std::io::Error::last_os_error().into());
                    }
                    let thread = Handle(thread);
                    if ResumeThread(thread.0) == u32::MAX {
                        return Err(std::io::Error::last_os_error().into());
                    }
                    return Ok(());
                }
                found = Thread32Next(snapshot.0, &mut entry);
            }
            bail!("Cannot resume guarded subprocess");
        })();
        if let Err(error) = attached {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        loop {
            if let Some(status) = child.try_wait()? {
                return Ok(status.code().unwrap_or(1));
            }
            if WaitForSingleObject(parent.0, 25) == WAIT_OBJECT_0 {
                TerminateJobObject(job.0, 1);
                let _ = child.wait();
                return Ok(1);
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}
