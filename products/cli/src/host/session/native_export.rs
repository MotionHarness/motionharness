//! Complete PNG frames go from CDP to the native encoder. Optional temporal
//! samples use one native RGBA accumulator; the browser supplies drawing and
//! the existing PCM mixer, and never encodes or uploads video.
use super::*;
use base64::Engine;
use chromiumoxide::cdp::browser_protocol::page::{CaptureScreenshotFormat, CaptureScreenshotParams};
use std::{collections::BTreeMap, io::Cursor, process::Stdio, time::Instant};
use tokio::{io::AsyncWriteExt, task::JoinSet};
use super::native_blur::{Accumulator, Sampling};
use super::file_output::{ImageOutput, pcm24, wav_header, finish_webp};

#[derive(Debug)]
struct EncoderFailure(String);
impl std::fmt::Display for EncoderFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "FFmpeg encoding failed: {}", self.0) }
}
impl std::error::Error for EncoderFailure {}

fn encoder_failure(log: &Path, error: impl std::fmt::Display) -> anyhow::Error {
    let bytes = fs::read(log).unwrap_or_default();
    EncoderFailure(format!("{error}: {}", String::from_utf8_lossy(&bytes[bytes.len().saturating_sub(8192)..]))).into()
}

fn ffmpeg_framerate(format: &str, fps: f64) -> String {
    if matches!(format, "mp4" | "mov") {
        // Map common NTSC fractional presets (both short decimals like 23.976 /
        // 29.97 / 59.94 and exact quotients) to exact rational rates so NLEs
        // recognize standard NTSC timebases without drift warnings.
        for (num, den, approx) in [
            (24000, 1001, 23.976),
            (30000, 1001, 29.97),
            (48000, 1001, 47.952),
            (60000, 1001, 59.94),
            (120000, 1001, 119.88),
        ] {
            let exact = num as f64 / den as f64;
            if (fps - exact).abs() < 1e-6 || (fps - approx).abs() < 1e-6 {
                return format!("{num}/{den}");
            }
        }
    }
    fps.to_string()
}

// Preserve MP4's existing sRGB transfer function, BT.709 YUV matrix and limited
// range. These are independent properties: tagging sRGB pixels as a BT.709
// transfer would change their appearance in color-managed playback.
fn mp4_color_filter() -> &'static str {
    "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709"
}

// ProRes retains its existing sRGB -> Rec.709 transfer conversion and straight
// alpha. A 16-bit intermediate avoids extra rounding, not extra source detail.
fn prores_color_filter(alpha: bool, native: bool, subsampled: bool) -> String {
    let linear = "if(lte(val/maxval,0.04045),val/maxval/12.92,pow((val/maxval+0.055)/1.055,2.4))";
    let transfer = format!("maxval*if(lt({linear},0.018),4.5*({linear}),1.099*pow({linear},0.45)-0.099)");
    let format = if subsampled { if native { "p210le" } else { "yuv422p10le" } } else { match (native, alpha) { (true, true) => "ayuv64le", (true, false) => "p410le", (false, true) => "yuva444p10le", (false, false) => "yuv444p10le" } };
    format!("format=rgba64le,lutrgb=r='{transfer}':g='{transfer}':b='{transfer}',scale=out_color_matrix=bt709:out_range=tv,format={format},setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709")
}

struct Frame {
    worker: usize,
    png: Vec<u8>,
    metrics: Value,
    started: Instant,
    ready: Instant,
    capture_ms: f64,
}

async fn capture(page: Arc<Mutex<Page>>, time: f64, worker: usize, width: u64, height: u64) -> Result<Frame> {
    // Waiting for this worker's previous frame does not consume the frame deadline.
    let page = page.lock().await;
    let started = Instant::now();
    tokio::time::timeout(Duration::from_secs(20), async {
        // On macOS each worker composites its own window without activating the app.
        #[cfg(not(target_os = "macos"))]
        page.bring_to_front().await?;
        let metrics: Value = page.evaluate(format!("(async () => {{ while (!window.__mhExportFrame) await new Promise(resolve => setTimeout(resolve, 10)); return window.__mhExportFrame({time}); }})()"))
            .await.map_err(super::super::browser::page_error)?.into_value()?;
        let capturing = Instant::now();
        let shot = page.execute(CaptureScreenshotParams::builder().format(CaptureScreenshotFormat::Png)
            .capture_beyond_viewport(false).from_surface(true).optimize_for_speed(true).build()).await?;
        let png = base64::engine::general_purpose::STANDARD.decode(AsRef::<str>::as_ref(&shot.result.data))?;
        if png.len() < 24 || &png[..8] != b"\x89PNG\r\n\x1a\n" || &png[12..16] != b"IHDR"
            || u32::from_be_bytes(png[16..20].try_into().unwrap()) as u64 != width
            || u32::from_be_bytes(png[20..24].try_into().unwrap()) as u64 != height {
            bail!("Host screenshot dimensions differ from the export request");
        }
        Ok(Frame { worker, png, metrics, started, ready: Instant::now(), capture_ms: capturing.elapsed().as_secs_f64() * 1000.0 })
    }).await.with_context(|| format!("Export sample at {time} seconds preparation or capture timed out in window {}", worker + 1))?
}

fn thumbnail(png: Vec<u8>, frame: u64) -> Result<Value> {
    image_thumbnail(image::load_from_memory_with_format(&png, image::ImageFormat::Png)?, frame)
}

fn image_thumbnail(image: image::DynamicImage, frame: u64) -> Result<Value> {
    let image = image.thumbnail(480, 270);
    let mut output = Cursor::new(Vec::new());
    image.write_to(&mut output, image::ImageFormat::Png)?;
    Ok(json!({"frame":frame,"base64":base64::engine::general_purpose::STANDARD.encode(output.into_inner())}))
}

// Retain the blocking writer until it releases its file, even if the host
// cancels the async export while this frame is being written (Windows).
type FileStep = Option<tokio::task::JoinHandle<Result<Option<ImageOutput>>>>;
async fn file_step(
    pending: &mut FileStep,
    work: impl FnOnce() -> Result<Option<ImageOutput>> + Send + 'static,
) -> Result<Option<ImageOutput>> {
    *pending = Some(tokio::task::spawn_blocking(work));
    let result = pending.as_mut().unwrap().await;
    pending.take();
    result?
}

impl Session {
    pub(super) async fn run_native_export(&self, id: &str, workers: &[Arc<Mutex<Page>>]) -> Result<Value> {
        let (state, runner, snapshot) = {
            let exports = self.exports.lock().await;
            let job = exports.job(id)?;
            (job.state.clone(), job.runner.clone().context("Export runner missing")?, job.snapshot.clone())
        };
        let request = &state["request"];
        let format = request["format"].as_str().context("Missing export format")?;
        let count = state["plan"]["frameCount"].as_u64().context("Invalid frame count")?;
        let width = request["width"].as_u64().context("Invalid width")?;
        let height = request["height"].as_u64().context("Invalid height")?;
        let fps = domain::number(&request["fps"])?;
        let sampling = Sampling::new(request, domain::number(&snapshot["document"]["settings"]["duration"])? , &snapshot["exportPreview"])?;
        let sample_count = count.checked_mul(sampling.samples).context("Too many export samples")?;
        let hevc=request["codec"]=="hevc";
        let subsampled=matches!(request["codec"].as_str(),Some("prores-422"|"prores-422-hq"));
        let external=matches!(format, "mp4"|"mov"|"gif"|"webp");
        if format == "mp4" && (width % 2 != 0 || height % 2 != 0) { bail!("{} MP4 requires even width and height",if hevc {"H.265"} else {"H.264"}); }
        if subsampled && width%2 != 0 { bail!("ProRes 422 requires an even width"); }
        // Encode beside the published artifact. A temp folder on another drive
        // would turn publication into a copy of a possibly multi-gigabyte file.
        let encode_parent = if snapshot["exportPreview"].is_object() { self.scratch.path().to_owned() } else { self.root.join(".mh/exports") };
        fs::create_dir_all(&encode_parent)?;
        let scratch = tempfile::Builder::new().prefix(super::super::exports::ENCODE_PREFIX).tempdir_in(&encode_parent)?;
        let output = scratch.path().join(format!("encoded.{format}"));
        let pcm = scratch.path().join("audio.f32le");
        let log = scratch.path().join("encoder.log");
        let mut child: Option<super::super::process::OwnedProcess> = None;
        let mut promotion: Option<(PathBuf, PathBuf)> = None;
        let mut captures = JoinSet::new();
        let mut previews = JoinSet::new();
        let mut writing: FileStep = None;
        let work = async {
            let mut mp4_candidates = Vec::new();
            let encoder = match format {
                "mp4" => { mp4_candidates = super::super::encoders::mp4_encoders(hevc,scratch.path(), &self.cancel).await?; mp4_candidates[0].name.clone() },
                "mov" => {
                    // Only ProRes matters here; the full capability probe also
                    // test-encodes H.264, H.265, GIF and WebP.
                    let (capability, inconclusive) = super::super::encoders::probe_prores(scratch.path()).await;
                    let supported = if subsampled { capability["proRes422"] == true } else { capability["proRes"] == true };
                    if !supported && inconclusive { bail!("FFmpeg did not finish checking ProRes support in time; the computer may be busy, try the export again"); }
                    if !subsampled && capability["proRes"] != true { bail!("{}", capability["issue"]["message"].as_str().unwrap_or("ProRes encoder unavailable")); }
                    if subsampled && capability["proRes422"]!=true { bail!("FFmpeg does not support ProRes 422 on this host"); }
                    capability["encoder"].as_str().context("Missing native encoder")?.to_owned()
                }
                "gif" | "webp" => {
                    // An inconclusive probe proceeds: the encoder log then reports the real failure.
                    if super::super::encoders::probe_animation(format, scratch.path()).await == Ok(false) { bail!("FFmpeg cannot encode {format} animation on this host"); }
                    (if format=="gif" {"gif"} else {"libwebp_anim"}).into()
                }
                _ => format.into(),
            };
            let browser: String = workers[0].lock().await.evaluate("navigator.userAgent").await?.into_value()?;
            if let Some(perf) = self.exports.lock().await.performance_mut(id) {
                perf.report["environment"]["browser"] = json!(browser);
                perf.report["environment"]["exportPipeline"] = json!(if external {"native-ffmpeg"} else {"native"});
                perf.report["clock"] = json!("All timestamps use the host recorder origin. Frame processing ends when a frame is submitted to the output writer. Parallel frame durations overlap. Finalization includes encoder drain and file writing.");
            }
            // The same mixer and composition clock as preview/legacy browser
            // export, in bounded one-second PCM blocks. No audio reimplementation.
            let audio_started = Instant::now();
            let samples = state["plan"]["sampleCount"].as_u64().unwrap_or((domain::number(&state["plan"]["encodedDuration"])? * 48000.0).round() as u64);
            let mut has_audio = false;
            if matches!(format,"mp4"|"mov"|"wav") {
                let wav=format=="wav";
                let mut audio_file = tokio::fs::File::create(if wav {&output} else {&pcm}).await?;
                if wav { audio_file.write_all(&wav_header(samples)?).await?; }
                let page = workers[0].lock().await;
                for offset in (0..samples).step_by(48000) {
                    let length = (samples - offset).min(48000);
                    let bytes=if offset==0 || has_audio {
                        let data: Value = tokio::time::timeout(Duration::from_secs(30), page.evaluate(format!(
                            "(async () => {{ while (!window.__mhExportAudio) await new Promise(resolve => setTimeout(resolve, 10)); return await window.__mhExportAudio({offset}, {length}); }})()"
                        ))).await.context("Audio preparation timed out")??.into_value()?;
                        if wav && offset == 0 && snapshot["schema"]["projectType"] != "standard" {
                            self.exports.lock().await.bind_audio_inputs(id, &runner, &data["inputs"])?;
                        }
                        if data["pcm"].is_null() { if has_audio { bail!("Audio mixer stopped before the selected range ended"); } None } else {
                            let bytes=base64::engine::general_purpose::STANDARD.decode(data["pcm"].as_str().context("Invalid audio response")?)?;
                            if bytes.len() != length as usize * 8 { bail!("Audio mixer returned an incomplete block"); }
                            has_audio=true;Some(bytes)
                        }
                    } else {None};
                    match bytes {Some(block) if wav=>audio_file.write_all(&pcm24(&block)?).await?,Some(block)=>audio_file.write_all(&block).await?,
                        None if wav=>audio_file.write_all(&vec![0;length as usize*6]).await?,None=>break}
                    if wav {self.exports.lock().await.update(id,&runner,&json!({"phase":"rendering","progress":{"completed":offset+length,"total":samples}}))?;}
                }
                audio_file.flush().await?;
            }
            self.exports.lock().await.performance_stage(id, "audioMixMs", audio_started);
            let encoders = if format == "mp4" { mp4_candidates } else { vec![super::super::encoders::Mp4Encoder::new(&encoder, false)] };
            let mut used_encoder = String::new();
            for (attempt, selected) in encoders.iter().enumerate() {
                let encoder = &selected.name;
                used_encoder = if external { encoder.clone() } else { format.to_owned() };
                if format!="wav" { let _ = fs::remove_file(&output); }
                let mut image_output=ImageOutput::new(&output,request,count)?;
                if let Some(perf) = self.exports.lock().await.performance_mut(id) {
                    perf.report["encoder"] = json!({"implementation":if external {"ffmpeg"} else {"native"},"codec":encoder,"width":width,"height":height,"fps":fps,"quality":request["quality"],"fallback":attempt > 0});
                }
                let mut input = if !external { None } else {
                    let initialized = Instant::now();
                    let mut command = super::super::process_guard::command(super::super::encoders::ffmpeg()?)?;
                    // Single-threaded PNG decoding and color conversion limited
                    // MP4 below the capture rate and ProRes far below it. Each
                    // decoder thread keeps a frame in memory, so stay bounded.
                    let threads = (std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2) / 2).clamp(2, 8).to_string();
                    command.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-n", "-filter_threads", &threads, "-threads", &threads]);
                    if sampling.samples > 1 {
                        // The accumulator already owns RGBA: stream it directly,
                        // avoiding a second PNG encode/decode between blur and codec.
                        command.args(["-f", "rawvideo", "-pixel_format", "rgba", "-video_size"]).arg(format!("{width}x{height}"));
                    } else { command.args(["-f", "image2pipe", "-vcodec", "png"]); }
                    command.arg("-framerate").arg(ffmpeg_framerate(format, fps)).args(["-i", "pipe:0"]);
                    if matches!(format,"gif"|"webp") {
                        if format=="gif" {
                            // GIF's final delay defaults to the previous one. Round the
                            // two last absolute boundaries to centiseconds instead.
                            let delay=((count as f64*100.0/fps).round()-((count-1) as f64*100.0/fps).round()).clamp(1.0,65535.0) as u16;
                            command.arg("-final_delay").arg(delay.to_string());
                        }
                        command.args(super::super::encoders::image_encoder_options(format));
                    } else {
                    if has_audio {
                        command.args(["-f", "f32le", "-ar", "48000", "-ac", "2", "-i"]).arg(&pcm)
                            .args(["-map", "0:v:0", "-map", "1:a:0", "-c:a", if format == "mp4" { "aac" } else { "pcm_s24le" }]);
                        if format == "mp4" { command.args(["-b:a", "192k"]); }
                    } else { command.args(["-map", "0:v:0", "-an"]); }
                    if format == "mp4" {
                        command.args(["-vf", mp4_color_filter()]);
                        command.args(super::super::encoders::mp4_options(selected, state["plan"]["targetBitrate"].as_u64().context("Missing MP4 bitrate")?, fps, request["quality"].as_str().unwrap_or("high")));
                        if hevc { command.args(["-tag:v","hvc1"]); }
                        command.args(["-color_trc", "iec61966-2-1", "-bsf:v", if hevc {"hevc_metadata=colour_primaries=1:transfer_characteristics=13:matrix_coefficients=1:video_full_range_flag=0"} else {"h264_metadata=colour_primaries=1:transfer_characteristics=13:matrix_coefficients=1:video_full_range_flag=0"}]);
                    } else {
                        let native = encoder == "prores_videotoolbox";
                        let alpha = request["alpha"] == "straight";
                        command.args(["-vf", &prores_color_filter(alpha, native, subsampled), "-c:v", encoder, "-profile:v", match request["codec"].as_str(){Some("prores-422")=>"2",Some("prores-422-hq")=>"3",Some("prores-4444-xq")=>"5",_=>"4"}]);
                        if native { command.args(["-allow_sw", "1"]); }
                        else if !subsampled { command.args(["-alpha_bits", if alpha { "16" } else { "0" }]); }
                        command.args(["-color_trc", "bt709", "-bsf:v", "prores_metadata=color_primaries=bt709:color_trc=bt709:colorspace=bt709"]);
                    }
                    command.args(["-color_primaries", "bt709", "-colorspace", "bt709", "-color_range", "tv", "-movflags", "+faststart+write_colr", "-f", format]);
                    }
                    command.arg(&output).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(fs::File::create(&log)?);
                    child = Some(super::super::process::OwnedProcess::spawn(command)?);
                    self.exports.lock().await.performance_stage(id, "encoderInitMs", initialized);
                    Some(child.as_mut().unwrap().take_stdin().context("Encoder input missing")?)
                };
                let encoded: Result<()> = async {
                    let depth = super::super::exports::capture_queue_depth(workers.len());
                    let mut next = 0;
                    let mut ready: BTreeMap<u64, Frame> = BTreeMap::new();
                    let mut next_preview = Instant::now();
                    let mut accumulator: Option<Accumulator> = None;
                    let mut grouped: Option<Frame> = None;
                    let mut png_bytes = 0;
                    let mut blend_ms = 0.0;
                    for sample_index in 0..sample_count {
                        while next < sample_count && captures.len() + ready.len() < depth {
                            let worker = next as usize % workers.len();
                            let page = workers[worker].clone();
                            let index = next;
                            let time = sampling.time(index);
                            captures.spawn(async move { (index, capture(page, time, worker, width, height).await) });
                            next += 1;
                        }
                        let mut frame = loop {
                            if let Some(frame) = ready.remove(&sample_index) { break frame; }
                            let (index, frame) = captures.join_next().await.context("Capture queue ended early")??;
                            // A timed-out capture leaves its page drawing, so a later
                            // sample on that page fails as a consequence. Report the
                            // first failure, whatever its sample order.
                            ready.insert(index, frame?);
                        };
                        // Capture workers continue while the ordered encoder applies
                        // backpressure. At most `depth` complete PNGs are in flight.
                        if next < sample_count && captures.len() + ready.len() < depth {
                            let worker = next as usize % workers.len();
                            let page = workers[worker].clone();
                            let index = next;
                            let time = sampling.time(index);
                            captures.spawn(async move { (index, capture(page, time, worker, width, height).await) });
                            next += 1;
                        }
                        png_bytes += frame.png.len();
                        let mut pixels = None;
                        if sampling.samples > 1 {
                            let png = std::mem::take(&mut frame.png);
                            let previous = accumulator.take();
                            let last = (sample_index + 1) % sampling.samples == 0;
                            let started = Instant::now();
                            let (sum, image) = tokio::task::spawn_blocking(move || {
                                let sum = match previous { Some(sum) => sum, None => Accumulator::new(width as u32, height as u32)? }.push_png(&png)?;
                                if last { anyhow::Ok((None, Some(sum.finish()?))) } else { Ok((Some(sum), None)) }
                            }).await??;
                            accumulator = sum; pixels = image;
                            blend_ms += started.elapsed().as_secs_f64() * 1000.0;
                            if let Some(mut group) = grouped.take() {
                                group.started = group.started.min(frame.started); group.ready = group.ready.max(frame.ready);
                                group.capture_ms += frame.capture_ms;
                                for key in ["prepareMs", "reactMs", "readyMs"] {
                                    if frame.metrics[key].is_number() { group.metrics[key] = json!(group.metrics[key].as_f64().unwrap_or(0.0) + frame.metrics[key].as_f64().unwrap()); }
                                }
                                frame = group;
                            }
                            if !last { grouped = Some(frame); continue; }
                            if format == "png" {
                                let image = pixels.take().unwrap();
                                frame.png = tokio::task::spawn_blocking(move || {
                                    let mut output = Cursor::new(Vec::new());
                                    image.write_to(&mut output, image::ImageFormat::Png)?;
                                    anyhow::Ok(output.into_inner())
                                }).await??;
                            }
                        }
                        let index = sample_index / sampling.samples;
                        while let Some(result) = previews.try_join_next() {
                            if let Ok(Ok(preview)) = result { let _ = self.exports.lock().await.preview(id, &runner, &preview); }
                        }
                        if previews.is_empty() && Instant::now() >= next_preview {
                            if let Some(image) = pixels.as_ref() {
                                let image = image.clone();
                                previews.spawn_blocking(move || image_thumbnail(image::DynamicImage::ImageRgba8(image), index + 1));
                            } else {
                                let png = frame.png.clone();
                                previews.spawn_blocking(move || thumbnail(png, index + 1));
                            }
                            next_preview = Instant::now() + Duration::from_millis(250);
                        }
                        let submitted = Instant::now();
                        if let Some(input) = input.as_mut() {
                            let bytes = pixels.as_ref().map(|image|image.as_raw()).unwrap_or(&frame.png);
                            tokio::time::timeout(Duration::from_secs(30), input.write_all(bytes)).await
                                .context("Encoder input timed out")?.map_err(|error| encoder_failure(&log, error))?;
                        } else if let Some(mut sink)=image_output.take() {
                            let png=std::mem::take(&mut frame.png);
                            image_output = file_step(&mut writing, move || {
                                sink.push(index, png, pixels)?;
                                if index + 1 == count { sink.finish()?; Ok(None) } else { Ok(Some(sink)) }
                            }).await?;
                        } else { tokio::fs::write(&output, &frame.png).await?; }
                        let submit_ms = submitted.elapsed().as_secs_f64() * 1000.0;
                        let total_ms = frame.started.elapsed().as_secs_f64() * 1000.0;
                        let mut exports = self.exports.lock().await;
                        if let Some(perf) = exports.performance_mut(id) {
                            if index == 0 && perf.report["stages"]["firstCaptureMs"].is_null() {
                                perf.report["stages"]["firstCaptureMs"] = json!(frame.ready.duration_since(perf.started).as_secs_f64() * 1000.0);
                            }
                            perf.capture(index, frame.capture_ms);
                            let mut metrics = json!({"index":index,"time":domain::number(&request["start"])? + index as f64 / fps,"workerIndex":frame.worker,
                                "startMs":frame.started.duration_since(perf.started).as_secs_f64()*1000.0,"totalMs":total_ms,
                                "captureMs":frame.ready.duration_since(frame.started).as_secs_f64()*1000.0,"imageReadyMs":frame.ready.duration_since(perf.started).as_secs_f64()*1000.0,
                                "queueWaitMs":submitted.duration_since(frame.ready).as_secs_f64()*1000.0,"submitMs":submit_ms,"pngBytes":png_bytes,"sampleCount":sampling.samples,"blendMs":blend_ms});
                            for key in ["prepareMs", "reactMs", "readyMs"] { if frame.metrics[key].is_number() { metrics[key] = frame.metrics[key].clone(); } }
                            perf.merge(&json!({"frames":[metrics],"stages":{}}))?;
                        }
                        exports.update(id, &runner, &json!({"phase":"rendering","progress":{"completed":index+1,"total":count}}))?;
                        png_bytes = 0; blend_ms = 0.0;
                    }
                    if let Some(mut input) = input.take() { input.shutdown().await.map_err(|error| encoder_failure(&log, error))?; }
                    let finalizing = Instant::now();
                    let units=if format=="wav" {samples} else {count};
                    self.exports.lock().await.update(id, &runner, &json!({"phase":"finalizing","progress":{"completed":units,"total":units}}))?;
                    if let Some(child) = child.as_mut() {
                        let status = tokio::time::timeout(Duration::from_secs(60), async {
                            loop { if let Some(status) = child.try_wait()? { return anyhow::Ok(status); } tokio::time::sleep(Duration::from_millis(20)).await; }
                        }).await.context("Encoder finalization timed out")??;
                        if !status.success() { return Err(encoder_failure(&log, status)); }
                    }
                    if format == "webp" {
                        let file = output.clone();
                        file_step(&mut writing, move || {
                            finish_webp(&file, width as u32, height as u32, count, fps)?; Ok(None)
                        }).await?;
                    }
                    self.exports.lock().await.performance_stage(id, "finalizeMs", finalizing);
                    Ok(())
                }.await;
                let encoder_failed = encoded.as_ref().err().is_some_and(|error| error.downcast_ref::<EncoderFailure>().is_some());
                // Probe results are reused until an encoder fails at run time,
                // for example after a driver change; the next export re-checks.
                if encoder_failed { super::super::encoders::forget_probes().await; }
                let retry = attempt + 1 < encoders.len() && encoder_failed;
                if retry {
                    // Dropping a CDP evaluate future does not cancel authored
                    // async drawing in that page. Let the bounded speculative
                    // queue settle before reusing its surfaces for frame zero.
                    // Every capture retains its own deadline; errors end the job.
                    while let Some(result) = captures.join_next().await {
                        result?.1.context("Pending frame failed before encoder retry")?;
                    }
                } else { captures.shutdown().await; }
                drop(input);
                if let Some(mut process) = child.take() { process.stop().await?; }
                if let Err(error) = encoded {
                    if !retry { return Err(error); }
                    // A real encoder failure may be specific to this size, session
                    // limit or driver. Retry the same immutable input with the next verified implementation of this codec.
                    self.verify_export(id).await?;
                    continue;
                }
                break;
            }
            while let Some(result) = previews.join_next().await {
                if let Ok(Ok(preview)) = result { let _ = self.exports.lock().await.preview(id, &runner, &preview); }
            }
            if fs::metadata(&output)?.len() == 0 { bail!("Encoder produced an empty file"); }
            self.verify_export(id).await?;
            let saving = Instant::now();
            let (path, temporary) = self.exports.lock().await.begin_upload(id, &runner)?;
            promotion = Some((path.clone(), temporary.clone()));
            match tokio::fs::rename(&output, &temporary).await {
                Ok(()) => {},
                Err(error) if error.kind() == std::io::ErrorKind::CrossesDevices => {
                    let mut source = tokio::fs::File::open(&output).await?;
                    let file = fs::OpenOptions::new().write(true).create_new(true).open(&temporary)?;
                    let mut destination = tokio::fs::File::from_std(file);
                    tokio::io::copy(&mut source, &mut destination).await?;
                    destination.flush().await?;
                }
                Err(error) => return Err(anyhow::Error::new(error).context("Cannot stage export artifact")),
            }
            {
                // Windows FlushFileBuffers requires GENERIC_WRITE. Release
                // the handle before the atomic publication that follows.
                let staged = tokio::fs::OpenOptions::new().read(true).write(cfg!(windows))
                    .open(&temporary).await.context("Cannot open staged export for syncing")?;
                staged.sync_all().await.context("Cannot flush staged export")?;
            }
            tokio::fs::rename(&temporary, &path).await.context("Cannot publish export artifact")?;
            self.exports.lock().await.end_upload(id, Some(path))?;
            promotion = None;
            self.exports.lock().await.performance_stage(id, "hostWriteMs", saving);
            if format=="wav" {return Ok(json!({"status":"completed","cleaned":true,"encoder":used_encoder,"audio":if has_audio {"included"}else{"silent"}}));}
            Ok(json!({"status":"completed","cleaned":true,"encoder":used_encoder,"sourcePrecision":"rgba8","color":if format == "mov" {"rec709"} else {"srgb"},"alpha":request["alpha"],"audio":if has_audio {"included"} else if format=="mp4"||format=="mov" {"none"} else {"not-applicable"}}))
        };
        let monitor = async {
            loop {
                tokio::time::sleep(Duration::from_millis(100)).await;
                let state = self.exports.lock().await.read(id)?;
                if self.cancel.is_cancelled() || state["cancelRequested"] == true { bail!("Export cancelled"); }
            }
        };
        let result = tokio::select! { result = work => result, result = monitor => result };
        if let Some(writer)=writing.take(){let _=writer.await;}
        captures.shutdown().await;
        previews.shutdown().await;
        if let Some(mut child) = child { child.stop().await?; }
        if let Some((path, temporary)) = promotion { let _ = fs::remove_file(path); let _ = fs::remove_file(temporary); }
        let mut exports = self.exports.lock().await;
        if exports.job(id)?.uploading { exports.end_upload(id, None)?; }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::ffmpeg_framerate;

    #[test]
    fn maps_ntsc_presets_to_exact_rational_framerates_for_video_containers() {
        assert_eq!(ffmpeg_framerate("mp4", 23.976), "24000/1001");
        assert_eq!(ffmpeg_framerate("mp4", 24000.0 / 1001.0), "24000/1001");
        assert_eq!(ffmpeg_framerate("mov", 29.97), "30000/1001");
        assert_eq!(ffmpeg_framerate("mov", 30000.0 / 1001.0), "30000/1001");
        assert_eq!(ffmpeg_framerate("mp4", 59.94), "60000/1001");
        assert_eq!(ffmpeg_framerate("mp4", 60000.0 / 1001.0), "60000/1001");
        assert_eq!(ffmpeg_framerate("mp4", 30.0), "30");
        assert_eq!(ffmpeg_framerate("mp4", 25.5), "25.5");
        assert_eq!(ffmpeg_framerate("gif", 23.976), "23.976");
    }
}
