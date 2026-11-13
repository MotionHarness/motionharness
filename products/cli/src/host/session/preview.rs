use super::*;
use base64::Engine;
use chromiumoxide::cdp::browser_protocol::page::CaptureScreenshotFormat;
use std::time::Instant;

/// One serialized capture page per project, sharing the session's browser.
/// Source versions reuse loaded assets and ordinary Studio polling brings data
/// edits into the page. Capture still waits for the exact requested revision.
pub(super) struct CapturePage {
    page: Page,
    client: Option<String>,
    version: Value,
    used: Instant,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "requires installed Chrome; run explicitly for capture lifecycle verification"]
    async fn capture_page_expires_without_retiring_the_session_browser() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let root = fs::canonicalize(directory.path())?;
        let session = Arc::new(Session::new(root.clone(), root, "http://127.0.0.1:1", std::sync::Weak::new())?);
        *session.chrome.lock().await = Some(Chrome::launch(session.scratch.path(), &session.cancel).await?);
        let page = session.page(None).await?;
        *session.preview_page.lock().await = Some(CapturePage {
            page, client: None, version: json!(["source", 100, 100]), used: Instant::now(),
        });
        session.release_preview_page(false).await;
        assert!(session.preview_page.lock().await.is_some(), "A recent page stays reusable");
        session.preview_page.lock().await.as_mut().unwrap().used = Instant::now() - Duration::from_secs(61);
        session.release_preview_page(false).await;
        assert!(session.preview_page.lock().await.is_none(), "Idle capture pages release their resources");
        assert!(session.chrome.lock().await.as_ref().unwrap().connected());
        let page = session.page(None).await?;
        assert_eq!(browser::evaluate(&page, "1 + 1".into(), &session.cancel, Duration::from_secs(5)).await?, json!(2));
        *session.preview_page.lock().await = Some(CapturePage {
            page, client: None, version: json!(["source", 100, 100]), used: Instant::now(),
        });
        session.close().await;
        assert!(session.preview_page.lock().await.is_none());
        assert!(session.chrome.lock().await.is_none());
        Ok(())
    }
}

impl Session {
    fn preview_version_changed(&self, initial: &Active, message: &str) -> anyhow::Error {
        let detail = initial.snapshot.first_workspace_difference(&self.root).ok().flatten()
            .map(|path| format!("; current source differs at {path}"))
            .unwrap_or_default();
        super::super::preview::error("preview_version_changed", format!("{message}{detail}"))
    }

    async fn require_preview_version(&self, initial: &Active, epoch: u64) -> Result<()> {
        let current = self.active.read().await.as_ref().is_some_and(|active|
            active.state["buildId"] == initial.state["buildId"]
                && active.state["document"]["revision"] == initial.state["document"]["revision"]);
        if !current || self.source_epoch.load(Ordering::SeqCst) != epoch {
            bail!(self.preview_version_changed(initial, "Source or data changed during preview"));
        }
        Ok(())
    }

    async fn wait_for_preview_frame(&self, page: &Page, ready: &str, initial: &Active, epoch: u64) -> Result<()> {
        // A cached page can catch up to the requested revision, but once the host
        // advances past it the requested frame will never become current.
        let frame = browser::wait_for(page, ready, &self.cancel, Duration::from_secs(30));
        tokio::pin!(frame);
        let mut check = tokio::time::interval(Duration::from_millis(100));
        loop {
            tokio::select! {
                result = &mut frame => { self.require_preview_version(initial, epoch).await?; return result; }
                _ = check.tick() => self.require_preview_version(initial, epoch).await?,
            }
        }
    }

    pub(super) async fn release_preview_page(&self, force: bool) {
        let mut cached = match self.preview_page.try_lock() {
            Ok(cached) => cached,
            Err(_) => return,
        };
        if force || cached.as_ref().is_some_and(|page| page.used.elapsed() >= Duration::from_secs(60)) {
            if let Some(capture) = cached.take() {
                let _ = capture.page.close().await;
                if let Some(client) = capture.client { self.studios.lock().await.release(&client); }
            }
        }
    }
    pub(super) async fn prepare_preview(self: &Arc<Self>) -> Result<()> {
        self.prepare_current().await.map(|_| ()).map_err(|error| {
            let kind = error.downcast_ref::<preparation::PreparationError>()
                .map(|error| error.kind).unwrap_or("source_error");
            super::super::preview::error(&format!("preview_{kind}"), format!("{error:#}"))
        })
    }

    pub(super) async fn capture_preview(self: &Arc<Self>, input: &Value) -> Result<Value> {
        self.prepare_preview().await?;
        let mut cached = self.preview_page.lock().await;
        let initial = self
            .active
            .read()
            .await
            .clone()
            .context("Composition is preparing")?;
        let multiple = input.get("times").is_some();
        let duration = domain::number(&initial.state["document"]["settings"]["duration"])?;
        let times = super::super::preview::times(input, duration)?;
        let sheet = input.get("contactSheet").map(|value| value.as_bool().context("contactSheet must be a boolean")).transpose()?.unwrap_or(false);
        let columns = input.get("columns").map(|value| value.as_u64().context("Contact sheet columns must be an integer from 1 to 8")).transpose()?.unwrap_or(4);
        if sheet && (!multiple || !(1..=8).contains(&columns)) { bail!("A contact sheet requires a preview sequence and 1–8 columns"); }
        let columns = columns.min(times.len() as u64).max(1);
        let format = match input["format"].as_str() {
            Some("jpg" | "jpeg") => CaptureScreenshotFormat::Jpeg,
            Some("png") | None => CaptureScreenshotFormat::Png,
            _ => bail!("Preview output must be PNG or JPEG"),
        };
        if input
            .get("expectedBuildId")
            .is_some_and(|id| *id != initial.state["buildId"])
            || input
                .get("expectedRevision")
                .is_some_and(|revision| *revision != initial.state["document"]["revision"])
        {
            bail!(super::super::preview::error("preview_version_changed", "Work changed before preview"));
        }
        // Studio follows new builds in place, so the capture tab survives source
        // edits; the ready check below still waits for the requested build.
        let version = json!([initial.state["document"]["settings"]["width"], initial.state["document"]["settings"]["height"]]);
        if cached.as_ref().is_some_and(|capture| capture.version != version) {
            if let Some(capture) = cached.take() {
                let _ = capture.page.close().await;
                if let Some(client) = capture.client { self.studios.lock().await.release(&client); }
            }
        }
        let reused = cached.is_some();
        let page = if let Some(capture) = cached.as_ref() { capture.page.clone() } else { self.page(None).await? };
        let mut client = cached.as_ref().and_then(|capture| capture.client.clone());
        // Keep ownership even if an HTTP capture future is dropped mid-load.
        // An incomplete page never qualifies for reuse and still expires idle.
        if !reused {
            *cached = Some(CapturePage { page: page.clone(), client: None, version: Value::Null, used: Instant::now() });
        }
        let mut frames = Vec::new();
        let epoch = self.source_epoch.load(Ordering::SeqCst);
        let result=async{
            if !reused {
            let width=(domain::number(&initial.state["document"]["settings"]["width"])? as i64+400).max(1280);
            let height=(domain::number(&initial.state["document"]["settings"]["height"])? as i64+250).max(900);
            browser::viewport(&page,width,height).await?;
            page.goto(format!("{}/?telemetry=preview",self.url)).await?;
            browser::wait_for(&page,"document.querySelector('input[aria-label=\"Time (seconds)\"]')",&self.cancel,Duration::from_secs(30)).await?;
            client=browser::evaluate(&page,"document.querySelector('meta[name=\"mh-client\"]').content".into(),&self.cancel,Duration::from_secs(5)).await?.as_str().map(str::to_owned);
            if let Some(capture) = cached.as_mut() { capture.client = client.clone(); }
            // The independent preview tab can inherit a completed export dialog.
            // Dismiss it normally in this temporary tab so its focus trap does
            // not intercept timeline keys; the user's Studio tab is untouched.
            let close_export = "[data-testid=\"export-dialog-close\"]";
            if browser::evaluate(&page,format!("Boolean(document.querySelector({}))",serde_json::to_string(close_export)?),&self.cancel,Duration::from_secs(5)).await? == true {
                // The dialog can still be moving during its entrance animation.
                // Focus and activate the real button without relying on moving
                // screen coordinates; preserve the normal close/focus behavior.
                page.find_element(close_export).await?.focus().await?.press_key("Enter").await?;
                // Closing releases the focus trap before the exit animation
                // finishes. Wait for the UI overlay to unmount so its pixels
                // cannot tint or cover the composition screenshot.
                browser::wait_for(&page, "!document.querySelector('[data-slot=\"dialog-overlay\"]') && !document.querySelector('[data-testid=\"export-dialog-close\"]')", &self.cancel, Duration::from_secs(5)).await?;
            }
            // Screenshots clip a rectangle, so sibling editor overlays would
            // otherwise be burned into authored pixels despite living outside
            // the composition DOM. Hide chrome only in this owned capture tab.
            browser::evaluate(&page,"(() => { const style=document.createElement('style'); style.textContent='[data-studio-canvas-tools], [data-studio-canvas-overlay], [data-studio-canvas-overlay] * { visibility: hidden !important; }'; document.head.appendChild(style); return true; })()".into(),&self.cancel,Duration::from_secs(5)).await?;
            }
            if sheet {
                let width = domain::number(&initial.state["document"]["settings"]["width"])?;
                let height = domain::number(&initial.state["document"]["settings"]["height"])?;
                let rows = times.len().div_ceil(columns as usize);
                browser::evaluate(&page, format!("(() => {{ const canvas = document.createElement('canvas'); canvas.width = {} * 480; canvas.height = {} * (Math.round(480 * {} / {}) + 32); const ctx = canvas.getContext('2d'); ctx.fillStyle = '#eee'; ctx.fillRect(0,0,canvas.width,canvas.height); globalThis.__mhContactSheet = canvas; return true; }})()",columns,rows,height,width), &self.cancel, Duration::from_secs(5)).await?;
            }
            for (index, time) in times.iter().copied().enumerate() {
            self.require_preview_version(&initial,epoch).await?;
            browser::evaluate(&page,format!("(() => {{ const input=document.querySelector('input[aria-label=\"Time (seconds)\"]'); input.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,{}); input.dispatchEvent(new Event('input',{{bubbles:true}})); return true; }})()",serde_json::to_string(&time.to_string())?),&self.cancel,Duration::from_secs(5)).await?;
            page.find_element("input[aria-label=\"Time (seconds)\"]").await?.press_key("Enter").await?;
            let ready=format!("document.querySelector('main')?.hasAttribute('data-preview-error') || (document.querySelector('main')?.getAttribute('data-preview-current') === 'true' && document.querySelector('main')?.getAttribute('data-preview-build-id') === {} && Number(document.querySelector('main')?.getAttribute('data-preview-revision')) === {} && Math.abs(Number(document.querySelector('main')?.getAttribute('data-preview-time'))-{})<1e-9)",serde_json::to_string(&initial.state["buildId"])?,initial.state["document"]["revision"],time);
            self.wait_for_preview_frame(&page,&ready,&initial,epoch).await?;
            let error=page.find_element("main").await?.attribute("data-preview-error").await?;
            if let Some(error)=error{bail!("{error}");}
            browser::evaluate(&page,"(async () => { const stage=document.querySelector('[data-testid=\"composition-stage\"]'); await Promise.all([...stage.querySelectorAll('img')].map(image=>image.decode())); await document.fonts.ready; return true; })()".into(),&self.cancel,Duration::from_secs(15)).await?;
            let stage=page.find_element("[data-testid=\"composition-stage\"]").await?;
            // Standard owns its scene DOM on another site. Clip its outer
            // iframe in this page; Pro still exposes its viewport directly.
            let surface = if initial.state["projectType"] == "standard" {
                "[data-testid=\"composition-stage\"] iframe[data-mh-preview]"
            } else {
                "[data-testid=\"composition-stage\"] [data-mh-viewport]"
            };
            let bytes=page.find_element(surface).await?.screenshot(format.clone()).await?;
            if stage.attribute("data-gesture-active").await?.as_deref()==Some("true"){bail!("Canvas gesture is not saved yet; request a preview after it finishes");}
            let receipt=browser::evaluate(&page,"(() => {const root=document.querySelector('main');return {buildId:root.getAttribute('data-preview-build-id'),revision:Number(root.getAttribute('data-preview-revision')),time:Number(root.getAttribute('data-preview-time'))};})()".into(),&self.cancel,Duration::from_secs(5)).await?;
            let current=self.state().await?;
            if initial.state["buildId"]!=current["buildId"]||initial.state["document"]["revision"]!=current["document"]["revision"]||receipt["buildId"]!=current["buildId"]||receipt["revision"]!=current["document"]["revision"]{bail!(self.preview_version_changed(&initial, "Work changed during preview; request a new preview"));}
            if !initial.snapshot.matches_workspace(&self.root)? { bail!(self.preview_version_changed(&initial, "Source changed during preview; request a new preview")); }
            if (domain::number(&receipt["time"])? - time).abs() >= 1e-9 { bail!(super::super::preview::error("preview_version_changed", "Displayed time changed during preview; request a new preview")); }
            if self.cancel.is_cancelled(){bail!(super::super::preview::error("preview_cancelled", "Preview cancelled"));}
            let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
            if sheet {
                let label = serde_json::to_string(&format!("{} · {time} s", index + 1))?;
                browser::evaluate(&page,format!("(async () => {{ const image = new Image(); image.src = 'data:image/png;base64,{}'; await image.decode(); const canvas = globalThis.__mhContactSheet, ctx = canvas.getContext('2d'), h = Math.round(480 * image.height / image.width), x = ({} % {}) * 480, y = Math.floor({} / {}) * (h + 32); ctx.fillStyle = '#fff'; ctx.fillRect(x,y,480,32); ctx.fillStyle = '#111'; ctx.font = '18px Arial'; ctx.fillText({},x + 10,y + 23); ctx.drawImage(image,x,y + 32,480,h); return true; }})()",encoded,index,columns,index,columns,label),&self.cancel,Duration::from_secs(15)).await?;
            }
            let mut result=json!({"base64":encoded,"time":time,"displayed":true,"buildId":current["buildId"],"revision":current["document"]["revision"],"currentSource":current["sourceCurrent"],"currentData":current.get("documentConflict").is_none()});
            for key in ["error","documentConflict"]{if let Some(value)=current.get(key){result[key]=value.clone();}}
            if current["sourceCurrent"] != true || current.get("documentConflict").is_some() || self.source_epoch.load(Ordering::SeqCst) != epoch { bail!(self.preview_version_changed(&initial, "Source or data changed during preview; request a new preview")); }
            if multiple { result["index"] = json!(index); }
            frames.push(result);
            }
            let contact_sheet = if sheet {
                browser::evaluate(&page,"(() => { const canvas = globalThis.__mhContactSheet; return {base64: canvas.toDataURL('image/png').split(',')[1], width:canvas.width, height:canvas.height}; })()".into(),&self.cancel,Duration::from_secs(15)).await?
            } else { Value::Null };
            let final_state = self.state().await?;
            if final_state["buildId"] != initial.state["buildId"]
                || final_state["document"]["revision"] != initial.state["document"]["revision"]
                || !initial.snapshot.matches_workspace(&self.root)? {
                bail!(self.preview_version_changed(&initial, "Work changed during preview; request a new preview"));
            }
            Ok::<Value, anyhow::Error>(contact_sheet)
        }.await;
        if result.is_ok() {
            *cached = Some(CapturePage { page, client, version, used: Instant::now() });
        } else {
            cached.take();
            let _ = page.close().await;
            if let Some(client) = client { self.studios.lock().await.release(&client); }
        }
        if multiple {
            let (contact_sheet, error, error_code) = match result {
                Ok(sheet) => (sheet, None, None),
                Err(error) => (Value::Null, Some(format!("{error:#}")), Some(super::super::preview::error_code(&error).unwrap_or("preview_failed").to_owned())),
            };
            Ok(json!({"complete":error.is_none(),"status":if error.is_none(){"completed"}else{"failed"},
                "requestedTimes":times,"frames":frames,"contactSheet":contact_sheet,"buildId":initial.state["buildId"],"revision":initial.state["document"]["revision"],"error":error,"errorCode":error_code}))
        } else {
            result?;
            frames.pop().context("Preview returned no frame")
        }
    }
}
