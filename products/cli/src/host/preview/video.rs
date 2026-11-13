//! Optional inspection of a saved audio/video file. No project session is opened.
use super::super::{encoders, files, process};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::{ffi::OsString, fs, io::Write, path::{Path, PathBuf}, time::Duration};
use tokio_util::sync::CancellationToken;
mod playback;

pub fn run(options: &Value, project: &Path) -> Result<Value> {
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    runtime.block_on(async {
        let cancel = CancellationToken::new();
        let work = inspect(options, project, &cancel);
        tokio::pin!(work);
        tokio::select! {
            biased;
            signal = crate::platform::termination() => {
                signal?;
                cancel.cancel();
                let _ = work.await;
                bail!("Media inspection cancelled");
            },
            result = &mut work => result.map(|result| cli_view(&result)),
        }
    })
}

/// Media facts stay complete; image paths are shortened as in project previews.
/// The on-disk manifest keeps absolute paths and the requested times.
fn cli_view(result: &Value) -> Value {
    let mut view = result.clone();
    let object = view.as_object_mut().unwrap();
    for key in ["manifest", "requestedTimes", "frames", "contactSheet"] { object.shift_remove(key); }
    for key in ["file", "output"] {
        if let Some(path) = result[key].as_str() { object.insert(key.into(), json!(files::display_path(Path::new(path)))); }
    }
    let name = |path: &Value| path.as_str().and_then(|path| Path::new(path).file_name()).map(|name| name.to_string_lossy().into_owned());
    if let Some(directory) = result["manifest"].as_str().and_then(|path| Path::new(path).parent()) {
        object.insert("directory".into(), json!(files::display_path(directory)));
        if let Some(sheet) = name(&result["contactSheet"]["output"]) { object.insert("contactSheet".into(), json!(sheet)); }
        object.insert("frames".into(), result["frames"].as_array().into_iter().flatten()
            .map(|frame| json!({"time":frame["time"],"file":name(&frame["output"])})).collect());
    }
    view
}

/// Mean and sample peak of the first audio stream from FFmpeg volumedetect,
/// decoding audio only. Unknown when FFmpeg is unavailable or reports no level.
async fn audio_level(file: &Path, cancel: &CancellationToken) -> Value {
    let Ok(program) = encoders::ffmpeg() else { return Value::Null };
    let Some(program) = program.to_str() else { return Value::Null };
    let args: Vec<String> = ["-hide_banner", "-nostdin", "-nostats", "-i", &file.to_string_lossy(),
        "-map", "0:a:0", "-vn", "-af", "volumedetect", "-f", "null", "-"].iter().map(|arg| arg.to_string()).collect();
    let Ok(cwd) = std::env::current_dir() else { return Value::Null };
    let Ok((_, log)) = process::run_output(program, &args, &cwd, None, cancel, Duration::from_secs(120), None).await else { return Value::Null };
    let log = String::from_utf8_lossy(&log);
    let level = |name: &str| log.lines().rev().find_map(|line| line.split_once(name)?.1.trim().strip_suffix(" dB")?.trim().parse::<f64>().ok());
    match (level("mean_volume:"), level("max_volume:")) {
        (None, None) => Value::Null,
        (mean, peak) => json!({"meanDb":mean,"peakDb":peak}),
    }
}

async fn tool(program: OsString, args: Vec<String>, cancel: &CancellationToken) -> Result<Vec<u8>> {
    let program = program.to_str().context("Media tool path is not UTF-8")?;
    process::run(program, &args, &std::env::current_dir()?, None, cancel, Duration::from_secs(60)).await
        .with_context(|| format!("Media inspection uses bundled ffprobe/FFmpeg or the MH_FFPROBE / MH_FFMPEG overrides (PATH in development). Failed running {program}"))
}

fn number(value: &Value) -> Option<f64> {
    value.as_f64().or_else(|| value.as_str()?.parse().ok()).filter(|n: &f64| n.is_finite() && *n > 0.0)
}

fn frame_rate(value: &Value) -> Option<f64> {
    let (n, d) = value.as_str()?.split_once('/')?;
    let fps = n.parse::<f64>().ok()? / d.parse::<f64>().ok()?;
    (fps.is_finite() && fps > 0.0).then_some(fps)
}

fn display_size(width: &Value, height: &Value, rotation: f64) -> (Value, Value) {
    let quarter_turns = rotation / 90.0;
    if (quarter_turns - quarter_turns.round()).abs() > 0.0001 {
        return (Value::Null, Value::Null); // A non-right-angle rotation needs decoded dimensions.
    }
    if (quarter_turns.round() as i64).rem_euclid(2) == 1 { (height.clone(), width.clone()) }
    else { (width.clone(), height.clone()) }
}

fn metadata(probe: &Value, file: &Path, bytes: u64) -> Result<Value> {
    let streams = probe["streams"].as_array().context("Media metadata has no streams")?;
    let audio: Vec<_> = streams.iter().filter(|s| s["codec_type"] == "audio")
        .map(|s| json!({"codec":s["codec_name"],"sampleRate":number(&s["sample_rate"]),"channels":s["channels"]})).collect();
    let Some(video) = streams.iter().find(|s| s["codec_type"] == "video" && s["disposition"]["attached_pic"] != 1) else {
        let track = streams.iter().find(|s| s["codec_type"] == "audio")
            .context("The file has no video or audio stream")?;
        let duration = number(&track["duration"]).or_else(|| number(&probe["format"]["duration"]))
            .context("The audio has no finite positive duration")?;
        return Ok(json!({"file":file,"bytes":bytes,"duration":duration,
            "audio":"included","audioStreams":audio}));
    };
    let duration = number(&video["duration"]).or_else(|| number(&probe["format"]["duration"]))
        .context("The video has no finite positive duration")?;
    let frame_count = video["nb_frames"].as_u64()
        .or_else(|| video["nb_frames"].as_str()?.parse::<u64>().ok()).filter(|count| *count > 0);
    let rotation = video["side_data_list"].as_array()
        .and_then(|entries| entries.iter().find_map(|entry| entry["rotation"].as_f64()))
        .or_else(|| video["tags"]["rotate"].as_str()?.parse::<f64>().ok())
        .filter(|angle| angle.is_finite()).unwrap_or(0.0).rem_euclid(360.0);
    let (width, height) = display_size(&video["width"], &video["height"], rotation);
    Ok(json!({"file":file,"bytes":bytes,"frameCount":frame_count,"width":width,"height":height,
        "encodedWidth":video["width"],"encodedHeight":video["height"],"rotation":rotation,
        "fps":frame_rate(&video["avg_frame_rate"]),"duration":duration,"videoCodec":video["codec_name"],
        "audio":if audio.is_empty() {"none"} else {"included"},"audioStreams":audio}))
}

fn png_size(bytes: &[u8]) -> Result<(u32, u32)> {
    let size = bytes.get(16..24).context("Decoded PNG is missing its dimensions")?;
    Ok((u32::from_be_bytes(size[..4].try_into()?), u32::from_be_bytes(size[4..].try_into()?)))
}

fn absolute(path: &str) -> Result<PathBuf> {
    let path = Path::new(path);
    Ok(if path.is_absolute() { path.to_owned() } else { std::env::current_dir()?.join(path) })
}

fn save_new(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() { fs::create_dir_all(parent)?; }
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(path)
        .with_context(|| format!("Cannot create {}; choose a new output path", path.display()))?;
    if let Err(error) = file.write_all(bytes).and_then(|_| file.sync_all()) {
        drop(file);
        let _ = fs::remove_file(path);
        return Err(error.into());
    }
    Ok(())
}

async fn frame(file: &Path, time: f64, cancel: &CancellationToken) -> Result<Vec<u8>> {
    let bytes = tool(encoders::ffmpeg()?, vec!["-v".into(),"error".into(),"-nostdin".into(),
        "-ss".into(),time.to_string(),"-i".into(),file.to_string_lossy().into_owned(),
        "-map".into(),"0:V:0".into(),"-frames:v".into(),"1".into(),"-an".into(),
        "-threads".into(),"1".into(),"-f".into(),"image2pipe".into(),"-c:v".into(),"png".into(),"pipe:1".into()], cancel).await?;
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        bail!("No decoded video frame at or after {time}s; choose an earlier time within the video");
    }
    Ok(bytes)
}

async fn sheet(paths: &[PathBuf], times: &[f64], columns: u64, cancel: &CancellationToken) -> Result<Vec<u8>> {
    let mut args = vec!["-v".into(),"error".into(),"-nostdin".into(),"-filter_complex_threads".into(),"1".into()];
    for path in paths { args.extend(["-i".into(),path.to_string_lossy().into_owned()]); }
    let font = contact_sheet_font().map(|path| format!("fontfile={}:", filter_value(&path.to_string_lossy().replace('\\',"/")))).unwrap_or_default();
    let mut filters: Vec<_> = times.iter().enumerate().map(|(i, time)| format!(
        "[{i}:v]scale=480:-1,setsar=1,pad=iw:ih+32:0:32:color=white,drawtext={font}text='{}s':fontsize=18:fontcolor=black:x=10:y=6[f{i}]", time
    )).collect();
    let count = times.len() as u64;
    if count == 1 {
        filters.push("[f0]null[out]".into());
    } else {
        let inputs = (0..count).map(|i| format!("[f{i}]")).collect::<String>();
        // xstack uses sums for layout coordinates, rather than multiplication.
        let layout = (0..count).map(|i| {
            let y = std::iter::repeat_n("h0", (i / columns) as usize).collect::<Vec<_>>().join("+");
            format!("{}_{}", (i % columns) * 480, if y.is_empty() { "0" } else { &y })
        }).collect::<Vec<_>>().join("|");
        filters.push(format!("{inputs}xstack=inputs={count}:layout={layout}:fill=0xeeeeee[out]"));
    }
    args.extend(["-filter_complex".into(),filters.join(";"),"-map".into(),"[out]".into(),
        "-frames:v".into(),"1".into(),"-threads".into(),"1".into(),"-f".into(),"image2pipe".into(),"-c:v".into(),"png".into(),"pipe:1".into()]);
    tool(encoders::ffmpeg()?, args, cancel).await
        .context("Contact sheets require an FFmpeg build with drawtext and xstack filters; omit --contact-sheet to extract frames only")
}

// The bundled drawtext build uses FreeType without a separately installed
// fontconfig database. Use an existing OS font; no system font is redistributed.
fn contact_sheet_font() -> Option<PathBuf> {
    let paths: Vec<PathBuf> = if cfg!(windows) {
        let root = std::env::var_os("WINDIR").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("C:/Windows"));
        ["arial.ttf","segoeui.ttf"].iter().map(|name| root.join("Fonts").join(name)).collect()
    } else if cfg!(target_os="macos") {
        ["/System/Library/Fonts/Supplemental/Arial.ttf","/Library/Fonts/Arial.ttf"].iter().map(PathBuf::from).collect()
    } else {
        ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf","/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf"].iter().map(PathBuf::from).collect()
    };
    paths.into_iter().find(|path| path.is_file())
}

fn filter_value(value: &str) -> String {
    // FFmpeg parses the graph and the filter options separately. Escape each
    // layer, including drive colons and quotes, without involving a shell.
    let escape = |text: &str, special: &str| text.chars().flat_map(|c| {
        if special.contains(c) || c.is_whitespace() { vec!['\\',c] } else { vec![c] }
    }).collect::<String>();
    escape(&escape(value,"\\':"),"\\'[],;")
}

async fn inspect(options: &Value, project: &Path, cancel: &CancellationToken) -> Result<Value> {
    let file = fs::canonicalize(options["file"].as_str().context("--file needs an audio or video path")?)
        .context("Cannot read the media file")?;
    if !file.is_file() { bail!("--file must name an existing audio or video file"); }
    let original = fs::metadata(&file)?;
    let probe = tool(crate::media_tools::executable("ffprobe")?, vec![
        "-v".into(),"error".into(),"-show_entries".into(),
        "format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,duration,nb_frames,sample_rate,channels:stream_disposition=attached_pic:stream_side_data=rotation:stream_tags=rotate".into(),
        "-of".into(),"json".into(),"-i".into(),file.to_string_lossy().into_owned()], cancel).await?;
    let mut result = metadata(&serde_json::from_slice(&probe).context("Invalid ffprobe metadata")?, &file, original.len())?;
    let frames_requested = options.get("time").is_some() || options.get("times").is_some();
    if frames_requested && result.get("videoCodec").is_none() {
        bail!("The file contains audio only; omit --time and --times to inspect its duration and audio levels");
    }
    if result["audio"] == "included" { result["audioLevel"] = audio_level(&file, cancel).await; }
    if options["check-playback"] == true {
        result["playback"] = playback::check(&file, result["duration"].as_f64().unwrap(), project, cancel).await?;
        unchanged(&file, &original)?;
    }
    if !frames_requested { unchanged(&file, &original)?; return Ok(result); }
    let requested = if let Some(times) = options["times"].as_str() {
        json!({"times":serde_json::from_str::<Value>(times).context("--times requires a JSON array")?})
    } else {
        json!({"time":options["time"].as_str().context("--time is required")?.parse::<f64>().context("--time requires finite seconds")?})
    };
    let duration = result["duration"].as_f64().unwrap();
    let times = super::times(&requested, duration).map_err(|error| {
        let mut retry_options = options.clone();
        retry_options["file"] = json!(file);
        if let Some(retry) = super::split_retry(&retry_options, project, Some(duration), true) {
            super::failure(error, None, retry)
        } else { error }
    })?;
    if times.iter().any(|time| *time >= duration) { bail!("Video times must be within [0, {duration}) seconds; choose a time before the end"); }
    let columns = options["columns"].as_str().map(str::parse::<u64>).transpose().context("--columns requires an integer from 1 to 8")?.unwrap_or(4);
    if !(1..=8).contains(&columns) { bail!("--columns requires an integer from 1 to 8"); }
    if options.get("time").is_some() {
        let path = absolute(options["output"].as_str().context("--output is required")?)?;
        if path.extension().and_then(|s| s.to_str()).is_none_or(|s| !s.eq_ignore_ascii_case("png")) { bail!("Saved video frame output must use .png"); }
        let bytes = frame(&file, times[0], cancel).await?;
        let (width, height) = png_size(&bytes)?;
        unchanged(&file, &original)?;
        save_new(&path, &bytes)?;
        result["time"] = json!(times[0]); result["output"] = json!(path);
        result["width"] = json!(width); result["height"] = json!(height);
        return Ok(result);
    }
    let directory = match options["output-dir"].as_str() {
        Some(path) => absolute(path)?,
        None => project.join(".tmp/previews").join(uuid::Uuid::new_v4().to_string()),
    };
    let manifest = directory.join("manifest.json");
    let paths: Vec<_> = (0..times.len()).map(|i| directory.join(format!("frame-{i:04}.png"))).collect();
    let contact = directory.join("contact-sheet.png");
    let contact_sheet = options["contact-sheet"] == true;
    for path in paths.iter().chain(std::iter::once(&manifest)).chain(contact_sheet.then_some(&contact)) {
        if path.exists() { bail!("Preview output already exists: {}; choose a new output directory", path.display()); }
    }
    result["complete"] = json!(false); result["requestedTimes"] = json!(times); result["frames"] = json!([]); result["manifest"] = json!(manifest);
    save_new(&manifest, &serde_json::to_vec_pretty(&result)?)?;
    let work = async {
        for (index, time) in times.iter().enumerate() {
            let bytes = frame(&file, *time, cancel).await?;
            let (width, height) = png_size(&bytes)?;
            unchanged(&file, &original)?;
            save_new(&paths[index], &bytes)?;
            result["frames"].as_array_mut().unwrap().push(json!({"time":time,"output":paths[index],"width":width,"height":height}));
            files::atomic_json(&manifest, &result)?;
        }
        if contact_sheet {
            let bytes = sheet(&paths, &times, columns, cancel).await?;
            let (width, height) = png_size(&bytes)?;
            unchanged(&file, &original)?;
            save_new(&contact, &bytes)?;
            result["contactSheet"] = json!({"output":contact,"width":width,"height":height});
        }
        Ok::<_,anyhow::Error>(())
    }.await;
    result["complete"] = json!(work.is_ok());
    if let Err(error) = &work { result["error"] = json!(format!("{error:#}")); }
    files::atomic_json(&manifest, &result)?;
    if let Err(error) = work {
        let quote = |s: &str| format!("'{}'", s.replace('\'', "'\\''"));
        let retry = format!("mh preview --file {} --times {}{}", quote(&file.to_string_lossy()), quote(&serde_json::to_string(&times)?), if contact_sheet { " --contact-sheet" } else { "" });
        return Err(super::failure(error, Some(&manifest), retry));
    }
    Ok(result)
}

fn unchanged(path: &Path, original: &fs::Metadata) -> Result<()> {
    let current = fs::metadata(path)?;
    if current.len() != original.len() || current.modified()? != original.modified()? {
        bail!("The media file changed during inspection; inspect the finished file again");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audio_metadata_ignores_cover_art_and_has_no_video_dimensions() -> Result<()> {
        let probe = json!({"streams":[
            {"codec_type":"video","codec_name":"mjpeg","width":300,"height":300,"disposition":{"attached_pic":1}},
            {"codec_type":"audio","codec_name":"mp3","sample_rate":"48000","channels":2,"duration":"1.5"}
        ],"format":{"duration":"2"}});
        let result = metadata(&probe, Path::new("music.mp3"), 123)?;
        assert_eq!(result["duration"], 1.5);
        assert_eq!(result["audioStreams"], json!([{"codec":"mp3","sampleRate":48000.0,"channels":2}]));
        for key in ["width", "height", "frameCount", "fps", "videoCodec"] { assert!(result.get(key).is_none()); }
        Ok(())
    }

    #[test]
    fn audio_duration_can_use_container_metadata_but_must_be_finite() -> Result<()> {
        let mut probe = json!({"streams":[{"codec_type":"audio","duration":"N/A"}],"format":{"duration":"2"}});
        assert_eq!(metadata(&probe, Path::new("music.wav"), 1)?["duration"], 2.0);
        probe["format"]["duration"] = json!("inf");
        assert!(metadata(&probe, Path::new("music.wav"), 1).unwrap_err().to_string().contains("finite positive duration"));
        Ok(())
    }

    #[test]
    fn arbitrary_display_rotation_does_not_invent_metadata_dimensions() -> Result<()> {
        let probe = json!({"streams":[{"codec_type":"video","width":64,"height":48,
            "duration":"2","avg_frame_rate":"10/1","side_data_list":[{"rotation":45}]}]});
        let result = metadata(&probe, Path::new("video.mp4"), 123)?;
        assert!(result["width"].is_null()); assert!(result["height"].is_null());
        assert_eq!(result["encodedWidth"], 64); assert_eq!(result["encodedHeight"], 48);
        assert_eq!(result["rotation"].as_f64(), Some(45.0)); assert_eq!(result["bytes"], 123);
        Ok(())
    }

    #[test]
    fn receipt_names_images_and_keeps_media_facts() {
        let result = json!({"file":"/outside/video.mp4","bytes":9,"fps":30.0,"audio":"included","audioLevel":{"meanDb":-20.5,"peakDb":-1.0},
            "complete":true,"requestedTimes":[0.5],"manifest":"/outside/previews/p2/manifest.json",
            "frames":[{"time":0.5,"output":"/outside/previews/p2/frame-0000.png","width":64,"height":48}],
            "contactSheet":{"output":"/outside/previews/p2/contact-sheet.png","width":480,"height":68}});
        let view = cli_view(&result);
        assert_eq!(view["frames"], json!([{"time":0.5,"file":"frame-0000.png"}]));
        assert_eq!((view["directory"].clone(), view["contactSheet"].clone()), (json!("/outside/previews/p2"), json!("contact-sheet.png")));
        assert_eq!((view["fps"].clone(), view["audioLevel"]["peakDb"].clone(), view["complete"].clone()), (json!(30.0), json!(-1.0), json!(true)));
        assert!(view.get("manifest").is_none() && view.get("requestedTimes").is_none());
        assert_eq!(cli_view(&json!({"file":"/outside/video.mp4","bytes":9})), json!({"file":"/outside/video.mp4","bytes":9}));
    }
}
