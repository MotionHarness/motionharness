use super::*;
use base64::Engine;

impl Manager {
    pub(in crate::host) async fn publish_route(
        self: &Arc<Self>,
        action: &str,
        mut input: Value,
    ) -> Result<Value> {
        if let Some(revision) = input["revision"]
            .as_str()
            .and_then(|v| v.parse::<u64>().ok())
        {
            input["revision"] = json!(revision);
        }
        let action = action.trim_start_matches("publish/").to_owned();
        match action.as_str() {
            "process" | "restore" => {
                let initial = input.clone();
                let receipt = self
                    .operations
                    .spawn_blocking(move || crate::publish::begin_processing(&initial))
                    .await??;
                let task = receipt["task"]["id"]
                    .as_str()
                    .context("Task identity missing")?
                    .to_owned();
                let cancel = self.cancel.child_token();
                self.home
                    .publish_tasks
                    .lock()
                    .await
                    .insert(task.clone(), cancel.clone());
                let manager = self.clone();
                self.operations.spawn(async move {
                    let result = crate::publish::processing(&action, &input, &task, &cancel).await;
                    if let Err(error) = result {
                        crate::publish::record_task_failure(
                            &input,
                            &task,
                            &error,
                            cancel.is_cancelled(),
                        );
                    }
                    manager.home.publish_tasks.lock().await.remove(&task);
                });
                Ok(receipt)
            }
            "cancel" => {
                let task = input["taskId"]
                    .as_str()
                    .context("Task identity required")?
                    .to_owned();
                let receipt = self
                    .operations
                    .spawn_blocking(move || crate::publish::simple("cancel", &input))
                    .await??;
                if let Some(cancel) = self.home.publish_tasks.lock().await.get(&task) {
                    cancel.cancel();
                }
                Ok(receipt)
            }
            "preview" => {
                let manager = self.clone();
                self.operations
                    .spawn(async move { manager.verify_publication(input).await })
                    .await?
            }
            _ => {
                let draft_id = input["id"].as_str().map(str::to_owned);
                let mut result = self
                    .operations
                    .spawn_blocking(move || crate::publish::simple(&action, &input))
                    .await??;
                if let Some(id) = draft_id.filter(|_| result["verification"].is_object()) {
                    result["evidenceUrl"] = json!(format!("{}publish/image/{id}", self.home_url()));
                }
                Ok(result)
            }
        }
    }

    async fn verify_publication(self: &Arc<Self>, input: Value) -> Result<Value> {
        let request = input.clone();
        let verification =
            tokio::task::spawn_blocking(move || crate::publish::begin_verification(&request))
                .await??;
        let mut opened = Session::new(
            verification.reopened.clone(),
            self.runtime.clone(),
            &self.origin,
            Arc::downgrade(self),
        )?;
        opened.ephemeral.store(true, Ordering::SeqCst);
        opened.publication_preview = Some(verification.scratch.clone());
        let session = Arc::new(opened);
        self.home
            .verifications
            .lock()
            .await
            .insert(session.token.clone(), session.clone());
        let capture = async {
            session.initialize().await?;
            session.ready.send_replace(Some(Ok(())));
            let config = session.state().await?;
            let duration = domain::number(&config["document"]["settings"]["duration"])?;
            let request = json!({"times":[duration*0.15,duration*0.5,duration*0.85],"contactSheet":true,"columns":3});
            let response = session.capture_preview(&request).await?;
            if response["complete"] != true {
                bail!(
                    "Reopened publication preview failed: {}",
                    response["error"].as_str().unwrap_or("No rendered frames")
                );
            }
            base64::engine::general_purpose::STANDARD
                .decode(
                    response["contactSheet"]["base64"]
                        .as_str()
                        .context("Missing preview image")?,
                )
                .context("Decode verified preview image")
        };
        let result = tokio::select! { result=capture=>result,_=self.cancel.cancelled()=>Err(anyhow::anyhow!("Publication preview cancelled")) };
        let work = async {
            let image = result?;
            let draft_id = input["id"].as_str().context("Draft ID missing")?.to_owned();
            let mut receipt = tokio::task::spawn_blocking(move || {
                crate::publish::complete_verification(&input, verification, &image)
            })
            .await??;
            receipt["studioUrl"] = json!(session.url);
            receipt["evidenceUrl"] = json!(format!("{}publish/image/{draft_id}", self.home_url()));
            Ok(receipt)
        }
        .await;
        if work.is_err() {
            self.home.verifications.lock().await.remove(&session.token);
            session.close().await;
        }
        work
    }
}
