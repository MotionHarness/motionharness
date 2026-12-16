use super::*;
use base64::Engine as _;
use mh_frame_runtime::CaptureFormat;
use std::time::Instant;

pub(super) struct CapturePage {
    page: Page,
    loaded: Option<(String, i64, i64)>,
    used: Instant,
}

impl CapturePage {
    pub(super) async fn close(self) {
        let _ = self.page.close().await;
    }
}

const COMPOSITION_CAPTURE_BRIDGE: &str = r#"<script>
globalThis.__mhFrameConnect = bridge => {
  let serial = 0;
  globalThis.__mhCaptureFrame = time => new Promise((resolve, reject) => {
    const requestId = ++serial;
    globalThis.__mhFrameReady = receipt => { if (receipt.requestId === requestId) resolve(receipt); };
    globalThis.__mhFrameFailed = message => reject(new Error(message));
    const {sourceAssets, ...target} = globalThis.__mhCaptureTarget;
    const api = document.querySelector('meta[name="mh-api"]').content;
    bridge.update({...target, time, requestId, source: {
      assets: sourceAssets,
      assetUrl: reference => new URL(api + '/assets/' + reference.$asset, location.href).href,
    }});
  });
  addEventListener('pagehide', () => { void bridge.dispose(); }, {once:true});
};
</script>"#;

fn standard_prepare_frame_expression(time: f64, values: Option<&Value>) -> Result<String> {
    if let Some(values) = values.filter(|value| value.is_object()) {
        let values = serde_json::to_string(values)?;
        Ok(format!(
            "(async () => {{ await globalThis.__mhMount; await globalThis.__mhStandard.prepareFrame({time}, false, {values}); return {{buildId:globalThis.__mhBuildId,time:{time}}}; }})()"
        ))
    } else {
        Ok(format!(
            "(async () => {{ await globalThis.__mhMount; await globalThis.__mhStandard.prepareFrame({time}); return {{buildId:globalThis.__mhBuildId,time:{time}}}; }})()"
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn standard_preview_expression_passes_values_only_when_declared() -> Result<()> {
        assert_eq!(
            standard_prepare_frame_expression(0.5, None)?,
            "(async () => { await globalThis.__mhMount; await globalThis.__mhStandard.prepareFrame(0.5); return {buildId:globalThis.__mhBuildId,time:0.5}; })()"
        );
        assert_eq!(
            standard_prepare_frame_expression(0.5, Some(&Value::Null))?,
            "(async () => { await globalThis.__mhMount; await globalThis.__mhStandard.prepareFrame(0.5); return {buildId:globalThis.__mhBuildId,time:0.5}; })()"
        );
        let expression = standard_prepare_frame_expression(1.25, Some(&json!({"title": "Hello", "count": 2})))?;
        assert!(expression.contains("prepareFrame(1.25, false, {\"count\":2,\"title\":\"Hello\"})")
            || expression.contains("prepareFrame(1.25, false, {\"title\":\"Hello\",\"count\":2})"), "{expression}");
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires installed Chrome; run explicitly for capture lifecycle verification"]
    async fn capture_page_expires_without_retiring_the_session_browser() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let root = fs::canonicalize(directory.path())?;
        let session = Arc::new(Session::new(root.clone(), root, "http://127.0.0.1:1", std::sync::Weak::new())?);
        *session.chrome.lock().await = Some(Chrome::launch(session.scratch.path(), &session.cancel).await?);
        let page = session.page(None).await?;
        *session.preview_page.lock().await = Some(CapturePage {
            page, loaded: None, used: Instant::now(),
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
            page, loaded: None, used: Instant::now(),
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
                && active.state["generation"] == initial.state["generation"]
                && active.state["document"]["revision"] == initial.state["document"]["revision"]);
        if !current || self.source_epoch.load(Ordering::SeqCst) != epoch {
            bail!(self.preview_version_changed(initial, "Source or data changed during preview"));
        }
        Ok(())
    }

    async fn render_preview_frame(&self, page: &Page, expression: String, initial: &Active, epoch: u64) -> Result<Value> {
        let frame = browser::evaluate(page, expression, &self.cancel, Duration::from_secs(30));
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
                capture.close().await;
            }
        }
    }

    pub(super) async fn preview_frame_page(&self, generation: &str, standard: bool) -> Result<Response> {
        let (state, values) = {
            let current = self.active.read().await;
            let state = &current.as_ref().context("Composition is preparing")?.state;
            if state["generation"].as_str() != Some(generation) || (state["projectType"] == "standard") != standard {
                bail!("Preview frame version is no longer available");
            }
            (
                json!({"generation":generation,"styles":state["styles"],"schema":{"projectType":state["projectType"]}}),
                standard.then(|| state["document"].get("values").filter(|value| value.is_object()).cloned()).flatten(),
            )
        };
        let base = if standard { format!("{}/preview/{generation}", self.base) } else { format!("{}/", self.base) };
        let bridge = if standard { "" } else { COMPOSITION_CAPTURE_BRIDGE };
        let values_script = match values {
            Some(values) => format!(
                r#"<script id="mh-standard-values" type="application/json">{}</script>"#,
                serde_json::to_string(&values)?.replace('<', "\\u003c")
            ),
            None => String::new(),
        };
        let metas = format!("<base href=\"{base}\">{values_script}{bridge}");
        Ok(content("text/html", self.html(Some(&state), Some("frame"), &metas).await?.into_bytes()))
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
            Some("jpg" | "jpeg") => CaptureFormat::Jpeg { quality: 90 },
            Some("png") | None => CaptureFormat::Png,
            _ => bail!("Preview output must be PNG or JPEG"),
        };
        let mime = if matches!(format, CaptureFormat::Jpeg { .. }) { "image/jpeg" } else { "image/png" };
        if input
            .get("expectedBuildId")
            .is_some_and(|id| *id != initial.state["buildId"])
            || input
                .get("expectedRevision")
                .is_some_and(|revision| *revision != initial.state["document"]["revision"])
        {
            bail!(super::super::preview::error("preview_version_changed", "Work changed before preview"));
        }
        let width = domain::number(&initial.state["document"]["settings"]["width"])? as i64;
        let height = domain::number(&initial.state["document"]["settings"]["height"])? as i64;
        let generation = domain::string(&initial.state["generation"])?;
        let key = (generation.to_owned(), width, height);
        let standard = initial.state["projectType"] == "standard";
        if cached.is_none() {
            *cached = Some(CapturePage { page: self.page(None).await?, loaded: None, used: Instant::now() });
        }
        let capture = cached.as_mut().unwrap();
        let page = capture.page.clone();
        let loaded = capture.loaded.take();
        capture.used = Instant::now();
        let mut frames = Vec::new();
        let epoch = self.source_epoch.load(Ordering::SeqCst);
        let result=async{
            if loaded.as_ref() != Some(&key) {
                if !loaded.as_ref().is_some_and(|(_, w, h)| (*w, *h) == (width, height)) {
                    browser::viewport(&page, width, height).await?;
                }
                let url = if standard { self.url.replacen("http://127.0.0.1:", "http://localhost:", 1) } else { self.url.clone() };
                page.goto(format!("{url}/preview/frame/{generation}")).await?;
                self.require_preview_version(&initial, epoch).await?;
                browser::wait_for(&page, "globalThis.__mhMount", &self.cancel, Duration::from_secs(30)).await?;
            }
            if !standard {
                let target = json!({"document":initial.state["document"],"schema":initial.state["schema"],
                    "sourceAssets":initial.state["sourceAssets"],"buildId":initial.state["buildId"],
                    "generation":generation,"draft":false,"pixelRatio":1});
                browser::evaluate(&page, format!("(globalThis.__mhCaptureTarget = {target}, true)"), &self.cancel, Duration::from_secs(5)).await?;
            }
            if sheet {
                let width = domain::number(&initial.state["document"]["settings"]["width"])?;
                let height = domain::number(&initial.state["document"]["settings"]["height"])?;
                let rows = times.len().div_ceil(columns as usize);
                browser::evaluate(&page, format!("(() => {{ const canvas = document.createElement('canvas'); canvas.width = {} * 480; canvas.height = {} * (Math.round(480 * {} / {}) + 32); const ctx = canvas.getContext('2d'); ctx.fillStyle = '#eee'; ctx.fillRect(0,0,canvas.width,canvas.height); globalThis.__mhContactSheet = canvas; return true; }})()",columns,rows,height,width), &self.cancel, Duration::from_secs(5)).await?;
            }
            for (index, time) in times.iter().copied().enumerate() {
                self.require_preview_version(&initial,epoch).await?;
                let expression = if standard {
                    standard_prepare_frame_expression(time, initial.state["document"].get("values").filter(|_| index == 0))?
                } else {
                    format!("(async () => {{ await globalThis.__mhMount; return globalThis.__mhCaptureFrame({time}); }})()")
                };
                let receipt = self.render_preview_frame(&page, expression, &initial, epoch).await?;
                if receipt["buildId"] != initial.state["buildId"] || (!standard &&
                    (receipt["generation"] != initial.state["generation"] || receipt["revision"] != initial.state["document"]["revision"] || receipt["draft"] != false)) {
                    bail!(self.preview_version_changed(&initial, "Preview returned a frame from a different version"));
                }
                if (domain::number(&receipt["time"])? - time).abs() >= 1e-9 { bail!(super::super::preview::error("preview_version_changed", "Displayed time changed during preview; request a new preview")); }
                let shot = page.capture_screenshot_bytes(width as u32, height as u32, format, false, None).await?;
                let mut encoded = base64::engine::general_purpose::STANDARD.encode(shot);
                if let Some(overlay) = input.get("markerOverlay").filter(|value| value.is_object()) {
                    let helper = include_str!("marker_overlay.js");
                    let out_format = if matches!(format, CaptureFormat::Jpeg { .. }) { "jpg" } else { "png" };
                    let expr = format!(
                        "({helper})({}, {}, {}, {}, {})",
                        serde_json::to_string(&encoded)?,
                        serde_json::to_string(mime)?,
                        serde_json::to_string(overlay)?,
                        width,
                        serde_json::to_string(out_format)?
                    );
                    let composited = browser::evaluate(&page, expr, &self.cancel, Duration::from_secs(15)).await?;
                    encoded = composited.as_str().context("Marker overlay capture returned no image")?.to_owned();
                }
                self.require_preview_version(&initial, epoch).await?;
                let current=self.state().await?;
                if initial.state["buildId"]!=current["buildId"]||initial.state["document"]["revision"]!=current["document"]["revision"]{bail!(self.preview_version_changed(&initial, "Work changed during preview; request a new preview"));}
                if !initial.snapshot.matches_workspace(&self.root)? { bail!(self.preview_version_changed(&initial, "Source changed during preview; request a new preview")); }
                if self.cancel.is_cancelled(){bail!(super::super::preview::error("preview_cancelled", "Preview cancelled"));}
                if sheet {
                    let label = serde_json::to_string(&format!("{} · {time} s", index + 1))?;
                    browser::evaluate(&page,format!("(async () => {{ const image = new Image(); image.src = 'data:{mime};base64,{}'; await image.decode(); const canvas = globalThis.__mhContactSheet, ctx = canvas.getContext('2d'), h = Math.round(480 * image.height / image.width), x = ({} % {}) * 480, y = Math.floor({} / {}) * (h + 32); ctx.fillStyle = '#fff'; ctx.fillRect(x,y,480,32); ctx.fillStyle = '#111'; ctx.font = '18px Arial'; ctx.fillText({},x + 10,y + 23); ctx.drawImage(image,x,y + 32,480,h); return true; }})()",encoded,index,columns,index,columns,label),&self.cancel,Duration::from_secs(15)).await?;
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
                || final_state["generation"] != initial.state["generation"]
                || final_state["document"]["revision"] != initial.state["document"]["revision"]
                || !initial.snapshot.matches_workspace(&self.root)? {
                bail!(self.preview_version_changed(&initial, "Work changed during preview; request a new preview"));
            }
            Ok::<Value, anyhow::Error>(contact_sheet)
        }.await;
        if result.is_ok() {
            *cached = Some(CapturePage { page, loaded: Some(key), used: Instant::now() });
        } else {
            cached.take();
            let _ = page.close().await;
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
