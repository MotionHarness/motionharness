use crate::{
    browser::{BrowserConnection, BrowserMode, BrowserProcess, BrowserProfile, CaptureDiagnostics},
    cef::{self, CefConnection, CefPage},
    new_render_window, page_error, raster_scale, screenshot_encoded,
    server::ArtifactServer,
    viewport, CaptureFormat,
};
use anyhow::{bail, ensure, Context, Result};
use chromiumoxide::{
    cdp::browser_protocol::{
        dom::Rgba,
        emulation::{SetDefaultBackgroundColorOverrideParams, SetPageScaleFactorParams},
    },
    Page,
};
use mh_project_store::protocol::{
    AlphaMode, BuildArtifactManifest, BuildAssetEntry, FrameReceiptMetadata, FrameRequest,
    ProjectType, SubprojectId,
};
use serde_json::Value;
use std::{
    collections::{hash_map::DefaultHasher, HashMap},
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::sync::Mutex as AsyncMutex;
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BrowserKind {
    Cef,
    Chromium,
}

#[derive(Clone, Debug)]
pub struct SessionConfig {
    pub browser_kind: BrowserKind,
    pub browser_executable: PathBuf,
    pub scratch_dir: PathBuf,
    pub extra_browser_args: Vec<String>,
    pub unlimited_frames: bool,
    pub realtime_preview: bool,
}

impl SessionConfig {
    pub fn new(browser_executable: impl Into<PathBuf>, scratch_dir: impl Into<PathBuf>) -> Self {
        Self::chromium(browser_executable, scratch_dir)
    }

    pub fn cef(worker_executable: impl Into<PathBuf>, scratch_dir: impl Into<PathBuf>) -> Self {
        Self {
            browser_kind: BrowserKind::Cef,
            browser_executable: worker_executable.into(),
            scratch_dir: scratch_dir.into(),
            extra_browser_args: Vec::new(),
            unlimited_frames: false,
            realtime_preview: false,
        }
    }

    pub fn chromium(
        browser_executable: impl Into<PathBuf>,
        scratch_dir: impl Into<PathBuf>,
    ) -> Self {
        Self {
            browser_kind: BrowserKind::Chromium,
            browser_executable: browser_executable.into(),
            scratch_dir: scratch_dir.into(),
            extra_browser_args: Vec::new(),
            unlimited_frames: false,
            realtime_preview: false,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct FrameRenderOptions {
    pub format: CaptureFormat,
    pub doc_cache_key: Option<u64>,
}

#[derive(Clone, Debug)]
pub struct MountedScene {
    pub subproject_id: SubprojectId,
    pub build_id: String,
    pub project_type: ProjectType,
    pub schema: Value,
    pub styles: Vec<String>,
    pub assets: Vec<BuildAssetEntry>,
}

#[derive(Clone, Debug)]
pub struct FrameReceipt {
    pub metadata: FrameReceiptMetadata,
    pub png: Vec<u8>,
}

#[derive(Clone, Debug)]
pub struct EncodedFrame {
    pub metadata: FrameReceiptMetadata,
    pub format: CaptureFormat,
    pub bytes: Vec<u8>,
}

#[derive(Clone, Debug)]
pub enum FrameOutcome {
    Rendered(FrameReceipt),
    Superseded {
        request_id: u64,
        latest_request_id: u64,
        playhead_id: String,
    },
    Cancelled {
        request_id: u64,
    },
}

#[derive(Clone, Debug)]
pub enum EncodedFrameOutcome {
    Rendered(EncodedFrame),
    Superseded {
        request_id: u64,
        latest_request_id: u64,
        playhead_id: String,
    },
    Cancelled {
        request_id: u64,
    },
}

#[derive(Default)]
pub(crate) struct PlayheadTracker {
    latest: Mutex<HashMap<String, u64>>,
}

impl PlayheadTracker {
    pub(crate) fn register(&self, playhead_id: &str, request_id: u64) -> Option<u64> {
        let mut latest = self.latest.lock().unwrap();
        let entry = latest.entry(playhead_id.to_owned()).or_insert(0);
        if request_id < *entry {
            return Some(*entry);
        }
        *entry = request_id;
        None
    }

    pub(crate) fn superseded_by(&self, playhead_id: &str, request_id: u64) -> Option<u64> {
        let latest = self.latest.lock().unwrap();
        let current = latest.get(playhead_id).copied().unwrap_or(0);
        (current > request_id).then_some(current)
    }

    pub(crate) fn reset(&self) {
        self.latest.lock().unwrap().clear();
    }

    pub(crate) fn check_preempted(
        &self,
        request: &FrameRequest,
        cancel: &CancellationToken,
        track_playhead: bool,
        register: bool,
    ) -> Option<EncodedFrameOutcome> {
        if cancel.is_cancelled() {
            return Some(EncodedFrameOutcome::Cancelled {
                request_id: request.request_id,
            });
        }
        if !track_playhead {
            return None;
        }
        let latest = if register {
            self.register(&request.playhead_id, request.request_id)
        } else {
            self.superseded_by(&request.playhead_id, request.request_id)
        };
        latest.map(|latest_request_id| EncodedFrameOutcome::Superseded {
            request_id: request.request_id,
            latest_request_id,
            playhead_id: request.playhead_id.clone(),
        })
    }
}

#[derive(Clone, Copy, PartialEq)]
struct AppliedSize {
    width: u32,
    height: u32,
    scale_bits: u64,
}

fn fingerprint_value(value: &Value) -> u64 {
    let mut hasher = DefaultHasher::new();
    if let Ok(text) = serde_json::to_string(value) {
        text.hash(&mut hasher);
    }
    hasher.finish()
}

pub(crate) enum LiveBackend {
    Cef {
        connection: CefConnection,
        page: CefPage,
    },
    Cdp {
        connection: BrowserConnection,
        page: Page,
    },
}

pub(crate) struct LiveBrowser {
    pub(crate) profile: BrowserProfile,
    pub(crate) process: BrowserProcess,
    pub(crate) backend: LiveBackend,
    pub(crate) diagnostics: CaptureDiagnostics,
    applied_size: Option<AppliedSize>,
    applied_alpha: Option<AlphaMode>,
    pub(crate) mounted: Option<MountedScene>,
    cached_doc_key: Option<(String, u64)>,
    frames_rendered: u64,
}

impl LiveBrowser {
    pub(crate) fn connected(&self) -> bool {
        match &self.backend {
            LiveBackend::Cef { connection, .. } => connection.connected(),
            LiveBackend::Cdp { connection, .. } => connection.connected(),
        }
    }

    pub(crate) async fn evaluate(&self, expression: &str) -> Result<Value> {
        match &self.backend {
            LiveBackend::Cef { page, .. } => page.evaluate(expression).await,
            LiveBackend::Cdp { page, .. } => Ok(page
                .evaluate(expression)
                .await
                .map_err(page_error)?
                .into_value()?),
        }
    }

    pub(crate) async fn navigate(&self, url: &str) -> Result<()> {
        match &self.backend {
            LiveBackend::Cef { page, .. } => page.navigate(url).await,
            LiveBackend::Cdp { page, .. } => {
                page.goto(url).await?;
                Ok(())
            }
        }
    }

    async fn launch_with_extra(
        config: &SessionConfig,
        extra_args: &[String],
        cancel: &CancellationToken,
    ) -> Result<Self> {
        if cancel.is_cancelled() {
            bail!("Render session launch cancelled");
        }
        let profile = BrowserProfile::new(&config.scratch_dir)?;
        let mut command = tokio::process::Command::new(&config.browser_executable);
        let mode = if config.realtime_preview {
            BrowserMode::Preview
        } else {
            BrowserMode::Capture
        };
        let (process, backend) = match config.browser_kind {
            BrowserKind::Cef => {
                cef::configure_command_for_mode(
                    &profile,
                    &mut command,
                    mode,
                    config.unlimited_frames,
                    extra_args,
                )?;
                let mut process = BrowserProcess::spawn(command)?;
                let stdin = process
                    .take_stdin()
                    .context("CEF worker stdin pipe unavailable")?;
                let stdout = process
                    .take_stdout()
                    .context("CEF worker stdout pipe unavailable")?;
                let frame_rate = if config.unlimited_frames || mode == BrowserMode::Capture {
                    240
                } else {
                    120
                };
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
                let page = match connection.open_page("about:blank", 1280, 720, true).await {
                    Ok(page) => page,
                    Err(error) => {
                        connection.close().await;
                        let _ = process.stop().await;
                        return Err(error);
                    }
                };
                (process, LiveBackend::Cef { connection, page })
            }
            BrowserKind::Chromium => {
                profile.configure_browser(
                    &config.browser_executable,
                    &mut command,
                    mode,
                    config.unlimited_frames,
                    extra_args,
                )?;
                let mut process = BrowserProcess::spawn(command)?;
                let connection = match profile.connect(cancel, || process.try_wait()).await {
                    Ok(connection) => connection,
                    Err(error) => {
                        let _ = process.stop().await;
                        return Err(error);
                    }
                };
                let page = match new_render_window(&connection.browser).await {
                    Ok(page) => page,
                    Err(error) => {
                        connection.close().await;
                        let _ = process.stop().await;
                        return Err(error);
                    }
                };
                (process, LiveBackend::Cdp { connection, page })
            }
        };
        let diagnostics = profile.capture_diagnostics()?;
        let _ = process.pid();
        Ok(Self {
            profile,
            process,
            backend,
            diagnostics,
            applied_size: None,
            applied_alpha: None,
            mounted: None,
            cached_doc_key: None,
            frames_rendered: 0,
        })
    }

    pub(crate) async fn launch(config: &SessionConfig, cancel: &CancellationToken) -> Result<Self> {
        match Self::launch_with_extra(config, &config.extra_browser_args, cancel).await {
            Ok(live) => Ok(live),
            Err(primary_err) => {
                let can_retry_sw = !cancel.is_cancelled()
                    && !crate::browser::gpu_disabled_by_env()
                    && !config.extra_browser_args.iter().any(|arg| {
                        arg == "--disable-gpu"
                            || arg.starts_with("--use-gl=")
                            || arg.starts_with("--use-angle=")
                    });
                if !can_retry_sw {
                    return Err(primary_err);
                }
                let mut fallback_args = config.extra_browser_args.clone();
                fallback_args.push("--disable-gpu".to_owned());
                Self::launch_with_extra(config, &fallback_args, cancel)
                    .await
                    .map_err(|_| primary_err)
            }
        }
    }

    pub(crate) async fn ensure_connected<'a>(
        slot: &'a mut Option<Self>,
        config: &SessionConfig,
        cancel: &CancellationToken,
    ) -> Result<&'a mut Self> {
        if slot.as_ref().is_none_or(|live| !live.connected()) {
            if let Some(old) = slot.take() {
                let _ = old.close().await;
            }
            *slot = Some(Self::launch(config, cancel).await?);
        }
        Ok(slot.as_mut().unwrap())
    }

    pub(crate) fn is_mounted(&self, subproject_id: &SubprojectId, build_id: &str) -> bool {
        self.mounted
            .as_ref()
            .is_some_and(|m| m.subproject_id == *subproject_id && m.build_id == build_id)
    }

    pub(crate) async fn mount_with_tracker(
        &mut self,
        tracker: &PlayheadTracker,
        base_url: &str,
        subproject_id: SubprojectId,
        artifact: &BuildArtifactManifest,
        cancel: &CancellationToken,
    ) -> Result<MountedScene> {
        if !self.is_mounted(&subproject_id, &artifact.build_id) {
            tracker.reset();
        }
        self.mount_scene(base_url, subproject_id, artifact, cancel)
            .await
    }

    pub(crate) async fn dispose_mounted_surface(&mut self) {
        if self.mounted.take().is_some() {
            let _ = tokio::time::timeout(
                Duration::from_secs(3),
                self.evaluate("Promise.resolve(window.__mhFrameSession?.dispose?.()).then(() => true)"),
            )
            .await;
        }
        self.applied_size = None;
        self.applied_alpha = None;
        self.cached_doc_key = None;
    }

    pub(crate) async fn mount_scene(
        &mut self,
        base_url: &str,
        subproject_id: SubprojectId,
        artifact: &BuildArtifactManifest,
        cancel: &CancellationToken,
    ) -> Result<MountedScene> {
        if let Some(existing) = &self.mounted {
            if existing.subproject_id == subproject_id && existing.build_id == artifact.build_id {
                return Ok(existing.clone());
            }
        }

        self.dispose_mounted_surface().await;

        if cancel.is_cancelled() {
            bail!("Mount cancelled");
        }

        let goto = tokio::select! {
            result = self.navigate(base_url) => result,
            _ = cancel.cancelled() => Err(anyhow::anyhow!("Mount cancelled")),
        };
        goto?;

        let capture_url = format!("/build/{}/{}", artifact.build_id, artifact.entries.capture);
        let load_script = format!(
            "(async () => {{ await import({}); await window.__mhMount; if (!window.__mhFrameSession) throw new Error('Missing shared motion frame session'); return window.__mhFrameSession.schema; }})()",
            serde_json::to_string(&capture_url)?
        );
        let schema: Value = tokio::select! {
            result = tokio::time::timeout(Duration::from_secs(20), self.evaluate(&load_script)) => {
                result.context("Scene mount timed out")??
            }
            _ = cancel.cancelled() => bail!("Mount cancelled"),
        };

        let mounted = MountedScene {
            subproject_id,
            build_id: artifact.build_id.clone(),
            project_type: artifact.project_type,
            schema,
            styles: artifact.styles.clone(),
            assets: artifact.assets.clone(),
        };
        self.mounted = Some(mounted.clone());
        Ok(mounted)
    }

    pub(crate) async fn render_encoded(
        &mut self,
        tracker: &PlayheadTracker,
        document: &Value,
        request: FrameRequest,
        options: FrameRenderOptions,
        started: Instant,
        cancel: &CancellationToken,
    ) -> Result<EncodedFrameOutcome> {
        let mounted = self
            .mounted
            .as_ref()
            .context("No scene mounted in render session")?
            .clone();
        ensure!(
            mounted.subproject_id == request.subproject_id
                && mounted.build_id == request.build_id,
            "Mounted scene ({} / {}) does not match frame request ({} / {})",
            mounted.subproject_id.as_str(),
            mounted.build_id,
            request.subproject_id.as_str(),
            request.build_id
        );

        let settings = &document["settings"];
        let duration = settings["duration"]
            .as_f64()
            .context("Document missing settings.duration")?;
        ensure!(
            request.time <= duration,
            "Frame time {} exceeds project duration {}",
            request.time,
            duration
        );
        let logical_width = settings["width"]
            .as_f64()
            .context("Document missing settings.width")?;
        let logical_height = settings["height"]
            .as_f64()
            .context("Document missing settings.height")?;
        let scale = raster_scale(
            request.width.into(),
            request.height.into(),
            logical_width,
            logical_height,
        );
        let effective_alpha = match options.format {
            CaptureFormat::Jpeg { .. } => AlphaMode::None,
            CaptureFormat::Png | CaptureFormat::Rgba => request.alpha,
        };
        let desired_size = AppliedSize {
            width: request.width,
            height: request.height,
            scale_bits: scale.to_bits(),
        };
        if self.applied_size != Some(desired_size) {
            match &self.backend {
                LiveBackend::Cef { page, .. } => {
                    page.resize(request.width, request.height).await?;
                    page.set_page_scale(scale).await?;
                }
                LiveBackend::Cdp { page, .. } => {
                    viewport(page, request.width.into(), request.height.into()).await?;
                    page.execute(SetPageScaleFactorParams::new(scale)).await?;
                }
            }
            self.applied_size = Some(desired_size);
        }
        if self.applied_alpha != Some(effective_alpha) {
            let alpha = match effective_alpha {
                AlphaMode::Straight => 0.0,
                AlphaMode::None => 1.0,
            };
            match &self.backend {
                LiveBackend::Cef { page, .. } => {
                    page.set_default_background(Some((0, 0, 0, alpha))).await?;
                }
                LiveBackend::Cdp { page, .. } => {
                    page.execute(SetDefaultBackgroundColorOverrideParams {
                        color: Some(Rgba {
                            r: 0,
                            g: 0,
                            b: 0,
                            a: Some(alpha),
                        }),
                    })
                    .await?;
                }
            }
            self.applied_alpha = Some(effective_alpha);
        }

        if cancel.is_cancelled() {
            return Ok(EncodedFrameOutcome::Cancelled {
                request_id: request.request_id,
            });
        }

        #[cfg(not(target_os = "macos"))]
        if let LiveBackend::Cdp { page, .. } = &self.backend {
            page.bring_to_front().await?;
        }

        let doc_key = options
            .doc_cache_key
            .unwrap_or_else(|| fingerprint_value(document));
        let cache_hit = self
            .cached_doc_key
            .as_ref()
            .is_some_and(|(bid, key)| bid == &request.build_id && *key == doc_key);
        let build_id_json = serde_json::to_string(&request.build_id)?;
        let alpha_str = effective_alpha.as_str();
        let render_expr = if cache_hit {
            format!(
                "window.__mhFrameSession.render({{requestId:{},buildId:{build_id_json},buildBase:window.__mhBuildBase,assetBase:'/assets/',time:{},document:window.__mhCachedDoc,request:{{width:{},height:{},alpha:'{alpha_str}'}},styles:window.__mhCachedStyles,assets:window.__mhCachedAssets}})",
                request.request_id, request.time, request.width, request.height,
            )
        } else {
            let build_base_json = serde_json::to_string(&format!("/build/{}/", request.build_id))?;
            let doc_json = serde_json::to_string(document)?;
            let styles_json = serde_json::to_string(&mounted.styles)?;
            let assets_json = serde_json::to_string(&mounted.assets)?;
            format!(
                "(() => {{ window.__mhBuildBase = {build_base_json}; window.__mhCachedDoc = {doc_json}; window.__mhCachedStyles = {styles_json}; window.__mhCachedAssets = {assets_json}; return window.__mhFrameSession.render({{requestId:{},buildId:{build_id_json},buildBase:window.__mhBuildBase,assetBase:'/assets/',time:{},document:window.__mhCachedDoc,request:{{width:{},height:{},alpha:'{alpha_str}'}},styles:window.__mhCachedStyles,assets:window.__mhCachedAssets}}); }})()",
                request.request_id, request.time, request.width, request.height,
            )
        };

        let js_receipt: Value =
            tokio::time::timeout(Duration::from_secs(20), self.evaluate(&render_expr))
                .await
                .context("Frame preparation timed out")??;
        if !cache_hit {
            self.cached_doc_key = Some((request.build_id.clone(), doc_key));
        }

        if let Some(outcome) = tracker.check_preempted(&request, cancel, true, false) {
            return Ok(outcome);
        }

        let (bytes, capture_ms) = tokio::time::timeout(Duration::from_secs(20), async {
            match &self.backend {
                LiveBackend::Cef { page, .. } => {
                    page.capture_screenshot(
                        request.width,
                        request.height,
                        options.format,
                        effective_alpha == AlphaMode::Straight,
                        None,
                    )
                    .await
                }
                LiveBackend::Cdp { page, .. } => {
                    screenshot_encoded(page, request.width.into(), request.height.into(), options.format)
                        .await
                }
            }
        })
        .await
        .context("Frame screenshot timed out")??;

        self.diagnostics.check()?;

        if let Some(outcome) = tracker.check_preempted(&request, cancel, true, false) {
            return Ok(outcome);
        }

        let session_reused = self.frames_rendered > 0;
        self.frames_rendered += 1;
        let scene_reused = js_receipt["sceneReused"].as_bool().unwrap_or(false);
        let revision = js_receipt["revision"]
            .as_u64()
            .unwrap_or(request.revision);

        Ok(EncodedFrameOutcome::Rendered(EncodedFrame {
            metadata: FrameReceiptMetadata {
                subproject_id: request.subproject_id,
                build_id: request.build_id,
                revision,
                request_id: request.request_id,
                playhead_id: request.playhead_id,
                time: request.time,
                width: request.width,
                height: request.height,
                alpha: effective_alpha,
                capture_ms,
                total_ms: started.elapsed().as_secs_f64() * 1000.0,
                session_reused,
                scene_reused,
                metrics: js_receipt,
            },
            format: options.format,
            bytes,
        }))
    }

    pub(crate) async fn close(mut self) -> Result<()> {
        self.dispose_mounted_surface().await;
        match self.backend {
            LiveBackend::Cef { connection, page } => {
                let _ = tokio::time::timeout(Duration::from_secs(2), page.close()).await;
                connection.close().await;
            }
            LiveBackend::Cdp { connection, page } => {
                let _ = tokio::time::timeout(Duration::from_secs(2), page.close()).await;
                connection.close().await;
            }
        }
        self.process.stop().await?;
        drop(self.profile);
        Ok(())
    }
}

struct SessionInner {
    config: SessionConfig,
    server: Option<ArtifactServer>,
    browser: Option<LiveBrowser>,
    closed: bool,
}

pub struct RenderSession {
    tracker: PlayheadTracker,
    inner: AsyncMutex<SessionInner>,
}

impl RenderSession {
    pub async fn start(config: SessionConfig, cancel: &CancellationToken) -> Result<Self> {
        let server = ArtifactServer::start().await?;
        let browser = LiveBrowser::launch(&config, cancel).await?;
        Ok(Self {
            tracker: PlayheadTracker::default(),
            inner: AsyncMutex::new(SessionInner {
                config,
                server: Some(server),
                browser: Some(browser),
                closed: false,
            }),
        })
    }

    pub async fn browser_pid(&self) -> Option<u32> {
        self.inner
            .lock()
            .await
            .browser
            .as_ref()
            .and_then(|live| live.process.pid())
    }

    pub async fn profile_dir(&self) -> Option<PathBuf> {
        self.inner
            .lock()
            .await
            .browser
            .as_ref()
            .map(|live| live.profile.path().to_owned())
    }

    pub async fn is_closed(&self) -> bool {
        self.inner.lock().await.closed
    }

    pub async fn mount_artifact(
        &self,
        subproject_id: SubprojectId,
        artifact: &BuildArtifactManifest,
        originals_root: Option<&Path>,
        cancel: &CancellationToken,
    ) -> Result<MountedScene> {
        artifact.validate()?;
        let mut inner = self.inner.lock().await;
        ensure!(!inner.closed, "Render session is closed");
        let base_url =
            ArtifactServer::ensure_mounted(&mut inner.server, artifact, originals_root).await?;
        let config = inner.config.clone();
        let live = LiveBrowser::ensure_connected(&mut inner.browser, &config, cancel).await?;
        live.mount_with_tracker(&self.tracker, &base_url, subproject_id, artifact, cancel)
            .await
    }

    pub async fn unmount_project(&self) -> Result<()> {
        let mut inner = self.inner.lock().await;
        if inner.closed {
            return Ok(());
        }
        self.tracker.reset();
        if let Some(live) = inner.browser.as_mut() {
            live.dispose_mounted_surface().await;
            let _ = live.navigate("about:blank").await;
        }
        if let Some(server) = inner.server.as_ref() {
            server.clear();
        }
        Ok(())
    }

    pub async fn render_frame_encoded(
        &self,
        document: &Value,
        request: FrameRequest,
        options: FrameRenderOptions,
        cancel: &CancellationToken,
    ) -> Result<EncodedFrameOutcome> {
        request.validate()?;
        if let Some(outcome) = self.tracker.check_preempted(&request, cancel, true, true) {
            return Ok(outcome);
        }

        let started = Instant::now();
        let mut inner = self.inner.lock().await;
        ensure!(!inner.closed, "Render session is closed");

        if let Some(outcome) = self.tracker.check_preempted(&request, cancel, true, false) {
            return Ok(outcome);
        }

        let live = inner
            .browser
            .as_mut()
            .context("Render session browser is not running")?;
        live.render_encoded(&self.tracker, document, request, options, started, cancel)
            .await
    }

    pub async fn render_frame(
        &self,
        document: &Value,
        request: FrameRequest,
        cancel: &CancellationToken,
    ) -> Result<FrameOutcome> {
        match self
            .render_frame_encoded(document, request, FrameRenderOptions::default(), cancel)
            .await?
        {
            EncodedFrameOutcome::Rendered(frame) => Ok(FrameOutcome::Rendered(FrameReceipt {
                metadata: frame.metadata,
                png: frame.bytes,
            })),
            EncodedFrameOutcome::Superseded {
                request_id,
                latest_request_id,
                playhead_id,
            } => Ok(FrameOutcome::Superseded {
                request_id,
                latest_request_id,
                playhead_id,
            }),
            EncodedFrameOutcome::Cancelled { request_id } => {
                Ok(FrameOutcome::Cancelled { request_id })
            }
        }
    }

    pub async fn close(&self) -> Result<()> {
        let mut inner = self.inner.lock().await;
        if inner.closed {
            return Ok(());
        }
        inner.closed = true;
        self.tracker.reset();
        if let Some(browser) = inner.browser.take() {
            browser.close().await?;
        }
        if let Some(server) = inner.server.take() {
            server.close().await;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn playhead_tracker_supersedes_older_requests_independently_per_playhead() {
        let tracker = PlayheadTracker::default();
        assert_eq!(tracker.register("motion", 1), None);
        assert_eq!(tracker.register("timeline", 10), None);
        assert_eq!(tracker.register("motion", 2), None);
        assert_eq!(tracker.superseded_by("motion", 1), Some(2));
        assert_eq!(tracker.superseded_by("motion", 2), None);
        assert_eq!(tracker.superseded_by("timeline", 10), None);
        assert_eq!(tracker.register("motion", 1), Some(2));
        assert_eq!(tracker.register("timeline", 11), None);
        assert_eq!(tracker.superseded_by("timeline", 10), Some(11));
    }
}
