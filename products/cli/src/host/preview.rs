//! CLI preview files and manifest. A sequence is one capture request/browser,
//! and partial frames remain explicitly incomplete if capture or saving fails.
use super::{cli::project_request, domain, files};
use anyhow::{bail, Context, Result};
use base64::Engine;
use serde_json::{json, Value};
use std::{fs, io::Write, path::Path};

const MAX_TIMES: usize = 32;

pub mod video;

#[derive(Debug)]
pub struct Failure { pub report: Value }
impl std::fmt::Display for Failure {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str(self.report["error"].as_str().unwrap_or("Preview failed"))
    }
}
impl std::error::Error for Failure {}

#[derive(Debug)]
pub struct Error {
    pub code: String,
    message: String,
}
impl std::fmt::Display for Error {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str(&self.message)
    }
}
impl std::error::Error for Error {}

pub fn error(code: &str, message: impl Into<String>) -> anyhow::Error {
    Error { code: code.to_owned(), message: message.into() }.into()
}
pub fn error_code(error: &anyhow::Error) -> Option<&str> {
    error.downcast_ref::<Error>().map(|error| error.code.as_str())
}
pub fn failure(error: anyhow::Error, manifest: Option<&Path>, retry: String) -> anyhow::Error {
    let code = error_code(&error).unwrap_or("preview_failed");
    Failure { report: json!({"error":format!("{error:#}"),"errorCode":code,"manifest":manifest,"retry":retry}) }.into()
}

/// Build separate commands for an oversized request without dropping, sorting or
/// deduplicating times. Every command uses a fresh default output directory.
pub fn split_retry(options: &Value, root: &Path, duration: Option<f64>, exclusive_end: bool) -> Option<String> {
    split_retry_for_shell(options, root, duration, exclusive_end, cfg!(windows))
}

fn split_retry_for_shell(options: &Value, root: &Path, duration: Option<f64>, exclusive_end: bool, windows: bool) -> Option<String> {
    let values: Value = serde_json::from_str(options["times"].as_str()?).ok()?;
    let values = values.as_array()?;
    if values.len() <= MAX_TIMES { return None; }
    if values.iter().any(|value| domain::number(value).map_or(true, |time| time < 0.0 || duration.is_some_and(|end| if exclusive_end { time >= end } else { time > end }))) {
        return Some("Correct invalid or out-of-range times, then split them into batches of at most 32".into());
    }
    if options["contact-sheet"] == true && options["columns"].as_str().is_some_and(|value| !value.parse::<u64>().is_ok_and(|n| (1..=8).contains(&n))) {
        return Some("Correct --columns to an integer from 1 to 8, then split times into batches of at most 32".into());
    }
    // Windows terminals use PowerShell quoting; POSIX shells escape embedded quotes.
    let quote = |text: &str| if windows { format!("'{}'", text.replace('\'', "''")) }
        else { format!("'{}'", text.replace('\'', "'\\''")) };
    let target = if let Some(file) = options["file"].as_str() {
        format!("--file {} --project {}", quote(file), quote(&files::display_path(root)))
    } else {
        format!("--project {}", quote(&files::display_path(root)))
    };
    let sheet = if options["contact-sheet"] == true {
        format!(" --contact-sheet{}", options["columns"].as_str().map(|columns| format!(" --columns {}", quote(columns))).unwrap_or_default())
    } else { String::new() };
    Some(values.chunks(MAX_TIMES).enumerate().map(|(index, chunk)| {
        let playback = if index == 0 && options["check-playback"] == true { " --check-playback" } else { "" };
        let guard = if windows { "; if ($LASTEXITCODE -ne 0) { throw 'Preview batch failed' }" } else { "" };
        format!("mh preview {target} --times {}{sheet}{playback}{guard}", quote(&serde_json::to_string(chunk).expect("JSON values serialize")))
    }).collect::<Vec<_>>().join(if windows { "\n" } else { " && " }))
}

pub fn save_frame(mut frame: Value, path: &Path) -> Result<Value> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(
        frame["base64"]
            .as_str()
            .context("Preview pixels unavailable")?,
    )?;
    files::atomic_write(path, &bytes)?;
    frame.as_object_mut().unwrap().shift_remove("base64");
    frame["output"] = json!(path);
    Ok(frame)
}

/// Agents carry this receipt through every later request, so it names only the
/// images and exceptions. The on-disk manifest keeps versions, sizes and the
/// Studio URL; normal frames are current, so only deviations are repeated.
pub fn cli_view(manifest: &Value) -> Value {
    let file_name = |value: &Value| value.as_str().map(|path| Path::new(path).file_name()
        .map_or_else(|| path.to_owned(), |name| name.to_string_lossy().into_owned()));
    let frames: Vec<Value> = manifest["frames"].as_array().into_iter().flatten().map(|frame| {
        let mut item = json!({"time":frame["time"]});
        if let Some(file) = file_name(&frame["output"]) { item["file"] = json!(file); }
        for key in ["displayed", "currentSource", "currentData"] {
            if frame.get(key).is_some_and(|value| *value != true) { item[key] = frame[key].clone(); }
        }
        for key in ["buildId", "revision"] {
            if frame.get(key).is_some_and(|value| *value != manifest[key]) { item[key] = frame[key].clone(); }
        }
        for key in ["error", "errorCode"] {
            if let Some(value) = frame.get(key) { item[key] = value.clone(); }
        }
        item
    }).collect();
    let mut result = json!({"complete":manifest["complete"] == true});
    if let Some(directory) = manifest["manifest"].as_str().and_then(|path| Path::new(path).parent()) {
        result["directory"] = json!(files::display_path(directory));
    }
    if let Some(sheet) = file_name(&manifest["contactSheet"]["output"]) { result["contactSheet"] = json!(sheet); }
    result["frames"] = json!(frames);
    for key in ["status", "error", "errorCode"] {
        if manifest["complete"] != true { if let Some(value) = manifest.get(key) { result[key] = value.clone(); } }
    }
    result
}

pub fn times(input: &Value, duration: f64) -> Result<Vec<f64>> {
    let times = if let Some(times) = input.get("times") {
        if input.get("time").is_some() {
            bail!("Use time or times, not both");
        }
        let times = times
            .as_array()
            .context("times must be an array of project seconds")?;
        if times.is_empty() || times.len() > MAX_TIMES {
            let shell = if cfg!(windows) { " Suggested commands use PowerShell." } else { "" };
            bail!("Preview sequence requires 1–32 times. Split requests into batches; each batch captures its own version, so compare manifests if one version is required.{shell}");
        }
        times
            .iter()
            .map(domain::number)
            .collect::<Result<Vec<_>>>()?
    } else {
        vec![domain::number(&input["time"])?]
    };
    if times.iter().any(|time| *time < 0.0 || *time > duration) {
        bail!("Preview requires project times within [0, {duration}] seconds");
    }
    Ok(times)
}

pub fn sequence(
    session: &Value,
    state: &Value,
    requested: Value,
    directory: &Path,
    contact_sheet: bool,
    columns: u64,
    claimed: &mut bool,
) -> Result<Value> {
    let times = times(
        &json!({"times":requested}),
        domain::number(&state["document"]["settings"]["duration"])?,
    )?;
    fs::create_dir_all(directory)?;
    let manifest_path = directory.join("manifest.json");
    let paths: Vec<_> = (0..times.len())
        .map(|index| directory.join(format!("frame-{index:04}.png")))
        .collect();
    let sheet_path = directory.join("contact-sheet.png");
    for path in paths.iter().chain(std::iter::once(&manifest_path)).chain(contact_sheet.then_some(&sheet_path)) {
        if path.exists() {
            bail!(error("preview_output_exists", format!(
                "Preview output already exists: {}; choose a new output directory",
                path.display()
            )));
        }
    }
    let mut manifest = json!({"complete":false,"status":"capturing","requestedTimes":times,"frames":[],
        "buildId":state["buildId"],"revision":state["document"]["revision"],"manifest":manifest_path,
        "width":state["document"]["settings"]["width"],"height":state["document"]["settings"]["height"],
        "audio":"not-applicable","studioUrl":session["url"]});
    // Claim this output set exclusively before capture; concurrent callers must
    // not both pass the existence check and overwrite each other's manifest.
    let mut claim = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&manifest_path)
        .map_err(|cause| if cause.kind() == std::io::ErrorKind::AlreadyExists {
            error("preview_output_exists", format!("Preview output already exists: {}; choose a new output directory", manifest_path.display()))
        } else { cause.into() })
        .with_context(|| format!("Cannot claim preview output {}", manifest_path.display()))?;
    *claimed = true;
    claim.write_all(&serde_json::to_vec_pretty(&manifest)?)?;
    claim.sync_all()?;
    drop(claim);
    let result = (|| -> Result<()> {
        let mut captured = project_request(
            session,
            "preview/capture",
            Some(
                json!({"times":times,"format":"png","contactSheet":contact_sheet,"columns":columns,"expectedBuildId":state["buildId"],"expectedRevision":state["document"]["revision"]}),
            ),
        )?;
        let frames: Vec<Value> = serde_json::from_value(captured["frames"].take())
            .context("Preview sequence frames unavailable")?;
        if frames.len() > paths.len() {
            bail!("Preview returned too many frames");
        }
        for (index, frame) in frames.into_iter().enumerate() {
            if frame["buildId"] != state["buildId"]
                || frame["revision"] != state["document"]["revision"]
                || frame["time"].as_f64() != Some(times[index])
            {
                bail!("Preview returned a frame from a different version or time");
            }
            manifest["frames"]
                .as_array_mut()
                .unwrap()
                .push(save_frame(frame, &paths[index])?);
            files::atomic_json(&manifest_path, &manifest)?;
        }
        if captured["complete"] != true {
            return Err(error(captured["errorCode"].as_str().unwrap_or("preview_failed"),
                captured["error"].as_str().unwrap_or("Preview sequence did not complete")));
        }
        if manifest["frames"].as_array().unwrap().len() != times.len() {
            bail!("Preview sequence is missing frames");
        }
        if contact_sheet {
            manifest["contactSheet"] = save_frame(captured["contactSheet"].take(), &sheet_path)?;
        }
        Ok(())
    })();
    match result {
        Ok(()) => {
            manifest["complete"] = json!(true);
            manifest["status"] = json!("completed");
        }
        Err(error) => {
            manifest["status"] = json!("failed");
            manifest["error"] = json!(format!("{error:#}"));
            manifest["errorCode"] = json!(error_code(&error).unwrap_or("preview_failed"));
        }
    }
    files::atomic_json(&manifest_path, &manifest)?;
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn oversized_retry_preserves_every_time_and_uses_valid_independent_batches() -> Result<()> {
        let values = (0..70).map(|i| json!((69 - i) as f64 / 100.0)).chain([json!(0.2), json!(0.2)]).collect::<Vec<_>>();
        let options = json!({"times":serde_json::to_string(&values)?, "contact-sheet":true, "columns":"3", "output-dir":"already-used"});
        let retry = split_retry(&options, Path::new("/work/project"), Some(1.0), false).unwrap();
        let commands: Vec<_> = retry.split(if cfg!(windows) { "\n" } else { " && " }).collect();
        assert_eq!(commands.len(), 3);
        let mut recovered = Vec::new();
        for command in commands {
            assert!(command.contains("--contact-sheet --columns '3'"));
            assert!(!command.contains("--output-dir"));
            let array = command.split("--times '").nth(1).unwrap().split('\'').next().unwrap();
            let batch: Vec<Value> = serde_json::from_str(array)?;
            times(&json!({"times":batch}), 1.0)?;
            recovered.extend(batch);
        }
        assert_eq!(recovered, values);
        let invalid = json!({"times":serde_json::to_string(&vec![2; 33])?});
        assert!(!split_retry(&invalid, Path::new("/work"), Some(1.0), false).unwrap().starts_with("mh preview"));
        assert!(split_retry(&json!({"times":"[0,1]"}), Path::new("/work"), Some(1.0), false).is_none());
        Ok(())
    }

    #[test]
    fn powershell_batches_quote_paths_and_stop_after_every_failure() -> Result<()> {
        let options = json!({"file":"clip's name.mp4", "times":serde_json::to_string(&vec![0.5; 65])?});
        let retry = split_retry_for_shell(&options, Path::new("/project"), Some(1.0), true, true).unwrap();
        let commands: Vec<_> = retry.lines().collect();
        assert_eq!(commands.len(), 3);
        for command in commands {
            assert!(command.contains("--file 'clip''s name.mp4'"));
            assert!(command.ends_with("; if ($LASTEXITCODE -ne 0) { throw 'Preview batch failed' }"));
            let array = command.split("--times '").nth(1).unwrap().split('\'').next().unwrap();
            let batch: Vec<Value> = serde_json::from_str(array)?;
            times(&json!({"times":batch}), 1.0)?;
        }
        Ok(())
    }

    #[test]
    fn saved_file_batches_preserve_target_and_do_not_repeat_playback() -> Result<()> {
        let options = json!({"file":"clip's name.mp4", "times":serde_json::to_string(&vec![0.5; 33])?, "check-playback":true});
        let retry = split_retry(&options, Path::new("/project"), Some(1.0), true).unwrap();
        let escaped = if cfg!(windows) { "--file 'clip''s name.mp4'" } else { "--file 'clip'\\''s name.mp4'" };
        assert_eq!(retry.matches(escaped).count(), 2);
        assert_eq!(retry.matches("--check-playback").count(), 1);
        assert!(!split_retry(&options, Path::new("/project"), Some(0.5), true).unwrap().starts_with("mh preview"));
        Ok(())
    }

    #[test]
    fn stdout_names_images_and_deviations_while_the_manifest_keeps_details() {
        let manifest = json!({"complete":false,"status":"failed","buildId":"current","revision":2,
            "error":"frame failed","manifest":"/outside/previews/p1/manifest.json","studioUrl":"http://127.0.0.1:1/projects/p",
            "contactSheet":{"output":"/outside/previews/p1/contact-sheet.png","width":960,"height":270},"frames":[
                {"buildId":"current","revision":2,"time":0,"index":0,"output":"/outside/previews/p1/frame-0000.png","displayed":true,"currentSource":true,"currentData":true},
                {"buildId":"other","revision":3,"time":1,"currentSource":false,"error":"changed"}]});
        let compact = cli_view(&manifest);
        assert_eq!(compact["frames"][0], json!({"time":0,"file":"frame-0000.png"}));
        assert_eq!(compact["frames"][1], json!({"time":1,"currentSource":false,"buildId":"other","revision":3,"error":"changed"}));
        assert_eq!(compact["directory"], "/outside/previews/p1");
        assert_eq!(compact["contactSheet"], "contact-sheet.png");
        assert_eq!((compact["complete"].clone(), compact["error"].clone()), (json!(false), manifest["error"].clone()));
        for key in ["buildId", "studioUrl", "manifest", "requestedTimes"] { assert!(compact.get(key).is_none()); }
        assert_eq!(manifest["frames"][0]["revision"], 2);
        let complete = cli_view(&json!({"complete":true,"status":"completed","manifest":"m.json","frames":[]}));
        assert!(complete.get("status").is_none());
    }
    #[test]
    fn validates_the_entire_sequence_before_capture_without_sorting_or_deduplicating() {
        assert_eq!(
            times(&json!({"times":[2,0,2,1]}), 2.0).unwrap(),
            vec![2.0, 0.0, 2.0, 1.0]
        );
        for input in [
            json!({"times":[]}),
            json!({"times":[1,-1]}),
            json!({"times":[1,3]}),
            json!({"times":[null]}),
            json!({"times":"[1]"}),
            json!({"times":[1],"time":1}),
            json!({"times":vec![0;33]}),
        ] {
            assert!(times(&input, 2.0).is_err());
        }
    }
}
