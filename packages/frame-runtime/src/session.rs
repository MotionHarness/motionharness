use crate::{
    browser::{BrowserConnection, BrowserMode, BrowserProcess, BrowserProfile, CaptureDiagnostics},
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

#[derive(Clone, Debug)]
pub struct SessionConfig {
    pub browser_executable: PathBuf,
    pub scratch_dir: PathBuf,
    pub extra_browser_args: Vec<String>,
    pub unlimited_frames: bool,
    pub realtime_preview: bool,
}

impl SessionConfig {
    pub fn new(browser_executable: impl Into<PathBuf>, scratch_dir: impl Into<PathBuf>) -> Self {
        Self {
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

pub(crate) struct LiveBrowser {
    pub(crate) profile: BrowserProfile,
    pub(crate) process: BrowserProcess,
    pub(crate) connection: BrowserConnection,
    pub(crate) page: Page,
    pub(crate) diagnostics: CaptureDiagnostics,
    applied_size: Option<AppliedSize>,
    applied_alpha: Option<AlphaMode>,
    pub(crate) mounted: Option<MountedScene>,
    cached_doc_key: Option<(String, u64)>,
    frames_rendered: u64,
}

impl LiveBrowser {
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
        let diagnostics = profile.capture_diagnostics()?;
        Ok(Self {
            profile,
            process,
            connection,
            page,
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

    pub(crate) async fn dispose_mounted_surface(&mut self) {
        if self.mounted.take().is_some() {
            let _ = tokio::time::timeout(
                Duration::from_secs(3),
                self.page
                    .evaluate("Promise.resolve(window.__mhFrameSession?.dispose?.()).then(() => true)"),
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
            result = self.page.goto(base_url) => result.map_err(anyhow::Error::from),
            _ = cancel.cancelled() => Err(anyhow::anyhow!("Mount cancelled")),
        };
        goto?;

        let capture_url = format!("/build/{}/{}", artifact.build_id, artifact.entries.capture);
        let load_script = format!(
            "(async () => {{ await import({}); await window.__mhMount; if (!window.__mhFrameSession) throw new Error('Missing shared motion frame session'); return window.__mhFrameSession.schema; }})()",
            serde_json::to_string(&capture_url)?
        );
        let schema: Value = tokio::select! {
            result = tokio::time::timeout(Duration::from_secs(20), self.page.evaluate(load_script)) => {
                result.context("Scene mount timed out")?.map_err(page_error)?.into_value()?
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
            CaptureFormat::Png => request.alpha,
        };
        let desired_size = AppliedSize {
            width: request.width,
            height: request.height,
            scale_bits: scale.to_bits(),
        };
        if self.applied_size != Some(desired_size) {
            viewport(&self.page, request.width.into(), request.height.into()).await?;
            self.page
                .execute(SetPageScaleFactorParams::new(scale))
                .await?;
            self.applied_size = Some(desired_size);
        }
        if self.applied_alpha != Some(effective_alpha) {
            let background = match effective_alpha {
                AlphaMode::Straight => Some(Rgba {
                    r: 0,
                    g: 0,
                    b: 0,
                    a: Some(0.0),
                }),
                AlphaMode::None => Some(Rgba {
                    r: 0,
                    g: 0,
                    b: 0,
                    a: Some(1.0),
                }),
            };
            self.page
                .execute(SetDefaultBackgroundColorOverrideParams { color: background })
                .await?;
            self.applied_alpha = Some(effective_alpha);
        }

        if cancel.is_cancelled() {
            return Ok(EncodedFrameOutcome::Cancelled {
                request_id: request.request_id,
            });
        }

        #[cfg(not(target_os = "macos"))]
        self.page.bring_to_front().await?;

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

        let js_receipt: Value = tokio::time::timeout(
            Duration::from_secs(20),
            self.page.evaluate(render_expr),
        )
        .await
        .context("Frame preparation timed out")?
        .map_err(page_error)?
        .into_value()?;
        if !cache_hit {
            self.cached_doc_key = Some((request.build_id.clone(), doc_key));
        }

        if cancel.is_cancelled() {
            return Ok(EncodedFrameOutcome::Cancelled {
                request_id: request.request_id,
            });
        }
        if let Some(latest_request_id) =
            tracker.superseded_by(&request.playhead_id, request.request_id)
        {
            return Ok(EncodedFrameOutcome::Superseded {
                request_id: request.request_id,
                latest_request_id,
                playhead_id: request.playhead_id,
            });
        }

        let (bytes, capture_ms) = tokio::time::timeout(
            Duration::from_secs(20),
            screenshot_encoded(&self.page, request.width.into(), request.height.into(), options.format),
        )
        .await
        .context("Frame screenshot timed out")??;

        self.diagnostics.check()?;

        if cancel.is_cancelled() {
            return Ok(EncodedFrameOutcome::Cancelled {
                request_id: request.request_id,
            });
        }
        if let Some(latest_request_id) =
            tracker.superseded_by(&request.playhead_id, request.request_id)
        {
            return Ok(EncodedFrameOutcome::Superseded {
                request_id: request.request_id,
                latest_request_id,
                playhead_id: request.playhead_id,
            });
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
        let _ = tokio::time::timeout(Duration::from_secs(2), self.page.close()).await;
        self.connection.close().await;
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
        if inner.server.is_none() {
            inner.server = Some(ArtifactServer::start().await?);
        }
        let need_relaunch = inner
            .browser
            .as_ref()
            .is_none_or(|live| !live.connection.connected());
        if need_relaunch {
            if let Some(old) = inner.browser.take() {
                let _ = old.close().await;
            }
            inner.browser = Some(LiveBrowser::launch(&inner.config, cancel).await?);
        }

        let base_url = inner.server.as_ref().unwrap().base_url().to_owned();
        inner.server.as_ref().unwrap().mount_build(
            artifact.build_id.clone(),
            artifact.directory.clone(),
            originals_root.map(Path::to_path_buf),
        );

        let live = inner.browser.as_mut().unwrap();
        let same_mounted = live
            .mounted
            .as_ref()
            .is_some_and(|existing| {
                existing.subproject_id == subproject_id && existing.build_id == artifact.build_id
            });
        if !same_mounted {
            self.tracker.reset();
        }
        live.mount_scene(&base_url, subproject_id, artifact, cancel)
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
            let _ = live.page.goto("about:blank").await;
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
        if cancel.is_cancelled() {
            return Ok(EncodedFrameOutcome::Cancelled {
                request_id: request.request_id,
            });
        }
        if let Some(latest_request_id) = self
            .tracker
            .register(&request.playhead_id, request.request_id)
        {
            return Ok(EncodedFrameOutcome::Superseded {
                request_id: request.request_id,
                latest_request_id,
                playhead_id: request.playhead_id,
            });
        }

        let started = Instant::now();
        let mut inner = self.inner.lock().await;
        ensure!(!inner.closed, "Render session is closed");

        if cancel.is_cancelled() {
            return Ok(EncodedFrameOutcome::Cancelled {
                request_id: request.request_id,
            });
        }
        if let Some(latest_request_id) = self
            .tracker
            .superseded_by(&request.playhead_id, request.request_id)
        {
            return Ok(EncodedFrameOutcome::Superseded {
                request_id: request.request_id,
                latest_request_id,
                playhead_id: request.playhead_id,
            });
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
