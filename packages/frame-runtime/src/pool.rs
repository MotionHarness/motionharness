use crate::{
    server::ArtifactServer,
    session::{
        EncodedFrameOutcome, FrameRenderOptions, LiveBrowser, MountedScene, PlayheadTracker,
        SessionConfig,
    },
    CaptureFormat,
};
use anyhow::{ensure, Context, Result};
use futures::future::try_join_all;
use mh_project_store::protocol::{AlphaMode, BuildArtifactManifest, FrameRequest, SubprojectId};
use serde_json::Value;
use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Instant,
};
use tokio::sync::{Mutex as AsyncMutex, Notify, RwLock};
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
struct MountTarget {
    subproject_id: SubprojectId,
    artifact: BuildArtifactManifest,
    mounted: MountedScene,
    base_url: String,
}

#[derive(Clone)]
pub struct WorkerWarmup {
    pub document: Arc<Value>,
    pub doc_cache_key: u64,
    pub revision: u64,
    pub width: u32,
    pub height: u32,
}

pub fn recommended_workers_for(available_cpus: usize, hardware_gpu: bool) -> usize {
    let cap = if hardware_gpu { 4 } else { 2 };
    (available_cpus / 2).clamp(1, cap)
}

pub fn recommended_workers() -> usize {
    let cpus = std::thread::available_parallelism()
        .map(usize::from)
        .unwrap_or(1);
    recommended_workers_for(cpus, crate::browser::hardware_gpu_available())
}

pub struct RenderSessionPool {
    config: SessionConfig,
    max_workers: usize,
    tracker: Arc<PlayheadTracker>,
    server: AsyncMutex<Option<ArtifactServer>>,
    target: RwLock<Option<MountTarget>>,
    workers: Vec<Arc<AsyncMutex<Option<LiveBrowser>>>>,
    worker_ready: Vec<Arc<AtomicBool>>,
    slot_freed: Arc<Notify>,
    close_token: CancellationToken,
    closed: AtomicBool,
}

impl RenderSessionPool {
    pub async fn start(
        config: SessionConfig,
        max_workers: usize,
        cancel: &CancellationToken,
    ) -> Result<Self> {
        let max_workers = max_workers.clamp(1, 6);
        let server = ArtifactServer::start().await?;
        let primary = LiveBrowser::launch(&config, cancel).await?;
        let mut workers = Vec::with_capacity(max_workers);
        let mut worker_ready = Vec::with_capacity(max_workers);
        workers.push(Arc::new(AsyncMutex::new(Some(primary))));
        worker_ready.push(Arc::new(AtomicBool::new(true)));
        for _ in 1..max_workers {
            workers.push(Arc::new(AsyncMutex::new(None)));
            worker_ready.push(Arc::new(AtomicBool::new(false)));
        }
        Ok(Self {
            config,
            max_workers,
            tracker: Arc::new(PlayheadTracker::default()),
            server: AsyncMutex::new(Some(server)),
            target: RwLock::new(None),
            workers,
            worker_ready,
            slot_freed: Arc::new(Notify::new()),
            close_token: CancellationToken::new(),
            closed: AtomicBool::new(false),
        })
    }

    pub fn browser_kind(&self) -> crate::session::BrowserKind {
        self.config.browser_kind
    }

    pub fn max_workers(&self) -> usize {
        self.max_workers
    }

    pub fn active_workers(&self) -> usize {
        self.worker_ready
            .iter()
            .filter(|flag| flag.load(Ordering::Acquire))
            .count()
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }

    pub fn close_token(&self) -> CancellationToken {
        self.close_token.clone()
    }

    pub async fn mount_artifact(
        &self,
        subproject_id: SubprojectId,
        artifact: &BuildArtifactManifest,
        originals_root: Option<&Path>,
        cancel: &CancellationToken,
    ) -> Result<MountedScene> {
        artifact.validate()?;
        ensure!(!self.is_closed(), "Render session pool is closed");

        let base_url = {
            let mut server_guard = self.server.lock().await;
            ArtifactServer::ensure_mounted(&mut server_guard, artifact, originals_root).await?
        };

        if let Some(existing) = self.target.read().await.as_ref() {
            if existing.subproject_id == subproject_id
                && existing.artifact.build_id == artifact.build_id
            {
                let w0 = self.workers[0].lock().await;
                let primary_ok = w0.as_ref().is_some_and(|live| {
                    live.connected() && live.is_mounted(&subproject_id, &artifact.build_id)
                });
                if primary_ok {
                    return Ok(existing.mounted.clone());
                }
            }
        }

        for flag in self.worker_ready.iter().skip(1) {
            flag.store(false, Ordering::Release);
        }

        let mounted = {
            let mut w0 = self.workers[0].lock().await;
            let live = LiveBrowser::ensure_connected(&mut w0, &self.config, cancel).await?;
            live.mount_with_tracker(
                &self.tracker,
                &base_url,
                subproject_id.clone(),
                artifact,
                cancel,
            )
            .await?
        };
        self.worker_ready[0].store(true, Ordering::Release);

        *self.target.write().await = Some(MountTarget {
            subproject_id,
            artifact: artifact.clone(),
            mounted: mounted.clone(),
            base_url,
        });
        Ok(mounted)
    }

    pub async fn ensure_workers(
        &self,
        desired: usize,
        warmup: Option<WorkerWarmup>,
    ) -> Result<usize> {
        ensure!(!self.is_closed(), "Render session pool is closed");
        let count = desired.clamp(1, self.max_workers);
        let target = self.target.read().await.clone();
        let cancel = self.close_token.clone();
        let mut futs = Vec::new();
        for idx in 1..count {
            if self.worker_ready[idx].load(Ordering::Acquire) {
                continue;
            }
            let slot = Arc::clone(&self.workers[idx]);
            let ready_flag = Arc::clone(&self.worker_ready[idx]);
            let slot_freed = Arc::clone(&self.slot_freed);
            let config = self.config.clone();
            let target = target.clone();
            let warmup = warmup.clone();
            let cancel = cancel.clone();
            futs.push(async move {
                let mut guard = slot.lock().await;
                if ready_flag.load(Ordering::Acquire) {
                    return Ok::<(), anyhow::Error>(());
                }
                let live = LiveBrowser::ensure_connected(&mut guard, &config, &cancel).await?;
                if let Some(ref target) = target {
                    let _ = live
                        .mount_scene(
                            &target.base_url,
                            target.subproject_id.clone(),
                            &target.artifact,
                            &cancel,
                        )
                        .await?;
                    if let Some(ref warm) = warmup {
                        let dummy = PlayheadTracker::default();
                        let req = FrameRequest {
                            subproject_id: target.subproject_id.clone(),
                            build_id: target.artifact.build_id.clone(),
                            revision: warm.revision,
                            request_id: 1,
                            playhead_id: format!("warm-worker-{idx}"),
                            time: 0.0,
                            width: warm.width.max(2),
                            height: warm.height.max(2),
                            alpha: AlphaMode::None,
                        };
                        let opts = FrameRenderOptions {
                            format: CaptureFormat::Jpeg { quality: 75 },
                            doc_cache_key: Some(warm.doc_cache_key),
                        };
                        let _ = live
                            .render_encoded(&dummy, &warm.document, req, opts, Instant::now(), &cancel)
                            .await;
                    }
                }
                ready_flag.store(true, Ordering::Release);
                drop(guard);
                slot_freed.notify_waiters();
                Ok::<(), anyhow::Error>(())
            });
        }
        try_join_all(futs).await?;
        Ok(self.active_workers())
    }

    pub async fn shrink_to_primary(&self) {
        for idx in 1..self.workers.len() {
            self.worker_ready[idx].store(false, Ordering::Release);
            let mut guard = self.workers[idx].lock().await;
            if let Some(live) = guard.take() {
                let _ = live.close().await;
            }
        }
    }

    fn try_acquire_ready(&self) -> Option<tokio::sync::OwnedMutexGuard<Option<LiveBrowser>>> {
        for (idx, slot) in self.workers.iter().enumerate() {
            if self.worker_ready[idx].load(Ordering::Acquire) {
                if let Ok(guard) = Arc::clone(slot).try_lock_owned() {
                    return Some(guard);
                }
            }
        }
        None
    }

    async fn acquire_worker(
        &self,
        prefer_primary: bool,
        cancel: &CancellationToken,
    ) -> Result<Option<tokio::sync::OwnedMutexGuard<Option<LiveBrowser>>>> {
        if prefer_primary {
            let slot = Arc::clone(&self.workers[0]);
            tokio::select! {
                guard = slot.lock_owned() => return Ok(Some(guard)),
                _ = cancel.cancelled() => return Ok(None),
            }
        }
        loop {
            if cancel.is_cancelled() || self.is_closed() {
                return Ok(None);
            }
            if let Some(guard) = self.try_acquire_ready() {
                return Ok(Some(guard));
            }
            let notified = self.slot_freed.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if let Some(guard) = self.try_acquire_ready() {
                return Ok(Some(guard));
            }
            tokio::select! {
                _ = notified => {}
                _ = cancel.cancelled() => return Ok(None),
            }
        }
    }

    pub async fn render_frame_encoded(
        &self,
        document: &Value,
        request: FrameRequest,
        options: FrameRenderOptions,
        track_playhead: bool,
        prefer_primary: bool,
        cancel: &CancellationToken,
    ) -> Result<EncodedFrameOutcome> {
        request.validate()?;
        ensure!(!self.is_closed(), "Render session pool is closed");
        if let Some(outcome) = self
            .tracker
            .check_preempted(&request, cancel, track_playhead, true)
        {
            return Ok(outcome);
        }

        let started = Instant::now();
        let Some(mut worker_guard) = self.acquire_worker(prefer_primary, cancel).await? else {
            return Ok(EncodedFrameOutcome::Cancelled {
                request_id: request.request_id,
            });
        };

        let result = async {
            if let Some(outcome) =
                self.tracker
                    .check_preempted(&request, cancel, track_playhead, false)
            {
                return Ok(outcome);
            }

            let target = self
                .target
                .read()
                .await
                .clone()
                .context("No scene mounted in render session pool")?;

            let live =
                LiveBrowser::ensure_connected(&mut worker_guard, &self.config, cancel).await?;
            if !live.is_mounted(&target.subproject_id, &target.artifact.build_id) {
                let _ = live
                    .mount_scene(
                        &target.base_url,
                        target.subproject_id.clone(),
                        &target.artifact,
                        cancel,
                    )
                    .await?;
            }

            let dummy_tracker;
            let active_tracker = if track_playhead {
                &*self.tracker
            } else {
                dummy_tracker = PlayheadTracker::default();
                &dummy_tracker
            };

            live.render_encoded(active_tracker, document, request, options, started, cancel)
                .await
        }
        .await;

        drop(worker_guard);
        self.slot_freed.notify_one();
        result
    }

    pub async fn close(&self) -> Result<()> {
        if self.closed.swap(true, Ordering::AcqRel) {
            return Ok(());
        }
        self.close_token.cancel();
        self.tracker.reset();
        for flag in &self.worker_ready {
            flag.store(false, Ordering::Release);
        }
        self.slot_freed.notify_waiters();
        for slot in &self.workers {
            let mut guard = slot.lock().await;
            if let Some(live) = guard.take() {
                let _ = live.close().await;
            }
        }
        if let Some(server) = self.server.lock().await.take() {
            server.close().await;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recommended_workers_scales_with_cpus_and_gpu_availability() {
        assert_eq!(recommended_workers_for(1, true), 1);
        assert_eq!(recommended_workers_for(2, true), 1);
        assert_eq!(recommended_workers_for(4, true), 2);
        assert_eq!(recommended_workers_for(6, true), 3);
        assert_eq!(recommended_workers_for(8, true), 4);
        assert_eq!(recommended_workers_for(32, true), 4);

        assert_eq!(recommended_workers_for(1, false), 1);
        assert_eq!(recommended_workers_for(2, false), 1);
        assert_eq!(recommended_workers_for(4, false), 2);
        assert_eq!(recommended_workers_for(8, false), 2);
        assert_eq!(recommended_workers_for(32, false), 2);
    }
}
