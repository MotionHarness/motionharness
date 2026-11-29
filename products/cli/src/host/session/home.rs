//! The Studio launcher is a daemon capability, not a project session.
use super::*;
use std::time::Instant;

pub(super) struct Home {
    token: String,
    page_seen: std::sync::Mutex<Option<Instant>>,
    assets: OnceCell<tempfile::TempDir>,
    pub(super) recent_preview_capture: Mutex<()>,
    pub(super) tutorial: Mutex<Option<Arc<Session>>>,
    #[cfg(feature = "auth")]
    pub(super) verifications: Mutex<HashMap<String, Arc<Session>>>,
    #[cfg(feature = "auth")]
    pub(super) publication_capture: Mutex<()>,
    #[cfg(feature = "auth")]
    pub(super) publication_setup: Mutex<()>,
}
impl Home {
    pub(super) fn new() -> Self {
        Self {
            token: format!(
                "{}{}",
                uuid::Uuid::new_v4().simple(),
                uuid::Uuid::new_v4().simple()
            ),
            page_seen: std::sync::Mutex::new(None),
            assets: OnceCell::new(),
            recent_preview_capture: Mutex::new(()),
            tutorial: Mutex::new(None),
            #[cfg(feature = "auth")]
            verifications: Mutex::new(HashMap::new()),
            #[cfg(feature = "auth")]
            publication_capture: Mutex::new(()),
            #[cfg(feature = "auth")]
            publication_setup: Mutex::new(()),
        }
    }
    pub(super) fn load_token(&mut self, directory: &Path) -> Result<()> {
        let path = directory.join("studio-home.json");
        match fs::read(&path) {
            Ok(bytes) => {
                let value: Value = serde_json::from_slice(&bytes)?;
                let token = value["token"]
                    .as_str()
                    .filter(|token| {
                        token.len() == 64 && token.bytes().all(|c| c.is_ascii_hexdigit())
                    })
                    .context("Invalid local Studio home identity")?;
                self.token = token.to_owned();
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                files::atomic_json(&path, &json!({"token":self.token}))?;
            }
            Err(error) => return Err(error.into()),
        }
        Ok(())
    }
    pub(super) fn touch(&self) {
        *self.page_seen.lock().unwrap() = Some(Instant::now());
    }
    pub(super) fn has_recent_page(&self) -> bool {
        self.page_seen
            .lock()
            .unwrap()
            .is_some_and(|seen| seen.elapsed() < Duration::from_secs(90))
    }
    fn mount(&self) -> String {
        format!("/home/{}", self.token)
    }
}

impl Manager {
    pub fn home_url(&self) -> String {
        self.home_url_at(&self.origin)
    }
    pub(in crate::host) fn home_url_at(&self, origin: &str) -> String {
        format!("{origin}{}/", self.home.mount())
    }

    pub async fn open_home(
        &self,
        browser: bool,
        first_install: bool,
        input: &Value,
    ) -> Result<Value> {
        if first_install && !studio_welcome::pending() {
            return Ok(json!({"status":"alreadyAcknowledged"}));
        }
        let mut url = self.home_url();
        #[cfg(feature = "auth")]
        if let Some(link) = input["template"].as_str() {
            let (template, version) = crate::hub::fixed_template(link)?;
            let id = uuid::Uuid::new_v4().to_string();
            let path = handoff_path(Some(&id))?;
            files::atomic_json(
                &path,
                &json!({"templateId":template,"versionId":version,"directory":""}),
            )?;
            url.push_str(&format!("?tab=community&handoff={id}"));
        }
        #[cfg(not(feature = "auth"))]
        let _ = &input;
        self.home.touch();
        let status = if browser {
            let launch = url.clone();
            match tokio::task::spawn_blocking(move || crate::platform::open_url(&launch)).await? {
                Ok(()) => json!({"status":"opening"}),
                Err(error) => json!({"status":"failed","error":format!("{error:#}")}),
            }
        } else {
            json!({"status":"manual"})
        };
        Ok(json!({"url":url,"browser":status,"next":"Open the Studio URL or run mh studio home."}))
    }

    async fn start_tutorial(self: &Arc<Self>) -> Result<Value> {
        let session = {
            let mut active = self.home.tutorial.lock().await;
            if self.stopping.load(Ordering::SeqCst) {
                bail!("Daemon is stopping");
            }
            if let Some(current) = active.as_ref() {
                if current.cancel.is_cancelled() {
                    let id = current.id.clone();
                    drop(active);
                    let done = self.finish_tutorial(Some(&id)).await?;
                    return Ok(json!({"studioUrl":done["homeUrl"],"generation":id}));
                }
                current.clone()
            } else {
                let managed = super::super::daemon::directory()?.join("tutorial");
                files::private_directory(&managed)?;
                let work = tempfile::Builder::new()
                    .prefix("practice-")
                    .tempdir_in(managed)?;
                let root = work.path().join("MotionHarness Tutorial");
                workspace::initialize_standard(&root)?;
                let mut session = Session::new(
                    root,
                    self.runtime.clone(),
                    &self.origin,
                    Arc::downgrade(self),
                )?;
                session.tutorial_directory = Some(work);
                session.ephemeral.store(true, Ordering::SeqCst);
                let session = Arc::new(session);
                *active = Some(session.clone());
                let running = session.clone();
                session.jobs.spawn(async move {
                    let result = running
                        .initialize()
                        .await
                        .map_err(|error| format!("{error:#}"));
                    if let Err(error) = &result {
                        *running.error.write().await = Some(error.clone());
                    }
                    running.ready.send_replace(Some(result));
                });
                session
            }
        };
        let started = {
            let _lease = session.activity.enter(true)?;
            session.wait_ready().await
        };
        if let Err(error) = started {
            let mut active = self.home.tutorial.lock().await;
            if active
                .as_ref()
                .is_some_and(|current| Arc::ptr_eq(current, &session))
            {
                active.take();
            }
            drop(active);
            session.close().await;
            return Err(error);
        }
        if !self
            .home
            .tutorial
            .lock()
            .await
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, &session))
        {
            bail!("Tutorial was already closed");
        }
        Ok(json!({"studioUrl":session.url,"generation":session.id}))
    }

    pub(super) async fn finish_tutorial(&self, id: Option<&str>) -> Result<Value> {
        let mut active = self.home.tutorial.lock().await;
        let expected = id.context("Tutorial generation required")?;
        if !active
            .as_ref()
            .is_some_and(|current| current.id == expected)
        {
            bail!("This tutorial session has already ended");
        }
        let demo = active.as_ref().unwrap();
        // Cancel/drain the matching generation before marking completion.
        // If cleanup or the preference write fails, the cancelled session
        // accepts only another completion request; all practice APIs stay dead.
        demo.close().await;
        if let Some(directory) = &demo.tutorial_directory {
            match fs::remove_dir_all(directory.path()) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => {
                    return Err(error)
                        .context("Could not clean up this tutorial; retry finishing it")
                }
            }
        }
        tokio::task::spawn_blocking(studio_welcome::acknowledge).await??;
        active.take();
        self.home.touch();
        Ok(json!({"acknowledged":true,"homeUrl":format!("{}?tab=community", self.home_url())}))
    }

    pub async fn route_home(
        self: &Arc<Self>,
        token: &str,
        route: &str,
        request: Request<Body>,
    ) -> Result<Response> {
        if self.home.token != token {
            return Ok(StatusCode::NOT_FOUND.into_response());
        }
        use super::super::daemon::network::StudioAddress;
        self.home.touch();
        let origin = StudioAddress::origin(&request, &self.origin).to_owned();
        #[cfg(feature = "auth")]
        let preview_origin = request.extensions().get::<StudioAddress>().map(|address| address.preview_origin.clone())
            .unwrap_or_else(|| self.origin.replacen("http://127.0.0.1:", "http://localhost:", 1));
        let method = request.method().clone();
        if method == "GET" && route == "/" {
            let mount = self.home.mount();
            let html = format!(
                r#"<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="mh-home-api" content="{mount}/api"><meta name="mh-version" content="{}"><link rel="stylesheet" href="{mount}/studio-home.css"><title>MotionHarness Studio</title></head><body><div id="root"></div><script type="module" src="{mount}/studio-home.js"></script></body></html>"#,
                env!("CARGO_PKG_VERSION")
            );
            let mut response = content("text/html", html.into_bytes());
            response
                .headers_mut()
                .insert(header::REFERRER_POLICY, "no-referrer".parse()?);
            return Ok(response);
        }
        let home_chunk = route.strip_prefix("/chunks/").is_some_and(|name| {
            name.strip_suffix(".js").is_some_and(|stem| {
                !stem.is_empty()
                    && stem.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            })
        });
        if method == "GET"
            && (matches!(route, "/studio-home.js" | "/studio-home.css") || home_chunk)
        {
            let assets = self
                .home
                .assets
                .get_or_try_init(|| async {
                    let path = tempfile::Builder::new()
                        .prefix("studio-home-")
                        .tempdir_in(super::super::daemon::directory()?)?;
                    build::compile(
                        &self.runtime,
                        "home",
                        json!({"directory":path.path()}),
                        &self.cancel,
                    )
                    .await?;
                    Ok::<_, anyhow::Error>(path)
                })
                .await?;
            return serve_file(assets.path(), route.trim_start_matches('/')).await;
        }
        #[cfg(feature = "auth")]
        if method == "GET" {
            if let Some(id) = route.strip_prefix("/publish/image/") {
                let path = crate::publish::image(id)?;
                return Ok(content("image/png", tokio::fs::read(path).await?));
            }
            if let Some(id) = route.strip_prefix("/publish/cover/") {
                let path = crate::publish::saved_frame(id)?;
                let mut response = content("image/png", tokio::fs::read(path).await?);
                response.headers_mut().insert(header::CACHE_CONTROL, "no-store".parse()?);
                return Ok(response);
            }
        }
        let action = route
            .strip_prefix("/api/")
            .context("Unknown Studio homepage route")?;
        let input: Value = if method == "POST" {
            serde_json::from_slice(&to_bytes(request.into_body(), 256 * 1024).await?)?
        } else if method == "GET"
            && matches!(
                action,
                "state"
                    | "handoff/get"
                    | "account/status"
                    | "hub/catalog"
                    | "hub/template"
                    | "hub/template-version"
                    | "hub/me"
                    | "hub/favorites"
                    | "hub/submissions"
                    | "publish/list"
                    | "publish/get"
                    | "publish/status"
            )
        {
            json!(
                url::form_urlencoded::parse(request.uri().query().unwrap_or("").as_bytes())
                    .into_owned()
                    .collect::<HashMap<_, _>>()
            )
        } else {
            return Ok(StatusCode::METHOD_NOT_ALLOWED.into_response());
        };
        let mut output = match action {
            "state" => {
                #[cfg(feature = "auth")]
                let site = crate::hub::site()?.to_string();
                #[cfg(not(feature = "auth"))]
                let site = "https://motionharness.top/".to_owned();
                #[cfg(feature = "auth")]
                let api = crate::auth::configured_server(None).ok().map(|url|url.origin().ascii_serialization());
                #[cfg(not(feature = "auth"))]
                let api:Option<String> = None;
                json!({"hubApiOrigin":api,"recent":self.entries.lock().await.recent(&origin),"tutorialPending":studio_welcome::pending(),"hubUrl":site,"version":env!("CARGO_PKG_VERSION"),"hubEnabled":cfg!(feature="auth")})
            }
            "page" => json!({"ok":true}),
            "recent/open" => {
                let directory = PathBuf::from(domain::string(&input["directory"])?);
                if !self
                    .entries
                    .lock()
                    .await
                    .recent(&self.origin)
                    .iter()
                    .any(|item| item["directory"] == json!(directory))
                {
                    bail!("Project is no longer in recent projects");
                }
                let mut result = self.open(&directory).await?;
                result["studioUrl"] = result["url"].clone();
                result
            }
            "project/launch" => {
                let mut result = self.launch(input).await?;
                result["studioUrl"] = result["url"].clone();
                result
            }
            "project/pick-path" => json!(super::super::file_picker::pick(input, &self.cancel).await?),
            "tutorial/start" => self.start_tutorial().await?,
            "tutorial/finish" => self.finish_tutorial(input["generation"].as_str()).await?,
            "handoff/get" | "handoff/set" => {
                let path = handoff_path(input["id"].as_str())?;
                if action.ends_with("/set") {
                    let clean = json!({
                        "templateId": input["templateId"].as_str().unwrap_or(""),
                        "versionId": input["versionId"].as_str().unwrap_or(""),
                        "directory": input["directory"].as_str().unwrap_or(""),
                    });
                    files::atomic_json(&path, &clean)?;
                }
                let stored = files::json(&path).unwrap_or_else(|_| json!({}));
                json!({
                    "templateId": stored["templateId"].as_str().unwrap_or(""),
                    "versionId": stored["versionId"].as_str().unwrap_or(""),
                    "directory": stored["directory"].as_str().unwrap_or(""),
                })
            }
            #[cfg(feature = "auth")]
            action if action.starts_with("account/") || action.starts_with("hub/") => {
                let studio_origin = self.origin.clone();
                let action = action.to_owned();
                let action_for_open = action.clone();
                let result = self
                    .operations
                    .spawn_blocking(move || crate::hub::studio(action.as_str(), &input, &studio_origin))
                    .await??;
                if action_for_open == "hub/import" {
                    let mut result = result;
                    let directory = PathBuf::from(domain::string(&result["directory"])?);
                    match self.open(&directory).await {
                        Ok(open) => result["studioUrl"] = open["url"].clone(),
                        Err(error) => result["openError"] = json!(format!("{error:#}")),
                    }
                    result
                } else {
                    result
                }
            }
            #[cfg(feature = "auth")]
            action if action.starts_with("publish/") => {
                if matches!(
                    action,
                    "publish/submit" | "publish/status" | "publish/retry" | "publish/next-version"
                ) && (input["accountId"].as_str().is_none()
                    || input["credentialId"].as_str().is_none())
                {
                    bail!("Refresh your MotionHarness authorization before continuing");
                }
                let mut receipt = self.publish_route(action, input).await?;
                if let Some(path) = receipt.as_object_mut().and_then(|value| value.remove("previewPath")) {
                    receipt["previewUrl"] = json!(format!("{preview_origin}{}", domain::string(&path)?));
                }
                if let (Some(id), Some(digest)) = (receipt["id"].as_str(), receipt["cover"]["sha256"].as_str()) {
                    receipt["coverUrl"] = json!(format!("{}publish/cover/{id}?v={digest}", self.home_url_at(&origin)));
                }
                receipt
            }
            #[cfg(feature = "auth")]
            action if action.starts_with("cloud/") => {
                let operation = action.trim_start_matches("cloud/").to_owned();
                let request = input.clone();
                let result = self.operations.spawn_blocking(move || {
                    let draft = crate::publish::simple("get", &json!({"id":request["id"]}))?;
                    let directory = PathBuf::from(domain::string(&draft["directory"])?);
                    let result = match operation.as_str() {
                        "status" => crate::cloud::studio_status(&directory)?,
                        "push" => crate::cloud::studio_push(&directory, request["server"].as_str().map(str::to_owned))?,
                        "pull" => crate::cloud::studio_pull(&directory)?,
                        "share" => {
                            let action = request["action"].as_str().unwrap_or("create");
                            let comments = request["comments"].as_str();
                            crate::cloud::studio_share(&directory, action, comments)?
                        }
                        _ => bail!("Unknown cloud action"),
                    };
                    Ok::<_, anyhow::Error>(result)
                }).await??;
                result
            }
            _ => bail!("Unknown Studio homepage action"),
        };
        StudioAddress::receipt(&mut output, &self.origin, &origin);
        Ok(Json(output).into_response())
    }
}

fn handoff_path(id: Option<&str>) -> Result<PathBuf> {
    let dir = crate::platform::settings_directory()?.join("studio-handoffs");
    files::private_directory(&dir)?;
    let id = match id {
        Some(id) => uuid::Uuid::parse_str(id)
            .context("Invalid template handoff ID")?
            .to_string(),
        None => "default".to_owned(),
    };
    Ok(dir.join(format!("{id}.json")))
}
