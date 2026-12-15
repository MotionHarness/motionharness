use crate::host::{browser, domain, files};
use anyhow::{ensure, Context, Result};
use axum::{response::Html, routing::get, Router};
use base64::Engine;
use chromiumoxide::cdp::browser_protocol::page::Viewport;
use mh_frame_runtime::server::bind_browser_listener;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;

pub(crate) const PROTOCOL: &str = "mh-template-preview-v1";
const MAX_TIMES: usize = 32;
pub(crate) const MAX_CANVAS_PIXELS: i64 = 16_777_216;
const MAX_SHEET_HEIGHT: i64 = 16_384;
const DEFAULT_FRACTIONS: [f64; 5] = [0.15, 0.35, 0.55, 0.75, 0.90];

pub(crate) struct ManifestCanvas<'a> {
    pub build_id: &'a str,
    pub project_type: &'a str,
    pub frame_entry: &'a str,
    pub width: i64,
    pub height: i64,
    pub duration: f64,
    pub document: Option<&'a Value>,
}

pub(crate) fn parse_manifest_canvas<'a>(
    manifest: &'a Value,
    missing_build_id: &'static str,
    missing_project_type: &'static str,
) -> Result<ManifestCanvas<'a>> {
    let build_id = manifest["buildId"].as_str().context(missing_build_id)?;
    let project_type = manifest["projectType"]
        .as_str()
        .context(missing_project_type)?;
    let frame_entry = manifest["frame"].as_str().unwrap_or("frame.html");
    ensure!(
        frame_entry == "frame.html",
        "Unsupported runtime frame entry {frame_entry:?}"
    );
    let settings = &manifest["settings"];
    let raw_w = domain::number(&settings["width"])?;
    let raw_h = domain::number(&settings["height"])?;
    ensure!(
        raw_w.fract() == 0.0 && raw_h.fract() == 0.0,
        "Template canvas dimensions must be integers"
    );
    let width = raw_w as i64;
    let height = raw_h as i64;
    let duration = domain::number(&settings["duration"])?;
    ensure!(
        width > 0
            && height > 0
            && width <= 8192
            && height <= 8192
            && width.saturating_mul(height) <= MAX_CANVAS_PIXELS,
        "Invalid template canvas dimensions ({width}x{height})"
    );
    let document = if project_type == "pro" {
        ensure!(
            manifest["document"].is_object(),
            "Pro template runtime manifest is missing its document"
        );
        Some(&manifest["document"])
    } else {
        None
    };
    Ok(ManifestCanvas {
        build_id,
        project_type,
        frame_entry,
        width,
        height,
        duration,
        document,
    })
}

pub(crate) fn build_frame_identity_and_url(
    base_url: &url::Url,
    frame_entry: &str,
    session_id: &str,
    version_id: &str,
    manifest_sha256: &str,
    build_id: &str,
) -> Result<(Value, url::Url)> {
    let identity = json!({
        "protocol": PROTOCOL,
        "session": session_id,
        "versionId": version_id,
        "manifestSha256": manifest_sha256,
        "buildId": build_id,
    });
    let mut frame_url = base_url.join(frame_entry)?;
    ensure!(
        frame_url.origin() == base_url.origin(),
        "Template frame URL must stay on the runtime origin"
    );
    frame_url
        .query_pairs_mut()
        .append_pair("protocol", PROTOCOL)
        .append_pair("session", session_id)
        .append_pair("versionId", version_id)
        .append_pair("manifestSha256", manifest_sha256)
        .append_pair("buildId", build_id);
    Ok((identity, frame_url))
}

pub(crate) struct PreviewHost {
    chrome: browser::Chrome,
    pub(crate) page: browser::Page,
    width: u32,
    height: u32,
    shutdown_tx: tokio::sync::oneshot::Sender<()>,
    server_task: tokio::task::JoinHandle<()>,
}

impl PreviewHost {
    pub(crate) async fn start(
        listener: TcpListener,
        origin: &str,
        html: String,
        width: i64,
        height: i64,
        scratch: &Path,
        cancel: &CancellationToken,
        open_timeout_error: &'static str,
    ) -> Result<Self> {
        let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
        let app = Router::new().route("/", get(move || async move { Html(html) }));
        let server_task = tokio::spawn(async move {
            let _ = axum::serve(listener, app)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await;
        });
        let chrome = match browser::Chrome::launch_export(scratch, cancel, false).await {
            Ok(chrome) => chrome,
            Err(error) => {
                let _ = shutdown_tx.send(());
                let _ = server_task.await;
                return Err(error);
            }
        };
        let setup: Result<browser::Page> = async {
            let page = chrome.new_render_window().await?;
            browser::viewport(&page, width, height).await?;
            tokio::time::timeout(Duration::from_secs(30), page.goto(origin))
                .await
                .context(open_timeout_error)??;
            browser::evaluate(
                &page,
                "globalThis.__mhRuntimeReady".into(),
                cancel,
                Duration::from_secs(30),
            )
            .await?;
            Ok(page)
        }
        .await;
        match setup {
            Ok(page) => Ok(Self {
                chrome,
                page,
                width: width.max(1) as u32,
                height: height.max(1) as u32,
                shutdown_tx,
                server_task,
            }),
            Err(error) => {
                let _ = chrome.close().await;
                let _ = shutdown_tx.send(());
                let _ = server_task.await;
                Err(error)
            }
        }
    }

    pub(crate) async fn capture_frame(
        &self,
        time_expr: &str,
        clip: Option<Viewport>,
        cancel: &CancellationToken,
    ) -> Result<(String, Vec<u8>)> {
        browser::evaluate(
            &self.page,
            format!("globalThis.__mhCaptureHubFrame({time_expr})"),
            cancel,
            Duration::from_secs(30),
        )
        .await?;
        let clip = clip.map(|c| mh_frame_runtime::cef::CaptureClip {
            x: c.x,
            y: c.y,
            width: c.width,
            height: c.height,
            scale: c.scale,
        });
        let bytes = tokio::time::timeout(
            Duration::from_secs(30),
            self.page.capture_screenshot_bytes(
                self.width,
                self.height,
                mh_frame_runtime::CaptureFormat::Png,
                true,
                clip,
            ),
        )
        .await
        .context("Timed out capturing template frame screenshot")??;
        let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
        Ok((encoded, bytes))
    }

    pub(crate) async fn close(self) {
        let _ = self.page.close().await;
        let _ = self.chrome.close().await;
        let _ = self.shutdown_tx.send(());
        let _ = self.server_task.await;
    }
}

pub(crate) fn default_times(duration: f64) -> Result<Vec<f64>> {
    ensure!(duration.is_finite() && duration > 0.0, "Template duration must be positive");
    let mut result = Vec::with_capacity(DEFAULT_FRACTIONS.len());
    for fraction in DEFAULT_FRACTIONS {
        let time = ((duration * fraction) * 100.0).round() / 100.0;
        let clamped = time.clamp(0.0, duration);
        if result.last().is_none_or(|prev: &f64| (*prev - clamped).abs() >= 1e-6) {
            result.push(clamped);
        }
    }
    if result.is_empty() {
        result.push(0.0);
    }
    Ok(result)
}

pub(crate) fn parse_times(raw: Option<&str>, duration: f64) -> Result<Vec<f64>> {
    ensure!(duration.is_finite() && duration > 0.0, "Template duration must be positive");
    let Some(raw) = raw else {
        return default_times(duration);
    };
    let parsed: Value = serde_json::from_str(raw)
        .context("--times must be a JSON array of seconds, e.g. '[0.5, 1.5, 3]'")?;
    let array = parsed
        .as_array()
        .context("--times must be a JSON array of seconds")?;
    ensure!(
        !array.is_empty() && array.len() <= MAX_TIMES,
        "Preview requires 1–32 times"
    );
    let mut times = Vec::with_capacity(array.len());
    for value in array {
        let time = domain::number(value)?;
        ensure!(
            time >= 0.0 && time <= duration,
            "Preview times must be within [0, {duration}] seconds"
        );
        times.push(time);
    }
    Ok(times)
}

fn safe_inline_json(value: &Value) -> Result<String> {
    Ok(serde_json::to_string(value)?.replace('<', "\\u003c"))
}

pub(crate) fn host_html(
    frame_url: &str,
    width: i64,
    height: i64,
    identity: &Value,
    document: Option<&Value>,
) -> Result<String> {
    let iframe_src = safe_inline_json(&json!(frame_url))?;
    let identity_json = safe_inline_json(identity)?;
    let document_json = match document {
        Some(doc) => safe_inline_json(doc)?,
        None => "null".to_owned(),
    };
    Ok(format!(
        r#"<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
html, body {{ margin: 0; padding: 0; width: {width}px; height: {height}px; overflow: hidden; background: #000; }}
#mh-frame {{ border: 0; display: block; width: {width}px; height: {height}px; }}
</style>
</head>
<body>
<iframe id="mh-frame" sandbox="allow-scripts" referrerpolicy="no-referrer" allow="autoplay"></iframe>
<script>
(() => {{
  const identity = {identity_json};
  const proDocument = {document_json};
  const iframe = document.getElementById('mh-frame');
  let port = null;
  let serial = 0;
  let pending = null;

  const matchesIdentity = data => (
    !!data && typeof data === 'object' &&
    data.protocol === identity.protocol &&
    data.session === identity.session &&
    data.versionId === identity.versionId &&
    data.manifestSha256 === identity.manifestSha256 &&
    data.buildId === identity.buildId
  );

  const readyPromise = new Promise((resolve, reject) => {{
    const timer = setTimeout(() => reject(new Error('Timed out waiting for template runtime handshake')), 30000);
    window.addEventListener('message', event => {{
      if (event.source !== iframe.contentWindow) return;
      const data = event.data;
      if (!matchesIdentity(data) || data.type !== 'ready' || port) return;
      const channel = new MessageChannel();
      port = channel.port1;
      port.onmessage = msg => {{
        const reply = msg.data;
        if (!matchesIdentity(reply) || !pending) return;
        if (reply.epoch !== 1 || reply.revision !== 0 || reply.requestId !== pending.requestId) return;
        if (reply.type === 'presented') {{
          if (Math.abs(Number(reply.time) - pending.time) >= 1e-6) return;
          const current = pending; pending = null;
          current.resolve({{ time: reply.time, requestId: reply.requestId }});
        }} else if (reply.type === 'error') {{
          const current = pending; pending = null;
          current.reject(new Error(reply.message || 'Template frame render failed'));
        }}
      }};
      port.start();
      iframe.contentWindow.postMessage({{ ...identity, type: 'connect', locale: 'en' }}, '*', [channel.port2]);
      clearTimeout(timer);
      resolve(true);
    }});
  }});

  iframe.src = {iframe_src};

  globalThis.__mhRuntimeReady = readyPromise;
  globalThis.__mhCaptureHubFrame = async time => {{
    await readyPromise;
    return new Promise((resolve, reject) => {{
      const requestId = ++serial;
      pending = {{ requestId, time, resolve, reject }};
      const target = {{ epoch: 1, requestId, revision: 0, time, playing: false }};
      if (proDocument !== null) target.document = proDocument;
      port.postMessage({{ ...identity, type: 'target', target }});
    }});
  }};
}})();
</script>
</body>
</html>"#
    ))
}

pub(crate) struct CaptureRequest<'a> {
    pub template_id: &'a str,
    pub version_id: &'a str,
    pub fixed_link: &'a str,
    pub raw_times: Option<&'a str>,
    pub contact_sheet: bool,
    pub columns: u64,
    pub output_dir: &'a Path,
}

pub(crate) fn run<F>(request: CaptureRequest<'_>, fetch_runtime: F) -> Result<Value>
where
    F: FnOnce(&str) -> Result<Value>,
{
    ensure!(
        (1..=8).contains(&request.columns),
        "--columns must be an integer from 1 to 8"
    );
    crate::platform::run_cancellable("Hub template preview cancelled", |cancel| async move {
        run_async(request, fetch_runtime, &cancel).await
    })
}

async fn run_async<F>(
    request: CaptureRequest<'_>,
    fetch_runtime: F,
    cancel: &CancellationToken,
) -> Result<Value>
where
    F: FnOnce(&str) -> Result<Value>,
{
    let listener = bind_browser_listener().await?;
    let port = listener.local_addr()?.port();
    let studio_origin = format!("http://127.0.0.1:{port}");

    let runtime_info = fetch_runtime(&studio_origin)?;
    let manifest = &runtime_info["manifest"];
    let base_url_str = runtime_info["baseUrl"]
        .as_str()
        .context("Hub runtime baseUrl missing")?;
    let base_url = url::Url::parse(base_url_str).context("Invalid Hub runtime baseUrl")?;
    let manifest_sha256 = runtime_info["manifestSha256"]
        .as_str()
        .context("Hub runtime manifestSha256 missing")?;
    let canvas = parse_manifest_canvas(
        manifest,
        "Hub runtime manifest.buildId missing",
        "Hub runtime manifest.projectType missing",
    )?;
    let (width, height, duration) = (canvas.width, canvas.height, canvas.duration);

    let times = parse_times(request.raw_times, duration)?;
    let columns = request.columns.min(times.len() as u64).max(1);
    if request.contact_sheet {
        let rows = times.len().div_ceil(columns as usize) as i64;
        let tile_h = ((480.0 * height as f64 / width as f64).round() as i64).max(1) + 32;
        ensure!(
            rows.saturating_mul(tile_h) <= MAX_SHEET_HEIGHT,
            "Contact sheet height exceeds browser canvas limits; reduce frame count or omit --contact-sheet"
        );
    }

    for index in 0..times.len() {
        let candidate = request.output_dir.join(format!("frame-{:02}.png", index + 1));
        ensure!(
            !candidate.exists(),
            "Preview output already exists at {}; use a fresh --output-dir",
            candidate.display()
        );
    }
    if request.contact_sheet {
        let sheet_path = request.output_dir.join("contact-sheet.png");
        ensure!(
            !sheet_path.exists(),
            "Contact sheet already exists at {}; use a fresh --output-dir",
            sheet_path.display()
        );
    }

    let session_id = format!("cli-{port}-{}", std::process::id());
    let (identity, frame_url) = build_frame_identity_and_url(
        &base_url,
        canvas.frame_entry,
        &session_id,
        request.version_id,
        manifest_sha256,
        canvas.build_id,
    )?;
    let html = host_html(frame_url.as_str(), width, height, &identity, canvas.document)?;

    std::fs::create_dir_all(request.output_dir).with_context(|| {
        format!(
            "Create preview output directory {}",
            request.output_dir.display()
        )
    })?;
    let scratch = tempfile::tempdir()?;
    let host = PreviewHost::start(
        listener,
        &studio_origin,
        html,
        width,
        height,
        scratch.path(),
        cancel,
        "Timed out opening local Hub preview host",
    )
    .await?;

    let mut written_files: Vec<PathBuf> = Vec::new();
    let capture_result: Result<Value> = async {
        if request.contact_sheet {
            let rows = times.len().div_ceil(columns as usize);
            browser::evaluate(
                &host.page,
                format!(
                    "(() => {{ const canvas = document.createElement('canvas'); canvas.width = {columns} * 480; canvas.height = {rows} * (Math.round(480 * {height} / {width}) + 32); const ctx = canvas.getContext('2d'); ctx.fillStyle = '#eee'; ctx.fillRect(0,0,canvas.width,canvas.height); globalThis.__mhContactSheet = canvas; return true; }})()"
                ),
                cancel,
                Duration::from_secs(5),
            )
            .await?;
        }

        let mut frames = Vec::with_capacity(times.len());
        for (index, time) in times.iter().copied().enumerate() {
            ensure!(!cancel.is_cancelled(), "Hub template preview cancelled");
            let (encoded, bytes) = host.capture_frame(&time.to_string(), None, cancel).await?;
            let file_name = format!("frame-{:02}.png", index + 1);
            let path: PathBuf = request.output_dir.join(&file_name);
            files::atomic_write(&path, &bytes)?;
            written_files.push(path);

            if request.contact_sheet {
                let label = serde_json::to_string(&format!("{} · {time} s", index + 1))?;
                browser::evaluate(
                    &host.page,
                    format!(
                        "(async () => {{ const image = new Image(); image.src = 'data:image/png;base64,{encoded}'; await image.decode(); const canvas = globalThis.__mhContactSheet, ctx = canvas.getContext('2d'), h = Math.round(480 * image.height / image.width), x = ({index} % {columns}) * 480, y = Math.floor({index} / {columns}) * (h + 32); ctx.fillStyle = '#fff'; ctx.fillRect(x,y,480,32); ctx.fillStyle = '#111'; ctx.font = '18px Arial'; ctx.fillText({label},x + 10,y + 23); ctx.drawImage(image,x,y + 32,480,h); return true; }})()"
                    ),
                    cancel,
                    Duration::from_secs(15),
                )
                .await?;
            }
            frames.push(json!({ "time": time, "file": file_name }));
        }

        let mut receipt = json!({
            "templateId": request.template_id,
            "versionId": request.version_id,
            "projectType": canvas.project_type,
            "width": width,
            "height": height,
            "duration": duration,
            "directory": files::display_path(request.output_dir),
            "frames": frames,
            "fixedLink": request.fixed_link,
        });
        if request.contact_sheet {
            let sheet = browser::evaluate(
                &host.page,
                "(() => { const canvas = globalThis.__mhContactSheet; return canvas.toDataURL('image/png').split(',')[1]; })()".into(),
                cancel,
                Duration::from_secs(15),
            )
            .await?;
            let b64 = sheet.as_str().context("Contact sheet data unavailable")?;
            let bytes = base64::engine::general_purpose::STANDARD.decode(b64)?;
            let sheet_name = "contact-sheet.png";
            let sheet_path = request.output_dir.join(sheet_name);
            files::atomic_write(&sheet_path, &bytes)?;
            written_files.push(sheet_path);
            receipt["contactSheet"] = json!(sheet_name);
        }
        Ok(receipt)
    }
    .await;

    if capture_result.is_err() {
        for path in &written_files {
            let _ = std::fs::remove_file(path);
        }
    }
    host.close().await;
    capture_result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_times_sample_interior_proportionally() {
        let times = default_times(10.0).unwrap();
        assert_eq!(times, vec![1.5, 3.5, 5.5, 7.5, 9.0]);
    }

    #[test]
    fn parse_times_rejects_out_of_range_and_empty() {
        assert!(parse_times(Some("[]"), 10.0).is_err());
        assert!(parse_times(Some("[0]"), 0.0).is_err());
        assert!(parse_times(Some("[-0.1]"), 10.0).is_err());
        assert!(parse_times(Some("[10.5]"), 10.0).is_err());
        assert_eq!(parse_times(Some("[0, 2.5, 10]"), 10.0).unwrap(), vec![0.0, 2.5, 10.0]);
    }

    #[test]
    fn host_html_escapes_script_tags_and_sets_sandbox() {
        let html = host_html(
            "https://preview.example/experience/tok/frame.html?protocol=mh-template-preview-v1",
            1920,
            1080,
            &json!({"protocol": PROTOCOL, "session": "s1", "versionId": "v1", "manifestSha256": "h1", "buildId": "b1"}),
            Some(&json!({"title": "</script><script>alert(1)</script>"})),
        )
        .unwrap();
        assert!(html.contains("__mhCaptureHubFrame"));
        assert!(html.contains("sandbox=\"allow-scripts\""));
        assert!(html.contains("referrerpolicy=\"no-referrer\""));
        assert!(html.contains("event.source !== iframe.contentWindow"));
        assert!(!html.contains("</script><script>"));
        assert!(html.contains("\\u003c/script>"));
    }

    #[test]
    fn browser_port_filter_blocks_unsafe_ports() {
        use mh_frame_runtime::server::browser_port_allowed;
        assert!(!browser_port_allowed(80));
        assert!(!browser_port_allowed(6000));
        assert!(!browser_port_allowed(10080));
        assert!(browser_port_allowed(18423));
    }
}
