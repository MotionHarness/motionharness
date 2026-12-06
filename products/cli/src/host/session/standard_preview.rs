use super::*;

impl Session {
    /// Read-only cross-site surface. It has no Studio API or project controls.
    pub(in crate::host) async fn standard_preview_route(&self, path: &str, parent_origin: &str, headers: &axum::http::HeaderMap) -> Result<Response> {
        if self.cancel.is_cancelled() { bail!("Session is closing"); }
        if self.is_publication_preview() {
            if path == "/preview/publication" {
                // The browser only gets the immutable scene data. Keep home actions
                // and the publishing session's write API on the Studio origin.
                let active = self.active.read().await;
                let state = &active.as_ref().context("Publication preview is preparing")?.state;
                let state_json = serde_json::to_string(&json!({
                    "document": state["document"], "schema": state["schema"],
                    "projectType": state["projectType"], "buildId": state["buildId"],
                    "generation": state["generation"], "styles": state["styles"],
                    "sourceAssets": state["sourceAssets"], "sourceCurrent": true
                }))?.replace('<', "\\u003c");
                let metas = format!(r#"<meta name="mh-parent-origin" content="{parent_origin}"><script id="mh-publication-state" type="application/json">{state_json}</script>"#);
                let mut response = content("text/html", self.html(Some(state), Some("view"), &metas).await?.into_bytes());
                response.headers_mut().insert("content-security-policy", format!("frame-ancestors {parent_origin}").parse()?);
                response.headers_mut().insert(header::CACHE_CONTROL, "no-store".parse()?);
                return Ok(response);
            }
            if let Some(path) = path.strip_prefix("/platform/") {
                return serve_file(&self.scratch.path().join("platform"), path).await;
            }
            if let Some(hash) = path.strip_prefix("/preview/assets/") {
                return self.original_asset(hash, &axum::http::Method::GET, headers).await;
            }
        }
        if let Some(path) = path.strip_prefix("/build/") {
            let (generation, file) = path.split_once('/').context("Invalid preview build path")?;
            let directory = self.builds.read().await.get(generation).cloned().context("Preview build expired")?;
            return serve_file(&directory, file).await;
        }
        if let Some(generation) = path.strip_prefix("/preview/frame/") {
            return self.preview_frame_page(generation, true).await;
        }
        let generation = path.strip_prefix("/preview/").context("Unknown preview route")?;
        if !self.builds.read().await.contains_key(generation) { bail!("Preview build expired"); }
        let body = format!(r#"<!doctype html><html><head><meta charset="utf-8"><meta name="mh-base" content="{}"><meta name="mh-parent-origin" content="{parent_origin}"><title>MotionHarness Preview</title><style>html,body,#root{{width:100%;height:100%;margin:0;overflow:hidden;background:transparent}}</style></head><body><div id="root"></div><script type="module" src="{}/build/{generation}/preview.js"></script></body></html>"#, self.base, self.base);
        let mut response = content("text/html", body.into_bytes());
        response.headers_mut().insert("content-security-policy", format!("frame-ancestors 'self' {parent_origin}").parse()?);
        response.headers_mut().insert(header::CACHE_CONTROL, "no-store".parse()?);
        Ok(response)
    }
}
