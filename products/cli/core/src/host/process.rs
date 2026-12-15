use anyhow::{bail, Context, Result};
use std::{path::Path, process::Stdio, time::Duration};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::Child,
};
use tokio_util::sync::CancellationToken;

#[derive(Debug, PartialEq, Eq)]
pub struct TimedOut;
impl std::fmt::Display for TimedOut {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str("Subprocess timed out") }
}
impl std::error::Error for TimedOut {}
pub fn timed_out(error: &anyhow::Error) -> bool { error.chain().any(|cause| cause.is::<TimedOut>()) }

pub struct OwnedProcess {
    child: Child,
    #[cfg(unix)]
    group: Option<i32>,
    #[cfg(unix)]
    lease: Option<std::os::unix::net::UnixStream>,
}

impl OwnedProcess {
    pub fn spawn(mut command: super::process_guard::PreparedCommand) -> Result<Self> {
        #[cfg(unix)]
        command.as_std_mut().process_group(0);
        #[cfg(unix)]
        let guarded = command.writer.is_some();
        #[cfg(windows)]
        let guarded = false;
        command.kill_on_drop(!guarded);
        let child = command.spawn().context("Could not start subprocess")?;
        #[cfg(unix)]
        let group = child.id().map(|id| id as i32);
        #[cfg(unix)]
        command.reader.take();
        Ok(Self {
            child,
            #[cfg(unix)]
            group,
            #[cfg(unix)]
            lease: command.writer.take(),
        })
    }

    pub fn id(&self) -> Option<u32> {
        self.child.id()
    }
    pub fn take_stdin(&mut self) -> Option<tokio::process::ChildStdin> {
        self.child.stdin.take()
    }
    pub fn take_stdout(&mut self) -> Option<tokio::process::ChildStdout> {
        self.child.stdout.take()
    }
    pub fn try_wait(&mut self) -> Result<Option<std::process::ExitStatus>> {
        Ok(self.child.try_wait()?)
    }

    fn signal(&self, signal: i32) {
        #[cfg(unix)]
        if let Some(group) = self.group {
            unsafe {
                libc::kill(-group, signal);
            }
        }
        #[cfg(windows)]
        let _ = signal;
    }

    pub async fn stop(&mut self) -> Result<()> {
        self.stop_with_signal(libc::SIGTERM).await
    }

    pub async fn stop_with_signal(&mut self, signal: i32) -> Result<()> {
        #[cfg(windows)]
        {
            let _ = signal;
            if self.child.try_wait()?.is_none() { self.child.start_kill()?; }
            self.child.wait().await?;
            return Ok(());
        }
        #[cfg(unix)]
        {
        self.signal(signal);
        match tokio::time::timeout(
            Duration::from_secs(if self.lease.is_some() { 3 } else { 2 }),
            self.child.wait(),
        )
        .await
        {
            Ok(result) => {
                result?;
            }
            Err(_) => {
                self.signal(libc::SIGKILL);
                self.child.wait().await?;
            }
        }
        if self.lease.is_none() {
            self.signal(libc::SIGKILL);
        }
        self.group = None;
        self.lease.take();
        Ok(())
        }
    }
}

impl Drop for OwnedProcess {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
        if self.lease.is_none() {
            self.signal(libc::SIGKILL);
        }
        self.lease.take();
        }
    }
}

async fn collect(
    mut reader: impl AsyncRead + Unpin,
    maximum: usize,
    tail: bool,
    failure: CancellationToken,
) -> Result<Vec<u8>> {
    let mut output = Vec::new();
    let mut bytes = [0u8; 8192];
    loop {
        let count = reader.read(&mut bytes).await?;
        if count == 0 {
            return Ok(output);
        }
        output.extend_from_slice(&bytes[..count]);
        if output.len() > maximum {
            if tail {
                output.drain(..output.len() - maximum);
            } else {
                failure.cancel();
                bail!("Subprocess output exceeded its limit");
            }
        }
    }
}

pub async fn run(
    program: &str,
    args: &[String],
    cwd: &Path,
    input: Option<Vec<u8>>,
    cancel: &CancellationToken,
    timeout: Duration,
) -> Result<Vec<u8>> {
    run_with_signal(program, args, cwd, input, cancel, timeout, None).await
}

pub async fn run_with_env(
    program: &str,
    args: &[String],
    cwd: &Path,
    envs: &[(&str, &str)],
    input: Option<Vec<u8>>,
    cancel: &CancellationToken,
    timeout: Duration,
) -> Result<Vec<u8>> {
    Ok(run_output_with_env(program, args, cwd, envs, input, cancel, timeout, None).await?.0)
}

pub async fn run_with_signal(
    program: &str,
    args: &[String],
    cwd: &Path,
    input: Option<Vec<u8>>,
    cancel: &CancellationToken,
    timeout: Duration,
    signal: Option<&std::sync::atomic::AtomicI32>,
) -> Result<Vec<u8>> {
    Ok(run_output(program, args, cwd, input, cancel, timeout, signal).await?.0)
}

pub async fn run_output(
    program: &str,
    args: &[String],
    cwd: &Path,
    input: Option<Vec<u8>>,
    cancel: &CancellationToken,
    timeout: Duration,
    signal: Option<&std::sync::atomic::AtomicI32>,
) -> Result<(Vec<u8>, Vec<u8>)> {
    run_output_with_env(program, args, cwd, &[], input, cancel, timeout, signal).await
}

#[allow(clippy::too_many_arguments)]
async fn run_output_with_env(
    program: &str,
    args: &[String],
    cwd: &Path,
    envs: &[(&str, &str)],
    input: Option<Vec<u8>>,
    cancel: &CancellationToken,
    timeout: Duration,
    signal: Option<&std::sync::atomic::AtomicI32>,
) -> Result<(Vec<u8>, Vec<u8>)> {
    if cancel.is_cancelled() {
        bail!("Operation cancelled");
    }
    let mut command = super::process_guard::command(program)?;
    command
        .args(args)
        .current_dir(cwd)
        .env("CI", "true")
        .envs(envs.iter().copied())
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut process = OwnedProcess::spawn(command)?;
    let output_failure = CancellationToken::new();
    let stdout = tokio::spawn(collect(
        process.child.stdout.take().unwrap(),
        32 * 1024 * 1024,
        false,
        output_failure.clone(),
    ));
    let stderr = tokio::spawn(collect(
        process.child.stderr.take().unwrap(),
        16000,
        true,
        output_failure.clone(),
    ));
    let stdin = process.child.stdin.take();
    let writer = tokio::spawn(async move {
        if let (Some(mut stdin), Some(input)) = (stdin, input) {
            stdin.write_all(&input).await?;
            stdin.shutdown().await?;
        }
        std::io::Result::Ok(())
    });
    let result = tokio::select! {
        status = process.child.wait() => status.map_err(anyhow::Error::from),
        _ = cancel.cancelled() => Err(anyhow::anyhow!("Operation cancelled")),
        _ = output_failure.cancelled() => Err(anyhow::anyhow!("Subprocess output exceeded its limit")),
        _ = tokio::time::sleep(timeout) => Err(TimedOut.into()),
    };
    let signal = signal
        .map(|value| value.load(std::sync::atomic::Ordering::SeqCst))
        .filter(|value| *value > 0)
        .unwrap_or(libc::SIGTERM);
    process.stop_with_signal(signal).await?;
    let writer_result = writer.await?;
    let stdout = stdout.await?;
    let stderr = stderr.await??;
    let status = result?;
    if !status.success() {
        let output = stdout.as_ref().map(|bytes| &bytes[bytes.len().saturating_sub(16000)..]).unwrap_or(&[]);
        bail!(
            "{program} failed ({status}): {}{}",
            String::from_utf8_lossy(&stderr),
            String::from_utf8_lossy(output)
        );
    }
    writer_result?;
    Ok((stdout?, stderr))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_deadline_is_distinguishable_from_a_failure() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let cancel = CancellationToken::new();
        let slow = run("/bin/sh", &["-c".into(), "sleep 5".into()], directory.path(), None, &cancel, Duration::from_millis(100)).await.unwrap_err();
        assert!(timed_out(&slow.context("Checking encoders")));
        let failed = run("/bin/sh", &["-c".into(), "exit 1".into()], directory.path(), None, &cancel, Duration::from_secs(5)).await.unwrap_err();
        assert!(!timed_out(&failed));
        Ok(())
    }

    #[tokio::test]
    async fn cancellation_forwards_requested_signal_and_waits_for_cleanup() -> Result<()> {
        for signal in [libc::SIGINT, libc::SIGTERM] {
            let directory = tempfile::tempdir()?;
            let cancel = CancellationToken::new();
            let token = cancel.clone();
            let root = directory.path().to_owned();
            let work = tokio::spawn(async move {
                let requested = std::sync::atomic::AtomicI32::new(signal);
                run_with_signal(
                    "/bin/sh",
                    &["-c".into(), "trap 'echo INT > cleaned; exit 130' INT; trap 'echo TERM > cleaned; exit 143' TERM; echo ready > ready; while :; do sleep 1; done".into()],
                    &root, None, &token, Duration::from_secs(10), Some(&requested),
                ).await
            });
            tokio::time::timeout(Duration::from_secs(5), async {
                while !directory.path().join("ready").exists() {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await?;
            cancel.cancel();
            assert!(work.await?.unwrap_err().to_string().contains("cancelled"));
            assert_eq!(
                std::fs::read_to_string(directory.path().join("cleaned"))?.trim(),
                if signal == libc::SIGINT {
                    "INT"
                } else {
                    "TERM"
                }
            );
        }
        Ok(())
    }

    #[tokio::test]
    async fn cancellation_reaps_the_process_group() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let cancel = CancellationToken::new();
        let token = cancel.clone();
        let root = directory.path().to_owned();
        let work = tokio::spawn(async move {
            run(
                "/bin/sh",
                &["-c".into(), "sleep 30 & echo $! > child.pid; wait".into()],
                &root,
                None,
                &token,
                Duration::from_secs(10),
            )
            .await
        });
        let pid_path = directory.path().join("child.pid");
        let pid: i32 = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Ok(text) = std::fs::read_to_string(&pid_path) {
                    if let Ok(pid) = text.trim().parse() {
                        break pid;
                    }
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await?;
        cancel.cancel();
        assert!(work.await?.unwrap_err().to_string().contains("cancelled"));
        tokio::time::timeout(Duration::from_secs(5), async {
            while unsafe { libc::kill(pid, 0) } == 0 {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await?;
        Ok(())
    }
}
