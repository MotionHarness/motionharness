use super::*;

impl Manager {
    pub async fn launch(self: &Arc<Self>, request: Value) -> Result<Value> {
        let _sessions = self.sessions.lock().await;
        if self.stopping.load(Ordering::SeqCst) {
            bail!("Daemon is stopping");
        }
        let manager = self.clone();
        let (reply, result) = tokio::sync::oneshot::channel();
        self.operations.spawn(async move {
            let started = std::time::Instant::now();
            let result = manager.launch_project(&request).await;
            let action = request["operation"].as_str().filter(|action| ["open","create","import"].contains(action)).unwrap_or("open");
            if let Some(directory) = request["directory"].as_str() {
                let session = result.as_ref().ok().and_then(|value| value["sessionId"].as_str()).unwrap_or("");
                let mut fields = json!({"source":"studio","action":action,"duration_ms":started.elapsed().as_millis() as u64});
                if let Err(error) = &result { fields["error_code"] = json!(crate::telemetry::error_code(error)); }
                let name = if result.is_err() {"project.failed"} else if action=="create" {"project.created"} else {"project.opened"};
                if Path::new(directory).join("mh.json").is_file() { crate::telemetry::record_project(Path::new(directory), session, name, fields); }
                else { crate::telemetry::record_system(name, fields); }
            }
            let _ = reply.send(result);
        });
        drop(_sessions);
        result.await.context("Project launch interrupted")?
    }
    async fn launch_project(self: &Arc<Self>, request: &Value) -> Result<Value> {
        let operation = domain::string(&request["operation"])?;
        let directory = PathBuf::from(domain::string(&request["directory"])?);
        if !directory.is_absolute() {
            bail!("Choose an absolute project directory");
        }
        match operation {
            "open" => {}
            "import" => {
                let input = PathBuf::from(domain::string(&request["packagePath"])?);
                if !input.is_absolute() {
                    bail!("Choose an absolute .vmg file path");
                }
                let output = directory.clone();
                tokio::task::spawn_blocking(move || super::super::archive::open(&input, &output))
                    .await??;
            }
            "create" if request["projectType"].as_str().unwrap_or("standard") == "standard" => { workspace::initialize_standard(&directory)?; }
            "create" => {
                if request["projectType"] != "pro" { bail!("Project type must be standard or pro"); }
                let sdk = self
                    .runtime
                    .parent()
                    .context("Invalid runtime directory")?
                    .join("sdk");
                if sdk.join("package.json").is_file() {
                    let temporary = tempfile::tempdir()?;
                    super::super::process::run(
                        "pnpm",
                        &[
                            "--config.ignore-scripts=true".into(),
                            "pack".into(),
                            "--pack-destination".into(),
                            temporary.path().to_string_lossy().into_owned(),
                        ],
                        &sdk,
                        None,
                        &self.cancel,
                        Duration::from_secs(120),
                    )
                    .await?;
                    let archive = fs::read_dir(temporary.path())?
                        .filter_map(std::result::Result::ok)
                        .find(|entry| {
                            entry
                                .path()
                                .extension()
                                .is_some_and(|extension| extension == "tgz")
                        })
                        .context("Workspace SDK archive missing")?;
                    workspace::initialize(
                        &directory,
                        &self.runtime,
                        Some("file:./vendor/mh-sdk.tgz"),
                    )?;
                    fs::create_dir(directory.join("vendor"))?;
                    fs::copy(archive.path(), directory.join("vendor/mh-sdk.tgz"))?;
                } else {
                    workspace::initialize(&directory, &self.runtime, None)?;
                }
                workspace::require_pnpm(&directory, &self.cancel).await?;
                super::super::process::run(
                    "pnpm",
                    &[
                        "install",
                        "--ignore-workspace",
                        "--lockfile-only",
                        "--ignore-scripts",
                    ]
                    .map(str::to_owned),
                    &directory,
                    None,
                    &self.cancel,
                    Duration::from_secs(120),
                )
                .await?;
            }
            _ => bail!("Unknown project launch operation"),
        }
        if self.cancel.is_cancelled() {
            bail!("Host closed; project files were retained");
        }
        self.open(&directory).await
    }
}
