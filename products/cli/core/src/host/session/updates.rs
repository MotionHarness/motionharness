use super::*;
use std::time::Instant;
use notify::Watcher;

#[derive(Clone)]
pub(super) struct Candidate {
    pub state: Value,
    pub snapshot: Snapshot,
    pub(super) epoch: u64,
    recovered: Option<Value>,
    cause: Option<String>,
}
struct Building<'a> { session: &'a Session, epoch: u64, token: uuid::Uuid }
impl<'a> Building<'a> {
    fn new(session: &'a Session, epoch: u64, phase: &'static str) -> Self {
        session.building.fetch_add(1, Ordering::SeqCst);
        let token = uuid::Uuid::new_v4();
        let mut current = session.build_phase.lock().unwrap();
        if epoch == session.source_epoch.load(Ordering::SeqCst) { *current = Some((epoch, token, phase)); }
        Self { session, epoch, token }
    }
    fn phase(&self, phase: &'static str) {
        let mut current = self.session.build_phase.lock().unwrap();
        if self.epoch == self.session.source_epoch.load(Ordering::SeqCst) && current.as_ref().is_some_and(|(_,token,_)| *token == self.token) { *current = Some((self.epoch,self.token,phase)); }
    }
}
impl Drop for Building<'_> {
    fn drop(&mut self) {
        self.session.building.fetch_sub(1, Ordering::SeqCst);
        let mut current = self.session.build_phase.lock().unwrap();
        if current.as_ref().is_some_and(|(_,token,_)| *token == self.token) { *current = None; }
    }
}

fn recovery_document(mut document: Value, schema: &Value) -> Result<Value> {
    if domain::standard::is_standard(schema)
        && domain::standard::is_standard(&document)
        && schema["parameters"].as_object().is_some_and(|parameters| !parameters.is_empty())
        && document.get("values").is_none()
        && document.get("followDefaults").is_none()
    {
        let mut defaults = domain::standard::create(schema)?;
        document["values"] = defaults["values"].take();
        document["followDefaults"] = defaults["followDefaults"].take();
    }
    domain::normalize_numbers(&mut document);
    domain::document::validate(&document, schema)?;
    Ok(document)
}

impl Session {
    pub(super) async fn retire_builds(&self) -> Result<()> {
        if self.cancel.is_cancelled() || self.building.load(Ordering::SeqCst) > 0 { return Ok(()); }
        let Ok(guard) = self.mutation.try_lock() else { return Ok(()); };
        let generation = self.generation.load(Ordering::SeqCst);
        let mut retained = self.exports.lock().await.retained_generations();
        if let Some(active) = self.active.read().await.as_ref() { if let Some(value) = active.state["generation"].as_str() { retained.insert(value.to_owned()); } }
        for candidate in [self.pending.lock().await.clone(), self.latest.lock().await.clone()].into_iter().flatten() { if let Some(value) = candidate.state["generation"].as_str() { retained.insert(value.to_owned()); } }
        for candidate in self.candidates.read().await.values() { if let Some(value) = candidate["generation"].as_str() { retained.insert(value.to_owned()); } }
        {
            let mut clients = self.build_clients.lock().await;
            clients.retain(|_,(seen,_)|crate::host::studio::now().saturating_sub(*seen) <= 300_000);
            for (_,generations) in clients.values() { retained.extend(generations.iter().cloned()); }
        }
        let obsolete = {
            let mut builds = self.builds.write().await;
            if self.building.load(Ordering::SeqCst) > 0 || self.generation.load(Ordering::SeqCst) != generation { return Ok(()); }
            let obsolete = builds.iter().filter(|(id,_)| !retained.contains(*id)).map(|(id,path)|(id.clone(),path.clone())).collect::<Vec<_>>();
            for (id,_) in &obsolete { builds.remove(id); }
            obsolete
        };
        drop(guard);
        for (_,path) in obsolete {
            if let Err(error) = tokio::fs::remove_dir_all(&path).await {
                if error.kind() != std::io::ErrorKind::NotFound { eprintln!("Could not retire build {}: {error}",path.display()); }
            }
        }
        Ok(())
    }

    pub(super) async fn initialize(self: &Arc<Self>) -> Result<()> {
        let recovery = &self.recovery;
        let recovered = match recovery.read(true)? {
            Some(record) => Some(record),
            None => recovery.read(false)?,
        };
        *self.chrome.lock().await =
            Some(Chrome::launch(self.scratch.path(), &self.cancel).await?);
        let first = async {
            let config_path = self.root.join("mh.json");
            if config_path.is_file() || self.root.join("vmg.json").is_file() {
                let legacy = !config_path.is_file();
                let source_config = if legacy { self.root.join("vmg.json") } else { config_path.clone() };
                let mut config = files::json(&source_config)?;
                let kind = domain::project::validate(&config)?.to_owned();
                if legacy || config.get("projectType").is_none() { config["projectType"] = json!(kind); files::atomic_json(&config_path, &config)?; }
            }
            let snapshot = Snapshot::read(&self.root)?;
            workspace::prepare_dependencies(&self.root, &snapshot, &self.cancel).await?;
            self.prepare_platform(&self.root, &snapshot).await?;
            let mut snapshot = snapshot;
            for _ in 0..3 {
                let candidate = self.prepare(snapshot, 0).await?;
                self.activate(
                    candidate,
                    &[],
                    None,
                    recovered.as_ref().map(|record| &record.schema),
                )
                .await?;
                if self.active.read().await.is_some() {
                    return Ok(());
                }
                snapshot = Snapshot::read(&self.root)?;
            }
            bail!("Source kept changing during initialization; retry opening the project")
        }
        .await;
        if let Err(error) = first {
            let Some(record) = recovered else { return Err(error); };
            let pending = self.pending.lock().await.clone();
            let cause = format!("{error:#}");
            let recovery = async {
                let source = tempfile::Builder::new().prefix("recovery-source-").tempdir_in(self.scratch.path())?;
                record.snapshot.materialize(&self.root, source.path())?;
                workspace::prepare_snapshot_dependencies(&self.root, &record.snapshot, source.path(), &self.cancel).await?;
                self.prepare_platform(source.path(), &record.snapshot).await?;
                let mut candidate = self.prepare(record.snapshot, 0).await?;
                candidate.recovered = Some(record.document);
                candidate.cause = Some(cause.clone());
                self.activate(candidate, &[], None, None).await
            }.await;
            if let Err(failure) = recovery {
                if format!("{failure:#}") == cause { return Err(error); }
                return Err(failure.context(format!("{cause}\nRecovery preview also failed")));
            }
            *self.pending.lock().await = pending;
        }
        self.assert_writer().await?;
        files::atomic_json(&self.root.join(".mh/session.json"), &self.descriptor())?;
        self.start_watching().await?;
        self.restore_history().await;
        Ok(())
    }

    async fn prepare_platform(&self, project: &Path, snapshot: &Snapshot) -> Result<()> {
        let config = snapshot.config()?;
        let mut platform = if domain::project::project_type(&config)? == "standard" {
            json!({"imports":{}})
        } else {
            build::compile_platform(
                &self.runtime,
                project,
                &self.scratch.path().join("platform"),
                &self.cancel,
            )
            .await?
        };
        for path in platform["imports"]
            .as_object_mut()
            .context("Invalid platform import map")?
            .values_mut()
        {
            *path = json!(format!(
                "{}{}",
                self.base,
                path.as_str().context("Invalid platform module URL")?
            ));
        }
        *self.platform.write().await = platform;
        Ok(())
    }

    pub(super) async fn prepare(&self, snapshot: Snapshot, epoch: u64) -> Result<Candidate> {
        let started = Instant::now();
        let mut phase = "snapshot";
        let result = self.prepare_build(snapshot, epoch, &mut phase).await;
        if !self.cancel.is_cancelled() && epoch == self.source_epoch.load(Ordering::SeqCst) {
            let name = if result.is_ok() { "build.completed" } else { "build.failed" };
            let mut fields = json!({"source":"system","duration_ms":started.elapsed().as_millis() as u64});
            if result.is_err() { fields["error_code"] = json!("build_error"); fields["error_stage"] = json!(phase); }
            crate::telemetry::record_project(&self.root, &self.id, name, fields);
        }
        result
    }

    async fn prepare_build(&self, snapshot: Snapshot, epoch: u64, phase: &mut &'static str) -> Result<Candidate> {
        let building = Building::new(self, epoch, "snapshot");
        self.assert_writer().await?;
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let generation = generation.to_string();
        let source = tempfile::Builder::new()
            .prefix("source-")
            .tempdir_in(self.scratch.path())?;
        snapshot.materialize(&self.root, source.path())?;
        *phase = "dependencies";
        building.phase(phase);
        workspace::prepare_snapshot_dependencies(
            &self.root,
            &snapshot,
            source.path(),
            &self.cancel,
        )
        .await?;
        *phase = "snapshot";
        building.phase(phase);
        let config = snapshot.config()?;
        let project_type = domain::project::project_type(&config)?;
        if let Some(active) = self.active.read().await.as_ref() {
            if active.state["projectType"].as_str().unwrap_or("pro") != project_type {
                bail!("Project types cannot be switched; create a separate project");
            }
        }
        workspace::relative_path(
            config["entry"]
                .as_str()
                .context("Invalid composition entry")?.trim_start_matches("./"),
        )?;
        let directory = self.scratch.path().join(&generation);
        let external = self.platform.read().await["imports"]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect::<Vec<_>>();
        *phase = "compiling";
        building.phase(phase);
        let build = build::compile_session_scene(
            &self.runtime,
            project_type,
            source.path(),
            &self.root,
            &directory,
            &external,
            &self.cancel,
        )
        .await?;
        self.builds
            .write()
            .await
            .insert(generation.clone(), directory.clone());
        if self.wants_h264_check()? {
            let assets = directory.join("assets");
            let h264 = self.jobs.spawn_blocking(move || -> Result<bool> {
                if !assets.is_dir() { return Ok(false); }
                for entry in fs::read_dir(assets)? {
                    let path = entry?.path();
                    if path.is_file() && crate::host::assets::file_has_h264(&fs::File::open(path)?).unwrap_or(false) {
                        return Ok(true);
                    }
                }
                Ok(false)
            }).await??;
            if h264 { self.ensure_h264_browser().await?; }
        }
        *phase = "discovering";
        building.phase(phase);
        let schema = if project_type == "standard" { config.clone() } else {
        let page = self.page(None).await?;
        let discovery = async {
            page.goto(format!("{}/discover", self.url)).await?;
            browser::evaluate(
                &page,
                format!(
                    "(async () => (await import({})).schema)()",
                    serde_json::to_string(&format!(
                        "{}/build/{generation}/discovery.js",
                        self.base
                    ))?
                ),
                &self.cancel,
                Duration::from_secs(15),
            )
            .await
        }
        .await;
        let _ = page.close().await;
        discovery?
        };
        let mut source_assets = Vec::new();
        for entry in build["assets"].as_array().context("Invalid build assets")? {
            let path = entry["file"].as_str().context("Invalid build asset path")?;
            workspace::relative_path(path)?;
            let path = directory.join(path);
            let (file, size, media, hash) = self.jobs.spawn_blocking(move || {
                let mut file = fs::File::open(path)?;
                let size = file.metadata()?.len();
                let hash = files::hash_reader(&mut file)?;
                let media = crate::host::assets::Media::from_file(&mut file)?;
                Ok::<_, anyhow::Error>((file, size, media, hash))
            }).await??;
            let name = domain::string(&entry["reference"]["name"])?;
            let reference = crate::host::assets::reference(name, media.kind, &hash);
            if reference["$asset"] != entry["reference"]["$asset"] {
                bail!("Build asset identity differs");
            }
            self.validate_and_store_original(&reference, crate::host::assets::Original::new(file, size, media)).await?;
            source_assets.push(reference);
        }
        let mut state = json!({"projectType":project_type,"schema":schema,"buildId":build["buildId"],"styles":build["styles"],"hostStyles":build["hostStyles"],"sourceAssets":source_assets,"generation":generation,"sourceRevision":epoch,"sourceHash":snapshot.hash,"recovered":false});
        if project_type == "standard" { state["standardAudioMutable"] = build["standardAudioMutable"].clone(); }
        let candidate = Candidate {
            state,
            snapshot,
            epoch,
            recovered: None,
            cause: None,
        };
        let mut latest = self.latest.lock().await;
        if epoch == self.source_epoch.load(Ordering::SeqCst) { *latest = Some(candidate.clone()); }
        Ok(candidate)
    }

    pub(super) async fn activate(
        &self,
        candidate: Candidate,
        operations: &[Value],
        expected: Option<&Value>,
        initial_schema: Option<&Value>,
    ) -> Result<()> {
        let started = Instant::now();
        let operation = uuid::Uuid::new_v4();
        let result = self.activate_candidate(candidate, operations, expected, initial_schema).await;
        let activated = matches!(result, Ok(true));
        if result.is_err() || activated {
            let mut fields = json!({"source":"system","operation_id":operation.to_string(),"duration_ms":started.elapsed().as_millis() as u64});
            if let Err(error) = &result { fields["error_code"] = json!(crate::telemetry::error_code(error)); fields["error_stage"] = json!("activation"); }
            crate::telemetry::record_project(&self.root, &self.id, if result.is_ok() {"build.activated"} else {"build.activation_failed"}, fields);
        }
        result.map(|_| ())
    }
    async fn activate_candidate(&self, candidate: Candidate, operations: &[Value], expected: Option<&Value>, initial_schema: Option<&Value>) -> Result<bool> {
        let _activation = self.activation.lock().await;
        let _building = Building::new(self, candidate.epoch, "validating");
        for _ in 0..3 {
            self.assert_writer().await?;
            if candidate.recovered.is_none()
                && (candidate.epoch != self.source_epoch.load(Ordering::SeqCst)
                    || Snapshot::read(&self.root)?.hash != candidate.snapshot.hash)
            {
                return Ok(false);
            }
            let baseline = self.active.read().await.clone();
            if expected.is_some_and(|revision| {
                baseline
                    .as_ref()
                    .is_none_or(|active| active.state["document"]["revision"] != *revision)
            }) {
                bail!("Document changed; inspect before migrating");
            }
            let initial_hash = recovery::document_hash(&self.root)?;
            let current_recovery_document = || {
                recovery_document(files::json(&self.root.join("document.json"))?, &candidate.state["schema"])
            };
            let prepare_document = (|| -> Result<Value> {
                if let Some(document) = &candidate.recovered {
                    return current_recovery_document().or_else(|_| {
                        recovery_document(document.clone(), &candidate.state["schema"])
                    });
                }
                if let Some(active) = &baseline {
                    return domain::migration::reconcile(
                        &active.state["document"],
                        &active.state["schema"],
                        &candidate.state["schema"],
                        operations,
                    );
                }
                match fs::read(self.root.join("document.json")) {
                    Ok(bytes) => {
                        let document = serde_json::from_slice(&bytes)?;
                        if let Some(previous) = initial_schema {
                            domain::migration::reconcile(
                                &document,
                                previous,
                                &candidate.state["schema"],
                                operations,
                            )
                        } else {
                            domain::migration::open_saved(document, &candidate.state["schema"])
                        }
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                        let mut document = domain::document::create(&candidate.state["schema"], &json!({}))?;
                        if domain::standard::is_standard(&document) {
                            let title = json!(self.root.file_name().and_then(|name|name.to_str()).unwrap_or("Standard"));
                            if domain::document::valid_title(&title) { document["title"] = title; }
                        }
                        Ok(document)
                    }
                    Err(error) => Err(error.into()),
                }
            })();
            let mut document = match prepare_document {
                Ok(document) => document,
                Err(error) => {
                    *self.pending.lock().await = Some(candidate.clone());
                    return Err(error);
                }
            };
            domain::normalize_numbers(&mut document);
            domain::document::validate(&document, &candidate.state["schema"])?;
            let references = domain::library::runtime_references(
                &document,
                &candidate.state["schema"],
                candidate.state["sourceAssets"].as_array().unwrap(),
            )?;
            {
                let assets = self.assets.lock().await;
                for reference in &references {
                    assets.verify(reference)?;
                }
            }
            self.ensure_video_references(&references).await?;
            let validated = match self
                .execute_runtime(&candidate.state, &document, RuntimeOperation::TrialRender)
                .await
            {
                Ok(validated) => validated,
                Err(error) => {
                    if let Some(saved) = candidate
                        .recovered
                        .as_ref()
                        .filter(|saved| **saved != document)
                    {
                        let fallback = recovery_document(saved.clone(), &candidate.state["schema"])?;
                        if fallback == document { return Err(error); }
                        let fallback_references = domain::library::runtime_references(
                            &fallback,
                            &candidate.state["schema"],
                            candidate.state["sourceAssets"].as_array().unwrap(),
                        )?;
                        self.ensure_video_references(&fallback_references).await?;
                        document = fallback;
                        self.execute_runtime(&candidate.state, &document, RuntimeOperation::TrialRender)
                            .await?
                    } else {
                        return Err(error);
                    }
                }
            };
            let _guard = self.mutation.lock().await;
            self.assert_writer().await?;
            if candidate.recovered.is_none()
                && (candidate.epoch != self.source_epoch.load(Ordering::SeqCst)
                    || Snapshot::read(&self.root)?.hash != candidate.snapshot.hash)
            {
                return Ok(false);
            }
            let current = self.active.read().await.clone();
            if current.as_ref().map(|active| {
                (
                    &active.state["buildId"],
                    &active.state["document"]["revision"],
                )
            }) != baseline.as_ref().map(|active| {
                (
                    &active.state["buildId"],
                    &active.state["document"]["revision"],
                )
            }) {
                continue;
            }
            let hash = if candidate.recovered.is_some() {
                if current_recovery_document().is_ok_and(|current| current == document)
                {
                    initial_hash.unwrap_or_default()
                } else {
                    String::new()
                }
            } else {
                let expected = baseline
                    .as_ref()
                    .map(|active| active.document_hash.as_str())
                    .or(initial_hash.as_deref());
                self.saved(self.recovery.commit(
                    &candidate.snapshot,
                    &candidate.state["schema"],
                    &document,
                    expected,
                    true,
                ))?
            };
            {
                let mut history = self.undo.lock().await;
                if let Some(previous) = &baseline {
                    if previous.state["schema"] != candidate.state["schema"] {
                        history.clear();
                    } else {
                        history.record(
                            &previous.state["document"],
                            &document,
                            &candidate.state["schema"],
                            false,
                        )?;
                    }
                } else {
                    history.clear();
                }
            }
            let mut state = candidate.state.clone();
            state["document"] = document;
            state["validated"] = validated;
            state["recovered"] = json!(candidate.recovered.is_some());
            if candidate.recovered.is_some() {
                state["sourceRevision"] = json!(-1);
            }
            *self.active.write().await = Some(Active {
                state,
                snapshot: candidate.snapshot.clone(),
                document_hash: hash,
            });
            *self.error.write().await=candidate.cause.as_ref().map(|cause|format!("Current source is not runnable; displaying a rebuilt recovery preview. {cause}"));
            *self.pending.lock().await = None;
            return Ok(true);
        }
        *self.pending.lock().await = Some(candidate);
        bail!("Data kept changing during validation; retry activation against the latest values")
    }

    pub(super) async fn refresh_source(&self) -> Result<()> {
        let _update = self.source_update.lock().await;
        let epoch = self.source_epoch.load(Ordering::SeqCst);
        let result = async {
            self.assert_writer().await?;
            if self.history_operation.lock().unwrap().is_some() { return Ok(()); }
            {
                let mut active = self.active.write().await;
                if let Some(active) = active.as_mut() {
                    if active.state["recovered"] == false && active.snapshot.matches_workspace(&self.root)? {
                        active.state["sourceRevision"] = json!(epoch);
                        *self.error.write().await = None;
                        *self.pending.lock().await = None;
                        return Ok(());
                    }
                }
            }
            let snapshot = Snapshot::read(&self.root)?;
            let candidate = self.prepare(snapshot, epoch).await?;
            self.activate(candidate, &[], None, None).await
        }.await;
        if epoch == self.source_epoch.load(Ordering::SeqCst) {
            if let Err(error) = &result { *self.error.write().await = Some(format!("Current source is not in the preview: {error:#}")); }
        }
        result
    }

    pub(super) async fn start_watching(self: &Arc<Self>) -> Result<()> {
        let (send, mut receive) = tokio::sync::mpsc::unbounded_channel();
        *self.changes.lock().unwrap() = Some(send.clone());
        let weak = Arc::downgrade(self);
        let root = self.root.clone();
        let mut watcher =
            notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                let relevant = match event {
                    Ok(event) => {
                        !event.kind.is_access()
                            && event.paths.iter().any(|path| {
                                path.strip_prefix(&root).ok().is_some_and(|path| {
                                    path != Path::new("document.json")
                                        && !path.components().any(|part| {
                                            matches!(
                                                part.as_os_str().to_str(),
                                                Some(".mh" | ".git" | ".tmp" | "node_modules")
                                            )
                                        })
                                })
                            })
                    }
                    Err(error) => {
                        eprintln!("Workspace watcher: {error}");
                        true
                    }
                };
                if relevant {
                    if let Some(session) = weak.upgrade() {
                        session.activity.touch();
                        session.source_epoch.fetch_add(1, Ordering::SeqCst);
                        let _ = send.send(());
                    }
                }
            })?;
        watcher.watch(&self.root, notify::RecursiveMode::Recursive)?;
        *self.watcher.lock().await = Some(watcher);
        let session = self.clone();
        self.jobs.spawn(async move{
            loop{
                tokio::select!{_ = session.cancel.cancelled()=>break,event=receive.recv()=>if event.is_none(){break}}
                tokio::select!{_ = session.cancel.cancelled()=>break,_ = tokio::time::sleep(Duration::from_millis(120))=>{}}
                while receive.try_recv().is_ok(){}
                let Ok(_lease) = session.activity.enter(true) else { break; };
                let _ = session.refresh_source().await;
            }
        });
        if let Some(active) = self.active.read().await.as_ref() {
            if Snapshot::read(&self.root)?.hash != active.snapshot.hash
                && active.state["recovered"] == false
            {
                self.source_epoch.fetch_add(1, Ordering::SeqCst);
                let session = self.clone();
                self.jobs.spawn(async move {
                    let _ = session.refresh_source().await;
                });
            }
        }
        Ok(())
    }

    pub(super) async fn migrate(&self, input: &Value) -> Result<()> {
        let candidate = self
            .pending
            .lock()
            .await
            .clone()
            .context("No source contract is waiting for migration")?;
        if input["sourceHash"] != candidate.snapshot.hash {
            bail!("Source candidate changed; inspect before migrating");
        }
        let active = self
            .active
            .read()
            .await
            .clone()
            .context("Composition is preparing")?;
        if input["expectedRevision"] != active.state["document"]["revision"]
            || input
                .get("expectedBuildId")
                .is_some_and(|id| *id != active.state["buildId"])
        {
            bail!("Work changed; inspect before migrating");
        }
        let generation = candidate.state["generation"].clone();
        self.activate(
            candidate,
            input["operations"]
                .as_array()
                .context("Migration operations must be an array")?,
            Some(&input["expectedRevision"]),
            None,
        )
        .await?;
        if self
            .active
            .read()
            .await
            .as_ref()
            .is_none_or(|active| active.state["generation"] != generation)
        {
            bail!("Source candidate changed; inspect before migrating");
        }
        Ok(())
    }

    pub(super) async fn retry_latest(self: &Arc<Self>) {
        let Some(candidate) = self.latest.lock().await.clone() else {
            return;
        };
        if self.cancel.is_cancelled()
            || candidate.epoch != self.source_epoch.load(Ordering::SeqCst)
            || self
                .active
                .read()
                .await
                .as_ref()
                .is_some_and(|active| active.state["generation"] == candidate.state["generation"])
        {
            return;
        }
        let session = self.clone();
        self.jobs.spawn(async move {
            let epoch = candidate.epoch;
            if let Err(error) = session.activate(candidate, &[], None, None).await {
                if epoch == session.source_epoch.load(Ordering::SeqCst) {
                    *session.error.write().await =
                        Some(format!("Current source is not in the preview: {error:#}"));
                }
            }
        });
    }
}
