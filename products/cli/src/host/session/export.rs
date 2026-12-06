use super::*;
use chromiumoxide::cdp::browser_protocol::{
    emulation::{SetPageScaleFactorParams, SetDefaultBackgroundColorOverrideParams},
    dom::Rgba,
};
use futures::StreamExt;
use std::time::Instant;
use tokio::io::AsyncWriteExt;

/// Total output pixels of all worker windows (two 4K frames). The coordinator
/// queue additionally holds up to MAX_CAPTURE_QUEUE_DEPTH decoded frames.
const WORKER_PIXEL_BUDGET: f64 = 3840.0 * 2160.0 * 2.0;

/// Capture workers for one export, each in its own browser process. Every
/// sequence format captures in parallel; the encoder still receives frames in
/// order. Without `MH_EXPORT_WORKERS`: two uncapped workers, or about one per
/// four logical CPUs (at least two) with the frame limit, bounded by frames and
/// total output pixels. An uncapped browser draws each captured frame twice,
/// so a third one already competed for the GPU and slowed exports (measured on
/// macOS: 20 s at 1080x1920 took 8.5 s with two uncapped workers, 12.6 s with three).
fn capture_workers(format: Option<&str>, frames: u64, width: f64, height: f64, cores: usize, configured: Option<usize>, unlimited: bool) -> usize {
    if frames <= 1 || !matches!(format, Some("mp4" | "mov" | "gif" | "webp" | "apng" | "png-sequence")) {
        return 1;
    }
    configured.unwrap_or(if unlimited { 2 } else { (cores / 4).max(2) })
        .min(cores)
        .min(crate::host::exports::MAX_CAPTURE_CONCURRENCY)
        .min((WORKER_PIXEL_BUDGET / (width * height).max(1.0)) as usize)
        .min(frames as usize)
        .max(1)
}

/// Refuse an export that cannot fit before it renders for minutes. The encoder
/// output and the published artifact share the project's `.mh` volume.
fn check_free_space(available: u64, plan: &Value, location: &Path) -> Result<()> {
    let Some(estimate) = plan["estimatedBytes"].as_f64() else { return Ok(()) };
    let needed = estimate * 1.1 + 64.0 * 1024.0 * 1024.0;
    if (available as f64) < needed {
        let mov = if plan["request"]["format"] == "mov" { ", or use a .zip PNG sequence for a transparent overlay" } else { "" };
        bail!("Not enough free disk space for this export: about {:.1} GB needed on the drive of {}, {:.1} GB free. Free some space, or export a shorter range or a smaller size{mov}",
            needed / 1e9, location.display(), available as f64 / 1e9);
    }
    Ok(())
}

/// How export browsers pace frames. Without Chromium's 60 Hz limit each
/// screenshot no longer waits about three frame intervals. With software
/// compositing, unlimited frames redraw costly effects and slow exports, so the
/// automatic choice follows Chromium's GPU report for the browser executable.
enum FramePacing {
    Configured(bool),
    Learned(PathBuf, bool),
    Unknown(PathBuf),
}
impl FramePacing {
    fn unlimited(&self) -> bool {
        matches!(self, Self::Configured(true) | Self::Learned(_, true))
    }
}

/// Learned per browser executable while this daemon runs.
static FRAME_PACING: std::sync::Mutex<std::collections::BTreeMap<PathBuf, bool>> =
    std::sync::Mutex::new(std::collections::BTreeMap::new());

fn remember_frame_pacing(executable: PathBuf, unlimited: bool) {
    FRAME_PACING.lock().unwrap_or_else(|error| error.into_inner()).insert(executable, unlimited);
}

/// `MH_EXPORT_FRAME_RATE_LIMIT`: `on` keeps Chromium's pacing, `off` removes it,
/// unset or `auto` removes it when Chromium reports hardware compositing.
fn configured_frame_pacing(value: Option<&str>) -> Result<Option<bool>> {
    match value.map(str::trim) {
        None | Some("" | "auto") => Ok(None),
        Some("on") => Ok(Some(false)),
        Some("off") => Ok(Some(true)),
        Some(other) => bail!("MH_EXPORT_FRAME_RATE_LIMIT must be auto, on or off, not {other}"),
    }
}

/// The caller has already joined the renderer process and all file writers.
/// Persistence failures cannot make those completed workers busy again.
fn finish_supervised_export(exports: &mut super::super::exports::Exports, exporting: &AtomicBool,
    id: &str, result: &Value, verification: Result<()>) -> Result<Value> {
    let finished = exports.finish(id, result, verification);
    exporting.store(false, Ordering::SeqCst);
    finished
}

// A preview is an ordinary immutable export job with the same renderer, export slot,
// cancellation and artifact lifecycle. Keep the original shutter bounds when
// selecting one frame or a short interval from the middle of an export range.
fn preview_request(settings: &Value, request: &Value, preview: &Value) -> Result<(Value, Value)> {
    let plan = domain::export_plan::plan(settings, request)?;
    let mut request = plan["request"].clone();
    if preview.is_null() { return Ok((request, Value::Null)); }
    if !preview.as_object().is_some_and(|object| object.len() == 2 && object.keys().all(|key| ["kind", "time"].contains(&key.as_str()))) {
        bail!("Export preview requires kind and time");
    }
    let kind = preview["kind"].as_str().context("Invalid export preview kind")?;
    if !["frame", "clip"].contains(&kind) { bail!("Export preview kind must be frame or clip"); }
    let duration = domain::number(&settings["duration"])?;
    let (lower, upper) = if request["format"] == "png" { (0.0, duration) }
        else { (domain::number(&request["start"])? , (domain::number(&request["start"])? + domain::number(&request["duration"])?).min(duration)) };
    let time = domain::number(&preview["time"])?;
    if time < lower || time > upper || kind == "clip" && time >= upper { bail!("Preview time must lie inside the selected export range"); }
    let original=request["format"].as_str().context("Missing format")?.to_owned();
    if original=="wav" && kind=="frame" { bail!("Audio-only output has no frame preview"); }
    let target=if kind=="frame" {"png"} else {match original.as_str() {
        "gif"=>"gif","webp"=>"webp","apng"|"png-sequence"=>"apng","wav"=>"wav",_=>"mp4",
    }};
    request["format"]=json!(target);
    if target=="mp4" {
        if original!="mp4" {request["codec"]=json!("h264");}
        request["alpha"]=json!("none");
    } else {request.as_object_mut().unwrap().remove("codec");}
    request["start"] = json!(time);
    request["duration"] = json!(if kind == "frame" {1.0 / domain::number(&request["fps"])?} else {(upper - time).min(1.0)});
    Ok((request, json!({"kind":kind,"time":time,"rangeStart":lower,"rangeEnd":upper})))
}

/// Telemetry fact for how much of the timeline an export samples. A single
/// sample is a still; otherwise the planned range is compared with the work.
fn export_range(plan: &Value, composition_duration: Option<f64>) -> Option<&'static str> {
    if plan["frameCount"].as_f64() == Some(1.0) { return Some("frame"); }
    let start = plan["request"]["start"].as_f64()?;
    let end = start + plan["request"]["duration"].as_f64()?;
    let total = composition_duration?;
    let tolerance = 1e-6 * total.max(1.0);
    Some(if start <= tolerance && end >= total - tolerance { "full" } else { "partial" })
}

fn export_kind(format: &str, frame_count: Option<f64>) -> &'static str {
    match format {
        "wav" => "audio",
        "png" => "image",
        "mp4" | "mov" => "video",
        "png-sequence" => "sequence",
        _ if frame_count == Some(1.0) => "image",
        _ => "animation",
    }
}

fn export_purpose(input: &Value, source: &str, plan: &Value, total: Option<f64>) -> &'static str {
    match input["preview"]["kind"].as_str() {
        Some("frame") => return "preview_frame",
        Some("clip") => return "preview_clip",
        _ => {},
    }
    if input["owner"].as_str().is_some_and(|owner| owner.starts_with("bridge-davinci:")) {
        return "bridge";
    }
    // Range and temporary destinations are heuristics, not proof of user intent.
    let partial = plan["request"]["format"] != "png" && total.is_some_and(|total| {
        let tolerance = 1e-6 * total.max(1.0);
        let start = plan["request"]["start"].as_f64().unwrap_or(0.0);
        let end = start + plan["request"]["duration"].as_f64().unwrap_or(total);
        start > tolerance || end < total - tolerance
    });
    if (input["temporaryOutput"] == true && source == "cli") || partial { "check" } else { "delivery" }
}

impl Session {
    pub(super) async fn verify_export(&self, id: &str) -> Result<()> {
        let inputs = self.exports.lock().await.job(id)?.inputs.originals.clone();
        let assets = self.assets.lock().await;
        for reference in &inputs {
            assets.verify(reference).context("Original asset is unavailable for export")?;
        }
        Ok(())
    }
    pub(super) async fn export_route(
        self: &Arc<Self>,
        path: &str,
        request: Request<Body>,
    ) -> Result<Response> {
        let method = request.method().as_str().to_owned();
        if path == "/api/exports/capabilities" {
            if method != "GET" { bail!("GET required"); }
            return Ok(Json(super::super::encoders::capabilities(self.scratch.path()).await).into_response());
        }
        if let Some(route) = path.strip_prefix("/export/") {
            let worker = route.ends_with("/frame");
            let id = route.strip_suffix("/frame").unwrap_or(route);
            let (snapshot, runner) = {
                let exports = self.exports.lock().await;
                let job = exports.job(id)?;
                (job.snapshot.clone(), job.runner.clone().context("Export renderer is not initialized")?)
            };
            return Ok(content(
                "text/html",
                self.html(
                    Some(&snapshot),
                    Some("export"),
                    &format!("<meta name=\"mh-export\" content=\"{id}\"><meta name=\"mh-runner\" content=\"{runner}\">{}", if worker {"<meta name=\"mh-export-worker\">"} else {""}),
                )
                .await?
                .into_bytes(),
            ));
        }
        if path == "/api/exports/prepare" {
            if method != "POST" { bail!("POST required"); }
            // Even this control request carries a body. Dropping it before a
            // fast response can reset the Windows loopback connection.
            let _ = tokio::select! { result = to_bytes(request.into_body(), 64 * 1024) => result?, _ = self.cancel.cancelled() => bail!("Session is closing") };
            return Ok(Json(self.prepare_current().await?).into_response());
        }
        if path == "/api/exports/start" || path == "/api/exports/plan" {
            let request_started=Instant::now();
            if method != "POST" {
                bail!("POST required");
            }
            let source = if request.headers().get("x-mh-source").is_some_and(|value| value == "cli") { "cli" } else { "studio" };
            let bytes = tokio::select! { result = to_bytes(request.into_body(), 1024 * 1024) => result?, _ = self.cancel.cancelled() => bail!("Session is closing") };
            let input: Value = serde_json::from_slice(&bytes)?;
            let telemetry_parent = input["parentOperationId"].as_str().filter(|id| uuid::Uuid::parse_str(id).is_ok()).map(str::to_owned);
            let _guard = self.mutation.lock().await;
            if self.cancel.is_cancelled() { bail!("Session is closing"); }
            self.assert_writer().await?;
            let active = {
                let guard = self.active.read().await;
                let active = guard.as_ref().context("Composition is preparing")?;
                if input["expectedRevision"] != active.state["document"]["revision"]
                    || input["expectedBuildId"] != active.state["buildId"]
                    || input.get("expectedSourceHash").is_some_and(|hash| *hash != active.state["sourceHash"]) {
                    bail!("Work changed before export");
                }
                if path.ends_with("/plan") {
                    return Ok(Json(domain::export_plan::plan(&active.state["document"]["settings"], &input["request"])?).into_response());
                }
                active.clone()
            };
            self.studios.lock().await.assert_idle()?;
            self.current_runtime(&active).await.context("Work changed before export; retry against the current workspace")?;
            if active.state["recovered"] == true { bail!("Export requires the current runnable workspace"); }
            recovery::verified_document_stamp(&self.root, &active.document_hash, None)?
                .context("Export requires the current runnable workspace")?;
            let mut snapshot = active.state;
            let (export_request, preview) = preview_request(&snapshot["document"]["settings"], &input["request"], &input["preview"])?;
            let state_directory = self.root.join(".mh");
            if let Ok(available) = fs2::available_space(&state_directory) {
                check_free_space(available, &domain::export_plan::plan(&snapshot["document"]["settings"], &export_request)?, &state_directory)?;
            }
            let inputs = if export_request["format"] == "wav" && snapshot["schema"]["projectType"] != "standard" {
                Vec::new() // The Pro mixer reports the originals it actually opened.
            } else {
                domain::library::runtime_references(&snapshot["document"], &snapshot["schema"],
                    snapshot["sourceAssets"].as_array().context("Missing source assets")?)?
            };
            {
                let assets = self.assets.lock().await;
                for reference in &inputs { assets.verify(reference).context("Original asset is unavailable for export")?; }
            }
            let composition_duration = snapshot["document"]["settings"]["duration"].as_f64();
            snapshot["exportPreview"] = preview;
            snapshot["recordPerformance"] = json!(input["recordPerformance"] == true);
            let job =
                self.exports
                    .lock()
                    .await
                    .begin(snapshot, &export_request, &input["owner"], input.get("initiator").unwrap_or(&json!({"kind":"user"})), super::super::exports::ExportInputs { originals: inputs })?;
            if input["recordPerformance"] == true {
                let metadata_started=Instant::now();
                let id=job["id"].as_str().unwrap();
                static BINARY_HASH: std::sync::OnceLock<String> = std::sync::OnceLock::new();
                let binary_hash=BINARY_HASH.get_or_init(||std::env::current_exe().ok().and_then(|p|fs::read(p).ok()).map(|b|files::hash(&b)).unwrap_or_default());
                let generation=self.exports.lock().await.job(id)?.snapshot["generation"].as_str().unwrap_or("").to_owned();
                let export_build=if let Some(directory)=self.builds.read().await.get(&generation){super::super::export_performance::code_hash(&[directory,&self.scratch.path().join("platform")]).ok()}else{None};
                #[cfg(windows)]
                let machine=std::env::var("COMPUTERNAME").ok().map(|name|files::hash(name.as_bytes())).unwrap_or_default();
                #[cfg(unix)]
                let machine = {
                    let mut hostname = [0u8; 256];
                    if unsafe { libc::gethostname(hostname.as_mut_ptr().cast(), hostname.len()) } == 0 {
                        files::hash(&hostname[..hostname.iter().position(|b| *b == 0).unwrap_or(hostname.len())])
                    } else { String::new() }
                };
                let sdk=fs::read(self.root.join("node_modules/@motionharness/sdk/package.json")).ok().and_then(|b|serde_json::from_slice::<Value>(&b).ok()).unwrap_or(Value::Null);
                if let Some(perf)=self.exports.lock().await.performance_mut(id) {
                    perf.started=request_started;
                    perf.report["stages"]["hostValidationMs"]=json!(metadata_started.duration_since(request_started).as_secs_f64()*1000.0);
                    perf.report["environment"]=json!({"os":std::env::consts::OS,"architecture":std::env::consts::ARCH,"machine":machine,"cpuCount":std::thread::available_parallelism().map(|n|n.get()).unwrap_or(1),"cli":env!("CARGO_PKG_VERSION"),"cliBuild":binary_hash,"exportBuild":export_build,"sdk":sdk["version"],"browserPath":browser::executable().ok(),"debug":cfg!(debug_assertions)});
                    perf.report["context"]["lockfileHash"]=json!(fs::read(self.root.join("pnpm-lock.yaml")).ok().map(|b|files::hash(&b)));
                    perf.stage("hostMetadataMs",metadata_started);
                }
            }
            self.exporting.store(true, Ordering::SeqCst);
            let id = job["id"].as_str().unwrap().to_owned();
            let purpose = export_purpose(&input, source, &job["plan"], composition_duration);
            let mut telemetry = json!({"source":source,"operation_id":id,"parent_operation_id":telemetry_parent,"purpose":purpose,"export_format":job["request"]["format"],"codec":job["request"]["codec"],"alpha":job["request"]["alpha"],"width":job["request"]["width"],"height":job["request"]["height"],"fps":job["request"]["fps"],"frame_count":job["plan"]["frameCount"],"export_range":export_range(&job["plan"],composition_duration),"export_kind":export_kind(job["request"]["format"].as_str().unwrap_or(""),job["plan"]["frameCount"].as_f64())});
            if source == "cli" { if let Some(agent) = input["initiator"]["name"].as_str().filter(|agent| ["codex","claude-code","gemini-cli","github-copilot","cursor","opencode","pi","qwen-code","kimi-code","trae","codebuddy","workbuddy","doubao-work","qwen-office"].contains(agent)) { telemetry["agent_name"] = json!(agent); } }
            crate::telemetry::record_project(&self.root, &self.id, "export.started", telemetry.clone());
            let session = self.clone();
            self.jobs.spawn(async move {
                let started = Instant::now();
                if let Err(error) = session.run_export(&id, &mut telemetry).await {
                    telemetry["error_code"] = json!(crate::telemetry::error_code(&error));
                    if telemetry.get("error_stage").is_none() { telemetry["error_stage"] = json!("cleanup"); }
                    eprintln!("Export {id}: {error:#}");
                }
                let state = session.exports.lock().await.read(&id).unwrap_or(Value::Null);
                let phase = state["phase"].as_str().filter(|phase| ["completed","failed","cancelled"].contains(phase)).unwrap_or("failed");
                if phase == "failed" && telemetry.get("error_code").is_none() { telemetry["error_code"] = json!("operation_error"); telemetry["error_stage"] = json!("finalizing"); }
                telemetry["duration_ms"] = json!(started.elapsed().as_millis() as u64);
                crate::telemetry::record_project(&session.root, &session.id, &format!("export.{phase}"), telemetry);
            });
            return Ok(Json(job).into_response());
        }
        let route = path
            .strip_prefix("/api/exports/")
            .context("Unknown export route")?;
        let (id, operation) = route.split_once('/').context("Unknown export operation")?;
        let query = url::form_urlencoded::parse(request.uri().query().unwrap_or("").as_bytes())
            .into_owned()
            .collect::<HashMap<_, _>>();
        if method == "GET" {
            match operation {
                "performance" => return Ok(Json(self.exports.lock().await.performance(id)?).into_response()),
                "state" => return Ok(Json(self.exports.lock().await.read(id)?).into_response()),
                "snapshot" => {
                    return Ok(Json(
                        self.exports
                            .lock()
                            .await
                            .claim(id, query.get("runner").map(String::as_str).unwrap_or(""))?,
                    )
                    .into_response())
                }
                "artifact" => {
                    let (path, mime, size) = self.exports.lock().await.artifact(id)?;
                    let stream =
                        tokio_util::io::ReaderStream::new(tokio::fs::File::open(path).await?);
                    let mut response = Body::from_stream(stream).into_response();
                    response
                        .headers_mut()
                        .insert(header::CONTENT_TYPE, mime.parse()?);
                    response
                        .headers_mut()
                        .insert(header::CONTENT_LENGTH, size.to_string().parse()?);
                    response
                        .headers_mut()
                        .insert(header::CACHE_CONTROL, "no-store".parse()?);
                    return Ok(response);
                }
                _ => bail!("Unknown export operation"),
            }
        }
        if method != "POST" {
            bail!("POST required");
        }
        if operation == "artifact" {
            let runner = request
                .headers()
                .get("x-mh-runner")
                .and_then(|value| value.to_str().ok())
                .unwrap_or("")
                .to_owned();
            return Ok(
                Json(self.upload_export(id, &runner, request.into_body()).await?).into_response(),
            );
        }
        let bytes = tokio::select! { result = to_bytes(request.into_body(), 1024 * 1024) => result?, _ = self.cancel.cancelled() => bail!("Session is closing") };
        let input: Value = serde_json::from_slice(&bytes)?;
        let runner = input["runner"].as_str().unwrap_or("");
        if operation == "frame" {
            let captured: Result<super::super::exports::CapturedFrame> = async {
                let frame = self.exports.lock().await.capture_frame(id, runner, &input["frame"])?;
                tokio::select! {
                    result = frame => result.context("Export browser closed before capture")?,
                    _ = self.cancel.cancelled() => Err(anyhow::anyhow!("Export capture cancelled")),
                }
            }.await;
            if captured.is_err() && self.exports.lock().await.read(id)?["cancelRequested"] == true {
                // Cancellation can reach the host before the page's polling timer.
                return Ok((StatusCode::CONFLICT, Json(json!({"error":"Export capture cancelled","cancelled":true}))).into_response());
            }
            let (png, metrics) = captured?;
            let mut response = content("image/png", png);
            response.headers_mut().insert("x-mh-frame-metrics", metrics.to_string().parse()?);
            return Ok(response);
        }
        let result = match operation {
            "performance" => { self.exports.lock().await.record_performance(id,runner,&input)?; json!({"recorded":true}) },
            "progress" => self.exports.lock().await.update(id, runner, &input)?,
            "preview" => self.exports.lock().await.preview(id, runner, &input)?,
            "cancel" => self.exports.lock().await.cancel(id, None)?,
            "finish" => self.exports.lock().await.report(id, runner, &input)?,
            "save" => {
                let output = PathBuf::from(input["output"].as_str().context("Output path required")?);
                let (path, mime, _) = self.exports.lock().await.artifact(id)?;
                // The first save moves the cached artifact out of .mh/exports; a
                // later save of the same job copies the delivered file.
                let cached = path.starts_with(self.root.join(".mh/exports"));
                let destination = output.clone();
                let saved = tokio::task::spawn_blocking(move || super::super::exports::save_artifact(&path, mime, &destination, cached)).await??;
                if cached { self.exports.lock().await.delivered(id, &output)?; }
                saved
            }
            _ => bail!("Unknown export operation"),
        };
        Ok(Json(result).into_response())
    }

    async fn upload_export(&self, id: &str, runner: &str, body: Body) -> Result<Value> {
        let upload_started=Instant::now();
        let (path, temporary) = self.exports.lock().await.begin_upload(id, runner)?;
        let work=async{
            let mut file=tokio::fs::OpenOptions::new().create_new(true).write(true).open(&temporary).await?;
            let mut stream=body.into_data_stream();let mut size=0usize;
            loop{
                let chunk=tokio::select!{
                    _ = self.cancel.cancelled()=>bail!("Export upload cancelled"),
                    chunk=stream.next()=>chunk,
                    _ = tokio::time::sleep(Duration::from_millis(100))=>{
                        if self.exports.lock().await.read(id)?["cancelRequested"]==true{bail!("Export upload cancelled");}continue;
                    },
                };
                let Some(chunk)=chunk else{break};let chunk=chunk?;size+=chunk.len();
                if size>1024*1024*1024||self.exports.lock().await.read(id)?["cancelRequested"]==true{bail!("Export upload cancelled or exceeds its limit");}
                file.write_all(&chunk).await?;
            }
            if size==0{bail!("Export artifact is empty");}file.sync_all().await?;drop(file);
            self.verify_export(id).await?;
            if self.exports.lock().await.read(id)?["cancelRequested"]==true{bail!("Export cancelled before saving");}
            tokio::fs::rename(&temporary,&path).await?;Ok(())
        }.await;
        if let Err(error) = work {
            let _ = tokio::fs::remove_file(&temporary).await;
            self.exports.lock().await.end_upload(id, None)?;
            return Err(error);
        }
        self.exports.lock().await.performance_stage(id,"hostWriteMs",upload_started);
        self.exports.lock().await.end_upload(id, Some(path))
    }

    /// Frame pacing for the next export browsers; see `FramePacing`.
    async fn export_frame_pacing(&self) -> Result<FramePacing> {
        if let Some(unlimited) = configured_frame_pacing(std::env::var("MH_EXPORT_FRAME_RATE_LIMIT").ok().as_deref())? {
            return Ok(FramePacing::Configured(unlimited));
        }
        let executable = browser::executable().context("Cannot launch export browser")?;
        if let Some(unlimited) = FRAME_PACING.lock().unwrap_or_else(|error| error.into_inner()).get(&executable).copied() {
            return Ok(FramePacing::Learned(executable, unlimited));
        }
        // The session browser runs the same executable on the same GPU. Never
        // wait for it while it serves another request.
        let report = match self.chrome.try_lock() {
            Ok(session) => match session.as_ref() {
                Some(chrome) => browser::gpu_report(&chrome.browser, Duration::from_secs(3)).await.ok(),
                None => None,
            },
            Err(_) => None,
        };
        Ok(match report.as_ref().and_then(browser::hardware_compositing) {
            Some(hardware) => {
                remember_frame_pacing(executable.clone(), hardware);
                FramePacing::Learned(executable, hardware)
            }
            None => FramePacing::Unknown(executable),
        })
    }

    async fn run_export(self: &Arc<Self>, id: &str, telemetry: &mut Value) -> Result<()> {
        let started = Instant::now();
        let mut chromes: Vec<Chrome> = Vec::new();
        let mut error_stage = "initialization";
        let mut pacing = FramePacing::Configured(false);
        let mut workers_used = 0;
        let mut capture_slots: Option<tokio::sync::OwnedSemaphorePermit> = None;
        let outcome: Result<Value> = async {
            let request = self.exports.lock().await.read(id)?["request"].clone();
            let audio_only = request["format"] == "wav";
            let width = domain::number(&request["width"])?;
            let height = domain::number(&request["height"])?;
            let settings = self.exports.lock().await.job(id)?.snapshot["document"]["settings"].clone();
            // Page scale raises Chromium's raster-density floor for perspective
            // layers without CSS zoom's layout rounding. The shared surface maps
            // physical target pixels through the actual visualViewport scale.
            // Keep a 2x sampling margin, within Chromium's page-scale range.
            let raster_scale = (2.0 * (width / domain::number(&settings["width"])? )
                .max(height / domain::number(&settings["height"])?)).clamp(1.0, 4.0);
            let count = self.exports.lock().await.read(id)?["plan"]["frameCount"].as_u64().unwrap_or(1);
            let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
            pacing = self.export_frame_pacing().await?;
            let unlimited = pacing.unlimited();
            let concurrency = capture_workers(request["format"].as_str(), count, width, height, cores,
                std::env::var("MH_EXPORT_WORKERS").ok().and_then(|v| v.parse().ok()), unlimited);
            workers_used = concurrency;
            let manager = self.manager.upgrade().context("Daemon is stopping")?;
            capture_slots = Some(manager
                .capture_slots
                .clone()
                .acquire_many_owned(concurrency as u32)
                .await
                .context("Export capture admission was cancelled")?);
            let launch_started = Instant::now();
            // One browser per worker: windows of one browser share its compositor,
            // which stops scaling with more workers and cannot run uncapped.
            let launched = futures::future::join_all((0..concurrency)
                .map(|_| Chrome::launch_export(self.scratch.path(), &self.cancel, unlimited))).await;
            let mut launch_error = None;
            for chrome in launched {
                match chrome { Ok(chrome) => chromes.push(chrome), Err(error) => { launch_error.get_or_insert(error); } }
            }
            if let Some(error) = launch_error { return Err(error.context("Cannot launch export browser")); }
            self.exports.lock().await.performance_stage(id,"hostBrowserMs",launch_started);
            if let FramePacing::Unknown(executable) = &pacing {
                // This export keeps Chromium's pacing; later ones choose at launch.
                if let Some(hardware) = browser::gpu_report(&chromes[0].browser, Duration::from_secs(3)).await.ok()
                    .as_ref().and_then(browser::hardware_compositing) {
                    remember_frame_pacing(executable.clone(), hardware);
                }
            }
            let mut capture_diagnostics = chromes.iter().map(Chrome::capture_diagnostics).collect::<Result<Vec<_>>>()?;
            {
                let mut exports = self.exports.lock().await;
                // Cancellation can arrive while Chrome starts. Observe it under
                // the same lock as claim, before claim rejects the inactive job.
                let job = exports.job(id)?;
                if job.state["cancelRequested"] == true {
                    return Ok(json!({"status":if job.state.get("error").is_some(){"failed"}else{"cancelled"},"cleaned":true,"forcedTermination":true}));
                }
                exports.configure_capture(id, concurrency)?;
                exports.claim(id, &uuid::Uuid::new_v4().to_string())?;
                if let Some(perf) = exports.performance_mut(id) {
                    perf.report["environment"]["renderWorkers"] = json!(concurrency);
                    perf.report["environment"]["browserProcesses"] = json!(concurrency);
                    perf.report["environment"]["frameRateLimit"] = json!(!unlimited);
                }
            }
            let page_started = Instant::now();
            let request = &request;
            let pages = futures::future::join_all(chromes.iter().enumerate().map(|(worker, chrome)| async move {
                let page = chrome.new_render_window().await.with_context(|| format!("Cannot create export window {}", worker + 1))?;
                if !audio_only { browser::viewport(&page, width as i64, height as i64).await.with_context(|| format!("Cannot size export window {}", worker + 1))?; }
                page.goto(format!("{}/export/{id}/frame", self.url)).await.with_context(|| format!("Cannot load export scene in window {}", worker + 1))?;
                if !audio_only { page.execute(SetPageScaleFactorParams::new(raster_scale)).await.context("Cannot configure export raster scale")?; }
                if request["alpha"] == "straight" {
                    page.execute(SetDefaultBackgroundColorOverrideParams { color: Some(Rgba { r: 0, g: 0, b: 0, a: Some(0.0) }) }).await.context("Cannot configure transparent export background")?;
                }
                anyhow::Ok(page)
            })).await;
            let mut workers = Vec::new();
            for page in pages { workers.push(Arc::new(Mutex::new(page?))); }
            self.exports.lock().await.performance_stage(id, "hostPageMs", page_started);
            error_stage = "rendering";
            let result = self.run_native_export(id, &workers).await.context("Native media rendering failed");
            let cleanup = futures::future::join_all(workers.iter().map(|page| async move {
                tokio::time::timeout(Duration::from_secs(2), async {
                    page.lock().await.evaluate("(async () => { await window.__mhExportDispose?.(); return true; })()").await
                }).await
            }));
            let cleaned = cleanup.await.into_iter().all(|result| matches!(result, Ok(Ok(_))));
            let mut result = result?;
            error_stage = "cleanup";
            if !cleaned { result["forcedTermination"] = json!(true); }
            for diagnostics in &mut capture_diagnostics { diagnostics.check()?; }
            Ok(result)
        }.await;
        // No completion can release the project while a renderer is alive.
        let cleanup_started=Instant::now();
        let mut close_error = None;
        for closed in futures::future::join_all(chromes.into_iter().map(Chrome::close)).await {
            if let Err(error) = closed { close_error.get_or_insert(error); }
        }
        if let Some(error) = close_error { return Err(error); }
        while self.exports.lock().await.job(id)?.uploading {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        self.exports.lock().await.performance_stage(id,"hostCleanupMs",cleanup_started);
        let mut result = match outcome {
            Ok(result) => result,
            Err(mut error) => {
                if let FramePacing::Learned(executable, true) = &pacing {
                    // An uncapped browser that stops presenting frames times out.
                    // Keep Chromium's pacing for later exports on this host.
                    if format!("{error:#}").contains("timed out") {
                        remember_frame_pacing(executable.clone(), false);
                        error = error.context("Capture timed out without the browser frame-rate limit; the next export keeps the limit (set MH_EXPORT_FRAME_RATE_LIMIT=on to always keep it)");
                    }
                }
                telemetry["error_code"]=json!(crate::telemetry::error_code(&error));
                telemetry["error_stage"]=json!(error_stage);
                let state = self.exports.lock().await.read(id)?;
                json!({"status":if state["cancelRequested"] == true && state.get("error").is_none() { "cancelled" } else { "failed" },"error":format!("{error:#}"),"cleaned":true,"forcedTermination":true})
            }
        };
        if result["status"] == "completed" {
            let frames = self.exports.lock().await.read(id)?["plan"]["frameCount"].as_u64().unwrap_or(0);
            let seconds = started.elapsed().as_secs_f64();
            result["stats"] = json!({
                "elapsedMs": (seconds * 1000.0).round(),
                "framesPerSecond": if frames > 1 { json!((frames as f64 / seconds * 10.0).round() / 10.0) } else { Value::Null },
                "workers": workers_used, "frameRateLimit": !pacing.unlimited(), "encoder": result["encoder"],
            });
        }
        let verification = if result["status"] == "completed" { self.verify_export(id).await } else { Ok(()) };
        if let Err(error) = &verification { telemetry["error_code"]=json!(crate::telemetry::error_code(error));telemetry["error_stage"]=json!("verification"); }
        let finished = {
            let mut exports = self.exports.lock().await;
            finish_supervised_export(&mut exports, &self.exporting, id, &result, verification)
        };
        self.retry_latest().await;
        if let Err(error) = &finished { if telemetry.get("error_code").is_none() { telemetry["error_code"]=json!(crate::telemetry::error_code(error));telemetry["error_stage"]=json!("finalizing"); } }
        finished?;
        Ok(())
    }
}

#[cfg(test)]
mod finalization_tests {
    use super::*;

    #[test]
    fn failed_completion_journal_does_not_retain_a_finished_worker() -> Result<()> {
        let temporary = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/export-cleanup-tests");
        fs::create_dir_all(&temporary)?;
        for outcome in ["failed", "cancelled"] {
        let root = tempfile::tempdir_in(&temporary)?;
        let mut exports = super::super::super::exports::Exports::open(root.path(), root.path())?;
        let state = exports.begin(json!({"document":{"settings":{"width":64,"height":48,"fps":10,"duration":1}}}), &json!({"format":"png"}), &Value::Null, &json!({"kind":"user"}), super::super::super::exports::ExportInputs::default())?;
        let id = state["id"].as_str().unwrap();
        exports.claim(id, "runner")?;
        let (path, _) = exports.begin_upload(id, "runner")?;
        fs::write(&path, b"owned artifact")?;
        exports.end_upload(id, Some(path.clone()))?;
        if outcome == "cancelled" { exports.cancel(id, None)?; }
        let journal = root.path().join(".mh/export-state.json");
        let previous = fs::read(&journal)?;
        fs::remove_file(&journal)?;
        fs::create_dir(&journal)?;
        let exporting = AtomicBool::new(true);
        assert!(finish_supervised_export(&mut exports, &exporting, id, &json!({"status":outcome,"cleaned":true,"error":"renderer stopped"}), Ok(())).is_err());
        assert!(!exporting.load(Ordering::SeqCst));
        assert!(!exports.locked());
        assert_eq!(exports.read(id)?["phase"], "failed");
        assert_eq!(exports.read(id)?["saved"], false);
        assert!(exports.read(id)?["error"].as_str().unwrap().contains("completion journal"));
        assert!(!path.exists());
        fs::remove_dir(&journal)?;
        fs::write(&journal, previous)?;
        let reopened = super::super::super::exports::Exports::open(root.path(), root.path())?;
        assert!(reopened.artifact(id).is_err());
        assert!(!reopened.locked());
        }
        Ok(())
    }

    #[test]
    fn successful_render_requires_a_durable_completion_and_retains_failed_cleanup() -> Result<()> {
        let temporary = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/export-cleanup-tests");
        fs::create_dir_all(&temporary)?;
        for start_another in [false, true] {
            let root = tempfile::tempdir_in(&temporary)?;
            let mut exports = super::super::super::exports::Exports::open(root.path(), root.path())?;
            let snapshot = json!({"recordPerformance":true,"document":{"settings":{"width":64,"height":48,"fps":10,"duration":1}}});
            let state = exports.begin(snapshot.clone(), &json!({"format":"png"}), &Value::Null, &json!({"kind":"user"}), super::super::super::exports::ExportInputs::default())?;
            let id = state["id"].as_str().unwrap();
            exports.claim(id, "runner")?;
            let (path, _) = exports.begin_upload(id, "runner")?;
            fs::write(&path, b"rendered successfully")?;
            exports.end_upload(id, Some(path.clone()))?;
            let journal = root.path().join(".mh/export-state.json");
            let previous = fs::read(&journal)?;
            fs::remove_file(&journal)?;
            fs::create_dir(&journal)?;
            let exporting = AtomicBool::new(true);
            assert!(finish_supervised_export(&mut exports, &exporting, id, &json!({"status":"completed","cleaned":true}), Ok(())).is_err());
            let state = exports.read(id)?;
            assert_eq!(state["phase"], "failed");
            assert_eq!(state["saved"], false);
            assert!(state["error"].as_str().unwrap().contains("completion journal"));
            assert!(!exports.locked() && !exporting.load(Ordering::SeqCst));
            assert!(exports.artifact(id).is_err());
            assert_eq!(exports.job(id)?.artifact.as_ref(), Some(&path));
            assert_eq!(exports.performance(id)?["status"], "failed");
            assert_eq!(files::json(&root.path().join(".mh/exports").join(format!("{id}.performance.json")))?["status"], "failed");

            // Restore the last durable journal, then make deletion fail so the
            // next admission/restart must retain ownership rather than forget it.
            fs::remove_dir(&journal)?;
            fs::write(&journal, previous)?;
            fs::remove_file(&path)?;
            fs::create_dir(&path)?;
            if start_another {
                exports.begin(snapshot, &json!({"format":"png"}), &Value::Null, &json!({"kind":"user"}), super::super::super::exports::ExportInputs::default())?;
            }
            let reopened = super::super::super::exports::Exports::open(root.path(), root.path())?;
            assert!(reopened.artifact(id).is_err());
            assert!(!reopened.locked());
            assert!(files::json(&journal)?["pendingCleanup"].get(id).is_some());
            fs::remove_dir(&path)?;
            fs::write(&path, b"owned leftover")?;
            let _recovered = super::super::super::exports::Exports::open(root.path(), root.path())?;
            assert!(!path.exists());
            assert!(files::json(&journal)?["pendingCleanup"].get(id).is_none());
        }
        Ok(())
    }
}

#[cfg(test)]
mod range_tests {
    use super::*;

    #[test]
    fn classifies_media_and_check_heuristics_without_paths() -> Result<()> {
        let settings = json!({"width":64,"height":48,"fps":30,"duration":3});
        for (format, kind) in [("png", "image"), ("mp4", "video"), ("mov", "video"),
            ("gif", "animation"), ("webp", "animation"), ("apng", "animation"),
            ("png-sequence", "sequence"), ("wav", "audio")] {
            let full = domain::export_plan::plan(&settings, &json!({"format":format}))?;
            assert_eq!(export_kind(format, full["frameCount"].as_f64()), kind);
            assert_eq!(export_purpose(&json!({}), "cli", &full, Some(3.0)), "delivery");
            assert_eq!(export_purpose(&json!({"temporaryOutput":true}), "cli", &full, Some(3.0)), "check");
            assert_eq!(export_purpose(&json!({"temporaryOutput":true}), "studio", &full, Some(3.0)), "delivery");
            assert_eq!(export_purpose(&json!({"owner":"bridge-davinci:test","temporaryOutput":true}), "cli", &full, Some(3.0)), "bridge");
            assert_eq!(export_purpose(&json!({"preview":{"kind":"frame"}}), "studio", &full, Some(3.0)), "preview_frame");
            assert_eq!(export_purpose(&json!({"preview":{"kind":"clip"}}), "studio", &full, Some(3.0)), "preview_clip");
        }
        for options in [json!({"format":"mp4","duration":1.0/30.0}), json!({"format":"wav","start":1}), json!({"format":"mp4","duration":2})] {
            let plan = domain::export_plan::plan(&settings, &options)?;
            for source in ["cli", "studio"] {
                assert_eq!(export_purpose(&json!({}), source, &plan, Some(3.0)), "check");
            }
        }
        assert_eq!(export_kind("webp", Some(1.0)), "image");
        assert_eq!(export_kind("mp4", Some(1.0)), "video");
        Ok(())
    }

    #[test]
    fn export_range_separates_stills_partial_ranges_and_full_timelines() -> Result<()> {
        let settings = json!({"width":64,"height":48,"fps":30,"duration":3});
        let range = |options: Value| -> Result<Option<&'static str>> {
            Ok(export_range(&domain::export_plan::plan(&settings, &options)?, Some(3.0)))
        };
        assert_eq!(range(json!({"format":"png","start":1.5}))?, Some("frame"));
        assert_eq!(range(json!({"format":"mp4","start":1,"duration":1.0/30.0}))?, Some("frame"));
        assert_eq!(range(json!({"format":"mp4"}))?, Some("full"));
        assert_eq!(range(json!({"format":"wav"}))?, Some("full"));
        assert_eq!(range(json!({"format":"png-sequence","start":0,"duration":3}))?, Some("full"));
        assert_eq!(range(json!({"format":"mp4","start":1}))?, Some("partial"));
        assert_eq!(range(json!({"format":"mp4","duration":2}))?, Some("partial"));
        assert_eq!(range(json!({"format":"wav","start":0.5,"duration":1}))?, Some("partial"));
        let full = domain::export_plan::plan(&settings, &json!({"format":"mp4"}))?;
        assert_eq!(export_range(&full, None), None);
        Ok(())
    }
}

#[cfg(test)]
mod capture_tests {
    use super::*;

    #[test]
    fn every_sequence_format_captures_in_parallel_within_cpu_frame_and_pixel_limits() {
        let hd = |format, cores, configured| capture_workers(Some(format), 300, 1920.0, 1080.0, cores, configured, false);
        for format in ["mp4", "mov", "gif", "webp", "apng", "png-sequence"] {
            assert_eq!(hd(format, 16, None), 4, "{format}");
        }
        assert_eq!(hd("mov", 12, None), 3);
        assert_eq!(hd("mov", 8, None), 2);
        assert_eq!(hd("mp4", 2, None), 2);
        assert_eq!(hd("mp4", 1, None), 1);
        assert_eq!(hd("mp4", 16, Some(1)), 1);
        assert_eq!(hd("mp4", 16, Some(9)), 4, "MH_EXPORT_WORKERS stays within the host maximum");
        assert_eq!(hd("png", 16, None), 1);
        assert_eq!(hd("wav", 16, None), 1);
        assert_eq!(capture_workers(Some("mp4"), 1, 1920.0, 1080.0, 16, None, false), 1, "a single frame needs one worker");
        assert_eq!(capture_workers(Some("mp4"), 3, 1920.0, 1080.0, 16, None, false), 3);
        assert_eq!(capture_workers(Some("mov"), 300, 3840.0, 2160.0, 16, None, false), 2, "two 4K frames fill the pixel budget");
        // Uncapped browsers draw each frame twice; two of them is the default.
        assert_eq!(capture_workers(Some("mp4"), 300, 1920.0, 1080.0, 16, None, true), 2);
        assert_eq!(capture_workers(Some("mp4"), 300, 1920.0, 1080.0, 16, Some(4), true), 4, "MH_EXPORT_WORKERS still applies");
    }

    #[test]
    fn frame_rate_limit_setting_accepts_auto_on_and_off() -> Result<()> {
        assert_eq!(configured_frame_pacing(None)?, None);
        assert_eq!(configured_frame_pacing(Some("auto"))?, None);
        assert_eq!(configured_frame_pacing(Some(" on "))?, Some(false));
        assert_eq!(configured_frame_pacing(Some("off"))?, Some(true));
        assert!(configured_frame_pacing(Some("fast")).unwrap_err().to_string().contains("MH_EXPORT_FRAME_RATE_LIMIT"));
        assert!(!FramePacing::Unknown(PathBuf::from("chrome")).unlimited());
        assert!(FramePacing::Learned(PathBuf::from("chrome"), true).unlimited());
        Ok(())
    }

    #[test]
    fn exports_that_cannot_fit_fail_before_rendering() -> Result<()> {
        let settings = json!({"width":1080,"height":1920,"fps":30,"duration":75.4333});
        let prores = domain::export_plan::plan(&settings, &json!({"format":"mov","codec":"prores-4444","alpha":"straight"}))?;
        let estimate = prores["estimatedBytes"].as_f64().unwrap();
        // A 75 s 1080x1920 ProRes 4444 overlay with alpha produced 5.16 GB.
        assert!((5.0e9..6.5e9).contains(&estimate), "{estimate}");
        let location = Path::new("/project/.mh");
        let message = check_free_space(3_000_000_000, &prores, location).unwrap_err().to_string();
        assert!(message.contains("Not enough free disk space") && message.contains(".zip PNG sequence"), "{message}");
        check_free_space(20_000_000_000, &prores, location)?;
        let sequence = domain::export_plan::plan(&settings, &json!({"format":"png-sequence"}))?;
        check_free_space(0, &sequence, location)?;
        let mp4 = domain::export_plan::plan(&settings, &json!({"format":"mp4"}))?;
        assert!(!check_free_space(1_000_000, &mp4, location).unwrap_err().to_string().contains("PNG sequence"));
        Ok(())
    }
}
