use anyhow::{ensure, Context, Result};
use clap::ArgMatches;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, BufReader, Read},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use url::Url;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const MAX_RESPONSE: u64 = 4 * 1024 * 1024;
const POLL_INTERVAL: Duration = Duration::from_secs(3);
const WAIT_LIMIT: Duration = Duration::from_secs(60 * 60);
const MAX_POLL_FAILURES: u32 = 10;

#[derive(Debug)]
pub struct Failure {
    pub code: String,
    pub message: String,
    pub(crate) status: u16,
    pub next: Option<String>,
}
impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
impl std::error::Error for Failure {}
pub(crate) fn failure(code: &str, message: &str, status: u16) -> anyhow::Error {
    let next = match code {
        "login_required" | "invalid_token" => Some(
            "Run mh auth login --no-wait, give the user its verificationUriComplete link to confirm in the browser, run mh auth wait, then retry this command.".into(),
        ),
        _ => None,
    };
    Failure {
        code: code.into(),
        message: message.into(),
        status,
        next,
    }
    .into()
}
fn network() -> anyhow::Error {
    failure(
        "network_error",
        "Cannot reach MotionHarness. Check your network and retry.",
        0,
    )
}
pub(crate) fn transient(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<Failure>()
        .is_some_and(|f| f.status == 0 || f.status == 429 || f.status >= 500)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UploadGrant {
    method: String,
    url: String,
    expires_at: i64,
    max_bytes: u64,
    headers: BTreeMap<String, String>,
}

pub(crate) struct Hub {
    server: Url,
    base: Url,
    token: Option<String>,
    agent: ureq::Agent,
}
impl Hub {
    fn open(matches: &ArgMatches) -> Result<Self> {
        Self::connect(crate::auth::server(matches)?, true)
    }
    pub(crate) fn connect(server: Url, authenticated: bool) -> Result<Self> {
        let token = authenticated.then(|| crate::auth::saved_token(&server)).transpose()?;
        Ok(Self {
            base: server.join("/v1/hub/")?,
            server,
            token,
            agent: ureq::AgentBuilder::new()
                .redirects(0)
                .timeout(Duration::from_secs(30))
                .timeout_connect(Duration::from_secs(5))
                .build(),
        })
    }
    pub(crate) fn call(&self, method: &str, path: &str, body: Option<&Value>, key: Option<&str>) -> Result<Value> {
        self.call_with_studio_origin(method, path, body, key, None)
    }
    fn call_with_studio_origin(&self, method: &str, path: &str, body: Option<&Value>, key: Option<&str>, studio_origin: Option<&str>) -> Result<Value> {
        let url = self.base.join(path)?;
        let mut request = self
            .agent
            .request(method, url.as_str())
            .set("Accept", "application/json");
        if let Some(token) = &self.token { request = request.set("Authorization", &format!("Bearer {token}")); }
        if let Some(key) = key {
            request = request.set("Idempotency-Key", key);
        }
        if let Some(origin) = studio_origin {
            request = request.set("X-MH-Studio-Origin", origin);
        }
        let result = match body {
            Some(body) => request
                .set("Content-Type", "application/json")
                .send_string(&body.to_string()),
            None => request.call(),
        };
        match result {
            Ok(response) if (200..300).contains(&response.status()) => serde_json::from_reader(response.into_reader().take(MAX_RESPONSE))
                .map_err(|_| failure("invalid_response", "MotionHarness returned an invalid response.", 0)),
            Ok(_) => Err(failure("invalid_response", "Unexpected redirect from MotionHarness.", 0)),
            Err(ureq::Error::Status(status, response)) => {
                let body: Value = serde_json::from_reader(response.into_reader().take(64 * 1024))
                    .unwrap_or_default();
                let code = body["error"].as_str().unwrap_or("service_unavailable");
                let message = match code {
                    "invalid_token" | "login_required" => {
                        "The CLI credential was revoked or expired. Run mh auth login."
                    }
                    _ => body["hint"]
                        .as_str()
                        .unwrap_or("MotionHarness is temporarily unavailable. Please retry."),
                };
                Err(failure(code, message, status))
            }
            Err(ureq::Error::Transport(_)) => Err(network()),
        }
    }
    pub(crate) fn server_origin(&self) -> &str { self.server.as_str() }
    pub(crate) fn owner(&self, expected: Option<&str>, credential: Option<&str>) -> Result<String> {
        let token = self.token.as_deref().ok_or_else(|| failure("login_required", "Sign in to MotionHarness first.", 401))?;
        let (owner, current_credential) = crate::auth::token_identity(&self.server, token)?;
        ensure!(credential.is_none_or(|expected| expected == current_credential), failure("account_changed", "The displayed MotionHarness authorization changed; reload your account.", 0));
        ensure!(expected.is_none_or(|expected| expected == owner), failure("account_changed", "The active MotionHarness account changed.", 0));
        self.check_credential()?;
        Ok(owner)
    }
    pub(crate) fn check_credential(&self) -> Result<()> {
        if let Some(token) = self.token.as_deref() {
            ensure!(crate::auth::saved_token(&self.server).is_ok_and(|current| current == token), failure("account_changed", "MotionHarness authorization changed; retry under the current account.", 0));
        }
        Ok(())
    }
    pub(crate) fn get(&self, path: &str) -> Result<Value> {
        self.call("GET", path, None, None)
    }
    pub(crate) fn post(&self, path: &str) -> Result<Value> {
        self.call("POST", path, Some(&json!({})), None)
    }
}

pub(crate) fn valid_public_id(value: &str) -> bool {
    const ALPHABET: &[u8] = b"23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ";
    value.len() == 8
        && value.bytes().all(|c| ALPHABET.contains(&c))
        && value.bytes().any(|c| c.is_ascii_alphabetic())
}

pub(crate) fn submission_path(id: &str) -> Result<String> {
    ensure!(valid_public_id(id), "Invalid submission ID: use the short ID returned by MotionHarness");
    Ok(format!("submissions/{id}"))
}

pub(crate) fn source(path: &Path) -> Result<(u64, String)> {
    ensure!(
        path.extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("vmg")),
        "Input must be a .vmg file. Create one with mh pack <output.vmg>."
    );
    let file = File::open(path).with_context(|| format!("Cannot read {}", path.display()))?;
    let metadata = file.metadata()?;
    ensure!(metadata.is_file(), "Input must be a .vmg file");
    let mut reader = BufReader::new(file);
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; 256 * 1024];
    let mut bytes = 0u64;
    loop {
        let n = reader.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hasher.update(&buffer[..n]);
        bytes += n as u64;
    }
    ensure!(bytes > 0, "The .vmg file is empty");
    Ok((bytes, hasher.finalize().iter().map(|v| format!("{v:02x}")).collect()))
}

pub(crate) fn file_digest(path: &Path) -> Result<(u64, String)> {
    let file = File::open(path).with_context(|| format!("Cannot read {}", path.display()))?;
    let metadata = file.metadata()?;
    ensure!(metadata.is_file(), "Input must be a regular file");
    let mut reader = BufReader::new(file);
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; 256 * 1024];
    let mut bytes = 0u64;
    loop {
        let count = reader.read(&mut buffer)?;
        if count == 0 { break; }
        hasher.update(&buffer[..count]);
        bytes += count as u64;
    }
    ensure!(bytes > 0, "The upload archive is empty");
    Ok((bytes, hasher.finalize().iter().map(|v| format!("{v:02x}")).collect()))
}

fn archive_path(path: &Path) -> Result<String> {
    let value = path.to_str().context("Artifact paths must be UTF-8")?.replace('\\', "/");
    ensure!(
        !value.is_empty()
            && value != "."
            && value != ".."
            && !value.starts_with('/')
            && value.split('/').all(|part| !part.is_empty() && part != "." && part != ".."),
        "Artifact paths must be relative portable paths"
    );
    Ok(value)
}

fn valid_platform_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("platform/") else { return false; };
    let Some((digest, file)) = rest.split_once('/') else { return false; };
    digest.len() == 64
        && digest.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        && !file.is_empty()
        && !file.contains('/')
}

fn add_artifact_file(writer: &mut ZipWriter<&mut File>, path: &Path, name: &str) -> Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    ensure!(metadata.is_file() && !metadata.file_type().is_symlink(), "Artifacts must contain regular files");
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .last_modified_time(zip::DateTime::default())
        .unix_permissions(0o644);
    writer.start_file(name, options)?;
    let mut file = File::open(path)?;
    io::copy(&mut file, writer)?;
    Ok(())
}

pub(crate) fn apply_cover_to_runtime(artifacts: &Path, cover_path: &Path) -> Result<()> {
    let manifest_path = artifacts.join("manifest.json");
    let target_cover = artifacts.join("cover.png");
    ensure!(manifest_path.is_file(), "Artifacts must contain manifest.json");
    ensure!(cover_path.is_file(), "Cover image does not exist: {}", cover_path.display());
    let staged = tempfile::NamedTempFile::new_in(artifacts)?;
    fs::copy(cover_path, staged.path())?;
    staged.as_file().sync_all()?;
    staged.persist(&target_cover).map_err(|error| error.error)?;
    let (bytes, sha256) = file_digest(&target_cover)?;
    let mut manifest: Value = serde_json::from_slice(&fs::read(&manifest_path)?)?;
    let files = manifest
        .get_mut("files")
        .and_then(Value::as_array_mut)
        .context("Runtime manifest is missing files array")?;
    let entry = json!({
        "path": "cover.png",
        "bytes": bytes,
        "mime": "image/png",
        "sha256": sha256,
    });
    if let Some(existing) = files.iter_mut().find(|item| item["path"] == "cover.png") {
        *existing = entry;
    } else {
        files.push(entry);
        files.sort_by(|a, b| a["path"].as_str().cmp(&b["path"].as_str()));
    }
    crate::host::files::atomic_json(&manifest_path, &manifest)?;
    Ok(())
}

pub(crate) fn package_local(
    source_path: &Path,
    artifacts: &Path,
    include_preview_video: bool,
) -> Result<tempfile::NamedTempFile> {
    let metadata = fs::metadata(artifacts).with_context(|| format!("Cannot read {}", artifacts.display()))?;
    ensure!(metadata.is_dir(), "--artifacts must be a directory");
    let manifest = artifacts.join("manifest.json");
    let cover = artifacts.join("cover.png");
    let preview_video = artifacts.join(crate::hub_preview_video::PREVIEW_VIDEO_FILE);
    let files = artifacts.join("files");
    ensure!(manifest.is_file() && cover.is_file() && files.is_dir(), "Artifacts must contain manifest.json, cover.png and files/");
    if include_preview_video {
        ensure!(
            preview_video.is_file(),
            failure(
                "preview_video_failed",
                "Card hover preview video (preview.mp4) is missing from the local build artifacts.",
                0
            )
        );
    }
    let mut entries = Vec::new();
    fn collect_directory(root: &Path, directory: &Path, out: &mut Vec<(String, PathBuf)>) -> Result<()> {
        for entry in fs::read_dir(directory)? {
            let entry = entry?;
            let path = entry.path();
            let file_type = entry.file_type()?;
            ensure!(!file_type.is_symlink(), "Artifacts must not contain symbolic links");
            let name = archive_path(path.strip_prefix(root)?)?;
            if file_type.is_dir() {
                collect_directory(root, &path, out)?;
            } else {
                ensure!(
                    name != "cover.png"
                        && name != "manifest.json"
                        && name != crate::hub_preview_video::PREVIEW_VIDEO_FILE
                        && (!name.starts_with("platform/") || valid_platform_path(&name)),
                    "Artifacts contain reserved or invalid path: {name}"
                );
                out.push((name, path));
            }
        }
        Ok(())
    }
    collect_directory(&files, &files, &mut entries)?;
    entries.sort_by(|a, b| a.0.cmp(&b.0));

    let mut archive = tempfile::NamedTempFile::new()?;
    {
        let file = archive.as_file_mut();
        let mut writer = ZipWriter::new(file);
        add_artifact_file(&mut writer, source_path, "source.vmg")?;
        add_artifact_file(&mut writer, &manifest, "runtime/manifest.json")?;
        add_artifact_file(&mut writer, &cover, "runtime/cover.png")?;
        if include_preview_video {
            add_artifact_file(&mut writer, &preview_video, "runtime/preview.mp4")?;
        }
        for (name, path) in &entries {
            add_artifact_file(&mut writer, path, &format!("runtime/files/{name}"))?;
        }
        writer.finish()?;
    }
    archive.as_file_mut().sync_all()?;
    Ok(archive)
}

fn upload_url(value: &str) -> Result<Url> {
    let url = Url::parse(value).map_err(|_| failure("invalid_response", "MotionHarness returned an invalid upload address.", 0))?;
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    ensure!(
        url.username().is_empty()
            && url.password().is_none()
            && (url.scheme() == "https" || (url.scheme() == "http" && loopback)),
        failure("invalid_response", "MotionHarness returned an invalid upload address.", 0)
    );
    Ok(url)
}

pub(crate) fn upload(path: &Path, bytes: u64, grant: &UploadGrant) -> Result<()> {
    ensure!(
        grant.method == "PUT",
        failure("invalid_response", "MotionHarness returned an unsupported upload method.", 0)
    );
    ensure!(
        bytes <= grant.max_bytes,
        failure("upload_too_large", "Choose a local template archive within the upload limit.", 413)
    );
    let url = upload_url(&grant.url)?;
    let file = File::open(path)?;
    ensure!(
        file.metadata()?.len() == bytes,
        "The .vmg file changed during submission. Run the command again."
    );
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(Duration::from_secs(15 * 60))
        .timeout_connect(Duration::from_secs(10))
        .build();
    let mut request = agent.request("PUT", url.as_str());
    for (name, value) in &grant.headers {
        request = request.set(name, value);
    }
    if !grant.headers.keys().any(|name| name.eq_ignore_ascii_case("content-length")) {
        request = request.set("Content-Length", &bytes.to_string());
    }
    match request.send(file.take(bytes)) {
        Ok(_) => Ok(()),
        Err(ureq::Error::Status(status, _)) => Err(failure(
            "upload_failed",
            "The object store rejected the upload. Run the command again.",
            status,
        )),
        Err(ureq::Error::Transport(_)) => Err(network()),
    }
}

fn terminal(state: &str) -> bool {
    !matches!(state, "uploading" | "processing")
}
fn next_step(item: &Value) -> String {
    let id = item["id"].as_str().unwrap_or_default();
    match item["state"].as_str().unwrap_or_default() {
        "uploading" | "processing" => format!("The build continues on the server. Check it with mh hub status {id}."),
        "pending_review" => format!("Build passed and is waiting for human review. Check it with mh hub status {id}."),
        "published" => "Published to the template community.".into(),
        "rejected" => "The reviewer rejected this version. Fix the issue and submit a new version with --template.".into(),
        "failed" if item["job"]["retryable"] == true => format!(
            "The build hit a temporary failure. Retry the same input with mh hub retry {id}."
        ),
        "failed" => "The build failed. Read diagnostics, fix the project, pack it again and submit a new version.".into(),
        "cancelled" => "This submission was cancelled.".into(),
        _ => format!("Check it with mh hub status {id}."),
    }
}
fn report(hub: &Hub, item: Value) -> Result<()> {
    let mut result = json!({"status": item["state"], "submission": item, "next": next_step(&item)});
    if item["state"] == "failed" {
        let path = submission_path(item["id"].as_str().unwrap_or_default())?;
        if let Ok(diagnostics) = hub.get(&format!("{path}/diagnostics")) {
            result["diagnostics"] = diagnostics["items"].clone();
        }
    }
    crate::cli::output(&result)
}

fn wait(hub: &Hub, mut item: Value) -> Result<()> {
    let path = submission_path(item["id"].as_str().unwrap_or_default())?;
    let deadline = Instant::now() + WAIT_LIMIT;
    let mut last = Value::Null;
    let mut failures = 0;
    loop {
        let progress = json!({"status": item["state"], "phase": item["job"]["phase"], "attempt": item["job"]["attempt"]});
        if progress != last {
            eprintln!("{progress}");
            last = progress;
        }
        if terminal(item["state"].as_str().unwrap_or_default()) || Instant::now() >= deadline {
            return report(hub, item);
        }
        std::thread::sleep(POLL_INTERVAL);
        match hub.get(&path) {
            Ok(next) => {
                item = next;
                failures = 0;
            }
            Err(error) if transient(&error) && failures < MAX_POLL_FAILURES => {
                failures += 1;
                std::thread::sleep(POLL_INTERVAL * failures);
            }
            Err(error) => return Err(error),
        }
    }
}

fn text(matches: &ArgMatches, name: &str) -> String {
    matches
        .get_one::<String>(name)
        .map(|v| v.trim().to_owned())
        .unwrap_or_default()
}

pub(crate) fn submission_license(value: Option<&str>) -> &str {
    let license = value.unwrap_or_default().trim();
    if license.is_empty() { "MIT" } else { license }
}

fn submit(hub: &Hub, matches: &ArgMatches) -> Result<()> {
    let source_path = Path::new(matches.get_one::<String>("input").unwrap());
    let (source_bytes, source_sha256) = source(source_path)?;
    let local_archive = matches
        .get_one::<String>("artifacts")
        .map(|path| -> Result<tempfile::NamedTempFile> {
            let dir = Path::new(path);
            crate::hub_preview_video::ensure_preview_video(dir)?;
            package_local(source_path, dir, true)
        })
        .transpose()?;
    let upload_path = local_archive
        .as_ref()
        .map(tempfile::NamedTempFile::path)
        .unwrap_or(source_path);
    let (upload_bytes, upload_sha256) = file_digest(upload_path)?;
    let build_mode = if local_archive.is_some() { "local" } else { "cloud" };
    let request = json!({
        "templateId": matches.get_one::<String>("template"),
        "title": text(matches, "title"),
        "description": text(matches, "description"),
        "license": submission_license(matches.get_one::<String>("license").map(String::as_str)),
        "attribution": text(matches, "attribution"),
        "purpose": matches.get_one::<String>("purpose").map(|purpose| purpose.trim()).filter(|purpose| !purpose.is_empty()),
        "styles": matches.get_one::<String>("styles").map(|styles| styles.split(',').map(str::trim).filter(|style| !style.is_empty()).collect::<Vec<_>>()).filter(|styles| !styles.is_empty()),
        "buildMode": build_mode,
        "sourceBytes": source_bytes,
        "sourceSha256": source_sha256,
        "uploadBytes": upload_bytes,
        "uploadSha256": upload_sha256,
    });
    let owner = hub.owner(None,None)?;
    let key = request_key(hub, &owner, &request, matches.get_flag("new-attempt"))?;
    let accepted = submit_package(hub, upload_path, &request, &key)?;
    if matches.get_flag("no-wait") {
        return report(hub, accepted);
    }
    wait(hub, accepted)
}

fn request_key(hub: &Hub, owner: &str, request: &Value, new_attempt: bool) -> Result<String> {
    let directory = crate::platform::settings_directory()?.join("hub-requests");
    crate::platform::private_directory(&directory)?;
    let lock = crate::platform::lock_file_in_private_directory(&directory.join("requests.lock"))?;
    fs2::FileExt::lock_exclusive(&lock)?;
    let identity = crate::host::files::hash(&serde_json::to_vec(&json!([hub.server.as_str(), request]))?);
    let path = directory.join(format!("{identity}.json"));
    if new_attempt {
        let key = uuid::Uuid::new_v4().to_string();
        crate::host::files::atomic_json(&path, &json!({"key":key,"owner":owner}))?;
        return Ok(key);
    }
    match fs::read(&path) {
        Ok(bytes) => {
            let value: Value = serde_json::from_slice(&bytes)?;
            ensure!(value["owner"] == owner, "This submission attempt is bound to a different account");
            Ok(value["key"].as_str().context("Missing submission request key")?.into())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let key = uuid::Uuid::new_v4().to_string();
            crate::host::files::atomic_json(&path, &json!({"key":key,"owner":owner}))?;
            Ok(key)
        }
        Err(error) => Err(error.into()),
    }
}

pub(crate) fn submit_package(hub: &Hub, path: &Path, request: &Value, key: &str) -> Result<Value> {
    let bytes = request["uploadBytes"].as_u64().or_else(|| request["sourceBytes"].as_u64()).context("Missing upload size")?;
    let expected = request["uploadSha256"].as_str().or_else(|| request["sourceSha256"].as_str()).context("Missing upload hash")?;
    let actual = file_digest(path)?;
    ensure!(actual.0 == bytes && expected == actual.1, "The local upload archive changed");
    hub.check_credential()?;
    let created = hub.call("POST", "submissions", Some(request), Some(key)).map_err(|error| {
        match error.downcast_ref::<Failure>() {
            Some(rejected) if rejected.code == "not_found" && request["templateId"].is_string() => failure(
                "template_not_found",
                "The selected template no longer exists or belongs to another account. Choose another target.",
                rejected.status,
            ),
            _ => error,
        }
    })?;
    let base = submission_path(created["id"].as_str().unwrap_or_default())?;
    let current = hub.get(&base)?;
    if current["state"] != "uploading" { hub.check_credential()?; return Ok(current); }
    eprintln!("{}", json!({"status": "uploading", "submissionId": created["id"], "bytes": bytes}));
    let grant: UploadGrant = serde_json::from_value(hub.post(&format!("{base}/upload"))?)
        .map_err(|_| failure("invalid_response", "MotionHarness returned an invalid upload grant.", 0))?;
    ensure!(
        grant.expires_at
            > std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs() as i64,
        failure("upload_expired", "The upload grant expired. Run the command again.", 0)
    );
    upload(path, bytes, &grant)?;
    hub.check_credential()?;
    let accepted = hub.post(&format!("{base}/complete"))?;
    hub.check_credential()?;
    Ok(accepted)
}

pub(crate) fn upload_limit(server: Option<String>) -> Option<u64> {
    let base=crate::auth::configured_server(server).ok()?;
    let mut hub=Hub::connect(base,false).ok()?;
    hub.agent=ureq::AgentBuilder::new().redirects(0).timeout(Duration::from_secs(3)).build();
    hub.get("capabilities").ok()?["maxUploadBytes"].as_u64().filter(|bytes|*bytes>0)
}

fn resolve_site(runtime: Option<&str>, default: &str, api_server: Option<&Url>) -> Result<Option<Url>> {
    let explicit = match runtime {
        Some(value) => value.trim(),
        None => default.trim(),
    };
    if !explicit.is_empty() {
        let url = upload_url(explicit)?;
        ensure!(url.path() == "/" && url.query().is_none() && url.fragment().is_none(), "Template site must be an origin");
        return Ok(Some(url));
    }
    if runtime.is_some() {
        return Ok(None);
    }
    if let Some(api) = api_server {
        if let Some(host) = api.host_str().and_then(|value| value.strip_prefix("api.")).filter(|value| value.contains('.')) {
            let mut derived = api.clone();
            derived.set_host(Some(host))?;
            derived.set_path("/");
            derived.set_query(None);
            derived.set_fragment(None);
            return Ok(Some(derived));
        }
    }
    Ok(None)
}

pub(crate) fn configured_site() -> Result<Option<Url>> {
    let runtime = std::env::var("MH_HUB_SITE_URL").ok();
    let api = crate::auth::configured_server(None).ok();
    resolve_site(runtime.as_deref(), crate::build_info::get().hub_default_site_url, api.as_ref())
}

pub(crate) fn site() -> Result<Url> {
    configured_site()?.context("No Motion Hub site URL is configured. Set MH_HUB_SITE_URL or MH_API_BASE_URL.")
}

pub(crate) fn template_path(template: &str, version: Option<&str>) -> Result<String> {
    let selector = |value: &str| valid_public_id(value)
        || !value.is_empty() && value.len() <= 9 && !value.starts_with('0') && value.bytes().all(|b| b.is_ascii_digit());
    ensure!(valid_public_id(template) && version.is_none_or(selector), "Use a short template ID and a version number or short version ID");
    Ok(match version {
        Some(version) => format!("templates/{template}/versions/{version}"),
        None => format!("templates/{template}"),
    })
}

fn fixed_path(link: &str, website: &Url) -> Result<String> {
    let url = Url::parse(link).context("Use a fixed-version template link from MotionHarness")?;
    ensure!(url.origin() == website.origin() && url.username().is_empty() && url.password().is_none() && url.fragment().is_none(), "Use a fixed-version link from the configured MotionHarness website");
    let parts: Vec<_> = url.path().trim_end_matches('/').split('/').collect();
    ensure!(parts.len() == 4 && parts[1..3] == ["templates", "t"], "Unknown template link");
    let mut query = url.query_pairs();
    let (key, version) = query.next().context("Template link must include a fixed version")?;
    ensure!(key == "version" && query.next().is_none(), "Template link must identify one fixed version");
    template_path(parts[3], Some(&version))
}

pub(crate) fn fixed_template(link: &str) -> Result<(String,String)> {
    let path = fixed_path(link,&site()?)?;
    let parts:Vec<_>=path.split('/').collect();
    Ok((parts[1].into(),parts[3].into()))
}

pub(crate) fn grant(hub: &Hub, link: &str) -> Result<Value> {
    let route = fixed_path(link, &site()?)?;
    let grant = hub.post(&format!("{route}/download"))?;
    hub.check_credential()?;
    Ok(grant)
}

pub(crate) fn import_files(hub: &Hub, link: &str, destination: &Path) -> Result<Value> {
    let path = fixed_path(link, &site()?)?;
    let parent = destination.parent().context("Choose a new directory with an existing parent")?.canonicalize()?;
    let name = destination.file_name().context("Choose a project directory name")?;
    let directory = parent.join(name);
    ensure!(!directory.exists(), "Choose a new directory; the existing project will not be overwritten");
    let grant = grant(hub, link)?;
    let url = upload_url(grant["url"].as_str().context("Download address missing")?)?;
    let bytes = grant["sourceBytes"].as_u64().filter(|n| *n > 0 && *n <= u64::from(u32::MAX)).context("Invalid template download size")?;
    let sha = grant["sourceSha256"].as_str().filter(|s| s.len()==64 && s.bytes().all(|b| b.is_ascii_hexdigit())).context("Invalid template checksum")?;
    let mut temp = tempfile::Builder::new().prefix(".mh-template-").suffix(".vmg").tempfile_in(&parent)?;
    let response = ureq::AgentBuilder::new().redirects(0).timeout(Duration::from_secs(900)).timeout_connect(Duration::from_secs(10)).build().get(url.as_str()).call().context("Download template package")?;
    ensure!(response.status() == 200, "Template download did not return the source package");
    let count = std::io::copy(&mut response.into_reader().take(bytes + 1), &mut temp)?;
    ensure!(count == bytes && source(temp.path())?.1 == sha, "Template download failed its size/checksum verification");
    let token=hub.token.as_deref().context("Sign in to MotionHarness before importing")?;
    let fields: Vec<_> = path.split('/').collect();
    let mut receipt=crate::host::archive::open_guarded(temp.path(),&directory,|staging,commit|{
        let config_path = if staging.join("mh.json").is_file() { staging.join("mh.json") } else { staging.join("vmg.json") };
        let mut config = crate::host::files::json(&config_path)?;
        config.as_object_mut().context("Invalid mh.json")?.insert("template".into(), json!({"templateId":fields[1],"versionId":fields[3],"link":link,"sha256":sha}));
        crate::host::domain::project::validate(&config)?;
        crate::host::files::atomic_json(&config_path, &config)?;
        crate::auth::while_token_current(&hub.server,token,commit)
    })?;
    receipt["template"] = json!({"link":link,"templateId":fields[1],"versionId":fields[3]});
    Ok(receipt)
}

fn review_read_ids(account: &str, server: &str, mark: Option<&str>) -> Result<Vec<String>> {
    let root = crate::platform::settings_directory()?.join("studio-review-receipts");
    crate::host::files::private_directory(&root)?;
    let key = crate::host::files::hash(&serde_json::to_vec(&[server, account])?);
    let path = root.join(format!("{key}.json"));
    let lock = crate::platform::lock_file_in_private_directory(&root.join(format!("{key}.lock")))?;
    fs2::FileExt::lock_exclusive(&lock)?;
    let mut ids: Vec<String> = match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes)?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(error) => return Err(error.into()),
    };
    let stale = ids.iter().any(|id| !valid_public_id(id));
    ids.retain(|id| valid_public_id(id));
    if let Some(id) = mark {
        ensure!(valid_public_id(id), "Invalid review ID: use the short submission ID");
        ids.retain(|value| value != id);
        ids.push(id.to_owned());
        if ids.len() > 512 {
            ids.drain(..ids.len() - 512);
        }
    }
    if stale || mark.is_some() {
        crate::host::files::atomic_json(&path, &serde_json::to_value(&ids)?)?;
    }
    Ok(ids)
}

pub(crate) fn studio(action: &str, input: &Value, studio_origin: &str) -> Result<Value> {
    if let Some(action) = action.strip_prefix("account/") { return crate::auth::studio_account(action); }
    let server = crate::auth::configured_server(None)?;
    let authenticated = !matches!(action, "hub/catalog" | "hub/home" | "hub/template" | "hub/template-version");
    let hub = Hub::connect(server, authenticated)?;
    let account = if authenticated {
        let credential=input["credentialId"].as_str().context("Refresh your MotionHarness authorization before continuing")?;
        let account=input["accountId"].as_str().context("Sign in to MotionHarness first")?;
        Some(hub.owner(Some(account),Some(credential))?)
    } else {
        None
    };
    let string = |key: &str| input[key].as_str().with_context(|| format!("Missing {key}"));
    let result = match action {
        "hub/catalog" => {
            let mut query = url::form_urlencoded::Serializer::new(String::new());
            for (key,field) in [("q","query"),("projectType","projectType"),("purpose","purpose"),("styles","styles"),("sort","sort"),("featured","featured"),("cursor","cursor"),("limit","limit")] {
                if let Some(value) = input[field].as_str().filter(|s| !s.is_empty()) { query.append_pair(key, value); }
            }
            hub.get(&format!("templates?{}", query.finish()))?
        }
        "hub/home" => hub.get("home")?,
        "hub/template" => hub.get(&template_path(string("templateId")?,None)?)?,
        "hub/template-version" => hub.get(&template_path(string("templateId")?,Some(string("versionId")?))?)?,
        "hub/me" => hub.get("me")?,
        "hub/submissions" => {
            let mut result = hub.get("submissions")?;
            if input["includeReviewReceipts"] == "true" {
                let account = account.as_deref().context("Sign in to MotionHarness first")?;
                let server = hub.server_origin();
                result["readReviewIds"] = json!(review_read_ids(account, &server, None)?);
                result["localDrafts"] = json!(crate::publish::submitted_drafts(account, &server)?);
            }
            result
        }
        "hub/submission-cancel" => {
            let path = format!("{}/cancel", submission_path(string("id")?)?);
            hub.call("POST", &path, Some(&json!({})), input["idempotencyKey"].as_str())?
        }
        "hub/submission-retry" => {
            let path = format!("{}/retry", submission_path(string("id")?)?);
            hub.call("POST", &path, Some(&json!({})), input["idempotencyKey"].as_str())?
        }
        "hub/template-withdraw" => {
            let path = format!("{}/withdraw", template_path(string("templateId")?, None)?);
            hub.call("POST", &path, Some(&json!({})), input["idempotencyKey"].as_str())?
        }
        "hub/template-republish" => {
            let path = format!("{}/republish", template_path(string("templateId")?, None)?);
            hub.call("POST", &path, Some(&json!({})), input["idempotencyKey"].as_str())?
        }
        "hub/template-delete" => {
            let path = format!("{}/delete", template_path(string("templateId")?, None)?);
            hub.call("POST", &path, Some(&json!({})), input["idempotencyKey"].as_str())?
        }
        "hub/submission-delete" => {
            let path = format!("{}/delete", submission_path(string("id")?)?);
            hub.call("POST", &path, Some(&json!({})), input["idempotencyKey"].as_str())?
        }
        "hub/review-read" => {
            let account = account.as_deref().context("Sign in to MotionHarness first")?;
            let ids = review_read_ids(account, &hub.server_origin(), Some(string("id")?))?;
            json!({"readReviewIds":ids})
        }
        "hub/favorites" => hub.get("favorites")?,
        "hub/favorite" => hub.call("POST", &format!("{}/favorite", template_path(string("templateId")?, None)?), Some(&json!({"saved":input["saved"].as_bool().context("Missing saved state")?})), None)?,
        "hub/download" => grant(&hub, string("link")?)?,
        "hub/import" => {
            let directory = Path::new(string("directory")?);
            ensure!(directory.is_absolute(), "Choose an absolute path to a new project directory");
            import_files(&hub, string("link")?, directory)?
        }
        "hub/preview" => {
            let path = template_path(string("templateId")?, Some(string("versionId")?))?;
            let result = hub.call_with_studio_origin("GET", &format!("{path}/runtime"), None, None, Some(studio_origin))?;
            let entry = upload_url(result["entryUrl"].as_str().context("Preview entry address missing")?)?;
            ensure!(entry.origin() != hub.server.origin() && entry.origin() != site()?.origin(), "Preview must run on its isolated origin");
            result
        }
        _ => anyhow::bail!("Unknown template community action"),
    };
    if action != "hub/import" { hub.check_credential()?; }
    Ok(result)
}

fn hub_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("html") => "text/html",
        Some("js" | "mjs") => "text/javascript",
        Some("css") => "text/css",
        Some("json" | "map") => "application/json",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("svg") => "image/svg+xml",
        Some("webp") => "image/webp",
        Some("avif") => "image/avif",
        Some("gif") => "image/gif",
        Some("ico") => "image/x-icon",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("otf") => "font/otf",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mp3") => "audio/mpeg",
        Some("m4a") => "audio/mp4",
        Some("wav") => "audio/wav",
        Some("aac") => "audio/aac",
        Some("ogg") => "audio/ogg",
        Some("wasm") => "application/wasm",
        Some("txt") => "text/plain",
        Some("csv") => "text/csv",
        Some("glb") => "model/gltf-binary",
        Some("gltf") => "model/gltf+json",
        _ => "application/octet-stream",
    }
}

fn hub_html_document(styles: &[String], script: &str, body: &str, extra_css: &str) -> String {
    let links: String = styles
        .iter()
        .map(|path| format!(r#"<link rel="stylesheet" href="{path}">"#))
        .collect();
    format!(
        r#"<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">{links}<style>html,body{{margin:0;padding:0}}body{{overflow:hidden}}{extra_css}</style></head><body>{body}<script type="module" src="{script}"></script></body></html>"#
    )
}

fn hub_page_html(styles: &[String]) -> String {
    hub_html_document(styles, "frame.js", r#"<div id="root"></div>"#, "")
}

fn write_pro_hub_pages(
    runtime_root: &Path,
    compiled_root: &Path,
    styles: &[String],
) -> Result<()> {
    let hub_prebuilt = runtime_root.join("prebuilt").join("hub");
    let ui_css = hub_prebuilt.join("ui.css");
    let studio_css = hub_prebuilt.join("studio.css");
    ensure!(ui_css.is_file(), "Missing prebuilt Hub UI stylesheet");
    ensure!(studio_css.is_file(), "Missing prebuilt Hub Studio stylesheet");
    let studio_dir = compiled_root.join("studio");
    fs::create_dir_all(&studio_dir)?;
    fs::copy(&ui_css, studio_dir.join("ui.css"))?;
    fs::copy(&studio_css, studio_dir.join("studio.css"))?;

    let parent_styles: Vec<String> = styles
        .iter()
        .map(|path| if path.starts_with('/') { path.clone() } else { format!("../{path}") })
        .collect();
    let mut experience_styles = styles.to_vec();
    experience_styles.push("studio/ui.css".to_owned());
    experience_styles.push("studio/studio.css".to_owned());
    let mut control_styles = parent_styles.clone();
    control_styles.push("ui.css".to_owned());
    control_styles.push("studio.css".to_owned());

    fs::write(
        compiled_root.join("frame.html"),
        hub_html_document(
            styles,
            "frame.js",
            r#"<div id="root"></div>"#,
            "#root{width:100%;height:100%}",
        ),
    )?;
    fs::write(
        compiled_root.join("experience.html"),
        hub_html_document(
            &experience_styles,
            "experience.js",
            r#"<main><div id="scene-wrap"><iframe id="scene" title="Composition" sandbox="allow-scripts" allow="autoplay"></iframe></div><aside id="controls"></aside></main>"#,
            "body{font:14px system-ui}main{display:grid;grid-template-columns:minmax(0,1fr)320px;align-items:start}#scene-wrap{overflow:hidden;position:relative}#scene{border:0;display:block;transform-origin:top left}#controls{padding:16px;box-sizing:border-box;max-height:900px;overflow:auto}[data-mh-pro-link]{display:none!important}@media(max-width:700px){main{grid-template-columns:1fr}#controls{max-height:none}}",
        ),
    )?;
    fs::write(
        studio_dir.join("runtime.html"),
        hub_html_document(
            &parent_styles,
            "../studio-runtime.js",
            r#"<div id="root"></div>"#,
            "#root{width:100%;height:100%}body{user-select:none;-webkit-user-select:none}",
        ),
    )?;
    fs::write(
        studio_dir.join("control.html"),
        hub_html_document(
            &control_styles,
            "../studio-control.js",
            r#"<div id="control"></div><div id="portal"></div>"#,
            "html,body{background:transparent!important;color-scheme:normal}body{font:13px system-ui}",
        ),
    )?;
    Ok(())
}

fn collect_hub_inventory(
    root: &Path,
    directory: &Path,
    mime_overrides: &BTreeMap<String, String>,
    entries: &mut Vec<Value>,
) -> Result<()> {
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let path = entry.path();
        if entry.file_type()?.is_dir() {
            collect_hub_inventory(root, &path, mime_overrides, entries)?;
        } else if entry.file_type()?.is_file() {
            let rel = path
                .strip_prefix(root)?
                .to_string_lossy()
                .replace('\\', "/");
            let bytes = fs::read(&path)?;
            let mime = mime_overrides
                .get(&rel)
                .map(String::as_str)
                .unwrap_or_else(|| hub_mime(&path));
            let digest = format!("{:x}", Sha256::digest(&bytes));
            entries.push(json!({
                "path": rel,
                "bytes": bytes.len(),
                "mime": mime,
                "sha256": digest,
            }));
        }
    }
    Ok(())
}

async fn discover_hub_pro_schema(
    compiled_root: &Path,
    scratch: &Path,
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<Value> {
    use axum::{
        extract::Path as AxumPath,
        http::{header, StatusCode},
        response::IntoResponse,
        routing::get,
        Router,
    };
    let root = std::sync::Arc::new(fs::canonicalize(compiled_root)?);
    let root_for_files = root.clone();
    let app = Router::new()
        .route(
            "/",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/html")],
                    "<!doctype html><html><head><meta charset=\"utf-8\"></head><body></body></html>",
                )
            }),
        )
        .route(
            "/{*path}",
            get(move |AxumPath(path): AxumPath<String>| {
                let root = root_for_files.clone();
                async move {
                    if crate::host::workspace::relative_path(&path).is_err() {
                        return StatusCode::BAD_REQUEST.into_response();
                    }
                    let Ok(target) = fs::canonicalize(root.join(&path)) else {
                        return StatusCode::NOT_FOUND.into_response();
                    };
                    if !target.starts_with(root.as_ref()) {
                        return StatusCode::FORBIDDEN.into_response();
                    }
                    let Ok(bytes) = tokio::fs::read(&target).await else {
                        return StatusCode::NOT_FOUND.into_response();
                    };
                    (
                        [
                            (header::CONTENT_TYPE, hub_mime(&target)),
                            (header::CACHE_CONTROL, "no-store"),
                        ],
                        bytes,
                    )
                        .into_response()
                }
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let shutdown = tokio_util::sync::CancellationToken::new();
    let server_shutdown = shutdown.clone();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async move { server_shutdown.cancelled().await })
            .await;
    });
    let chrome = crate::host::browser::Chrome::launch(scratch, cancel).await?;
    let result = async {
        let page = chrome.new_render_window().await?;
        let discovered = async {
            page.goto(format!("http://127.0.0.1:{port}/")).await?;
            crate::host::browser::evaluate(
                &page,
                "(async () => (await import('/discovery.js')).schema)()".into(),
                cancel,
                Duration::from_secs(30),
            )
            .await
        }
        .await;
        let _ = page.close().await;
        discovered
    }
    .await;
    let _ = chrome.close().await;
    shutdown.cancel();
    let _ = server.await;
    result
}

pub(crate) fn build_runtime(source: &Path, output: &Path, toolchain_digest: Option<&str>) -> Result<Value> {
    ensure!(source.is_file(), "The Hub build input must be a packed .vmg file");
    ensure!(source.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("vmg")), "The Hub build input must end with .vmg");
    let source = fs::canonicalize(source)?;
    let output = if output.is_absolute() { output.to_owned() } else { std::env::current_dir()?.join(output) };
    let location = crate::runtime_resources::locate(Instant::now() + Duration::from_secs(120))?;
    let _ = crate::host::build::prebuilt_manifest(&location.root)?;
    let source_bytes = fs::read(&source)?;
    let source_sha256 = format!("{:x}", Sha256::digest(&source_bytes));
    let work_temp = tempfile::Builder::new().prefix("mh-hub-build-").tempdir()?;
    let project_root = work_temp.path().join("project");
    let originals_dir = work_temp.path().join("archive-originals");
    let compiled_root = work_temp.path().join("compiled");
    let browser_scratch = work_temp.path().join("chrome");
    fs::create_dir_all(&project_root)?;
    fs::create_dir_all(&originals_dir)?;
    fs::create_dir_all(&browser_scratch)?;

    let mut source_file = File::open(&source)?;
    let mut archived_originals = Vec::new();
    let package = crate::host::archive::inspect_with(&mut source_file, &mut |name, contents| {
        if let Some(rel) = name.strip_prefix("work/") {
            let target = project_root.join(rel);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut out = File::create(&target)?;
            io::copy(contents, &mut out)?;
        } else if let Some(hash) = name.strip_prefix("originals/") {
            ensure!(
                hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
                "Invalid original identity"
            );
            let target = originals_dir.join(hash);
            let mut out = File::create(&target)?;
            io::copy(contents, &mut out)?;
            archived_originals.push(hash.to_owned());
        }
        Ok(())
    })?;
    for (name, bytes) in &package.files {
        if let Some(rel) = name.strip_prefix("work/") {
            let target = project_root.join(rel);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::write(&target, bytes)?;
        }
    }
    let project_type = package.manifest["projectType"]
        .as_str()
        .context("Missing projectType in archive manifest")?
        .to_owned();
    let config_path = if project_root.join("mh.json").is_file() {
        project_root.join("mh.json")
    } else if project_root.join("vmg.json").is_file() {
        project_root.join("vmg.json")
    } else {
        anyhow::bail!("The project package is missing mh.json")
    };
    let config = crate::host::files::json(&config_path)?;
    crate::host::domain::project::validate(&config)?;

    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    let cancel = tokio_util::sync::CancellationToken::new();
    let (built, runtime_fields) = runtime.block_on(async {
        let snapshot = crate::host::workspace::Snapshot::read(&project_root)?;
        if project_type == "pro" || crate::host::workspace::needs_dependencies(&snapshot)? {
            crate::host::workspace::prepare_dependencies(&project_root, &snapshot, &cancel).await?;
        }
        let built = crate::host::build::compile_hub_scene(
            &location.root,
            &project_type,
            &project_root,
            &compiled_root,
            &cancel,
        )
        .await?;
        let fields = match project_type.as_str() {
            "standard" => {
                fs::create_dir_all(compiled_root.join("studio"))?;
                let studio_links: String = built["styles"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .map(|path| format!(r#"<link rel="stylesheet" href="../{path}">"#))
                    .collect();
                fs::write(
                    compiled_root.join("studio").join("runtime.html"),
                    format!(
                        r#"<!doctype html><html><head><meta charset="utf-8">{studio_links}<style>html,body{{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent}}</style></head><body><div id="root"></div><script type="module" src="runtime.js"></script></body></html>"#
                    ),
                )?;
                json!({
                    "projectType": project_type,
                    "config": config,
                    "settings": {
                        "width": config["width"],
                        "height": config["height"],
                        "duration": config["duration"],
                        "fps": config["fps"],
                    },
                })
            }
            "pro" => {
                let schema = discover_hub_pro_schema(&compiled_root, &browser_scratch, &cancel).await?;
                let doc_path = project_root.join("document.json");
                let document = if doc_path.is_file() {
                    crate::host::files::json(&doc_path)?
                } else {
                    crate::host::domain::document::create(&schema, &json!({}))?
                };
                json!({
                    "projectType": project_type,
                    "schema": schema,
                    "document": document,
                    "settings": {
                        "width": document["settings"]["width"],
                        "height": document["settings"]["height"],
                        "duration": document["settings"]["duration"],
                        "fps": document["settings"]["fps"],
                    },
                })
            }
            other => anyhow::bail!("Unsupported Hub project type: {other}"),
        };
        Ok::<_, anyhow::Error>((built, fields))
    })?;

    let mut assets_map: BTreeMap<String, Value> = BTreeMap::new();
    for asset in built["assets"].as_array().into_iter().flatten() {
        if let Some(hash) = asset["reference"]["$asset"].as_str() {
            assets_map.insert(hash.to_owned(), asset.clone());
        }
    }
    for hash in archived_originals {
        if assets_map.contains_key(&hash) {
            continue;
        }
        let orig_path = originals_dir.join(&hash);
        let mut orig_file = File::open(&orig_path)?;
        let media = crate::host::assets::Media::from_file(&mut orig_file)?;
        let bytes = fs::read(&orig_path)?;
        let rel = format!("originals/{hash}");
        let target = compiled_root.join(&rel);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&target, &bytes)?;
        assets_map.insert(
            hash.clone(),
            json!({
                "reference": {"$asset": hash, "kind": media.kind, "name": hash},
                "file": rel,
                "mime": media.mime,
            }),
        );
    }
    let mut asset_list: Vec<Value> = assets_map.into_values().collect();
    asset_list.sort_by(|a, b| {
        a["file"]
            .as_str()
            .unwrap_or("")
            .cmp(b["file"].as_str().unwrap_or(""))
    });
    let mut mime_overrides = BTreeMap::new();
    for asset in &asset_list {
        if let (Some(file), Some(mime)) = (asset["file"].as_str(), asset["mime"].as_str()) {
            mime_overrides.insert(file.to_owned(), mime.to_owned());
        }
    }

    let styles: Vec<String> = built["styles"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect();
    if project_type == "pro" {
        write_pro_hub_pages(&location.root, &compiled_root, &styles)?;
    } else {
        let page = hub_page_html(&styles);
        fs::write(compiled_root.join("experience.html"), &page)?;
        fs::write(compiled_root.join("frame.html"), &page)?;
    }
    let default_cover: &[u8] = &[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f,
        0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0b, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x60,
        0x00, 0x02, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00,
        0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ];
    fs::write(compiled_root.join("cover.png"), default_cover)?;

    let toolchain = toolchain_digest.map(str::to_owned).unwrap_or_else(|| {
        format!(
            "sha256:{:x}",
            Sha256::digest(b"motionharness-hub-local-builder-v3-native")
        )
    });
    let mut entries = Vec::new();
    collect_hub_inventory(&compiled_root, &compiled_root, &mime_overrides, &mut entries)?;
    entries.sort_by(|a, b| {
        a["path"]
            .as_str()
            .unwrap_or("")
            .cmp(b["path"].as_str().unwrap_or(""))
    });

    let build_id = built["buildId"]
        .as_str()
        .context("Missing buildId from Hub scene build")?;
    let mut manifest = json!({
        "format": "mh-template-runtime",
        "version": 1,
        "sourceSha256": source_sha256,
        "toolchainDigest": toolchain,
        "buildId": build_id,
        "entry": "experience.html",
        "frame": "frame.html",
        "cover": "cover.png",
        "styles": styles,
        "assets": asset_list,
        "files": entries,
    });
    if let (Some(target), Some(fields)) = (manifest.as_object_mut(), runtime_fields.as_object()) {
        for (k, v) in fields {
            target.insert(k.clone(), v.clone());
        }
    }

    if output.exists() {
        fs::remove_dir_all(&output)?;
    }
    fs::create_dir_all(output.join("files"))?;
    for entry in &entries {
        let rel = entry["path"].as_str().unwrap_or("");
        if rel == "cover.png" {
            continue;
        }
        let target = output.join("files").join(rel);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(compiled_root.join(rel), target)?;
    }
    fs::write(
        output.join("manifest.json"),
        format!("{}\n", serde_json::to_string_pretty(&manifest)?),
    )?;
    fs::copy(compiled_root.join("cover.png"), output.join("cover.png"))?;

    Ok(json!({
        "version": 1,
        "output": output,
        "projectType": project_type,
        "sourceBytes": source_bytes.len(),
        "sourceSha256": source_sha256,
        "buildId": build_id,
        "files": entries.len(),
    }))
}

fn build(matches: &ArgMatches) -> Result<()> {
    let output = Path::new(matches.get_one::<String>("output").unwrap());
    let mut result = build_runtime(
        Path::new(matches.get_one::<String>("input").unwrap()),
        output,
        matches.get_one::<String>("toolchain-digest").map(String::as_str),
    )?;
    if !matches.get_flag("no-preview-video") {
        let preview_video = crate::hub_preview_video::ensure_preview_video(output)?;
        if let Some(fields) = result.as_object_mut() {
            fields.insert("previewVideo".into(), serde_json::to_value(&preview_video)?);
        }
    }
    crate::cli::output(&result)
}

fn summarize_text(raw: &str, max_chars: usize) -> String {
    let collapsed: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = collapsed.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{prefix}…")
    } else {
        prefix
    }
}

fn fixed_link(site: &Url, template_id: &str, version_id: &str) -> String {
    format!(
        "{}/templates/t/{template_id}?version={version_id}",
        site.as_str().trim_end_matches('/')
    )
}

fn resolve_template_target(hub: &Hub, input: &str) -> Result<(String, String)> {
    if input.starts_with("http://") || input.starts_with("https://") {
        return fixed_template(input);
    }
    let path = template_path(input, None)?;
    let detail = hub.get(&path)?;
    let id = detail["id"]
        .as_str()
        .filter(|s| valid_public_id(s))
        .context("Template ID missing from catalog detail")?;
    let version = detail["currentVersionId"]
        .as_str()
        .filter(|s| valid_public_id(s))
        .context("Template currentVersionId missing from catalog detail")?;
    Ok((id.to_owned(), version.to_owned()))
}

fn cover_extension(content_type: Option<&str>) -> &'static str {
    let mime = content_type
        .unwrap_or_default()
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    match mime.as_str() {
        "image/webp" => "webp",
        "image/jpeg" | "image/jpg" => "jpg",
        _ => "png",
    }
}

fn download_cover(url: &str, dir: &Path, stem: &str) -> Result<PathBuf> {
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(Duration::from_secs(15))
        .timeout_connect(Duration::from_secs(5))
        .build();
    let mut current = upload_url(url)?;
    let mut hops = 0u8;
    let response = loop {
        let res = agent.get(current.as_str()).call().context("Download template cover")?;
        if matches!(res.status(), 301 | 302 | 307 | 308) {
            ensure!(hops < 2, "Cover download exceeded redirect limit");
            let location = res.header("location").context("Cover redirect missing Location header")?;
            let next = current.join(location).context("Invalid cover redirect URL")?;
            current = upload_url(next.as_str())?;
            hops += 1;
            continue;
        }
        break res;
    };
    ensure!(response.status() == 200, "Cover download returned HTTP {}", response.status());
    let ext = cover_extension(response.header("content-type"));
    const MAX_COVER: u64 = 10 * 1024 * 1024;
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(MAX_COVER + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() as u64 <= MAX_COVER, "Cover image exceeds 10 MB limit");
    let destination = dir.join(format!("{stem}.{ext}"));
    crate::host::files::atomic_write(&destination, &bytes)?;
    Ok(destination)
}

fn extract_browse_reusable(item: &Value) -> Option<Value> {
    let raw = item.get("reusable")?.as_object()?;
    let mut out = serde_json::Map::new();
    for key in ["width", "height"] {
        if let Some(value) = raw.get(key).and_then(Value::as_u64).filter(|n| *n > 0) {
            out.insert(key.into(), json!(value));
        }
    }
    for key in ["duration", "fps"] {
        if let Some(value) = raw.get(key).and_then(Value::as_f64).filter(|n| n.is_finite() && *n > 0.0) {
            out.insert(key.into(), json!(value));
        }
    }
    for key in ["editableParams", "components"] {
        let labels: Vec<String> = raw
            .get(key)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect();
        if !labels.is_empty() {
            out.insert(key.into(), json!(labels));
        }
    }
    (!out.is_empty()).then_some(Value::Object(out))
}

fn browse(hub: &Hub, matches: &ArgMatches) -> Result<()> {
    let limit = match matches.get_one::<String>("limit") {
        Some(raw) => {
            let n: u32 = raw.parse().context("--limit must be an integer from 1 to 32")?;
            ensure!((1..=32).contains(&n), "--limit must be between 1 and 32");
            n
        }
        None => 8,
    };
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    query.append_pair("limit", &limit.to_string());
    if let Some(q) = matches.get_one::<String>("query").filter(|s| !s.trim().is_empty()) {
        query.append_pair("q", q.trim());
    }
    if let Some(purpose) = matches.get_one::<String>("purpose").filter(|s| !s.trim().is_empty()) {
        query.append_pair("purpose", purpose.trim());
    }
    if let Some(styles) = matches.get_one::<String>("styles").filter(|s| !s.trim().is_empty()) {
        query.append_pair("styles", styles.trim());
    }
    if matches.get_flag("featured") {
        query.append_pair("featured", "true");
    }
    if matches.get_flag("recommended") {
        query.append_pair("recommended", "true");
    }
    if let Some(kind) = matches.get_one::<String>("project-type").filter(|s| !s.trim().is_empty()) {
        query.append_pair("projectType", kind.trim());
    }
    if let Some(sort) = matches.get_one::<String>("sort").filter(|s| !s.trim().is_empty()) {
        query.append_pair("sort", sort.trim());
    } else if matches.get_flag("recommended") {
        query.append_pair("sort", "hot");
    }
    let catalog = hub.get(&format!("templates?{}", query.finish()))?;
    let capabilities = hub.get("capabilities").ok();
    let id_list = |key: &str| -> Vec<String> {
        capabilities
            .as_ref()
            .and_then(|caps| caps[key].as_array().cloned())
            .map(|arr| arr.into_iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
            .unwrap_or_default()
    };
    let (purposes, styles) = (id_list("purposes"), id_list("styles"));

    let site_origin = site()?;
    let covers_dir = matches.get_one::<String>("covers-dir").map(|raw| {
        let p = PathBuf::from(raw);
        if p.is_absolute() { p } else { std::env::current_dir().unwrap_or_default().join(p) }
    });
    if let Some(dir) = &covers_dir {
        fs::create_dir_all(dir)
            .with_context(|| format!("Create covers directory {}", dir.display()))?;
    }

    let raw_items = catalog["items"].as_array().cloned().unwrap_or_default();
    let mut items = Vec::with_capacity(raw_items.len());
    for (index, item) in raw_items.iter().enumerate() {
        let Some(id) = item["id"].as_str().filter(|s| valid_public_id(s)) else { continue; };
        let Some(version_id) = item["currentVersionId"].as_str().filter(|s| valid_public_id(s)) else { continue; };
        let version = &item["version"];
        let title = version["title"].as_str().unwrap_or_default();
        let description = version["description"].as_str().unwrap_or_default();
        let purpose = item["purpose"]
            .as_str()
            .or_else(|| version["purpose"].as_str())
            .unwrap_or("other");
        let template_styles = item["styles"].as_array().or_else(|| version["styles"].as_array()).cloned().unwrap_or_default();
        let project_type = version["projectType"].as_str();
        let featured = item["featured"].as_bool().unwrap_or(false);
        let cover_url = item["coverUrl"].as_str().unwrap_or_default();
        let link = fixed_link(&site_origin, id, version_id);
        let mut entry = json!({
            "id": id,
            "versionId": version_id,
            "title": title,
            "summary": summarize_text(description, 160),
            "purpose": purpose,
            "styles": template_styles,
            "projectType": project_type,
            "featured": featured,
            "favoriteCount": item["favoriteCount"].as_u64().unwrap_or(0),
            "publishedAt": item["publishedAt"],
            "coverUrl": cover_url,
            "fixedLink": link,
        });
        if let Some(preview_video_url) = item["previewVideoUrl"].as_str().filter(|s| !s.is_empty()) {
            entry["previewVideoUrl"] = json!(preview_video_url);
        }
        if let Some(reusable) = extract_browse_reusable(item) {
            entry["reusable"] = reusable;
        }
        if let (Some(dir), false) = (&covers_dir, cover_url.is_empty()) {
            let stem = format!("{:02}-{id}", index + 1);
            match download_cover(cover_url, dir, &stem) {
                Ok(target) => entry["coverFile"] = json!(crate::host::files::display_path(&target)),
                Err(error) => entry["coverError"] = json!(format!("{error:#}")),
            }
        }
        items.push(entry);
    }

    let mut response = json!({
        "purposes": purposes,
        "styles": styles,
        "items": items,
        "nextCursor": catalog["nextCursor"],
    });
    if let Some(dir) = &covers_dir {
        response["coversDir"] = json!(crate::host::files::display_path(dir));
    }
    crate::cli::output(&response)
}

fn preview_template(hub: &Hub, matches: &ArgMatches) -> Result<()> {
    let input = matches.get_one::<String>("input").unwrap();
    let (template_id, version_id) = resolve_template_target(hub, input)?;
    let site_origin = site()?;
    let link = fixed_link(&site_origin, &template_id, &version_id);
    let route = template_path(&template_id, Some(&version_id))?;
    let columns = match matches.get_one::<String>("columns") {
        Some(raw) => raw.parse::<u64>().context("--columns must be an integer from 1 to 8")?,
        None => 3,
    };
    let output_dir = PathBuf::from(matches.get_one::<String>("output-dir").unwrap());
    let output_dir = if output_dir.is_absolute() {
        output_dir
    } else {
        std::env::current_dir()?.join(output_dir)
    };
    let receipt = crate::hub_preview::run(
        crate::hub_preview::CaptureRequest {
            template_id: &template_id,
            version_id: &version_id,
            fixed_link: &link,
            raw_times: matches.get_one::<String>("times").map(String::as_str),
            contact_sheet: matches.get_flag("contact-sheet"),
            columns,
            output_dir: &output_dir,
        },
        |studio_origin| {
            let result = hub.call_with_studio_origin(
                "GET",
                &format!("{route}/runtime"),
                None,
                None,
                Some(studio_origin),
            )?;
            let entry = upload_url(
                result["entryUrl"]
                    .as_str()
                    .context("Preview entry address missing")?,
            )?;
            let base = upload_url(
                result["baseUrl"]
                    .as_str()
                    .context("Preview base address missing")?,
            )?;
            let local_origin = Url::parse(studio_origin)?;
            let site_url = site()?;
            ensure!(
                base.origin() == entry.origin()
                    && entry.origin() != hub.server.origin()
                    && entry.origin() != site_url.origin()
                    && entry.origin() != local_origin.origin(),
                "Preview must run on its isolated origin"
            );
            hub.check_credential()?;
            Ok(result)
        },
    )?;
    crate::cli::output(&receipt)
}

pub fn command(command: &str, matches: &ArgMatches) -> Result<()> {
    if command == "build" {
        return build(matches);
    }
    let hub = Hub::open(matches)?;
    let id = || submission_path(matches.get_one::<String>("submission").unwrap());
    match command {
        "browse" => browse(&hub, matches),
        "preview" => preview_template(&hub, matches),
        "import" => {
            let destination = PathBuf::from(matches.get_one::<String>("directory").unwrap());
            let destination = if destination.is_absolute() { destination } else { std::env::current_dir()?.join(destination) };
            let mut receipt = import_files(&hub, matches.get_one::<String>("input").unwrap(), &destination)?;
            if !matches.get_flag("no-open") {
                let open = crate::host::daemon::ensure().and_then(|daemon| crate::host::daemon::request(&daemon, "POST", "/daemon/sessions/open", Some(json!({"directory":receipt["directory"],"autoBrowser":std::env::var("MH_NO_BROWSER").as_deref()!=Ok("1")}))));
                match open {
                    Ok(open) => { receipt["studioUrl"] = open["url"].clone(); receipt["browser"] = open["browser"].clone(); }
                    Err(error) => { receipt["openError"] = json!(format!("{error:#}")); receipt["next"] = json!("Open the imported project with mh open --project <directory>."); }
                }
            }
            crate::cli::output(&receipt)
        }
        "submit" => submit(&hub, matches),
        "status" => report(&hub, hub.get(&id()?)?),
        "list" => {
            let list = hub.get("submissions")?;
            crate::cli::output(&json!({"items": list["items"]}))
        }
        "retry" => {
            let item = hub.post(&format!("{}/retry", id()?))?;
            if matches.get_flag("no-wait") {
                report(&hub, item)
            } else {
                wait(&hub, item)
            }
        }
        "cancel" => report(&hub, hub.post(&format!("{}/cancel", id()?))?),
        _ => unreachable!(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn upload_grants_require_tls_outside_loopback() {
        assert!(upload_url("https://uploads.example.com/staging/x?sign=1").is_ok());
        assert!(upload_url("http://localhost:8787/v1/hub/uploads/abc").is_ok());
        assert!(upload_url("http://127.0.0.1:8787/v1/hub/uploads/abc").is_ok());
        assert!(upload_url("http://example.com/upload").is_err());
        assert!(upload_url("https://user:secret@example.com/upload").is_err());
        assert!(upload_url("file:///etc/passwd").is_err());
    }
    #[test]
    fn submission_ids_cannot_escape_the_route() {
        assert!(submission_path("R9ipT3mn").is_ok());
        for id in ["", "../other", "a/b", "a?b", "a%2fb", "6f1c2a4e-0d7b-4c11-9a9e-1b2c3d4e5f60", "12345678", "abcd0efg"] {
            assert!(submission_path(id).is_err(), "{id}");
        }
    }
    #[test]
    fn template_routes_accept_short_ids_and_version_numbers() {
        for version in [None, Some("2"), Some("R9ipT3mn")] {
            assert!(template_path("qXD96Wq4", version).is_ok());
        }
        let old = "6f1c2a4e-0d7b-4c11-9a9e-1b2c3d4e5f60";
        assert!(template_path(old, None).is_err());
        assert!(template_path("qXD96Wq4", Some(old)).is_err());
        assert!(template_path("qXD96Wq4", Some("0")).is_err());
    }
    #[test]
    fn summarize_text_collapses_whitespace_and_truncates() {
        assert_eq!(summarize_text("  hello \n  world  ", 20), "hello world");
        assert_eq!(summarize_text("abcdef", 4), "abcd…");
    }
    #[test]
    fn site_url_stays_unconfigured_without_explicit_or_api_config() {
        assert_eq!(resolve_site(None, "", None).unwrap(), None);
        assert_eq!(resolve_site(Some(""), "https://hub.example.com", None).unwrap(), None);
        assert_eq!(
            resolve_site(None, "https://hub.example.com", None).unwrap().unwrap().as_str(),
            "https://hub.example.com/"
        );
        let api = Url::parse("https://api.example.com/").unwrap();
        assert_eq!(
            resolve_site(None, "", Some(&api)).unwrap().unwrap().as_str(),
            "https://example.com/"
        );
        let non_api = Url::parse("https://selfhosted.example.com/").unwrap();
        assert_eq!(resolve_site(None, "", Some(&non_api)).unwrap(), None);
    }

    #[test]
    fn fixed_link_builds_canonical_version_url() {
        let origin = Url::parse("https://hub.example.com/").unwrap();
        let link = fixed_link(&origin, "qXD96Wq4", "R9ipT3mn");
        assert_eq!(link, "https://hub.example.com/templates/t/qXD96Wq4?version=R9ipT3mn");
        assert_eq!(fixed_path(&link, &origin).unwrap(), "templates/qXD96Wq4/versions/R9ipT3mn");
    }
    #[test]
    fn only_vmg_files_are_submitted() {
        let directory = tempfile::tempdir().unwrap();
        let empty = directory.path().join("empty.vmg");
        std::fs::write(&empty, b"").unwrap();
        assert!(source(&empty).is_err());
        let other = directory.path().join("project.zip");
        std::fs::write(&other, b"x").unwrap();
        assert!(source(&other).is_err());
        let packed = directory.path().join("demo.VMG");
        std::fs::write(&packed, b"abc").unwrap();
        let (bytes, digest) = source(&packed).unwrap();
        assert_eq!(bytes, 3);
        assert_eq!(digest, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
    #[test]
    fn local_artifacts_are_packed_with_the_source() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("demo.vmg");
        std::fs::write(&source, b"vmg").unwrap();
        let artifacts = directory.path().join("runtime");
        std::fs::create_dir_all(artifacts.join("files/chunks")).unwrap();
        std::fs::write(artifacts.join("manifest.json"), b"manifest").unwrap();
        std::fs::write(artifacts.join("cover.png"), b"cover").unwrap();
        std::fs::write(artifacts.join("preview.mp4"), b"mp4").unwrap();
        std::fs::write(artifacts.join("files/experience.html"), b"html").unwrap();
        std::fs::write(artifacts.join("files/chunks/app.js"), b"js").unwrap();
        let archive = package_local(&source, &artifacts, true).unwrap();
        let second = package_local(&source, &artifacts, true).unwrap();
        assert_eq!(file_digest(archive.path()).unwrap(), file_digest(second.path()).unwrap());
        let file = File::open(archive.path()).unwrap();
        let mut zip = zip::ZipArchive::new(file).unwrap();
        let names = (0..zip.len()).map(|index| zip.by_index(index).unwrap().name().to_owned()).collect::<Vec<_>>();
        assert_eq!(names, vec![
            "source.vmg",
            "runtime/manifest.json",
            "runtime/cover.png",
            "runtime/preview.mp4",
            "runtime/files/chunks/app.js",
            "runtime/files/experience.html",
        ]);
        let cloud_archive = package_local(&source, &artifacts, false).unwrap();
        let mut cloud_zip = zip::ZipArchive::new(File::open(cloud_archive.path()).unwrap()).unwrap();
        let cloud_names = (0..cloud_zip.len()).map(|index| cloud_zip.by_index(index).unwrap().name().to_owned()).collect::<Vec<_>>();
        assert!(!cloud_names.iter().any(|name| name == "runtime/preview.mp4"));
        std::fs::create_dir_all(artifacts.join("files/platform/deadbeef")).unwrap();
        std::fs::write(artifacts.join("files/platform/deadbeef/host.js"), b"x").unwrap();
        assert!(package_local(&source, &artifacts, true).is_err());
    }

    #[test]
    fn waiting_stops_at_review_and_failure_states() {
        for state in ["uploading", "processing"] {
            assert!(!terminal(state));
        }
        for state in ["pending_review", "published", "rejected", "failed", "cancelled"] {
            assert!(terminal(state));
        }
        let retryable = json!({"id": "x", "state": "failed", "job": {"retryable": true}});
        assert!(next_step(&retryable).contains("mh hub retry x"));
    }

    #[test]
    fn apply_cover_replaces_png_and_updates_manifest_digest() {
        let dir = tempfile::tempdir().unwrap();
        let artifacts = dir.path().join("artifacts");
        fs::create_dir_all(&artifacts).unwrap();
        fs::write(artifacts.join("cover.png"), b"old").unwrap();
        fs::write(
            artifacts.join("manifest.json"),
            r#"{"format":"mh-template-runtime","files":[{"path":"cover.png","bytes":3,"mime":"image/png","sha256":"old"},{"path":"frame.html","bytes":1,"mime":"text/html","sha256":"abc"}]}"#,
        ).unwrap();
        let real_cover = dir.path().join("selected.png");
        fs::write(&real_cover, b"real-cover-bytes").unwrap();
        apply_cover_to_runtime(&artifacts, &real_cover).unwrap();
        assert_eq!(fs::read(artifacts.join("cover.png")).unwrap(), b"real-cover-bytes");
        let manifest: Value = serde_json::from_slice(&fs::read(artifacts.join("manifest.json")).unwrap()).unwrap();
        let cover_entry = manifest["files"].as_array().unwrap().iter().find(|e| e["path"] == "cover.png").unwrap();
        let (expected_bytes, expected_sha) = file_digest(&real_cover).unwrap();
        assert_eq!(cover_entry["bytes"].as_u64(), Some(expected_bytes));
        assert_eq!(cover_entry["sha256"].as_str(), Some(expected_sha.as_str()));
    }

    #[test]
    fn pro_hub_pages_emit_experience_and_studio_pages_with_styles() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = dir.path().join("runtime");
        let compiled = dir.path().join("compiled");
        let hub_prebuilt = runtime.join("prebuilt").join("hub");
        fs::create_dir_all(&hub_prebuilt).unwrap();
        fs::create_dir_all(&compiled).unwrap();
        fs::write(hub_prebuilt.join("ui.css"), b".ui{}").unwrap();
        fs::write(hub_prebuilt.join("studio.css"), b".studio{}").unwrap();

        let styles = vec!["styles/app.css".to_owned()];
        write_pro_hub_pages(&runtime, &compiled, &styles).unwrap();

        let frame = fs::read_to_string(compiled.join("frame.html")).unwrap();
        let experience = fs::read_to_string(compiled.join("experience.html")).unwrap();
        let studio_runtime = fs::read_to_string(compiled.join("studio").join("runtime.html")).unwrap();
        let studio_control = fs::read_to_string(compiled.join("studio").join("control.html")).unwrap();

        assert!(frame.contains(r#"<link rel="stylesheet" href="styles/app.css">"#));
        assert!(frame.contains(r#"src="frame.js""#));
        assert!(experience.contains(r#"<link rel="stylesheet" href="styles/app.css">"#));
        assert!(experience.contains(r#"<link rel="stylesheet" href="studio/ui.css">"#));
        assert!(experience.contains(r#"<link rel="stylesheet" href="studio/studio.css">"#));
        assert!(experience.contains(r#"id="controls""#));
        assert!(experience.contains(r#"src="experience.js""#));
        assert!(studio_runtime.contains(r#"<link rel="stylesheet" href="../styles/app.css">"#));
        assert!(studio_runtime.contains(r#"src="../studio-runtime.js""#));
        assert!(studio_control.contains(r#"<link rel="stylesheet" href="../styles/app.css">"#));
        assert!(studio_control.contains(r#"<link rel="stylesheet" href="ui.css">"#));
        assert!(studio_control.contains(r#"<link rel="stylesheet" href="studio.css">"#));
        assert!(studio_control.contains(r#"id="control""#));
        assert!(studio_control.contains(r#"src="../studio-control.js""#));
        assert_eq!(fs::read(compiled.join("studio").join("ui.css")).unwrap(), b".ui{}");
        assert_eq!(fs::read(compiled.join("studio").join("studio.css")).unwrap(), b".studio{}");
    }

    #[test]
    fn login_failures_carry_sign_in_next_hint() {
        for code in ["login_required", "invalid_token"] {
            let err = failure(code, "Sign in", 401);
            let inner = err.downcast_ref::<Failure>().unwrap();
            let next = inner.next.as_deref().unwrap();
            assert!(next.contains("mh auth login --no-wait"));
            assert!(next.contains("mh auth wait"));
        }
        let other = failure("rate_limited", "Slow down", 429);
        assert!(other.downcast_ref::<Failure>().unwrap().next.is_none());
    }

    #[test]
    fn extract_browse_reusable_keeps_valid_fields_and_skips_empty() {
        let pro = json!({
            "reusable": {
                "width": 1920,
                "height": 1080,
                "duration": 8.0,
                "fps": 30.0,
                "editableParams": ["主标题", " ", "主题色"],
                "components": ["线索卡片"]
            }
        });
        assert_eq!(
            extract_browse_reusable(&pro),
            Some(json!({
                "width": 1920,
                "height": 1080,
                "duration": 8.0,
                "fps": 30.0,
                "editableParams": ["主标题", "主题色"],
                "components": ["线索卡片"]
            }))
        );
        assert_eq!(extract_browse_reusable(&json!({})), None);
        assert_eq!(
            extract_browse_reusable(&json!({"reusable": {"editableParams": [], "components": []}})),
            None
        );
    }
}
