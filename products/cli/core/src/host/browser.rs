use super::process::OwnedProcess;
use anyhow::{bail, Context, Result};
use base64::Engine as _;
use chromiumoxide::cdp::browser_protocol::{
    dom::Rgba,
    emulation::{SetDefaultBackgroundColorOverrideParams, SetPageScaleFactorParams},
    page::{CaptureScreenshotFormat, CaptureScreenshotParams, Viewport},
    system_info::GetInfoParams,
};
use mh_frame_runtime::{
    browser::{BrowserConnection, BrowserProfile, CaptureDiagnostics},
    cef::{self, CaptureClip, CefConnection, CefPage},
    managed_cef, CaptureFormat,
};
use mh_project_store::platform;
use serde_json::Value;
use std::{
    ffi::OsStr,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

pub use mh_frame_runtime::{page_error, session::BrowserKind};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Engine {
    Auto,
    #[default]
    PreferCef,
    Cef,
    Chromium,
}

impl Engine {
    pub fn parse(value: &str) -> Result<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "" => Ok(Self::PreferCef),
            "cef" => Ok(Self::Cef),
            "auto" => Ok(Self::Auto),
            "chromium" | "chrome" => Ok(Self::Chromium),
            other => bail!("Render engine must be auto, cef or chromium, not {other}"),
        }
    }

    pub fn from_env() -> Result<Self> {
        match std::env::var("MH_RENDER_ENGINE") {
            Ok(value) => Self::parse(&value),
            Err(std::env::VarError::NotPresent) => Ok(Self::default()),
            Err(_) => bail!("MH_RENDER_ENGINE must be valid Unicode"),
        }
    }

    pub fn allows_media_fallback(self) -> bool {
        matches!(self, Self::PreferCef | Self::Auto)
    }
}

pub fn kind_name(kind: BrowserKind) -> &'static str {
    match kind {
        BrowserKind::Cef => "cef",
        BrowserKind::Chromium => "chromium",
    }
}

pub enum FramePixels {
    Png(Vec<u8>),
    Bgra(Vec<u8>),
}

impl FramePixels {
    pub fn len(&self) -> usize {
        match self {
            Self::Png(bytes) | Self::Bgra(bytes) => bytes.len(),
        }
    }
}

pub struct CapturedExportFrame {
    pub pixels: FramePixels,
    pub metrics: Value,
    pub capture_ms: f64,
}

#[derive(Clone)]
pub enum Page {
    Cef(CefPage),
    Cdp(chromiumoxide::Page),
}

impl Page {
    pub async fn goto(&self, url: impl AsRef<str>) -> Result<()> {
        match self {
            Self::Cef(page) => page.navigate(url.as_ref()).await,
            Self::Cdp(page) => {
                page.goto(url.as_ref()).await?;
                Ok(())
            }
        }
    }

    pub async fn viewport(&self, width: i64, height: i64) -> Result<()> {
        match self {
            Self::Cef(page) => page.resize(width.max(1) as u32, height.max(1) as u32).await,
            Self::Cdp(page) => mh_frame_runtime::viewport(page, width, height).await,
        }
    }

    pub async fn set_page_scale(&self, factor: f64) -> Result<()> {
        match self {
            Self::Cef(page) => page.set_page_scale(factor).await,
            Self::Cdp(page) => {
                page.execute(SetPageScaleFactorParams::new(factor)).await?;
                Ok(())
            }
        }
    }

    pub async fn set_default_background(&self, rgba: Option<(u8, u8, u8, f64)>) -> Result<()> {
        match self {
            Self::Cef(page) => page.set_default_background(rgba).await,
            Self::Cdp(page) => {
                let color = rgba.map(|(r, g, b, a)| Rgba {
                    r: i64::from(r),
                    g: i64::from(g),
                    b: i64::from(b),
                    a: Some(a),
                });
                page.execute(SetDefaultBackgroundColorOverrideParams { color })
                    .await?;
                Ok(())
            }
        }
    }

    pub async fn evaluate_value(&self, expression: &str) -> Result<Value> {
        match self {
            Self::Cef(page) => page.evaluate(expression).await,
            Self::Cdp(page) => Ok(page
                .evaluate(expression)
                .await
                .map_err(page_error)?
                .into_value()?),
        }
    }

    pub async fn click_selector(&self, selector: &str) -> Result<()> {
        match self {
            Self::Cef(page) => page.click_selector(selector).await,
            Self::Cdp(page) => {
                page.find_element(selector).await?.click().await?;
                Ok(())
            }
        }
    }

    pub async fn capture_export_frame(
        &self,
        time: f64,
        width: u64,
        height: u64,
    ) -> Result<CapturedExportFrame> {
        match self {
            Self::Cef(page) => {
                let captured =
                    mh_frame_runtime::capture_cef_bgra(page, time, width as u32, height as u32)
                        .await?;
                Ok(CapturedExportFrame {
                    pixels: FramePixels::Bgra(captured.bgra),
                    metrics: captured.metrics,
                    capture_ms: captured.capture_ms,
                })
            }
            Self::Cdp(page) => {
                let captured = mh_frame_runtime::capture_png(page, time, width, height).await?;
                Ok(CapturedExportFrame {
                    pixels: FramePixels::Png(captured.png),
                    metrics: captured.metrics,
                    capture_ms: captured.capture_ms,
                })
            }
        }
    }

    pub async fn capture_screenshot_bytes(
        &self,
        width: u32,
        height: u32,
        format: CaptureFormat,
        straight_alpha: bool,
        clip: Option<CaptureClip>,
    ) -> Result<Vec<u8>> {
        match self {
            Self::Cef(page) => Ok(page
                .capture_screenshot(width, height, format, straight_alpha, clip)
                .await?
                .0),
            Self::Cdp(page) => {
                let cdp_format = match format {
                    CaptureFormat::Jpeg { .. } => CaptureScreenshotFormat::Jpeg,
                    CaptureFormat::Png | CaptureFormat::Rgba => CaptureScreenshotFormat::Png,
                };
                let mut builder = CaptureScreenshotParams::builder()
                    .format(cdp_format)
                    .capture_beyond_viewport(false)
                    .from_surface(true);
                if let CaptureFormat::Jpeg { quality } = format {
                    builder = builder.quality(i64::from(quality.clamp(1, 100)));
                }
                if let Some(c) = clip {
                    builder = builder.clip(Viewport {
                        x: c.x,
                        y: c.y,
                        width: c.width,
                        height: c.height,
                        scale: c.scale,
                    });
                }
                let shot = page.execute(builder.build()).await?;
                Ok(base64::engine::general_purpose::STANDARD
                    .decode(AsRef::<str>::as_ref(&shot.result.data))?)
            }
        }
    }

    pub async fn close(self) -> Result<()> {
        match self {
            Self::Cef(page) => page.close().await,
            Self::Cdp(page) => {
                page.close().await?;
                Ok(())
            }
        }
    }
}

pub async fn viewport(page: &Page, width: i64, height: i64) -> Result<()> {
    page.viewport(width, height).await
}

enum ChromeBackend {
    Cef(CefConnection),
    Cdp(BrowserConnection),
}

pub struct Chrome {
    backend: ChromeBackend,
    process: OwnedProcess,
    profile: BrowserProfile,
    pub discovered: Discovered,
}

#[derive(Debug, Clone)]
pub struct Discovered {
    pub kind: BrowserKind,
    pub path: PathBuf,
    pub source: &'static str,
    pub version: Option<String>,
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

fn discovered_from_cef(runtime: managed_cef::ResolvedCefRuntime) -> Result<Discovered> {
    let version = managed_cef::display_version(&runtime.cef_version, &runtime.chromium_version);
    Ok(Discovered {
        kind: BrowserKind::Cef,
        path: platform::canonicalize(&runtime.worker)?,
        source: runtime.source,
        version: Some(version),
    })
}

fn discover_system_chromium() -> Result<Discovered> {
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

pub fn discover_for(engine: Engine, allow_download: bool) -> Result<Discovered> {
    match engine {
        Engine::Cef | Engine::PreferCef => {
            if let Some(runtime) = managed_cef::resolve_from_env()? {
                return discovered_from_cef(runtime);
            }
            let cache_base = crate::runtime_resources::cache_base().ok();
            match managed_cef::resolve(cache_base.as_deref(), allow_download)? {
                Some(runtime) => discovered_from_cef(runtime),
                None => bail!(
                    "Managed CEF runtime is not installed or automatic download is disabled (MH_CEF_AUTO_DOWNLOAD). Set MH_CEF_RUNTIME_DIR or enable managed CEF download."
                ),
            }
        }
        Engine::Chromium => {
            let override_path = std::env::var_os("MH_BROWSER_PATH");
            if override_path.is_some() {
                return resolve_executable(
                    override_path.as_deref(),
                    std::env::var_os("PATH").as_deref(),
                    &[],
                    &[],
                );
            }
            discover_system_chromium()
        }
        Engine::Auto => {
            if let Some(runtime) = managed_cef::resolve_from_env()? {
                return discovered_from_cef(runtime);
            }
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
            let cef_error = match managed_cef::resolve(cache_base.as_deref(), allow_download) {
                Ok(Some(runtime)) => return discovered_from_cef(runtime),
                Ok(None) => None,
                Err(error) => Some(error),
            };
            match discover_system_chromium() {
                Ok(found) => Ok(found),
                Err(chrome_error) => match cef_error {
                    Some(error) => bail!(
                        "Managed CEF runtime failed ({error:#}), and no system Chrome/Chromium/Edge was found. Set MH_CEF_RUNTIME_DIR, MH_CEF_DOWNLOAD_BASE_URL, or MH_BROWSER_PATH."
                    ),
                    None => Err(chrome_error),
                },
            }
        }
    }
}

pub fn discover() -> Result<Discovered> {
    discover_for(Engine::from_env()?, true)
}

pub fn chromium_executable_local() -> Result<PathBuf> {
    discover_for(Engine::Chromium, false).map(|found| found.path)
}

fn resolve_executable(
    override_path: Option<&OsStr>,
    search_path: Option<&OsStr>,
    applications: &[PathBuf],
    fallbacks: &[PathBuf],
) -> Result<Discovered> {
    let usable = mh_managed_assets::fs_util::is_usable_executable;
    let on_path = |name: &OsStr| {
        search_path
            .into_iter()
            .flat_map(std::env::split_paths)
            .map(|directory| directory.join(name))
            .find(|path| usable(path))
    };
    let found = |path: PathBuf, source| {
        Ok(Discovered {
            kind: BrowserKind::Chromium,
            path: platform::canonicalize(&path)?,
            source,
            version: None,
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
    bail!("No CEF runtime or Chrome/Chromium browser was found. Enable managed CEF download (MH_CEF_AUTO_DOWNLOAD), set MH_CEF_RUNTIME_DIR, install Google Chrome (or Chromium, or Microsoft Edge as a fallback) on PATH or in its standard location, or set MH_BROWSER_PATH.")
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
            || [
                "--headless",
                "--remote-debugging",
                "--user-data-dir",
                "--mh-profile",
                "--mh-log",
            ]
            .iter()
            .any(|owned| argument.starts_with(owned))
    }) {
        bail!("MH_BROWSER_ARGS accepts Chromium switches other than --headless, --remote-debugging-*, --user-data-dir, --mh-profile and --mh-log: {argument}");
    }
    Ok(arguments)
}

pub async fn gpu_report(browser: &Chrome, timeout: Duration) -> Result<Value> {
    browser.gpu_report(timeout).await
}

pub fn hardware_compositing(report: &Value) -> Option<bool> {
    report["compositing"]
        .as_str()
        .map(|status| status.starts_with("enabled"))
}

impl Chrome {
    pub async fn supports_h264(&self, cancel: &CancellationToken) -> Result<bool> {
        let page = self.new_page("about:blank").await?;
        let supported = evaluate(&page, r#"Boolean(document.createElement('video').canPlayType('video/mp4; codecs="avc1.42E01E"'))"#.into(), cancel, Duration::from_secs(5)).await;
        let _ = page.close().await;
        Ok(supported? == true)
    }

    pub async fn launch_h264(scratch: &Path, cancel: &CancellationToken) -> Result<Self> {
        let extra = extra_arguments()?;
        let configured = std::env::var_os("MH_BROWSER_PATH").is_some();
        let mut failures = Vec::new();
        let sources: &[&str] = if configured { &["override"] } else { &["cached", "system", "download"] };
        let mut tried = Vec::new();
        let mut cached_failed = false;
        for &source in sources {
            if cancel.is_cancelled() { bail!("Browser launch cancelled"); }
            if source == "download" && cached_failed { continue; }
            let token = cancel.clone();
            let candidate = tokio::task::spawn_blocking(move || -> Result<Option<Discovered>> {
                if matches!(source, "override" | "system") {
                    return discover_for(Engine::Chromium, false).map(Some);
                }
                let cache = crate::runtime_resources::cache_base()?;
                let Some(path) = mh_managed_assets::headless_shell::resolve(&cache, source == "download", || token.is_cancelled())? else {
                    return Ok(None);
                };
                Ok(Some(Discovered {
                    kind: BrowserKind::Chromium,
                    path: platform::canonicalize(&path)?,
                    source: "managed-headless-shell",
                    version: Some(mh_managed_assets::headless_shell::VERSION.into()),
                }))
            }).await?;
            let found = match candidate {
                Ok(Some(found)) => found,
                Ok(None) => {
                    if source == "download" && !mh_managed_assets::auto_download_enabled("MH_BROWSER_AUTO_DOWNLOAD") {
                        failures.push("download: automatic download disabled".into());
                    }
                    continue;
                }
                Err(error) => {
                    if cancel.is_cancelled() { bail!("Browser launch cancelled"); }
                    if source == "cached" { cached_failed = true; }
                    failures.push(format!("{source}: {error:#}"));
                    continue;
                }
            };
            if tried.contains(&found.path) { continue; }
            tried.push(found.path.clone());
            let chrome = match Self::launch_discovered_once(&found, scratch, cancel, false, false, &extra).await {
                Ok(chrome) => chrome,
                Err(error) => {
                    if cancel.is_cancelled() { bail!("Browser launch cancelled"); }
                    failures.push(format!("{source}: {error:#}"));
                    continue;
                }
            };
            match chrome.supports_h264(cancel).await {
                Ok(true) => return Ok(chrome),
                Ok(false) => failures.push(format!("{source}: H.264 unsupported")),
                Err(error) => failures.push(format!("{source}: {error:#}")),
            }
            let _ = chrome.close().await;
            if cancel.is_cancelled() { bail!("Browser launch cancelled"); }
        }
        bail!("CEF cannot decode H.264 MP4 and no compatible browser was available. Set MH_BROWSER_PATH to a compatible Chrome or Edge or enable MH_BROWSER_AUTO_DOWNLOAD. {}", failures.join("; "))
    }

    pub async fn launch(scratch: &Path, cancel: &CancellationToken) -> Result<Self> {
        Self::launch_with(scratch, cancel, false, false, Engine::from_env()?).await
    }

    pub async fn launch_export(
        scratch: &Path,
        cancel: &CancellationToken,
        unlimited_frames: bool,
    ) -> Result<Self> {
        Self::launch_with(scratch, cancel, true, unlimited_frames, Engine::from_env()?).await
    }

    async fn launch_discovered_once(
        discovered: &Discovered,
        scratch: &Path,
        cancel: &CancellationToken,
        capture: bool,
        unlimited_frames: bool,
        extra: &[String],
    ) -> Result<Self> {
        if cancel.is_cancelled() {
            bail!("Browser launch cancelled");
        }
        let profile = BrowserProfile::new(scratch)?;
        let mut command = super::process_guard::command(&discovered.path)?;
        let (process, backend) = match discovered.kind {
            BrowserKind::Cef => {
                cef::configure_command(&profile, &mut command, capture, unlimited_frames, extra)?;
                let mut process = OwnedProcess::spawn(command)?;
                let stdin = process
                    .take_stdin()
                    .context("CEF worker stdin pipe unavailable")?;
                let stdout = process
                    .take_stdout()
                    .context("CEF worker stdout pipe unavailable")?;
                let frame_rate = if capture || unlimited_frames { 240 } else { 120 };
                let connection = match CefConnection::attach(
                    stdin,
                    stdout,
                    profile.path(),
                    frame_rate,
                    cancel,
                    || process.try_wait(),
                )
                .await
                {
                    Ok(connection) => connection,
                    Err(error) => {
                        let _ = process.stop().await;
                        return Err(error);
                    }
                };
                if crate::telemetry::endpoint().is_some() {
                    let ready = connection.ready();
                    crate::telemetry::browser_version(&managed_cef::display_version(
                        &ready.cef_version,
                        &ready.chromium_version,
                    ));
                }
                (process, ChromeBackend::Cef(connection))
            }
            BrowserKind::Chromium => {
                profile.configure_for_executable(
                    &discovered.path,
                    &mut command,
                    capture,
                    unlimited_frames,
                    extra,
                )?;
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
                        tokio::time::timeout(Duration::from_millis(200), connection.browser.version())
                            .await
                    {
                        crate::telemetry::browser_version(&version.product);
                    }
                }
                (process, ChromeBackend::Cdp(connection))
            }
        };
        Ok(Self {
            backend,
            process,
            profile,
            discovered: discovered.clone(),
        })
    }

    async fn launch_with(
        scratch: &Path,
        cancel: &CancellationToken,
        capture: bool,
        unlimited_frames: bool,
        engine: Engine,
    ) -> Result<Self> {
        let extra = extra_arguments()?;
        let discovered = tokio::task::spawn_blocking(move || discover_for(engine, true)).await??;
        Self::launch_resolved(&discovered, scratch, cancel, capture, unlimited_frames, extra).await
    }

    pub async fn launch_resolved_export(discovered: &Discovered, scratch: &Path, cancel: &CancellationToken, unlimited_frames: bool) -> Result<Self> {
        Self::launch_resolved(discovered, scratch, cancel, true, unlimited_frames, extra_arguments()?).await
    }

    async fn launch_resolved(discovered: &Discovered, scratch: &Path, cancel: &CancellationToken, capture: bool, unlimited_frames: bool, extra: Vec<String>) -> Result<Self> {
        match Self::launch_discovered_once(
            discovered,
            scratch,
            cancel,
            capture,
            unlimited_frames,
            &extra,
        )
        .await
        {
            Ok(chrome) => Ok(chrome),
            Err(primary_err) if discovered.kind == BrowserKind::Cef => {
                let can_retry_sw = !cancel.is_cancelled()
                    && !mh_frame_runtime::browser::gpu_disabled_by_env()
                    && !extra.iter().any(|arg| {
                        arg == "--disable-gpu"
                            || arg.starts_with("--use-gl=")
                            || arg.starts_with("--use-angle=")
                    });
                if !can_retry_sw {
                    return Err(primary_err);
                }
                let mut fallback = extra;
                fallback.push("--disable-gpu".to_owned());
                Self::launch_discovered_once(
                    discovered,
                    scratch,
                    cancel,
                    capture,
                    unlimited_frames,
                    &fallback,
                )
                .await
                .map_err(|_| primary_err)
            }
            Err(error) => Err(error),
        }
    }

    #[cfg(test)]
    pub fn pid(&self) -> Option<u32> {
        self.process.id()
    }

    #[cfg(test)]
    pub async fn disconnect_for_test(&mut self) {
        match &mut self.backend {
            ChromeBackend::Cef(connection) => connection.disconnect().await,
            ChromeBackend::Cdp(connection) => {
                let _ = connection.browser.close().await;
            }
        }
    }

    #[cfg(test)]
    pub async fn page_count(&self) -> Result<usize> {
        match &self.backend {
            ChromeBackend::Cef(connection) => Ok(connection.open_page_count()),
            ChromeBackend::Cdp(connection) => Ok(connection.browser.pages().await?.len()),
        }
    }

    pub fn kind(&self) -> BrowserKind {
        self.discovered.kind
    }

    pub fn connected(&self) -> bool {
        match &self.backend {
            ChromeBackend::Cef(connection) => connection.connected(),
            ChromeBackend::Cdp(connection) => connection.connected(),
        }
    }

    pub async fn new_render_window(&self) -> Result<Page> {
        match &self.backend {
            ChromeBackend::Cef(connection) => {
                Ok(Page::Cef(connection.open_page("about:blank", 1280, 720, true).await?))
            }
            ChromeBackend::Cdp(connection) => {
                Ok(Page::Cdp(mh_frame_runtime::new_render_window(&connection.browser).await?))
            }
        }
    }

    pub async fn new_page(&self, url: impl AsRef<str>) -> Result<Page> {
        match &self.backend {
            ChromeBackend::Cef(connection) => {
                Ok(Page::Cef(connection.open_page(url.as_ref(), 1280, 720, true).await?))
            }
            ChromeBackend::Cdp(connection) => {
                Ok(Page::Cdp(connection.browser.new_page(url.as_ref()).await?))
            }
        }
    }

    pub async fn version_product(&self, timeout: Duration) -> Option<String> {
        match &self.backend {
            ChromeBackend::Cef(connection) => {
                let ready = connection.ready();
                Some(managed_cef::display_version(
                    &ready.cef_version,
                    &ready.chromium_version,
                ))
            }
            ChromeBackend::Cdp(connection) => {
                tokio::time::timeout(timeout, connection.browser.version())
                    .await
                    .ok()
                    .and_then(Result::ok)
                    .map(|version| version.product)
            }
        }
    }

    pub async fn gpu_report(&self, timeout: Duration) -> Result<Value> {
        match &self.backend {
            ChromeBackend::Cef(connection) => connection.gpu_report(timeout).await,
            ChromeBackend::Cdp(connection) => {
                let info = tokio::time::timeout(
                    timeout,
                    connection.browser.execute(GetInfoParams::default()),
                )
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
        }
    }

    pub fn capture_diagnostics(&self) -> Result<CaptureDiagnostics> {
        self.profile.capture_diagnostics()
    }

    pub async fn close(mut self) -> Result<()> {
        match self.backend {
            ChromeBackend::Cef(connection) => connection.close().await,
            ChromeBackend::Cdp(connection) => connection.close().await,
        }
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
        result = tokio::time::timeout(timeout, page.evaluate_value(&expression)) => result.context("Browser operation timed out")?,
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
    fn parses_render_engine_names() -> Result<()> {
        assert_eq!(Engine::default(), Engine::PreferCef);
        assert_eq!(Engine::parse("")?, Engine::PreferCef);
        assert!(Engine::default().allows_media_fallback());
        assert!(Engine::Auto.allows_media_fallback());
        assert!(!Engine::Cef.allows_media_fallback());
        assert!(!Engine::Chromium.allows_media_fallback());
        assert_eq!(Engine::parse("auto")?, Engine::Auto);
        assert_eq!(Engine::parse("CEF")?, Engine::Cef);
        assert_eq!(Engine::parse("chromium")?, Engine::Chromium);
        assert_eq!(Engine::parse("chrome")?, Engine::Chromium);
        assert!(Engine::parse("raea").is_err());
        Ok(())
    }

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
            "--mh-profile=/tmp/p",
            "--mh-log=/tmp/l",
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
    use std::os::unix::fs::PermissionsExt;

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
    #[ignore = "requires installed Chrome or CEF runtime; run explicitly in browser verification"]
    async fn browser_evaluates_screenshots_and_reaps_process() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let cancel = CancellationToken::new();
        let chrome = Chrome::launch(scratch.path(), &cancel).await?;
        let pid = chrome.pid().unwrap();
        let page = chrome.new_page("about:blank").await?;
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
            .capture_screenshot_bytes(1280, 720, CaptureFormat::Png, true, None)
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
