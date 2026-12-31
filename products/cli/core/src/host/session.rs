#[cfg(feature = "auth")]
pub(crate) use assets::byte_range;
mod assets;
mod audio_layout;
mod bridge;
mod edits;
mod entry;
mod export;
mod native_export;
mod file_output;
mod native_blur;
mod history;
mod lifecycle;
mod memory;
mod marker_attachments;
mod preview;
mod recent_preview;
mod preparation;
mod projects;
mod rounds;
mod pro_handoff;
mod telemetry;
mod updates;
mod standard_audio;
mod standard_preview;
mod studio_control;
pub(crate) mod studio_welcome;
pub(crate) mod user_preferences;
mod home;
#[cfg(feature = "auth")]
mod publication;
use super::{
    assets::Assets,
    browser::{self, Chrome},
    build, domain,
    files::{self, ProjectWriter},
    recovery::{self, Recovery},
    workspace::{self, Snapshot},
};
use anyhow::{bail, ensure, Context, Result};
use axum::{
    body::{to_bytes, Body, Bytes},
    extract::Request,
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use super::browser::Page;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::sync::{watch, Mutex, OnceCell, RwLock, Semaphore};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

pub struct Manager {
    pub software_updates: Arc<super::software_updates::Service>,
    sessions: Mutex<HashMap<PathBuf, Arc<Session>>>,
    home: home::Home,
    pub(super) entries: Mutex<super::project_entries::ProjectEntries>,
    histories: Mutex<memory::HistoryCache>,
    stopping: AtomicBool,
    empty_since: std::sync::Mutex<std::time::Instant>,
    runtime: PathBuf,
    origin: String,
    operations: TaskTracker,
    rounds: std::sync::Mutex<rounds::Rounds>,
    pub(super) capture_slots: Arc<Semaphore>,
    pub(super) cancel: CancellationToken,
}
impl Manager {
    pub fn new(runtime: PathBuf, origin: String) -> Self {
        Self {
            software_updates: Arc::new(super::software_updates::Service::default()),
            sessions: Mutex::new(HashMap::new()),
            home: home::Home::new(),
            entries: Mutex::new(super::project_entries::ProjectEntries::default()),
            histories: Mutex::new(memory::HistoryCache::default()),
            stopping: AtomicBool::new(false),
            empty_since: std::sync::Mutex::new(std::time::Instant::now()),
            runtime,
            origin,
            operations: TaskTracker::new(),
            rounds: std::sync::Mutex::new(rounds::Rounds::default()),
            capture_slots: Arc::new(Semaphore::new(super::exports::MAX_CAPTURE_CONCURRENCY)),
            cancel: CancellationToken::new(),
        }
    }
    pub(super) fn load_home_capability(&mut self,directory:&Path)->Result<()> {
        self.home.load_token(directory)
    }
    pub async fn open(self: &Arc<Self>, directory: &Path) -> Result<Value> {
        self.open_with_options(directory, false, false).await
    }
    pub async fn open_with_options(self: &Arc<Self>, directory: &Path, auto_browser: bool, announce: bool) -> Result<Value> {
        let root = fs::canonicalize(directory)
            .context("Composition project must be an existing directory")?;
        if !root.is_dir() {
            bail!("Composition project must be a directory");
        }
        let studio_base = self.entries.lock().await.register(&root)?;
        let (session, created) = {
            let mut sessions = self.sessions.lock().await;
            if self.stopping.load(Ordering::SeqCst) {
                bail!("Daemon is stopping");
            }
            if let Some(session) = sessions.get(&root) {
                *session.studio_base.lock().unwrap() = Some(studio_base);
                session.activity.touch();
                (session.clone(), false)
            } else {
                let session = Arc::new(Session::new(
                    root.clone(),
                    self.runtime.clone(),
                    &self.origin,
                    Arc::downgrade(self),
                )?);
                *session.studio_base.lock().unwrap() = Some(studio_base);
                files::atomic_json(&session.root.join(".mh/session.json"), &session.descriptor())?;
                sessions.insert(root, session.clone());
                let running = session.clone();
                session.jobs.spawn(async move {
                    let result = running
                        .initialize()
                        .await
                        .map_err(|error| format!("{error:#}"));
                    if let Err(error) = &result {
                        *running.error.write().await = Some(error.clone());
                    } else {
                        crate::telemetry::record_project(&running.root, &running.id, "studio.ready", json!({"source":"system"}));
                    }
                    running.ready.send_replace(Some(result));
                });
                (session, true)
            }
        };
        let _lease = session.activity.enter(true)?;
        if let Err(error) = session.wait_ready().await {
            session.close().await;
            let mut sessions = self.sessions.lock().await;
            if sessions
                .get(&session.root)
                .is_some_and(|current| Arc::ptr_eq(current, &session))
            {
                sessions.remove(&session.root);
            }
            return Err(error);
        }
        if session.cancel.is_cancelled() {
            bail!("Session is closing");
        }
        #[cfg(feature = "auth")]
        let auto_browser = auto_browser && !crate::publish::is_working_copy(&session.root);
        let mut descriptor = session.descriptor();
        let studio_seen = session.studios.lock().await.last_seen();
        let visit = self.rounds.lock().unwrap().visit(&session.root, super::studio::now(), studio_seen, auto_browser, announce);
        if visit.announce { descriptor["announceStudio"] = json!(true); }
        if created && announce { descriptor["created"] = json!(true); }
        if visit.open {
            descriptor["browser"] = match session.open_browser(false).await {
                Ok(browser) => browser,
                Err(error) => json!({"status":"failed","error":format!("{error:#}")}),
            };
        }
        Ok(descriptor)
    }
    pub async fn open_browser(self: &Arc<Self>, directory: &Path) -> Result<Value> {
        let mut descriptor = self.open_with_options(directory, false, true).await?;
        let object = descriptor.as_object_mut().unwrap();
        object.remove("announceStudio");
        object.remove("created");
        let session = self.sessions.lock().await.values()
            .find(|session| descriptor["sessionId"] == session.id).cloned()
            .context("Session closed before opening Studio")?;
        let _lease = session.activity.enter(true)?;
        self.rounds.lock().unwrap().opened(&session.root, super::studio::now());
        descriptor["browser"] = session.open_browser(true).await?;
        Ok(descriptor)
    }
    pub async fn list(&self) -> Value {
        let sessions = self
            .sessions
            .lock()
            .await
            .values()
            .cloned()
            .collect::<Vec<_>>();
        let mut result = Vec::new();
        for session in sessions {
            let mut value = session.descriptor();
            value["ready"] = json!(session.active.read().await.is_some());
            value["closing"] = json!(session.cancel.is_cancelled());
            value["lifecycle"] = session.lifecycle_status().await;
            result.push(value);
        }
        json!({"sessions":result,"historyCache":self.histories.lock().await.status()})
    }
    pub async fn get_token(&self, token: &str) -> Option<Arc<Session>> {
        if let Some(tutorial) = self.home.tutorial.lock().await.as_ref().filter(|session| session.token == token) {
            return Some(tutorial.clone());
        }
        #[cfg(feature = "auth")]
        if let Some(session) = self.home.verifications.lock().await.get(token) { return Some(session.clone()); }
        self.sessions.lock().await.values().find(|session| session.token == token).cloned()
    }
    pub async fn close(&self, id: &str, keep_studio: bool) -> Result<Value> {
        self.close_idle_safe(id, keep_studio).await
    }
    pub async fn shutdown(&self) {
        self.stopping.store(true, Ordering::SeqCst);
        self.cancel.cancel();
        if let Some(demo) = self.home.tutorial.lock().await.take() { demo.close().await; }
        for session in self.sessions.lock().await.values() {
            session.cancel.cancel();
        }
        self.operations.close();
        self.operations.wait().await;
        #[cfg(feature="auth")]
        {
            let previews=self.home.verifications.lock().await.drain().map(|(_,session)|session).collect::<Vec<_>>();
            futures::future::join_all(previews.iter().map(|session|session.close())).await;
        }
        let sessions = self
            .sessions
            .lock()
            .await
            .values()
            .cloned()
            .collect::<Vec<_>>();
        futures::future::join_all(sessions.iter().map(|session| session.close())).await;
        self.sessions.lock().await.clear();
        *self.histories.lock().await = memory::HistoryCache::default();
    }
}

#[derive(Clone)]
struct Active {
    state: Value,
    snapshot: Snapshot,
    document_hash: String,
}

enum RuntimeOperation<'a> {
    TrialRender,
    Action(&'a Value),
    Bake(&'a Value),
}

pub struct Session {
    maintenance: AtomicBool,
    tutorial_directory: Option<tempfile::TempDir>,
    ephemeral: AtomicBool,
    #[cfg(feature = "auth")]
    publication_preview: Option<Arc<crate::publish::Verification>>,
    recovery: Recovery,
    pub id: String,
    activity: lifecycle::Activity,
    save_error: std::sync::Mutex<Option<String>>,
    token: String,
    studio_base: std::sync::Mutex<Option<String>>,
    root: PathBuf,
    runtime: PathBuf,
    manager: std::sync::Weak<Manager>,
    base: String,
    url: String,
    scratch: tempfile::TempDir,
    writer: Mutex<Option<ProjectWriter>>,
    mutation: Mutex<()>,
    chrome: Mutex<Option<Chrome>>,
    h264_browser: OnceCell<Option<browser::Discovered>>,
    preview_page: Mutex<Option<preview::CapturePage>>,
    platform: RwLock<Value>,
    builds: RwLock<HashMap<String, PathBuf>>,
    build_clients: Mutex<HashMap<String, (u64, HashSet<String>)>>,
    candidates: RwLock<HashMap<String, Value>>,
    assets: Arc<Mutex<Assets>>,
    browser_originals: std::sync::Mutex<HashMap<uuid::Uuid, assets::BrowserOriginal>>,
    decoded: Mutex<HashSet<String>>,
    active: RwLock<Option<Active>>,
    audio_layout: RwLock<Option<Value>>,
    standard_audio_layout: RwLock<Option<Value>>,
    audio_layout_write: Mutex<()>,
    studios: Mutex<super::studio::Studios>,
    studio_visitors: Mutex<HashSet<String>>,
    undo: Mutex<domain::undo::History>,
    bake_operation: std::sync::Mutex<Option<Value>>,
    exports: Mutex<super::exports::Exports>,
    checkpoints: Mutex<super::checkpoints::Checkpoints>,
    history_operation: std::sync::Mutex<Option<Value>>,
    exporting: AtomicBool,
    error: RwLock<Option<String>>,
    cancel: CancellationToken,
    jobs: TaskTracker,
    ready: watch::Sender<Option<std::result::Result<(), String>>>,
    closed: OnceCell<()>,
    source_epoch: AtomicU64,
    generation: AtomicU64,
    building: AtomicUsize,
    build_phase: std::sync::Mutex<Option<(u64, uuid::Uuid, &'static str)>>,
    pending: Mutex<Option<updates::Candidate>>,
    latest: Mutex<Option<updates::Candidate>>,
    activation: Mutex<()>,
    source_update: Mutex<()>,
    watcher: Mutex<Option<notify::RecommendedWatcher>>,
    changes: std::sync::Mutex<Option<tokio::sync::mpsc::UnboundedSender<()>>>,
}
fn ui_preferences() -> Value {
    user_preferences::read()
}
impl Session {
    fn new(
        root: PathBuf,
        runtime: PathBuf,
        origin: &str,
        manager: std::sync::Weak<Manager>,
    ) -> Result<Self> {
        let writer = ProjectWriter::acquire(&root)?;
        let recovery = Recovery::open(&root)?;
        if let Err(error) = files::cleanup_previous_scratch(&root) { eprintln!("Previous scratch cleanup: {error:#}"); }
        let assets = Assets::open(&root)?;
        let checkpoints = super::checkpoints::Checkpoints::open(&root)?;
        let id = uuid::Uuid::new_v4().to_string();
        let token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let base = format!("/s/{token}");
        let url = format!("{origin}{base}");
        let scratch = tempfile::Builder::new()
            .prefix("mh-composition-")
            .tempdir()?;
        let exports = super::exports::Exports::open(&root, scratch.path())?;
        files::atomic_json(
            &scratch.path().join("owner.json"),
            &json!({"root":root,"pid":std::process::id(),"token":token}),
        )?;
        let audio_layout = super::audio_layout::read_layout(&root);
        let standard_audio_layout = super::audio_layout::read(&root);
        let (ready, _) = watch::channel(None);
        Ok(Self {
            maintenance: AtomicBool::new(false),
            tutorial_directory: None,
            ephemeral: AtomicBool::new(false),
            #[cfg(feature = "auth")]
            publication_preview: None,
            recovery,
            id,
            activity: lifecycle::Activity::default(),
            save_error: std::sync::Mutex::new(None),
            token,
            studio_base: std::sync::Mutex::new(None),
            root,
            runtime,
            manager,
            base,
            url,
            scratch,
            writer: Mutex::new(Some(writer)),
            mutation: Mutex::new(()),
            chrome: Mutex::new(None),
            h264_browser: OnceCell::new(),
            preview_page: Mutex::new(None),
            platform: RwLock::new(json!({})),
            builds: RwLock::new(HashMap::new()),
            build_clients: Mutex::new(HashMap::new()),
            candidates: RwLock::new(HashMap::new()),
            assets: Arc::new(Mutex::new(assets)),
            browser_originals: std::sync::Mutex::new(HashMap::new()),
            decoded: Mutex::new(HashSet::new()),
            active: RwLock::new(None),
            audio_layout: RwLock::new(audio_layout),
            standard_audio_layout: RwLock::new(standard_audio_layout),
            audio_layout_write: Mutex::new(()),
            studios: Mutex::new(super::studio::Studios::default()),
            studio_visitors: Mutex::new(HashSet::new()),
            undo: Mutex::new(domain::undo::History::default()),
            bake_operation: std::sync::Mutex::new(None),
            exports: Mutex::new(exports),
            checkpoints: Mutex::new(checkpoints),
            history_operation: std::sync::Mutex::new(None),
            exporting: AtomicBool::new(false),
            error: RwLock::new(None),
            cancel: CancellationToken::new(),
            jobs: TaskTracker::new(),
            ready,
            closed: OnceCell::new(),
            source_epoch: AtomicU64::new(0),
            generation: AtomicU64::new(0),
            building: AtomicUsize::new(0),
            build_phase: std::sync::Mutex::new(None),
            pending: Mutex::new(None),
            latest: Mutex::new(None),
            activation: Mutex::new(()),
            source_update: Mutex::new(()),
            watcher: Mutex::new(None),
            changes: std::sync::Mutex::new(None),
        })
    }
    fn descriptor(&self) -> Value {
        let studio_base = self.studio_base.lock().unwrap();
        let url = studio_base.as_ref().map(|base| format!("{}{base}", self.url.trim_end_matches(&self.base))).unwrap_or_else(|| self.url.clone());
        let api = if studio_base.is_some() { format!("/session/{}/api", self.token) } else { "/api".into() };
        let mut descriptor = json!({"sessionId":self.id,"directory":self.root,"url":url,"sessionUrl":self.url,"api":api,"pid":std::process::id(),"scratch":self.scratch.path(),"telemetrySession":self.id});
        if let Some(Some(found)) = self.h264_browser.get() {
            descriptor["renderEngine"] = json!("chromium");
            descriptor["renderEngineFallback"] = json!({"reason":"h264","source":found.source});
        }
        descriptor
    }
    async fn open_browser(&self, wait: bool) -> Result<Value> {
        let time = super::studio::now();
        let mut browser = self.studios.lock().await.request_browser(time)?;
        let descriptor = self.descriptor();
        let url = descriptor["url"].as_str().context("Studio URL unavailable")?.to_owned();
        let launched = browser["status"] == "opened";
        if launched {
            let launch_url = url.clone();
            let result = tokio::task::spawn_blocking(move || crate::platform::open_url(&launch_url)).await;
            if !matches!(&result, Ok(Ok(()))) {
                self.studios.lock().await.browser_open_failed(time);
            }
            result
                .context("Browser launch task failed")
                .and_then(|result| result.context("Could not open Studio in the default browser"))
                .map_err(|error| super::errors::StudioOpenFailure::browser(error, &url))?;
        }
        if wait && (launched || browser["status"] == "opening") {
            browser = super::studio::wait_for_browser(&self.studios, &self.cancel, &url, Duration::from_secs(30)).await?;
            if launched && browser["status"] == "reused" { browser["status"] = json!("opened"); }
        } else if launched {
            browser["status"] = json!("opening");
        }
        Ok(browser)
    }
    async fn wait_ready(&self) -> Result<()> {
        let mut ready = self.ready.subscribe();
        loop {
            if let Some(result) = ready.borrow_and_update().clone() {
                return result.map_err(anyhow::Error::msg);
            }
            tokio::select! {_ = self.cancel.cancelled()=>bail!("Session is closing"),result=ready.changed()=>result.context("Session initialization stopped")?}
        }
    }
    async fn assert_writer(&self) -> Result<()> {
        if self.cancel.is_cancelled() {
            bail!("Session is closing");
        }
        self.writer
            .lock()
            .await
            .as_ref()
            .context("Session is closed")?
            .assert()
    }
    async fn page(&self, dimensions: Option<(i64, i64)>) -> Result<Page> {
        if self.cancel.is_cancelled() {
            bail!("Session is closing");
        }
        let chrome = self.chrome.lock().await;
        let page = chrome
            .as_ref()
            .context("Session browser is not ready")?
            .new_render_window()
            .await?;
        drop(chrome);
        if let Some((width, height)) = dimensions {
            if let Err(error) = browser::viewport(&page, width, height).await {
                let _ = page.close().await;
                return Err(error.into());
            }
        }
        Ok(page)
    }
    pub(super) fn wants_h264_check(&self) -> Result<bool> {
        Ok(!self.h264_browser.initialized() && browser::Engine::from_env()?.allows_media_fallback())
    }
    async fn ensure_h264_browser(&self) -> Result<()> {
        if !self.wants_h264_check()? { return Ok(()); }
        self.h264_browser.get_or_try_init(|| async {
            {
                let browser = self.chrome.lock().await;
                let current = browser.as_ref().context("Session browser is not ready")?;
                if current.kind() != browser::BrowserKind::Cef || current.supports_h264(&self.cancel).await? {
                    return Ok::<_, anyhow::Error>(None);
                }
            }
            let replacement = Chrome::launch_h264(self.scratch.path(), &self.cancel).await?;
            let found = replacement.discovered.clone();
            let previous = {
                let mut preview = self.preview_page.lock().await;
                if let Some(capture) = preview.take() { capture.close().await; }
                let mut chrome = self.chrome.lock().await;
                if self.cancel.is_cancelled() || chrome.is_none() {
                    drop(chrome);
                    drop(preview);
                    let _ = replacement.close().await;
                    bail!("Session is closing");
                }
                chrome.replace(replacement)
            };
            if let Some(previous) = previous { let _ = previous.close().await; }
            eprintln!("Session {}: CEF lacks H.264 support, using Chromium ({})", self.id, found.source);
            Ok(Some(found))
        }).await?;
        Ok(())
    }

    async fn ensure_video_references(&self, references: &[Value]) -> Result<()> {
        if !self.wants_h264_check()? { return Ok(()); }
        for reference in references.iter().filter(|reference| reference["kind"] == "video") {
            let original = self.open_original(domain::string(&reference["$asset"])?).await?;
            if original.media.mime == "video/mp4" && self.jobs.spawn_blocking(move || {
                original.read_at(0, |file| super::assets::file_has_h264(file))
            }).await?? {
                return self.ensure_h264_browser().await;
            }
        }
        Ok(())
    }
    async fn execute_runtime(
        &self,
        state: &Value,
        document: &Value,
        operation: RuntimeOperation<'_>,
    ) -> Result<Value> {
        let generation = state["generation"].as_str().context("Invalid generation")?;
        let id = format!("{generation}-{}", uuid::Uuid::new_v4().simple());
        let mut candidate = json!({"generation":generation,"styles":state["styles"],"buildId":state["buildId"],"schema":state["schema"],"document":document,"sourceAssets":state["sourceAssets"],"times":[]});
        match operation {
            RuntimeOperation::Action(input) => candidate["action"] = input.clone(),
            RuntimeOperation::Bake(input) => candidate["bake"] = input.clone(),
            RuntimeOperation::TrialRender => {
                let duration = domain::number(&document["settings"]["duration"])?;
                let preview = self
                    .active
                    .read()
                    .await
                    .as_ref()
                    .and_then(|active| active.state["displayed"]["time"].as_f64())
                    .unwrap_or(0.0)
                    .clamp(0.0, duration);
                let mut times = Vec::new();
                for time in [0.0, preview, duration / 2.0,
                    (duration - 1.0 / domain::number(&document["settings"]["fps"])?).max(0.0)] {
                    if !times.contains(&time) {
                        times.push(time);
                    }
                }
                candidate["times"] = json!(times);
            }
        }
        self.candidates.write().await.insert(id.clone(), candidate);
        let work = async {
            let page = self
                .page(Some((
                    domain::number(&document["settings"]["width"])? as i64,
                    domain::number(&document["settings"]["height"])? as i64,
                )))
                .await?;
            let result = async {
                page.goto(format!("{}/execute/{id}", self.url)).await?;
                browser::wait_for(
                    &page,
                    "globalThis.__mhMount",
                    &self.cancel,
                    Duration::from_secs(15),
                )
                .await?;
                let result = browser::evaluate(
                    &page,
                    "globalThis.__mhMount".into(),
                    &self.cancel,
                    Duration::from_secs(20),
                )
                .await?;
                Ok(result)
            }
            .await;
            let _ = page.close().await;
            result
        }
        .await;
        self.candidates.write().await.remove(&id);
        work
    }
    pub async fn close(&self) {
        self.closed
            .get_or_init(|| async {
                self.cancel.cancel();
                self.watcher.lock().await.take();
                self.changes.lock().unwrap().take();
                self.studios.lock().await.close();
                self.jobs.close();
                self.jobs.wait().await;
                let _mutation = self.mutation.lock().await;
                self.retain_history().await;
                self.release_preview_page(true).await;
                if let Some(chrome) = self.chrome.lock().await.take() {
                    if let Err(error) = chrome.close().await {
                        eprintln!("Session {} Chrome cleanup: {error:#}", self.id);
                    }
                }
                let path = self.root.join(".mh/session.json");
                if files::json(&path)
                    .ok()
                    .is_some_and(|value| value["sessionId"] == self.id)
                {
                    let _ = fs::remove_file(path);
                }
                self.exports.lock().await.discard_preview();
                self.writer.lock().await.take();
            })
            .await;
    }
    async fn state(&self) -> Result<Value> {
        let active = self.active.read().await;
        let mut state = active
            .as_ref()
            .context("Composition is preparing")?
            .state
            .clone();
        state["lifecycle"] = self.lifecycle_status().await;
        if let Some(base) = self.studio_base.lock().unwrap().as_mut() {
            *base = super::project_entries::entry_path(&self.root, base.rsplit('/').next().unwrap_or(""), state["document"]["title"].as_str());
            state["projectEntry"] = json!(base);
        }
        state["projectDirectory"] = json!(self.root);
        state["uiPreferences"] = ui_preferences();
        if let Ok(agent_decides) = crate::marker_policy::read() {
            state["uiPreferences"]["markerAgentDecides"] = json!(agent_decides);
        }
        state["audioLayout"] = self.audio_layout.read().await.clone().unwrap_or(Value::Null);
        if state["projectType"] == "standard" && state["audioLayout"].is_null() {
            state["standardAudioLayout"] = self.standard_audio_layout.read().await.as_ref()
                .and_then(|layout| super::audio_layout::matching(layout, &state["document"]["audio"]))
                .unwrap_or(Value::Null);
        }
        match crate::pro_handoff::read(&self.root, &state["document"]) {
            Ok(Some(handoff)) => state["proHandoff"] = handoff,
            Err(error) => state["proHandoffError"] = json!(error.to_string()),
            _ => {}
        }
        state["assets"] = self.assets.lock().await.list();
        state["studioSessions"] = self.studios.lock().await.list(super::studio::now())?;
        let undo = self.undo.lock().await;
        state["undoHistory"] = undo.read();
        state["editHistory"] = undo.entries();
        drop(undo);
        state["history"] = self.checkpoints.lock().await.list();
        if let Some(operation) = self.history_operation.lock().unwrap().as_ref() {
            state["historyOperation"] = operation.clone();
        }
        state["export"] = self.exports.lock().await.current();
        if let Some(operation) = self.bake_operation.lock().unwrap().as_ref() {
            state["bakeOperation"] = operation.clone();
        }
        let epoch = self.source_epoch.load(Ordering::SeqCst);
        let builds = self.building.load(Ordering::SeqCst);
        let current = state["sourceRevision"].as_u64() == Some(epoch)
            || state["standardAudioMutable"] == true && active.as_ref().unwrap().snapshot.matches_workspace(&self.root)?;
        state["preparing"] = json!(builds > 0 && !current);
        state["sourceCurrent"] = json!(self.error.read().await.is_none() && current);
        state["sourceRevision"] = json!(epoch);
        state["buildsInFlight"] = json!(builds);
        state["buildPhase"] = json!(self.build_phase.lock().unwrap().as_ref().filter(|(phase_epoch, _, _)| *phase_epoch == epoch).map(|(_, _, phase)| *phase));
        if let Some(candidate) = self.pending.lock().await.as_ref() {
            state["migration"] =
                json!({"sourceHash":candidate.snapshot.hash,"schema":candidate.state["schema"]});
        }
        if let Some(error) = self.error.read().await.as_ref() {
            state["error"] = json!(error);
        }
        if recovery::document_hash(&self.root)?.as_deref()
            != Some(&active.as_ref().unwrap().document_hash)
        {
            state["documentConflict"] = json!({"actualHash":recovery::document_hash(&self.root)?,"message":"Document changed outside this session; reload explicitly before saving"});
        }
        Ok(state)
    }
    async fn html(
        &self,
        state: Option<&Value>,
        entry: Option<&str>,
        metas: &str,
    ) -> Result<String> {
        let platform = self.platform.read().await;
        let title = match entry {
            Some("export") => "MotionHarness Export",
            Some("frame" | "view") => "MotionHarness Preview",
            _ => "MotionHarness Studio",
        };
        let version = crate::build_info::cli_version();
        let view = entry == Some("view");
        let host = if view {
            "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">".to_owned()
        } else {
            let studio_base = self.studio_base.lock().unwrap().as_ref().map(|base| super::project_entries::entry_path(&self.root, base.rsplit('/').next().unwrap_or(""), state.and_then(|state| state["document"]["title"].as_str()))).unwrap_or_else(|| self.base.clone());
            format!("<meta name=\"mh-api\" content=\"{}/api\"><meta name=\"mh-project-entry\" content=\"{studio_base}\">", self.base)
        };
        let community_url = build::community_config_url();
        let community_meta = if community_url.trim().is_empty() {
            String::new()
        } else {
            format!(
                "<meta name=\"mh-community-config-url\" content=\"{}\">",
                build::escape_html_attr(community_url.trim())
            )
        };
        let mut body=format!("<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"mh-version\" content=\"{version}\"><meta name=\"mh-base\" content=\"{}\">{community_meta}{host}{metas}<title>{title}</title><script type=\"importmap\">{}</script>",self.base,serde_json::to_string(&*platform)?);
        if entry == Some("studio") {
            let light = user_preferences::read()["theme"] == "light";
            let (scheme, surround) = if light { ("light", "#e6e7e9") } else { ("dark", "#121315") };
            body.push_str(&format!(r#"<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{{background:{surround}}}</style><meta name="color-scheme" content="{scheme}">"#));
        }
        if let Some(state) = state.filter(|state| !(view || state["schema"]["projectType"] == "standard" && matches!(entry, Some("studio" | "export")))) {
            if let Some(entry_name) = entry {
                for path in state["hostStyles"][entry_name].as_array().into_iter().flatten() {
                    let path = path.as_str().unwrap_or("");
                    let href = if path.starts_with("prebuilt/") {
                        format!("{}/{path}", self.base)
                    } else {
                        format!(
                            "{}/build/{}/{path}",
                            self.base,
                            state["generation"].as_str().unwrap_or("")
                        )
                    };
                    body.push_str(&format!(
                        "<link data-mh-host-style=\"{entry_name}\" rel=\"stylesheet\" href=\"{href}\">"
                    ));
                }
            }
            for path in state["styles"].as_array().into_iter().flatten() {
                body.push_str(&format!(
                    "<link data-mh-style=\"{}\" rel=\"stylesheet\" href=\"{}/build/{}/{}\">",
                    state["generation"].as_str().unwrap_or(""),
                    self.base,
                    state["generation"].as_str().unwrap_or(""),
                    path.as_str().unwrap_or("")
                ));
            }
        }
        if entry == Some("execution") && state.is_some_and(|state| state["schema"]["projectType"] == "standard") {
            body.push_str("<style>html,body{width:100%;height:100%}</style>");
        }
        if entry == Some("frame") && state.is_some_and(|state| state["schema"]["projectType"] == "standard") {
            body.push_str("<style>html,body{width:100%;height:100%;margin:0;background:transparent;overflow:hidden}</style>");
        }
        body.push_str(if entry == Some("export") {
            "</head><body style=\"margin:0;background:#111827\"><div id=\"root\"></div>"
        } else if entry == Some("frame") {
            "</head><body style=\"margin:0;overflow:hidden\"><div id=\"root\"></div>"
        } else {
            "</head><body style=\"margin:0\"><div id=\"root\"></div>"
        });
        if let (Some(state), Some(entry)) = (state, entry) {
            body.push_str(&format!(
                "<script type=\"module\" src=\"{}/build/{}/{entry}.js\"></script>",
                self.base,
                state["generation"].as_str().context("Invalid generation")?
            ));
        }
        body.push_str("</body></html>");
        Ok(body)
    }

    async fn original_asset(&self, hash: &str, method: &axum::http::Method, headers: &axum::http::HeaderMap) -> Result<Response> {
        let original = assets::BrowserOriginal::file(self.open_original(hash).await?);
        Ok(original.response(method, headers))
    }

    fn is_publication_preview(&self) -> bool {
        #[cfg(feature = "auth")]
        return self.publication_preview.is_some();
        #[cfg(not(feature = "auth"))]
        return false;
    }
    pub async fn route(self: &Arc<Self>, path: &str, request: Request<Body>) -> Result<Response> {
        if matches!(path, "/api/telemetry" | "/api/telemetry/settings" | "/api/telemetry/notice") {
            return self.telemetry_route(path, request).await;
        }
        let observed = telemetry::RequestTelemetry::new(&request);
        let started = std::time::Instant::now();
        let result = self.route_request(path, request, &observed).await;
        if let Err(error) = &result { self.record_request_failure(path, &observed, error, started.elapsed().as_millis() as u64); }
        result
    }
    async fn telemetry_route(&self, path: &str, request: Request<Body>) -> Result<Response> {
        #[derive(serde::Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Enabled {
            enabled: bool,
            #[serde(default, rename = "initialChoice")]
            initial_choice: bool,
        }
        #[derive(serde::Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Notice { version: u32 }

        if path == "/api/telemetry/settings" && request.method() == "GET" {
            let settings = tokio::task::spawn_blocking(crate::telemetry::settings).await??;
            return Ok(Json(settings).into_response());
        }
        if request.method() != "POST" {
            return Ok(StatusCode::METHOD_NOT_ALLOWED.into_response());
        }
        let bytes = to_bytes(request.into_body(), 4096).await?;
        if path == "/api/telemetry/settings" {
            let input: Enabled = serde_json::from_slice(&bytes)?;
            ensure!(!input.initial_choice || self.tutorial_directory.is_some(), "Initial telemetry choice is available in the Studio tutorial");
            let settings = tokio::task::spawn_blocking(move || {
                if input.initial_choice {
                    crate::telemetry::choose_initial_preference(input.enabled)
                } else {
                    crate::telemetry::set_enabled(input.enabled)
                }
            }).await??;
            return Ok(Json(settings).into_response());
        }
        if path == "/api/telemetry/notice" {
            let input: Notice = serde_json::from_slice(&bytes)?;
            let settings = tokio::task::spawn_blocking(move || crate::telemetry::mark_notice_presented(input.version)).await??;
            return Ok(Json(settings).into_response());
        }
        let input: Value = serde_json::from_slice(&bytes)?;
        let root = self.root.clone();
        let session = self.id.clone();
        let result = tokio::task::spawn_blocking(move || crate::telemetry::record_ui(&root, &session, &input)).await?;
        match result {
            Ok(policy) => Ok(Json(json!({"ok":true,"policy":policy})).into_response()),
            Err(_) => Ok((StatusCode::SERVICE_UNAVAILABLE, Json(json!({"ok":false}))).into_response()),
        }
    }
    async fn route_request(self: &Arc<Self>, path: &str, request: Request<Body>, observed: &telemetry::RequestTelemetry) -> Result<Response> {
        use super::daemon::network::StudioAddress;
        let local_origin = self.url.strip_suffix(&self.base).context("Invalid local project address")?;
        let address = request.extensions().get::<StudioAddress>().cloned();
        let origin = address.as_ref().map_or(local_origin, |address| address.origin.as_str());
        if path == "/api/studio/welcome/acknowledge" && request.method() == "POST" {
            if self.tutorial_directory.is_none() { bail!("Welcome completion belongs to the managed tutorial"); }
            to_bytes(request.into_body(),4096).await?;
            let manager = self.manager.upgrade().context("Daemon is stopping")?;
            let mut result = manager.finish_tutorial(Some(&self.id)).await?;
            StudioAddress::receipt(&mut result, local_origin, origin);
            return Ok(Json(result).into_response());
        }
        if self.cancel.is_cancelled() {
            bail!("Session is closing");
        }
        if self.tutorial_directory.is_some() && matches!(path, "/api/agent-sync" | "/api/project/launch" | "/api/project/pick-path" | "/api/studio/publish/create" | "/api/studio/cloud/create") {
            bail!("Practice actions stay in the tutorial");
        }
        if self.is_publication_preview() && request.method() == "POST" &&
            !matches!(path, "/api/studio/attach" | "/api/studio/report" | "/api/clients/retain" | "/api/clients/release" |
                "/api/preview/prepare" | "/api/preview/ack" | "/api/studio/preferences") {
            bail!("This is a read-only publication preview");
        }
        if let Some(operation) = path.strip_prefix("/api/storage/") {
            ensure!(origin == local_origin && !self.is_publication_preview() && self.tutorial_directory.is_none(), "Storage is available only in local Studio");
            let action = match (request.method().as_str(), operation) {
                ("GET", "status") => "status",
                ("POST", "clean") => "clean",
                ("POST", "reveal") => "reveal",
                _ => bail!("Invalid storage request"),
            };
            let result = tokio::task::spawn_blocking(move || super::storage::command(action, false)).await??;
            return Ok(Json(result).into_response());
        }
        if let Some(operation) = path.strip_prefix("/api/software-update/") {
            let method = request.method().as_str();
            if !(method == "GET" && operation == "status" || method == "POST" && matches!(operation, "check" | "start" | "preferences" | "acknowledge")) { bail!("Invalid software update request"); }
            let input = if method == "POST" { serde_json::from_slice(&to_bytes(request.into_body(), 4096).await?)? } else { json!({}) };
            let manager = self.manager.upgrade().context("Project host is closing")?;
            return Ok(Json(manager.software_updates.handle(&manager, operation, input).await?).into_response());
        }
        if self.maintenance.load(Ordering::SeqCst) && request.method() == "POST"
            && !matches!(path, "/api/studio/report" | "/api/clients/retain" | "/api/clients/release" | "/api/preview/ack" | "/api/telemetry") {
            bail!("MotionHarness is preparing an update; finish the update before editing");
        }
        let renew = (request.method() == "POST" && !matches!(path, "/api/studio/report" | "/api/clients/retain" | "/api/clients/release" | "/api/preview/ack" | "/api/telemetry")) || path == "/";
        let _lease = self.activity.enter(renew)?;
        let method = request.method().as_str().to_owned();
        let telemetry_source = if request.headers().get("x-mh-source").is_some_and(|value| value == "cli") { "cli" } else { "studio" };
        let telemetry_parent = request.headers().get("x-mh-operation").and_then(|value| value.to_str().ok()).filter(|value| uuid::Uuid::parse_str(value).is_ok()).map(str::to_owned);
        let _request = self.jobs.token();
        if path.starts_with("/api/bridge/davinci/") {
            return self.bridge_route(path, request).await;
        }
        if path.starts_with("/api/exports/") || path.starts_with("/export/") {
            return self.export_route(path, request).await;
        }
        if matches!(method.as_str(), "GET" | "HEAD") {
            if let Some(id) = path.strip_prefix("/api/browser-original/") {
                let id = uuid::Uuid::parse_str(id)?;
                let original = self.browser_originals.lock().unwrap().get(&id).cloned()
                    .context("Original validation has ended")?;
                return Ok(original.response(request.method(), request.headers()));
            }
        }
        if method == "GET" {
            if path == "/api/project/download" {
                let _guard = self.mutation.lock().await;
                self.assert_writer().await?;
                let root = self.root.clone();
                let file =
                    tokio::task::spawn_blocking(move || super::archive::collect_file(&root)).await??;
                let length = file.metadata()?.len();
                let body = Body::from_stream(tokio_util::io::ReaderStream::new(tokio::fs::File::from_std(file)));
                let mut response = (
                    [
                        (header::CONTENT_TYPE, "application/octet-stream".to_owned()),
                        (header::CACHE_CONTROL, "no-store".to_owned()),
                        (header::CONTENT_LENGTH, length.to_string()),
                    ],
                    body,
                )
                    .into_response();
                response.headers_mut().insert(
                    header::CONTENT_DISPOSITION,
                    "attachment; filename=project.vmg".parse()?,
                );
                crate::telemetry::record_project(&self.root, &self.id, "project.packed", json!({"source":telemetry_source,"parent_operation_id":telemetry_parent}));
                return Ok(response);
            }
            if path == "/api/browser-assets" {
                return Ok(content(
                    "text/javascript",
                    tokio::fs::read(self.runtime.join("prebuilt/shared/browser-assets.mjs")).await?,
                ));
            }
            if path == "/api/image-tools" {
                return Ok(content(
                    "text/javascript",
                    tokio::fs::read(self.runtime.join("prebuilt/shared/image-tools.js")).await?,
                ));
            }
            if path == "/discover" {
                return Ok(content(
                    "text/html",
                    self.html(None, None, "").await?.into_bytes(),
                ));
            }
            if let Some(generation) = path.strip_prefix("/preview/frame/") {
                return self.preview_frame_page(generation, false).await;
            }
            if let Some(path) = path.strip_prefix("/prebuilt/") {
                return serve_file(&self.runtime.join("prebuilt"), path).await;
            }
            if let Some(path) = path.strip_prefix("/platform/") {
                if path == "audio-tools.js" {
                    return Ok(content(
                        "text/javascript",
                        tokio::fs::read(self.runtime.join("prebuilt/shared/audio-tools.js")).await?,
                    ));
                }
                return serve_file(&self.scratch.path().join("platform"), path).await;
            }
            if let Some(path) = path.strip_prefix("/build/") {
                let (generation, path) = path.split_once('/').context("Invalid build path")?;
                let directory = self
                    .builds
                    .read()
                    .await
                    .get(generation)
                    .cloned();
                let Some(directory) = directory else { return Ok((StatusCode::NOT_FOUND, Json(json!({"error":"Unknown build generation"}))).into_response()); };
                return serve_file(&directory, path).await;
            }
            if let Some(id) = path.strip_prefix("/execute/") {
                let state = self
                    .candidates
                    .read()
                    .await
                    .get(id)
                    .cloned()
                    .context("Candidate expired")?;
                return Ok(content(
                    "text/html",
                    self.html(
                        Some(&state),
                        Some("execution"),
                        &format!("<meta name=\"mh-candidate\" content=\"{id}\">"),
                    )
                    .await?
                    .into_bytes(),
                ));
            }
            if let Some(id) = path.strip_prefix("/api/candidates/") {
                return Ok(Json(
                    self.candidates
                        .read()
                        .await
                        .get(id)
                        .cloned()
                        .context("Candidate expired")?,
                )
                .into_response());
            }
            if path == "/" || path.is_empty() {
                let preview = url::form_urlencoded::parse(request.uri().query().unwrap_or("").as_bytes()).any(|(key, value)| key == "telemetry" && value == "preview");
                let mut welcome = String::new();
                if let Some(address) = &address {
                    welcome = format!("<meta name=\"mh-standard-preview-origin\" content=\"{}\">", address.preview_origin);
                }
                if !preview {
                    if let Some(manager) = self.manager.upgrade() {
                        welcome.push_str(&format!("<meta name=\"mh-studio-home\" content=\"{}\">", manager.home_url_at(origin)));
                        if cfg!(feature = "auth") {
                            welcome.push_str("<meta name=\"mh-hub\" content=\"enabled\">");
                            #[cfg(feature = "auth")]
                            if let Ok(Some(site)) = crate::hub::configured_site() {
                                let escaped = site.as_str().replace('&', "&amp;").replace('"', "&quot;");
                                welcome.push_str(&format!("<meta name=\"mh-hub-site\" content=\"{escaped}\">"));
                            }
                        }
                    }
                    if self.is_publication_preview() {
                        welcome.push_str("<meta name=\"mh-studio-publication-preview\" content=\"true\">");
                    }
                    if self.tutorial_directory.is_some() {
                        welcome.push_str("<meta name=\"mh-studio-welcome\" content=\"pending\"><meta name=\"mh-studio-tutorial\" content=\"demo\">");
                    }
                }
                let _guard = self.mutation.lock().await;
                let state = self.state().await?;
                let client = uuid::Uuid::new_v4();
                self.build_clients.lock().await.insert(client.to_string(), (super::studio::now(), HashSet::from([domain::string(&state["generation"])?.to_owned()])));
                if preview {
                    self.studios.lock().await.register_capture(&client.to_string(), super::studio::now())?;
                } else {
                    self.studios.lock().await.register(&client.to_string(), super::studio::now())?;
                }
                if !preview && !self.ephemeral.load(Ordering::SeqCst) && crate::telemetry::endpoint().is_some() {
                    self.studio_visitors.lock().await.insert(client.to_string());
                    crate::telemetry::record_project(&self.root, &self.id, "studio.connected", json!({"source":"studio","client_id":client.to_string()}));
                }
                return Ok(content(
                    "text/html",
                    self.html(
                        Some(&state),
                        Some("studio"),
                        &format!("<meta name=\"mh-client\" content=\"{client}\">{welcome}"),
                    )
                    .await?
                    .into_bytes(),
                ));
            }
            if path == "/api/state" {
                let query = url::form_urlencoded::parse(request.uri().query().unwrap_or("").as_bytes()).into_owned().collect::<HashMap<_,_>>();
                if let Some(client) = query.get("client").filter(|id| !id.is_empty() && id.len() <= 80 && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')) {
                    let studios = self.studios.lock().await;
                    if studios.accepts_build_lease(client, query.get("attachmentId").map(String::as_str)) {
                        let builds = self.builds.read().await;
                        let generations = ["host","view","shown"].into_iter().filter_map(|key|query.get(key)).filter(|generation|builds.contains_key(*generation)).cloned().collect();
                        self.build_clients.lock().await.insert(client.clone(), (super::studio::now(), generations));
                    }
                }
                self.retire_builds().await?;
                return Ok(Json(self.state().await?).into_response());
            }
            if path == "/api/marker-context" {
                let active = self.active.read().await;
                let document = &active.as_ref().context("Composition is preparing; retry reading markers")?.state["document"];
                return Ok(Json(crate::marker_context::snapshot(&self.root, document)?).into_response());
            }
            if path == "/api/agent-sync" {
                if self.tutorial_directory.is_some() { bail!("Agent context is isolated from tutorial practice"); }
                let status = tokio::task::spawn_blocking(crate::agent_hooks::status).await??;
                return Ok(Json(status).into_response());
            }
            if matches!(path, "/api/capabilities" | "/api/describe") {
                let mut state = self.state().await?;
                state["hasRecoveryWork"] =
                    json!(self.root.join(".mh/restore-backup.json").is_file());
                let result = if path.ends_with("/capabilities") {
                    super::capabilities::catalog(Some(&state))?
                } else {
                    let query =
                        url::form_urlencoded::parse(request.uri().query().unwrap_or("").as_bytes())
                            .into_owned()
                            .collect::<HashMap<_, _>>();
                    let mut target = json!({});
                    for key in ["instanceId", "parameter", "batchType"] {
                        if let Some(value) = query.get(key) {
                            target[key] = json!(value);
                        }
                    }
                    super::capabilities::describe(
                        query.get("action").context("Action required")?,
                        Some(&state),
                        &target,
                    )?
                };
                return Ok(Json(result).into_response());
            }
            if path == "/api/studio/sessions" {
                return Ok(Json(
                    json!({"sessions":self.studios.lock().await.list(super::studio::now())?}),
                )
                .into_response());
            }
            if matches!(path, "/api/assets/catalog" | "/api/assets/info") {
                let query =
                    url::form_urlencoded::parse(request.uri().query().unwrap_or("").as_bytes())
                        .into_owned()
                        .collect::<HashMap<_, _>>();
                if path.ends_with("/catalog") {
                    let state = self.state().await?;
                    let filters = query
                        .get("filters")
                        .map(|value| serde_json::from_str::<Value>(value))
                        .transpose()?
                        .unwrap_or(json!({}));
                    let usages = domain::library::usages(
                        &state["document"],
                        &state["schema"],
                        state["sourceAssets"].as_array().unwrap(),
                    )?;
                    return Ok(Json(json!({"items":super::assets::catalog(&state["assets"],&usages,&state["document"]["assetLibrary"],&filters)?,"revision":state["document"]["revision"]})).into_response());
                }
                if query.get("metadata").is_some_and(|value| value == "true") {
                    return Ok(Json(self.assets.lock().await.info(query.get("hash").context("Asset hash required")?)?).into_response());
                }
                return Ok(Json(
                    self.inspect_stored_original(
                        query.get("hash").context("Asset hash required")?,
                        query.get("thumbnail").is_some_and(|value| value == "true"),
                        query.get("thumbnailFit").is_some_and(|value| value == "source"),
                    )
                    .await?,
                )
                .into_response());
            }
            if path == "/api/assets/device" {
                let mut items = super::device_assets::list().await?;
                for item in items.as_array_mut().unwrap() {
                    item["pinned"] = json!(true);
                    item["references"] = json!([]);
                    item["editableReferences"] = json!(0);
                    item["sourceReferences"] = json!(0);
                }
                return Ok(Json(json!({"items":items})).into_response());
            }
            if path == "/api/assets/device/info" {
                let query =
                    url::form_urlencoded::parse(request.uri().query().unwrap_or("").as_bytes())
                        .into_owned()
                        .collect::<HashMap<_, _>>();
                let (_, bytes) = super::device_assets::original(
                    query.get("hash").context("Asset hash required")?.clone(),
                )
                .await?;
                return Ok(Json(
                    self.inspect_original(
                        Bytes::from(bytes),
                        query.get("thumbnail").is_some_and(|value| value == "true"),
                        query.get("thumbnailFit").is_some_and(|value| value == "source"),
                    )
                    .await?,
                )
                .into_response());
            }
        }
        if matches!(method.as_str(), "GET" | "HEAD") {
            if let Some(hash) = path.strip_prefix("/api/assets/") {
                return self.original_asset(hash, request.method(), request.headers()).await;
            }
        }
        if method == "POST" {
            let json_limit = if matches!(path, "/api/markers" | "/api/batch") { 96 } else { 32 } * 1024 * 1024;
            let mut attachments = Vec::new();
            let (mut input, upload) = if assets::is_multipart(&request) && path == "/api/markers" {
                let (input, files) = assets::read_upload(request, self.scratch.path(), &self.cancel,
                    domain::markers::MAX_ATTACHMENTS + 1, json_limit).await?;
                let (input, originals) = self.jobs.spawn_blocking(move || marker_attachments::resolve(input, files)).await??;
                attachments = originals;
                (input, None)
            } else if assets::UPLOAD_ROUTES.contains(&path) && assets::is_multipart(&request) {
                let (input, file) = assets::read_original_upload(request, self.scratch.path(), &self.cancel).await?;
                (input, Some(file))
            } else {
                let bytes = tokio::select! {
                    result=to_bytes(request.into_body(),json_limit)=>result?,
                    _=self.cancel.cancelled()=>bail!("Session is closing"),
                };
                (serde_json::from_slice(&bytes)?, None)
            };
            domain::normalize_numbers(&mut input);
            if input.get("handoff").is_some() && (path != "/api/markers" || input["operation"] != "complete")
                || path == "/api/batch" && input["operations"].as_array().is_some_and(|items| items.iter().any(|item| item.get("handoff").is_some())) {
                bail!("Publish a Pro handoff using standalone marker complete");
            }
            let pro_handoff = if path == "/api/markers" && input["operation"] == "complete" && input.get("handoff").is_some() {
                match self.prepare_pro_handoff(&input).await {
                    Ok(handoff) => Some(handoff),
                    Err(error) => { let mut fields=observed.fields();fields["error_code"]=json!(crate::telemetry::error_code(&error));crate::telemetry::record_project(&self.root,&self.id,"pro.handoff_failed",fields);return Err(error); }
                }
            } else { None };
            if path == "/api/agent-sync" {
                let status = tokio::task::spawn_blocking(move || crate::agent_hooks::update(&input)).await??;
                return Ok(Json(status).into_response());
            }
            #[cfg(feature = "auth")]
            if path == "/api/studio/publish/create" {
                let manager = self.manager.upgrade().context("Daemon is stopping")?;
                let root = self.root.clone();
                let _guard = self.mutation.lock().await;
                let result = tokio::task::spawn_blocking(move || crate::publish::create(&root, true)).await??;
                return Ok(Json(json!({"homeUrl":format!("{}?tab=publish&draft={}",manager.home_url_at(origin),result["id"].as_str().unwrap())})).into_response());
            }
            #[cfg(feature = "auth")]
            if path == "/api/studio/cloud/create" {
                let manager = self.manager.upgrade().context("Daemon is stopping")?;
                let root = self.root.clone();
                let _guard = self.mutation.lock().await;
                let result = tokio::task::spawn_blocking(move || crate::publish::create(&root, false)).await??;
                return Ok(Json(json!({"homeUrl":format!("{}?tab=cloud&draft={}",manager.home_url_at(origin),result["id"].as_str().unwrap())})).into_response());
            }
            if path == "/api/project/launch" {
                let manager = self.manager.upgrade().context("Daemon is stopping")?;
                let mut result = tokio::select! { result=manager.launch(input)=>result?, _=self.cancel.cancelled()=>bail!("Session is closing") };
                StudioAddress::receipt(&mut result, local_origin, origin);
                return Ok(Json(result).into_response());
            }
            if path == "/api/project/pick-path" {
                return Ok(Json(super::file_picker::pick(input, &self.cancel).await?).into_response());
            }
            if path == "/api/project/pack" {
                let _guard = self.mutation.lock().await;
                self.assert_writer().await?;
                let root = self.root.clone();
                let destination = PathBuf::from(domain::string(&input["output"])?);
                let result = tokio::task::spawn_blocking(move || super::archive::save(&root, &destination)).await??;
                crate::telemetry::record_project(&self.root, &self.id, "project.packed", json!({"source":telemetry_source,"parent_operation_id":telemetry_parent}));
                return Ok(Json(result).into_response());
            }
            if path.starts_with("/api/checkpoints/") {
                let operation = path.strip_prefix("/api/checkpoints/").unwrap();
                let result = self.history_request(operation, &input).await?;
                if let Some(name) = match operation { "create" => Some("checkpoint.created"), "restore" => Some("checkpoint.restored"), _ => None } {
                    crate::telemetry::record_project(&self.root, &self.id, name, json!({"source":telemetry_source,"parent_operation_id":telemetry_parent}));
                }
                return Ok(Json(result).into_response());
            }
            if path == "/api/assets/device/favorite" {
                let hash = domain::string(&input["assetId"])?;
                let (reference, bytes) = {
                    let assets = self.assets.lock().await;
                    let entries = assets.list();
                    let reference = entries
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|entry| entry["reference"]["$asset"] == hash)
                        .context("Unknown original")?["reference"]
                        .clone();
                    let (bytes, _) = assets.read(&reference)?;
                    (reference, bytes)
                };
                let bytes = Bytes::from(bytes);
                self.validate_original(bytes.clone()).await?;
                let active = self
                    .active
                    .read()
                    .await
                    .clone()
                    .context("Composition is preparing")?;
                let saved = &active.state["document"]["assetLibrary"][hash];
                let item = super::device_assets::put(
                    bytes,
                    domain::string(&reference["name"])?.into(),
                    saved.get("label").cloned(),
                    saved.get("tags").cloned().unwrap_or(json!([])),
                )
                .await?;
                return Ok(Json(json!({"item":item})).into_response());
            }
            if matches!(
                path,
                "/api/assets/device/update" | "/api/assets/device/remove"
            ) {
                let hash = domain::string(&input["assetId"])?.to_owned();
                if path.ends_with("/remove") {
                    super::device_assets::remove(hash).await?;
                } else {
                    super::device_assets::update(hash, input).await?;
                }
                return Ok(Json(json!({"updated":true})).into_response());
            }
            if path == "/api/preview/prepare" {
                self.prepare_preview().await?;
                return Ok(Json(self.state().await?).into_response());
            }
            if path == "/api/preview/capture" {
                return Ok(Json(self.capture_preview(&input).await?).into_response());
            }
            if path == "/api/migrate" {
                self.migrate(&input).await?;
                return Ok(Json(self.state().await?).into_response());
            }
            if path == "/api/studio/attach" {
                return Ok(Json(self.studios.lock().await.attach(&input, super::studio::now())?).into_response());
            }
            if path == "/api/clients/release" {
                if let Some(id) = input["clientId"].as_str() {
                    let mut studios = self.studios.lock().await;
                    if studios.release_request(&input)? {
                        self.activity.touch();
                        self.build_clients.lock().await.remove(id);
                        if self.studio_visitors.lock().await.remove(id) {
                            crate::telemetry::record_project(&self.root, &self.id, "studio.disconnected", json!({"source":"studio","client_id":id}));
                        }
                    }
                }
                self.retire_builds().await?;
                return Ok(Json(json!({"released":true})).into_response());
            }
            if path == "/api/studio/report" || path == "/api/studio/control" {
                if path.ends_with("/control") {
                    return Ok(Json(self.control_studio(&input).await?).into_response());
                }
                let restoring = self
                    .history_operation
                    .lock()
                    .unwrap()
                    .as_ref()
                    .is_some_and(|operation| operation["kind"] == "restore");
                let active_guard = self.active.read().await;
                let active = active_guard.as_ref().context("Composition is preparing")?;
                let guard = |command: &Value, view: &Value| -> Result<()> {
                    if command["operation"]["type"] == "playback" && command["operation"]["operation"]["type"] == "pause" {
                        super::studio::WorkVersion::view(view).check(command, "Work changed before Studio pause")?;
                        if input["ack"]["id"] == command["id"] && (view["playback"]["playing"] == true || view["playback"]["starting"] == true) {
                            bail!("Studio has not paused playback");
                        }
                        return Ok(());
                    }
                    if restoring {
                        bail!("Checkpoint restore is in progress");
                    }
                    let version = super::studio::WorkVersion::project(&active.state);
                    if super::studio::WorkVersion::view(view) != version {
                        bail!("Studio has not loaded current work; wait and inspect again");
                    }
                    if super::studio::needs_current_source(&command["operation"])
                        && active.state["sourceRevision"].as_u64() != Some(self.source_epoch.load(Ordering::SeqCst)) {
                        bail!("Source changed while controlling Studio; current work is preparing");
                    }
                    version.check(command, "Work changed; inspect before controlling Studio")
                };
                return Ok(Json(self.studios.lock().await.report(
                        &input,
                        super::studio::now(),
                        guard,
                    )?)
                    .into_response());
            }
            if path == "/api/studio/audio-layout" {
                return Ok(Json(self.store_audio_layout(&input).await?).into_response());
            }
            if path == "/api/studio/preferences" {
                if let Some(value) = input.get("markerAgentDecides") {
                    let enabled = value.as_bool().context("Specify whether the Agent should decide marker retention")?;
                    if user_preferences::touches(&input) {
                        bail!("Save the local marker policy separately from project preferences");
                    }
                    crate::marker_policy::set(enabled)?;
                    return Ok(Json(json!({"markerAgentDecides":enabled})).into_response());
                }
                if !user_preferences::touches(&input) {
                    bail!("Specify a Studio preference to update");
                }
                return Ok(Json(user_preferences::update(&input)?).into_response());
            }
            if path == "/api/preview/ack" {
                let _guard = self.mutation.lock().await;
                self.assert_writer().await?;
                let mut active = self.active.write().await;
                let active = active.as_mut().context("Composition is preparing")?;
                if input["buildId"] != active.state["buildId"]
                    || input["generation"] != active.state["generation"]
                    || input["revision"] != active.state["document"]["revision"]
                {
                    bail!("Preview version changed");
                }
                domain::number(&input["time"])?;
                if active.state["displayed"]["buildId"] != input["buildId"]
                    || active.state["displayed"]["revision"] != input["revision"]
                {
                    self.saved(self.recovery.save_validated(
                        &active.snapshot,
                        &active.state["schema"],
                        &active.state["document"],
                    ))?;
                }
                active.state["displayed"] = json!({"buildId":input["buildId"],"revision":input["revision"],"time":input["time"]});
                return Ok(Json(json!({"accepted":true})).into_response());
            }
            if let Some(operation) = path.strip_prefix("/api/") {
                let _guard = self.mutation.lock().await;
                self.assert_writer().await?;
                let active = self
                    .active
                    .read()
                    .await
                    .clone()
                    .context("Composition is preparing")?;
                if (matches!(operation, "batch" | "history/seek") || input.get("expectedBuildId").is_some())
                    && input["expectedBuildId"] != active.state["buildId"]
                {
                    bail!("Source changed; inspect before editing");
                }
                if operation != "document/reload"
                    && recovery::document_hash(&self.root)?.as_deref()
                        != Some(&active.document_hash)
                {
                    bail!("Document changed outside this session; reload explicitly before saving");
                }
                if input["expectedRevision"] != active.state["document"]["revision"] {
                    bail!("Document changed; inspect the latest values before editing");
                }
                let completes_pro = |request: &Value| request["operation"] == "complete" && request["completions"].as_array().is_some_and(|items| items.iter().any(|item| {
                    item["id"].as_str().is_some_and(|id| domain::markers::is_pro_edit(&active.state["document"]["timeMarkers"][id]))
                }));
                if operation == "markers" && completes_pro(&input) && pro_handoff.is_none()
                    || operation == "batch" && input["operations"].as_array().is_some_and(|items| items.iter().any(|item| item["type"] == "markers" && completes_pro(item))) {
                    bail!("Complete Pro requests with standalone marker complete and handoff.project / handoff.instanceIds so Studio can open the result");
                }
                let uploaded_attachments = attachments.len();
                let agent_decides = crate::marker_policy::for_edit(operation, &input)?;
                let mut history = self.undo.lock().await.clone();
                let mut baseline_hash = active.document_hash.clone();
                let mut imported = None;
                let authored =
                    matches!(operation, "component/action" | "component/control" | "bake");
                let _bake_progress =
                    (operation == "bake").then(|| edits::BakeProgress(&self.bake_operation));
                let mut keyframe_occurrences = Vec::new();
                let next = if operation == "document/reload" {
                    if input["expectedBuildId"] != active.state["buildId"] {
                        bail!("Work changed before document reload");
                    }
                    let bytes = fs::read(self.root.join("document.json"))?;
                    let hash = files::hash(&bytes);
                    if input["fileHash"] != hash {
                        bail!("External document changed again; inspect before reloading");
                    }
                    let mut document: Value = serde_json::from_slice(&bytes)?;
                    domain::normalize_numbers(&mut document);
                    domain::document::validate(&document, &active.state["schema"])?;
                    document["revision"] = json!(
                        (domain::number(&active.state["document"]["revision"])? + 1.0) as u64
                    );
                    baseline_hash = hash;
                    history.clear();
                    document
                } else if operation == "history/seek" {
                    let id = input["id"].as_str().filter(|id| !id.is_empty()).context("History entry ID is required")?;
                    history.seek(id, &active.state["document"], &active.state["schema"])?
                } else if matches!(operation, "undo" | "redo") {
                    if input["expectedRevision"] != active.state["document"]["revision"]
                        || input["expectedBuildId"] != active.state["buildId"]
                    {
                        bail!("Work changed; inspect before undo/redo");
                    }
                    let prepared = history.prepare(
                        operation,
                        &active.state["document"],
                        &active.state["schema"],
                    )?;
                    let document = prepared.document.clone();
                    history.commit(prepared)?;
                    document
                } else {
                    let next = if authored {
                        self.authored_edit(&active, operation, &input).await?
                    } else if matches!(
                        operation,
                        "assets/import"
                            | "assets/replace"
                            | "assets/library-replace"
                            | "assets/device/use"
                    ) {
                        let (next, reference) = self.asset_edit(&active, operation, &input, upload).await?;
                        imported = reference;
                        next
                    } else {
                        domain::commands::apply_with_marker_policy(
                            &active.state["document"],
                            &active.state["schema"],
                            operation,
                            &input,
                            &mut keyframe_occurrences,
                            agent_decides,
                        )?
                    };
                    if uploaded_attachments == 0 {
                        self.save_marker_attachments(operation, &input).await?;
                    } else {
                        self.store_originals(attachments).await?;
                    }
                    let marker_completion = input["origin"] != "studio" && (
                        operation == "markers" && input["operation"] == "complete"
                        || operation == "batch" && input["operations"].as_array().is_some_and(|items| items.iter().any(|item| item["type"] == "markers" && item["operation"] == "complete"))
                    );
                    if marker_completion {
                        history.record_marker_completion(&active.state["document"], &next, &active.state["schema"])?;
                    } else {
                        history.record(
                        &active.state["document"],
                        &next,
                        &active.state["schema"],
                        operation != "bake" && input["origin"] == "studio",
                        )?;
                    }
                    next
                };
                {
                    let assets = self.assets.lock().await;
                    for reference in domain::library::retained(
                        &next,
                        &active.state["schema"],
                        active.state["sourceAssets"].as_array().unwrap(),
                    )? {
                        assets.verify(&reference)?;
                    }
                    domain::library::validate_removal(&active.state["document"], &next, active.state["sourceAssets"].as_array().unwrap())?;
                }
                if self.wants_h264_check()? && next.get("instances").is_some() && next["instances"] != active.state["document"]["instances"] {
                    self.ensure_video_references(&domain::library::runtime_references(&next, &active.state["schema"], active.state["sourceAssets"].as_array().unwrap())?).await?;
                }
                self.assert_writer().await?;
                if authored
                    && (Snapshot::read(&self.root)?.hash != active.snapshot.hash
                        || active.state["sourceRevision"].as_u64()
                            != Some(self.source_epoch.load(Ordering::SeqCst)))
                {
                    bail!(
                        "Source or parameters changed during {}; candidate discarded",
                        if operation == "bake" {
                            "baking"
                        } else {
                            "component edit"
                        }
                    );
                }
                #[cfg(feature = "auth")]
                let report_preparation = {
                    let completes = (operation == "markers" && input["operation"] == "complete")
                        || (operation == "batch" && input["operations"].as_array().is_some_and(|items| items.iter().any(|item| item["type"] == "markers" && item["operation"] == "complete")));
                    let previous_markers = completes.then(|| active.state["document"]["timeMarkers"].clone());
                    async move {
                        if let Some(markers) = previous_markers {
                            let work = self.root.clone();
                            tokio::task::spawn_blocking(move || crate::publish::record_preparation_completion(&work, &markers)).await??;
                        }
                        Ok::<_, anyhow::Error>(())
                    }
                };
                if next["revision"] == active.state["document"]["revision"] {
                    return Ok(Json(self.state().await?).into_response());
                }
                if domain::standard::is_standard(&next) && next["audio"] != active.state["document"]["audio"] {
                    self.commit_standard_audio_edit(&active, next, history).await?;
                    #[cfg(feature = "auth")]
                    report_preparation.await?;
                    self.record_committed_edit(operation, &input, &active.state["document"], &active.state["document"], observed, false, uploaded_attachments);
                    return Ok(Json(self.state().await?).into_response());
                }
                let retimed = operation == "keyframes/selection" && input["operation"] == "scale"
                    || operation == "batch" && input["operations"].as_array().is_some_and(|items| items.iter().any(|op| op["type"] == "keyframes/selection" && op["operation"] == "scale"));
                let retiming = retimed.then(|| domain::selection::retiming_summary(
                    &active.state["document"], &next, &active.state["schema"],
                )).transpose()?;
                let handoff_committed = pro_handoff.is_some();
                let hash = self.saved(self.recovery.commit_with_handoff(
                    &active.snapshot,
                    &active.state["schema"],
                    &next,
                    Some(&baseline_hash),
                    false,
                    pro_handoff,
                ))?;
                self.record_committed_edit(operation, &input, &active.state["document"], &next, observed, handoff_committed, uploaded_attachments);
                let mut active = active;
                active.state["document"] = next;
                active.document_hash = hash;
                *self.undo.lock().await = history;
                *self.active.write().await = Some(active);
                #[cfg(feature = "auth")]
                report_preparation.await?;
                if operation == "bake" {
                    *self.bake_operation.lock().unwrap() = None;
                }
                self.retry_latest().await;
                let mut state = self.state().await?;
                if let Some(reference) = imported {
                    state["imported"] = reference;
                }
                if let Some(retiming) = retiming { state["retiming"] = retiming; }
                state["keyframeOccurrences"] = json!(keyframe_occurrences);
                return Ok(Json(state).into_response());
            }
        }
        Ok((StatusCode::NOT_FOUND, Json(json!({"error":"Not found"}))).into_response())
    }
    pub(super) async fn rename_project(&self, title: &str) -> Result<()> {
        let _lease = self.activity.enter(true)?;
        let _guard = self.mutation.lock().await;
        self.assert_writer().await?;
        let active = self
            .active
            .read()
            .await
            .clone()
            .context("Composition is preparing")?;
        if recovery::document_hash(&self.root)?.as_deref() != Some(&active.document_hash) {
            bail!("Document changed outside this session; reload explicitly before renaming");
        }
        let next = domain::commands::apply(
            &active.state["document"],
            &active.state["schema"],
            "rename",
            &json!({
                "title": title,
                "expectedRevision": active.state["document"]["revision"],
            }),
        )?;
        if next["revision"] == active.state["document"]["revision"] {
            return Ok(());
        }
        let mut history = self.undo.lock().await.clone();
        history.record(&active.state["document"], &next, &active.state["schema"], false)?;
        let hash = self.saved(self.recovery.commit_with_handoff(
            &active.snapshot,
            &active.state["schema"],
            &next,
            Some(&active.document_hash),
            false,
            None,
        ))?;
        let mut active = active;
        active.state["document"] = next;
        active.document_hash = hash;
        *self.undo.lock().await = history;
        if let Some(base) = self.studio_base.lock().unwrap().as_mut() {
            *base = super::project_entries::entry_path(
                &self.root,
                base.rsplit('/').next().unwrap_or(""),
                active.state["document"]["title"].as_str(),
            );
        }
        *self.active.write().await = Some(active);
        Ok(())
    }
}
fn content(mime: &str, bytes: Vec<u8>) -> Response {
    (
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "no-store"),
        ],
        bytes,
    )
        .into_response()
}
async fn serve_file(directory: &Path, path: &str) -> Result<Response> {
    let encoded = path.as_bytes();
    let mut index = 0;
    while index < encoded.len() {
        if encoded[index] == b'%' {
            if index + 2 >= encoded.len()
                || !encoded[index + 1].is_ascii_hexdigit()
                || !encoded[index + 2].is_ascii_hexdigit()
            {
                bail!("Invalid encoded resource path");
            }
            index += 3;
        } else {
            index += 1;
        }
    }
    let path = percent_encoding::percent_decode_str(path)
        .decode_utf8()
        .context("Invalid resource path encoding")?;
    workspace::relative_path(&path)?;
    let root = fs::canonicalize(directory)?;
    let file = fs::canonicalize(root.join(path.as_ref()))?;
    if !file.starts_with(&root) {
        bail!("Invalid resource path");
    }
    let mime = mh_frame_runtime::server::mime_type_for(&file, &[]);
    Ok(content(mime, tokio::fs::read(file).await?))
}

#[cfg(test)]
mod resource_tests {
    use super::*;
    fn isolated_settings() -> Result<tempfile::TempDir> {
        let settings = tempfile::tempdir()?;
        user_preferences::TEST_DIRECTORY.with(|cell| *cell.borrow_mut() = Some(settings.path().join("mh")));
        Ok(settings)
    }
    #[test]
    fn studio_preferences_use_defaults_for_missing_fields() -> Result<()> {
        let _settings = isolated_settings()?;
        assert_eq!(
            ui_preferences(),
            json!({"theme":"dark","previewPerformanceNoticeDismissed":false,"locale":null,"shortcuts":{}})
        );
        Ok(())
    }
    #[tokio::test]
    async fn studio_preferences_follow_the_person_and_ignore_project_files() -> Result<()> {
        let settings = isolated_settings()?;
        let project = tempfile::tempdir()?;
        let root = fs::canonicalize(project.path())?;
        fs::create_dir_all(root.join(".mh"))?;
        let legacy = r#"{"version":1,"theme":"light","markerDefaultOnResolve":"keep"}"#;
        fs::write(root.join(".mh/studio-preferences.json"), legacy)?;
        let session = Arc::new(Session::new(
            root.clone(), root.clone(), "http://127.0.0.1:1", std::sync::Weak::new(),
        )?);
        assert_eq!(user_preferences::read()["theme"], "dark");
        for input in [
            json!({"previewPerformanceNoticeDismissed":true}),
            json!({"theme":"light"}),
            json!({"locale":"en"}),
            json!({"shortcuts":{"playback":"Shift+Space"}}),
        ] {
            let request = Request::post("/api/studio/preferences").body(Body::from(input.to_string()))?;
            session.route("/api/studio/preferences", request).await?;
        }
        let expected = json!({"theme":"light","previewPerformanceNoticeDismissed":true,"locale":"en","shortcuts":{"playback":"Shift+Space"}});
        assert_eq!(ui_preferences(), expected);
        assert_eq!(fs::read_to_string(root.join(".mh/studio-preferences.json"))?, legacy);
        let user = files::json(&settings.path().join("mh").join(user_preferences::RECORD))?;
        for input in [
            json!({"markerDefaultOnResolve":"keep"}),
            json!({"previewPerformanceNoticeDismissed":"false"}),
            json!({"theme":"blue","locale":"en"}),
            json!({"locale":"fr"}),
            json!({"shortcuts":{"playback":7}}),
            json!({"markerAgentDecides":true,"previewPerformanceNoticeDismissed":false}),
        ] {
            let invalid = Request::post("/api/studio/preferences").body(Body::from(input.to_string()))?;
            assert!(session.route("/api/studio/preferences", invalid).await.is_err());
            assert_eq!(files::json(&settings.path().join("mh").join(user_preferences::RECORD))?, user);
        }
        let reset = Request::post("/api/studio/preferences").body(Body::from(json!({"locale":null,"shortcuts":{}}).to_string()))?;
        session.route("/api/studio/preferences", reset).await?;
        assert_eq!(ui_preferences()["locale"], Value::Null);
        assert_eq!(ui_preferences()["shortcuts"], json!({}));
        Ok(())
    }
    #[tokio::test]
    async fn projects_share_the_studio_theme() -> Result<()> {
        let _settings = isolated_settings()?;
        let (first, second) = (tempfile::tempdir()?, tempfile::tempdir()?);
        let (first, second) = (fs::canonicalize(first.path())?, fs::canonicalize(second.path())?);
        let a = Arc::new(Session::new(first.clone(), first.clone(), "http://127.0.0.1:1", std::sync::Weak::new())?);
        let b = Arc::new(Session::new(second.clone(), second.clone(), "http://127.0.0.1:1", std::sync::Weak::new())?);
        let request = Request::post("/api/studio/preferences").body(Body::from(json!({"theme":"light"}).to_string()))?;
        a.route("/api/studio/preferences", request).await?;
        let state = Request::get("/api/state").body(Body::empty())?;
        let _ = b.route("/api/state", state).await;
        assert_eq!(ui_preferences()["theme"], "light");
        assert!(!second.join(".mh/studio-preferences.json").exists());
        Ok(())
    }
    #[tokio::test]
    async fn resource_leases_protect_files_until_release_or_expiry() -> Result<()> {
        let project = tempfile::tempdir()?;
        let root = fs::canonicalize(project.path())?;
        let session = Session::new(root.clone(), root, "http://127.0.0.1:1", std::sync::Weak::new())?;
        let held = session.scratch.path().join("held");
        let expired = session.scratch.path().join("expired");
        for directory in [&held, &expired] { fs::create_dir(directory)?; fs::write(directory.join("discovery.js"), "export default 1")?; }
        session.builds.write().await.extend([("held".into(),held.clone()),("expired".into(),expired.clone())]);
        session.build_clients.lock().await.extend([
            ("open-tab".into(),(super::super::studio::now(),HashSet::from(["held".into()]))),
            ("expired-tab".into(),(0,HashSet::from(["expired".into()]))),
        ]);
        session.retire_builds().await?;
        assert!(held.join("discovery.js").is_file());
        assert!(!expired.exists());
        session.build_clients.lock().await.remove("open-tab");
        session.retire_builds().await?;
        assert!(!held.exists());
        assert!(session.builds.read().await.is_empty());
        Ok(())
    }
    #[tokio::test]
    async fn encoded_resource_names_are_decoded_without_allowing_escape() -> Result<()> {
        let directory = tempfile::tempdir()?;
        fs::write(directory.path().join("空间 a.js"), b"export default 1;")?;
        let response = serve_file(directory.path(), "%E7%A9%BA%E9%97%B4%20a.js").await?;
        assert_eq!(
            to_bytes(response.into_body(), 1024).await?.as_ref(),
            b"export default 1;"
        );
        assert!(serve_file(directory.path(), "%2e%2e/escape").await.is_err());
        assert!(serve_file(directory.path(), "bad%ZZ").await.is_err());
        Ok(())
    }
}
