use super::*;
use super::super::studio::WorkVersion;

impl Session {
    /// Source preparation and view admission precede the existing bounded
    /// execution/ack window. Waiting never holds the document mutation lock.
    pub(super) async fn control_studio(self: &Arc<Self>, input: &Value) -> Result<Value> {
        if !input.is_object() || !input["operation"].is_object() { bail!("Invalid Studio operation"); }
        let client = self.studios.lock().await.selected_client(input, super::super::studio::now())?;
        // Pause is cancellation of the addressed view, even if new source is
        // invalid or still preparing. Explicit work preconditions still apply.
        if input["operation"]["type"] == "playback" && input["operation"]["operation"]["type"] == "pause" {
            let mut request=input.clone();request["clientId"]=json!(client);
            let pending=self.studios.lock().await.control(&request,super::super::studio::now(),|command,view|{
                WorkVersion::view(view).check(command, "Work changed before Studio pause")
            })?;
            return self.await_studio_control(pending).await;
        }
        let needs_source=super::super::studio::needs_current_source(&input["operation"]);
        let prepared = if needs_source { self.prepare_current().await? } else { self.state().await? };
        let version = WorkVersion::project(&prepared);
        version.check(input, "Work changed; inspect before controlling Studio")?;
        let mut request = input.clone();
        request["clientId"] = json!(client);
        version.pin(&mut request);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        let (client, command, completion) = loop {
            if self.cancel.is_cancelled() { bail!("Session is closing"); }
            // Keep the current active identity stable through admission. The
            // report path checks it again when an acknowledgement arrives.
            let active_guard = self.active.read().await;
            let active = active_guard.as_ref().context("Composition is preparing")?;
            if WorkVersion::project(&active.state) != version
                || needs_source && active.state["sourceRevision"].as_u64() != Some(self.source_epoch.load(Ordering::SeqCst)) {
                bail!("Work changed while Studio was preparing; inspect current work before retrying");
            }
            let mut studios = self.studios.lock().await;
            studios.selected_client(&request, super::super::studio::now())?;
            if studios.ready_for_work(&client, &prepared)? {
                break studios.control(&request, super::super::studio::now(), |_, _| Ok(()))?;
            }
            if tokio::time::Instant::now() >= deadline {
                let details = studios.diagnostics(&client, super::super::studio::now());
                bail!("Studio has not loaded current work within 10 seconds; activate its tab or inspect its preview error. Expected build {} generation {}. Details: {details}", prepared["buildId"], prepared["generation"]);
            }
            drop(studios);
            drop(active_guard);
            tokio::select! {
                _ = self.cancel.cancelled() => bail!("Session is closing"),
                _ = tokio::time::sleep(Duration::from_millis(50)) => {},
            }
        };
        self.await_studio_control((client,command,completion)).await
    }
    async fn await_studio_control(&self, (client,command,completion):(String,String,super::super::studio::Completion)) -> Result<Value> {
        tokio::select! {
            result = completion => result.context("Studio command interrupted")?.map_err(anyhow::Error::msg),
            _ = self.cancel.cancelled() => Err(anyhow::anyhow!("Session is closing")),
            _ = tokio::time::sleep(Duration::from_secs(10)) => {
                let error = self.studios.lock().await.timeout(&client, &command);
                Err(anyhow::anyhow!(error))
            },
        }
    }
}
