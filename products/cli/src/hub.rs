//! Template community commands. They reuse the hub-scope credential saved by
//! `mh auth login` and call the same `/v1/hub` routes as the website.
use anyhow::{ensure, Context, Result};
use clap::ArgMatches;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{BufReader, Read},
    path::Path,
    time::{Duration, Instant},
};
use url::Url;

const MAX_RESPONSE: u64 = 4 * 1024 * 1024;
const POLL_INTERVAL: Duration = Duration::from_secs(3);
const WAIT_LIMIT: Duration = Duration::from_secs(60 * 60);
const MAX_POLL_FAILURES: u32 = 10;

#[derive(Debug)]
pub struct Failure {
    pub code: String,
    pub message: String,
    status: u16,
}
impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
impl std::error::Error for Failure {}
fn failure(code: &str, message: &str, status: u16) -> anyhow::Error {
    Failure {
        code: code.into(),
        message: message.into(),
        status,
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
fn transient(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<Failure>()
        .is_some_and(|f| f.status == 0 || f.status == 429 || f.status >= 500)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UploadGrant {
    method: String,
    url: String,
    expires_at: i64,
    max_bytes: u64,
    headers: BTreeMap<String, String>,
}

struct Hub {
    base: Url,
    token: String,
    agent: ureq::Agent,
}
impl Hub {
    fn open(matches: &ArgMatches) -> Result<Self> {
        let server = crate::auth::server(matches)?;
        let token = crate::auth::saved_token(&server)?;
        Ok(Self {
            base: server.join("/v1/hub/")?,
            token,
            agent: ureq::AgentBuilder::new()
                .redirects(0)
                .timeout(Duration::from_secs(30))
                .timeout_connect(Duration::from_secs(5))
                .build(),
        })
    }
    fn call(&self, method: &str, path: &str, body: Option<&Value>, key: Option<&str>) -> Result<Value> {
        let url = self.base.join(path)?;
        let mut request = self
            .agent
            .request(method, url.as_str())
            .set("Accept", "application/json")
            .set("Authorization", &format!("Bearer {}", self.token));
        if let Some(key) = key {
            request = request.set("Idempotency-Key", key);
        }
        let result = match body {
            Some(body) => request
                .set("Content-Type", "application/json")
                .send_string(&body.to_string()),
            None => request.call(),
        };
        match result {
            Ok(response) => serde_json::from_reader(response.into_reader().take(MAX_RESPONSE))
                .map_err(|_| failure("invalid_response", "MotionHarness returned an invalid response.", 0)),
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
    fn get(&self, path: &str) -> Result<Value> {
        self.call("GET", path, None, None)
    }
    fn post(&self, path: &str) -> Result<Value> {
        self.call("POST", path, Some(&json!({})), None)
    }
}

fn submission_path(id: &str) -> Result<String> {
    ensure!(
        !id.is_empty() && id.len() <= 64 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-'),
        "Invalid submission ID"
    );
    Ok(format!("submissions/{id}"))
}

fn source(path: &Path) -> Result<(u64, String)> {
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

/// Grant URLs are presigned capabilities; only send them over TLS, except for local development.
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

fn upload(path: &Path, bytes: u64, grant: &UploadGrant) -> Result<()> {
    ensure!(
        grant.method == "PUT",
        failure("invalid_response", "MotionHarness returned an unsupported upload method.", 0)
    );
    ensure!(
        bytes <= grant.max_bytes,
        failure("upload_too_large", "Choose a VMG within the upload limit.", 413)
    );
    let url = upload_url(&grant.url)?;
    let file = File::open(path)?;
    ensure!(
        file.metadata()?.len() == bytes,
        "The .vmg file changed during submission. Run the command again."
    );
    // Credentials never cross into the object store; the grant itself is the authorization.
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

fn submit(hub: &Hub, matches: &ArgMatches) -> Result<()> {
    let path = Path::new(matches.get_one::<String>("input").unwrap());
    let (bytes, sha256) = source(path)?;
    let request = json!({
        "templateId": matches.get_one::<String>("template"),
        "title": text(matches, "title"),
        "description": text(matches, "description"),
        "license": text(matches, "license"),
        "attribution": text(matches, "attribution"),
        "sourceBytes": bytes,
        "sourceSha256": sha256,
    });
    let key = uuid::Uuid::new_v4().to_string();
    let created = hub.call("POST", "submissions", Some(&request), Some(&key))?;
    let base = submission_path(created["id"].as_str().unwrap_or_default())?;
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
    let accepted = hub.post(&format!("{base}/complete"))?;
    if matches.get_flag("no-wait") {
        return report(hub, accepted);
    }
    wait(hub, accepted)
}

pub fn command(command: &str, matches: &ArgMatches) -> Result<()> {
    let hub = Hub::open(matches)?;
    let id = || submission_path(matches.get_one::<String>("submission").unwrap());
    match command {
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
        assert!(upload_url("https://bucket.cos.ap-shanghai.myqcloud.com/staging/x?sign=1").is_ok());
        assert!(upload_url("http://localhost:8787/v1/hub/uploads/abc").is_ok());
        assert!(upload_url("http://127.0.0.1:8787/v1/hub/uploads/abc").is_ok());
        assert!(upload_url("http://example.com/upload").is_err());
        assert!(upload_url("https://user:secret@example.com/upload").is_err());
        assert!(upload_url("file:///etc/passwd").is_err());
    }
    #[test]
    fn submission_ids_cannot_escape_the_route() {
        assert!(submission_path("6f1c2a4e-0d7b-4c11-9a9e-1b2c3d4e5f60").is_ok());
        for id in ["", "../reviews", "a/b", "a?b", "a%2fb"] {
            assert!(submission_path(id).is_err(), "{id}");
        }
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
}
