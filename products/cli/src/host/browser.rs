//! MotionHarness browser workflows on chromiumoxide; the library owns all CDP transport.
use super::process::OwnedProcess;
use anyhow::{bail, Context, Result};
use chromiumoxide::cdp::browser_protocol::{
    browser::{Bounds, GetWindowForTargetParams, SetWindowBoundsParams},
    emulation::{
        SetDeviceMetricsOverrideParams,
        SetFocusEmulationEnabledParams,
    },
    system_info::GetInfoParams,
    target::CreateTargetParams,
};
use chromiumoxide::{Browser, Page};
use futures::StreamExt;
use serde_json::Value;
use std::{
    ffi::OsStr,
    io::Read,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

pub struct Chrome {
    pub browser: Browser,
    process: OwnedProcess,
    handler: JoinHandle<()>,
    _profile: tempfile::TempDir,
}

pub fn executable() -> Result<PathBuf> {
    discover().map(|found| found.path)
}

/// Where `executable()` found the browser; `mh doctor` reports it.
#[derive(Debug)]
pub struct Discovered {
    pub path: PathBuf,
    pub source: &'static str,
}

// Edge is Chromium with the same CDP and flags; it is only a fallback so an
// installed Chrome/Chromium keeps winning.
const PATH_BROWSERS: [&str; 7] = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "Google Chrome", "chrome.exe", "chromium.exe"];
const PATH_FALLBACKS: [&str; 3] = ["microsoft-edge", "microsoft-edge-stable", "msedge.exe"];

pub fn discover() -> Result<Discovered> {
    let installed = |names: &[&str]| -> Vec<PathBuf> {
        if cfg!(windows) {
            ["LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)"].into_iter().filter_map(std::env::var_os).flat_map(|root| names.iter().map(move |name| PathBuf::from(&root).join(name))).collect()
        } else if cfg!(target_os = "macos") {
            let mut roots = vec![PathBuf::from("/Applications")];
            if let Some(home) = std::env::var_os("HOME") {
                roots.push(PathBuf::from(home).join("Applications"));
            }
            roots.into_iter().flat_map(|root| names.iter().map(move |name| root.join(format!("{name}.app/Contents/MacOS/{name}")))).collect()
        } else {
            Vec::new()
        }
    };
    let (applications, fallbacks) = if cfg!(windows) {
        (installed(&["Google/Chrome/Application/chrome.exe", "Chromium/Application/chrome.exe"]), installed(&["Microsoft/Edge/Application/msedge.exe"]))
    } else {
        (installed(&["Google Chrome", "Chromium"]), installed(&["Microsoft Edge"]))
    };
    resolve_executable(
        std::env::var_os("MH_BROWSER_PATH").as_deref(),
        std::env::var_os("PATH").as_deref(),
        &applications,
        &fallbacks,
    )
}

fn resolve_executable(
    override_path: Option<&OsStr>,
    search_path: Option<&OsStr>,
    applications: &[PathBuf],
    fallbacks: &[PathBuf],
) -> Result<Discovered> {
    let usable = |path: &Path| {
        std::fs::metadata(path).is_ok_and(|metadata| {
            #[cfg(unix)]
            let executable=metadata.permissions().mode() & 0o111 != 0;
            #[cfg(windows)]
            let executable=path.extension().is_some_and(|ext|ext.eq_ignore_ascii_case("exe"));
            metadata.is_file() && executable
        })
    };
    let on_path = |name: &OsStr| {
        search_path
            .into_iter()
            .flat_map(std::env::split_paths)
            .map(|directory| directory.join(name))
            .find(|path| usable(path))
    };
    let found = |path: PathBuf, source| Ok(Discovered { path: std::fs::canonicalize(path)?, source });
    if let Some(value) = override_path {
        let path = PathBuf::from(value);
        let resolved = if value.is_empty() {
            None
        } else if path.components().count() == 1 {
            on_path(value)
        } else {
            usable(&path).then_some(path)
        };
        return resolved
            .with_context(|| {
                format!(
                    "MH_BROWSER_PATH is not an executable Chrome, Chromium or Edge file: {}",
                    value.to_string_lossy()
                )
            })
            .and_then(|path| found(path, "MH_BROWSER_PATH"));
    }
    for (names, installed) in [(&PATH_BROWSERS[..], applications), (&PATH_FALLBACKS[..], fallbacks)] {
        if let Some(path) = names.iter().find_map(|name| on_path(OsStr::new(name))) {
            return found(path, "PATH");
        }
        if let Some(path) = installed.iter().find(|path| usable(path)) {
            return found(path.clone(), "installLocation");
        }
    }
    bail!("Chrome/Chromium was not found. Install Google Chrome (or Chromium, or Microsoft Edge as a fallback) on PATH or in its standard location, or set MH_BROWSER_PATH to its executable.")
}

/// Chromium's POSIX process singleton binds `$TMPDIR/<vendor>.XXXXXX/SingletonSocket`
/// and aborts when that exceeds `sockaddr_un.sun_path`, so deep TMPDIRs fall back to `/tmp`.
#[cfg(unix)]
fn chrome_temporary_directory(inherited: &Path) -> Option<&'static Path> {
    const SOCKET_SUFFIX: &str = "/org.chromium.Chromium.XXXXXX/SingletonSocket";
    let address: libc::sockaddr_un = unsafe { std::mem::zeroed() };
    (inherited.as_os_str().len() + SOCKET_SUFFIX.len() >= address.sun_path.len())
        .then_some(Path::new("/tmp"))
}

/// Optional Chromium switches from `MH_BROWSER_ARGS`, separated by whitespace,
/// for diagnosing a host (e.g. `--use-angle=d3d11`). Windows only accepts an
/// executable in `MH_BROWSER_PATH`, so a wrapper script cannot add them there.
fn extra_arguments() -> Result<Vec<String>> {
    parse_extra_arguments(std::env::var_os("MH_BROWSER_ARGS"))
}

fn parse_extra_arguments(value: Option<std::ffi::OsString>) -> Result<Vec<String>> {
    let Some(value) = value else { return Ok(Vec::new()) };
    let value = value.into_string().map_err(|_| anyhow::anyhow!("MH_BROWSER_ARGS must be valid Unicode"))?;
    let arguments: Vec<String> = value.split_whitespace().map(str::to_owned).collect();
    // The host owns the profile, the debugging endpoint and headless mode.
    if let Some(argument) = arguments.iter().find(|argument| !argument.starts_with("--")
        || ["--headless", "--remote-debugging", "--user-data-dir"].iter().any(|owned| argument.starts_with(owned))) {
        bail!("MH_BROWSER_ARGS accepts Chromium switches other than --headless, --remote-debugging-* and --user-data-dir: {argument}");
    }
    Ok(arguments)
}

/// Chromium's own feature report (as on chrome://gpu), including GPU blocklist
/// decisions. Values such as "enabled" or "disabled_software" describe this browser.
pub async fn gpu_report(browser: &Browser, timeout: Duration) -> Result<Value> {
    let info = tokio::time::timeout(timeout, browser.execute(GetInfoParams::default()))
        .await.context("Browser GPU report timed out")??;
    let gpu = &info.result.gpu;
    let features = gpu.feature_status.clone().unwrap_or(Value::Null);
    let device = gpu.devices.first().map(|device| [device.vendor_string.as_str(), device.device_string.as_str()]
        .into_iter().filter(|text| !text.trim().is_empty()).collect::<Vec<_>>().join(" ")).filter(|name| !name.is_empty());
    Ok(serde_json::json!({
        "compositing": features["gpu_compositing"], "rasterization": features["rasterization"],
        "webgl": features["webgl"], "device": device,
        "driver": gpu.devices.first().map(|device| device.driver_version.clone()).filter(|version| !version.is_empty()),
    }))
}

/// Whether the report shows hardware compositing; `None` when Chromium omitted it.
pub fn hardware_compositing(report: &Value) -> Option<bool> {
    report["compositing"].as_str().map(|status| status.starts_with("enabled"))
}

impl Chrome {
    pub async fn launch(scratch: &Path, cancel: &CancellationToken) -> Result<Self> {
        Self::launch_with_capture(scratch, cancel, false, false).await
    }

    /// `unlimited_frames` removes Chromium's 60 Hz frame pacing. Each screenshot
    /// otherwise waits about three frame intervals however simple the scene is.
    /// Several windows of one uncapped browser can stop presenting frames, so
    /// callers give each capture worker its own browser.
    pub async fn launch_export(scratch: &Path, cancel: &CancellationToken, unlimited_frames: bool) -> Result<Self> {
        Self::launch_with_capture(scratch, cancel, true, unlimited_frames).await
    }

    async fn launch_with_capture(scratch: &Path, cancel: &CancellationToken, capture: bool, unlimited_frames: bool) -> Result<Self> {
        if cancel.is_cancelled() {
            bail!("Browser launch cancelled");
        }
        let extra = extra_arguments()?;
        let profile = tempfile::Builder::new()
            .prefix("chrome-")
            .tempdir_in(scratch)?;
        let log = std::fs::File::create(profile.path().join("chrome.log"))?;
        let mut command = super::process_guard::command(executable()?)?;
        command
            .args([
                "--headless=new",
                // Infobars can shrink capture pixels behind an emulated viewport.
                "--disable-infobars",
                "--remote-debugging-port=0",
                "--remote-debugging-address=127.0.0.1",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-background-networking",
                "--disable-extensions",
                "--disable-background-timer-throttling",
                "--disable-backgrounding-occluded-windows",
                "--disable-renderer-backgrounding",
                "--disable-hang-monitor",
                "--force-color-profile=srgb",
                "--enable-unsafe-swiftshader",
                "--no-startup-window",
                "--hide-scrollbars",
                "--mute-audio",
            ])
            .arg(format!("--user-data-dir={}", profile.path().display()))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(log);
        #[cfg(unix)]
        if let Some(temporary) = chrome_temporary_directory(&std::env::temp_dir()) {
            command.env("TMPDIR", temporary);
        }
        if capture {
            // Chromium's initial headless-window tile budget can be too small
            // for 4K perspective layers and both presentation buffers. Running
            // out silently produces screenshots with missing raster tiles.
            // This is a per-renderer ceiling, not an eager allocation; the host
            // also bounds the number and output pixels of capture workers.
            command.args([
                "--force-gpu-mem-available-mb=2048",
                "--run-all-compositor-stages-before-draw",
                "--disable-checker-imaging",
            ]);
            if unlimited_frames {
                command.arg("--disable-frame-rate-limit");
            }
        }
        command.args(&extra);
        let mut process = OwnedProcess::spawn(command)?;
        let endpoint = tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                if cancel.is_cancelled() {
                    bail!("Browser launch cancelled");
                }
                if let Some(status) = process.try_wait()? {
                    let log = std::fs::read_to_string(profile.path().join("chrome.log"))
                        .unwrap_or_default();
                    bail!("Chrome exited during startup ({status}): {log}");
                }
                if let Ok(port_file) =
                    tokio::fs::read_to_string(profile.path().join("DevToolsActivePort")).await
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
        let (browser, mut events) = match connected {
            Ok(result) => result,
            Err(error) => {
                process.stop().await?;
                return Err(error);
            }
        };
        let handler = tokio::spawn(async move {
            while let Some(event) = events.next().await {
                if let Err(error) = event {
                    eprintln!("Chrome handler: {error}");
                    break;
                }
            }
        });
        if crate::telemetry::endpoint().is_some() {
            if let Ok(Ok(version)) =
                tokio::time::timeout(Duration::from_millis(200), browser.version()).await
            {
                crate::telemetry::browser_version(&version.product);
            }
        }
        Ok(Self {
            browser,
            process,
            handler,
            _profile: profile,
        })
    }

    pub fn pid(&self) -> Option<u32> {
        self.process.id()
    }

    pub fn connected(&self) -> bool {
        !self.handler.is_finished()
    }

    pub async fn new_render_window(&self) -> Result<Page> {
        let mut target = CreateTargetParams::new("about:blank");
        target.new_window = Some(true);
        // Each window has its own visible render surface. On macOS an open-URL
        // event can promote headless Chrome to a regular app, so opening the
        // window in the foreground would also take focus from the user's app.
        if cfg!(target_os = "macos") {
            target.background = Some(true);
        }
        Ok(self.browser.new_page(target).await?)
    }

    pub fn capture_diagnostics(&self) -> Result<CaptureDiagnostics> {
        Ok(CaptureDiagnostics {
            log: std::fs::File::open(self._profile.path().join("chrome.log"))?,
            tail: Vec::new(),
            missing_tiles: false,
        })
    }

    pub async fn close(mut self) -> Result<()> {
        let _ = tokio::time::timeout(Duration::from_secs(2), self.browser.close()).await;
        self.process.stop().await?;
        self.handler.abort();
        Ok(())
    }
}

/// Screenshot success only confirms that Chrome returned pixels. Its raster
/// allocator can still have omitted tiles, so never encode those captures.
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
            if count == 0 { break; }
            self.tail.extend_from_slice(&chunk[..count]);
            self.missing_tiles |= String::from_utf8_lossy(&self.tail).lines().any(|line|
                line.contains("tile_manager.cc") && line.contains("tile memory limits exceeded"));
            // Retain enough of a partial log line to recognize a split warning,
            // without keeping the complete browser log in memory.
            let keep = self.tail.len().saturating_sub(512);
            self.tail.drain(..keep);
        }
        if self.missing_tiles {
            bail!("Chrome could not draw a complete frame: raster tile memory limit exceeded. Export stopped to avoid saving incomplete frames; retry at a lower resolution.");
        }
        Ok(())
    }
}

impl Drop for Chrome {
    fn drop(&mut self) {
        self.handler.abort();
    }
}

#[cfg(test)]
mod capture_tests {
    use super::*;
    use std::io::Write;

    #[cfg(unix)]
    #[test]
    fn deep_temporary_directories_keep_the_chrome_singleton_socket_bindable() {
        assert_eq!(chrome_temporary_directory(Path::new("/tmp")), None);
        assert_eq!(chrome_temporary_directory(Path::new("/var/folders/zz/zyxvpxvq6csfxvn_n0000000000000/T/")), None);
        let deep = Path::new("/home/runner/work/motionharness/motionharness/.tmp/contribution-checks/tmp");
        assert_eq!(chrome_temporary_directory(deep), Some(Path::new("/tmp")));
    }

    #[test]
    fn refuses_incomplete_raster_even_when_the_warning_arrives_in_parts() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("chrome.log");
        let mut writer = std::fs::File::create(&path)?;
        let mut diagnostics = CaptureDiagnostics {
            log: std::fs::File::open(&path)?, tail: Vec::new(), missing_tiles: false,
        };
        writeln!(writer, "Unrelated Chrome diagnostic")?;
        diagnostics.check()?;
        writer.write_all(b"[123:456:ERROR:cc/tiles/tile_manager.cc:1046] WARNING: tile memory limits")?;
        diagnostics.check()?;
        writer.write_all(b" exceeded, some content may not draw\n")?;
        assert!(diagnostics.check().unwrap_err().to_string().contains("incomplete frames"));
        assert!(diagnostics.check().is_err(), "A later frame must not erase the capture failure");
        Ok(())
    }

    #[test]
    fn extra_browser_arguments_exclude_host_owned_switches() -> Result<()> {
        assert!(parse_extra_arguments(None)?.is_empty());
        assert_eq!(parse_extra_arguments(Some(" --use-angle=d3d11 \t--disable-gpu ".into()))?, ["--use-angle=d3d11", "--disable-gpu"]);
        for owned in ["--headless=old", "--remote-debugging-port=9222", "--user-data-dir=/tmp/x", "about:blank"] {
            assert!(parse_extra_arguments(Some(owned.into())).unwrap_err().to_string().contains("MH_BROWSER_ARGS"), "{owned}");
        }
        Ok(())
    }

    #[test]
    fn hardware_compositing_reads_chromium_feature_status() {
        assert_eq!(hardware_compositing(&serde_json::json!({"compositing":"enabled"})), Some(true));
        assert_eq!(hardware_compositing(&serde_json::json!({"compositing":"enabled_on"})), Some(true));
        assert_eq!(hardware_compositing(&serde_json::json!({"compositing":"disabled_software"})), Some(false));
        assert_eq!(hardware_compositing(&serde_json::json!({"compositing":null})), None);
    }

    #[test]
    fn capture_diagnostics_keep_bounded_state_and_ignore_unrelated_output() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("chrome.log");
        let mut writer = std::fs::File::create(&path)?;
        let mut diagnostics = CaptureDiagnostics {
            log: std::fs::File::open(&path)?, tail: Vec::new(), missing_tiles: false,
        };
        writer.write_all(&vec![b'x'; 50_000])?;
        writeln!(writer, "\nOther message: tile memory limits exceeded")?;
        diagnostics.check()?;
        assert!(diagnostics.tail.len() <= 512);
        diagnostics.check()?;
        Ok(())
    }
}

pub async fn evaluate(
    page: &Page,
    expression: String,
    cancel: &CancellationToken,
    timeout: Duration,
) -> Result<Value> {
    tokio::select! {
        result = tokio::time::timeout(timeout, page.evaluate(expression)) => Ok(result.context("Browser operation timed out")?.map_err(page_error)?.into_value()?),
        _ = cancel.cancelled() => bail!("Browser operation cancelled"),
    }
}

/// A page exception reads as its JavaScript message, not the protocol record;
/// scene failures already name the call, time and source location.
pub fn page_error(error: chromiumoxide::error::CdpError) -> anyhow::Error {
    let chromiumoxide::error::CdpError::JavascriptException(details) = error else { return error.into() };
    let description = details.exception.as_ref().and_then(|exception| exception.description.clone())
        .filter(|text| !text.trim().is_empty()).unwrap_or_else(|| details.text.clone());
    anyhow::anyhow!("{}", description.split("\n    at ").next().unwrap_or_default().trim())
}

const MIN_WINDOW: i64 = 200;

pub async fn viewport(page: &Page, width: i64, height: i64) -> Result<()> {
    // Measure the real content area before emulation. An OS window's bounds
    // include browser decorations even in new headless Chrome. If its drawable
    // area is smaller than the requested screenshot, Viz can repeat raster
    // tiles below that area despite returning the correct PNG dimensions.
    page.execute(chromiumoxide::cdp::browser_protocol::emulation::ClearDeviceMetricsOverrideParams::default()).await.context("Cannot reset browser viewport metrics")?;
    let insets: [i64; 2] = page.evaluate("[Math.max(0, outerWidth-innerWidth), Math.max(0, outerHeight-innerHeight)]")
        .await.context("Cannot measure browser window insets")?.into_value()?;
    let window = page
        .execute(GetWindowForTargetParams::default())
        .await.context("Cannot identify browser window")?
        .result
        .window_id;
    page.execute(SetWindowBoundsParams::new(
        window,
        // Chromium stops compositing very small windows (e.g. 64x48), so
        // keep the OS window at a floor; the emulated viewport below sets
        // the exact capture size.
        Bounds::builder().width((width + insets[0]).max(MIN_WINDOW)).height((height + insets[1]).max(MIN_WINDOW)).build(),
    ))
    .await.context("Cannot resize browser window")?;
    let mut metrics = SetDeviceMetricsOverrideParams::new(width, height, 1.0, false);
    metrics.screen_width = Some(width);
    metrics.screen_height = Some(height);
    metrics.dont_set_visible_size = Some(false);
    page.execute(metrics).await.context("Cannot apply browser viewport metrics")?;
    page.execute(SetFocusEmulationEnabledParams::new(true))
        .await.context("Cannot activate browser viewport focus")?;
    Ok(())
}

pub async fn wait_for(
    page: &Page,
    predicate: &str,
    cancel: &CancellationToken,
    timeout: Duration,
) -> Result<()> {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            bail!("Browser condition timed out");
        }
        if evaluate(page, format!("Boolean({predicate})"), cancel, remaining).await? == true {
            return Ok(());
        }
        tokio::select! { _ = cancel.cancelled() => bail!("Browser operation cancelled"), _ = tokio::time::sleep(Duration::from_millis(20)) => {} }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use chromiumoxide::cdp::browser_protocol::page::{
        CaptureScreenshotFormat, CaptureScreenshotParams,
    };

    fn browser_file(path: &Path, mode: u32) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    #[test]
    fn discovers_executable_browser_on_path_and_skips_non_executables() -> Result<()> {
        let root = tempfile::tempdir()?;
        browser_file(&root.path().join("google-chrome"), 0o644);
        let chromium = root.path().join("chromium");
        browser_file(&chromium, 0o755);
        assert_eq!(
            resolve_executable(None, Some(root.path().as_os_str()), &[], &[])?.path,
            chromium.canonicalize()?
        );
        Ok(())
    }

    #[test]
    fn explicit_browser_is_authoritative_and_can_be_a_path_name() -> Result<()> {
        let root = tempfile::tempdir()?;
        let custom = root.path().join("custom chrome");
        browser_file(&custom, 0o755);
        browser_file(&root.path().join("chromium"), 0o755);
        let search = Some(root.path().as_os_str());
        assert_eq!(
            resolve_executable(Some(custom.as_os_str()), search, &[], &[])?.path,
            custom.canonicalize()?
        );
        let named = resolve_executable(Some(OsStr::new("custom chrome")), search, &[], &[])?;
        assert_eq!((named.path, named.source), (custom.canonicalize()?, "MH_BROWSER_PATH"));
        for invalid in [
            OsStr::new(""),
            OsStr::new("not-installed"),
            root.path().as_os_str(),
        ] {
            assert!(resolve_executable(Some(invalid), search, &[], &[])
                .unwrap_err()
                .to_string()
                .contains("MH_BROWSER_PATH"));
        }
        Ok(())
    }

    #[test]
    fn uses_application_fallback_and_reports_missing_browser() -> Result<()> {
        let root = tempfile::tempdir()?;
        let application = root
            .path()
            .join("Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
        browser_file(&application, 0o755);
        let found = resolve_executable(None, None, &[application.clone()], &[])?;
        assert_eq!((found.path, found.source), (application.canonicalize()?, "installLocation"));
        let error = resolve_executable(None, None, &[], &[]).unwrap_err().to_string();
        assert!(error.contains("PATH") && error.contains("MH_BROWSER_PATH") && error.contains("Edge"));
        Ok(())
    }

    #[test]
    fn edge_is_a_fallback_after_every_chrome_or_chromium_candidate() -> Result<()> {
        let root = tempfile::tempdir()?;
        let bin = root.path().join("bin");
        let edge_on_path = bin.join("microsoft-edge");
        browser_file(&edge_on_path, 0o755);
        let edge = root.path().join("Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge");
        browser_file(&edge, 0o755);
        let chrome = root.path().join("Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
        browser_file(&chrome, 0o755);
        let search = Some(bin.as_os_str());
        // An installed Chrome wins over Edge even when only Edge is on PATH.
        assert_eq!(resolve_executable(None, search, &[chrome.clone()], &[edge.clone()])?.path, chrome.canonicalize()?);
        let found = resolve_executable(None, search, &[], &[edge.clone()])?;
        assert_eq!((found.path, found.source), (edge_on_path.canonicalize()?, "PATH"));
        let found = resolve_executable(None, None, &[], &[edge.clone()])?;
        assert_eq!((found.path, found.source), (edge.canonicalize()?, "installLocation"));
        browser_file(&bin.join("msedge.exe"), 0o644);
        std::fs::remove_file(&edge_on_path)?;
        assert!(resolve_executable(None, search, &[], &[]).is_err(), "Non-executable Edge is skipped");
        // MH_BROWSER_PATH stays authoritative and does not fall back to Edge.
        assert!(resolve_executable(Some(OsStr::new("missing")), search, &[chrome], &[edge]).unwrap_err().to_string().contains("MH_BROWSER_PATH"));
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires installed Chrome; run explicitly in browser verification"]
    async fn chromiumoxide_evaluates_screenshots_and_reaps_chrome() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let cancel = CancellationToken::new();
        let chrome = Chrome::launch(scratch.path(), &cancel).await?;
        let pid = chrome.pid().unwrap();
        let page = chrome.browser.new_page("about:blank").await?;
        assert_eq!(
            evaluate(
                &page,
                "Promise.resolve({value: 42})".into(),
                &cancel,
                Duration::from_secs(5)
            )
            .await?,
            serde_json::json!({"value":42})
        );
        let bytes = page
            .screenshot(
                CaptureScreenshotParams::builder()
                    .format(CaptureScreenshotFormat::Png)
                    .build(),
            )
            .await?;
        assert!(bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
        assert!(evaluate(
            &page,
            "(() => { throw new Error('expected failure'); })()".into(),
            &cancel,
            Duration::from_secs(5)
        )
        .await
        .is_err());
        page.close().await?;
        chrome.close().await?;
        assert_ne!(unsafe { libc::kill(pid as i32, 0) }, 0);
        Ok(())
    }
}
