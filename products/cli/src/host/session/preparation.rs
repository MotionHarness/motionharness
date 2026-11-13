use super::*;

#[derive(Debug)]
pub(super) struct PreparationError {
    pub kind: &'static str,
    message: String,
}
impl std::fmt::Display for PreparationError {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str(&self.message)
    }
}
impl std::error::Error for PreparationError {}
fn failure(kind: &'static str, message: impl Into<String>) -> anyhow::Error {
    PreparationError { kind, message: message.into() }.into()
}

async fn await_preparation(
    work: tokio::task::JoinHandle<Result<Value>>,
    cancel: &CancellationToken,
    deadline: tokio::time::Instant,
) -> Result<Value> {
    // Dropping a JoinHandle only stops waiting. The tracked task retains its
    // runtime candidate/page until their ordinary async cleanup has completed.
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(failure("cancelled", "Workspace preparation cancelled; session is closing")),
        _ = tokio::time::sleep_until(deadline) => Err(failure("timeout", "Workspace preparation timed out; stop changing source files and retry")),
        result = work => result.context("Workspace preparation task failed")?,
    }
}

impl Session {
    /// Prepare disk inputs before selecting a version for preview or export.
    /// Activation owns the mutation lock; callers must not hold it here.
    pub(super) async fn prepare_current(self: &Arc<Self>) -> Result<Value> {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(120);
        let session = self.clone();
        let work = self.jobs.spawn(async move { session.prepare_current_inner(deadline).await });
        await_preparation(work, &self.cancel, deadline).await
    }

    fn check_preparation(&self, deadline: tokio::time::Instant) -> Result<()> {
        if self.cancel.is_cancelled() {
            return Err(failure("cancelled", "Workspace preparation cancelled; session is closing"));
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(failure("timeout", "Workspace preparation timed out; stop changing source files and retry"));
        }
        Ok(())
    }

    async fn prepare_current_inner(&self, deadline: tokio::time::Instant) -> Result<Value> {
        loop {
            self.check_preparation(deadline)?;
            let restoring = self.history_operation.lock().unwrap().is_some();
            if restoring {
                // History holds this lock until restoration has completed.
                drop(self.mutation.lock().await);
                continue;
            }
            let state = self.state().await?;
            if state.get("documentConflict").is_some() {
                return Err(failure("data_conflict", "Project data changed outside this session; use mh project reload before retrying"));
            }
            let snapshot = match self.active.read().await.as_ref() {
                Some(active) if active.snapshot.matches_workspace(&self.root)? => active.snapshot.clone(),
                _ => Snapshot::read(&self.root)?,
            };
            match self.refresh_source().await {
                Err(_) if !snapshot.matches_workspace(&self.root)? => {},
                Err(error) => {
                    if self.pending.lock().await.is_some() {
                        return Err(failure("migration_required", format!("Source-contract migration required: {error:#}. Inspect mh project migrate --help and resolve the saved fields before retrying")));
                    }
                    return Err(failure("source_error", format!("Current source is not runnable: {error:#}")));
                }
                Ok(()) => {
                    self.check_preparation(deadline)?;
                    let active = self.active.read().await.clone().context("Composition is preparing")?;
                    if active.snapshot.matches_workspace(&self.root)?
                        && active.state["sourceRevision"].as_u64() == Some(self.source_epoch.load(Ordering::SeqCst))
                        && active.state["recovered"] == false
                    {
                        let state = self.state().await?;
                        if state.get("documentConflict").is_some() {
                            return Err(failure("data_conflict", "Project data changed outside this session; use mh project reload before retrying"));
                        }
                        if state["sourceCurrent"] == true && state["generation"] == active.state["generation"] {
                            return Ok(state);
                        }
                    }
                }
            }
            // A source change invalidated this completed preparation. Prepare
            // that revision directly; never guess readiness with a timer.
            tokio::task::yield_now().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Exercise the actual candidate and Chrome page cleanup, with a controlled
    // runtime promise instead of waiting for the production 120-second limit.
    #[tokio::test]
    #[ignore = "requires installed Chrome; run explicitly for preparation cleanup verification"]
    async fn stopped_waiting_preserves_runtime_cleanup_and_drains_tracked_jobs() -> Result<()> {
        let temporary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/preparation-tests");
        fs::create_dir_all(&temporary)?;
        let project = tempfile::tempdir_in(temporary)?;
        let root = fs::canonicalize(project.path())?;
        let requested = Arc::new(tokio::sync::Notify::new());
        let notify = requested.clone();
        let app = axum::Router::new().fallback(move |uri: axum::http::Uri| {
            let notify = notify.clone();
            async move {
                if uri.path().contains("/execute/") { notify.notify_one(); }
                axum::response::Html("<script>globalThis.__mhMount = new Promise(resolve => setTimeout(() => resolve({done:true}), 400));</script>")
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let origin = format!("http://{}", listener.local_addr()?);
        let server = tokio::spawn(async move { axum::serve(listener, app).await });
        let session = Arc::new(Session::new(root.clone(), root, &origin, std::sync::Weak::new())?);
        *session.chrome.lock().await = Some(Chrome::launch(session.scratch.path(), &session.cancel).await?);
        let initial_pages = session.chrome.lock().await.as_ref().unwrap().browser.pages().await?.len();
        let result: Result<()> = async {
            for cancelled in [false, true] {
                let worker = session.clone();
                let work = session.jobs.spawn(async move {
                    worker.execute_runtime(
                        &json!({"generation":"test", "styles":[], "buildId":"test", "schema":{}, "sourceAssets":[]}),
                        &json!({"settings":{"width":64,"height":48,"duration":1,"fps":4}}),
                        RuntimeOperation::TrialRender,
                    ).await
                });
                tokio::time::timeout(Duration::from_secs(10), requested.notified()).await?;
                assert!(!session.candidates.read().await.is_empty());
                let caller = CancellationToken::new();
                if cancelled { caller.cancel(); }
                let error = await_preparation(work, &caller, tokio::time::Instant::now()).await.unwrap_err();
                assert_eq!(error.downcast_ref::<PreparationError>().unwrap().kind, if cancelled {"cancelled"} else {"timeout"});
                session.jobs.close();
                tokio::time::timeout(Duration::from_secs(5), session.jobs.wait()).await?;
                assert!(session.candidates.read().await.is_empty());
                tokio::time::timeout(Duration::from_secs(5), async {
                    loop {
                        if session.chrome.lock().await.as_ref().unwrap().browser.pages().await?.len() == initial_pages { break; }
                        tokio::task::yield_now().await;
                    }
                    Ok::<(), anyhow::Error>(())
                }).await??;
                assert!(session.jobs.is_empty());
                assert!(!session.exports.lock().await.locked());
            }
            Ok(())
        }.await;
        if let Some(chrome) = session.chrome.lock().await.take() { chrome.close().await?; }
        server.abort();
        result
    }
}
