use crate::{
    browser::{hardware_gpu_args, hardware_gpu_available, BrowserMode, BrowserProfile},
    CaptureFormat,
};
use anyhow::{anyhow, bail, ensure, Context, Result};
use base64::Engine;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::Cursor,
    path::Path,
    process::{ExitStatus, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{ChildStdin, ChildStdout},
    sync::{oneshot, Mutex as AsyncMutex},
    task::JoinHandle,
};
use tokio_util::sync::CancellationToken;

pub const PROTOCOL_VERSION: u32 = mh_managed_assets::cef::CEF_PROTOCOL_VERSION;
const MAX_META_BYTES: usize = 64 * 1024 * 1024;
const MAX_BIN_BYTES: usize = 256 * 1024 * 1024;

#[derive(Clone, Debug)]
pub struct CefReady {
    pub protocol_version: u32,
    pub cef_version: String,
    pub chromium_version: String,
}

#[derive(Clone, Debug)]
pub struct CefRawFrame {
    pub width: u32,
    pub height: u32,
    pub bgra: Vec<u8>,
    pub capture_ms: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct CaptureClip {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub scale: f64,
}

struct RawReply {
    meta: Value,
    binary: Vec<u8>,
}

struct CefConnectionInner {
    stdin: AsyncMutex<Option<ChildStdin>>,
    pending: Mutex<HashMap<u64, oneshot::Sender<Result<RawReply>>>>,
    next_id: AtomicU64,
    alive: AtomicBool,
    open_pages: std::sync::atomic::AtomicUsize,
    frame_rate: u32,
    ready: CefReady,
}

impl CefConnectionInner {
    async fn call(&self, mut request: Value) -> Result<RawReply> {
        if !self.alive.load(Ordering::Acquire) {
            bail!("CEF worker connection is closed");
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        request["id"] = json!(id);
        let payload = serde_json::to_vec(&request)?;
        let header = (payload.len() as u32).to_le_bytes();
        let (tx, rx) = oneshot::channel();
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id, tx);
        let write_result = async {
            let mut guard = self.stdin.lock().await;
            let stdin = guard
                .as_mut()
                .context("CEF worker stdin is already closed")?;
            stdin.write_all(&header).await?;
            stdin.write_all(&payload).await?;
            stdin.flush().await?;
            anyhow::Ok(())
        }
        .await;
        if let Err(error) = write_result {
            self.pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&id);
            return Err(error.context("Failed to send request to CEF worker"));
        }
        let reply = rx
            .await
            .map_err(|_| anyhow!("CEF worker closed before replying"))??;
        if reply.meta["ok"].as_bool() != Some(true) {
            let message = reply.meta["error"]
                .as_str()
                .unwrap_or("CEF worker request failed");
            bail!("{message}");
        }
        Ok(reply)
    }

    fn fail_all(&self, reason: &str) {
        self.alive.store(false, Ordering::Release);
        let mut guard = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        for (_, tx) in guard.drain() {
            let _ = tx.send(Err(anyhow!("{reason}")));
        }
    }
}

pub struct CefConnection {
    inner: Arc<CefConnectionInner>,
    reader: JoinHandle<()>,
}

#[derive(Clone)]
pub struct CefPage {
    conn: Arc<CefConnectionInner>,
    page_id: i32,
}

pub fn configure_command(
    profile: &BrowserProfile,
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
    configure_command_for_mode(profile, command, mode, unlimited_frames, extra)
}

const DISABLED_NOTIFICATION_FEATURES: &[&str] = &["NativeNotifications", "SystemNotifications"];

fn merge_disabled_features(extra: &[String]) -> (String, Vec<String>) {
    let mut features: Vec<String> = DISABLED_NOTIFICATION_FEATURES
        .iter()
        .map(|name| (*name).to_owned())
        .collect();
    let mut passthrough = Vec::with_capacity(extra.len());
    for arg in extra {
        if let Some(value) = arg.strip_prefix("--disable-features=") {
            for feature in value.split(',').map(str::trim).filter(|s| !s.is_empty()) {
                if !features.iter().any(|existing| existing == feature) {
                    features.push(feature.to_owned());
                }
            }
        } else {
            passthrough.push(arg.clone());
        }
    }
    (format!("--disable-features={}", features.join(",")), passthrough)
}

pub(crate) fn configure_command_for_mode(
    profile: &BrowserProfile,
    command: &mut tokio::process::Command,
    mode: BrowserMode,
    unlimited_frames: bool,
    extra: &[String],
) -> Result<()> {
    let log_path = profile.path().join("chrome.log");
    let _ = std::fs::File::create(&log_path)?;
    let stderr_log = std::fs::File::create(profile.path().join("cef-stderr.log"))?;
    let (disable_features_arg, passthrough_extra) = merge_disabled_features(extra);
    command
        .arg(format!("--mh-profile={}", profile.path().display()))
        .arg(format!("--mh-log={}", log_path.display()))
        .args([
            "--disable-background-networking",
            "--disable-background-timer-throttling",
            "--disable-backgrounding-occluded-windows",
            "--disable-renderer-backgrounding",
            "--disable-hang-monitor",
            "--disable-notifications",
            "--force-color-profile=srgb",
            "--enable-unsafe-swiftshader",
            "--hide-scrollbars",
            "--mute-audio",
        ])
        .arg(disable_features_arg)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(stderr_log);
    #[cfg(target_os = "macos")]
    command.arg("--use-mock-keychain");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.as_std_mut().creation_flags(CREATE_NO_WINDOW);
    }
    let explicit_gpu_override = passthrough_extra.iter().any(|arg| {
        arg == "--disable-gpu" || arg.starts_with("--use-gl=") || arg.starts_with("--use-angle=")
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
    command.args(passthrough_extra);
    Ok(())
}

async fn read_frame(stdout: &mut ChildStdout) -> Result<RawReply> {
    let mut header = [0u8; 8];
    stdout.read_exact(&mut header).await?;
    let meta_len = u32::from_le_bytes(header[0..4].try_into().unwrap()) as usize;
    let bin_len = u32::from_le_bytes(header[4..8].try_into().unwrap()) as usize;
    ensure!(meta_len > 0 && meta_len <= MAX_META_BYTES, "Invalid CEF frame metadata length: {meta_len}");
    ensure!(bin_len <= MAX_BIN_BYTES, "Invalid CEF frame binary length: {bin_len}");
    let mut meta_bytes = vec![0u8; meta_len];
    stdout.read_exact(&mut meta_bytes).await?;
    let meta: Value = serde_json::from_slice(&meta_bytes).context("Invalid CEF frame JSON")?;
    let mut binary = vec![0u8; bin_len];
    if bin_len > 0 {
        stdout.read_exact(&mut binary).await?;
    }
    Ok(RawReply { meta, binary })
}

fn read_startup_logs(profile_dir: &Path) -> String {
    let mut out = String::new();
    for name in ["chrome.log", "cef-stderr.log"] {
        if let Ok(text) = std::fs::read_to_string(profile_dir.join(name)) {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                if !out.is_empty() {
                    out.push('\n');
                }
                let mut start = trimmed.len().saturating_sub(4096);
                while !trimmed.is_char_boundary(start) {
                    start += 1;
                }
                out.push_str(&trimmed[start..]);
            }
        }
    }
    out
}

impl CefConnection {
    pub async fn attach(
        stdin: ChildStdin,
        mut stdout: ChildStdout,
        profile_dir: &Path,
        frame_rate: u32,
        cancel: &CancellationToken,
        mut status: impl FnMut() -> Result<Option<ExitStatus>>,
    ) -> Result<Self> {
        let ready_frame = tokio::time::timeout(Duration::from_secs(20), async {
            let read_fut = read_frame(&mut stdout);
            tokio::pin!(read_fut);
            let mut poll = tokio::time::interval(Duration::from_millis(20));
            loop {
                tokio::select! {
                    result = &mut read_fut => return result,
                    _ = cancel.cancelled() => bail!("CEF worker launch cancelled"),
                    _ = poll.tick() => {
                        if let Some(exit) = status()? {
                            let logs = read_startup_logs(profile_dir);
                            bail!("CEF worker exited during startup ({exit}): {logs}");
                        }
                    }
                }
            }
        })
        .await
        .with_context(|| {
            let logs = read_startup_logs(profile_dir);
            if logs.is_empty() {
                "CEF worker startup timed out".to_owned()
            } else {
                format!("CEF worker startup timed out: {logs}")
            }
        })??;

        let protocol_version = ready_frame.meta["protocolVersion"].as_u64().unwrap_or(0) as u32;
        ensure!(
            ready_frame.meta["event"].as_str() == Some("ready"),
            "Unexpected initial CEF worker message: {}",
            ready_frame.meta
        );
        ensure!(
            protocol_version == PROTOCOL_VERSION,
            "CEF worker protocol mismatch: expected v{PROTOCOL_VERSION}, got v{protocol_version}"
        );
        let ready = CefReady {
            protocol_version,
            cef_version: ready_frame.meta["cefVersion"]
                .as_str()
                .unwrap_or_default()
                .to_owned(),
            chromium_version: ready_frame.meta["chromiumVersion"]
                .as_str()
                .unwrap_or_default()
                .to_owned(),
        };
        let inner = Arc::new(CefConnectionInner {
            stdin: AsyncMutex::new(Some(stdin)),
            pending: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            alive: AtomicBool::new(true),
            open_pages: std::sync::atomic::AtomicUsize::new(0),
            frame_rate: frame_rate.clamp(1, 240),
            ready,
        });
        let reader_inner = Arc::clone(&inner);
        let reader = tokio::spawn(async move {
            loop {
                match read_frame(&mut stdout).await {
                    Ok(reply) => {
                        let id = reply.meta["id"].as_u64().unwrap_or(0);
                        if id == 0 {
                            continue;
                        }
                        let waiter = reader_inner
                            .pending
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .remove(&id);
                        if let Some(tx) = waiter {
                            let _ = tx.send(Ok(reply));
                        }
                    }
                    Err(error) => {
                        reader_inner.fail_all(&format!("CEF worker stream closed: {error}"));
                        break;
                    }
                }
            }
        });
        Ok(Self { inner, reader })
    }

    pub fn connected(&self) -> bool {
        self.inner.alive.load(Ordering::Acquire) && !self.reader.is_finished()
    }

    pub fn ready(&self) -> &CefReady {
        &self.inner.ready
    }

    pub fn open_page_count(&self) -> usize {
        self.inner.open_pages.load(Ordering::Acquire)
    }

    pub async fn disconnect(&self) {
        self.inner.fail_all("CEF worker disconnected");
        self.inner.stdin.lock().await.take();
        self.reader.abort();
    }

    pub async fn open_page(
        &self,
        url: &str,
        width: u32,
        height: u32,
        transparent: bool,
    ) -> Result<CefPage> {
        let reply = self
            .inner
            .call(json!({
                "op": "open",
                "url": url,
                "width": width.max(1),
                "height": height.max(1),
                "transparent": transparent,
                "frameRate": self.inner.frame_rate,
            }))
            .await?;
        let page_id = reply.meta["pageId"]
            .as_i64()
            .context("CEF worker did not return pageId")? as i32;
        self.inner.open_pages.fetch_add(1, Ordering::AcqRel);
        Ok(CefPage {
            conn: Arc::clone(&self.inner),
            page_id,
        })
    }

    pub async fn gpu_report(&self, timeout: Duration) -> Result<Value> {
        let page = tokio::time::timeout(timeout, self.open_page("about:blank", 64, 64, true))
            .await
            .context("CEF GPU report timed out")??;
        let result = page.gpu_report(timeout).await;
        let _ = page.close().await;
        result
    }

    pub async fn close(self) {
        if self.inner.alive.load(Ordering::Acquire) {
            let _ = tokio::time::timeout(
                Duration::from_secs(2),
                self.inner.call(json!({ "op": "shutdown" })),
            )
            .await;
        }
        self.inner.fail_all("CEF worker shut down");
        self.inner.stdin.lock().await.take();
        self.reader.abort();
    }
}

impl Drop for CefConnection {
    fn drop(&mut self) {
        self.inner.fail_all("CEF worker connection dropped");
        self.reader.abort();
    }
}

fn format_cdp_error(payload: &[u8]) -> anyhow::Error {
    if let Ok(value) = serde_json::from_slice::<Value>(payload) {
        if let Some(message) = value["message"].as_str() {
            return anyhow!("{message}");
        }
        return anyhow!("{value}");
    }
    anyhow!("{}", String::from_utf8_lossy(payload))
}

fn format_js_exception(details: &Value) -> anyhow::Error {
    let description = details["exception"]["description"]
        .as_str()
        .filter(|text| !text.trim().is_empty())
        .or_else(|| details["text"].as_str())
        .unwrap_or("JavaScript exception");
    anyhow!(
        "{}",
        description
            .split("\n    at ")
            .next()
            .unwrap_or_default()
            .trim()
    )
}

impl CefPage {
    pub fn id(&self) -> i32 {
        self.page_id
    }

    pub async fn navigate(&self, url: &str) -> Result<()> {
        self.conn
            .call(json!({
                "op": "navigate",
                "pageId": self.page_id,
                "url": url,
            }))
            .await?;
        Ok(())
    }

    pub async fn resize(&self, width: u32, height: u32) -> Result<()> {
        let width = width.max(1);
        let height = height.max(1);
        self.conn
            .call(json!({
                "op": "resize",
                "pageId": self.page_id,
                "width": width,
                "height": height,
            }))
            .await?;
        self.cdp(
            "Emulation.setDeviceMetricsOverride",
            Some(&json!({
                "width": width,
                "height": height,
                "deviceScaleFactor": 1.0,
                "mobile": false,
                "dontSetVisibleSize": false,
                "screenWidth": width,
                "screenHeight": height,
            })),
        )
        .await
        .context("Cannot apply CEF viewport metrics")?;
        self.cdp(
            "Emulation.setFocusEmulationEnabled",
            Some(&json!({ "enabled": true })),
        )
        .await
        .context("Cannot activate CEF viewport focus")?;
        Ok(())
    }

    pub async fn cdp(&self, method: &str, params: Option<&Value>) -> Result<Value> {
        let mut request = json!({
            "op": "cdp",
            "pageId": self.page_id,
            "method": method,
        });
        if let Some(params) = params {
            request["paramsJson"] = json!(serde_json::to_string(params)?);
        }
        let reply = self.conn.call(request).await?;
        if reply.meta["cdpOk"].as_bool() != Some(true) {
            return Err(format_cdp_error(&reply.binary));
        }
        if reply.binary.is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_slice(&reply.binary).context("Invalid CDP response JSON from CEF worker")
    }

    pub async fn evaluate(&self, expression: &str) -> Result<Value> {
        let response = self
            .cdp(
                "Runtime.evaluate",
                Some(&json!({
                    "expression": expression,
                    "awaitPromise": true,
                    "returnByValue": true,
                })),
            )
            .await?;
        if let Some(details) = response.get("exceptionDetails").filter(|v| !v.is_null()) {
            return Err(format_js_exception(details));
        }
        let result = &response["result"];
        if result["type"].as_str() == Some("undefined") {
            return Ok(Value::Null);
        }
        if let Some(value) = result.get("value") {
            return Ok(value.clone());
        }
        Ok(Value::Null)
    }

    pub async fn set_page_scale(&self, factor: f64) -> Result<()> {
        self.cdp(
            "Emulation.setPageScaleFactor",
            Some(&json!({ "pageScaleFactor": factor })),
        )
        .await?;
        Ok(())
    }

    pub async fn set_default_background(&self, rgba: Option<(u8, u8, u8, f64)>) -> Result<()> {
        let params = match rgba {
            Some((r, g, b, a)) => json!({ "color": { "r": r, "g": g, "b": b, "a": a } }),
            None => json!({}),
        };
        self.cdp("Emulation.setDefaultBackgroundColorOverride", Some(&params))
            .await?;
        Ok(())
    }

    pub async fn click_selector(&self, selector: &str) -> Result<()> {
        let expr = format!(
            "(() => {{ const el = document.querySelector({}); if (!el) return null; el.scrollIntoView({{block:'center',inline:'center'}}); const r = el.getBoundingClientRect(); return {{ x: r.left + r.width / 2, y: r.top + r.height / 2 }}; }})()",
            serde_json::to_string(selector)?
        );
        let point = self.evaluate(&expr).await?;
        let x = point["x"]
            .as_f64()
            .with_context(|| format!("Element not found: {selector}"))?;
        let y = point["y"]
            .as_f64()
            .with_context(|| format!("Element not found: {selector}"))?;
        self.cdp(
            "Input.dispatchMouseEvent",
            Some(&json!({ "type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1 })),
        )
        .await?;
        self.cdp(
            "Input.dispatchMouseEvent",
            Some(&json!({ "type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1 })),
        )
        .await?;
        Ok(())
    }

    pub async fn gpu_report(&self, timeout: Duration) -> Result<Value> {
        let info = tokio::time::timeout(
            timeout,
            self.evaluate(
                "(() => { const c = document.createElement('canvas'); const gl = c.getContext('webgl2') || c.getContext('webgl'); if (!gl) return { webgl: false }; const ext = gl.getExtension('WEBGL_debug_renderer_info'); return { webgl: true, vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR), renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) }; })()",
            ),
        )
        .await
        .context("Browser GPU report timed out")??;
        let has_webgl = info["webgl"].as_bool() == Some(true);
        let renderer = info["renderer"].as_str().filter(|v| !v.trim().is_empty());
        let vendor = info["vendor"].as_str().filter(|v| !v.trim().is_empty());
        let device = renderer.or(vendor).map(str::to_owned);
        let lower = renderer.unwrap_or("").to_ascii_lowercase();
        let software = !has_webgl
            || lower.contains("swiftshader")
            || lower.contains("llvmpipe")
            || lower.contains("softpipe")
            || lower.contains("software")
            || lower.contains("microsoft basic render driver");
        let status = if software { "disabled_software" } else { "enabled" };
        Ok(json!({
            "compositing": status,
            "rasterization": status,
            "webgl": if has_webgl { status } else { "disabled_off" },
            "device": device,
            "driver": Value::Null,
        }))
    }

    pub async fn capture_bgra(
        &self,
        expected_width: u32,
        expected_height: u32,
    ) -> Result<CefRawFrame> {
        let started = Instant::now();
        let reply = self
            .conn
            .call(json!({
                "op": "capture",
                "pageId": self.page_id,
            }))
            .await?;
        let width = reply.meta["width"]
            .as_u64()
            .context("CEF capture missing width")? as u32;
        let height = reply.meta["height"]
            .as_u64()
            .context("CEF capture missing height")? as u32;
        if expected_width > 0 && expected_height > 0 {
            ensure!(
                width == expected_width && height == expected_height,
                "CEF capture dimensions ({width}x{height}) differ from request ({expected_width}x{expected_height})"
            );
        }
        let expected_bytes = (width as usize)
            .checked_mul(height as usize)
            .and_then(|pixels| pixels.checked_mul(4))
            .context("CEF capture dimensions overflow")?;
        ensure!(
            reply.binary.len() == expected_bytes,
            "CEF capture byte count mismatch: expected {expected_bytes}, got {}",
            reply.binary.len()
        );
        Ok(CefRawFrame {
            width,
            height,
            bgra: reply.binary,
            capture_ms: started.elapsed().as_secs_f64() * 1000.0,
        })
    }

    pub async fn capture_screenshot(
        &self,
        width: u32,
        height: u32,
        format: CaptureFormat,
        straight_alpha: bool,
        clip: Option<CaptureClip>,
    ) -> Result<(Vec<u8>, f64)> {
        let needs_cdp_shot = matches!(format, CaptureFormat::Jpeg { .. })
            || clip.is_some_and(|c| (c.scale - 1.0).abs() > 1e-6);
        if needs_cdp_shot {
            let started = Instant::now();
            let mut params = match format {
                CaptureFormat::Jpeg { quality } => json!({
                    "format": "jpeg",
                    "quality": quality.clamp(1, 100),
                    "fromSurface": true,
                    "captureBeyondViewport": false,
                    "optimizeForSpeed": true,
                }),
                CaptureFormat::Png | CaptureFormat::Rgba => json!({
                    "format": "png",
                    "fromSurface": true,
                    "captureBeyondViewport": false,
                    "optimizeForSpeed": true,
                }),
            };
            if let Some(c) = clip {
                params["clip"] = json!({
                    "x": c.x,
                    "y": c.y,
                    "width": c.width,
                    "height": c.height,
                    "scale": c.scale,
                });
            }
            let response = self.cdp("Page.captureScreenshot", Some(&params)).await?;
            let data = response["data"]
                .as_str()
                .context("CEF screenshot response missing data")?;
            let bytes = base64::engine::general_purpose::STANDARD.decode(data)?;
            let out = if matches!(format, CaptureFormat::Rgba) {
                decode_png_to_rgba(&bytes)?.0
            } else {
                bytes
            };
            return Ok((out, started.elapsed().as_secs_f64() * 1000.0));
        }

        let raw = self.capture_bgra(width, height).await?;
        let (rgba, out_w, out_h) = if let Some(c) = clip {
            let cropped = crop_bgra(&raw.bgra, raw.width, raw.height, c)?;
            let converted = bgra_to_rgba(&cropped.0, straight_alpha);
            (converted, cropped.1, cropped.2)
        } else {
            (bgra_to_rgba(&raw.bgra, straight_alpha), raw.width, raw.height)
        };
        let bytes = match format {
            CaptureFormat::Rgba => rgba,
            CaptureFormat::Png => encode_rgba_png(&rgba, out_w, out_h)?,
            CaptureFormat::Jpeg { .. } => unreachable!(),
        };
        Ok((bytes, raw.capture_ms))
    }

    pub async fn close(&self) -> Result<()> {
        let result = self
            .conn
            .call(json!({
                "op": "close_page",
                "pageId": self.page_id,
            }))
            .await;
        self.conn.open_pages.fetch_sub(1, Ordering::AcqRel);
        result?;
        Ok(())
    }
}

pub fn bgra_to_rgba(bgra: &[u8], straight_alpha: bool) -> Vec<u8> {
    if straight_alpha {
        bgra_premul_to_rgba_straight(bgra)
    } else {
        bgra_opaque_to_rgba(bgra)
    }
}

pub fn bgra_premul_to_rgba_straight(bgra: &[u8]) -> Vec<u8> {
    let mut rgba = vec![0u8; bgra.len()];
    for (src, dst) in bgra.chunks_exact(4).zip(rgba.chunks_exact_mut(4)) {
        let a = src[3];
        if a == 255 {
            dst[0] = src[2];
            dst[1] = src[1];
            dst[2] = src[0];
            dst[3] = 255;
        } else if a > 0 {
            let au = u32::from(a);
            let half = au / 2;
            dst[0] = ((u32::from(src[2]) * 255 + half) / au).min(255) as u8;
            dst[1] = ((u32::from(src[1]) * 255 + half) / au).min(255) as u8;
            dst[2] = ((u32::from(src[0]) * 255 + half) / au).min(255) as u8;
            dst[3] = a;
        }
    }
    rgba
}

pub fn bgra_opaque_to_rgba(bgra: &[u8]) -> Vec<u8> {
    let mut rgba = vec![0u8; bgra.len()];
    for (src, dst) in bgra.chunks_exact(4).zip(rgba.chunks_exact_mut(4)) {
        dst[0] = src[2];
        dst[1] = src[1];
        dst[2] = src[0];
        dst[3] = 255;
    }
    rgba
}

fn crop_bgra(bgra: &[u8], width: u32, height: u32, clip: CaptureClip) -> Result<(Vec<u8>, u32, u32)> {
    let x0 = (clip.x.floor().max(0.0) as u32).min(width);
    let y0 = (clip.y.floor().max(0.0) as u32).min(height);
    let cw = (clip.width.round().max(1.0) as u32).min(width.saturating_sub(x0));
    let ch = (clip.height.round().max(1.0) as u32).min(height.saturating_sub(y0));
    ensure!(cw > 0 && ch > 0, "Empty capture clip rectangle");
    let src_stride = width as usize * 4;
    let dst_stride = cw as usize * 4;
    let mut out = vec![0u8; dst_stride * ch as usize];
    for row in 0..ch as usize {
        let src_off = (y0 as usize + row) * src_stride + x0 as usize * 4;
        let dst_off = row * dst_stride;
        out[dst_off..dst_off + dst_stride].copy_from_slice(&bgra[src_off..src_off + dst_stride]);
    }
    Ok((out, cw, ch))
}

pub fn encode_rgba_png(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(Cursor::new(&mut out), width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_source_srgb(png::SrgbRenderingIntent::Perceptual);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header()?;
        writer.write_image_data(rgba)?;
    }
    Ok(out)
}

pub(crate) fn decode_png_to_rgba(png_bytes: &[u8]) -> Result<(Vec<u8>, u32, u32)> {
    let mut decoder = png::Decoder::new(Cursor::new(png_bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16 | png::Transformations::ALPHA);
    let mut reader = decoder.read_info()?;
    let mut buf = vec![0u8; reader.output_buffer_size().context("Invalid PNG output size")?];
    let info = reader.next_frame(&mut buf)?;
    buf.truncate(info.buffer_size());
    if info.color_type == png::ColorType::Rgb {
        let mut rgba = Vec::with_capacity((info.width * info.height * 4) as usize);
        for px in buf.chunks_exact(3) {
            rgba.extend_from_slice(&[px[0], px[1], px[2], 255]);
        }
        return Ok((rgba, info.width, info.height));
    }
    ensure!(info.color_type == png::ColorType::Rgba, "Unsupported PNG color type: {:?}", info.color_type);
    Ok((buf, info.width, info.height))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unpremultiplies_bgra_to_straight_rgba_and_preserves_opaque_and_zero_alpha() {
        let bgra = [
            25, 50, 100, 128,
            10, 20, 30, 255,
            99, 88, 77, 0,
        ];
        let rgba = bgra_premul_to_rgba_straight(&bgra);
        assert_eq!(rgba, [199, 100, 50, 128, 30, 20, 10, 255, 0, 0, 0, 0]);
        assert_eq!(bgra_opaque_to_rgba(&[10, 20, 30, 0]), [30, 20, 10, 255]);
    }

    #[test]
    fn encodes_and_decodes_rgba_png_roundtrip() -> Result<()> {
        let pixels = vec![255, 0, 128, 200, 10, 20, 30, 255, 0, 0, 0, 0, 40, 80, 120, 64];
        let encoded = encode_rgba_png(&pixels, 2, 2)?;
        let (decoded, w, h) = decode_png_to_rgba(&encoded)?;
        assert_eq!((w, h), (2, 2));
        assert_eq!(decoded, pixels);
        Ok(())
    }

    #[test]
    fn formats_js_exception_without_stack_frames() {
        let details = json!({
            "text": "Uncaught",
            "exception": { "description": "Error: boom\n    at foo (x.js:1:2)\n    at bar" }
        });
        assert_eq!(format_js_exception(&details).to_string(), "Error: boom");
    }

    #[test]
    fn configure_command_sets_profile_log_and_gpu_flags() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let profile = BrowserProfile::new(scratch.path())?;
        let mut cmd = tokio::process::Command::new("mh-cef-worker");
        configure_command(&profile, &mut cmd, true, true, &["--disable-gpu".to_owned()])?;
        let args: Vec<String> = cmd
            .as_std()
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert!(args.iter().any(|a| a.starts_with("--mh-profile=")));
        assert!(args.iter().any(|a| a.starts_with("--mh-log=")));
        assert!(args.iter().any(|a| a == "--disable-notifications"));
        assert!(args
            .iter()
            .any(|a| a == "--disable-features=NativeNotifications,SystemNotifications"));
        assert!(args.iter().any(|a| a == "--run-all-compositor-stages-before-draw"));
        assert!(args.iter().any(|a| a == "--disable-frame-rate-limit"));
        assert!(args.iter().any(|a| a == "--disable-gpu"));
        assert!(!args.iter().any(|a| a == "--enable-gpu-rasterization"));
        Ok(())
    }

    #[test]
    fn configure_command_merges_extra_disable_features_without_re_enabling_notifications() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let profile = BrowserProfile::new(scratch.path())?;
        let mut cmd = tokio::process::Command::new("mh-cef-worker");
        configure_command(
            &profile,
            &mut cmd,
            false,
            false,
            &[
                "--disable-features=MediaRouter,NativeNotifications".to_owned(),
                "--disable-features=CustomFeature".to_owned(),
            ],
        )?;
        let disable_feature_args: Vec<String> = cmd
            .as_std()
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .filter(|a| a.starts_with("--disable-features="))
            .collect();
        assert_eq!(
            disable_feature_args,
            vec!["--disable-features=NativeNotifications,SystemNotifications,MediaRouter,CustomFeature"]
        );
        Ok(())
    }
}
