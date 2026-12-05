//! Durable publishing drafts shared by Studio and the Agent-facing CLI.
use crate::{
    host::{archive, capabilities, files},
    hub::{self, Hub},
};
use anyhow::{bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::{
    fs,
    path::{Path, PathBuf},
};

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

fn draft_base_for_work(work: &Path) -> Option<&Path> {
    let working = work.parent()?;
    let draft = working.parent()?;
    if working.file_name()? != "working" || draft.parent()?.file_name()? != "publication-drafts" {
        return None;
    }
    valid_id(draft.file_name()?.to_str()?).ok()?;
    valid_id(work.file_name()?.to_str()?).ok()?;
    Some(draft)
}

pub(crate) fn is_working_copy(work: &Path) -> bool {
    draft_base_for_work(work).is_some_and(|draft| {
        files::json(&draft.join("draft.json")).is_ok_and(|record| {
            record["id"].as_str() == draft.file_name().and_then(|name| name.to_str())
        })
    })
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
        let mut value = files::json(&base.join("draft.json"))?;
        let fields = value.as_object_mut().context("Invalid publication draft")?;
        for key in ["task", "assetAliases", "baseline", "preferences", "sourceStamp", "useOldSource", "removedAuthorMarkers"] {
            fields.remove(key);
        }
        if let Some(metadata) = fields.get_mut("metadata").and_then(Value::as_object_mut) {
            metadata.remove("externalSourceUrl");
        }
        if let Some(inspection) = fields.get_mut("inspection").and_then(Value::as_object_mut) {
            inspection.remove("items");
            inspection.remove("originalPackageBytes");
        }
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
    fn project(&self) -> Result<PathBuf> {
        // Existing drafts can still use their saved, edited project.
        if let Some(generation) = self.value["generation"].as_str() {
            valid_id(generation)?;
            return Ok(self.base.join("working").join(generation));
        }
        Ok(PathBuf::from(text(&self.value, "source")?))
    }
    fn revision(&self) -> u64 {
        self.value["revision"].as_u64().unwrap()
    }
    fn check(&self, input: &Value) -> Result<()> {
        ensure!(
            revision(input)? == self.revision(),
            hub::failure("draft_changed", "Publication draft changed; reload before continuing.", 0)
        );
        Ok(())
    }
    fn editable(&self) -> Result<()> {
        ensure!(self.value["attempt"].is_null() || self.value["attempt"]["state"] == "invalid", hub::failure("draft_locked", "This version was already submitted or is awaiting a receipt. Resume it or create a separate draft.", 0));
        Ok(())
    }
    fn invalidate_media(&mut self) {
        for key in ["inspection", "compiled", "verification", "frozen", "cover"] {
            self.value.as_object_mut().unwrap().remove(key);
        }
    }
    fn preparation_status(&self) -> Result<Value> {
        if self.value["guided"] != true
            || matches!(self.value["attempt"]["state"].as_str(), Some("pending" | "accepted"))
        {
            return Ok(json!({"state":"ready"}));
        }
        let project = self.project()?;
        if !project.is_dir() {
            return Ok(json!({"state":"unavailable","guided":true}));
        }
        let task = &self.value["preparation"];
        if let Some(key) = task["completedKey"].as_str() {
            let current = archive::ProjectFiles::publication(&project)?.key()?;
            return Ok(json!({"state": if current == key { "ready" } else { "changed" },
                "markerId":task["markerId"],"guided":true,"manual":task["manual"]}));
        }
        let Some(marker_id) = task["markerId"].as_str() else {
            return Ok(json!({"state":"idle","guided":true}));
        };
        if task["requestVersion"].is_null() {
            return Ok(json!({"state":"creating","guided":true}));
        }
        let doc = files::json(&project.join("document.json"))?;
        let marker = &doc["timeMarkers"][marker_id];
        let state = if marker["requestVersion"] != task["requestVersion"] {
            "removed"
        } else if marker["completion"].is_object() {
            "interrupted"
        } else if marker["agentComment"].as_str().is_some_and(|value| !value.is_empty()) {
            "working"
        } else {
            "waiting"
        };
        Ok(json!({"state":state,"markerId":marker_id,"requestVersion":task["requestVersion"],
            "summary":marker["agentComment"],"guided":true}))
    }
    fn require_prepared(&self, key: &str) -> Result<()> {
        ensure!(self.value["guided"] != true || self.value["preparation"]["completedKey"] == key,
            hub::failure("preparation_incomplete", "Finish preparing the current project before previewing or submitting it.", 0));
        Ok(())
    }
    fn can_abandon_preparation(&self, input: &Value) -> Result<bool> {
        let marker_id = text(input, "markerId")?;
        let version = input["requestVersion"].as_u64().context("Missing preparation request version")?;
        let task = &self.value["preparation"];
        Ok(task["markerId"] == marker_id && task["requestVersion"].as_u64() == Some(version)
            && task["completedKey"].is_null())
    }
    fn prune_packages(&self) {
        let Ok(entries) = fs::read_dir(self.base.join("packages")) else { return };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(key) = name.to_str() else { continue };
            if key.len() != 64 || !key.bytes().all(|value| value.is_ascii_hexdigit()) {
                continue;
            }
            let path = entry.path();
            if self.value["inspection"]["key"] == key || self.value["frozen"]["key"] == key
                || self.value["attempt"]["path"].as_str().is_some_and(|package| {
                    self.base.join(package).parent() == Some(path.as_path())
                }) {
                continue;
            }
            if let Ok(lock) = crate::platform::lock_file_in_private_directory(&path.join("preview.lock")) {
                if fs2::FileExt::try_lock_exclusive(&lock).is_ok() {
                    let _ = fs::remove_dir_all(&path);
                }
            }
        }
    }
    fn receipt(&self) -> Result<Value> {
        let mut value = self.value.clone();
        value["directory"] = json!(self.project()?);
        if let Some(attempt) = value.as_object_mut().unwrap().remove("attempt") {
            value["submissionAttempt"] = json!({"owner":attempt["owner"],"state":attempt["state"],"license":attempt["request"]["license"]});
        }
        value.as_object_mut().unwrap().remove("preparation");
        value["preparationStatus"] = self.preparation_status()?;
        if value["inspection"]["key"].is_null() && value["submissionAttempt"]["state"] != "pending" {
            value["compiled"] = Value::Null;
            value["verification"] = Value::Null;
            value["cover"] = Value::Null;
            value["frozen"] = Value::Null;
        }
        Ok(value)
    }
}

pub(crate) fn create(source: &Path, guided: bool) -> Result<Value> {
    ensure!(
        source.is_absolute(),
        "Choose an absolute project directory"
    );
    let source = source.canonicalize()?;
    let parent = root()?;
    ensure!(
        !source.starts_with(parent.canonicalize()?),
        "Choose an original project outside the draft registry"
    );
    create_draft(&parent, &source, guided, None)
}

fn create_draft(parent: &Path, source: &Path, guided: bool, metadata: Option<Value>) -> Result<Value> {
    ensure!(source.is_dir(),
        "Choose an editable project directory. Import a .vmg into Studio before preparing it");
    ensure!(source.join("mh.json").is_file() || source.join("vmg.json").is_file(),
        "No MotionHarness project in {}", source.display());
    capabilities::project_type(source)?;
    let id = uid();
    let staging = tempfile::Builder::new()
        .prefix(".prepare-")
        .tempdir_in(parent)?;
    let base = staging.path();
    let metadata = metadata.unwrap_or_else(|| {
        let title = files::json(&source.join("document.json"))
            .ok()
            .and_then(|value| value["title"].as_str().map(str::to_owned))
            .or_else(|| source.file_stem().map(|name| name.to_string_lossy().into_owned()))
            .unwrap_or_default();
        json!({"title":title,"description":"","license":"","attribution":"","templateId":null})
    });
    let value = json!({"guided":guided,"id":id,"revision":1,"source":source,
        "updatedAt":now(),"metadata":metadata});
    files::atomic_json(&base.join("draft.json"), &value)?;
    fs::rename(base, parent.join(&id))?;
    Draft::open(parent.join(&id))?.receipt()
}

/// Match a server submission to its local draft without inspecting the source project.
pub(crate) fn submitted_drafts(account: &str, server: &str) -> Result<BTreeMap<String, String>> {
    let mut drafts = BTreeMap::new();
    for entry in fs::read_dir(root()?)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(id) = name.to_str().filter(|id| valid_id(id).is_ok()) else {
            continue;
        };
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let Ok(record) = files::json(&entry.path().join("draft.json")) else {
            continue;
        };
        if record["attempt"]["owner"] == account && record["attempt"]["server"] == server {
            if let Some(submission) = record["submission"]["id"].as_str() {
                drafts.insert(submission.to_owned(), id.to_owned());
            }
        }
    }
    Ok(drafts)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Package {
    key: String,
    bytes: u64,
    sha256: String,
    #[serde(default)]
    stamp: Option<files::ContentStamp>,
    originals: BTreeMap<String, files::ContentStamp>,
}

impl Package {
    fn folder(base: &Path, key: &str) -> PathBuf {
        base.join("packages").join(key)
    }
    fn path(&self, base: &Path) -> PathBuf {
        Self::folder(base, &self.key).join("project.vmg")
    }
    fn set_inspection(&self, draft: &mut Draft) {
        if draft.value["inspection"]["key"] != self.key {
            draft.invalidate_media();
        }
        let limit = draft.value["quotaBytes"].as_u64();
        draft.value["inspection"] = json!({
            "key": self.key, "packageBytes": self.bytes, "sha256": self.sha256,
            "limitBytes": limit.unwrap_or(DEFAULT_LIMIT), "limitConfirmed": limit.is_some(),
        });
    }
}

fn working_package(draft: &Draft, build: bool) -> Result<Package> {
    let files = archive::ProjectFiles::publication(&draft.project()?)?;
    let key = files.key()?;
    draft.require_prepared(&key)?;
    let directory = Package::folder(&draft.base, &key);
    if directory.exists() {
        let mut package: Package = serde_json::from_value(files::json(&directory.join("package.json"))?)?;
        let path = package.path(&draft.base);
        ensure!(package.key == key, "The cached publication package identity has changed");
        let stamp = files::ContentStamp::read(&path)?;
        if package.stamp != Some(stamp) {
            let (bytes, sha) = hub::source(&path)?;
            ensure!(bytes == package.bytes && sha == package.sha256, "The cached publication package has changed");
        }
        let stamps = files.original_stamps(Some(&package.originals))?;
        files.ensure_current()?;
        if stamps != package.originals || package.stamp != Some(stamp) {
            package.originals = stamps;
            package.stamp = Some(stamp);
            files::atomic_json(&directory.join("package.json"), &package)?;
        }
        return Ok(package);
    }
    ensure!(build, hub::failure("project_changed", "Project changed; open the current preview and confirm it again.", 0));
    let parent = directory.parent().unwrap();
    fs::create_dir_all(parent)?;
    let staging = tempfile::tempdir_in(parent)?;
    let path = staging.path().join("project.vmg");
    let originals = files.original_stamps(None)?;
    let archive = files.write_archive(fs::File::create(&path)?)?;
    archive.sync_all()?;
    let (bytes, sha256) = hub::source(&path)?;
    let stamp = Some(files::ContentStamp::read(&path)?);
    let package = Package { key, bytes, sha256, stamp, originals };
    files::atomic_json(&staging.path().join("package.json"), &package)?;
    fs::rename(staging.path(), &directory)?;
    crate::platform::sync_directory(parent)?;
    Ok(package)
}

fn ensure_compiled_archive(folder: &Path, package: &Path, key: &str) -> Result<(PathBuf, u64, String, String)> {
    let archive = folder.join("local-upload.zip");
    let receipt_path = folder.join("compiled.json");
    let runtime = folder.join("local-runtime");
    if archive.is_file() && receipt_path.is_file() && runtime.join(crate::hub_preview_video::PREVIEW_VIDEO_FILE).is_file() {
        if let Ok(cached) = files::json(&receipt_path) {
            if cached["key"] == key {
                if let (Some(bytes), Some(sha256), Some(preview_sha)) = (
                    cached["uploadBytes"].as_u64(),
                    cached["uploadSha256"].as_str(),
                    cached["previewVideoSha256"].as_str(),
                ) {
                    if let Ok((actual_bytes, actual_sha)) = hub::file_digest(&archive) {
                        if actual_bytes == bytes && actual_sha == sha256 {
                            return Ok((archive, bytes, sha256.to_owned(), preview_sha.to_owned()));
                        }
                    }
                }
            }
        }
    }
    if runtime.exists() {
        let _ = fs::remove_dir_all(&runtime);
    }
    hub::build_runtime(package, &runtime, None)?;
    let preview = crate::hub_preview_video::ensure_preview_video(&runtime)?;
    let temporary = hub::package_local(package, &runtime, true)?;
    let staged = tempfile::NamedTempFile::new_in(folder)?;
    fs::copy(temporary.path(), staged.path())?;
    staged.as_file().sync_all()?;
    staged.persist(&archive).map_err(|error| error.error)?;
    let (bytes, sha256) = hub::file_digest(&archive)?;
    files::atomic_json(&receipt_path, &json!({
        "key": key,
        "uploadBytes": bytes,
        "uploadSha256": sha256,
        "previewVideoSha256": preview.sha256,
        "builtAt": now(),
    }))?;
    Ok((archive, bytes, sha256, preview.sha256))
}

fn compile(draft: &mut Draft, input: &Value) -> Result<Value> {
    draft.check(input)?;
    draft.editable()?;
    draft.value["quotaBytes"] = json!(hub::upload_limit(input["server"].as_str().map(str::to_owned)));
    let package = working_package(draft, true)?;
    package.set_inspection(draft);
    let folder = Package::folder(&draft.base, &package.key);
    let package_path = package.path(&draft.base);
    let (_, upload_bytes, upload_sha256, preview_video_sha256) =
        ensure_compiled_archive(&folder, &package_path, &package.key)?;
    draft.value["compiled"] = json!({
        "key": package.key,
        "uploadBytes": upload_bytes,
        "uploadSha256": upload_sha256,
        "previewVideoSha256": preview_video_sha256,
        "builtAt": now(),
    });
    draft.save()?;
    draft.prune_packages();
    draft.receipt()
}

fn inspect(draft: &mut Draft, input: &Value) -> Result<Value> {
    if !draft.value["attempt"].is_null() && draft.value["attempt"]["state"] != "invalid" {
        return draft.receipt();
    }
    draft.value["quotaBytes"] = json!(hub::upload_limit(input["server"].as_str().map(str::to_owned)));
    let package = working_package(draft, true)?;
    package.set_inspection(draft);
    draft.save()?;
    draft.prune_packages();
    draft.receipt()
}

pub(crate) fn reserve_preparation(input: &Value) -> Result<(PathBuf, Value)> {
    let mut draft = Draft::input(input)?;
    draft.check(input)?;
    draft.editable()?;
    let note = text(input, "prompt")?.trim();
    let label = text(input, "label")?.trim();
    ensure!(!note.is_empty() && note.len() <= 16_384 && !label.is_empty() && label.len() <= 160,
        "Invalid preparation marker text");
    let state = draft.preparation_status()?;
    let project = draft.project()?;
    ensure!(project.is_dir(), hub::failure("project_unavailable", "The project directory is unavailable.", 0));
    if matches!(state["state"].as_str(), Some("creating" | "waiting" | "working")) {
        return Ok((project, draft.value["preparation"].clone()));
    }
    draft.invalidate_media();
    draft.value["guided"] = json!(true);
    let marker_id = format!("{}_{}", id(input)?, uid());
    draft.value["preparation"] = json!({"markerId":marker_id,"label":label,"notes":note});
    draft.save()?;
    Ok((project, draft.value["preparation"].clone()))
}

pub(crate) fn bind_preparation(input: &Value, work: &Path, marker_id: &str, marker: &Value) -> Result<Value> {
    let mut draft = Draft::input(input)?;
    ensure!(draft.project()? == work && draft.value["preparation"]["markerId"] == marker_id,
        "The publication preparation has changed");
    ensure!(marker["requestVersion"].is_number(), "Could not create the preparation marker");
    draft.value["preparation"]["requestVersion"] = marker["requestVersion"].clone();
    draft.save()?;
    draft.receipt()
}

pub(crate) fn preparation_to_abandon(input: &Value) -> Result<Option<PathBuf>> {
    let draft = Draft::input(input)?;
    if !draft.can_abandon_preparation(input)? {
        return Ok(None);
    }
    draft.check(input)?;
    draft.editable()?;
    Ok(Some(draft.project()?))
}

pub(crate) fn finish_abandoning_preparation(input: &Value) -> Result<Value> {
    let mut draft = Draft::input(input)?;
    if draft.can_abandon_preparation(input)? {
        draft.editable()?;
        draft.value.as_object_mut().unwrap().remove("preparation");
        draft.save()?;
    }
    draft.receipt()
}

// The marker ID names its draft. The saved project and request version fence
// completions from another project, an older request, or a duplicated marker.
pub(crate) fn record_preparation_completion(work: &Path, previous_markers: &Value) -> Result<()> {
    let document = files::json(&work.join("document.json"))?;
    let Some(markers) = document["timeMarkers"].as_object() else {
        return Ok(());
    };
    for (marker_id, marker) in markers {
        let previous = &previous_markers[marker_id];
        let version = &marker["completion"]["requestVersion"];
        if !version.is_number() || previous["completion"].is_object()
            || previous["requestVersion"] != *version || marker["requestVersion"] != *version {
            continue;
        }
        let base = if let Some((draft_id, _)) = marker_id.split_once('_')
            .filter(|(id, nonce)| valid_id(id).is_ok() && valid_id(nonce).is_ok())
        {
            root()?.join(draft_id)
        } else if let Some(base) = draft_base_for_work(work) {
            if base.parent() != Some(root()?.canonicalize()?.as_path()) {
                continue;
            }
            base.to_owned()
        } else {
            continue;
        };
        if !base.join("draft.json").is_file() {
            continue;
        }
        let mut draft = Draft::open(base)?;
        let task = &draft.value["preparation"];
        if task["markerId"] != *marker_id || task["requestVersion"] != *version
            || !task["completedKey"].is_null()
            || draft.project()?.canonicalize().ok().as_deref() != Some(work) {
            continue;
        }
        let content = archive::ProjectFiles::publication(work)?;
        content.ensure_current()?;
        draft.value["preparation"]["completedKey"] = json!(content.key()?);
        draft.save()?;
    }
    Ok(())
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
        return create(Path::new(text(input, "source")?), input["guided"] == true);
    }
    let mut draft = Draft::input(input)?;
    match action {
        "get" => draft.receipt(),
        "next-version" => {
            draft.check(input)?;
            ensure!(
                matches!(draft.value["submission"]["state"].as_str(), Some("published" | "rejected")),
                hub::failure("review_result_required", "The previous submission must have a review result.", 0)
            );
            let hub = Hub::connect(crate::auth::configured_server(None)?, true)?;
            let account = hub.owner(Some(text(input, "accountId")?), Some(text(input, "credentialId")?))?;
            ensure!(
                draft.value["attempt"]["owner"] == account
                    && draft.value["attempt"]["server"] == hub.server_origin(),
                hub::failure("account_mismatch", "This publication belongs to another account.", 0)
            );
            let mut metadata = draft.value["metadata"].clone();
            metadata["templateId"] = json!(text(&draft.value["submission"], "templateId")?);
            create_draft(&root()?, &draft.project()?.canonicalize()?, true, Some(metadata))
        }
        "inspect" => inspect(&mut draft, input),
        "compile" => compile(&mut draft, input),
        "preparation-status" => draft.preparation_status(),
        "preparation-ready" => {
            draft.check(input)?;
            draft.editable()?;
            let status = draft.preparation_status()?;
            ensure!(!matches!(status["state"].as_str(), Some("waiting" | "working")),
                hub::failure("preparation_running", "Wait for the Agent to complete the current preparation.", 0));
            draft.invalidate_media();
            let content = archive::ProjectFiles::publication(&draft.project()?)?;
            content.ensure_current()?;
            draft.value["preparation"] = json!({"manual":true,"completedKey":content.key()?});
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
            ] {
                if let Some(value) = metadata.get(key) {
                    ensure!(
                        value.is_null() || value.as_str().is_some_and(|s| s.len() <= 16_384),
                        "Invalid publication {key}"
                    );
                    draft.value["metadata"][key] =
                        if key == "templateId" {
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
            // Classification: one purpose and up to three styles; the service checks the ids.
            if let Some(purpose) = metadata.get("purpose") {
                ensure!(purpose.is_null() || purpose.as_str().is_some_and(|s| s.len() <= 64), "Invalid publication purpose");
                draft.value["metadata"]["purpose"] = purpose.clone();
            }
            if let Some(styles) = metadata.get("styles") {
                ensure!(
                    styles.is_null() || styles.as_array().is_some_and(|list| list.len() <= 3 && list.iter().all(|s| s.as_str().is_some_and(|s| s.len() <= 64))),
                    "Invalid publication styles"
                );
                draft.value["metadata"]["styles"] = styles.clone();
            }
            if previous != draft.value["metadata"] {
                draft.value["revision"] = json!(draft.revision() + 1);
                draft.value.as_object_mut().unwrap().remove("attempt");
                let revision = draft.value["revision"].clone();
                for media in ["verification", "frozen"] {
                    if let Some(record) = draft.value[media].as_object_mut() {
                        record.insert("revision".into(), revision.clone());
                    }
                }
                draft.save()?;
            }
            draft.receipt()
        }
        "freeze" => {
            draft.check(input)?;
            draft.editable()?;
            let package = working_package(&draft, false)?;
            ensure!(
                draft.value["verification"]["key"] == package.key && draft.value["verification"]["sha256"] == package.sha256,
                hub::failure("preview_required", "Preview and verify this draft version before freezing it.", 0)
            );
            let limit = hub::upload_limit(input["server"].as_str().map(str::to_owned));
            if let Some(limit) = limit {
                ensure!(package.bytes <= limit, hub::failure("package_too_large", &format!("Package exceeds the community upload size limit ({limit} bytes)."), 0));
            }
            draft.value["quotaBytes"] = json!(limit);
            package.set_inspection(&mut draft);
            let path = package.path(&draft.base);
            draft.value["frozen"] = json!({"path":path.strip_prefix(&draft.base)?,
                "key":package.key,"revision":draft.revision(),"packageBytes":package.bytes,
                "sha256":package.sha256});
            draft.save()?;
            draft.receipt()
        }
        "submit" | "status" | "retry" => submission(action, input, draft),
        _ => bail!("Unknown publication action"),
    }
}

fn draft_cover_path(draft: &Draft) -> Option<PathBuf> {
    let cover = &draft.value["cover"];
    let digest = cover["sha256"].as_str()?;
    let folder = match cover["key"].as_str() {
        Some(key) if key.len() == 64 && key.bytes().all(|byte| byte.is_ascii_hexdigit()) => {
            Package::folder(&draft.base, key)
        }
        _ => draft.base.clone(),
    };
    let path = frame_path(&folder, digest).ok()?;
    path.is_file().then_some(path)
}

fn prepare_local_archive(
    base: &Path,
    package: &Path,
    cover: Option<&Path>,
    request: &mut Value,
) -> Result<()> {
    let archive = base.join("local-upload.zip");
    let runtime = package
        .parent()
        .map(|dir| dir.join("local-runtime"))
        .filter(|dir| dir.join("manifest.json").is_file() && dir.join("files").is_dir())
        .unwrap_or_else(|| base.join("local-runtime"));
    if !runtime.join("manifest.json").is_file() || !runtime.join("files").is_dir() {
        hub::build_runtime(package, &runtime, None)?;
    }
    // Render or reuse preview.mp4 before applying a custom cover so cover updates never re-render the clip.
    crate::hub_preview_video::ensure_preview_video(&runtime)?;
    if let Some(cover_path) = cover {
        hub::apply_cover_to_runtime(&runtime, cover_path)?;
    }
    let temporary = hub::package_local(package, &runtime, true)?;
    let staged = tempfile::NamedTempFile::new_in(base)?;
    fs::copy(temporary.path(), staged.path())?;
    staged.as_file().sync_all()?;
    staged.persist(&archive).map_err(|error| error.error)?;
    let (bytes, sha256) = hub::file_digest(&archive)?;
    request["buildMode"] = json!("local");
    request["uploadBytes"] = json!(bytes);
    request["uploadSha256"] = json!(sha256);
    Ok(())
}

fn submission(action: &str, input: &Value, mut draft: Draft) -> Result<Value> {
    let hub = Hub::connect(
        crate::auth::configured_server(input["server"].as_str().map(str::to_owned))?,
        true,
    )?;
    let owner = hub.owner(input["accountId"].as_str(), input["credentialId"].as_str())?;
    if action == "submit" {
        draft.check(input)?;
        if draft.value["attempt"].is_null() {
            let Some(revision) = draft.value["frozen"]["revision"].as_u64() else {
                return Err(hub::failure("package_not_frozen", "Freeze the verified package before submission.", 0));
            };
            ensure!(revision == draft.revision(), hub::failure("package_not_frozen", "Freeze the current revision before submission.", 0));
            let current = working_package(&draft, false)?;
            ensure!(draft.value["frozen"]["key"] == current.key,
                hub::failure("project_changed", "Project changed; open the current preview and confirm it again.", 0));
            let path = draft.value["frozen"]["path"].clone();
            let mut request = draft.value["metadata"].clone();
            request["license"] = json!(hub::submission_license(request["license"].as_str()));
            // An unset classification is left out so the service sees what an older draft sent.
            if request["purpose"].is_null() {
                request.as_object_mut().map(|fields| fields.remove("purpose"));
            }
            if request["styles"].as_array().is_none_or(Vec::is_empty) {
                request.as_object_mut().map(|fields| fields.remove("styles"));
            }
            request["sourceBytes"] = draft.value["frozen"]["packageBytes"].clone();
            request["sourceSha256"] = draft.value["frozen"]["sha256"].clone();
            let package = working_package(&draft, false)?.path(&draft.base);
            let cover = draft_cover_path(&draft);
            let capabilities = hub.get("capabilities")?;
            if capabilities["buildMode"] == "local" {
                prepare_local_archive(&draft.base, &package, cover.as_deref(), &mut request)?;
            } else {
                request["buildMode"] = json!("cloud");
            }
            draft.value["attempt"] = json!({"owner":owner,"key":uid(),"request":request,"path":path,"state":"pending","server":hub.server_origin()});
            draft.save()?;
        }
        let attempt = &draft.value["attempt"];
        ensure!(
            attempt["owner"] == owner && attempt["server"] == hub.server_origin(),
            hub::failure("account_mismatch", "This submission attempt is bound to another MotionHarness account/server.", 0)
        );
        let package = draft.base.join(
            attempt["path"].as_str().or(draft.value["frozen"]["path"].as_str())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("frozen-{}.vmg", draft.revision()))
        );
        let mut key = text(attempt, "key")?.to_owned();
        let mut request = attempt["request"].clone();
        let upload = if request["buildMode"] == "local" {
            let archive = draft.base.join("local-upload.zip");
            if !archive.is_file() {
                let previous = request.clone();
                let cover = draft_cover_path(&draft);
                prepare_local_archive(&draft.base, &package, cover.as_deref(), &mut request)?;
                if request != previous {
                    key = uid();
                    draft.value["attempt"]["key"] = json!(&key);
                    draft.value["attempt"]["request"] = request.clone();
                    draft.save()?;
                }
            }
            archive
        } else {
            package.clone()
        };
        let base = draft.base.clone();
        drop(draft);
        let result = hub::submit_package(&hub, &upload, &request, &key);
        draft = Draft::open(base)?;
        ensure!(
            draft.value["attempt"]["key"] == key,
            hub::failure("draft_changed", "Submission attempt changed; reload before continuing.", 0)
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
                            // The chosen template can no longer take versions; pick another target.
                            | "template_withdrawn"
                            | "template_not_found"
                            | "preview_video_required"
                            | "preview_video_invalid"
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
            hub::failure("account_mismatch", "This submission is bound to another MotionHarness account/server.", 0)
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
    pub(crate) reopened: PathBuf,
    pub(crate) id: String,
    pub(crate) key: String,
    bytes: u64,
    sha: String,
    _lease: fs::File,
}
pub(crate) fn begin_verification(input: &Value) -> Result<Verification> {
    let mut draft = Draft::input(input)?;
    draft.editable()?;
    let package = working_package(&draft, true)?;
    if draft.value.get("quotaBytes").is_none() {
        draft.value["quotaBytes"] = json!(hub::upload_limit(input["server"].as_str().map(str::to_owned)));
    }
    package.set_inspection(&mut draft);
    draft.save()?;
    let dir = Package::folder(&draft.base, &package.key);
    let reopened = dir.join("preview");
    if !reopened.is_dir() {
        archive::open(&package.path(&draft.base), &reopened)?;
    }
    let lease = crate::platform::lock_file_in_private_directory(&dir.join("preview.lock"))?;
    fs2::FileExt::lock_shared(&lease)?;
    draft.prune_packages();
    Ok(Verification {
        reopened,
        id: id(input)?.to_owned(),
        key: package.key,
        bytes: package.bytes,
        sha: package.sha256,
        _lease: lease,
    })
}
pub(crate) fn complete_verification(
    input: &Value,
    verification: &Verification,
    preview: &[u8],
    default_cover: Option<(&[u8], f64)>,
) -> Result<Value> {
    let mut draft = Draft::input(input)?;
    check_snapshot(&draft, input, verification)?;
    let preview_name = format!("packages/{}/evidence.png", verification.key);
    files::atomic_write(&draft.base.join(&preview_name), preview)?;
    if draft.value["cover"]["key"] != verification.key {
        if let Some((bytes, time)) = default_cover {
            let digest = files::hash(bytes);
            let path = frame_path(&Package::folder(&draft.base, &verification.key), &digest)?;
            if !path.exists() {
                files::atomic_write(&path, bytes)?;
            }
            draft.value["cover"] = json!({"time":time,"sha256":digest,"key":verification.key});
        }
    }
    draft.value["verification"] = json!({"revision":draft.revision(),"key":verification.key,"packageBytes":verification.bytes,"sha256":verification.sha,"previewedAt":now(),"image":preview_name});
    draft.save()?;
    draft.receipt()
}

pub(crate) fn complete_frame(input: &Value, verification: &Verification, bytes: &[u8], time: f64) -> Result<Value> {
    let mut draft = Draft::input(input)?;
    draft.editable()?;
    check_snapshot(&draft, input, verification)?;
    let digest = files::hash(bytes);
    let path = frame_path(&Package::folder(&draft.base, &verification.key), &digest)?;
    let obsolete = draft.value["cover"]["sha256"].as_str().filter(|old| *old != digest)
        .map(|old| frame_path(&Package::folder(&draft.base, &verification.key), old)).transpose()?;
    if !path.exists() {
        files::atomic_write(&path, bytes)?;
    }
    draft.value["cover"] = json!({"time":time,"sha256":digest,"key":verification.key});
    draft.save()?;
    if let Some(path) = obsolete { let _ = fs::remove_file(path); }
    draft.receipt()
}

fn frame_path(base: &Path, digest: &str) -> Result<PathBuf> {
    ensure!(digest.len() == 64 && digest.bytes().all(|byte| byte.is_ascii_hexdigit()), "Invalid publication frame digest");
    Ok(base.join(format!("cover-{digest}.png")))
}

pub(crate) fn saved_frame(id: &str) -> Result<PathBuf> {
    valid_id(id)?;
    let draft = Draft::open(root()?.join(id))?;
    let cover = &draft.value["cover"];
    let folder = match cover["key"].as_str() {
        Some(key) if key.len() == 64 && key.bytes().all(|byte| byte.is_ascii_hexdigit()) => Package::folder(&draft.base, key),
        _ => draft.base.clone(),
    };
    frame_path(&folder, text(cover, "sha256")?)
}

fn check_snapshot(draft: &Draft, input: &Value, verification: &Verification) -> Result<()> {
    draft.editable()?;
    ensure!(id(input)? == verification.id, hub::failure("draft_changed", "Verification snapshot changed; reload before continuing.", 0));
    let current = working_package(draft, false)?;
    ensure!(current.key == verification.key && current.sha256 == verification.sha,
        hub::failure("project_changed", "Project changed; open the current preview and confirm it again.", 0));
    Ok(())
}

pub(crate) fn verified_receipt(input: &Value, verification: &Verification) -> Result<Value> {
    let draft = Draft::input(input)?;
    check_snapshot(&draft, input, verification)?;
    ensure!(draft.value["verification"]["key"] == verification.key, hub::failure("preview_required", "Preview verification is incomplete.", 0));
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
