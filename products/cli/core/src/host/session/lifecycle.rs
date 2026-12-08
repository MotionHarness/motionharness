use super::*;
use std::{sync::Mutex as SyncMutex, time::Instant};

pub(super) const SESSION_IDLE: Duration = super::super::studio::SESSION_RETENTION;
pub(super) const BACKGROUND_SESSION_IDLE: Duration = Duration::from_secs(5 * 60);
pub(super) const DAEMON_IDLE: Duration = Duration::from_secs(10 * 60);

pub(super) struct Activity {
    state: SyncMutex<ActivityState>,
}
struct ActivityState {
    last: Instant,
    requests: usize,
    closing: bool,
}
pub(super) struct Lease<'a> {
    activity: &'a Activity,
    renew: bool,
}
impl Default for Activity {
    fn default() -> Self {
        Self {
            state: SyncMutex::new(ActivityState {
                last: Instant::now(),
                requests: 0,
                closing: false,
            }),
        }
    }
}
impl Activity {
    pub(super) fn enter(&self, renew: bool) -> Result<Lease<'_>> {
        let mut state = self.state.lock().unwrap();
        if state.closing {
            bail!("Session is closing; retry the project command");
        }
        state.requests += 1;
        if renew {
            state.last = Instant::now();
        }
        Ok(Lease {
            activity: self,
            renew,
        })
    }
    pub(super) fn touch(&self) {
        self.state.lock().unwrap().last = Instant::now();
    }
    fn claim(&self, idle: Option<Duration>, now: Instant) -> bool {
        let mut state = self.state.lock().unwrap();
        if state.closing
            || state.requests != 0
            || idle.is_some_and(|timeout| now.duration_since(state.last) < timeout)
        {
            return false;
        }
        state.closing = true;
        true
    }
    fn remaining(&self) -> u64 {
        SESSION_IDLE
            .saturating_sub(self.state.lock().unwrap().last.elapsed())
            .as_secs()
    }
}
impl Drop for Lease<'_> {
    fn drop(&mut self) {
        let mut state = self.activity.state.lock().unwrap();
        state.requests -= 1;
        if self.renew {
            state.last = Instant::now();
        }
    }
}

impl Session {
    pub(super) fn saved<T>(&self, result: Result<T>) -> Result<T> {
        *self.save_error.lock().unwrap() = result.as_ref().err().map(|error| {
            format!("Save failed: {error:#}. Retry the operation before closing this project.")
        });
        result
    }
    pub(super) async fn lifecycle_status(&self) -> Value {
        let studios = self.studios.lock().await;
        let now = super::super::studio::now();
        let remaining = self.activity.remaining().max(studios.remaining(now).map_or(0, |remaining| remaining.as_secs()));
        json!({"idleTimeoutSeconds":SESSION_IDLE.as_secs(),"idleRemainingSeconds":if studios.connected(now) { None } else { Some(remaining) },"studioRetained":studios.retained(now),"saveError":self.save_error.lock().unwrap().clone()})
    }
    async fn browser_failed(&self) -> bool {
        self.ready.borrow().as_ref().is_some_and(Result::is_ok)
            && !self.cancel.is_cancelled()
            && self.chrome.lock().await.as_ref().is_some_and(|chrome| !chrome.connected())
    }
    pub(super) async fn claim_close(&self, idle: Option<Duration>) -> Result<()> {
        let _mutation = self
            .mutation
            .try_lock()
            .context("Project is busy; wait for the current operation")?;
        if self.ready.borrow().as_ref().is_none()
            || self.building.load(Ordering::SeqCst) > 0
            || self.exporting.load(Ordering::SeqCst)
            || self.exports.lock().await.locked()
            || self.history_operation.lock().unwrap().is_some()
            || self.bake_operation.lock().unwrap().is_some()
        {
            self.activity.touch();
            bail!("Project is busy; wait or cancel the running operation before closing");
        }
        if let Some(error) = self.save_error.lock().unwrap().as_ref() {
            bail!("{error}");
        }
        if idle.is_some() && {
            let (studios, now) = (self.studios.lock().await, super::super::studio::now());
            studios.retained(now) || studios.awaiting_browser(now)
        } {
            bail!("Studio page is open or waiting to reconnect");
        }
        if !self.activity.claim(idle, Instant::now()) {
            bail!("Project is active; retry after the current operation finishes");
        }
        Ok(())
    }
}

impl Manager {
    pub async fn is_empty_for_update(&self) -> bool {
        self.sessions.lock().await.is_empty() && self.operations.is_empty() && !self.stopping.load(Ordering::SeqCst)
    }
    async fn transition_view(session: &Session, id: &str, phase: &str) -> Result<Value> {
        let (client, command, completion) = session.studios.lock().await.control(
            &json!({"clientId":id,"operation":{"type":"project-transition","phase":phase}}),
            super::super::studio::now(), |_, _| Ok(()),
        )?;
        tokio::select! {
            result = completion => result.context("Studio preparation interrupted")?.map_err(anyhow::Error::msg),
            _ = tokio::time::sleep(Duration::from_secs(10)) => {
                session.studios.lock().await.timeout(&client, &command);
                bail!("A Studio tab did not finish saving; activate the tab and retry")
            },
        }
    }
    pub async fn prepare_software_update_views(&self) -> Result<Value> {
        let sessions = self.sessions.lock().await.values().cloned().collect::<Vec<_>>();
        let mut projects = Vec::new();
        for session in sessions {
            let clients = session.studios.lock().await.update_clients(super::super::studio::now())?;
            let mut prepared = Vec::new();
            for id in &clients {
                let ready = Self::transition_view(&session, id, "prepare").await?;
                prepared.push(json!({"id":id,"state":ready["state"]}));
            }
            if session.studios.lock().await.update_clients(super::super::studio::now())? != clients { bail!("Studio tabs changed during update preparation; retry"); }
            session.maintenance.store(true, Ordering::SeqCst);
            projects.push(json!({"directory":session.root,"url":session.url,"views":prepared}));
        }
        Ok(json!(projects))
    }
    pub async fn resume_software_update(&self) {
        let sessions = self.sessions.lock().await.values().cloned().collect::<Vec<_>>();
        for session in sessions {
            session.maintenance.store(false, Ordering::SeqCst);
            session.studios.lock().await.resume_software_update();
        }
    }
    pub async fn commit_software_update(&self) -> Result<()> {
        let sessions = self.sessions.lock().await;
        if !self.operations.is_empty() { bail!("Finish the running operation before updating"); }
        if sessions.values().any(|session| !session.maintenance.load(Ordering::SeqCst)) { bail!("A project opened during update preparation; retry the update"); }
        let mut claimed: Vec<Arc<Session>> = Vec::new();
        for session in sessions.values() {
            if let Err(error) = session.claim_close(None).await {
                for previous in claimed { previous.activity.state.lock().unwrap().closing = false; }
                return Err(error);
            }
            claimed.push(session.clone());
        }
        self.stopping.store(true, Ordering::SeqCst);
        Ok(())
    }
    pub async fn prepare_update(&self) -> Result<()> {
        let sessions=self.sessions.lock().await;
        if !sessions.is_empty() || !self.operations.is_empty() {
            bail!("Close active MotionHarness sessions and finish exports before updating");
        }
        self.stopping.store(true, Ordering::SeqCst);
        Ok(())
    }
    #[cfg(test)]
    pub async fn reap_idle(&self) -> bool {
        self.reap_idle_with_keep_alive(false).await
    }
    pub async fn reap_idle_with_keep_alive(&self, keep_alive: bool) -> bool {
        self.reap_idle_with_options(SESSION_IDLE, DAEMON_IDLE, keep_alive).await
    }
    #[cfg(test)]
    async fn reap_idle_with(&self, session_timeout: Duration, daemon_timeout: Duration) -> bool {
        self.reap_idle_with_options(session_timeout, daemon_timeout, false).await
    }
    async fn reap_idle_with_options(&self, session_timeout: Duration, daemon_timeout: Duration, keep_alive: bool) -> bool {
        let sessions = self
            .sessions
            .lock()
            .await
            .values()
            .cloned()
            .collect::<Vec<_>>();
        for session in sessions {
            session.release_preview_page(false).await;
            let failed = session.browser_failed().await;
            let retained = session.studios.lock().await.retained(super::super::studio::now());
            let timeout = if retained { session_timeout } else { BACKGROUND_SESSION_IDLE.min(session_timeout) };
            if failed || session.claim_close(Some(timeout)).await.is_ok() {
                if failed { session.activity.state.lock().unwrap().closing = true; }
                session.close().await;
                let mut sessions = self.sessions.lock().await;
                if sessions
                    .get(&session.root)
                    .is_some_and(|current| Arc::ptr_eq(current, &session))
                {
                    sessions.remove(&session.root);
                }
                *self.empty_since.lock().unwrap() = Instant::now();
            }
        }
        #[cfg(feature="auth")]
        let has_live_publication = {
            let previews=self.home.verifications.lock().await.values().cloned().collect::<Vec<_>>();
            for preview in previews {
                preview.release_preview_page(false).await;
                if preview.claim_close(Some(session_timeout)).await.is_ok() {
                    self.home.verifications.lock().await.remove(&preview.token);
                    preview.close().await;
                }
            }
            !self.home.verifications.lock().await.is_empty()
        };
        #[cfg(not(feature="auth"))]
        let has_live_publication = false;
        let expired = {
            let mut active = self.home.tutorial.lock().await;
            if let Some(demo) = active.as_ref() {
                if !demo.cancel.is_cancelled() && demo.claim_close(Some(session_timeout)).await.is_ok() { active.take() } else { None }
            } else { None }
        };
        if let Some(demo) = expired {
            demo.close().await;
            self.home.touch();
        }
        let sessions = self.sessions.lock().await;
        if !sessions.is_empty() || has_live_publication || self.home.has_recent_page() || self.home.tutorial.lock().await.is_some() || !self.operations.is_empty() || self.entries.lock().await.has_pages()
            || !self.histories.lock().await.is_empty() {
            *self.empty_since.lock().unwrap() = Instant::now();
            return false;
        }
        if keep_alive || self.empty_since.lock().unwrap().elapsed() < daemon_timeout {
            return false;
        }
        self.stopping.store(true, Ordering::SeqCst);
        true
    }
    pub(super) async fn close_idle_safe(&self, id: &str, keep_studio: bool) -> Result<Value> {
        let session = self
            .sessions
            .lock()
            .await
            .values()
            .find(|session| session.id == id)
            .cloned()
            .context("Unknown session")?;
        session.claim_close(keep_studio.then_some(Duration::ZERO)).await?;
        session.close().await;
        let mut sessions = self.sessions.lock().await;
        if sessions
            .get(&session.root)
            .is_some_and(|current| Arc::ptr_eq(current, &session))
        {
            sessions.remove(&session.root);
        }
        if sessions.is_empty() {
            *self.empty_since.lock().unwrap() = Instant::now();
        }
        Ok(json!({"closed":true,"sessionId":id,"directory":session.root}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn software_update_claim_is_all_or_nothing_and_preserves_failed_saves() -> Result<()> {
        let base = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../.tmp/software-update-tests");
        fs::create_dir_all(&base)?;
        let directory = tempfile::tempdir_in(base)?;
        let manager = Arc::new(Manager::new(directory.path().to_owned(), "http://127.0.0.1:1".into()));
        assert!(manager.is_empty_for_update().await);
        let mut sessions = Vec::new();
        for name in ["first", "second"] {
            let root = directory.path().join(name); fs::create_dir(&root)?;
            let session = Arc::new(Session::new(root.clone(), root.clone(), "http://127.0.0.1:1", Arc::downgrade(&manager))?);
            session.ready.send_replace(Some(Ok(())));
            session.maintenance.store(true, Ordering::SeqCst);
            manager.sessions.lock().await.insert(root, session.clone());
            sessions.push(session);
        }
        assert!(!manager.is_empty_for_update().await);
        let _ = sessions[1].saved::<()>(Err(anyhow::anyhow!("disk full")));
        assert!(manager.commit_software_update().await.unwrap_err().to_string().contains("disk full"));
        assert!(!manager.stopping.load(Ordering::SeqCst));
        for session in &sessions { assert!(session.activity.enter(false).is_ok()); }
        sessions[1].saved(Ok(()))?;
        let lease = sessions[0].activity.enter(true)?;
        assert!(manager.commit_software_update().await.is_err());
        for session in &sessions { assert!(session.activity.enter(false).is_ok()); }
        drop(lease);
        manager.commit_software_update().await?;
        assert!(manager.stopping.load(Ordering::SeqCst));
        assert!(sessions.iter().all(|session| session.activity.enter(false).is_err()));
        manager.shutdown().await;
        Ok(())
    }
    #[test]
    fn polling_does_not_renew_and_requests_prevent_reaping() {
        let activity = Activity::default();
        let old = Instant::now() - SESSION_IDLE - Duration::from_secs(1);
        activity.state.lock().unwrap().last = old;
        let lease = activity.enter(false).unwrap();
        assert!(!activity.claim(Some(SESSION_IDLE), Instant::now()));
        drop(lease);
        assert_eq!(activity.state.lock().unwrap().last, old);
        assert!(activity.claim(Some(SESSION_IDLE), Instant::now()));
        assert!(activity.enter(true).is_err());
    }
    #[test]
    fn work_gets_a_full_idle_period_after_completion() {
        let activity = Activity::default();
        let lease = activity.enter(true).unwrap();
        activity.state.lock().unwrap().last = Instant::now() - SESSION_IDLE;
        drop(lease);
        assert!(!activity.claim(Some(SESSION_IDLE), Instant::now()));
        assert!(activity.claim(None, Instant::now()));
    }
    #[tokio::test]
    async fn background_close_keeps_sessions_with_a_studio_page_or_pending_launch() -> Result<()> {
        let manager = Arc::new(Manager::new(PathBuf::new(), "http://127.0.0.1:1".into()));
        let mut sessions = Vec::new();
        let mut directories = Vec::new();
        for _ in 0..3 {
            let directory = tempfile::tempdir()?;
            let root = fs::canonicalize(directory.path())?;
            let session = Arc::new(Session::new(root.clone(), root.clone(), "http://127.0.0.1:1", Arc::downgrade(&manager))?);
            session.ready.send_replace(Some(Ok(())));
            manager.sessions.lock().await.insert(root, session.clone());
            sessions.push(session);
            directories.push(directory);
        }
        let [unused, loading, viewed] = &sessions[..] else { unreachable!() };
        let now = super::super::super::studio::now();
        loading.studios.lock().await.request_browser(now)?;
        viewed.studios.lock().await.register("closed-tab", now)?;
        viewed.studios.lock().await.release("closed-tab");
        manager.close(&unused.id, true).await?;
        assert!(manager.close(&loading.id, true).await.is_err(), "a launched page has not connected yet");
        assert!(manager.close(&viewed.id, true).await.is_err(), "a closed tab keeps its reconnect grace");
        manager.close(&viewed.id, false).await?;
        assert_eq!(manager.list().await["sessions"].as_array().unwrap().len(), 1);
        Ok(())
    }
    #[tokio::test]
    async fn empty_daemon_waits_ten_minutes_and_prevents_reopening() {
        let manager = Manager::new(PathBuf::new(), String::new());
        *manager.empty_since.lock().unwrap() = Instant::now() - Duration::from_secs(599);
        assert!(!manager.reap_idle().await);
        *manager.empty_since.lock().unwrap() = Instant::now() - Duration::from_secs(601);
        assert!(manager.reap_idle().await);
        assert!(manager.stopping.load(Ordering::SeqCst));
    }
    #[tokio::test]
    async fn recovery_pages_retain_the_daemon_without_a_project_session() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let manager = Manager::new(PathBuf::new(), String::new());
        let path = manager.entries.lock().await.register(directory.path())?;
        let token = path.rsplit('/').next().unwrap();
        manager.entries.lock().await.retain_page(token, "first-tab")?;
        manager.entries.lock().await.retain_page(token, "second-tab")?;
        manager.entries.lock().await.release_page(token, "first-tab");
        *manager.empty_since.lock().unwrap() = Instant::now() - DAEMON_IDLE;
        assert!(!manager.reap_idle().await);
        assert!(manager.sessions.lock().await.is_empty());
        manager.entries.lock().await.release_page(token, "second-tab");
        *manager.empty_since.lock().unwrap() = Instant::now() - DAEMON_IDLE;
        assert!(manager.reap_idle().await);
        Ok(())
    }
    #[cfg(feature="auth")]
    #[tokio::test]
    async fn open_publication_preview_retains_the_daemon_after_home_has_expired() -> Result<()> {
        let scratch=tempfile::tempdir()?;
        let path=fs::canonicalize(scratch.path())?;
        let manager=Arc::new(Manager::new(path.clone(),"http://127.0.0.1:1".into()));
        let preview=Arc::new(Session::new(path.clone(),path,"http://127.0.0.1:1",Arc::downgrade(&manager))?);
        preview.ready.send_replace(Some(Ok(())));
        let attachment=json!({"clientId":"preview-tab","attachmentId":uuid::Uuid::new_v4().to_string(),"attachmentEpoch":1});
        preview.studios.lock().await.attach(&attachment,super::super::super::studio::now())?;
        manager.home.verifications.lock().await.insert(preview.token.clone(),preview.clone());
        let budget=Duration::from_millis(1);
        let expire=|| Instant::now()-Duration::from_millis(10);
        *manager.empty_since.lock().unwrap()=expire();
        preview.activity.state.lock().unwrap().last=expire();
        assert!(!manager.reap_idle_with(budget,budget).await);
        assert!(manager.sessions.lock().await.is_empty());
        assert!(manager.get_token(&preview.token).await.is_some());
        *preview.studios.lock().await=super::super::super::studio::Studios::default();
        *manager.empty_since.lock().unwrap()=expire();
        assert!(manager.reap_idle_with(budget,budget).await);
        assert!(preview.cancel.is_cancelled());
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires installed Chrome; run explicitly for lifecycle verification"]
    async fn chrome_retires_with_its_session_on_idle_or_browser_failure() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let root = fs::canonicalize(directory.path())?;
        let manager = Arc::new(Manager::new(root.clone(), "http://127.0.0.1:1".into()));
        let entry = manager.entries.lock().await.register(&root)?;
        manager.entries.lock().await.retain_page(entry.rsplit('/').next().unwrap(), "sleeping-tab")?;
        let session = Arc::new(Session::new(root.clone(), root.clone(), "http://127.0.0.1:1", Arc::downgrade(&manager))?);
        session.ready.send_replace(Some(Ok(())));
        *session.chrome.lock().await = Some(Chrome::launch(session.scratch.path(), &session.cancel).await?);
        let attachment = json!({"clientId":"sleeping-tab","attachmentId":uuid::Uuid::new_v4().to_string(),"attachmentEpoch":1});
        session.studios.lock().await.attach(&attachment, super::super::super::studio::now())?;
        session.activity.state.lock().unwrap().last = Instant::now() - SESSION_IDLE - Duration::from_secs(1);
        manager.sessions.lock().await.insert(root.clone(), session.clone());
        assert!(!manager.reap_idle().await);
        assert!(session.chrome.lock().await.as_ref().unwrap().connected());
        assert!(Arc::ptr_eq(manager.sessions.lock().await.get(&root).unwrap(), &session));
        let page = session.page(Some((100, 100))).await?;
        assert_eq!(browser::evaluate(&page, "1 + 1".into(), &session.cancel, Duration::from_secs(5)).await?, json!(2));
        page.close().await?;
        *session.studios.lock().await = super::super::super::studio::Studios::default();
        session.studios.lock().await.attach(&attachment, 0)?;
        assert!(!manager.reap_idle().await);
        assert!(manager.sessions.lock().await.is_empty());
        assert!(session.chrome.lock().await.is_none());
        assert!(session.cancel.is_cancelled());
        assert!(session.page(None).await.is_err());

        let broken = Arc::new(Session::new(root.clone(), root.clone(), "http://127.0.0.1:1", Arc::downgrade(&manager))?);
        *broken.chrome.lock().await = Some(Chrome::launch(broken.scratch.path(), &broken.cancel).await?);
        broken.ready.send_replace(Some(Ok(())));
        broken.studios.lock().await.attach(&attachment, super::super::super::studio::now())?;
        manager.sessions.lock().await.insert(root, broken.clone());
        let _ = broken.chrome.lock().await.as_mut().unwrap().browser.close().await;
        tokio::time::timeout(Duration::from_secs(5), async {
            while broken.chrome.lock().await.as_ref().unwrap().connected() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }).await?;
        assert!(!manager.reap_idle().await);
        assert!(manager.sessions.lock().await.is_empty());
        assert!(broken.chrome.lock().await.is_none());
        assert!(broken.cancel.is_cancelled());
        Ok(())
    }
    #[tokio::test]
    async fn update_blocks_new_sessions_after_claiming_an_idle_daemon() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let manager = Arc::new(Manager::new(PathBuf::new(), String::new()));
        manager.prepare_update().await?;
        assert!(manager
            .open(directory.path())
            .await
            .unwrap_err()
            .to_string()
            .contains("Daemon is stopping"));
        Ok(())
    }
    #[tokio::test]
    async fn session_reaping_preserves_connections_work_and_failed_saves() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let root = fs::canonicalize(directory.path())?;
        let manager = Arc::new(Manager::new(root.clone(), "http://127.0.0.1:1".into()));
        let session = Arc::new(Session::new(
            root.clone(),
            root.clone(),
            "http://127.0.0.1:1",
            Arc::downgrade(&manager),
        )?);
        session.ready.send_replace(Some(Ok(())));
        files::atomic_json(&root.join(".mh/session.json"), &session.descriptor())?;
        manager
            .sessions
            .lock()
            .await
            .insert(root.clone(), session.clone());
        let expire = || {
            session.activity.state.lock().unwrap().last =
                Instant::now() - SESSION_IDLE - Duration::from_secs(1);
        };
        session
            .studios
            .lock()
            .await
            .register("tab", super::super::super::studio::now())?;
        expire();
        assert!(!manager.reap_idle().await);
        assert_eq!(
            manager.list().await["sessions"].as_array().unwrap().len(),
            1
        );
        let attachment = json!({"clientId":"sleeping-tab","attachmentId":uuid::Uuid::new_v4().to_string(),"attachmentEpoch":1});
        *session.studios.lock().await = super::super::super::studio::Studios::default();
        session.studios.lock().await.attach(&attachment, super::super::super::studio::now() - 60_000)?;
        session.studios.lock().await.release("tab");
        expire();
        assert!(!session.studios.lock().await.connected(super::super::super::studio::now()));
        assert!(!manager.reap_idle().await);
        assert!(Arc::ptr_eq(manager.sessions.lock().await.get(&root).unwrap(), &session));
        assert!(session.lifecycle_status().await["idleRemainingSeconds"].as_u64().unwrap() > 1700);
        session.studios.lock().await.release_request(&attachment)?;
        *session.studios.lock().await = super::super::super::studio::Studios::default();
        for kind in ["build", "export", "save", "request"] {
            expire();
            let lease = if kind == "request" {
                Some(session.activity.enter(false)?)
            } else {
                None
            };
            if kind == "build" {
                session.building.store(1, Ordering::SeqCst);
            }
            if kind == "export" {
                session.exporting.store(true, Ordering::SeqCst);
            }
            if kind == "save" {
                let _ = session.saved::<()>(Err(anyhow::anyhow!("disk full")));
            }
            assert!(manager.close(&session.id, false).await.is_err(), "{kind}");
            assert!(!manager.reap_idle().await);
            assert_eq!(
                manager.list().await["sessions"].as_array().unwrap().len(),
                1,
                "{kind}"
            );
            drop(lease);
            session.building.store(0, Ordering::SeqCst);
            session.exporting.store(false, Ordering::SeqCst);
            session.saved(Ok(()))?;
        }
        expire();
        assert!(!manager.reap_idle().await);
        assert!(manager.list().await["sessions"]
            .as_array()
            .unwrap()
            .is_empty());
        assert!(!root.join(".mh/session.json").exists());
        assert!(ProjectWriter::acquire(&root).is_ok());
        assert!(!manager.stopping.load(Ordering::SeqCst));
        Ok(())
    }
    #[tokio::test]
    async fn keep_alive_reaps_idle_sessions_without_stopping_daemon() -> Result<()> {
        let base = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/keep-alive-tests");
        fs::create_dir_all(&base)?;
        let directory = tempfile::tempdir_in(base)?;
        let root = directory.path().join("project");
        fs::create_dir(&root)?;
        let manager = Arc::new(Manager::new(directory.path().to_owned(), "http://127.0.0.1:1".into()));
        let session = Arc::new(Session::new(root.clone(), root.clone(), "http://127.0.0.1:1", Arc::downgrade(&manager))?);
        session.ready.send_replace(Some(Ok(())));
        manager.sessions.lock().await.insert(root.clone(), session);
        *manager.empty_since.lock().unwrap() = Instant::now() - DAEMON_IDLE - Duration::from_secs(1);
        assert!(!manager.reap_idle_with_options(Duration::ZERO, Duration::ZERO, true).await);
        assert!(manager.sessions.lock().await.is_empty());
        assert!(!manager.stopping.load(Ordering::SeqCst));
        assert!(!manager.reap_idle_with_options(Duration::ZERO, Duration::ZERO, true).await);
        assert!(!manager.stopping.load(Ordering::SeqCst));
        assert!(manager.reap_idle_with_options(Duration::ZERO, Duration::ZERO, false).await);
        assert!(manager.stopping.load(Ordering::SeqCst));
        Ok(())
    }
}
