use super::*;

struct Progress<'a>(&'a std::sync::Mutex<Option<Value>>);
impl Drop for Progress<'_> {
    fn drop(&mut self) {
        *self.0.lock().unwrap() = None;
    }
}

impl Session {
    pub(super) async fn history_request(
        self: &Arc<Self>,
        operation: &str,
        input: &Value,
    ) -> Result<Value> {
        let guard = self.mutation.lock().await;
        self.assert_writer().await?;
        if self.history_operation.lock().unwrap().is_some() {
            bail!("Another history operation is in progress");
        }
        let active = self
            .active
            .read()
            .await
            .clone()
            .context("Composition is preparing")?;
        if operation == "recover-work" {
            let assets = self.assets.lock().await;
            let history = self.checkpoints.lock().await;
            return history.export_backup(
                Path::new(
                    input["directory"]
                        .as_str()
                        .context("Recovery directory required")?,
                ),
                &assets,
            );
        }
        if input["expectedRevision"] != active.state["document"]["revision"]
            || input["expectedBuildId"] != active.state["buildId"]
        {
            bail!("Work changed before Checkpoint operation");
        }
        if !matches!(operation, "create" | "restore" | "collect") {
            bail!("Unknown Checkpoint operation");
        }
        *self.history_operation.lock().unwrap() = Some(
            json!({"kind":operation,"id":input["id"],"buildId":active.state["buildId"],"revision":active.state["document"]["revision"]}),
        );
        let progress = Progress(&self.history_operation);
        let result = match operation {
            "create" => self.create_checkpoint(&active, input).await,
            "restore" => self.restore_checkpoint(&active, input).await,
            _ => self.collect_checkpoints(&active).await,
        };
        drop(progress);
        drop(guard);
        if let Some(changes) = self.changes.lock().unwrap().as_ref() {
            let _ = changes.send(());
        }
        self.retry_latest().await;
        let mut result = result?;
        if operation == "restore" {
            result["state"] = self.state().await?;
        }
        Ok(result)
    }
    async fn create_checkpoint(&self, active: &Active, input: &Value) -> Result<Value> {
        self.current_runtime(active).await?;
        if active.state["recovered"] == true
            || recovery::document_hash(&self.root)?.as_deref() != Some(&active.document_hash)
        {
            bail!("Checkpoint requires the current runnable source and data");
        }
        let validation = self
            .execute_runtime(&active.state, &active.state["document"], RuntimeOperation::TrialRender)
            .await?;
        if Snapshot::read(&self.root)?.hash != active.snapshot.hash {
            bail!("Source changed before Checkpoint creation");
        }
        let references = domain::library::retained(
            &active.state["document"],
            &active.state["schema"],
            active.state["sourceAssets"].as_array().unwrap(),
        )?;
        let assets = self.assets.lock().await;
        let mut history = self.checkpoints.lock().await;
        let checkpoint = history.create(
            domain::string(&input["label"])?,
            &active.snapshot,
            &active.state["schema"],
            &active.state["document"],
            &references,
            &validation,
            &assets,
        )?;
        Ok(
            json!({"checkpoint":checkpoint,"history":history.list(),"includesCurrentWorkspace":active.state["sourceRevision"].as_u64()==Some(self.source_epoch.load(Ordering::SeqCst))}),
        )
    }
    async fn restore_checkpoint(self: &Arc<Self>, active: &Active, input: &Value) -> Result<Value> {
        self.studios.lock().await.assert_idle()?;
        self.watcher.lock().await.take();
        let epoch = self.source_epoch.fetch_add(1, Ordering::SeqCst) + 1;
        *self.pending.lock().await = None;
        *self.latest.lock().await = None;
        let original_error = self.error.read().await.clone();
        let work = async {
            self.checkpoints.lock().await.recover()?;
            let before = Snapshot::read(&self.root)?;
            let before_document = recovery::document_hash(&self.root)?;
            let id = domain::string(&input["id"])?;
            let mut target = {
                let mut assets = self.assets.lock().await;
                self.checkpoints.lock().await.load(id, &mut assets)?
            };
            target.document["revision"] =
                json!((domain::number(&active.state["document"]["revision"])? + 1.0) as u64);
            let candidate = self.prepare(target.snapshot, epoch).await?;
            domain::document::validate(&target.document, &candidate.state["schema"])?;
            self.ensure_video_references(&domain::library::runtime_references(
                &target.document,
                &candidate.state["schema"],
                candidate.state["sourceAssets"].as_array().unwrap(),
            )?).await?;
            let validation = self
                .execute_runtime(&candidate.state, &target.document, RuntimeOperation::TrialRender)
                .await?;
            self.assert_writer().await?;
            if Snapshot::read(&self.root)?.hash != before.hash
                || recovery::document_hash(&self.root)? != before_document
            {
                bail!(
                    "Workspace changed while the Checkpoint was preparing; restore was not applied"
                );
            }
            let references = if before_document.as_deref() == Some(&active.document_hash) {
                Some(domain::library::retained(
                    &active.state["document"],
                    &active.state["schema"],
                    active.state["sourceAssets"].as_array().unwrap(),
                )?)
            } else {
                None
            };
            {
                let assets = self.assets.lock().await;
                self.checkpoints.lock().await.restore(
                    id,
                    &target.document,
                    &assets,
                    references.as_deref(),
                )?;
            }
            let restored_hash = recovery::document_hash(&self.root)?;
            let hash = self.recovery.commit(
                &candidate.snapshot,
                &candidate.state["schema"],
                &target.document,
                restored_hash.as_deref(),
                true,
            )?;
            let mut state = candidate.state;
            state["document"] = target.document;
            state["validated"] = validation;
            state["recovered"] = json!(false);
            self.undo.lock().await.clear();
            *self.active.write().await = Some(Active {
                state,
                snapshot: candidate.snapshot,
                document_hash: hash,
            });
            *self.error.write().await = None;
            *self.latest.lock().await = None;
            Ok(json!({"restored":id,"history":self.checkpoints.lock().await.list()}))
        }
        .await;
        if let Err(error) = &work {
            let still_original = Snapshot::read(&self.root)
                .is_ok_and(|snapshot| snapshot.hash == active.snapshot.hash);
            if still_original {
                if let Some(active) = self.active.write().await.as_mut() {
                    active.state["sourceRevision"] = json!(epoch);
                }
                *self.error.write().await = original_error;
            } else {
                *self.error.write().await=Some(format!("Restore could not finish: {error:#}. Saved Checkpoint and pre-restore materials were retained."));
            }
            if self.checkpoints.lock().await.pending()
                || recovery::document_hash(&self.root)?.as_deref() != Some(&active.document_hash)
            {
                if let Some(active) = self.active.write().await.as_mut() {
                    active.document_hash.clear();
                }
            }
        }
        if !self.cancel.is_cancelled() {
            self.start_watching().await?;
        }
        work
    }
    async fn collect_checkpoints(&self, active: &Active) -> Result<Value> {
        self.current_runtime(active).await?;
        if self.building.load(Ordering::SeqCst) > 0
            || self.pending.lock().await.is_some()
            || active.state["recovered"] == true
            || recovery::document_hash(&self.root)?.as_deref() != Some(&active.document_hash)
        {
            bail!("Collection requires a stable workspace");
        }
        let mut pinned = self.undo.lock().await.retained_assets();
        pinned.extend(self.exports.lock().await.retained_assets()?);
        let mut assets = self.assets.lock().await;
        if !self
            .studios
            .lock()
            .await
            .list(super::super::studio::now())?
            .as_array()
            .unwrap()
            .is_empty()
        {
            pinned.extend(
                assets
                    .list()
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|entry| entry["reference"].clone()),
            );
        }
        self.checkpoints.lock().await.collect(
            &Snapshot::read(&self.root)?,
            &active.state["document"],
            &active.state["schema"],
            active.state["sourceAssets"].as_array().unwrap(),
            &pinned,
            &mut assets,
        )
    }
}
