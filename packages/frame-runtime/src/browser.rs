use anyhow::{bail, Context, Result};
use chromiumoxide::Browser;
use futures::StreamExt;
use std::{
    io::Read,
    path::Path,
    process::{ExitStatus, Stdio},
    time::Duration,
};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

pub fn gpu_disabled_by_env() -> bool {
    std::env::var("MH_DISABLE_GPU")
        .ok()
        .is_some_and(|value| {
            let trimmed = value.trim();
            trimmed == "1" || trimmed.eq_ignore_ascii_case("true")
        })
}

#[cfg(any(test, all(unix, not(target_os = "macos"))))]
fn linux_gpu_device_present_in(dri_dir: &Path, dev_dir: &Path) -> bool {
    let has_dri_node = std::fs::read_dir(dri_dir).ok().is_some_and(|entries| {
        entries.flatten().any(|entry| {
            entry
                .file_name()
                .to_str()
                .is_some_and(|name| name.starts_with("renderD") || name.starts_with("card"))
        })
    });
    has_dri_node || dev_dir.join("nvidia0").exists()
}

pub fn hardware_gpu_available() -> bool {
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        !gpu_disabled_by_env()
            && linux_gpu_device_present_in(Path::new("/dev/dri"), Path::new("/dev"))
    }
    #[cfg(not(all(unix, not(target_os = "macos"))))]
    {
        !gpu_disabled_by_env()
    }
}

pub fn hardware_gpu_args() -> &'static [&'static str] {
    #[cfg(target_os = "macos")]
    {
        &[
            "--use-gl=angle",
            "--use-angle=metal",
            "--ignore-gpu-blocklist",
            "--enable-gpu-rasterization",
            "--enable-zero-copy",
        ]
    }
    #[cfg(target_os = "windows")]
    {
        &[
            "--use-gl=angle",
            "--ignore-gpu-blocklist",
            "--enable-gpu-rasterization",
            "--enable-zero-copy",
        ]
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        &[
            "--ignore-gpu-blocklist",
            "--enable-gpu-rasterization",
            "--enable-zero-copy",
        ]
    }
}

pub fn is_headless_shell(executable: &Path) -> bool {
    executable
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| {
            let lower = name.to_ascii_lowercase();
            lower.contains("chrome-headless-shell") || lower.contains("headless_shell")
        })
}

pub struct BrowserProfile {
    profile: tempfile::TempDir,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum BrowserMode {
    Standard,
    Preview,
    Capture,
}

impl BrowserProfile {
    pub fn new(scratch: &Path) -> Result<Self> {
        std::fs::create_dir_all(scratch)?;
        Ok(Self {
            profile: tempfile::Builder::new()
                .prefix("chrome-")
                .tempdir_in(scratch)?,
        })
    }

    pub fn path(&self) -> &Path {
        self.profile.path()
    }

    pub fn configure(
        &self,
        command: &mut tokio::process::Command,
        capture: bool,
        unlimited_frames: bool,
        extra: &[String],
    ) -> Result<()> {
        let executable = Path::new(command.as_std().get_program()).to_path_buf();
        self.configure_for_executable(&executable, command, capture, unlimited_frames, extra)
    }

    pub fn configure_for_executable(
        &self,
        executable: &Path,
        command: &mut tokio::process::Command,
        capture: bool,
        unlimited_frames: bool,
        extra: &[String],
    ) -> Result<()> {
        let mode = if capture {
            BrowserMode::Capture
        } else {
            BrowserMode::Standard
        };
        self.configure_browser(executable, command, mode, unlimited_frames, extra)
    }

    pub(crate) fn configure_browser(
        &self,
        executable: &Path,
        command: &mut tokio::process::Command,
        mode: BrowserMode,
        unlimited_frames: bool,
        extra: &[String],
    ) -> Result<()> {
        let log = std::fs::File::create(self.profile.path().join("chrome.log"))?;
        if !is_headless_shell(executable) {
            command.args([
                "--headless=new",
                "--disable-infobars",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-extensions",
                "--no-startup-window",
            ]);
        }
        command
            .args([
                "--remote-debugging-port=0",
                "--remote-debugging-address=127.0.0.1",
                "--disable-background-networking",
                "--disable-background-timer-throttling",
                "--disable-backgrounding-occluded-windows",
                "--disable-renderer-backgrounding",
                "--disable-hang-monitor",
                "--force-color-profile=srgb",
                "--enable-unsafe-swiftshader",
                "--hide-scrollbars",
                "--mute-audio",
            ])
            .arg(format!("--user-data-dir={}", self.profile.path().display()))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(log);
        #[cfg(unix)]
        if let Some(temporary) = chrome_temporary_directory(&std::env::temp_dir()) {
            command.env("TMPDIR", temporary);
        }
        let explicit_gpu_override = extra.iter().any(|arg| {
            arg == "--disable-gpu"
                || arg.starts_with("--use-gl=")
                || arg.starts_with("--use-angle=")
        });
        if !explicit_gpu_override && hardware_gpu_available() {
            command.args(hardware_gpu_args());
        }
        if mode != BrowserMode::Standard {
            command.args(["--force-gpu-mem-available-mb=2048", "--disable-checker-imaging"]);
            if mode == BrowserMode::Capture {
                command.arg("--run-all-compositor-stages-before-draw");
            }
            if unlimited_frames {
                command.arg("--disable-frame-rate-limit");
            }
        }
        command.args(extra);
        Ok(())
    }

    pub async fn connect(
        &self,
        cancel: &CancellationToken,
        mut status: impl FnMut() -> Result<Option<ExitStatus>>,
    ) -> Result<BrowserConnection> {
        let endpoint = tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                if cancel.is_cancelled() {
                    bail!("Browser launch cancelled");
                }
                if let Some(status) = status()? {
                    let log = std::fs::read_to_string(self.profile.path().join("chrome.log"))
                        .unwrap_or_default();
                    bail!("Chrome exited during startup ({status}): {log}");
                }
                if let Ok(port_file) =
                    tokio::fs::read_to_string(self.profile.path().join("DevToolsActivePort")).await
                {
                    let mut lines = port_file.lines();
                    if let (Some(port), Some(path)) = (lines.next(), lines.next()) {
                        let port: u16 = port.parse().context("Invalid Chrome debugging port")?;
                        if !path.starts_with("/devtools/browser/") {
                            bail!("Invalid Chrome debugging endpoint");
                        }
                        return Ok(format!("ws://127.0.0.1:{port}{path}"));
                    }
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .context("Chrome startup timed out")
        .and_then(|result| result);
        let connected = match endpoint {
            Ok(endpoint) => tokio::select! {
                result = Browser::connect(endpoint) => result.map_err(anyhow::Error::from),
                _ = cancel.cancelled() => Err(anyhow::anyhow!("Browser launch cancelled")),
            },
            Err(error) => Err(error),
        };
        let (browser, mut events) = connected?;
        let handler = tokio::spawn(async move {
            while let Some(event) = events.next().await {
                if let Err(error) = event {
                    eprintln!("Chrome handler: {error}");
                    break;
                }
            }
        });
        Ok(BrowserConnection { browser, handler })
    }

    pub fn capture_diagnostics(&self) -> Result<CaptureDiagnostics> {
        Ok(CaptureDiagnostics {
            log: std::fs::File::open(self.profile.path().join("chrome.log"))?,
            tail: Vec::new(),
            missing_tiles: false,
        })
    }
}

pub struct BrowserConnection {
    pub browser: Browser,
    handler: JoinHandle<()>,
}

impl BrowserConnection {
    pub fn connected(&self) -> bool {
        !self.handler.is_finished()
    }

    pub async fn close(mut self) {
        let _ = tokio::time::timeout(Duration::from_secs(2), self.browser.close()).await;
        self.handler.abort();
    }
}

impl Drop for BrowserConnection {
    fn drop(&mut self) {
        self.handler.abort();
    }
}

pub struct BrowserProcess {
    child: tokio::process::Child,
    #[cfg(unix)]
    group: Option<i32>,
}

impl BrowserProcess {
    pub fn spawn(mut command: tokio::process::Command) -> Result<Self> {
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.as_std_mut().process_group(0);
        }
        command.kill_on_drop(true);
        let child = command.spawn().context("Could not start browser process")?;
        #[cfg(unix)]
        let group = child.id().map(|id| id as i32);
        Ok(Self {
            child,
            #[cfg(unix)]
            group,
        })
    }

    pub fn pid(&self) -> Option<u32> {
        self.child.id()
    }

    pub fn take_stdin(&mut self) -> Option<tokio::process::ChildStdin> {
        self.child.stdin.take()
    }

    pub fn take_stdout(&mut self) -> Option<tokio::process::ChildStdout> {
        self.child.stdout.take()
    }

    pub fn try_wait(&mut self) -> Result<Option<ExitStatus>> {
        Ok(self.child.try_wait()?)
    }

    #[cfg(unix)]
    fn signal_group(&self, signal: i32) {
        if let Some(group) = self.group {
            unsafe {
                libc::kill(-group, signal);
            }
        }
    }

    pub async fn stop(&mut self) -> Result<()> {
        #[cfg(windows)]
        {
            if self.child.try_wait()?.is_none() {
                self.child.start_kill()?;
            }
            self.child.wait().await?;
            Ok(())
        }
        #[cfg(unix)]
        {
            self.signal_group(libc::SIGTERM);
            match tokio::time::timeout(Duration::from_secs(2), self.child.wait()).await {
                Ok(result) => {
                    result?;
                }
                Err(_) => {
                    self.signal_group(libc::SIGKILL);
                    self.child.wait().await?;
                }
            }
            self.signal_group(libc::SIGKILL);
            self.group = None;
            Ok(())
        }
    }
}

impl Drop for BrowserProcess {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
            self.signal_group(libc::SIGKILL);
            self.group = None;
        }
    }
}

pub struct CaptureDiagnostics {
    log: std::fs::File,
    tail: Vec<u8>,
    missing_tiles: bool,
}

impl CaptureDiagnostics {
    pub fn check(&mut self) -> Result<()> {
        let mut chunk = [0; 8192];
        loop {
            let count = self.log.read(&mut chunk)?;
            if count == 0 {
                break;
            }
            self.tail.extend_from_slice(&chunk[..count]);
            self.missing_tiles |= String::from_utf8_lossy(&self.tail).lines().any(|line| {
                line.contains("tile_manager.cc") && line.contains("tile memory limits exceeded")
            });
            let keep = self.tail.len().saturating_sub(512);
            self.tail.drain(..keep);
        }
        if self.missing_tiles {
            bail!("Chrome could not draw a complete frame: raster tile memory limit exceeded. Export stopped to avoid saving incomplete frames; retry at a lower resolution.");
        }
        Ok(())
    }
}

#[cfg(unix)]
fn chrome_temporary_directory(inherited: &Path) -> Option<&'static Path> {
    const SOCKET_SUFFIX: &str = "/org.chromium.Chromium.XXXXXX/SingletonSocket";
    let address: libc::sockaddr_un = unsafe { std::mem::zeroed() };
    (inherited.as_os_str().len() + SOCKET_SUFFIX.len() >= address.sun_path.len())
        .then_some(Path::new("/tmp"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn headless_shell_omits_full_chrome_only_flags() -> Result<()> {
        assert!(is_headless_shell(Path::new("/cache/chrome-headless-shell")));
        assert!(is_headless_shell(Path::new(r"C:\cache\chrome-headless-shell.exe")));
        assert!(!is_headless_shell(Path::new("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")));
        let scratch = tempfile::tempdir()?;
        let profile = BrowserProfile::new(scratch.path())?;
        let mut shell_cmd = tokio::process::Command::new("/cache/chrome-headless-shell");
        profile.configure(&mut shell_cmd, false, false, &[])?;
        let shell_args: Vec<String> = shell_cmd
            .as_std()
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert!(!shell_args.iter().any(|arg| arg == "--headless=new"));
        assert!(!shell_args.iter().any(|arg| arg == "--no-startup-window"));
        assert!(shell_args.iter().any(|arg| arg == "--remote-debugging-port=0"));

        let mut chrome_cmd = tokio::process::Command::new("/usr/bin/google-chrome");
        profile.configure(&mut chrome_cmd, false, false, &[])?;
        let chrome_args: Vec<String> = chrome_cmd
            .as_std()
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert!(chrome_args.iter().any(|arg| arg == "--headless=new"));
        assert!(chrome_args.iter().any(|arg| arg == "--remote-debugging-port=0"));
        Ok(())
    }

    #[test]
    fn preview_keeps_raster_settings_without_forcing_compositor_stages() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let profile = BrowserProfile::new(scratch.path())?;
        let executable = Path::new("google-chrome");
        let mut command = tokio::process::Command::new(executable);
        profile.configure_browser(
            executable,
            &mut command,
            BrowserMode::Preview,
            true,
            &["--disable-gpu".to_owned()],
        )?;
        let has = |flag: &str| command.as_std().get_args().any(|arg| arg == flag);
        assert!(has("--force-gpu-mem-available-mb=2048"));
        assert!(has("--disable-checker-imaging"));
        assert!(has("--disable-gpu"));
        assert!(!has("--enable-gpu-rasterization"));
        assert!(!has("--run-all-compositor-stages-before-draw"));
        assert!(has("--disable-frame-rate-limit"));
        Ok(())
    }

    #[test]
    fn capture_mode_adds_gpu_flags_unless_disabled() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let profile = BrowserProfile::new(scratch.path())?;
        let mut gpu_cmd = tokio::process::Command::new("/usr/bin/google-chrome");
        profile.configure(&mut gpu_cmd, true, true, &[])?;
        let gpu_args: Vec<String> = gpu_cmd
            .as_std()
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        if hardware_gpu_available() {
            assert!(gpu_args.iter().any(|arg| arg == "--enable-gpu-rasterization"));
        } else {
            assert!(!gpu_args.iter().any(|arg| arg == "--enable-gpu-rasterization"));
        }
        assert!(gpu_args.iter().any(|arg| arg == "--disable-frame-rate-limit"));
        assert!(gpu_args
            .iter()
            .any(|arg| arg == "--run-all-compositor-stages-before-draw"));

        let mut sw_cmd = tokio::process::Command::new("/usr/bin/google-chrome");
        profile.configure(&mut sw_cmd, true, true, &["--disable-gpu".to_owned()])?;
        let sw_args: Vec<String> = sw_cmd
            .as_std()
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert!(!sw_args.iter().any(|arg| arg == "--enable-gpu-rasterization"));
        assert!(sw_args.iter().any(|arg| arg == "--disable-gpu"));
        Ok(())
    }

    #[test]
    fn detects_linux_gpu_devices_from_dev_nodes() -> Result<()> {
        let root = tempfile::tempdir()?;
        let dev = root.path().join("dev");
        let dri = dev.join("dri");
        std::fs::create_dir_all(&dri)?;
        assert!(!linux_gpu_device_present_in(&dri, &dev));

        std::fs::write(dri.join("renderD128"), b"")?;
        assert!(linux_gpu_device_present_in(&dri, &dev));
        std::fs::remove_file(dri.join("renderD128"))?;

        std::fs::write(dri.join("card0"), b"")?;
        assert!(linux_gpu_device_present_in(&dri, &dev));
        std::fs::remove_file(dri.join("card0"))?;

        std::fs::write(dev.join("nvidia0"), b"")?;
        assert!(linux_gpu_device_present_in(&dri, &dev));
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn deep_temporary_directories_keep_the_chrome_singleton_socket_bindable() {
        assert_eq!(chrome_temporary_directory(Path::new("/tmp")), None);
        let deep = Path::new(
            "/home/runner/work/motionharness/motionharness/.tmp/contribution-checks/tmp",
        );
        assert_eq!(chrome_temporary_directory(deep), Some(Path::new("/tmp")));
    }

    #[test]
    fn refuses_incomplete_raster_even_when_the_warning_arrives_in_parts() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("chrome.log");
        let mut writer = std::fs::File::create(&path)?;
        let mut diagnostics = CaptureDiagnostics {
            log: std::fs::File::open(&path)?,
            tail: Vec::new(),
            missing_tiles: false,
        };
        writeln!(writer, "Unrelated Chrome diagnostic")?;
        diagnostics.check()?;
        writer.write_all(
            b"[123:456:ERROR:cc/tiles/tile_manager.cc:1046] WARNING: tile memory limits",
        )?;
        diagnostics.check()?;
        writer.write_all(b" exceeded, some content may not draw\n")?;
        assert!(diagnostics
            .check()
            .unwrap_err()
            .to_string()
            .contains("incomplete frames"));
        assert!(diagnostics.check().is_err());
        Ok(())
    }

    #[test]
    fn capture_diagnostics_keep_bounded_state_and_ignore_unrelated_output() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("chrome.log");
        let mut writer = std::fs::File::create(&path)?;
        let mut diagnostics = CaptureDiagnostics {
            log: std::fs::File::open(&path)?,
            tail: Vec::new(),
            missing_tiles: false,
        };
        writer.write_all(&vec![b'x'; 50_000])?;
        writeln!(writer, "\nOther message: tile memory limits exceeded")?;
        diagnostics.check()?;
        assert!(diagnostics.tail.len() <= 512);
        diagnostics.check()?;
        Ok(())
    }
}
