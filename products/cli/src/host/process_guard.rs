//! A lease-backed owner for a daemon subprocess. Its child remains waitable
//! until the process group is cleaned, so a recycled PID is never targeted.
use anyhow::{bail, Context, Result};
use std::{
    ffi::OsString,
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::{
            net::UnixStream,
            process::{CommandExt, ExitStatusExt},
        },
    },
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use tokio::io::AsyncReadExt;

pub fn run(args: &[OsString]) -> Result<i32> {
    let fd: i32 = args
        .first()
        .and_then(|value| value.to_str())
        .context("Missing process lease")?
        .parse()?;
    if fd < 3 || args.len() < 2 {
        bail!("Invalid process guard arguments");
    }
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFD) };
    if flags < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    if unsafe { libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC) } < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    let lease = unsafe { UnixStream::from_raw_fd(fd) };
    let mut command = Command::new(&args[1]);
    command.args(&args[2..]).stdin(Stdio::inherit()).stdout(Stdio::inherit()).stderr(Stdio::inherit());
    supervise(command, lease, || Ok(()))
}

/// Retain caller-owned resources until the child's process group is cleaned.
/// Normal guards use a no-op callback; bridge supervisors confirm startup here.
pub(crate) fn supervise<F>(mut command: Command, lease: UnixStream, after_spawn: F) -> Result<i32>
where F: FnOnce() -> Result<()> {
    // Confirm the descriptor is a connected Unix socket before spawning work.
    lease.peer_addr()?;
    lease.set_nonblocking(true)?;
    tokio::runtime::Builder::new_current_thread().enable_all().build()?.block_on(async {
        let mut lease = tokio::net::UnixStream::from_std(lease)?;
        let mut interrupt = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt())?;
        let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
        let mut children = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::child())?;
        command.process_group(0);
        let mut child = command.spawn().context("Could not start guarded subprocess")?;
        let pid = child.id() as i32;
        let signal = |signal| unsafe { libc::kill(-pid, signal); };
        let outcome = async {
            // Handshake failures take the same owned-group cleanup path.
            after_spawn()?;
            let mut grace: Option<Instant> = None;
            let mut byte = [0u8];
            loop {
                let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
                if unsafe { libc::waitid(libc::P_PID, pid as libc::id_t, &mut info, libc::WEXITED | libc::WNOHANG | libc::WNOWAIT) } < 0 {
                    let error = std::io::Error::last_os_error();
                    if error.kind() != std::io::ErrorKind::Interrupted { return Err(error.into()); }
                } else if unsafe { info.si_pid() } == pid { break; }
                if grace.is_some_and(|since| since.elapsed() >= Duration::from_secs(2)) { break; }
                let deadline = grace.map(|since| since + Duration::from_secs(2));
                tokio::select! {
                    // EOF also arrives after an uncatchable daemon SIGKILL.
                    _ = lease.read(&mut byte) => break,
                    _ = interrupt.recv() => { signal(libc::SIGINT); grace.get_or_insert_with(Instant::now); },
                    _ = terminate.recv() => { signal(libc::SIGTERM); grace.get_or_insert_with(Instant::now); },
                    _ = children.recv() => {},
                    _ = async { if let Some(deadline) = deadline { tokio::time::sleep_until(deadline.into()).await; } else { std::future::pending::<()>().await; } } => break,
                }
            }
            anyhow::Ok(())
        }.await;
        // Even a successful leader can leave compiler/browser descendants.
        // WNOWAIT above keeps that leader's PID reserved through this kill.
        signal(libc::SIGKILL);
        let status = child.wait()?;
        outcome?;
        Ok(status.code().unwrap_or_else(|| 128 + status.signal().unwrap_or(libc::SIGKILL)))
    })
}

pub struct PreparedCommand {
    command: tokio::process::Command,
    pub(super) reader: Option<UnixStream>,
    pub(super) writer: Option<UnixStream>,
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
static ENABLED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub fn enable() {
    ENABLED.store(true, std::sync::atomic::Ordering::SeqCst);
}
pub fn command(program: impl AsRef<std::ffi::OsStr>) -> Result<PreparedCommand> {
    if !ENABLED.load(std::sync::atomic::Ordering::SeqCst) {
        return Ok(PreparedCommand {
            command: tokio::process::Command::new(program),
            reader: None,
            writer: None,
        });
    }
    let (reader, writer) = UnixStream::pair()?;
    let fd = reader.as_raw_fd();
    let mut command = tokio::process::Command::new(std::env::current_exe()?);
    command
        .arg("--internal-process-guard")
        .arg(fd.to_string())
        .arg(program);
    unsafe {
        command.pre_exec(move || {
            let flags = libc::fcntl(fd, libc::F_GETFD);
            if flags < 0 || libc::fcntl(fd, libc::F_SETFD, flags & !libc::FD_CLOEXEC) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    Ok(PreparedCommand {
        command,
        reader: Some(reader),
        writer: Some(writer),
    })
}
