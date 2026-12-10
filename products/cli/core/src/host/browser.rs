use super::process::OwnedProcess;
use anyhow::{bail, Context, Result};
use chromiumoxide::cdp::browser_protocol::system_info::GetInfoParams;
use chromiumoxide::{Browser, Page};
use mh_frame_runtime::browser::{BrowserConnection, BrowserProfile, CaptureDiagnostics};
use mh_project_store::platform;
use serde_json::Value;
use std::{
    ffi::OsStr,
    path::{Path, PathBuf},
    time::Duration,
};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use tokio_util::sync::CancellationToken;

pub use mh_frame_runtime::{page_error, viewport};

pub struct Chrome {
    connection: BrowserConnection,
    process: OwnedProcess,
    profile: BrowserProfile,
}

impl std::ops::Deref for Chrome {
    type Target = BrowserConnection;

    fn deref(&self) -> &Self::Target {
        &self.connection
    }
}

impl std::ops::DerefMut for Chrome {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.connection
    }
}

pub fn executable() -> Result<PathBuf> {
    discover().map(|found| found.path)
}

#[derive(Debug)]
pub struct Discovered {
    pub path: PathBuf,
    pub source: &'static str,
}

const PATH_BROWSERS: [&str; 7] = [
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "Google Chrome",
    "chrome.exe",
    "chromium.exe",
];
const PATH_FALLBACKS: [&str; 3] = ["microsoft-edge", "microsoft-edge-stable", "msedge.exe"];

pub fn discover() -> Result<Discovered> {
    let override_path = std::env::var_os("MH_BROWSER_PATH");
    if override_path.is_some() {
        return resolve_executable(
            override_path.as_deref(),
            std::env::var_os("PATH").as_deref(),
            &[],
            &[],
        );
    }
    let cache_base = crate::runtime_resources::cache_base().ok();
    if let Ok(Some(path)) =
        mh_frame_runtime::managed_browser::resolve(cache_base.as_deref(), true)
    {
        return Ok(Discovered {
            path: platform::canonicalize(&path)?,
            source: "managed",
        });
    }
    let installed = |names: &[&str]| -> Vec<PathBuf> {
        if cfg!(windows) {
            ["LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)"]
                .into_iter()
                .filter_map(std::env::var_os)
                .flat_map(|root| names.iter().map(move |name| PathBuf::from(&root).join(name)))
                .collect()
        } else if cfg!(target_os = "macos") {
            let mut roots = vec![PathBuf::from("/Applications")];
            if let Some(home) = std::env::var_os("HOME") {
                roots.push(PathBuf::from(home).join("Applications"));
            }
            roots
                .into_iter()
                .flat_map(|root| {
                    names
                        .iter()
                        .map(move |name| root.join(format!("{name}.app/Contents/MacOS/{name}")))
                })
                .collect()
        } else {
            Vec::new()
        }
    };
    let (applications, fallbacks) = if cfg!(windows) {
        (
            installed(&[
                "Google/Chrome/Application/chrome.exe",
                "Chromium/Application/chrome.exe",
            ]),
            installed(&["Microsoft/Edge/Application/msedge.exe"]),
        )
    } else {
        (
            installed(&["Google Chrome", "Chromium"]),
            installed(&["Microsoft Edge"]),
        )
    };
    resolve_executable(
        None,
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
            let executable = metadata.permissions().mode() & 0o111 != 0;
            #[cfg(windows)]
            let executable = path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"));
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
    let found = |path: PathBuf, source| {
        Ok(Discovered {
            path: platform::canonicalize(&path)?,
            source,
        })
    };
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
    for (names, installed) in [
        (&PATH_BROWSERS[..], applications),
        (&PATH_FALLBACKS[..], fallbacks),
    ] {
        if let Some(path) = names.iter().find_map(|name| on_path(OsStr::new(name))) {
            return found(path, "PATH");
        }
        if let Some(path) = installed.iter().find(|path| usable(path)) {
            return found(path.clone(), "installLocation");
        }
    }
    bail!("Chrome/Chromium was not found. Install Google Chrome (or Chromium, or Microsoft Edge as a fallback) on PATH or in its standard location, or set MH_BROWSER_PATH to its executable.")
}

fn extra_arguments() -> Result<Vec<String>> {
    parse_extra_arguments(std::env::var_os("MH_BROWSER_ARGS"))
}

fn parse_extra_arguments(value: Option<std::ffi::OsString>) -> Result<Vec<String>> {
    let Some(value) = value else {
        return Ok(Vec::new());
    };
    let value = value
        .into_string()
        .map_err(|_| anyhow::anyhow!("MH_BROWSER_ARGS must be valid Unicode"))?;
    let arguments: Vec<String> = value.split_whitespace().map(str::to_owned).collect();
    if let Some(argument) = arguments.iter().find(|argument| {
        !argument.starts_with("--")
            || ["--headless", "--remote-debugging", "--user-data-dir"]
                .iter()
                .any(|owned| argument.starts_with(owned))
    }) {
        bail!("MH_BROWSER_ARGS accepts Chromium switches other than --headless, --remote-debugging-* and --user-data-dir: {argument}");
    }
    Ok(arguments)
}

pub async fn gpu_report(browser: &Browser, timeout: Duration) -> Result<Value> {
    let info = tokio::time::timeout(timeout, browser.execute(GetInfoParams::default()))
        .await
        .context("Browser GPU report timed out")??;
    let gpu = &info.result.gpu;
    let features = gpu.feature_status.clone().unwrap_or(Value::Null);
    let device = gpu
        .devices
        .first()
        .map(|device| {
            [device.vendor_string.as_str(), device.device_string.as_str()]
                .into_iter()
                .filter(|text| !text.trim().is_empty())
                .collect::<Vec<_>>()
                .join(" ")
        })
        .filter(|name| !name.is_empty());
    Ok(serde_json::json!({
        "compositing": features["gpu_compositing"],
        "rasterization": features["rasterization"],
        "webgl": features["webgl"],
        "device": device,
        "driver": gpu.devices.first().map(|device| device.driver_version.clone()).filter(|version| !version.is_empty()),
    }))
}

pub fn hardware_compositing(report: &Value) -> Option<bool> {
    report["compositing"]
        .as_str()
        .map(|status| status.starts_with("enabled"))
}

impl Chrome {
    pub async fn launch(scratch: &Path, cancel: &CancellationToken) -> Result<Self> {
        Self::launch_with_capture(scratch, cancel, false, false).await
    }

    pub async fn launch_export(
        scratch: &Path,
        cancel: &CancellationToken,
        unlimited_frames: bool,
    ) -> Result<Self> {
        Self::launch_with_capture(scratch, cancel, true, unlimited_frames).await
    }

    async fn launch_with_capture(
        scratch: &Path,
        cancel: &CancellationToken,
        capture: bool,
        unlimited_frames: bool,
    ) -> Result<Self> {
        if cancel.is_cancelled() {
            bail!("Browser launch cancelled");
        }
        let extra = extra_arguments()?;
        let profile = BrowserProfile::new(scratch)?;
        let browser_path = tokio::task::spawn_blocking(executable).await??;
        let mut command = super::process_guard::command(&browser_path)?;
        profile.configure_for_executable(&browser_path, &mut command, capture, unlimited_frames, &extra)?;
        let mut process = OwnedProcess::spawn(command)?;
        let connection = match profile.connect(cancel, || process.try_wait()).await {
            Ok(connection) => connection,
            Err(error) => {
                process.stop().await?;
                return Err(error);
            }
        };
        if crate::telemetry::endpoint().is_some() {
            if let Ok(Ok(version)) =
                tokio::time::timeout(Duration::from_millis(200), connection.browser.version()).await
            {
                crate::telemetry::browser_version(&version.product);
            }
        }
        Ok(Self {
            connection,
            process,
            profile,
        })
    }

    #[cfg(test)]
    pub fn pid(&self) -> Option<u32> {
        self.process.id()
    }

    pub fn connected(&self) -> bool {
        self.connection.connected()
    }

    pub async fn new_render_window(&self) -> Result<Page> {
        mh_frame_runtime::new_render_window(&self.connection.browser).await
    }

    pub fn capture_diagnostics(&self) -> Result<CaptureDiagnostics> {
        self.profile.capture_diagnostics()
    }

    pub async fn close(mut self) -> Result<()> {
        self.connection.close().await;
        self.process.stop().await?;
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
        tokio::select! {
            _ = cancel.cancelled() => bail!("Browser operation cancelled"),
            _ = tokio::time::sleep(Duration::from_millis(20)) => {}
        }
    }
}

#[cfg(test)]
mod capture_tests {
    use super::*;

    #[test]
    fn extra_browser_arguments_exclude_host_owned_switches() -> Result<()> {
        assert!(parse_extra_arguments(None)?.is_empty());
        assert_eq!(
            parse_extra_arguments(Some(" --use-angle=d3d11 \t--disable-gpu ".into()))?,
            ["--use-angle=d3d11", "--disable-gpu"]
        );
        for owned in [
            "--headless=old",
            "--remote-debugging-port=9222",
            "--user-data-dir=/tmp/x",
            "about:blank",
        ] {
            assert!(parse_extra_arguments(Some(owned.into()))
                .unwrap_err()
                .to_string()
                .contains("MH_BROWSER_ARGS"));
        }
        Ok(())
    }

    #[test]
    fn hardware_compositing_reads_chromium_feature_status() {
        assert_eq!(
            hardware_compositing(&serde_json::json!({"compositing":"enabled"})),
            Some(true)
        );
        assert_eq!(
            hardware_compositing(&serde_json::json!({"compositing":"enabled_on"})),
            Some(true)
        );
        assert_eq!(
            hardware_compositing(&serde_json::json!({"compositing":"disabled_software"})),
            Some(false)
        );
        assert_eq!(
            hardware_compositing(&serde_json::json!({"compositing":null})),
            None
        );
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
            platform::canonicalize(&chromium)?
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
            platform::canonicalize(&custom)?
        );
        let named = resolve_executable(Some(OsStr::new("custom chrome")), search, &[], &[])?;
        assert_eq!(
            (named.path, named.source),
            (platform::canonicalize(&custom)?, "MH_BROWSER_PATH")
        );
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
        assert_eq!(
            (found.path, found.source),
            (platform::canonicalize(&application)?, "installLocation")
        );
        let error = resolve_executable(None, None, &[], &[])
            .unwrap_err()
            .to_string();
        assert!(
            error.contains("PATH") && error.contains("MH_BROWSER_PATH") && error.contains("Edge")
        );
        Ok(())
    }

    #[test]
    fn edge_is_a_fallback_after_every_chrome_or_chromium_candidate() -> Result<()> {
        let root = tempfile::tempdir()?;
        let bin = root.path().join("bin");
        let edge_on_path = bin.join("microsoft-edge");
        browser_file(&edge_on_path, 0o755);
        let edge = root
            .path()
            .join("Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge");
        browser_file(&edge, 0o755);
        let chrome = root
            .path()
            .join("Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
        browser_file(&chrome, 0o755);
        let search = Some(bin.as_os_str());
        assert_eq!(
            resolve_executable(None, search, &[chrome.clone()], &[edge.clone()])?.path,
            platform::canonicalize(&chrome)?
        );
        let found = resolve_executable(None, search, &[], &[edge.clone()])?;
        assert_eq!(
            (found.path, found.source),
            (platform::canonicalize(&edge_on_path)?, "PATH")
        );
        let found = resolve_executable(None, None, &[], &[edge.clone()])?;
        assert_eq!(
            (found.path, found.source),
            (platform::canonicalize(&edge)?, "installLocation")
        );
        browser_file(&bin.join("msedge.exe"), 0o644);
        std::fs::remove_file(&edge_on_path)?;
        assert!(resolve_executable(None, search, &[], &[]).is_err());
        assert!(
            resolve_executable(Some(OsStr::new("missing")), search, &[chrome], &[edge])
                .unwrap_err()
                .to_string()
                .contains("MH_BROWSER_PATH")
        );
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
