use super::*;
use std::time::Instant;

pub(super) struct Home {
    token: String,
    page_seen: std::sync::Mutex<Option<Instant>>,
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
            let community_url = build::community_config_url();
            let community_meta = if community_url.trim().is_empty() {
                String::new()
            } else {
                format!(
                    r#"<meta name="mh-community-config-url" content="{}">"#,
                    build::escape_html_attr(community_url.trim())
                )
            };
            let html = format!(
                r#"<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="mh-home-api" content="{mount}/api"><meta name="mh-version" content="{}">{community_meta}<link rel="stylesheet" href="{mount}/studio-home.css"><title>MotionHarness Studio</title></head><body><div id="root"></div><script type="module" src="{mount}/studio-home.js"></script></body></html>"#,
                crate::build_info::cli_version()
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
            return serve_file(
                &self.runtime.join("prebuilt/studio-home"),
                route.trim_start_matches('/'),
            )
            .await;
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
                    | "hub/home"
                    | "hub/template"
                    | "hub/template-version"
                    | "hub/me"
                    | "hub/favorites"
                    | "hub/submissions"
                    | "publish/list"
                    | "publish/get"
                    | "publish/status"
                    | "cloud/list"
                    | "cloud/comments"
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
                let site = crate::hub::configured_site()?.map(|url| url.to_string()).unwrap_or_default();
                #[cfg(not(feature = "auth"))]
                let site = String::new();
                #[cfg(feature = "auth")]
                let api = crate::auth::configured_server(None).ok().map(|url|url.origin().ascii_serialization());
                #[cfg(not(feature = "auth"))]
                let api:Option<String> = None;
                let preferences = super::user_preferences::read();
                json!({"hubApiOrigin":api,"recent":self.recent_projects(&origin).await,"tutorialPending":studio_welcome::pending(),"hubUrl":site,"version":crate::build_info::cli_version(),"hubEnabled":cfg!(feature="auth"),"theme":preferences["theme"],"locale":preferences["locale"]})
            }
            "page" => json!({"ok":true}),
            "preferences" => {
                let locale = input.get("locale").context("Specify a language")?;
                json!({"locale":super::user_preferences::update(&json!({"locale":locale}))?["locale"]})
            }
            "recent/open" => {
                let directory = PathBuf::from(domain::string(&input["directory"])?);
                if !self.entries.lock().await.is_recent(&directory) {
                    bail!("Project is no longer in recent projects");
                }
                let mut result = self.open(&directory).await?;
                result["studioUrl"] = result["url"].clone();
                result
            }
            "recent/remove" => {
                let directories = parse_directories(&input)?;
                let removed = self.entries.lock().await.remove_recent(&directories)?;
                remove_preview_caches(&removed);
                json!({"removed":removed.len(),"recent":self.recent_projects(&origin).await})
            }
            "recent/pin" => {
                let directory = PathBuf::from(domain::string(&input["directory"])?);
                let pinned = input["pinned"]
                    .as_bool()
                    .context("Pinned flag must be a boolean")?;
                let pinned = self.entries.lock().await.set_pinned(&directory, pinned)?;
                json!({"pinned":pinned,"recent":self.recent_projects(&origin).await})
            }
            "project/reveal" => {
                let directory = PathBuf::from(domain::string(&input["directory"])?);
                let (_, registered) = self
                    .entries
                    .lock()
                    .await
                    .registered_directory(&directory)
                    .context("Project is not registered in Studio")?;
                let target = fs::canonicalize(&registered)
                    .with_context(|| format!("Project directory not found: {}", registered.display()))?;
                tokio::task::spawn_blocking(move || crate::platform::reveal_directory(&target))
                    .await??;
                json!({"revealed":true})
            }
            "project/rename" => {
                let directory = PathBuf::from(domain::string(&input["directory"])?);
                let title = domain::string(&input["title"])?.trim().to_owned();
                if !domain::document::valid_title(&json!(title)) {
                    bail!("Project name must be non-empty, at most 200 characters, and contain no control characters");
                }
                let (_, registered) = self
                    .entries
                    .lock()
                    .await
                    .registered_directory(&directory)
                    .context("Project is not registered in Studio")?;
                let canonical = fs::canonicalize(&registered)
                    .with_context(|| format!("Project directory not found: {}", registered.display()))?;
                if !canonical.join("mh.json").is_file() && !canonical.join("vmg.json").is_file() {
                    bail!("Selected directory is not a MotionHarness project");
                }
                let active_session = self.sessions.lock().await.get(&canonical).cloned();
                if let Some(session) = active_session {
                    session.rename_project(&title).await?;
                } else {
                    let rename_root = canonical.clone();
                    let rename_title = title.clone();
                    tokio::task::spawn_blocking(move || {
                        rename_project_on_disk(&rename_root, &rename_title)
                    })
                    .await??;
                }
                json!({"title":title,"recent":self.recent_projects(&origin).await})
            }
            "project/sizes" => {
                let directories = parse_directories(&input)?;
                let entries = self.entries.lock().await;
                for directory in &directories {
                    if !entries.is_recent(directory) { bail!("Project is no longer in recent projects"); }
                }
                drop(entries);
                tokio::task::spawn_blocking(move || json!(directories.iter().map(|d| super::super::storage::bytes(d).ok()).collect::<Vec<_>>())).await?
            }
            "project/delete" => {
                let directories = parse_directories(&input)?;
                let deleted = self.delete_projects(&directories).await?;
                json!({"deleted":deleted,"recent":self.recent_projects(&origin).await})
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
                    if operation == "list" {
                        return crate::cloud::studio_list();
                    }
                    if operation == "comments" {
                        let id = domain::string(&request["projectId"])?;
                        return crate::cloud::studio_comments(id);
                    }
                    if operation == "delete" {
                        let id = domain::string(&request["projectId"])?;
                        return crate::cloud::studio_delete(id);
                    }
                    let draft = crate::publish::simple("get", &json!({"id":request["id"]}))?;
                    let directory = PathBuf::from(domain::string(&draft["directory"])?);
                    let result = match operation.as_str() {
                        "build" => crate::cloud::studio_build(&directory)?,
                        "status" => crate::cloud::studio_status(&directory)?,
                        "push" => crate::cloud::studio_push(&directory, request["server"].as_str().map(str::to_owned))?,
                        "pull" => crate::cloud::studio_pull(&directory)?,
                        "share" => {
                            let action = request["action"].as_str().unwrap_or("create");
                            let comments = request["comments"].as_str();
                            let password = request["password"].as_str();
                            let preserve_password = request["preservePassword"].as_bool().unwrap_or(false);
                            crate::cloud::studio_share(&directory, action, comments, password, preserve_password)?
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

    async fn recent_projects(&self, origin: &str) -> Vec<Value> {
        let open_sessions = self
            .sessions
            .lock()
            .await
            .keys()
            .cloned()
            .collect::<HashSet<_>>();
        self.entries.lock().await.recent(origin, &open_sessions)
    }

    async fn delete_projects(&self, directories: &[PathBuf]) -> Result<usize> {
        let mut targets = Vec::with_capacity(directories.len());
        let mut seen = HashSet::new();
        {
            let entries = self.entries.lock().await;
            for directory in directories {
                let (token, registered) = entries
                    .registered_directory(directory)
                    .with_context(|| format!("Project is not registered in Studio: {}", directory.display()))?;
                let canonical = fs::canonicalize(&registered)
                    .with_context(|| format!("Project directory not found: {}", registered.display()))?;
                if crate::platform::is_link(&fs::symlink_metadata(&registered)?) { bail!("Cannot trash a linked project directory"); }
                validate_deletable_project(&canonical)?;
                if seen.insert(canonical.clone()) {
                    targets.push((token, registered, canonical));
                }
            }
        }
        let mut deleted = 0usize;
        for (token, registered, canonical) in targets {
            let active = self.sessions.lock().await.get(&canonical).cloned();
            if let Some(session) = active {
                session.claim_close(None).await.with_context(|| {
                    format!(
                        "Cannot delete {} while it is busy; finish or cancel active operations first",
                        canonical.display()
                    )
                })?;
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
            }
            let trash_target = canonical.clone();
            tokio::task::spawn_blocking(move || crate::platform::trash_directory(&trash_target))
                .await??;
            let removed = self
                .entries
                .lock()
                .await
                .forget(&[registered, canonical])?;
            remove_preview_caches(&removed);
            remove_preview_caches(std::slice::from_ref(&token));
            deleted += 1;
        }
        Ok(deleted)
    }
}

fn parse_directories(input: &Value) -> Result<Vec<PathBuf>> {
    if let Some(items) = input["directories"].as_array() {
        let mut directories = Vec::with_capacity(items.len());
        for item in items {
            directories.push(PathBuf::from(domain::string(item)?));
        }
        if directories.is_empty() {
            bail!("Select at least one project");
        }
        return Ok(directories);
    }
    Ok(vec![PathBuf::from(domain::string(&input["directory"])?)])
}

fn remove_preview_caches(tokens: &[String]) {
    let Ok(base) = super::super::daemon::directory() else {
        return;
    };
    let previews = base.join("recent-previews");
    for token in tokens {
        let _ = fs::remove_file(previews.join(format!("{token}.png")));
    }
}

fn validate_deletable_project(canonical: &Path) -> Result<()> {
    if !canonical.is_dir() {
        bail!("Project directory not found: {}", canonical.display());
    }
    if canonical.parent().is_none() {
        bail!("Refusing to delete a filesystem root directory");
    }
    if !canonical.join("mh.json").is_file() && !canonical.join("vmg.json").is_file() {
        bail!(
            "Refusing to delete {}: directory does not contain mh.json or vmg.json",
            canonical.display()
        );
    }
    let protected = [
        crate::platform::home().ok(),
        crate::platform::settings_directory().ok(),
        super::super::daemon::directory().ok(),
        std::env::current_dir().ok(),
    ];
    for candidate in protected.into_iter().flatten() {
        let candidate = fs::canonicalize(&candidate).unwrap_or(candidate);
        if candidate.starts_with(canonical) {
            bail!(
                "Refusing to delete protected directory: {}",
                canonical.display()
            );
        }
    }
    Ok(())
}

fn rename_project_on_disk(canonical: &Path, title: &str) -> Result<()> {
    let document_path = canonical.join("document.json");
    let mut document = files::json(&document_path).with_context(|| {
        format!(
            "Could not read document.json in {}",
            canonical.display()
        )
    })?;
    let object = document
        .as_object_mut()
        .context("Project document.json must be a JSON object")?;
    object.insert("title".to_owned(), json!(title));
    files::atomic_json(&document_path, &document)?;
    Ok(())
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
