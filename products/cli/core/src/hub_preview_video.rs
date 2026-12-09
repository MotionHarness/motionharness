use crate::{
    host::{browser, domain, encoders, files},
    hub,
    media_tools,
};
use anyhow::{bail, ensure, Context, Result};
use axum::{
    body::Body,
    extract::{Path as AxumPath, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::get,
    Router,
};
use base64::Engine;
use chromiumoxide::cdp::browser_protocol::page::{
    CaptureScreenshotFormat, CaptureScreenshotParams, Viewport,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    io::ErrorKind,
    net::Ipv4Addr,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
    net::TcpListener,
    process::Command,
};
use tokio_util::sync::CancellationToken;

const PROTOCOL: &str = "mh-template-preview-v1";
pub(crate) const PREVIEW_VIDEO_FILE: &str = "preview.mp4";
const PREVIEW_FPS: u32 = 24;
const PREVIEW_MAX_SECONDS: f64 = 5.0;
const PREVIEW_MAX_DIMENSION: u32 = 1280;
const PREVIEW_MAX_BYTES: u64 = 10 * 1024 * 1024;
const PREVIEW_SPEC_VERSION: u32 = 2;
const PREVIEW_HW_BASE_BITRATE_BPS: f64 = 3_500_000.0;
const PREVIEW_HW_MIN_BITRATE_BPS: u64 = 1_000_000;
const PREVIEW_HW_MAX_BITRATE_BPS: u64 = 4_000_000;
const MAX_CANVAS_PIXELS: i64 = 16_777_216;

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PreviewVideoPlan {
    pub fps: u32,
    pub duration_seconds: f64,
    pub frame_count: usize,
    pub width: u32,
    pub height: u32,
    pub capture_scale: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PreviewVideoReceipt {
    #[serde(default)]
    pub spec_version: u32,
    pub source_sha256: String,
    pub build_id: String,
    pub bytes: u64,
    pub sha256: String,
    pub width: u32,
    pub height: u32,
    pub frames: usize,
    pub duration_seconds: f64,
}

fn hardware_bitrate_bps(width: u32, height: u32) -> u64 {
    let pixels = f64::from(width) * f64::from(height);
    let scaled = (pixels / (1280.0 * 720.0) * PREVIEW_HW_BASE_BITRATE_BPS).round() as u64;
    scaled.clamp(PREVIEW_HW_MIN_BITRATE_BPS, PREVIEW_HW_MAX_BITRATE_BPS)
}

fn receipt_matches_plan(
    cached: &PreviewVideoReceipt,
    source_sha256: &str,
    build_id: &str,
    planned: &PreviewVideoPlan,
) -> bool {
    cached.spec_version == PREVIEW_SPEC_VERSION
        && cached.source_sha256 == source_sha256
        && cached.build_id == build_id
        && cached.width == planned.width
        && cached.height == planned.height
        && cached.frames == planned.frame_count
}

pub(crate) fn plan(width: i64, height: i64, duration: f64) -> Result<PreviewVideoPlan> {
    ensure!(
        width > 0
            && height > 0
            && width <= 8192
            && height <= 8192
            && width.saturating_mul(height) <= MAX_CANVAS_PIXELS,
        "Invalid template canvas dimensions ({width}x{height})"
    );
    ensure!(
        duration.is_finite() && duration > 0.0,
        "Template duration must be positive"
    );
    let clip_duration = duration.min(PREVIEW_MAX_SECONDS);
    let frame_count = ((clip_duration * f64::from(PREVIEW_FPS) - 1e-6).ceil() as usize)
        .clamp(1, (PREVIEW_FPS as usize) * 5);
    let long_edge = width.max(height) as f64;
    let scale = if long_edge > f64::from(PREVIEW_MAX_DIMENSION) {
        f64::from(PREVIEW_MAX_DIMENSION) / long_edge
    } else {
        1.0
    };
    let even = |value: f64| -> u32 {
        (((value / 2.0).round() as u32).max(1) * 2).min(PREVIEW_MAX_DIMENSION)
    };
    let out_w = even((width as f64) * scale);
    let out_h = even((height as f64) * scale);
    let capture_scale = (f64::from(out_w) / (width as f64)).min(f64::from(out_h) / (height as f64));
    Ok(PreviewVideoPlan {
        fps: PREVIEW_FPS,
        duration_seconds: (frame_count as f64) / f64::from(PREVIEW_FPS),
        frame_count,
        width: out_w,
        height: out_h,
        capture_scale,
    })
}

fn cache_receipt_path(artifacts: &Path) -> PathBuf {
    let name = artifacts
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("runtime");
    artifacts
        .parent()
        .unwrap_or(artifacts)
        .join(format!("{name}-preview-video.json"))
}

fn iter_mp4_boxes(slice: &[u8]) -> Result<Vec<([u8; 4], &[u8])>> {
    let mut out = Vec::new();
    let mut offset = 0usize;
    while offset < slice.len() {
        ensure!(slice.len() - offset >= 8, "Truncated MP4 box");
        let size32 = u32::from_be_bytes(slice[offset..offset + 4].try_into().unwrap());
        let kind: [u8; 4] = slice[offset + 4..offset + 8].try_into().unwrap();
        let (header, total) = match size32 {
            0 => (8usize, slice.len() - offset),
            1 => {
                ensure!(slice.len() - offset >= 16, "Truncated MP4 box");
                let large = u64::from_be_bytes(slice[offset + 8..offset + 16].try_into().unwrap());
                ensure!(large >= 16, "Invalid MP4 box size");
                (16usize, usize::try_from(large).context("MP4 box overflow")?)
            }
            n => {
                ensure!(n >= 8, "Invalid MP4 box size");
                (8usize, n as usize)
            }
        };
        let end = offset.checked_add(total).context("MP4 box overflow")?;
        ensure!(end <= slice.len(), "Truncated MP4 container");
        out.push((kind, &slice[offset + header..end]));
        offset = end;
    }
    Ok(out)
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Mp4VideoProbe {
    width: u32,
    height: u32,
    frames: usize,
    duration_seconds: f64,
}

fn mp4_mdhd_duration_seconds(body: &[u8]) -> Option<f64> {
    let version = *body.first()?;
    let (timescale, duration) = match version {
        0 => {
            if body.len() < 20 {
                return None;
            }
            (
                u32::from_be_bytes(body[12..16].try_into().unwrap()),
                u64::from(u32::from_be_bytes(body[16..20].try_into().unwrap())),
            )
        }
        1 => {
            if body.len() < 32 {
                return None;
            }
            (
                u32::from_be_bytes(body[20..24].try_into().unwrap()),
                u64::from_be_bytes(body[24..32].try_into().unwrap()),
            )
        }
        _ => return None,
    };
    if timescale == 0 {
        return None;
    }
    let seconds = (duration as f64) / f64::from(timescale);
    (seconds.is_finite() && seconds > 0.0).then_some(seconds)
}

fn mp4_video_probe(moov_body: &[u8]) -> Option<Mp4VideoProbe> {
    let tracks = iter_mp4_boxes(moov_body).ok()?;
    let mut found: Option<Mp4VideoProbe> = None;
    for (kind, body) in tracks {
        if &kind != b"trak" {
            continue;
        }
        let mdia = iter_mp4_boxes(body).ok()?.into_iter().find(|(k, _)| k == b"mdia")?.1;
        let mdia_children = iter_mp4_boxes(mdia).ok()?;
        let handler = mdia_children
            .iter()
            .find(|(k, b)| k == b"hdlr" && b.len() >= 12)
            .map(|(_, b)| &b[8..12]);
        if handler == Some(b"soun".as_slice()) {
            return None;
        }
        if handler != Some(b"vide".as_slice()) {
            continue;
        }
        if found.is_some() {
            return None;
        }
        let duration_seconds = mdia_children
            .iter()
            .find(|(k, _)| k == b"mdhd")
            .and_then(|(_, b)| mp4_mdhd_duration_seconds(b))?;
        let minf = mdia_children.into_iter().find(|(k, _)| k == b"minf")?.1;
        let stbl = iter_mp4_boxes(minf).ok()?.into_iter().find(|(k, _)| k == b"stbl")?.1;
        let stbl_children = iter_mp4_boxes(stbl).ok()?;
        let stsd = stbl_children.iter().find(|(k, _)| k == b"stsd")?.1;
        if stsd.len() < 8 {
            return None;
        }
        let entries = iter_mp4_boxes(&stsd[8..]).ok()?;
        let (_, entry) = entries.first()?;
        if entry.len() < 28 {
            return None;
        }
        let width = u32::from(u16::from_be_bytes(entry[24..26].try_into().unwrap()));
        let height = u32::from(u16::from_be_bytes(entry[26..28].try_into().unwrap()));
        let frames = stbl_children
            .iter()
            .find(|(k, b)| (k == b"stsz" || k == b"stz2") && b.len() >= 12)
            .map(|(_, b)| u32::from_be_bytes(b[8..12].try_into().unwrap()) as usize)?;
        if width == 0 || height == 0 || frames == 0 {
            return None;
        }
        found = Some(Mp4VideoProbe {
            width,
            height,
            frames,
            duration_seconds,
        });
    }
    found
}

fn verify_mp4_header(bytes: &[u8]) -> Result<Option<Mp4VideoProbe>> {
    ensure!(
        bytes.len() >= 24 && (bytes.len() as u64) <= PREVIEW_MAX_BYTES,
        "Generated preview video size ({} bytes) is out of bounds",
        bytes.len()
    );
    ensure!(&bytes[4..8] == b"ftyp", "Generated preview video is not an MP4 file");
    let boxes = iter_mp4_boxes(bytes)?;
    let mut moov_index: Option<usize> = None;
    let mut moov_body: Option<&[u8]> = None;
    let mut mdat_index: Option<usize> = None;
    for (index, (kind, body)) in boxes.iter().enumerate() {
        if kind == b"moov" && moov_index.is_none() {
            moov_index = Some(index);
            moov_body = Some(body);
        } else if kind == b"mdat" && mdat_index.is_none() {
            mdat_index = Some(index);
        }
    }
    ensure!(
        matches!((moov_index, mdat_index), (Some(moov), Some(mdat)) if moov < mdat),
        "Generated preview video is missing faststart moov box"
    );
    Ok(moov_body.and_then(mp4_video_probe))
}

fn probe_matches_plan(probe: Mp4VideoProbe, planned: &PreviewVideoPlan) -> bool {
    probe.width == planned.width
        && probe.height == planned.height
        && probe.frames == planned.frame_count
        && (probe.duration_seconds - planned.duration_seconds).abs() <= 0.1
}

fn render_preview_video(
    artifacts: &Path,
    manifest: &Value,
    manifest_bytes: &[u8],
    build_id: &str,
) -> Result<PreviewVideoReceipt> {
    eprintln!(
        "{}",
        json!({"status": "rendering_preview_video", "buildId": build_id})
    );
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime
        .block_on(async {
            let cancel = CancellationToken::new();
            let work = render_async(artifacts, manifest, manifest_bytes, &cancel);
            tokio::pin!(work);
            tokio::select! {
                biased;
                signal = crate::platform::termination() => {
                    signal?;
                    cancel.cancel();
                    let _ = work.await;
                    bail!("Preview video rendering cancelled");
                }
                result = &mut work => result,
            }
        })
        .map_err(|error| {
            hub::failure(
                "preview_video_failed",
                &format!("Failed to generate the template card preview video: {error:#}"),
                0,
            )
        })
}

fn ensure_preview_video_with<F>(artifacts: &Path, render: F) -> Result<PreviewVideoReceipt>
where
    F: FnOnce(&Path, &Value, &[u8], &str) -> Result<PreviewVideoReceipt>,
{
    let manifest_path = artifacts.join("manifest.json");
    let manifest_bytes = fs::read(&manifest_path)
        .with_context(|| format!("Read runtime manifest {}", manifest_path.display()))?;
    let manifest: Value =
        serde_json::from_slice(&manifest_bytes).context("Parse runtime manifest.json")?;
    let source_sha256 = manifest["sourceSha256"]
        .as_str()
        .context("Runtime manifest missing sourceSha256")?
        .to_owned();
    let build_id = manifest["buildId"]
        .as_str()
        .context("Runtime manifest missing buildId")?
        .to_owned();
    let settings = &manifest["settings"];
    let planned = plan(
        domain::number(&settings["width"])? as i64,
        domain::number(&settings["height"])? as i64,
        domain::number(&settings["duration"])?,
    )?;
    let video_path = artifacts.join(PREVIEW_VIDEO_FILE);
    let receipt_path = cache_receipt_path(artifacts);

    if video_path.is_file() {
        match fs::read(&receipt_path) {
            Ok(raw_bytes) => {
                if let Ok(cached) = serde_json::from_slice::<PreviewVideoReceipt>(&raw_bytes) {
                    if receipt_matches_plan(&cached, &source_sha256, &build_id, &planned) {
                        if let Ok((bytes, sha256)) = hub::file_digest(&video_path) {
                            if bytes == cached.bytes && sha256 == cached.sha256 {
                                return Ok(cached);
                            }
                        }
                    }
                }
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {
                if let Ok(bytes) = fs::read(&video_path) {
                    if let Ok(Some(probe)) = verify_mp4_header(&bytes) {
                        if probe_matches_plan(probe, &planned) {
                            let receipt = PreviewVideoReceipt {
                                spec_version: PREVIEW_SPEC_VERSION,
                                source_sha256,
                                build_id,
                                bytes: bytes.len() as u64,
                                sha256: files::hash(&bytes),
                                width: planned.width,
                                height: planned.height,
                                frames: planned.frame_count,
                                duration_seconds: planned.duration_seconds,
                            };
                            let _ = files::atomic_json(&receipt_path, &receipt);
                            return Ok(receipt);
                        }
                    }
                }
            }
            Err(_) => {}
        }
    }

    let receipt = render(artifacts, &manifest, &manifest_bytes, &build_id)?;
    let _ = files::atomic_json(&receipt_path, &receipt);
    Ok(receipt)
}

pub(crate) fn ensure_preview_video(artifacts: &Path) -> Result<PreviewVideoReceipt> {
    ensure_preview_video_with(artifacts, render_preview_video)
}

fn browser_port_allowed(port: u16) -> bool {
    port >= 1024
        && !matches!(
            port,
            1719 | 1720 | 1723 | 2049 | 3659 | 4045 | 5060 | 5061 | 6000 | 6566 | 6665..=6669 | 6697 | 10080
        )
}

async fn bind_browser_listener() -> Result<TcpListener> {
    for _ in 0..128 {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .context("Bind local preview video server")?;
        if browser_port_allowed(listener.local_addr()?.port()) {
            return Ok(listener);
        }
    }
    bail!("Could not allocate a browser-compatible loopback port");
}

fn safe_inline_json(value: &Value) -> Result<String> {
    Ok(serde_json::to_string(value)?.replace('<', "\\u003c"))
}

fn host_html(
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

struct RuntimeServerState {
    artifacts: PathBuf,
    manifest_bytes: Vec<u8>,
    mimes: BTreeMap<String, String>,
}

fn mime_for_path(path: &str, mimes: &BTreeMap<String, String>) -> String {
    if let Some(found) = mimes.get(path) {
        return found.clone();
    }
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "wasm" => "application/wasm",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        _ => "application/octet-stream",
    }
    .to_owned()
}

fn parse_range(headers: &HeaderMap, total: u64) -> Option<(u64, u64)> {
    let raw = headers.get(header::RANGE)?.to_str().ok()?.strip_prefix("bytes=")?;
    let (start, end) = raw.split_once('-')?;
    if total == 0 || start.is_empty() {
        return None;
    }
    let start: u64 = start.parse().ok()?;
    let end: u64 = if end.is_empty() {
        total - 1
    } else {
        end.parse::<u64>().ok()?.min(total - 1)
    };
    (start <= end && start < total).then_some((start, end - start + 1))
}

async fn serve_runtime_file(
    State(state): State<Arc<RuntimeServerState>>,
    AxumPath(path): AxumPath<String>,
    headers: HeaderMap,
) -> Response {
    if path == "manifest.json" {
        return (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, HeaderValue::from_static("application/json")),
                (header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*")),
            ],
            state.manifest_bytes.clone(),
        )
            .into_response();
    }
    if path.split('/').any(|seg| seg.is_empty() || seg == "." || seg == ".." || seg.contains('\\')) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let full = if path == "cover.png" {
        state.artifacts.join("cover.png")
    } else {
        state.artifacts.join("files").join(&path)
    };
    let Ok(mut file) = tokio::fs::File::open(&full).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Ok(meta) = file.metadata().await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !meta.is_file() {
        return StatusCode::NOT_FOUND.into_response();
    }
    let total = meta.len();
    let content_type = mime_for_path(&path, &state.mimes);
    let range = parse_range(&headers, total);
    let bytes = if let Some((start, len)) = range {
        if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
        let mut buf = Vec::with_capacity(len.min(4 * 1024 * 1024) as usize);
        if file.take(len).read_to_end(&mut buf).await.is_err() {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
        buf
    } else {
        let mut buf = Vec::new();
        if file.read_to_end(&mut buf).await.is_err() {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
        buf
    };
    let mut response = Body::from(bytes).into_response();
    if range.is_some() {
        *response.status_mut() = StatusCode::PARTIAL_CONTENT;
    }
    let out = response.headers_mut();
    out.insert(header::CONTENT_TYPE, HeaderValue::from_str(&content_type).unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream")));
    out.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    out.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    if let Some((start, len)) = range {
        if let Ok(val) = HeaderValue::from_str(&format!("bytes {}-{}/{total}", start, start + len - 1)) {
            out.insert(header::CONTENT_RANGE, val);
        }
    }
    response
}

async fn render_async(
    artifacts: &Path,
    manifest: &Value,
    manifest_bytes: &[u8],
    cancel: &CancellationToken,
) -> Result<PreviewVideoReceipt> {
    let source_sha256 = manifest["sourceSha256"]
        .as_str()
        .context("Runtime manifest missing sourceSha256")?
        .to_owned();
    let build_id = manifest["buildId"]
        .as_str()
        .context("Runtime manifest missing buildId")?
        .to_owned();
    let project_type = manifest["projectType"]
        .as_str()
        .context("Runtime manifest missing projectType")?;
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
    let planned = plan(width, height, duration)?;

    let document = if project_type == "pro" {
        ensure!(
            manifest["document"].is_object(),
            "Pro template runtime manifest is missing its document"
        );
        Some(&manifest["document"])
    } else {
        None
    };

    let mut mimes = BTreeMap::new();
    if let Some(entries) = manifest["files"].as_array() {
        for entry in entries {
            if let (Some(path), Some(mime)) = (entry["path"].as_str(), entry["mime"].as_str()) {
                mimes.insert(path.to_owned(), mime.to_owned());
            }
        }
    }

    let manifest_sha256 = files::hash(manifest_bytes);
    let runtime_listener = bind_browser_listener().await?;
    let runtime_port = runtime_listener.local_addr()?.port();
    let host_listener = bind_browser_listener().await?;
    let host_port = host_listener.local_addr()?.port();
    let host_origin = format!("http://127.0.0.1:{host_port}");

    let session_id = format!("preview-video-{host_port}-{}", std::process::id());
    let identity = json!({
        "protocol": PROTOCOL,
        "session": session_id,
        "versionId": "local-preview",
        "manifestSha256": manifest_sha256,
        "buildId": build_id,
    });
    let mut frame_url = url::Url::parse(&format!("http://127.0.0.1:{runtime_port}/{frame_entry}"))?;
    frame_url
        .query_pairs_mut()
        .append_pair("protocol", PROTOCOL)
        .append_pair("session", &session_id)
        .append_pair("versionId", "local-preview")
        .append_pair("manifestSha256", &manifest_sha256)
        .append_pair("buildId", &build_id);

    let html = host_html(frame_url.as_str(), width, height, &identity, document)?;

    let (rt_tx, rt_rx) = tokio::sync::oneshot::channel::<()>();
    let rt_state = Arc::new(RuntimeServerState {
        artifacts: artifacts.to_owned(),
        manifest_bytes: manifest_bytes.to_vec(),
        mimes,
    });
    let rt_app = Router::new()
        .route("/{*path}", get(serve_runtime_file))
        .with_state(rt_state);
    let rt_task = tokio::spawn(async move {
        let _ = axum::serve(runtime_listener, rt_app)
            .with_graceful_shutdown(async {
                let _ = rt_rx.await;
            })
            .await;
    });

    let (host_tx, host_rx) = tokio::sync::oneshot::channel::<()>();
    let host_app = Router::new().route("/", get(move || async move { Html(html) }));
    let host_task = tokio::spawn(async move {
        let _ = axum::serve(host_listener, host_app)
            .with_graceful_shutdown(async {
                let _ = host_rx.await;
            })
            .await;
    });

    let scratch = tempfile::tempdir()?;
    let ffmpeg = media_tools::executable("ffmpeg")?;
    let available = encoders::mp4_encoders(false, scratch.path(), cancel).await?;
    let selected_encoder = available
        .iter()
        .find(|enc| enc.name == "libx264")
        .or_else(|| available.first())
        .cloned()
        .context("No working H.264 encoder found in FFmpeg")?;

    let chrome = match browser::Chrome::launch_export(scratch.path(), cancel, false).await {
        Ok(chrome) => chrome,
        Err(error) => {
            let _ = host_tx.send(());
            let _ = rt_tx.send(());
            let _ = host_task.await;
            let _ = rt_task.await;
            return Err(error);
        }
    };

    let temp_mp4 = tempfile::Builder::new()
        .prefix(".preview-")
        .suffix(".mp4")
        .tempfile_in(artifacts)?;
    let temp_mp4_path = temp_mp4.path().to_owned();

    let render_result: Result<PreviewVideoReceipt> = async {
        let page = chrome.new_render_window().await?;
        browser::viewport(&page, width, height).await?;
        tokio::time::timeout(Duration::from_secs(30), page.goto(&host_origin))
            .await
            .context("Timed out opening local preview video host")??;
        browser::evaluate(
            &page,
            "globalThis.__mhRuntimeReady".into(),
            cancel,
            Duration::from_secs(30),
        )
        .await?;

        let vf = format!(
            "scale={}:{}:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709",
            planned.width, planned.height
        );
        let mut ffmpeg_args: Vec<String> = vec![
            "-hide_banner".into(),
            "-loglevel".into(),
            "error".into(),
            "-y".into(),
            "-f".into(),
            "image2pipe".into(),
            "-vcodec".into(),
            "png".into(),
            "-framerate".into(),
            planned.fps.to_string(),
            "-i".into(),
            "pipe:0".into(),
            "-an".into(),
            "-vf".into(),
            vf,
        ];
        if selected_encoder.name == "libx264" {
            ffmpeg_args.extend([
                "-c:v".into(),
                "libx264".into(),
                "-preset".into(),
                "fast".into(),
                "-crf".into(),
                "20".into(),
                "-maxrate".into(),
                "3500k".into(),
                "-bufsize".into(),
                "7000k".into(),
                "-g".into(),
                planned.fps.to_string(),
                "-profile:v".into(),
                "main".into(),
            ]);
        } else {
            ffmpeg_args.extend(encoders::mp4_options(
                &selected_encoder,
                hardware_bitrate_bps(planned.width, planned.height),
                f64::from(planned.fps),
                "standard",
            ));
        }
        ffmpeg_args.extend([
            "-pix_fmt".into(),
            "yuv420p".into(),
            "-movflags".into(),
            "+faststart".into(),
            "-f".into(),
            "mp4".into(),
            temp_mp4_path.to_string_lossy().into_owned(),
        ]);

        let mut child = Command::new(&ffmpeg)
            .args(&ffmpeg_args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .with_context(|| format!("Start FFmpeg ({})", ffmpeg.display()))?;
        let mut stdin = child.stdin.take().context("FFmpeg stdin unavailable")?;

        let capture_result: Result<()> = async {
            for frame in 0..planned.frame_count {
                ensure!(!cancel.is_cancelled(), "Preview video rendering cancelled");
                let time = ((frame as f64) / f64::from(planned.fps)).min(duration);
                browser::evaluate(
                    &page,
                    format!("globalThis.__mhCaptureHubFrame({time:.6})"),
                    cancel,
                    Duration::from_secs(30),
                )
                .await?;
                let shot = tokio::time::timeout(
                    Duration::from_secs(30),
                    page.execute(
                        CaptureScreenshotParams::builder()
                            .format(CaptureScreenshotFormat::Png)
                            .capture_beyond_viewport(false)
                            .from_surface(true)
                            .clip(Viewport {
                                x: 0.0,
                                y: 0.0,
                                width: width as f64,
                                height: height as f64,
                                scale: planned.capture_scale,
                            })
                            .build(),
                    ),
                )
                .await
                .context("Timed out capturing preview video frame")??;
                let png = base64::engine::general_purpose::STANDARD
                    .decode(String::from(shot.result.data))
                    .context("Decode captured frame PNG")?;
                stdin.write_all(&png).await.context("Write frame to FFmpeg")?;
            }
            stdin.shutdown().await.context("Close FFmpeg stdin")?;
            Ok(())
        }
        .await;

        drop(stdin);
        if let Err(error) = capture_result {
            let _ = child.kill().await;
            let _ = child.wait().await;
            let _ = page.close().await;
            return Err(error);
        }

        let output = tokio::time::timeout(Duration::from_secs(60), child.wait_with_output())
            .await
            .context("Timed out waiting for FFmpeg to finish encoding preview video")??;
        let _ = page.close().await;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            bail!(
                "FFmpeg exited with {}: {}",
                output.status,
                stderr.trim()
            );
        }

        let encoded = fs::read(&temp_mp4_path).context("Read encoded preview video")?;
        verify_mp4_header(&encoded)?;
        let final_path = artifacts.join(PREVIEW_VIDEO_FILE);
        temp_mp4
            .persist(&final_path)
            .map_err(|error| error.error)
            .context("Persist preview.mp4 into runtime artifacts")?;
        Ok(PreviewVideoReceipt {
            spec_version: PREVIEW_SPEC_VERSION,
            source_sha256,
            build_id,
            bytes: encoded.len() as u64,
            sha256: files::hash(&encoded),
            width: planned.width,
            height: planned.height,
            frames: planned.frame_count,
            duration_seconds: planned.duration_seconds,
        })
    }
    .await;

    let _ = chrome.close().await;
    let _ = host_tx.send(());
    let _ = rt_tx.send(());
    let _ = host_task.await;
    let _ = rt_task.await;
    render_result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_plan_clamps_duration_and_long_edge_to_even_dimensions() {
        let wide = plan(1920, 1080, 9.0).unwrap();
        assert_eq!(wide.fps, 24);
        assert_eq!(wide.frame_count, 120);
        assert_eq!((wide.width, wide.height), (1280, 720));

        let portrait = plan(1080, 1920, 4.0).unwrap();
        assert_eq!(portrait.frame_count, 96);
        assert_eq!((portrait.width, portrait.height), (720, 1280));

        let legacy = plan(640, 360, 3.0).unwrap();
        assert_eq!((legacy.width, legacy.height), (640, 360));
        assert!((legacy.capture_scale - 1.0).abs() < 1e-9);

        let small = plan(333, 201, 2.5).unwrap();
        assert_eq!(small.frame_count, 60);
        assert_eq!((small.width, small.height), (334, 202));
        assert_eq!(small.width % 2, 0);
        assert_eq!(small.height % 2, 0);

        let tiny = plan(640, 360, 0.01).unwrap();
        assert_eq!(tiny.frame_count, 1);
    }

    #[test]
    fn hardware_bitrate_scales_with_resolution_and_clamps() {
        assert_eq!(hardware_bitrate_bps(1280, 720), 3_500_000);
        assert_eq!(hardware_bitrate_bps(640, 360), 1_000_000);
        assert_eq!(hardware_bitrate_bps(1280, 1280), 4_000_000);
    }

    #[test]
    fn receipt_matching_rejects_legacy_spec_and_mismatched_dimensions() {
        let planned = plan(1920, 1080, 5.0).unwrap();
        let legacy = PreviewVideoReceipt {
            spec_version: 0,
            source_sha256: "src".into(),
            build_id: "build".into(),
            bytes: 100,
            sha256: "hash".into(),
            width: 640,
            height: 360,
            frames: 120,
            duration_seconds: 5.0,
        };
        assert!(!receipt_matches_plan(&legacy, "src", "build", &planned));

        let wrong_dims = PreviewVideoReceipt {
            spec_version: PREVIEW_SPEC_VERSION,
            width: 640,
            height: 360,
            ..legacy.clone()
        };
        assert!(!receipt_matches_plan(&wrong_dims, "src", "build", &planned));

        let matching = PreviewVideoReceipt {
            spec_version: PREVIEW_SPEC_VERSION,
            width: 1280,
            height: 720,
            ..legacy
        };
        assert!(receipt_matches_plan(&matching, "src", "build", &planned));
    }

    fn synthetic_mp4(width: u16, height: u16, frames: u32, duration_ms: u32, moov_first: bool, include_audio: bool) -> Vec<u8> {
        fn mp4_box(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
            let mut out = Vec::with_capacity(8 + body.len());
            out.extend_from_slice(&((8 + body.len()) as u32).to_be_bytes());
            out.extend_from_slice(kind);
            out.extend_from_slice(body);
            out
        }
        let mut mdhd = vec![0u8; 20];
        mdhd[12..16].copy_from_slice(&1000u32.to_be_bytes());
        mdhd[16..20].copy_from_slice(&duration_ms.to_be_bytes());
        let mut hdlr = vec![0u8; 16];
        hdlr[8..12].copy_from_slice(b"vide");
        let mut entry = vec![0u8; 78];
        entry[24..26].copy_from_slice(&width.to_be_bytes());
        entry[26..28].copy_from_slice(&height.to_be_bytes());
        let mut stsd = vec![0u8; 8];
        stsd[4..8].copy_from_slice(&1u32.to_be_bytes());
        stsd.extend_from_slice(&mp4_box(b"avc1", &entry));
        let mut stsz = vec![0u8; 12];
        stsz[8..12].copy_from_slice(&frames.to_be_bytes());
        let stbl = mp4_box(b"stbl", &[mp4_box(b"stsd", &stsd), mp4_box(b"stsz", &stsz)].concat());
        let minf = mp4_box(b"minf", &stbl);
        let mdia = mp4_box(b"mdia", &[mp4_box(b"mdhd", &mdhd), mp4_box(b"hdlr", &hdlr), minf].concat());
        let mut moov_children = vec![mp4_box(b"trak", &mdia)];
        if include_audio {
            let mut soun = vec![0u8; 16];
            soun[8..12].copy_from_slice(b"soun");
            moov_children.push(mp4_box(b"trak", &mp4_box(b"mdia", &mp4_box(b"hdlr", &soun))));
        }
        let ftyp = mp4_box(b"ftyp", b"isom\0\0\x02\0isomavc1");
        let moov = mp4_box(b"moov", &moov_children.concat());
        let mdat = mp4_box(b"mdat", b"01234567");
        if moov_first {
            [ftyp, moov, mdat].concat()
        } else {
            [ftyp, mdat, moov].concat()
        }
    }

    #[test]
    fn verify_mp4_header_requires_faststart_and_parses_video_probe() {
        let valid = synthetic_mp4(1280, 720, 120, 5000, true, false);
        assert_eq!(
            verify_mp4_header(&valid).unwrap(),
            Some(Mp4VideoProbe {
                width: 1280,
                height: 720,
                frames: 120,
                duration_seconds: 5.0,
            })
        );
        let with_audio = synthetic_mp4(1280, 720, 120, 5000, true, true);
        assert_eq!(verify_mp4_header(&with_audio).unwrap(), None);
        assert!(verify_mp4_header(&synthetic_mp4(1280, 720, 120, 5000, false, false)).is_err());
        assert!(verify_mp4_header(b"not-an-mp4").is_err());
    }

    #[test]
    fn ensure_preview_video_rejects_stale_receipt_even_with_matching_dimensions() {
        let dir = tempfile::tempdir().unwrap();
        let artifacts = dir.path().join("runtime");
        fs::create_dir_all(&artifacts).unwrap();
        let new_source = "a".repeat(64);
        let new_build = "b".repeat(64);
        let manifest = json!({
            "sourceSha256": new_source,
            "buildId": new_build,
            "settings": {"width": 640, "height": 360, "duration": 5.0}
        });
        fs::write(artifacts.join("manifest.json"), serde_json::to_vec(&manifest).unwrap()).unwrap();

        let old_clip = synthetic_mp4(640, 360, 24, 1000, true, false);
        fs::write(artifacts.join(PREVIEW_VIDEO_FILE), &old_clip).unwrap();
        let old_receipt = json!({
            "sourceSha256": "1".repeat(64),
            "buildId": "previous-build",
            "bytes": old_clip.len(),
            "sha256": files::hash(&old_clip),
            "width": 640,
            "height": 360,
            "frames": 24,
            "durationSeconds": 1.0
        });
        let receipt_path = cache_receipt_path(&artifacts);
        fs::write(&receipt_path, serde_json::to_vec(&old_receipt).unwrap()).unwrap();

        let err = ensure_preview_video(&artifacts).unwrap_err();
        assert!(format!("{err:#}").contains("preview_video_failed"));
        assert_eq!(fs::read(artifacts.join(PREVIEW_VIDEO_FILE)).unwrap(), old_clip);
        let persisted: Value = files::json(&receipt_path).unwrap();
        assert_eq!(persisted["buildId"], "previous-build");

        let mut render_calls = 0usize;
        let fresh_clip = synthetic_mp4(640, 360, 120, 5000, true, false);
        let fresh_sha = files::hash(&fresh_clip);
        let refreshed = ensure_preview_video_with(&artifacts, |art, _, _, bid| {
            render_calls += 1;
            fs::write(art.join(PREVIEW_VIDEO_FILE), &fresh_clip).unwrap();
            Ok(PreviewVideoReceipt {
                spec_version: PREVIEW_SPEC_VERSION,
                source_sha256: new_source.clone(),
                build_id: bid.to_owned(),
                bytes: fresh_clip.len() as u64,
                sha256: fresh_sha.clone(),
                width: 640,
                height: 360,
                frames: 120,
                duration_seconds: 5.0,
            })
        })
        .unwrap();
        assert_eq!(render_calls, 1);
        assert_eq!(refreshed.spec_version, PREVIEW_SPEC_VERSION);
        assert_eq!(refreshed.build_id, new_build);
        assert_eq!(refreshed.frames, 120);
        assert_eq!(refreshed.sha256, fresh_sha);

        let reused = ensure_preview_video(&artifacts).unwrap();
        assert_eq!(reused.sha256, fresh_sha);
        assert_eq!(reused.frames, 120);
    }

    #[test]
    fn ensure_preview_video_checks_spec_mismatch_and_receiptless_probe() {
        let dir = tempfile::tempdir().unwrap();
        let artifacts = dir.path().join("runtime");
        fs::create_dir_all(&artifacts).unwrap();
        let source_sha = "c".repeat(64);
        let build_id = "d".repeat(64);
        let manifest = json!({
            "sourceSha256": source_sha,
            "buildId": build_id,
            "settings": {"width": 640, "height": 360, "duration": 5.0}
        });
        fs::write(artifacts.join("manifest.json"), serde_json::to_vec(&manifest).unwrap()).unwrap();

        let same_shape_clip = synthetic_mp4(640, 360, 120, 5000, true, false);
        fs::write(artifacts.join(PREVIEW_VIDEO_FILE), &same_shape_clip).unwrap();
        let receipt_path = cache_receipt_path(&artifacts);
        let legacy_receipt = json!({
            "sourceSha256": source_sha,
            "buildId": build_id,
            "bytes": same_shape_clip.len(),
            "sha256": files::hash(&same_shape_clip),
            "width": 640,
            "height": 360,
            "frames": 120,
            "durationSeconds": 5.0
        });
        fs::write(&receipt_path, serde_json::to_vec(&legacy_receipt).unwrap()).unwrap();
        assert!(ensure_preview_video(&artifacts).is_err());

        fs::write(&receipt_path, b"{not valid json").unwrap();
        assert!(ensure_preview_video(&artifacts).is_err());

        fs::remove_file(&receipt_path).unwrap();
        let short_clip = synthetic_mp4(640, 360, 24, 1000, true, false);
        fs::write(artifacts.join(PREVIEW_VIDEO_FILE), &short_clip).unwrap();
        assert!(ensure_preview_video(&artifacts).is_err());

        fs::write(artifacts.join(PREVIEW_VIDEO_FILE), &same_shape_clip).unwrap();
        let adopted = ensure_preview_video(&artifacts).unwrap();
        assert_eq!(adopted.spec_version, PREVIEW_SPEC_VERSION);
        assert_eq!(adopted.width, 640);
        assert_eq!(adopted.height, 360);
        assert_eq!(adopted.frames, 120);
        assert_eq!(adopted.sha256, files::hash(&same_shape_clip));
    }
}
