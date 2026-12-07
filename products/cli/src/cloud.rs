//! Private cloud projects. `push` builds the runtime locally, uploads the source
//! and runtime archive for server validation, `share` manages the review link,
//! and `pull` turns open review comments into local user markers through the same
//! kernel route as `mh marker edit`.
use crate::host::{archive, cli::project_request, files};
use crate::hub::{self, Hub};
use anyhow::{ensure, Context, Result};
use base64::Engine;
use clap::ArgMatches;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use url::Url;

const LINK_FILE: &str = ".mh/cloud.json";
const BUILD_WAIT: Duration = Duration::from_secs(15 * 60);
const POLL_INTERVAL: Duration = Duration::from_secs(3);
const MAX_POLL_FAILURES: u32 = 10;
const NOTE_CHARS: usize = 500;
/// The server caps the whole completion request at 64 KiB.
const NOTES_BUDGET: usize = 60 * 1024;
const MAX_NOTES: usize = 1000;
/// Local marker writes accept 96 MiB; larger screenshot sets are split.
const UPLOAD_BATCH_BYTES: usize = 48 * 1024 * 1024;
const MAX_SCREENSHOT_BYTES: usize = 10 * 1024 * 1024;

/// `.mh/cloud.json`. `.mh/` is never packed, so the link stays on this machine.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Link {
    server: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_build_number: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_source_sha256: Option<String>,
    /// Idempotency keys survive a lost response or an interrupted process.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    create_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending_build: Option<PendingBuild>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PendingBuild {
    source_sha256: String,
    key: String,
}
impl Link {
    fn read(root: &Path) -> Result<Option<Self>> {
        match fs::read(root.join(LINK_FILE)) {
            Ok(bytes) => serde_json::from_slice(&bytes).map(Some)
                .with_context(|| format!("{LINK_FILE} is invalid. Delete it to create a new cloud project with mh cloud push")),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error).with_context(|| format!("Read {LINK_FILE}")),
        }
    }
    fn save(&self, root: &Path) -> Result<()> {
        files::atomic_json(&root.join(LINK_FILE), self)
    }
    fn project(&self) -> Result<&str> {
        let id = self.project_id.as_deref().context("This project has no cloud copy yet. Run mh cloud push first")?;
        ensure!(hub::valid_public_id(id), "{LINK_FILE} has an invalid projectId. Delete it and run mh cloud push");
        Ok(id)
    }
}

trait Api {
    fn call(&self, method: &str, path: &str, body: Option<&Value>, key: Option<&str>) -> Result<Value>;
    fn upload(&self, file: &Path, bytes: u64, grant: &Value) -> Result<()>;
}
impl Api for Hub {
    fn call(&self, method: &str, path: &str, body: Option<&Value>, key: Option<&str>) -> Result<Value> {
        Hub::call(self, method, path, body, key)
    }
    fn upload(&self, file: &Path, bytes: u64, grant: &Value) -> Result<()> {
        let grant: hub::UploadGrant = serde_json::from_value(grant.clone())
            .map_err(|_| hub::failure("invalid_response", "MotionHarness returned an invalid upload grant.", 0))?;
        hub::upload(file, bytes, &grant)
    }
}

fn invalid_response() -> anyhow::Error {
    hub::failure("invalid_response", "MotionHarness returned an invalid response.", 0)
}
fn public_id(value: &Value) -> Result<&str> {
    value.as_str().filter(|id| hub::valid_public_id(id)).ok_or_else(invalid_response)
}
fn valid_comment_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
}
fn project_link(site: &Url, id: &str) -> Value {
    json!({"id": id, "url": format!("{site}projects/{id}/")})
}

fn next_for_error(code: &str, status: u16, site: &Url) -> Option<String> {
    Some(match code {
        "login_required" | "invalid_token" => "Run mh auth login --no-wait, give the user its verificationUriComplete to confirm in the browser, run mh auth wait, then rerun this command.".into(),
        "cli_session_required" => "Cloud projects need this CLI's own sign-in. Run mh auth login, then rerun this command.".into(),
        "project_limit" => format!("The account reached its cloud project limit. Ask the user to delete a project they no longer need at {site}projects/, then run mh cloud push again."),
        "build_limit" => "Other cloud uploads are still processing. Wait a minute, check with mh cloud status, then run mh cloud push again.".into(),
        "build_conflict" => "A newer push replaced this build. Run mh cloud status, then push again if the local project is newer.".into(),
        "comment_limit" => "The project reached its open comment limit. Run mh cloud pull, address the comments, then push to close them.".into(),
        "project_not_ready" => "The cloud project has no successful build yet. Run mh cloud push (or wait for the running build with mh cloud status), then retry.".into(),
        "not_found" => format!("The cloud project was not found for the signed-in account. Check mh auth status. If the project was deleted, delete {LINK_FILE} and run mh cloud push to create a new one."),
        "upload_too_large" | "daily_upload_limit" => "Relay the message to the user instead of retrying; reduce large media or try again later.".into(),
        "submissions_disabled" | "hub_disabled" => "Cloud uploads are turned off on this server. Tell the user and stop.".into(),
        "rate_limited" => "Too many requests. Wait a minute, then retry once.".into(),
        "network_error" => "Check the network and rerun the same command; mh cloud push resumes its unfinished upload.".into(),
        _ if status == 401 || status == 403 => "Run mh auth login, then rerun this command.".into(),
        _ => return None,
    })
}
fn hinted(error: anyhow::Error, site: &Url) -> anyhow::Error {
    match error.downcast::<hub::Failure>() {
        Ok(mut failure) => {
            if failure.next.is_none() { failure.next = next_for_error(&failure.code, failure.status, site); }
            failure.into()
        }
        Err(error) => error,
    }
}

fn connect(link: Option<&Link>, requested: Option<String>) -> Result<Hub> {
    let server = match (link, requested) {
        (Some(link), Some(requested)) => {
            let linked = crate::auth::configured_server(Some(link.server.clone()))?;
            ensure!(crate::auth::configured_server(Some(requested))? == linked,
                "This project is linked to the cloud on {linked}. Omit --server, or delete {LINK_FILE} to create a new cloud project elsewhere");
            linked
        }
        (Some(link), None) => crate::auth::configured_server(Some(link.server.clone()))?,
        (None, requested) => crate::auth::configured_server(requested)?,
    };
    Hub::connect(server, true)
}

fn lock(root: &Path) -> Result<fs::File> {
    #[cfg(windows)]
    crate::platform::windows::protect_project_directory(&root.join(".mh"))?;
    #[cfg(unix)]
    fs::create_dir_all(root.join(".mh"))?;
    let lock = crate::platform::lock_file_in_private_directory(&root.join(".mh/cloud.lock"))?;
    fs2::FileExt::try_lock_exclusive(&lock).context("Another mh cloud command is running for this project; wait for it to finish")?;
    Ok(lock)
}

fn project_root(project: &Path) -> Result<PathBuf> {
    let root = fs::canonicalize(project).with_context(|| format!("Cannot open project directory {}", project.display()))?;
    ensure!(root.join("mh.json").is_file() || root.join("vmg.json").is_file(),
        "No MotionHarness project in {}: mh.json was not found. Run the command in the project directory, or add --project <directory>.", root.display());
    Ok(root)
}
fn read_document(root: &Path) -> Result<Value> {
    let path = root.join("document.json");
    if path.exists() { files::json(&path) } else { Ok(json!({})) }
}

struct Packed {
    file: tempfile::TempPath,
    bytes: u64,
    sha256: String,
}
/// Uses the publication form: markers and the revision counter are excluded,
/// so the digest changes only with the content a viewer can see.
fn pack(root: &Path) -> Result<Packed> {
    let directory = root.join(".tmp");
    fs::create_dir_all(&directory)?;
    let temporary = tempfile::Builder::new().prefix(".mh-cloud-").suffix(".vmg").tempfile_in(&directory)?;
    archive::ProjectFiles::publication(root)?.write_archive(temporary.as_file())?;
    temporary.as_file().sync_all()?;
    let (bytes, sha256) = hub::source(temporary.path())?;
    Ok(Packed { file: temporary.into_temp_path(), bytes, sha256 })
}

/// Server title rules: trimmed, no control characters, at most 160 UTF-16 units.
fn title(root: &Path, document: &Value) -> String {
    let candidate = document["title"].as_str().map(str::to_owned)
        .or_else(|| root.file_name().map(|name| name.to_string_lossy().into_owned()))
        .unwrap_or_default();
    let mut result = String::new();
    let mut units = 0;
    for c in candidate.trim().chars().filter(|c| !c.is_control()) {
        units += c.len_utf16();
        if units > 160 { break; }
        result.push(c);
    }
    let result = result.trim();
    if result.is_empty() { "MotionHarness project".into() } else { result.into() }
}

fn truncate(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit { return text.into(); }
    let mut result: String = text.chars().take(limit - 1).collect();
    result.push('…');
    result
}
/// Handling notes for the comments this push closes: the completion summary,
/// else the progress note.
fn notes(markers: &Value) -> BTreeMap<String, String> {
    let mut items = markers.as_object().into_iter().flatten().filter_map(|(_, marker)| {
        let id = marker["cloud"]["commentId"].as_str().filter(|id| valid_comment_id(id))?;
        let note = [&marker["completion"]["summary"], &marker["agentComment"]].into_iter()
            .filter_map(Value::as_str).map(str::trim).find(|text| !text.is_empty())?;
        Some((id.to_owned(), truncate(note, NOTE_CHARS)))
    }).collect::<Vec<_>>();
    items.sort();
    let mut result = BTreeMap::new();
    let mut size = 32;
    for (id, note) in items {
        let cost = id.len() + serde_json::to_string(&note).map_or(usize::MAX / 2, |text| text.len()) + 4;
        if result.len() >= MAX_NOTES || size + cost > NOTES_BUDGET || result.contains_key(&id) { continue; }
        size += cost;
        result.insert(id, note);
    }
    result
}

#[derive(Clone, Copy)]
struct Wait {
    limit: Duration,
    interval: Duration,
}
const WAIT: Wait = Wait { limit: BUILD_WAIT, interval: POLL_INTERVAL };

struct Project<'a> {
    root: &'a Path,
    title: &'a str,
    project_type: &'a str,
    site: &'a Url,
}

/// Builds the upload archive of a packed source; unit tests substitute one
/// that skips the local runtime build.

fn local_archive(source: &Path) -> Result<tempfile::NamedTempFile> {
    let artifacts = tempfile::tempdir()?;
    hub::build_runtime(source, artifacts.path(), None)?;
    hub::package_local(source, artifacts.path(), false)
}

fn wait_build(api: &dyn Api, mut build: Value, wait: Wait) -> Result<Value> {
    let path = format!("projects/builds/{}", public_id(&build["id"])?);
    let deadline = Instant::now() + wait.limit;
    let mut last = Value::Null;
    let mut failures = 0;
    loop {
        let progress = json!({"status":build["state"],"buildNumber":build["number"],"job":build["job"]["state"],"phase":build["job"]["phase"],"attempt":build["job"]["attempt"]});
        if progress != last {
            eprintln!("{progress}");
            last = progress;
        }
        if !matches!(build["state"].as_str(), Some("uploading" | "processing")) || Instant::now() >= deadline {
            return Ok(build);
        }
        std::thread::sleep(wait.interval);
        match api.call("GET", &path, None, None) {
            Ok(next) => {
                build = next;
                failures = 0;
            }
            Err(error) if hub::transient(&error) && failures < MAX_POLL_FAILURES => {
                failures += 1;
                std::thread::sleep(wait.interval * failures);
            }
            Err(error) => return Err(error),
        }
    }
}

fn failure_next(build: &Value, diagnostics: &Value) -> String {
    if build["state"] == "cancelled" {
        return "A newer push replaced this build, or it was cancelled. Run mh cloud status and push again if the local project is newer.".into();
    }
    let missing_export = diagnostics.as_array().into_iter().flatten()
        .any(|item| item["code"] == "MISSING_EXPORT" || item["message"].as_str().is_some_and(|text| text.contains("MISSING_EXPORT")));
    if missing_export {
        "The local runtime validation found an SDK export problem. Update the project's @motionharness/sdk dependency, run pnpm install --ignore-workspace, check the project with mh preview, then run mh cloud push again. The cloud keeps the previous build and comments stay open.".into()
    } else if build["job"]["retryable"] == true {
        "The cloud rejected the uploaded local runtime temporarily. Run mh cloud push once more after checking the local project. Comments stay open.".into()
    } else {
        "The uploaded local runtime failed validation. Read each diagnostic's phase, code and message, fix the project locally, check it with mh preview, then run mh cloud push again. The cloud keeps the previous build, comments stay open and local markers were kept.".into()
    }
}

fn is_not_found(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<hub::Failure>()
        .is_some_and(|failure| failure.code == "not_found" || failure.status == 404)
}

fn clear_stale_link(root: &Path) {
    let _ = fs::remove_file(root.join(".mh/cloud.json"));
}

/// Creates the project on first use, builds the runtime locally, uploads the
/// source and runtime archive, then waits for server-side validation and storage.
fn push_with(api: &dyn Api, project: &Project, link: &mut Link, source: &Packed, notes: &BTreeMap<String, String>, wait: Wait, build_archive: impl FnOnce(&Path) -> Result<tempfile::NamedTempFile>) -> Result<Value> {
    if link.project_id.is_none() {
        let key = link.create_key.get_or_insert_with(|| uuid::Uuid::new_v4().to_string()).clone();
        link.save(project.root)?;
        let created = api.call("POST", "projects", Some(&json!({"title":project.title,"projectType":project.project_type})), Some(&key))?;
        link.project_id = Some(public_id(&created["id"])?.to_owned());
        link.create_key = None;
        link.save(project.root)?;
        eprintln!("{}", json!({"status":"created","projectId":link.project_id}));
    }
    let id = link.project()?.to_owned();
    let page = project_link(project.site, &id);
    if link.pending_build.is_none() && link.last_source_sha256.as_deref() == Some(source.sha256.as_str()) {
        let current = api.call("GET", &format!("projects/{id}"), None, None)?;
        let build = &current["currentBuild"];
        if build["state"] == "succeeded" && build["number"].as_u64().is_some() && build["number"].as_u64() == link.last_build_number {
            let open = current["openComments"].as_u64().unwrap_or(0);
            let next = if open > 0 {
                format!("The cloud already has these exact files (build {}), so nothing was uploaded and its {open} open comment(s) stay open. Comments close only when a push uploads changed files.", build["number"])
            } else {
                format!("The cloud already shows this version (build {}). Run mh cloud share if the user needs a review link.", build["number"])
            };
            return Ok(json!({"status":"unchanged","project":page,"buildNumber":build["number"],"openComments":open,"next":next}));
        }
    }
    let archive = build_archive(&source.file)?;
    let (upload_bytes, upload_sha256) = hub::file_digest(archive.path())?;
    let key = match &link.pending_build {
        Some(pending) if pending.source_sha256 == source.sha256 => pending.key.clone(),
        _ => {
            let nonce = uuid::Uuid::new_v4().simple().to_string();
            let key = format!("{id}.{}.{}", source.sha256, &nonce[..8]);
            link.pending_build = Some(PendingBuild { source_sha256: source.sha256.clone(), key: key.clone() });
            link.save(project.root)?;
            key
        }
    };
    let created = api.call(
        "POST",
        &format!("projects/{id}/builds"),
        Some(&json!({
            "sourceBytes": source.bytes,
            "sourceSha256": source.sha256,
            "uploadBytes": upload_bytes,
            "uploadSha256": upload_sha256,
        })),
        Some(&key),
    )?;
    let mut build = created["build"].clone();
    let build_id = public_id(&build["id"])?.to_owned();
    if build["state"] == "uploading" {
        if !created["upload"].is_null() {
            eprintln!("{}", json!({"status":"uploading","buildNumber":build["number"],"bytes":upload_bytes}));
            api.upload(archive.path(), upload_bytes, &created["upload"])?;
        }
        build = api.call("POST", &format!("projects/builds/{build_id}/complete"), Some(&json!({"notes":notes})), None)?;
    }
    build = wait_build(api, build, wait)?;
    let number = build["number"].clone();
    match build["state"].as_str() {
        Some("succeeded") => {
            link.last_build_number = number.as_u64();
            link.last_source_sha256 = Some(source.sha256.clone());
            link.pending_build = None;
            link.save(project.root)?;
            let closed = build["closedComments"].as_u64().unwrap_or(0);
            Ok(json!({"status":"succeeded","project":page,"buildNumber":number,"closedComments":closed,"notesSent":notes.len(),
                "next":format!("Build {number} is live at {} and closed {closed} open comment(s). Give the user this project link; run mh cloud share if they need a review link for others.", page["url"].as_str().unwrap_or_default())}))
        }
        Some("failed" | "cancelled") => {
            link.pending_build = None;
            link.save(project.root)?;
            if build.get("diagnostics").is_none() {
                if let Ok(detail) = api.call("GET", &format!("projects/builds/{build_id}"), None, None) { build = detail; }
            }
            let diagnostics = build.get("diagnostics").cloned().unwrap_or_else(|| json!([]));
            Ok(json!({"status":build["state"],"project":page,"buildNumber":number,"job":build["job"],"diagnostics":diagnostics,"next":failure_next(&build, &diagnostics)}))
        }
        _ => Ok(json!({"status":build["state"],"project":page,"buildNumber":number,"job":build["job"],
            "next":format!("The server is still building build {number}. Check it with mh cloud status; rerunning mh cloud push with unchanged files resumes waiting for the same build.")})),
    }
}

fn cloud_marker_ids(markers: &Value) -> Vec<String> {
    markers.as_object().into_iter().flatten()
        .filter(|(_, marker)| marker.get("cloud").is_some_and(|cloud| !cloud.is_null()))
        .map(|(id, _)| id.clone()).collect()
}

/// Marker writes go through the session route used by `mh marker edit`.
fn write_markers(session: &Value, state: &Value, route: &str, mut input: Value) -> Result<Value> {
    input["origin"] = json!("agent");
    input["expectedRevision"] = state["document"]["revision"].clone();
    input["expectedBuildId"] = state["buildId"].clone();
    project_request(session, route, Some(input))
}

/// The comments are closed in the cloud now, so their hook reminders must stop.
fn clear_cloud_markers(root: &Path) -> Value {
    if cloud_marker_ids(&read_document(root).map(|document| document["timeMarkers"].clone()).unwrap_or_default()).is_empty() {
        return json!({"removed":0});
    }
    let result = (|| -> Result<usize> {
        let session = crate::host::cli::background_session(root)?;
        let state = project_request(&session, "state", None)?;
        let ids = cloud_marker_ids(&state["document"]["timeMarkers"]);
        if !ids.is_empty() { write_markers(&session, &state, "markers", json!({"operation":"remove","ids":ids}))?; }
        Ok(ids.len())
    })();
    match result {
        Ok(removed) => json!({"removed":removed}),
        Err(error) => json!({"removed":0,"error":format!("{error:#}"),
            "next":"The cloud comments are closed, but their local markers remain. Remove the markers whose cloud field is set with mh marker edit --json '{\"operation\":\"remove\",\"ids\":[...]}'."}),
    }
}

const MAX_CLOUD_BUILD_BYTES: u64 = 200 * 1024 * 1024;

fn cached_build_paths(root: &Path) -> (PathBuf, PathBuf) {
    let dir = root.join(".mh");
    (dir.join("cloud-build.json"), dir.join("cloud-build.tar.gz"))
}

pub(crate) fn studio_build(root: &Path) -> Result<Value> {
    let _lock = lock(root)?;
    let packed = pack(root)?;
    let archive = local_archive(&packed.file)?;
    let (upload_bytes, upload_sha256) = hub::file_digest(archive.path())?;
    let over_limit = packed.bytes > MAX_CLOUD_BUILD_BYTES || upload_bytes > MAX_CLOUD_BUILD_BYTES;
    let (meta_path, archive_path) = cached_build_paths(root);
    let _ = fs::create_dir_all(root.join(".mh"));
    let _ = fs::copy(archive.path(), &archive_path);
    let receipt = json!({
        "sourceBytes": packed.bytes,
        "sourceSha256": packed.sha256,
        "uploadBytes": upload_bytes,
        "uploadSha256": upload_sha256,
        "limitBytes": MAX_CLOUD_BUILD_BYTES,
        "overLimit": over_limit,
        "builtAt": crate::host::studio::now(),
    });
    let _ = files::atomic_json(&meta_path, &receipt);
    Ok(receipt)
}

pub(crate) fn studio_push(root: &Path, server: Option<String>) -> Result<Value> {
    let _lock = lock(root)?;
    let saved = Link::read(root)?;
    let hub = connect(saved.as_ref(), server)?;
    let site = hub::site()?;
    let mut link = saved.unwrap_or_else(|| Link { server: hub.server_origin().trim_end_matches('/').to_owned(), ..Link::default() });
    eprintln!("{}", json!({"status":"packing"}));
    let packed = pack(root)?;
    let document = read_document(root)?;
    let notes = notes(&document["timeMarkers"]);
    let project_type = crate::host::capabilities::project_type(root)?;
    let title = title(root, &document);
    let project = Project { root, title: &title, project_type, site: &site };
    let (meta_path, archive_path) = cached_build_paths(root);
    let cached_archive = files::json(&meta_path).ok().and_then(|meta| {
        if meta["sourceSha256"].as_str() == Some(packed.sha256.as_str()) && archive_path.is_file() {
            let expected = meta["uploadSha256"].as_str()?;
            let (_, actual) = hub::file_digest(&archive_path).ok()?;
            if actual == expected {
                let mut temp = tempfile::NamedTempFile::new().ok()?;
                let mut src = fs::File::open(&archive_path).ok()?;
                std::io::copy(&mut src, &mut temp).ok()?;
                std::io::Write::flush(&mut temp).ok()?;
                return Some(temp);
            }
        }
        None
    });
    let had_link = link.project_id.is_some();
    let cached_cell = std::cell::RefCell::new(cached_archive);
    let first_attempt = push_with(&hub, &project, &mut link, &packed, &notes, WAIT, |source| {
        if let Some(temp) = cached_cell.borrow_mut().take() {
            return Ok(temp);
        }
        local_archive(source)
    });
    let mut result = match first_attempt {
        Ok(value) => value,
        Err(error) if had_link && is_not_found(&error) => {
            clear_stale_link(root);
            link = Link { server: hub.server_origin().trim_end_matches('/').to_owned(), ..Link::default() };
            push_with(&hub, &project, &mut link, &packed, &notes, WAIT, |source| {
                if let Some(temp) = cached_cell.borrow_mut().take() {
                    return Ok(temp);
                }
                local_archive(source)
            }).map_err(|err| hinted(err, &site))?
        }
        Err(error) => return Err(hinted(error, &site)),
    };
    if result["status"] == "succeeded" {
        result["localMarkers"] = clear_cloud_markers(root);
        let _ = fs::remove_file(&meta_path);
        let _ = fs::remove_file(&archive_path);
    }
    Ok(result)
}

fn push(root: &Path, matches: &ArgMatches) -> Result<()> {
    let result = studio_push(root, matches.get_one::<String>("server").cloned())?;
    crate::cli::output(&result)
}

fn field<'a>(value: &'a Value, name: &str) -> &'a Value {
    value.get(name).unwrap_or(&Value::Null)
}
/// JSON equality where 1 and 1.0 match, as saved documents normalize numbers.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(key, value)| y.get(key).is_some_and(|other| same(value, other))),
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(value, other)| same(value, other)),
        _ => a == b,
    }
}

/// The marker fields a comment defines. Targets that no longer exist locally are
/// dropped, since the kernel rejects them; the anchor still locates the comment.
fn comment_marker(comment: &Value, instances: Option<&Map<String, Value>>) -> Result<Value> {
    let id = comment["id"].as_str().filter(|id| valid_comment_id(id)).context("invalid comment ID")?;
    let build = comment["buildNumber"].as_u64().filter(|number| *number >= 1).context("invalid build number")?;
    let marker = &comment["marker"];
    let start = marker["start"].as_f64().filter(|start| start.is_finite() && *start >= 0.0).context("invalid start time")?;
    let end = match field(marker, "end") {
        Value::Null => Value::Null,
        value => json!(value.as_f64().filter(|end| end.is_finite() && *end >= start).context("invalid end time")?),
    };
    let anchor = field(marker, "anchor").clone();
    if !anchor.is_null() {
        mh_edit_kernel::markers::validate_anchor(&anchor).context("invalid anchor")?;
    }
    let sketch = field(marker, "sketch").clone();
    if !sketch.is_null() {
        mh_edit_kernel::markers::validate_sketch(&sketch).context("invalid sketch")?;
    }
    let target = field(marker, "target");
    let target = if target["kind"] == "instance" && target["instanceId"].as_str().is_some_and(|instance| instances.is_some_and(|items| items.contains_key(instance))) {
        json!({"kind":"instance","instanceId":target["instanceId"]})
    } else { Value::Null };
    let notes = marker["notes"].as_str().unwrap_or_default();
    ensure!(notes.chars().count() <= 2000, "comment notes exceed limit");
    let label = comment["author"]["name"].as_str().map(str::trim).filter(|name| !name.is_empty()).map(str::to_owned)
        .unwrap_or_else(|| format!("Cloud comment #{}", comment["number"]));
    let label: String = label.chars().take(128).collect();
    let mut result = json!({"timeSpace":"project","start":start,"end":end,"anchor":anchor,"sketch":sketch,"target":target,"label":label,
        "notes":notes,"origin":"user","onResolve":"keep","cloud":{"commentId":id,"buildNumber":build}});
    if let Some(color) = marker["color"].as_str() { result["color"] = json!(color.to_ascii_lowercase()); }
    Ok(result)
}
fn marker_changed(saved: &Value, desired: &Value) -> bool {
    ["label", "notes", "timeSpace", "start", "end", "anchor", "sketch", "target", "color", "origin", "onResolve", "cloud"].iter()
        .any(|name| desired.get(*name).is_some_and(|value| !same(field(saved, name), value)))
}

struct Shot {
    reference: Value,
    base64: String,
}
struct Wanted {
    comment: String,
    number: Value,
    time: f64,
    overlay: Option<Value>,
}
#[derive(Default)]
struct Plan {
    upserts: Vec<(Value, Option<String>)>,
    removals: Vec<String>,
    wanted: Vec<Wanted>,
    added: usize,
    updated: usize,
    unchanged: usize,
    skipped: Vec<Value>,
}
impl Plan {
    fn is_empty(&self) -> bool { self.upserts.is_empty() && self.removals.is_empty() }
}

/// Idempotent by `cloud.commentId`: add new comments, update changed ones (the
/// kernel then issues a new request version, so hooks deliver them again) and
/// remove markers whose comment is no longer open.
fn plan(document: &Value, comments: &[Value], shots: &HashMap<String, Shot>) -> Plan {
    let mut plan = Plan::default();
    let markers = document["timeMarkers"].as_object();
    let instances = document["instances"].as_object();
    let mut existing: HashMap<String, (String, Value)> = HashMap::new();
    for (id, marker) in markers.into_iter().flatten() {
        let Some(comment) = marker["cloud"]["commentId"].as_str() else { continue };
        if existing.contains_key(comment) { plan.removals.push(id.clone()); }
        else { existing.insert(comment.to_owned(), (id.clone(), marker.clone())); }
    }
    let mut open = HashSet::new();
    let mut used: HashSet<String> = markers.into_iter().flatten().map(|(id, _)| id.clone()).collect();
    for comment in comments {
        let comment_id = comment["id"].as_str().unwrap_or_default().to_owned();
        let mut desired = match comment_marker(comment, instances) {
            Ok(marker) => marker,
            Err(error) => {
                // An invalid record is reported, and an existing marker for it is kept.
                open.insert(comment_id.clone());
                plan.skipped.push(json!({"commentId":comment["id"],"error":format!("{error:#}")}));
                continue;
            }
        };
        open.insert(comment_id.clone());
        let time = desired["start"].as_f64().unwrap_or_default();
        let shot = shots.get(&comment_id).map(|shot| shot.reference.clone());
        let overlay = {
            let mut value = serde_json::Map::new();
            if desired["anchor"].is_object() { value.insert("anchor".into(), desired["anchor"].clone()); }
            if desired["sketch"].is_object() { value.insert("sketch".into(), desired["sketch"].clone()); }
            if desired["color"].is_string() { value.insert("color".into(), desired["color"].clone()); }
            if value.is_empty() { None } else { Some(Value::Object(value)) }
        };
        match existing.get(&comment_id) {
            Some((id, saved)) if marker_changed(saved, &desired) => {
                desired["id"] = json!(id);
                let frame_changed = !same(field(saved, "start"), &desired["start"])
                    || !same(field(saved, "anchor"), &desired["anchor"])
                    || !same(field(saved, "sketch"), &desired["sketch"])
                    || desired.get("color").is_some_and(|value| !same(field(saved, "color"), value));
                if frame_changed {
                    plan.wanted.push(Wanted { comment: comment_id.clone(), number: comment["number"].clone(), time, overlay });
                    if let Some(shot) = shot { desired["screenshot"] = shot; }
                }
                plan.updated += 1;
                plan.upserts.push((desired, Some(comment_id)));
            }
            Some(_) => plan.unchanged += 1,
            None => {
                let id = if used.contains(&comment_id) { uuid::Uuid::new_v4().to_string() } else { comment_id.clone() };
                used.insert(id.clone());
                desired["id"] = json!(id);
                for name in ["end", "anchor", "sketch", "target"] {
                    if desired[name].is_null() { desired.as_object_mut().unwrap().shift_remove(name); }
                }
                plan.wanted.push(Wanted { comment: comment_id.clone(), number: comment["number"].clone(), time, overlay });
                if let Some(shot) = shot { desired["screenshot"] = shot; }
                plan.added += 1;
                plan.upserts.push((desired, Some(comment_id)));
            }
        }
    }
    for (comment, (id, _)) in &existing {
        if !open.contains(comment) { plan.removals.push(id.clone()); }
    }
    plan.removals.sort();
    plan
}

/// Local frames for the comments, through the `mh preview --time` capture path.
/// A failure stops capturing but never fails the pull.
fn capture(session: &Value, wanted: &[Wanted]) -> (HashMap<String, Shot>, Value) {
    let mut shots = HashMap::new();
    let mut report = json!({"captured":0,"failed":0,"skipped":0});
    if wanted.is_empty() { return (shots, report); }
    let prepared = match project_request(session, "preview/prepare", Some(json!({}))) {
        Ok(prepared) => prepared,
        Err(error) => {
            report["failed"] = json!(wanted.len());
            report["error"] = json!(format!("{error:#}"));
            return (shots, report);
        }
    };
    let duration = prepared["document"]["settings"]["duration"].as_f64().unwrap_or(f64::INFINITY);
    let mut skipped = 0usize;
    let mut failed = 0usize;
    for (index, item) in wanted.iter().enumerate() {
        if item.time > duration {
            skipped += 1;
            continue;
        }
        let mut request = json!({"time":item.time,"format":"png","expectedRevision":prepared["document"]["revision"],"expectedBuildId":prepared["buildId"]});
        if let Some(overlay) = &item.overlay {
            request["markerOverlay"] = overlay.clone();
        }
        let frame = project_request(session, "preview/capture", Some(request))
            .and_then(|frame| {
                let base64 = frame["base64"].as_str().context("Preview pixels unavailable")?.to_owned();
                let bytes = base64::engine::general_purpose::STANDARD.decode(&base64)?;
                ensure!(bytes.len() <= MAX_SCREENSHOT_BYTES, "Captured frame exceeds 10 MiB");
                let seconds = (item.time * 1000.0).round() / 1000.0;
                Ok(Shot { reference: json!({"$asset":files::hash(&bytes),"kind":"image","name":format!("cloud-comment-{}-{seconds}s.png", item.number)}), base64 })
            });
        match frame {
            Ok(shot) => { shots.insert(item.comment.clone(), shot); }
            Err(error) => {
                failed = wanted[index..].iter().filter(|entry| entry.time <= duration).count();
                report["error"] = json!(format!("{error:#}"));
                break;
            }
        }
    }
    report["captured"] = json!(shots.len());
    report["failed"] = json!(failed);
    report["skipped"] = json!(skipped);
    if skipped > 0 { report["skippedReason"] = json!("Comment time is past the local project's duration"); }
    (shots, report)
}

/// Separate `markers` requests, since Standard sessions reject `batch`. Each is
/// idempotent, so an interrupted pull is completed by running it again.
fn apply(session: &Value, state: &Value, plan: &Plan, shots: &HashMap<String, Shot>) -> Result<Value> {
    let mut chunks: Vec<(Vec<Value>, Vec<Value>)> = Vec::new();
    let mut size = 0;
    for (marker, comment) in &plan.upserts {
        let upload = comment.as_ref().and_then(|comment| shots.get(comment))
            .filter(|shot| marker.get("screenshot").is_some_and(|reference| reference == &shot.reference))
            .map(|shot| json!({"reference":shot.reference,"base64":shot.base64}));
        let bytes = upload.as_ref().map_or(0, |upload| upload["base64"].as_str().map_or(0, str::len));
        if chunks.is_empty() || (size + bytes > UPLOAD_BATCH_BYTES && size > 0) {
            chunks.push((Vec::new(), Vec::new()));
            size = 0;
        }
        size += bytes;
        let chunk = chunks.last_mut().unwrap();
        chunk.0.push(marker.clone());
        chunk.1.extend(upload);
    }
    let mut state = state.clone();
    // Apply upserts before removals so an interrupted upload cannot leave
    // closed comments deleted while open comments are only partially applied.
    for (markers, uploads) in &chunks {
        let mut input = json!({"operation":"upsert","markers":markers});
        if !uploads.is_empty() { input["attachmentUploads"] = json!(uploads); }
        state = write_markers(session, &state, "markers", input)?;
    }
    if !plan.removals.is_empty() {
        state = write_markers(session, &state, "markers", json!({"operation":"remove","ids":plan.removals}))?;
    }
    Ok(state)
}

fn pulled_markers(document: &Value) -> Vec<Value> {
    let mut items = document["timeMarkers"].as_object().into_iter().flatten()
        .filter(|(_, marker)| marker["cloud"].is_object())
        .map(|(id, marker)| json!({
            "id": id,
            "number": marker["number"],
            "commentId": marker["cloud"]["commentId"],
            "buildNumber": marker["cloud"]["buildNumber"],
            "start": marker["start"],
            "notes": marker["notes"],
            "label": marker["label"],
            "screenshot": marker.get("screenshot").is_some(),
        }))
        .collect::<Vec<_>>();
    items.sort_by(|a, b| a["number"].as_u64().cmp(&b["number"].as_u64()));
    items
}

fn pull_next(open: usize, builds: &[u64], removed: usize) -> String {
    if open == 0 {
        return if removed > 0 { format!("No open cloud comments. Removed {removed} marker(s) for comments that were closed or deleted.") }
            else { "No open cloud comments.".into() };
    }
    let builds = builds.iter().map(u64::to_string).collect::<Vec<_>>().join(", ");
    format!("Address the {open} cloud comment marker(s) like Studio marker requests: read them with mh marker list, make the edits, then mh marker complete each with a summary of what changed (pushed back as the reply). They were written on cloud build {builds}; compare with local changes made since. Ask the user before running mh cloud push: a successful push closes every open comment, including ones written after this pull.")
}

pub(crate) fn studio_pull(root: &Path) -> Result<Value> {
    let _lock = lock(root)?;
    let link = Link::read(root)?.context("This project has no cloud copy yet. Run mh cloud push first")?;
    let id = link.project()?.to_owned();
    let hub = connect(Some(&link), None)?;
    let site = hub::site()?;
    let listed = hub.call("GET", &format!("projects/{id}/comments?state=open"), None, None).map_err(|error| hinted(error, &site))?;
    let mut comments = listed["items"].as_array().ok_or_else(invalid_response)?.clone();
    comments.retain(|comment| comment["state"] == "open");
    comments.sort_by_key(|comment| comment["number"].as_u64());
    let mut builds = comments.iter().filter_map(|comment| comment["buildNumber"].as_u64()).collect::<Vec<_>>();
    builds.sort();
    builds.dedup();
    let saved = read_document(root)?;
    let preview = plan(&saved, &comments, &HashMap::new());
    let (result, document, screenshots) = if preview.is_empty() {
        (preview, saved, json!({"captured":0,"failed":0,"skipped":0}))
    } else {
        let session = crate::host::cli::background_session(root)?;
        let state = project_request(&session, "state", None)?;
        let initial = plan(&state["document"], &comments, &HashMap::new());
        let (shots, screenshots) = capture(&session, &initial.wanted);
        // Capturing can prepare a new build, so plan against the latest state.
        let state = project_request(&session, "state", None)?;
        let result = plan(&state["document"], &comments, &shots);
        let written = if result.is_empty() { state } else { apply(&session, &state, &result, &shots)? };
        (result, written["document"].clone(), screenshots)
    };
    let mut output = json!({"status":"pulled","project":project_link(&site, &id),"openComments":comments.len(),
        "added":result.added,"updated":result.updated,"removed":result.removals.len(),"unchanged":result.unchanged,
        "screenshots":screenshots,"commentsEnabled":listed["commentsEnabled"],"markers":pulled_markers(&document),
        "next":pull_next(comments.len(), &builds, result.removals.len())});
    if !result.skipped.is_empty() { output["skipped"] = json!(result.skipped); }
    Ok(output)
}

fn pull(root: &Path) -> Result<()> {
    crate::cli::output(&studio_pull(root)?)
}

fn linked(root: &Path) -> Result<(Link, String, Hub, Url)> {
    let link = Link::read(root)?.context("This project has no cloud copy yet. Run mh cloud push first")?;
    let id = link.project()?.to_owned();
    let hub = connect(Some(&link), None)?;
    Ok((link, id, hub, hub::site()?))
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LocalShareSecret {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    password: Option<String>,
}

fn local_share_path(server: &str, project_id: &str) -> Result<PathBuf> {
    let root = crate::platform::settings_directory()?.join("studio-cloud-shares");
    files::private_directory(&root)?;
    let key = files::hash(&serde_json::to_vec(&[server, project_id])?);
    Ok(root.join(format!("{key}.json")))
}

fn read_local_share(server: &str, project_id: &str) -> LocalShareSecret {
    let Ok(path) = local_share_path(server, project_id) else {
        return LocalShareSecret::default();
    };
    fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write_local_share(server: &str, project_id: &str, secret: &LocalShareSecret) {
    if let Ok(path) = local_share_path(server, project_id) {
        let _ = files::atomic_json(&path, secret);
    }
}

fn clear_local_share(server: &str, project_id: &str) {
    if let Ok(path) = local_share_path(server, project_id) {
        let _ = fs::remove_file(path);
    }
}

pub(crate) fn studio_share(root: &Path, action: &str, comments: Option<&str>, password: Option<&str>, preserve_password: bool) -> Result<Value> {
    let (link, id, hub, site) = linked(root)?;
    let page = project_link(&site, &id);
    let trimmed_password = password.map(str::trim).filter(|value| !value.is_empty());
    let result = (|| -> Result<Value> {
        if let Some(mode) = comments {
            let enabled = mode == "on";
            let project = hub.call("PATCH", &format!("projects/{id}"), Some(&json!({"commentsEnabled":enabled})), None)?;
            return Ok(json!({"status":if enabled {"comments_on"} else {"comments_off"},"project":page,"commentsEnabled":project["commentsEnabled"],
                "next":if enabled { "Reviewers with the link can comment again." } else { "Reviewers can still view the project and existing comments but cannot add new ones. Run mh cloud share --comments on to reopen." }}));
        }
        let mut payload = json!({"action":action});
        if let Some(password) = trimmed_password {
            payload["password"] = json!(password);
        }
        if preserve_password && action == "reset" {
            payload["preservePassword"] = json!(true);
        }
        match hub.call("POST", &format!("projects/{id}/share"), Some(&payload), None) {
            Ok(shared) if action == "revoke" => {
                clear_local_share(&link.server, &id);
                Ok(json!({"status":"revoked","project":page,"share":shared["share"],
                    "next":"The link no longer opens the project. Run mh cloud share to create a new one."}))
            }
            Ok(shared) if action == "update_password" => {
                let mut secret = read_local_share(&link.server, &id);
                let protected = shared["share"]["passwordProtected"].as_bool().unwrap_or(false);
                secret.password = if protected { trimmed_password.map(str::to_owned) } else { None };
                write_local_share(&link.server, &id, &secret);
                Ok(json!({
                    "status": "password_updated",
                    "project": page,
                    "url": secret.url,
                    "password": secret.password,
                    "share": shared["share"],
                }))
            }
            Ok(shared) => {
                let url = shared["url"].as_str().ok_or_else(invalid_response)?;
                let mut secret = read_local_share(&link.server, &id);
                let protected = shared["share"]["passwordProtected"].as_bool().unwrap_or(false);
                secret.url = Some(url.to_owned());
                if action == "reset" && preserve_password && trimmed_password.is_none() {
                    if !protected {
                        secret.password = None;
                    }
                } else {
                    secret.password = if protected { trimmed_password.map(str::to_owned) } else { None };
                }
                write_local_share(&link.server, &id, &secret);
                Ok(json!({"status":if action == "reset" {"reset"} else {"created"},"project":page,"url":url,"password":secret.password,"share":shared["share"],
                    "next":format!("Give the user this review link: {url}. Viewers sign in to watch and comment. MotionHarness shows it only once{}; mh cloud share --reset replaces it.", if action == "reset" { " and the previous link no longer works" } else { "" })}))
            }
            Err(error) if action == "create" && error.downcast_ref::<hub::Failure>().is_some_and(|failure| failure.code == "share_exists") => {
                let project = hub.call("GET", &format!("projects/{id}"), None, None)?;
                let secret = read_local_share(&link.server, &id);
                Ok(json!({"status":"exists","project":page,"url":secret.url,"password":secret.password,"share":project["share"],
                    "next":"A review link already exists, but MotionHarness shows a link only once. Use the link shared earlier, or run mh cloud share --reset to issue a new one (the old link stops working)."}))
            }
            Err(error) if (action == "update_password" || preserve_password || trimmed_password.is_some())
                && (format!("{error:#}").contains("unknown field") || format!("{error:#}").contains("unknown variant")) => {
                Err(anyhow::anyhow!("当前云端服务器暂未部署新版分享密码接口，请先升级后端后再试。"))
            }
            Err(error) => Err(error),
        }
    })().map_err(|error| hinted(error, &site))?;
    Ok(result)
}

fn share(root: &Path, matches: &ArgMatches) -> Result<()> {
    let action = if matches.get_flag("revoke") { "revoke" } else if matches.get_flag("reset") { "reset" } else { "create" };
    let result = studio_share(root, action, matches.get_one::<String>("comments").map(String::as_str), None, false)?;
    crate::cli::output(&result)
}

fn status_next(project: &Value, changed: Option<bool>) -> String {
    let mut parts = Vec::new();
    let latest = &project["latestBuild"];
    let current = project["currentBuild"]["number"].as_u64();
    match latest["state"].as_str() {
        Some("uploading" | "processing") => parts.push(format!("Build {} is still running; check again with mh cloud status.", latest["number"])),
        Some("failed") if latest["number"].as_u64() > current => parts.push(format!("The latest push (build {}) failed; run mh cloud push to rebuild and read its diagnostics.", latest["number"])),
        _ => {}
    }
    if current.is_none() && !matches!(latest["state"].as_str(), Some("uploading" | "processing")) {
        parts.push("The cloud has no successful build yet; run mh cloud push.".into());
    }
    if changed == Some(true) && current.is_some() {
        parts.push("Local work differs from the cloud version. Run mh cloud push when the user wants to update it; a successful push closes all open comments.".into());
    }
    if let Some(open) = project["openComments"].as_u64().filter(|open| *open > 0) {
        parts.push(format!("Run mh cloud pull to turn {open} open comment(s) into local markers."));
    }
    if project["share"]["active"] != true && current.is_some() {
        parts.push("Run mh cloud share to create a review link.".into());
    }
    if parts.is_empty() { "The cloud version is up to date.".into() } else { parts.join(" ") }
}

pub(crate) fn studio_list() -> Result<Value> {
    let site = hub::site()?;
    let hub = connect(None, None)?;
    let mut listed = hub.call("GET", "projects", None, None).map_err(|error| hinted(error, &site))?;
    if let Some(items) = listed["items"].as_array_mut() {
        for item in items {
            if let Some(id) = item["id"].as_str().map(str::to_owned) {
                item["url"] = project_link(&site, &id)["url"].clone();
            }
        }
    }
    if listed.get("maxProjects").is_none() {
        listed["maxProjects"] = json!(1);
    }
    Ok(listed)
}

pub(crate) fn studio_delete(project_id: &str) -> Result<Value> {
    let site = hub::site()?;
    let value = json!(project_id);
    let id = public_id(&value)?;
    let hub = connect(None, None)?;
    hub.call("DELETE", &format!("projects/{id}"), None, None).map_err(|error| hinted(error, &site))?;
    Ok(json!({"deleted":true,"id":id}))
}

pub(crate) fn studio_comments(project_id: &str) -> Result<Value> {
    let site = hub::site()?;
    let value = json!(project_id);
    let id = public_id(&value)?;
    let hub = connect(None, None)?;
    hub.call("GET", &format!("projects/{id}/comments?state=open"), None, None)
        .map_err(|error| hinted(error, &site))
}

pub(crate) fn studio_status(root: &Path) -> Result<Value> {
    if Link::read(root)?.is_none_or(|link| link.project_id.is_none()) {
        return Ok(json!({"status":"not_linked","next":"Run mh cloud push to create this project's private cloud copy (requires mh auth login)."}));
    }
    let (link, id, hub, site) = linked(root)?;
    let project = match hub.call("GET", &format!("projects/{id}"), None, None) {
        Ok(project) => project,
        Err(error) if is_not_found(&error) => {
            clear_stale_link(root);
            return Ok(json!({"status":"not_linked","next":"Previous cloud project was deleted. Build and upload to create a fresh cloud copy."}));
        }
        Err(error) => return Err(hinted(error, &site)),
    };
    let mut local = json!({"lastBuildNumber":link.last_build_number,"lastSourceSha256":link.last_source_sha256});
    if project["share"]["active"] == true {
        let mut secret = read_local_share(&link.server, &id);
        let protected = project["share"]["passwordProtected"].as_bool().unwrap_or(false);
        if !protected && secret.password.is_some() {
            secret.password = None;
            write_local_share(&link.server, &id, &secret);
        }
        if let Some(url) = secret.url {
            local["shareUrl"] = json!(url);
        }
        if protected {
            if let Some(password) = secret.password {
                local["sharePassword"] = json!(password);
            }
        }
    } else {
        clear_local_share(&link.server, &id);
    }
    let changed = match pack(root) {
        Ok(packed) => {
            let changed = link.last_source_sha256.as_deref() != Some(packed.sha256.as_str());
            local["sourceSha256"] = json!(packed.sha256);
            local["changed"] = json!(changed);
            Some(changed)
        }
        Err(error) => {
            local["changed"] = Value::Null;
            local["error"] = json!(format!("{error:#}"));
            None
        }
    };
    Ok(json!({"status":"linked","project":{"id":id,"title":project["title"],"projectType":project["projectType"],"url":project_link(&site, &id)["url"]},
        "share":project["share"],"commentsEnabled":project["commentsEnabled"],"currentBuild":project["currentBuild"],"latestBuild":project["latestBuild"],
        "openComments":project["openComments"],"closedComments":project["closedComments"],"local":local,"next":status_next(&project, changed)}))
}

fn status(root: &Path) -> Result<()> {
    crate::cli::output(&studio_status(root)?)
}

pub fn command(command: &str, project: &Path, matches: &ArgMatches) -> Result<()> {
    let root = project_root(project)?;
    match command {
        "push" => push(&root, matches),
        "share" => share(&root, matches),
        "pull" => pull(&root),
        "status" => status(&root),
        _ => unreachable!(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct Mock {
        calls: RefCell<Vec<(String, String, Option<Value>, Option<String>)>>,
        uploads: RefCell<Vec<u64>>,
        respond: Box<dyn Fn(&str, &str, Option<&Value>, usize) -> Result<Value>>,
    }
    impl Mock {
        fn new(respond: impl Fn(&str, &str, Option<&Value>, usize) -> Result<Value> + 'static) -> Self {
            Self { calls: RefCell::new(Vec::new()), uploads: RefCell::new(Vec::new()), respond: Box::new(respond) }
        }
        fn routes(&self) -> Vec<String> {
            self.calls.borrow().iter().map(|(method, path, _, _)| format!("{method} {path}")).collect()
        }
    }
    impl Api for Mock {
        fn call(&self, method: &str, path: &str, body: Option<&Value>, key: Option<&str>) -> Result<Value> {
            let count = self.calls.borrow().iter().filter(|(m, p, _, _)| m == method && p == path).count();
            self.calls.borrow_mut().push((method.into(), path.into(), body.cloned(), key.map(str::to_owned)));
            (self.respond)(method, path, body, count)
        }
        fn upload(&self, _: &Path, bytes: u64, grant: &Value) -> Result<()> {
            assert_eq!(grant["method"], "PUT");
            self.uploads.borrow_mut().push(bytes);
            Ok(())
        }
    }

    const PROJECT: &str = "R9ipT3mn";
    const BUILD: &str = "qXD96Wq4";
    const FAST: Wait = Wait { limit: Duration::from_secs(5), interval: Duration::from_millis(1) };

    fn packed(directory: &Path, content: &[u8]) -> Packed {
        let path = directory.join("source.vmg");
        fs::write(&path, content).unwrap();
        let (bytes, sha256) = hub::source(&path).unwrap();
        Packed { file: tempfile::TempPath::from_path(path), bytes, sha256 }
    }
    /// Uploads the source bytes as the archive, so upload sizes equal the source size.
    fn source_archive(source: &Path) -> Result<tempfile::NamedTempFile> {
        let mut archive = tempfile::NamedTempFile::new()?;
        std::io::copy(&mut fs::File::open(source)?, archive.as_file_mut())?;
        Ok(archive)
    }
    fn site() -> Url { Url::parse("https://cloud.example.com/").unwrap() }
    fn build(state: &str, number: u64) -> Value {
        json!({"id":BUILD,"projectId":PROJECT,"number":number,"state":state,"closedComments":2,"job":{"state":"running","phase":"build","attempt":1,"retryable":false}})
    }

    #[test]
    fn link_round_trips_and_omits_empty_fields() {
        let directory = tempfile::tempdir().unwrap();
        assert!(Link::read(directory.path()).unwrap().is_none());
        let link = Link { server: "https://api.example.com".into(), project_id: Some(PROJECT.into()), last_build_number: Some(4),
            last_source_sha256: Some("a".repeat(64)), ..Link::default() };
        link.save(directory.path()).unwrap();
        let saved = files::json(&directory.path().join(LINK_FILE)).unwrap();
        assert_eq!(saved, json!({"server":"https://api.example.com","projectId":PROJECT,"lastBuildNumber":4,"lastSourceSha256":"a".repeat(64)}));
        assert_eq!(Link::read(directory.path()).unwrap(), Some(link));
        fs::write(directory.path().join(LINK_FILE), b"{").unwrap();
        assert!(format!("{:#}", Link::read(directory.path()).unwrap_err()).contains("Delete it"));
        let unsafe_id = Link { server: "x".into(), project_id: Some("../me".into()), ..Link::default() };
        assert!(unsafe_id.project().is_err());
    }

    fn comment(id: &str, number: u64, marker: Value) -> Value {
        json!({"id":id,"number":number,"marker":marker,"author":{"name":"Alice","avatar":null},"state":"open","buildNumber":3})
    }

    #[test]
    fn comments_map_to_kept_user_markers() {
        let instances = json!({"title-1":{}});
        let full = comment("c-1", 7, json!({"id":"c-1","timeSpace":"project","start":1.5,"end":2,"anchor":{"x":10,"y":20,"width":30,"height":40},
            "target":{"kind":"instance","instanceId":"title-1"},"notes":"Bigger logo","color":"#FF0000","label":"ignored","number":7}));
        let marker = comment_marker(&full, instances.as_object()).unwrap();
        assert_eq!(marker, json!({"timeSpace":"project","start":1.5,"end":2.0,"anchor":{"x":10,"y":20,"width":30,"height":40},
            "sketch":null,"target":{"kind":"instance","instanceId":"title-1"},"label":"Alice","notes":"Bigger logo","origin":"user","onResolve":"keep",
            "cloud":{"commentId":"c-1","buildNumber":3},"color":"#ff0000"}));
        // A layer deleted locally no longer anchors the comment; Standard has no layers.
        assert!(comment_marker(&full, None).unwrap()["target"].is_null());
        let mut anonymous = comment("c-2", 8, json!({"timeSpace":"project","start":0,"notes":"x"}));
        anonymous["author"]["name"] = json!("  ");
        assert_eq!(comment_marker(&anonymous, None).unwrap()["label"], "Cloud comment #8");
        for bad in [json!({"start":-1,"notes":""}), json!({"start":2,"end":1,"notes":""})] {
            assert!(comment_marker(&comment("c-3", 9, bad), None).is_err());
        }
        assert!(comment_marker(&comment("../x", 9, json!({"start":0,"notes":""})), None).is_err());
    }

    #[test]
    fn pulls_are_idempotent_by_comment_id() {
        let first = comment("c-1", 1, json!({"start":1,"notes":"Bigger"}));
        let second = comment("c-2", 2, json!({"start":2,"notes":"Slower","anchor":{"x":1,"y":2}}));
        let added = plan(&json!({}), &[first.clone(), second.clone()], &HashMap::new());
        assert_eq!((added.added, added.updated, added.unchanged, added.removals.len()), (2, 0, 0, 0));
        assert_eq!(added.wanted.iter().map(|item| item.comment.as_str()).collect::<Vec<_>>(), vec!["c-1", "c-2"]);
        let new = &added.upserts[0].0;
        assert_eq!(new["id"], "c-1");
        assert!(new.get("end").is_none() && new.get("anchor").is_none() && new.get("screenshot").is_none());

        // Saved markers carry kernel fields and normalized numbers.
        let saved = |marker: &Value, extra: Value| {
            let mut marker = marker.clone();
            for name in ["end", "anchor", "target"] { if marker[name].is_null() { marker.as_object_mut().unwrap().shift_remove(name); } }
            marker["color"] = json!("#169cff");
            marker["number"] = json!(4);
            marker["requestVersion"] = json!(12);
            marker.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            marker
        };
        let completed = saved(&added.upserts[0].0, json!({"start":1.0,"completion":{"requestVersion":12,"summary":"Done"}}));
        let mut document = json!({"timeMarkers":{
            "c-1": completed,
            "c-2": saved(&added.upserts[1].0, json!({})),
            "stale": saved(&added.upserts[1].0, json!({"id":"stale","cloud":{"commentId":"closed","buildNumber":1}})),
            "dup": saved(&added.upserts[1].0, json!({"id":"dup"})),
            "local": {"id":"local","label":"Mine","timeSpace":"project","start":0},
        }});
        let again = plan(&document, &[first.clone(), second.clone()], &HashMap::new());
        assert_eq!((again.added, again.updated, again.unchanged), (0, 0, 2));
        assert_eq!(again.removals, vec!["dup".to_owned(), "stale".to_owned()]);

        document["timeMarkers"].as_object_mut().unwrap().retain(|id, _| matches!(id.as_str(), "c-1" | "c-2" | "local"));
        let mut edited = second.clone();
        edited["marker"]["notes"] = json!("Much slower");
        edited["marker"]["start"] = json!(2.5);
        let mut retold = first.clone();
        retold["marker"]["notes"] = json!("Bigger, please");
        let shots = HashMap::from([("c-2".to_owned(), Shot { reference: json!({"$asset":"b".repeat(64),"kind":"image","name":"cloud-comment-2-2.5s.png"}), base64: "AA==".into() })]);
        let changed = plan(&document, &[retold, edited], &shots);
        assert_eq!((changed.added, changed.updated, changed.unchanged, changed.removals.len()), (0, 2, 0, 0));
        let (notes_only, moved) = (&changed.upserts[0].0, &changed.upserts[1].0);
        assert_eq!(notes_only["id"], "c-1");
        assert!(notes_only.get("screenshot").is_none(), "an unchanged time keeps its screenshot");
        assert_eq!(moved["screenshot"]["$asset"], "b".repeat(64));
        assert!(moved["end"].is_null() && moved.as_object().unwrap().contains_key("end"), "updates clear removed fields");
        assert_eq!(changed.wanted.iter().map(|item| item.comment.as_str()).collect::<Vec<_>>(), vec!["c-2"]);

        let closed_all = plan(&document, &[], &HashMap::new());
        assert_eq!(closed_all.removals, vec!["c-1".to_owned(), "c-2".to_owned()]);
        // A new comment never reuses another marker's ID.
        let collision = plan(&json!({"timeMarkers":{"c-9":{"id":"c-9","label":"Mine","timeSpace":"project","start":0}}}), &[comment("c-9", 9, json!({"start":0,"notes":"x"}))], &HashMap::new());
        assert_ne!(collision.upserts[0].0["id"], "c-9");
    }

    #[test]
    fn notes_prefer_completion_summaries_and_stay_within_the_request_limit() {
        let markers = json!({
            "a": {"cloud":{"commentId":"c-a","buildNumber":1},"completion":{"requestVersion":2,"summary":"  Enlarged the logo  "},"agentComment":"ignored"},
            "b": {"cloud":{"commentId":"c-b","buildNumber":1},"agentComment":"Halfway"},
            "c": {"cloud":{"commentId":"c-c","buildNumber":1}},
            "d": {"agentComment":"not a cloud marker"},
            "e": {"cloud":{"commentId":"c-e","buildNumber":1},"completion":{"requestVersion":2,"summary":"x".repeat(900)}},
        });
        let collected = notes(&markers);
        assert_eq!(collected.keys().collect::<Vec<_>>(), vec!["c-a", "c-b", "c-e"]);
        assert_eq!(collected["c-a"], "Enlarged the logo");
        assert_eq!(collected["c-b"], "Halfway");
        assert_eq!(collected["c-e"].chars().count(), NOTE_CHARS);
        let many = (0..400).map(|index| (format!("m{index}"), json!({"cloud":{"commentId":format!("c-{index}"),"buildNumber":1},"agentComment":"y".repeat(600)})))
            .collect::<Map<_, _>>();
        let bounded = notes(&Value::Object(many));
        assert!(serde_json::to_vec(&json!({"notes":bounded})).unwrap().len() < 64 * 1024);
        assert!(bounded.len() > 100);
    }

    #[test]
    fn push_returns_early_for_unchanged_source() {
        let directory = tempfile::tempdir().unwrap();
        let source = packed(directory.path(), b"same");
        let mut link = Link { server: "https://api.example.com".into(), project_id: Some(PROJECT.into()), last_build_number: Some(3),
            last_source_sha256: Some(source.sha256.clone()), ..Link::default() };
        let site = site();
        let project = Project { root: directory.path(), title: "Demo", project_type: "standard", site: &site };
        let api = Mock::new(|method, path, _, _| {
            assert_eq!((method, path), ("GET", "projects/R9ipT3mn"));
            Ok(json!({"id":PROJECT,"currentBuild":{"id":BUILD,"number":3,"state":"succeeded"},"openComments":2}))
        });
        let result = push_with(&api, &project, &mut link, &source, &BTreeMap::new(), FAST, source_archive).unwrap();
        assert_eq!(result["status"], "unchanged");
        assert_eq!(result["openComments"], 2);
        assert!(result["next"].as_str().unwrap().contains("stay open"));
        assert_eq!(api.routes(), vec!["GET projects/R9ipT3mn"]);
        assert!(api.uploads.borrow().is_empty());

        // Another machine pushed since: upload again.
        let newer = Mock::new(|method, path, _, count| Ok(match (method, path) {
            ("GET", "projects/R9ipT3mn") => json!({"currentBuild":{"number":5,"state":"succeeded"}}),
            ("POST", "projects/R9ipT3mn/builds") => json!({"build":build("processing", 6),"upload":null}),
            ("GET", _) => build(if count == 0 { "processing" } else { "succeeded" }, 6),
            _ => unreachable!("{method} {path}"),
        }));
        assert_eq!(push_with(&newer, &project, &mut link, &source, &BTreeMap::new(), FAST, source_archive).unwrap()["status"], "succeeded");
        assert_eq!(link.last_build_number, Some(6));
    }

    #[test]
    fn first_push_creates_uploads_completes_and_records_the_build() {
        let directory = tempfile::tempdir().unwrap();
        let source = packed(directory.path(), b"project bytes");
        let mut link = Link { server: "https://api.example.com".into(), ..Link::default() };
        let site = site();
        let project = Project { root: directory.path(), title: "Demo", project_type: "pro", site: &site };
        let api = Mock::new(|method, path, body, count| Ok(match (method, path) {
            ("POST", "projects") => {
                assert_eq!(body.unwrap(), &json!({"title":"Demo","projectType":"pro"}));
                json!({"id":PROJECT})
            }
            ("POST", "projects/R9ipT3mn/builds") => json!({"build":build("uploading", 1),"upload":{"method":"PUT","url":"https://uploads.example.com/x","expiresAt":9,"maxBytes":100,"headers":{}}}),
            ("POST", "projects/builds/qXD96Wq4/complete") => build("processing", 1),
            ("GET", "projects/builds/qXD96Wq4") => build(if count == 0 { "processing" } else { "succeeded" }, 1),
            _ => unreachable!("{method} {path}"),
        }));
        let notes = BTreeMap::from([("c-1".to_owned(), "Done".to_owned())]);
        let result = push_with(&api, &project, &mut link, &source, &notes, FAST, source_archive).unwrap();
        assert_eq!(result["status"], "succeeded");
        assert_eq!(result["closedComments"], 2);
        assert_eq!(result["project"]["url"], "https://cloud.example.com/projects/R9ipT3mn/");
        assert_eq!(*api.uploads.borrow(), vec![source.bytes]);
        let calls = api.calls.borrow();
        assert!(calls[0].3.is_some(), "project creation is idempotent");
        let key = calls[1].3.clone().unwrap();
        assert!(key.starts_with(&format!("{PROJECT}.{}.", source.sha256)) && key.len() <= 128);
        assert_eq!(calls[2].2.as_ref().unwrap(), &json!({"notes":{"c-1":"Done"}}));
        drop(calls);
        let saved = Link::read(directory.path()).unwrap().unwrap();
        assert_eq!((saved.project_id.as_deref(), saved.last_build_number, saved.last_source_sha256.as_deref()), (Some(PROJECT), Some(1), Some(source.sha256.as_str())));
        assert!(saved.create_key.is_none() && saved.pending_build.is_none());
    }

    #[test]
    fn failed_builds_keep_markers_report_diagnostics_and_allow_a_fresh_retry() {
        let directory = tempfile::tempdir().unwrap();
        let source = packed(directory.path(), b"pro project");
        let mut link = Link { server: "https://api.example.com".into(), project_id: Some(PROJECT.into()), last_build_number: Some(1),
            last_source_sha256: Some("0".repeat(64)), ..Link::default() };
        let site = site();
        let project = Project { root: directory.path(), title: "Demo", project_type: "pro", site: &site };
        let api = Mock::new(|method, path, _, _| Ok(match (method, path) {
            ("POST", "projects/R9ipT3mn/builds") => json!({"build":build("processing", 2),"upload":null}),
            ("GET", "projects/builds/qXD96Wq4") => {
                let mut failed = build("failed", 2);
                failed["diagnostics"] = json!([{"attempt":1,"phase":"build","code":"MISSING_EXPORT","exitCode":1,"message":"evaluateTimeRemap is not exported"}]);
                failed
            }
            _ => unreachable!("{method} {path}"),
        }));
        let result = push_with(&api, &project, &mut link, &source, &BTreeMap::new(), FAST, source_archive).unwrap();
        assert_eq!(result["status"], "failed");
        assert_eq!(result["diagnostics"][0]["code"], "MISSING_EXPORT");
        assert!(result["next"].as_str().unwrap().contains("@motionharness/sdk"));
        assert_eq!(link.last_build_number, Some(1));
        assert!(link.pending_build.is_none(), "the next push must not replay the failed build");
    }

    #[test]
    fn interrupted_builds_resume_with_the_same_key() {
        let directory = tempfile::tempdir().unwrap();
        let source = packed(directory.path(), b"slow");
        let mut link = Link { server: "https://api.example.com".into(), project_id: Some(PROJECT.into()), ..Link::default() };
        let site = site();
        let project = Project { root: directory.path(), title: "Demo", project_type: "standard", site: &site };
        let api = Mock::new(|method, path, _, _| Ok(match (method, path) {
            ("POST", "projects/R9ipT3mn/builds") => json!({"build":build("processing", 2),"upload":null}),
            ("GET", _) => build("processing", 2),
            _ => unreachable!("{method} {path}"),
        }));
        let waiting = Wait { limit: Duration::from_millis(20), interval: Duration::from_millis(5) };
        assert_eq!(push_with(&api, &project, &mut link, &source, &BTreeMap::new(), waiting, source_archive).unwrap()["status"], "processing");
        let first = link.pending_build.clone().unwrap();
        push_with(&api, &project, &mut link, &source, &BTreeMap::new(), waiting, source_archive).unwrap();
        assert_eq!(link.pending_build, Some(first.clone()));
        let keys = api.calls.borrow().iter().filter_map(|call| call.3.clone()).collect::<Vec<_>>();
        assert_eq!(keys, vec![first.key.clone(), first.key]);
    }

    #[test]
    fn errors_carry_a_next_step() {
        let error = hinted(hub::failure("project_limit", "limit", 429), &site());
        let failure = error.downcast_ref::<hub::Failure>().unwrap();
        assert!(failure.next.as_deref().unwrap().contains("https://cloud.example.com/projects/"));
        let login = hinted(hub::failure("invalid_token", "x", 401), &site());
        assert!(login.downcast_ref::<hub::Failure>().unwrap().next.as_deref().unwrap().contains("mh auth login"));
        assert!(hinted(anyhow::anyhow!("other"), &site()).downcast_ref::<hub::Failure>().is_none());
    }

    #[test]
    fn titles_follow_server_limits() {
        let root = Path::new("/work/产品发布");
        assert_eq!(title(root, &json!({"title":" Launch\n video "})), "Launch video");
        assert_eq!(title(root, &json!({})), "产品发布");
        assert_eq!(title(root, &json!({"title":"😀".repeat(100)})).encode_utf16().count(), 160);
    }
}
