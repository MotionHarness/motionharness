use super::*;

impl Manager {
    /// Only the registered project may be opened through this capability. Never
    /// retry an API write against a replacement session: its expected versions
    /// and its result belong to the original session.
    pub async fn route_entry(self: &Arc<Self>, token: &str, path: &str, request: Request<Body>) -> Result<Response> {
        let root = self.entries.lock().await.directory(token).context("Unknown project entry")?;
        if request.method() == "POST" && path == "/page" {
            let input: Value = serde_json::from_slice(&to_bytes(request.into_body(), 4096).await?)?;
            let client = input["clientId"].as_str().context("Project page ID required")?;
            uuid::Uuid::parse_str(client).context("Invalid project page ID")?;
            // Match the reaper's lock order. The fallback page must retain the
            // lightweight daemon even when its project cannot be initialized.
            let sessions = self.sessions.lock().await;
            if self.stopping.load(Ordering::SeqCst) { bail!("Daemon is stopping"); }
            let mut entries = self.entries.lock().await;
            let observed = if input["released"] == true { entries.release_page(token, client) }
                else { entries.retain_page(token, client)? };
            drop(entries);
            if observed {
                if let Some(session) = sessions.get(&root) {
                    // This heartbeat also proves the outer project page is
                    // alive, including while its editor is being recovered.
                    let _lease = session.activity.enter(true);
                }
            }
            return Ok(Json(json!({"ok":true})).into_response());
        }
        if request.method() == "POST" && path == "/open" {
            use super::super::daemon::network::StudioAddress;
            let mut result = self.open(&root).await?;
            StudioAddress::receipt(&mut result, &self.origin, StudioAddress::origin(&request, &self.origin));
            return Ok(Json(result).into_response());
        }
        let session = self.sessions.lock().await.get(&root).cloned();
        if request.method() == "GET" && path == "/thumbnail" {
            return Ok(match self.recent_preview(token, session.as_ref()).await {
                Some(bytes) => content("image/png", bytes),
                None => StatusCode::NOT_FOUND.into_response(),
            });
        }
        if request.method() == "GET" && (path == "/" || path.is_empty()) {
            let force_recovery = url::form_urlencoded::parse(request.uri().query().unwrap_or("").as_bytes()).any(|(key,value)|key == "recover" && value == "1");
            if let Some(session) = session.filter(|session| !force_recovery && session.ready.borrow().as_ref().is_some_and(|result| result.is_ok()) && !session.cancel.is_cancelled()) {
                let manager = self.clone();
                let id = token.to_owned();
                let preview_session = session.clone();
                self.operations.spawn(async move {
                    let _ = manager.recent_preview(&id, Some(&preview_session)).await;
                });
                return session.route("/", request).await;
            }
            // Recovery must render even when the project and its Studio bundle cannot build.
            use super::super::daemon::network::StudioAddress;
            let origin = StudioAddress::origin(&request, &self.origin);
            let home_url = self.home_url_at(&origin);
            let prefs = super::user_preferences::read();
            let html = include_str!("../project-entry.html").replace("/* STUDIO_RECOVERY_STYLES */", concat!(
                include_str!("../../../../../packages/studio/src/styles/tokens.css"), "\n",
                include_str!("../../../../../packages/ui/src/styles/tokens.css"), "\n",
                include_str!("../../../../../packages/ui/src/styles/controls.css"), "\n",
                include_str!("../../../../../packages/ui/src/styles/surfaces.css"), "\n",
                include_str!("../../../../../packages/ui/src/styles/corners.css"), "\n",
                include_str!("../../../../../packages/studio/src/styles/recovery.css"),
            )).replace("<!-- STUDIO_BRAND_LOCKUP -->", include_str!("../../../../../packages/studio/src/styles/recovery-brand.html"))
                .replace("STUDIO_THEME", prefs["theme"].as_str().unwrap_or("dark"))
                .replace("STUDIO_LOCALE", prefs["locale"].as_str().unwrap_or(""))
                .replace("STUDIO_PAGE_ID", &uuid::Uuid::new_v4().to_string())
                .replace("STUDIO_HOME_URL", &home_url);
            return Ok(content("text/html", html.into_bytes()));
        }
        let path = if let Some(path) = path.strip_prefix("/session/") {
            let (session_token, route) = path.split_once('/').context("Invalid project session route")?;
            match &session {
                Some(session) if session.token == session_token => format!("/{route}"),
                _ => return Ok((StatusCode::GONE, Json(json!({"error":"Project session changed; reopen the project","code":"SESSION_UNAVAILABLE"}))).into_response()),
            }
        } else {
            // Build reads may use the stable entry; API operations must carry
            // the session identity returned alongside the entry URL.
            if path.starts_with("/api/") { bail!("Use the session API returned by open"); }
            path.to_owned()
        };
        match session {
            Some(session) => session.route(&path, request).await,
            None => Ok((StatusCode::GONE, Json(json!({"error":"Project session is unavailable; reopen the project","code":"SESSION_UNAVAILABLE"}))).into_response()),
        }
    }
}
