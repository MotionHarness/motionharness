use super::*;
use anyhow::ensure;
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
            "preview" => {
                let manager = self.clone();
                self.operations
                    .spawn(async move { manager.verify_publication(input).await })
                    .await?
            }
            "frame" => {
                let manager = self.clone();
                self.operations
                    .spawn(async move { manager.capture_publication_frame(input).await })
                    .await?
            }
            "retain-preview" => {
                let session = self.current_publication_session(&input).await?;
                session.activity.touch();
                Ok(json!({"ok":true}))
            }
            // An identical preview may be open in multiple tabs. Reap it
            // after the final keepalive expires.
            "close-preview" => Ok(json!({"ok":true})),
            "start-preparation" => {
                let manager = self.clone();
                self.operations
                    .spawn(async move { manager.start_publication_preparation(input).await })
                    .await?
            }
            "abandon-preparation" => {
                let manager = self.clone();
                self.operations
                    .spawn(async move { manager.abandon_publication_preparation(input).await })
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

    async fn start_publication_preparation(self: &Arc<Self>, input: Value) -> Result<Value> {
        let _setup = self.home.publication_setup.lock().await;
        let request = input.clone();
        let (work, task) = self.operations
            .spawn_blocking(move || crate::publish::reserve_preparation(&request))
            .await??;
        if task["requestVersion"].is_number() {
            return self.operations.spawn_blocking(move || crate::publish::simple("get", &input)).await?;
        }

        let session = self.preparation_session(&work).await?;
        let marker_id = domain::string(&task["markerId"])?;
        let state = session.state().await?;
        let marker = if state["document"]["timeMarkers"][marker_id].is_object() {
            state["document"]["timeMarkers"][marker_id].clone()
        } else {
            let marker_request = json!({"operation":"upsert",
                "markers":[{
                "id":marker_id,"label":task["label"],"notes":task["notes"],"timeSpace":"none",
                "origin":"user","onResolve":"keep","color":"#ff6a1a",
            }]});
            let response = edit_preparation_marker(&session, &state, marker_request).await?;
            let created: Value = serde_json::from_slice(&to_bytes(response.into_body(), 32 * 1024 * 1024).await?)?;
            created["document"]["timeMarkers"][marker_id].clone()
        };
        let marker_id = marker_id.to_owned();
        self.operations.spawn_blocking(move || crate::publish::bind_preparation(&input, &work, &marker_id, &marker)).await?
    }

    async fn abandon_publication_preparation(self: &Arc<Self>, input: Value) -> Result<Value> {
        let _setup = self.home.publication_setup.lock().await;
        let request = input.clone();
        let work = self.operations
            .spawn_blocking(move || crate::publish::preparation_to_abandon(&request))
            .await??;
        if let Some(work) = work {
            let session = self.preparation_session(&work).await?;
            let state = session.state().await?;
            let marker_id = domain::string(&input["markerId"])?;
            let marker = &state["document"]["timeMarkers"][marker_id];
            // Remove only the still-pending instruction the draft issued. If a
            // prior attempt already removed it, the draft reset can still finish.
            if marker["requestVersion"] == input["requestVersion"] && marker["completion"].is_null() {
                edit_preparation_marker(&session, &state, json!({"operation":"remove","ids":[marker_id]})).await?;
            }
        }
        self.operations
            .spawn_blocking(move || crate::publish::finish_abandoning_preparation(&input))
            .await?
    }

    async fn preparation_session(self: &Arc<Self>, work: &Path) -> Result<Arc<Session>> {
        self.open(work).await?;
        self.sessions.lock().await.get(&work.canonicalize()?).cloned()
            .context("The project's editing session is unavailable")
    }

    async fn current_publication_session(&self, input: &Value) -> Result<Arc<Session>> {
        let token = domain::string(&input["previewToken"])?;
        let session = self.home.verifications.lock().await.get(token).cloned()
            .context("The publishing preview expired. Open it again.")?;
        let verification = session.publication_preview.as_ref().context("No publication snapshot")?;
        ensure!(input["id"] == verification.id,
            crate::hub::failure("draft_changed", "Publication draft changed; reopen the publishing preview.", 0));
        Ok(session)
    }

    async fn publication_session(self: &Arc<Self>, verification: Arc<crate::publish::Verification>) -> Result<Arc<Session>> {
        let mut opened = Session::new(
            verification.reopened.clone(),
            self.runtime.clone(),
            &self.origin,
            Arc::downgrade(self),
        )?;
        opened.ephemeral.store(true, Ordering::SeqCst);
        opened.publication_preview = Some(verification);
        let session = Arc::new(opened);
        self.home
            .verifications
            .lock()
            .await
            .insert(session.token.clone(), session.clone());
        Ok(session)
    }

    async fn capture_publication_frame(self: &Arc<Self>, input: Value) -> Result<Value> {
        let _capture = self.home.publication_capture.try_lock()
            .context("Another publication frame is being captured; wait for it to finish")?;
        let session = self.current_publication_session(&input).await?;
        let verification = session.publication_preview.as_ref().context("No publication snapshot")?.clone();
        let _lease = session.activity.enter(true)?;
        let time = domain::number_field(&input, "time")?;
        let receipt = session.capture_preview(&json!({"time":time})).await?;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(domain::string(&receipt["base64"])?)?;
        let time = domain::number_field(&receipt, "time")?;
        tokio::task::spawn_blocking(move || crate::publish::complete_frame(&input, &verification, &bytes, time)).await?
    }

    async fn verify_publication(self: &Arc<Self>, input: Value) -> Result<Value> {
        let _setup = self.home.publication_setup.lock().await;
        let request = input.clone();
        let verification =
            tokio::task::spawn_blocking(move || crate::publish::begin_verification(&request))
                .await??;
        let verification = Arc::new(verification);
        let existing = self.home.verifications.lock().await.values().find(|session| {
            !session.cancel.is_cancelled() && session.publication_preview.as_ref().is_some_and(|preview|
                preview.id == verification.id && preview.key == verification.key)
        }).cloned();
        if let Some(session) = existing {
            let _lease = session.activity.enter(true)?;
            let draft_id = verification.id.clone();
            let mut receipt = self.operations.spawn_blocking(move || crate::publish::verified_receipt(&input, &verification)).await??;
            self.preview_receipt(&session, &draft_id, &mut receipt);
            return Ok(receipt);
        }

        let session = self.publication_session(verification.clone()).await?;
        let _lease = session.activity.enter(true)?;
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
            let image = base64::engine::general_purpose::STANDARD
                .decode(
                    response["contactSheet"]["base64"]
                        .as_str()
                        .context("Missing preview image")?,
                )
                .context("Decode verified preview image")?;
            let cover_time = duration * 0.5;
            let default_cover = match session.capture_preview(&json!({"time":cover_time})).await {
                Ok(receipt) => receipt["base64"]
                    .as_str()
                    .and_then(|encoded| base64::engine::general_purpose::STANDARD.decode(encoded).ok())
                    .map(|bytes| (bytes, receipt["time"].as_f64().unwrap_or(cover_time))),
                Err(_) => None,
            };
            Ok::<_, anyhow::Error>((image, default_cover))
        };
        let result = tokio::select! { result=capture=>result,_=self.cancel.cancelled()=>Err(anyhow::anyhow!("Publication preview cancelled")) };
        let work = async {
            let (image, default_cover) = result?;
            let draft_id = input["id"].as_str().context("Draft ID missing")?.to_owned();
            let mut receipt = tokio::task::spawn_blocking(move || {
                let cover_ref = default_cover.as_ref().map(|(bytes, time)| (bytes.as_slice(), *time));
                crate::publish::complete_verification(&input, &verification, &image, cover_ref)
            })
            .await??;
            self.preview_receipt(&session, &draft_id, &mut receipt);
            Ok(receipt)
        }
        .await;
        drop(_lease);
        if work.is_err() {
            self.home.verifications.lock().await.remove(&session.token);
            session.close().await;
        }
        work
    }
    fn preview_receipt(&self, session: &Session, draft_id: &str, receipt: &mut Value) {
        receipt["studioUrl"] = json!(session.url);
        receipt["previewPath"] = json!(format!("{}/preview/publication", session.base));
        receipt["previewToken"] = json!(session.token);
        receipt["evidenceUrl"] = json!(format!("{}publish/image/{draft_id}", self.home_url()));
    }
}

async fn edit_preparation_marker(session: &Arc<Session>, state: &Value, mut input: Value) -> Result<Response> {
    input["origin"] = json!("studio");
    input["expectedRevision"] = state["document"]["revision"].clone();
    input["expectedBuildId"] = state["buildId"].clone();
    let request = Request::builder().method("POST").header("content-type", "application/json")
        .body(Body::from(serde_json::to_vec(&input)?))?;
    let response = session.route("/api/markers", request).await?;
    ensure!(response.status().is_success(), "Could not update the preparation marker");
    Ok(response)
}
