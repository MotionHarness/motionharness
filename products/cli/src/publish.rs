//! Durable publishing drafts shared by Studio and the Agent-facing CLI.
use crate::{
    host::{
        archive,
        assets::{self, Assets},
        files, process, workspace,
    },
    hub::{self, Hub},
};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

const DEFAULT_LIMIT: u64 = 200 * 1024 * 1024;

fn root() -> Result<PathBuf> {
    let dir = crate::platform::settings_directory()?.join("publication-drafts");
    files::private_directory(&dir)?;
    Ok(dir)
}
fn uid() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn valid_id(id: &str) -> Result<()> {
    ensure!(
        uuid::Uuid::parse_str(id).is_ok_and(|value| value.to_string() == id),
        "Invalid publication draft ID"
    );
    Ok(())
}
fn id(input: &Value) -> Result<&str> {
    let id = text(input, "id")?;
    valid_id(id)?;
    Ok(id)
}
fn text<'a>(input: &'a Value, key: &str) -> Result<&'a str> {
    input[key]
        .as_str()
        .with_context(|| format!("Missing {key}"))
}
fn revision(input: &Value) -> Result<u64> {
    input["revision"]
        .as_u64()
        .context("Missing publication draft revision")
}

struct Draft {
    base: PathBuf,
    value: Value,
    _lock: fs::File,
}
impl Draft {
    fn open(base: PathBuf) -> Result<Self> {
        let lock = crate::platform::lock_file_in_private_directory(&base.join("draft.lock"))?;
        fs2::FileExt::lock_exclusive(&lock)?;
        let value = files::json(&base.join("draft.json"))?;
        Ok(Self {
            base,
            value,
            _lock: lock,
        })
    }
    fn input(input: &Value) -> Result<Self> {
        Self::open(root()?.join(id(input)?))
    }
    fn save(&self) -> Result<()> {
        files::atomic_json(&self.base.join("draft.json"), &self.value)
    }
    fn work(&self) -> PathBuf {
        self.base
            .join("working")
            .join(self.value["generation"].as_str().unwrap())
    }
    fn revision(&self) -> u64 {
        self.value["revision"].as_u64().unwrap()
    }
    fn check(&self, input: &Value) -> Result<()> {
        ensure!(
            revision(input)? == self.revision(),
            "Publication draft changed; reload before continuing"
        );
        Ok(())
    }
    fn editable(&self) -> Result<()> {
        ensure!(self.value["attempt"].is_null() || self.value["attempt"]["state"] == "invalid", "This version was already submitted or is awaiting a receipt. Resume it or create a separate draft.");
        Ok(())
    }
    fn invalidate(&mut self) {
        self.value["revision"] = json!(self.revision() + 1);
        for key in [
            "inspection",
            "verification",
            "frozen",
            "task",
            "attempt",
            "submission",
        ] {
            self.value.as_object_mut().unwrap().remove(key);
        }
    }
    fn source_changed(&self) -> Result<bool> {
        let source = Path::new(text(&self.value, "source")?);
        Ok(source_stamp(source).ok().as_ref()
            != self.value["sourceStamp"]
                .as_str()
                .map(|s| s.to_owned())
                .as_ref())
    }
    fn receipt(&self) -> Result<Value> {
        let mut value = self.value.clone();
        value["directory"] = json!(self.work());
        value["sourceChanged"] = json!(self.source_changed()?);
        if value["task"]["status"] == "running" && value["task"]["daemonPid"] != std::process::id()
        {
            value["task"]["status"] = json!("interrupted");
        }
        if let Some(attempt) = value.as_object_mut().unwrap().remove("attempt") {
            value["submissionAttempt"] = json!({"owner":attempt["owner"],"state":attempt["state"]});
        }
        value.as_object_mut().unwrap().remove("sourceStamp");
        Ok(value)
    }
}

/// Source changes are detected from the same package input as pack/unpack,
/// including author data and originals, and never from its project history.
fn source_stamp(source: &Path) -> Result<String> {
    if source.is_file() {
        return Ok(hub::source(source)?.1);
    }
    let snapshot = workspace::Snapshot::read(source)?;
    let document = fs::read(source.join("document.json")).unwrap_or_default();
    let audio = fs::read(source.join(crate::host::audio_layout::FILE)).unwrap_or_default();
    // Objects are content-addressed; edits produce new references in this source set.
    Ok(files::hash(&serde_json::to_vec(&json!([
        snapshot.hash,
        files::hash(&document),
        files::hash(&audio)
    ]))?))
}
fn package(source: &Path, output: &Path) -> Result<()> {
    if source.is_dir() {
        archive::save(source, output)?;
    } else {
        hub::source(source)?;
        fs::copy(source, output)?;
    }
    Ok(())
}
pub(crate) fn create(source: &Path) -> Result<Value> {
    ensure!(
        source.is_absolute(),
        "Choose an absolute project or VMG source path"
    );
    let source = source.canonicalize()?;
    let parent = root()?;
    ensure!(
        !source.starts_with(&parent),
        "Choose an original project or VMG outside the draft registry"
    );
    let id = uid();
    let staging = tempfile::Builder::new()
        .prefix(".prepare-")
        .tempdir_in(&parent)?;
    let base = staging.path();
    let baseline = base.join("baseline.vmg");
    let stamp = source_stamp(&source)?;
    package(&source, &baseline)?;
    ensure!(
        source_stamp(&source)? == stamp,
        "Original project changed while creating the publication draft; retry"
    );
    let generation = uid();
    fs::create_dir(base.join("working"))?;
    let work = base.join("working").join(&generation);
    archive::open(&baseline, &work)?;
    let markers = clean_markers(&work)?;
    let title = files::json(&work.join("document.json"))
        .ok()
        .and_then(|value| value["title"].as_str().map(str::to_owned))
        .or_else(|| {
            source
                .file_stem()
                .map(|name| name.to_string_lossy().into_owned())
        })
        .unwrap_or_default();
    let quota = hub::upload_limit(None);
    let value = json!({"quotaBytes":quota,"id":id,"revision":1,"source":source,"sourceStamp":stamp,"generation":generation,
        "baseline":"baseline.vmg","removedAuthorMarkers":markers,"updatedAt":now(),"metadata":{"title":title,"description":"","license":"","attribution":"","templateId":null,"externalSourceUrl":null}});
    files::atomic_json(&base.join("draft.json"), &value)?;
    fs::rename(base, parent.join(&id))?;
    let mut draft = Draft::open(parent.join(&id))?;
    inspect(&mut draft)
}

fn preview_pack(draft: &Draft, output: &Path) -> Result<(u64, String)> {
    archive::save(&draft.work(), output)?;
    hub::source(output)
}

struct Media {
    key: String,
    name: String,
    source: PathBuf,
    bytes: u64,
    kind: String,
    mime: String,
    issue: Option<String>,
}
fn contains(bytes: &[u8], token: &str) -> bool {
    bytes
        .windows(token.len())
        .any(|value| value == token.as_bytes())
}

fn replace_reference(value: &mut Value, old: &str, new: &str) -> Result<()> {
    match value {
        Value::Object(values) => {
            if values.get("$asset").and_then(Value::as_str) == Some(old)
                && values.get("kind").and_then(Value::as_str).is_some()
                && values.get("name").and_then(Value::as_str).is_some()
            {
                values.insert("$asset".into(), json!(new));
            }
            if let Some(library) = values
                .get_mut("assetLibrary")
                .and_then(Value::as_object_mut)
            {
                if let Some(original) = library.remove(old) {
                    ensure!(
                        !library.contains_key(new),
                        "Replacement is already indexed in this project's library"
                    );
                    library.insert(new.into(), original);
                }
            }
            for value in values.values_mut() {
                replace_reference(value, old, new)?;
            }
        }
        Value::Array(values) => {
            for value in values {
                replace_reference(value, old, new)?;
            }
        }
        _ => {}
    }
    Ok(())
}
fn rewritten_json(bytes: &[u8], old: &str, new: &str) -> Result<Vec<u8>> {
    let mut value: Value = serde_json::from_slice(bytes)?;
    replace_reference(&mut value, old, new)?;
    let bytes = serde_json::to_vec_pretty(&value)?;
    ensure!(
        !contains(&bytes, old),
        "Opaque managed asset reference needs an explicit source edit"
    );
    Ok(bytes)
}

fn reference_name<'a>(value: &'a Value, hash: &str) -> Option<&'a str> {
    match value {
        Value::Object(fields) => {
            if value["$asset"].as_str() == Some(hash) {
                if let Some(name) = value["name"]
                    .as_str()
                    .filter(|name| *name != hash && !name.is_empty())
                {
                    return Some(name);
                }
            }
            fields
                .values()
                .find_map(|nested| reference_name(nested, hash))
        }
        Value::Array(values) => values
            .iter()
            .find_map(|nested| reference_name(nested, hash)),
        _ => None,
    }
}

fn media(work: &Path) -> Result<BTreeMap<String, Media>> {
    let snapshot = workspace::Snapshot::read(work)?;
    let document = fs::read(work.join("document.json")).unwrap_or_default();
    let names: Value = serde_json::from_slice(&document).unwrap_or_default();
    let mut result = BTreeMap::new();
    for file in snapshot.files.iter() {
        let path = work.join(&file.path);
        if let Ok((kind, mime)) = assets::identify_file(&path) {
            if matches!(kind, "image" | "audio" | "video") {
                result.insert(
                    file.path.clone(),
                    Media {
                        key: file.path.clone(),
                        name: path
                            .file_name()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .into_owned(),
                        source: path,
                        bytes: file.bytes.len() as u64,
                        kind: kind.into(),
                        mime: mime.into(),
                        issue: None,
                    },
                );
            }
        }
    }
    for item in Assets::open(work)?.list().as_array().unwrap() {
        let hash = text(&item["reference"], "$asset")?;
        let mut issues = Vec::new();
        let mut name = reference_name(&names, hash).map(str::to_owned);
        let mut referenced = false;
        for file in snapshot
            .files
            .iter()
            .filter(|file| contains(&file.bytes, hash))
        {
            referenced = true;
            if name.is_none() && file.path.ends_with(".json") {
                name = serde_json::from_slice::<Value>(&file.bytes)
                    .ok()
                    .and_then(|value| reference_name(&value, hash).map(str::to_owned));
            }
            if !file.path.ends_with(".json") || rewritten_json(&file.bytes, hash, "test").is_err() {
                issues.push(file.path.clone());
            }
        }
        if contains(&document, hash) {
            referenced = true;
            if rewritten_json(&document, hash, "test").is_err() {
                issues.push("document.json".into());
            }
        }
        if !referenced {
            continue;
        } // The package collector excludes unused managed objects.
        let key = format!("originals/{hash}");
        result.insert(key.clone(), Media {key,name:name.unwrap_or(text(&item["reference"],"name")?.into()),source:work.join(".mh/objects").join(hash),bytes:item["bytes"].as_u64().unwrap_or(0),
            kind:text(&item["reference"],"kind")?.into(),mime:text(item,"mime")?.into(),
            issue:(!issues.is_empty()).then(|| format!("Ask your Agent to update the managed asset references in {}, then check again.",issues.join(", ")))});
    }
    Ok(result)
}
fn optimizable(mime: &str) -> bool {
    matches!(
        mime,
        "image/png" | "image/webp" | "image/jpeg" | "audio/mp4" | "audio/wav" | "video/mp4"
    )
}
fn inspect(draft: &mut Draft) -> Result<Value> {
    let temp = tempfile::tempdir_in(&draft.base)?;
    let (bytes, sha) = preview_pack(draft, &temp.path().join("check.vmg"))?;
    let work = media(&draft.work())?;
    let baseline_dir = temp.path().join("baseline");
    archive::open(
        &draft.base.join(text(&draft.value, "baseline")?),
        &baseline_dir,
    )?;
    let originals = media(&baseline_dir)?;
    let config = files::json(&if draft.work().join("mh.json").exists() {
        draft.work().join("mh.json")
    } else {
        draft.work().join("vmg.json")
    })
    .unwrap_or_default();
    let settings = files::json(&draft.work().join("document.json")).unwrap_or_default();
    let recommended_edge = ["width", "height"]
        .into_iter()
        .filter_map(|k| {
            config[k]
                .as_u64()
                .or_else(|| settings["settings"][k].as_u64())
        })
        .max()
        .unwrap_or(3840)
        .max(1920);
    let mut items = work.values().map(|item| {
        let alias = draft.value["assetAliases"][&item.key].as_str().unwrap_or(&item.key);
        let original = originals.get(alias).map(|entry| entry.bytes).unwrap_or(item.bytes);
        json!({"path":item.key,"name":item.name,"kind":item.kind,"bytes":item.bytes,"originalBytes":original,
            "optimizable":optimizable(&item.mime)&&item.issue.is_none(),"recommendedMaxEdge":(item.kind=="image").then_some(recommended_edge),"issue":item.issue,"modified":original!=item.bytes || alias!=item.key})
    }).collect::<Vec<_>>();
    items.sort_by_key(|item| std::cmp::Reverse(item["bytes"].as_u64().unwrap_or(0)));
    if !draft.value["verification"].is_null() && draft.value["verification"]["sha256"] != sha {
        draft.value["verification"] = Value::Null;
        draft.value["frozen"] = Value::Null;
    }
    draft.value["inspection"] = json!({"packageBytes":bytes,"sha256":sha,"limitBytes":draft.value["quotaBytes"].as_u64().unwrap_or(DEFAULT_LIMIT),"limitConfirmed":draft.value["quotaBytes"].is_number(),"originalPackageBytes":fs::metadata(draft.base.join(text(&draft.value,"baseline")?))?.len(),"items":items});
    draft.save()?;
    draft.receipt()
}

fn apply(work: &Path, item: &Media, replacement: &Path) -> Result<String> {
    let bytes = fs::read(replacement)?;
    let (kind, mime) = assets::identify(&bytes)?;
    ensure!(
        kind == item.kind && mime == item.mime,
        "Replacement must preserve media type and format used by the scene"
    );
    if let Some(old) = item.key.strip_prefix("originals/") {
        let mut assets = Assets::open(work)?;
        let new = assets.import(&bytes, &item.name)?;
        let new_hash = text(&new, "$asset")?;
        if new_hash == old {
            return Ok(item.key.clone());
        }
        let snapshot = workspace::Snapshot::read(work)?;
        for file in snapshot
            .files
            .iter()
            .filter(|file| contains(&file.bytes, old))
        {
            ensure!(
                file.path.ends_with(".json"),
                "Update the direct reference in {} explicitly",
                file.path
            );
            files::atomic_write(
                &work.join(&file.path),
                &rewritten_json(&file.bytes, old, new_hash)?,
            )?;
        }
        let document = work.join("document.json");
        if let Ok(data) = fs::read(&document) {
            if contains(&data, old) {
                files::atomic_write(&document, &rewritten_json(&data, old, new_hash)?)?;
            }
        }
        Ok(format!("originals/{new_hash}"))
    } else {
        files::atomic_write(&item.source, &bytes)?;
        Ok(item.key.clone())
    }
}

async fn ff(
    tool: &str,
    args: Vec<String>,
    temp: &Path,
    cancel: &CancellationToken,
) -> Result<Vec<u8>> {
    let executable = crate::media_tools::executable(tool)?;
    process::run(
        executable.to_str().context("Invalid media tool path")?,
        &args,
        temp,
        None,
        cancel,
        Duration::from_secs(600),
    )
    .await
}
async fn probe(path: &Path, temp: &Path, cancel: &CancellationToken) -> Result<Value> {
    let mut args = [
        "-v",
        "error",
        "-show_streams",
        "-show_format",
        "-of",
        "json",
        "-i",
    ]
    .map(String::from)
    .to_vec();
    args.push(path.to_string_lossy().into_owned());
    Ok(serde_json::from_slice(
        &ff("ffprobe", args, temp, cancel).await?,
    )?)
}
fn n(value: &Value) -> Option<f64> {
    value.as_f64().or_else(|| value.as_str()?.parse().ok())
}
fn duration(value: &Value) -> Option<f64> {
    n(&value["duration"])
}
fn alpha(stream: &Value) -> bool {
    let format = stream["pix_fmt"].as_str().unwrap_or("");
    format.starts_with("yuva")
        || format.starts_with("gbrap")
        || matches!(
            format,
            "rgba" | "bgra" | "argb" | "abgr" | "ya8" | "ya16le" | "ya16be" | "pal8"
        )
        || stream["tags"]["alpha_mode"] == "1"
        || stream["tags"]["ALPHA_MODE"] == "1"
}
async fn validate_media(
    old: &Path,
    new: &Path,
    kind: &str,
    temp: &Path,
    cancel: &CancellationToken,
) -> Result<()> {
    let before = probe(old, temp, cancel).await?;
    let after = probe(new, temp, cancel).await?;
    let a = before["streams"]
        .as_array()
        .context("Original streams unavailable")?;
    let b = after["streams"]
        .as_array()
        .context("Processed streams unavailable")?;
    ensure!(
        a.len() == b.len() && !a.is_empty(),
        "Processing changed the number of media tracks"
    );
    let preserve_timing = |old: &Value, new: &Value, tolerance: f64| -> Result<()> {
        if let Some(before) = duration(old) {
            ensure!(
                duration(new).is_some_and(|after| (before - after).abs() <= tolerance),
                "Processing changed media duration"
            );
        }
        if let (Some(before), Some(after)) = (n(&old["start_time"]), n(&new["start_time"])) {
            ensure!(
                (before - after).abs() <= tolerance,
                "Processing shifted media start"
            );
        }
        Ok(())
    };
    if kind != "image" {
        preserve_timing(&before["format"], &after["format"], 0.045)?;
    }
    for (old, new) in a.iter().zip(b) {
        ensure!(
            old["codec_type"] == new["codec_type"],
            "Processing changed media track types"
        );
        ensure!(!alpha(old) || alpha(new), "Processing removed transparency");
        if kind != "image" {
            preserve_timing(old, new, 0.045)?;
        }
        if old["codec_type"] == "audio" {
            ensure!(
                old["channels"] == new["channels"] && old["sample_rate"] == new["sample_rate"],
                "Processing changed audio channels or sample rate"
            );
        }
        if kind == "video" && old["codec_type"] == "video" {
            for key in [
                "width",
                "height",
                "r_frame_rate",
                "avg_frame_rate",
                "sample_aspect_ratio",
                "field_order",
                "color_space",
                "color_range",
                "color_primaries",
                "color_transfer",
            ] {
                ensure!(
                    old[key].is_null() || old[key] == new[key],
                    "Processing changed video {key}"
                );
            }
            ensure!(
                old["nb_frames"].is_null() || old["nb_frames"] == new["nb_frames"],
                "Processing dropped or duplicated video frames"
            );
            ensure!(
                old["side_data_list"] == new["side_data_list"],
                "Processing changed rotation or other required video properties"
            );
        }
    }
    Ok(())
}
async fn transcode(
    item: &Media,
    temp: &Path,
    cancel: &CancellationToken,
    max_edge: Option<u64>,
) -> Result<PathBuf> {
    let format = match item.mime.as_str() {
        "image/png" => "png","image/jpeg" => "jpg","image/webp" => "webp",
        "video/mp4" => "mp4","audio/mp4" => "m4a","audio/wav" => "wav",
        _ => bail!("No safe recommended compression for this media format; keep the original or replace it explicitly"),
    };
    let output = temp.join(format!("{}.{}", uid(), format));
    let original = probe(&item.source, temp, cancel).await?;
    if item.kind == "image" {
        let bytes = fs::read(&item.source)?;
        ensure!(
            !contains(&bytes, "acTL") && !contains(&bytes, "ANIM"),
            "Animated images are kept unchanged to preserve their frame timing"
        );
        ensure!(
            !contains(&bytes, "Exif\0\0") && !contains(&bytes, "eXIf") && !contains(&bytes, "EXIF"),
            "Image has EXIF metadata and is kept unchanged to preserve display orientation"
        );
    }
    let mut args = [
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-noautorotate",
        "-i",
    ]
    .map(String::from)
    .to_vec();
    args.push(item.source.to_string_lossy().into_owned());
    let scale = max_edge.map(|edge| {
        format!("scale=w='min(iw,{edge})':h='min(ih,{edge})':force_original_aspect_ratio=decrease")
    });
    if item.kind == "image" {
        if let Some(scale) = &scale {
            args.extend(["-vf".to_owned(), scale.to_owned()]);
        }
    }
    let options: Vec<&str> = match format {
        "png" => vec![
            "-map",
            "0:v:0",
            "-c:v",
            "png",
            "-compression_level",
            "9",
            "-frames:v",
            "1",
            "-update",
            "1",
        ],
        "jpg" => vec![
            "-map",
            "0:v:0",
            "-c:v",
            "mjpeg",
            "-q:v",
            "4",
            "-frames:v",
            "1",
            "-update",
            "1",
        ],
        "webp" => vec![
            "-map",
            "0:v:0",
            "-c:v",
            "libwebp",
            "-quality",
            "82",
            "-frames:v",
            "1",
        ],
        "m4a" => vec![
            "-map",
            "0:a",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-movflags",
            "+faststart",
        ],
        "wav" => vec!["-map", "0:a", "-c:a", "pcm_s16le"],
        "mp4" => {
            ensure!(
                !original["streams"]
                    .as_array()
                    .context("Media tracks missing")?
                    .iter()
                    .any(alpha),
                "Transparent video is kept unchanged"
            );
            if cfg!(target_os = "macos") {
                vec![
                    "-map",
                    "0",
                    "-c",
                    "copy",
                    "-c:v",
                    "h264_videotoolbox",
                    "-b:v",
                    "5M",
                    "-fps_mode",
                    "passthrough",
                    "-movflags",
                    "+faststart",
                ]
            } else if cfg!(windows) {
                vec![
                    "-map",
                    "0",
                    "-c",
                    "copy",
                    "-c:v",
                    "h264_mf",
                    "-b:v",
                    "5M",
                    "-fps_mode",
                    "passthrough",
                    "-movflags",
                    "+faststart",
                ]
            } else {
                vec![
                    "-map",
                    "0",
                    "-c",
                    "copy",
                    "-c:v",
                    "libx264",
                    "-crf",
                    "25",
                    "-preset",
                    "medium",
                    "-fps_mode",
                    "passthrough",
                    "-movflags",
                    "+faststart",
                ]
            }
        }
        _ => unreachable!(),
    };
    args.extend(options.into_iter().map(String::from));
    args.push(output.to_string_lossy().into_owned());
    ff("ffmpeg", args, temp, cancel).await?;
    validate_media(&item.source, &output, &item.kind, temp, cancel).await?;
    Ok(output)
}

fn clean_markers(project: &Path) -> Result<usize> {
    let path = project.join("document.json");
    if !path.exists() {
        return Ok(0);
    }
    let mut document = files::json(&path)?;
    let Some(markers) = document["timeMarkers"].as_object() else {
        return Ok(0);
    };
    let count = markers.len();
    if count > 0 {
        document["timeMarkers"] = json!({});
        files::atomic_json(&path, &document)?;
    }
    Ok(count)
}

pub(crate) fn simple(action: &str, input: &Value) -> Result<Value> {
    if action == "list" {
        let mut items = Vec::new();
        for entry in fs::read_dir(root()?)? {
            let entry = entry?;
            if !entry.file_type()?.is_dir()
                || valid_id(&entry.file_name().to_string_lossy()).is_err()
            {
                continue;
            }
            if let Ok(draft) = Draft::open(entry.path()).and_then(|draft| draft.receipt()) {
                items.push(draft);
            }
        }
        items.sort_by_key(|item| std::cmp::Reverse(item["updatedAt"].as_u64().unwrap_or(0)));
        return Ok(json!({"items":items}));
    }
    if action == "create" {
        return create(Path::new(text(input, "source")?));
    }
    let mut draft = Draft::input(input)?;
    match action {
        "get" => draft.receipt(),
        "inspect" => {
            draft.value["quotaBytes"] = json!(hub::upload_limit(
                input["server"].as_str().map(str::to_owned)
            ));
            inspect(&mut draft)
        }
        "cancel" => {
            ensure!(
                draft.value["task"]["id"] == text(input, "taskId")?
                    && draft.value["task"]["status"] == "running",
                "That processing task is no longer active"
            );
            draft.value["task"]["status"] = json!("cancelled");
            draft.save()?;
            draft.receipt()
        }
        "preferences" => {
            draft.check(input)?;
            let preferences = input["preferences"]
                .as_object()
                .context("Missing publication draft choices")?;
            for key in ["resize", "replacements", "useOldSource"] {
                if let Some(value) = preferences.get(key) {
                    ensure!(
                        serde_json::to_vec(value)?.len() <= 128 * 1024,
                        "Too many draft preparation choices"
                    );
                    if !draft.value["preferences"].is_object() {
                        draft.value["preferences"] = json!({});
                    }
                    draft.value["preferences"][key] = value.clone();
                }
            }
            draft.save()?;
            draft.receipt()
        }
        "metadata" => {
            draft.check(input)?;
            draft.editable()?;
            let metadata = input["metadata"]
                .as_object()
                .context("Missing publication metadata")?;
            let previous = draft.value["metadata"].clone();
            for key in [
                "title",
                "description",
                "license",
                "attribution",
                "templateId",
                "externalSourceUrl",
            ] {
                if let Some(value) = metadata.get(key) {
                    ensure!(
                        value.is_null() || value.as_str().is_some_and(|s| s.len() <= 16_384),
                        "Invalid publication {key}"
                    );
                    draft.value["metadata"][key] =
                        if matches!(key, "templateId" | "externalSourceUrl") {
                            value
                                .as_str()
                                .map(str::trim)
                                .filter(|value| !value.is_empty())
                                .map_or(Value::Null, |value| json!(value))
                        } else {
                            value.clone()
                        };
                }
            }
            if previous != draft.value["metadata"] {
                let inspection = draft.value["inspection"].clone();
                let mut verification = draft.value["verification"].clone();
                draft.invalidate();
                if !inspection.is_null() {
                    draft.value["inspection"] = inspection;
                }
                if !verification.is_null() {
                    verification["revision"] = json!(draft.revision());
                    draft.value["verification"] = verification;
                }
                draft.save()?;
            }
            draft.receipt()
        }
        "regenerate" => {
            draft.check(input)?;
            draft.editable()?;
            let generation = uid();
            let source = PathBuf::from(text(&draft.value, "source")?);
            let baseline = format!("baseline-{generation}.vmg");
            let stamp = source_stamp(&source)?;
            package(&source, &draft.base.join(&baseline))?;
            ensure!(
                source_stamp(&source)? == stamp,
                "Original changed while regenerating the draft"
            );
            let work = draft.base.join("working").join(&generation);
            archive::open(&draft.base.join(&baseline), &work)?;
            let markers = clean_markers(&work)?;
            draft.invalidate();
            draft.value["generation"] = json!(generation);
            draft.value["baseline"] = json!(baseline);
            draft.value["sourceStamp"] = json!(stamp);
            draft.value["assetAliases"] = json!({});
            draft.value["removedAuthorMarkers"] = json!(markers);
            inspect(&mut draft)
        }
        "freeze" => {
            draft.check(input)?;
            draft.editable()?;
            if draft.source_changed()? {
                ensure!(
                    input["useOldSource"] == true,
                    "The original changed. Regenerate the draft or explicitly keep this copy."
                );
            }
            ensure!(
                draft.value["task"]["status"] != "running",
                "Wait for project preparation to finish"
            );
            let verification = &draft.value["verification"];
            ensure!(
                verification["revision"] == draft.revision(),
                "Preview and verify this draft revision before freezing it"
            );
            let package_name = format!("frozen-{}.vmg", draft.revision());
            let path = draft.base.join(&package_name);
            let current_temp = tempfile::tempdir_in(&draft.base)?;
            let current = current_temp.path().join("current.vmg");
            let (bytes, sha) = preview_pack(&draft, &current)?;
            ensure!(
                verification["sha256"] == sha,
                "Draft source changed after verification; run preview again"
            );
            let limit = hub::upload_limit(input["server"].as_str().map(str::to_owned));
            // Offline estimates inform the author; the real server decides
            // whether a transfer is within the current account's limits.
            if let Some(limit) = limit {
                ensure!(
                    bytes <= limit,
                    "Package exceeds the community upload size limit ({limit} bytes)"
                );
            }
            draft.value["quotaBytes"] = json!(limit);
            if draft.value["inspection"].is_object() {
                draft.value["inspection"]["limitConfirmed"] = json!(limit.is_some());
                draft.value["inspection"]["limitBytes"] = json!(limit.unwrap_or(DEFAULT_LIMIT));
            }
            if !path.exists() {
                fs::rename(&current, &path)?;
                crate::platform::sync_directory(&draft.base)?;
            }
            ensure!(
                hub::source(&path)? == (bytes, sha.clone()),
                "Frozen draft integrity verification failed"
            );
            draft.value["frozen"] = json!({"path":package_name,"revision":draft.revision(),"packageBytes":bytes,"sha256":sha,"useOldSource":input["useOldSource"]==true});
            draft.save()?;
            draft.receipt()
        }
        "submit" | "status" | "retry" => submission(action, input, draft),
        _ => bail!("Unknown publication action"),
    }
}

fn submission(action: &str, input: &Value, mut draft: Draft) -> Result<Value> {
    let hub = Hub::connect(
        crate::auth::configured_server(input["server"].as_str().map(str::to_owned))?,
        true,
    )?;
    let owner = hub.owner(input["accountId"].as_str(), input["credentialId"].as_str())?;
    if action == "submit" {
        draft.check(input)?;
        let Some(revision) = draft.value["frozen"]["revision"].as_u64() else {
            bail!("Freeze the verified package before submission");
        };
        ensure!(
            revision == draft.revision(),
            "Freeze the current revision before submission"
        );
        if draft.value["attempt"].is_null() && draft.source_changed()? {
            ensure!(draft.value["frozen"]["useOldSource"]==true,"Original source changed after the package was frozen; explicitly keep this copy or regenerate the draft");
        }
        let package = draft.base.join(text(&draft.value["frozen"], "path")?);
        if draft.value["attempt"].is_null() {
            let mut request = draft.value["metadata"].clone();
            request["sourceBytes"] = draft.value["frozen"]["packageBytes"].clone();
            request["sourceSha256"] = draft.value["frozen"]["sha256"].clone();
            draft.value["attempt"] = json!({"owner":owner,"key":uid(),"request":request,"state":"pending","server":hub.server_origin()});
            draft.save()?;
        }
        let attempt = &draft.value["attempt"];
        ensure!(
            attempt["owner"] == owner && attempt["server"] == hub.server_origin(),
            "This submission attempt is bound to another MotionHarness account/server"
        );
        let key = text(attempt, "key")?.to_owned();
        let request = attempt["request"].clone();
        let base = draft.base.clone();
        drop(draft);
        let result = hub::submit_package(&hub, &package, &request, &key);
        draft = Draft::open(base)?;
        ensure!(
            draft.value["attempt"]["key"] == key,
            "Submission attempt changed"
        );
        match result {
            Ok(item) => {
                draft.value["attempt"]["state"] = json!("accepted");
                draft.value["submission"] = item;
                draft.save()?;
            }
            Err(error) => {
                if error.downcast_ref::<hub::Failure>().is_some_and(|error| {
                    matches!(
                        error.code.as_str(),
                        "external_source_links_disabled"
                            | "invalid_external_source_url"
                            | "invalid_title"
                            | "invalid_description"
                            | "invalid_license"
                            | "invalid_attribution"
                            | "invalid_metadata"
                    )
                }) {
                    draft.value["attempt"]["state"] = json!("invalid");
                    draft.save()?;
                }
                return Err(error);
            }
        }
    } else {
        ensure!(
            draft.value["attempt"]["owner"] == owner
                && draft.value["attempt"]["server"] == hub.server_origin(),
            "This submission is bound to another MotionHarness account/server"
        );
        let path = hub::submission_path(text(&draft.value["submission"], "id")?)?;
        let mut item = if action == "retry" {
            hub.post(&format!("{path}/retry"))?
        } else {
            hub.get(&path)?
        };
        if item["state"] == "failed" {
            if let Ok(diagnostics) = hub.get(&format!("{path}/diagnostics")) {
                item["diagnostics"] = diagnostics["items"].clone();
            }
        }
        hub.check_credential()?;
        draft.value["submission"] = item;
        draft.save()?;
    }
    draft.receipt()
}

pub(crate) struct Verification {
    pub(crate) package: PathBuf,
    pub(crate) reopened: PathBuf,
    pub(crate) scratch: std::sync::Arc<tempfile::TempDir>,
    revision: u64,
    bytes: u64,
    sha: String,
}
pub(crate) fn begin_verification(input: &Value) -> Result<Verification> {
    let draft = Draft::input(input)?;
    draft.check(input)?;
    draft.editable()?;
    ensure!(
        draft.value["task"]["status"] != "running",
        "Wait for project preparation to finish"
    );
    let scratch = std::sync::Arc::new(tempfile::tempdir_in(&draft.base)?);
    let package = scratch.path().join("verified.vmg");
    let reopened = scratch.path().join("preview");
    let (bytes, sha) = preview_pack(&draft, &package)?;
    archive::open(&package, &reopened)?;
    Ok(Verification {
        package,
        reopened,
        scratch,
        revision: draft.revision(),
        bytes,
        sha,
    })
}
pub(crate) fn complete_verification(
    input: &Value,
    verification: Verification,
    preview: &[u8],
) -> Result<Value> {
    let mut draft = Draft::input(input)?;
    draft.check(input)?;
    ensure!(
        draft.revision() == verification.revision
            && hub::source(&verification.package)?
                == (verification.bytes, verification.sha.clone()),
        "Verification snapshot changed"
    );
    let (bytes, sha) = preview_pack(&draft, &verification.scratch.path().join("confirm.vmg"))?;
    ensure!(
        sha == verification.sha && bytes == verification.bytes,
        "Draft changed while verifying; run preview again"
    );
    let preview_name = format!(
        "preview-{}-{}.png",
        verification.revision,
        &verification.sha[..12]
    );
    files::atomic_write(&draft.base.join(&preview_name), preview)?;
    draft.value["verification"] = json!({"revision":verification.revision,"packageBytes":bytes,"sha256":sha,"previewedAt":now(),"image":preview_name});
    draft.save()?;
    draft.receipt()
}
pub(crate) fn image(id: &str) -> Result<PathBuf> {
    valid_id(id)?;
    let draft = Draft::open(root()?.join(id))?;
    Ok(draft
        .base
        .join(text(&draft.value["verification"], "image")?))
}
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub(crate) fn begin_processing(input: &Value) -> Result<Value> {
    let mut draft = Draft::input(input)?;
    draft.check(input)?;
    draft.editable()?;
    ensure!(
        draft.value["task"]["status"] != "running"
            || draft.value["task"]["daemonPid"] != std::process::id(),
        "A preparation task is already running"
    );
    draft.value["task"] =
        json!({"id":uid(),"status":"running","daemonPid":std::process::id(),"startedAt":now()});
    draft.save()?;
    draft.receipt()
}

pub(crate) async fn processing(
    action: &str,
    input: &Value,
    task: &str,
    cancel: &CancellationToken,
) -> Result<Value> {
    let draft = Draft::input(input)?;
    draft.check(input)?;
    ensure!(
        draft.value["task"]["id"] == task && draft.value["task"]["status"] == "running",
        "Preparation task was cancelled"
    );
    let scratch = tempfile::tempdir_in(&draft.base)?;
    let package = scratch.path().join("before.vmg");
    let generation = uid();
    let staging = scratch.path().join("working");
    let aliases = draft.value["assetAliases"]
        .as_object()
        .cloned()
        .unwrap_or_default();
    let baseline = draft.base.join(text(&draft.value, "baseline")?);
    let original_work = draft.work();
    let initial_stamp = preview_pack(&draft, &package)?.1;
    drop(draft);
    let result=async {
        archive::open(&package,&staging)?;
        let mut updated_aliases=aliases;
        let mut results=Vec::new();
        let list:Vec<Value>=if action=="restore" { vec![json!({"path":text(input,"path")?,"action":"restore"})] }
            else {input["items"].as_array().context("Choose media to prepare")?.clone()};
        ensure!(!list.is_empty() && list.len()<=250,"Choose 1–250 media items");
        let mut seen=HashSet::new();
        for item in &list {
            ensure!(!cancel.is_cancelled(),"Preparation was cancelled");
            let key=text(item,"path")?;
            ensure!(seen.insert(key),"Choose each media item once");
            let method=text(item,"action")?;
            let catalog=media(&staging)?;
            let current=catalog.get(key).context("Media no longer exists")?;
            let attempt=async {
                if let Some(issue)=&current.issue {
                    if method=="optimize" { return Ok(json!({"path":key,"status":"kept","reason":issue})); }
                    bail!("{issue}");
                }
                let replacement=match method {
                    "optimize" => {
                        let max_edge=item["maxEdge"].as_u64().filter(|edge|(64..=16384).contains(edge));
                        ensure!(item["maxEdge"].is_null()||max_edge.is_some(),"Image maximum edge must be between 64 and 16384 pixels");
                        let result=match transcode(current,scratch.path(),cancel,max_edge).await {
                            Ok(path)=>path,
                            Err(error) if !cancel.is_cancelled()=>return Ok(json!({"path":key,"status":"kept","reason":format!("{error:#}")})),
                            Err(error)=>return Err(error),
                        };
                        if fs::metadata(&result)?.len()>=current.bytes { return Ok(json!({"path":key,"status":"kept","reason":"Encoded media is not smaller"})); }
                        result
                    }
                    "replace" => {
                        let path=PathBuf::from(text(item,"source")?);
                        ensure!(path.is_absolute() && path.is_file(),"Choose an existing absolute replacement media path");
                        validate_media(&current.source,&path,&current.kind,scratch.path(),cancel).await?;
                        path
                    }
                    "restore" => {
                        let original=scratch.path().join("original");
                        if !original.exists() { archive::open(&baseline,&original)?; }
                        let originals=media(&original)?;
                        originals.get(updated_aliases.get(key).and_then(Value::as_str).unwrap_or(key)).context("Original media is unavailable")?.source.clone()
                    }
                    _ => bail!("Unknown media action"),
                };
                let image_size=if current.kind=="image" {
                    let parsed=probe(&replacement,scratch.path(),cancel).await?;
                    json!({"width":parsed["streams"][0]["width"],"height":parsed["streams"][0]["height"]})
                } else {Value::Null};
                let new=apply(&staging,current,&replacement)?;
                let original=updated_aliases.remove(key).unwrap_or_else(||json!(key));
                if original!=new {
                    ensure!(updated_aliases.get(&new).is_none_or(|alias|*alias==original),
                        "Two originals would merge into an ambiguous restore state; keep the current media instead");
                    updated_aliases.insert(new.clone(),original);
                }
                Ok::<_,anyhow::Error>(json!({"path":key,"resultPath":new,"status":"changed","beforeBytes":current.bytes,"afterBytes":fs::metadata(replacement)?.len(),"dimensions":image_size}))
            }.await;
            match attempt {
                Ok(item)=>results.push(item),
                Err(error)=>bail!("Could not prepare {key}: {error:#}. Keep this item or ask your Agent to fix it, then check again."),
            }
        }
        ensure!(!cancel.is_cancelled(),"Preparation was cancelled");
        let mut draft=Draft::input(input)?;
        draft.check(input)?;
        ensure!(draft.value["task"]["id"]==task && draft.value["task"]["status"]=="running","Preparation was cancelled or superseded");
        ensure!(draft.work()==original_work && preview_pack(&draft,&scratch.path().join("confirm.vmg"))?.1==initial_stamp,"Draft files changed during preparation");
        let before=draft.value["inspection"]["packageBytes"].clone();
        // Repack and reopen before promoting: unused managed assets are
        // stripped by the archive collector; ordinary source files are retained.
        let cleaned=scratch.path().join("prepared.vmg");
        archive::save(&staging,&cleaned)?;
        archive::open(&cleaned,&draft.base.join("working").join(&generation))?;
        draft.invalidate();
        draft.value["generation"]=json!(generation);
        draft.value["assetAliases"]=json!(updated_aliases);
        draft.value["task"]=json!({"id":task,"status":"completed","results":results,"beforePackageBytes":before,"afterPackageBytes":hub::source(&cleaned)?.0});
        draft.value["updatedAt"]=json!(now());
        inspect(&mut draft)
    }.await;
    if let Err(error) = &result {
        if let Ok(mut current) = Draft::input(input) {
            if current.value["task"]["id"] == task && current.value["task"]["status"] == "running" {
                current.value["task"]["status"] = json!(if cancel.is_cancelled() {
                    "cancelled"
                } else {
                    "failed"
                });
                current.value["task"]["error"] = json!(format!("{error:#}"));
                current.save()?;
            }
        }
    }
    result
}

pub(crate) fn record_task_failure(
    input: &Value,
    task: &str,
    error: &anyhow::Error,
    cancelled: bool,
) {
    if let Ok(mut draft) = Draft::input(input) {
        if draft.value["task"]["id"] == task && draft.value["task"]["status"] == "running" {
            draft.value["task"]["status"] = json!(if cancelled { "cancelled" } else { "failed" });
            draft.value["task"]["error"] = json!(format!("{error:#}"));
            let _ = draft.save();
        }
    }
}
