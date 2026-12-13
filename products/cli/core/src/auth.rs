use anyhow::{bail, ensure, Context, Result};
use clap::ArgMatches;
use fs2::FileExt;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use url::Url;

const CLIENT_ID: &str = "mh-cli";
const MAX_FILE: u64 = 64 * 1024;
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn after_interval(interval: u64) -> u64 {
    now().saturating_add(interval).saturating_add(1)
}

#[derive(Debug)]
pub struct Failure {
    pub code: &'static str,
    pub message: &'static str,
    pub next: Option<&'static str>,
    status: u16,
}
impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
impl std::error::Error for Failure {}

impl Failure {
    pub(crate) fn studio_message(&self) -> &'static str {
        match self.code {
            "access_denied" => "Authorization was refused. Start sign-in again in Studio.",
            "expired_token" => "The authorization code expired. Start sign-in again in Studio.",
            "invalid_grant" => "Authorization is no longer available. Start sign-in again in Studio.",
            "invalid_token" => "The device authorization was revoked or expired. Sign in again in Studio.",
            "login_required" => "This action needs a MotionHarness account. Sign in to Studio first.",
            _ => self.message,
        }
    }
}

fn failure(code: &str, status: u16) -> Failure {
    let (code, message) = match code {
        "authorization_pending" => (
            "authorization_pending",
            "Waiting for confirmation on the MotionHarness website.",
        ),
        "slow_down" => ("slow_down", "The server requested slower polling."),
        "access_denied" => (
            "access_denied",
            "Authorization was refused. Run mh auth login to start again.",
        ),
        "expired_token" => (
            "expired_token",
            "The authorization code expired. Run mh auth login to start again.",
        ),
        "invalid_grant" => (
            "invalid_grant",
            "Authorization is no longer available. Run mh auth login to start again.",
        ),
        "invalid_token" => (
            "invalid_token",
            "The CLI credential was revoked or expired. Run mh auth login.",
        ),
        "login_required" => (
            "login_required",
            "This command needs a MotionHarness account. Run mh auth login first.",
        ),
        "rate_limited" => ("rate_limited", "Too many requests. Please try again later."),
        "network_error" => (
            "network_error",
            "Cannot reach MotionHarness. Check your network and retry; local credentials were retained.",
        ),
        "invalid_response" => (
            "invalid_response",
            "MotionHarness returned an invalid response. Local credentials were retained.",
        ),
        "auth_not_configured" => (
            "auth_not_configured",
            "Account login is not enabled on this MotionHarness server.",
        ),
        "invalid_client" => (
            "invalid_client",
            "This MotionHarness server does not recognize the CLI client.",
        ),
        _ => (
            "service_unavailable",
            "MotionHarness authorization is temporarily unavailable. Please retry.",
        ),
    };
    let next = match code {
        "login_required" | "invalid_token" => Some(
            "Run mh auth login --no-wait, give the user its verificationUriComplete link to confirm in the browser, run mh auth wait, then retry this command.",
        ),
        _ => None,
    };
    Failure {
        code,
        message,
        next,
        status,
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct User {
    id: String,
    provider_key: String,
    #[serde(default)]
    display_name: Option<String>,
    #[serde(default)]
    avatar_url: Option<String>,
    #[serde(default)]
    email: Option<String>,
    #[serde(default)]
    username: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Credential {
    id: String,
    device_name: String,
    created_at: u64,
    expires_at: u64,
    #[serde(default)]
    last_used_at: Option<u64>,
    scope: String,
}
#[derive(Deserialize, Serialize)]
struct Session {
    user: User,
    credential: Credential,
}
impl Session {
    fn validate(&self) -> Result<()> {
        ensure!(
            !self.user.id.is_empty()
                && !self.user.provider_key.is_empty()
                && !self.credential.id.is_empty()
                && self.credential.scope == "hub"
                && self.credential.expires_at > self.credential.created_at,
            failure("invalid_response", 0)
        );
        Ok(())
    }
}
#[derive(Deserialize)]
struct Codes {
    device_code: String,
    user_code: String,
    verification_uri: String,
    verification_uri_complete: Option<String>,
    expires_in: u64,
    #[serde(default = "default_interval")]
    interval: u64,
}
fn default_interval() -> u64 {
    5
}
#[derive(Serialize, Deserialize)]
struct Pending {
    server: String,
    device_code: String,
    user_code: String,
    verification_uri: String,
    verification_uri_complete: Option<String>,
    expires_at: u64,
    interval: u64,
    next_poll_at: u64,
}
#[derive(Serialize, Deserialize)]
struct Saved {
    server: String,
    access_token: String,
}
#[derive(Deserialize)]
struct Token {
    access_token: String,
    token_type: String,
    expires_in: u64,
    scope: String,
    #[serde(flatten)]
    session: Session,
}

fn origin(value: &str) -> Result<Url> {
    let url = Url::parse(value).context("Invalid MotionHarness server address")?;
    ensure!(
        url.host_str().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none()
            && (url.scheme() == "https"
                || (url.scheme() == "http" && url.host_str() == Some("localhost"))),
        "MotionHarness server must be an HTTPS origin, or HTTP localhost for local development"
    );
    Ok(url)
}
fn verification_uri(value: &str) -> Result<()> {
    let url = Url::parse(value).map_err(|_| failure("invalid_response", 0))?;
    ensure!(
        url.host_str().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
            && (url.scheme() == "https"
                || (url.scheme() == "http" && url.host_str() == Some("localhost"))),
        failure("invalid_response", 0)
    );
    Ok(())
}
fn valid_token(token: &str) -> bool {
    token.len() == 50
        && token.starts_with("mh_cli_")
        && token
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

struct Api {
    server: Url,
    agent: ureq::Agent,
}
impl Api {
    fn new(server: Url) -> Self {
        Self {
            server,
            agent: ureq::AgentBuilder::new()
                .redirects(0)
                .timeout(Duration::from_secs(20))
                .timeout_connect(Duration::from_secs(5))
                .timeout_read(Duration::from_secs(15))
                .timeout_write(Duration::from_secs(10))
                .build(),
        }
    }
    fn request<T: DeserializeOwned>(
        &self,
        path: &str,
        bearer: Option<&str>,
        form: Option<&[(&str, &str)]>,
        post: bool,
    ) -> Result<T> {
        let url = self.server.join(path)?;
        let mut request = self
            .agent
            .request(if post { "POST" } else { "GET" }, url.as_str())
            .set("Accept", "application/json");
        if let Some(token) = bearer {
            request = request.set("Authorization", &format!("Bearer {token}"));
        }
        let result = match form {
            Some(form) => request.send_form(form),
            None => request.call(),
        };
        let response = match result {
            Ok(response) if (200..300).contains(&response.status()) => response,
            Ok(_) => return Err(failure("invalid_response", 0).into()),
            Err(ureq::Error::Status(status, response)) => {
                let body: serde_json::Value =
                    serde_json::from_reader(response.into_reader().take(MAX_FILE))
                        .unwrap_or_default();
                return Err(failure(
                    body["error"].as_str().unwrap_or("service_unavailable"),
                    status,
                )
                .into());
            }
            Err(ureq::Error::Transport(_)) => return Err(failure("network_error", 0).into()),
        };
        serde_json::from_reader(response.into_reader().take(MAX_FILE)).map_err(|error| {
            failure(
                if error.is_io() || error.is_eof() {
                    "network_error"
                } else {
                    "invalid_response"
                },
                0,
            )
            .into()
        })
    }
}

struct Files {
    server: String,
    credential: PathBuf,
    pending: PathBuf,
    _lock: File,
}
#[cfg(unix)]
fn private(metadata: &fs::Metadata, directory: bool) -> Result<()> {
    use std::os::unix::fs::MetadataExt;
    ensure!(
        metadata.uid() == unsafe { libc::geteuid() }
            && metadata.mode() & 0o077 == 0
            && (if directory {
                metadata.is_dir()
            } else {
                metadata.is_file()
            }),
        "MotionHarness auth files must belong to this user and be private (directory 0700, files 0600)"
    );
    Ok(())
}
#[cfg(not(unix))]
fn private(metadata: &fs::Metadata, directory: bool) -> Result<()> {
    ensure!(
        if directory {
            metadata.is_dir()
        } else {
            metadata.is_file()
        },
        "Invalid MotionHarness auth storage"
    );
    Ok(())
}
fn options() -> OpenOptions {
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    #[cfg(windows)]
    crate::platform::resource_options(&mut options);
    options
}
impl Files {
    fn open(server: &Url) -> Result<Self> {
        let directory = std::env::var_os("MH_AUTH_DIR")
            .map(PathBuf::from)
            .map(Ok).unwrap_or_else(||crate::platform::user_directory("auth", ".mh/auth"))?;
        ensure!(directory.is_absolute(), "MH_AUTH_DIR must be absolute");
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        #[cfg(unix)]
        builder.create(&directory)?;
        #[cfg(windows)]
        crate::platform::private_directory(&directory)?;
        private(&fs::symlink_metadata(&directory)?, true)?;
        let server = server.origin().ascii_serialization();
        let hash: String = Sha256::digest(server.as_bytes())
            .iter()
            .map(|v| format!("{v:02x}"))
            .collect();
        let lock = options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(directory.join(format!("{hash}.lock")))?;
        private(&lock.metadata()?, false)?;
        #[cfg(windows)]
        crate::platform::windows::validate_private_handle(&lock)?;
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            match lock.try_lock_exclusive() {
                Ok(()) => break,
                Err(e) if crate::platform::lock_contended(&e) => {
                    ensure!(
                        Instant::now() < deadline,
                        "MotionHarness auth storage is busy; retry shortly"
                    );
                    std::thread::sleep(Duration::from_millis(50));
                }
                Err(e) => return Err(e.into()),
            }
        }
        Ok(Self {
            server,
            credential: directory.join(format!("{hash}.json")),
            pending: directory.join(format!("{hash}.pending.json")),
            _lock: lock,
        })
    }
    fn read<T: DeserializeOwned>(&self, path: &Path) -> Result<Option<T>> {
        let file = match options().read(true).open(path) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        private(&file.metadata()?, false)?;
        #[cfg(windows)]
        crate::platform::windows::validate_private_handle(&file)?;
        let mut bytes = Vec::new();
        file.take(MAX_FILE + 1).read_to_end(&mut bytes)?;
        ensure!(bytes.len() as u64 <= MAX_FILE, "MotionHarness auth file is too large");
        Ok(Some(serde_json::from_slice(&bytes).context(
            "Invalid MotionHarness auth file; check its contents or run mh auth logout",
        )?))
    }
    fn saved(&self) -> Result<Option<Saved>> {
        let saved: Option<Saved> = self.read(&self.credential)?;
        if let Some(saved) = &saved {
            ensure!(
                saved.server == self.server && valid_token(&saved.access_token),
                "Invalid saved MotionHarness credential"
            );
        }
        Ok(saved)
    }
    fn pending(&self) -> Result<Option<Pending>> {
        let pending: Option<Pending> = self.read(&self.pending)?;
        if let Some(pending) = &pending {
            ensure!(
                pending.server == self.server
                    && pending.interval > 0
                    && pending.interval <= 3600
                    && pending.device_code.len() == 43,
                "Invalid pending MotionHarness authorization"
            );
        }
        Ok(pending)
    }
    fn write(&self, path: &Path, value: &impl Serialize) -> Result<()> {
        let mut file = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
        file.write_all(&serde_json::to_vec(value)?)?;
        file.as_file().sync_all()?;
        #[cfg(unix)]
        file.persist(path).map_err(|e| e.error)?;
        #[cfg(windows)]
        crate::platform::windows::replace_file(file.path(),path)?;
        crate::platform::sync_directory(path.parent().unwrap())?;
        Ok(())
    }
    fn remove(&self, path: &Path) -> Result<()> {
        match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
}

fn show_session(session: Session) -> Result<serde_json::Value> {
    session.validate()?;
    Ok(
        json!({"status":"signed_in", "user":session.user, "credential":session.credential}),
    )
}
fn show_pending(pending: &Pending, browser: bool) -> Result<serde_json::Value> {
    let browser_opened = if browser {
        crate::platform::open_url(pending.verification_uri_complete.as_deref().unwrap_or(&pending.verification_uri)).is_ok()
    } else {
        false
    };
    Ok(
        json!({"status":"authorization_pending", "userCode":pending.user_code,
        "verificationUri":pending.verification_uri, "verificationUriComplete":pending.verification_uri_complete,
        "expiresAt":pending.expires_at, "interval":pending.interval, "browserOpened":browser_opened,
        "next":"Open the MotionHarness website, sign in if needed, and confirm the code. Resume with mh auth wait."}),
    )
}
fn status(api: &Api) -> Result<serde_json::Value> {
    let files = Files::open(&api.server)?;
    if let Some(saved) = files.saved()? {
        match api.request::<Session>("/auth/cli/session", Some(&saved.access_token), None, false) {
            Ok(session) => return show_session(session),
            Err(e)
                if e.downcast_ref::<Failure>()
                    .is_some_and(|e| e.status == 401 && e.code == "invalid_token") =>
            {
                files.remove(&files.credential)?;
                return Ok(
                    json!({"status":"signed_out","reason":"revoked_or_expired"}),
                );
            }
            Err(e) => return Err(e),
        }
    }
    if let Some(pending) = files.pending()? {
        if pending.expires_at > now() {
            return show_pending(&pending, false);
        }
        return Ok(
            json!({"status":"signed_out","reason":"authorization_expired"}),
        );
    }
    Ok(json!({"status":"signed_out"}))
}
fn begin_login(api: &Api, name: Option<String>, browser: bool) -> Result<serde_json::Value> {
    {
        let files = Files::open(&api.server)?;
        if let Some(saved) = files.saved()? {
            match api.request::<Session>(
                "/auth/cli/session",
                Some(&saved.access_token),
                None,
                false,
            ) {
                Ok(session) => return show_session(session),
                Err(e)
                    if e.downcast_ref::<Failure>()
                        .is_some_and(|e| e.status == 401 && e.code == "invalid_token") =>
                {
                    files.remove(&files.credential)?
                }
                Err(e) => return Err(e),
            }
        }
        let mut pending = files.pending()?;
        if let Some(expired) = pending.as_ref().filter(|p| p.expires_at <= now()) {
            cancel(api, expired)?;
            files.remove(&files.pending)?;
            pending = None;
        }
        let pending = if let Some(pending) = pending {
            pending
        } else {
            let name = name
                .or_else(|| std::env::var("HOSTNAME").ok())
                .or_else(|| std::env::var("COMPUTERNAME").ok())
                .or_else(|| {
                    std::process::Command::new("hostname")
                        .output()
                        .ok()
                        .filter(|o| o.status.success())
                        .and_then(|o| String::from_utf8(o.stdout).ok())
                        .map(|s| s.trim().to_owned())
                })
                .unwrap_or_else(|| "MotionHarness CLI".into());
            let codes: Codes = api.request(
                "/auth/device/code",
                None,
                Some(&[
                    ("client_id", CLIENT_ID),
                    ("scope", "hub"),
                    ("device_name", &name),
                ]),
                true,
            )?;
            ensure!(
                codes.device_code.len() == 43
                    && !codes.user_code.is_empty()
                    && codes.expires_in > 0
                    && codes.expires_in <= 3600
                    && codes.interval > 0
                    && codes.interval <= 3600,
                failure("invalid_response", 0)
            );
            verification_uri(&codes.verification_uri)?;
            if let Some(uri) = &codes.verification_uri_complete {
                verification_uri(uri)?;
            }
            let pending = Pending {
                server: files.server.clone(),
                device_code: codes.device_code,
                user_code: codes.user_code,
                verification_uri: codes.verification_uri,
                verification_uri_complete: codes.verification_uri_complete,
                expires_at: now() + codes.expires_in,
                interval: codes.interval,
                next_poll_at: after_interval(codes.interval),
            };
            files.write(&files.pending, &pending)?;
            pending
        };
        show_pending(&pending, browser)
    }
}

fn wait(api: &Api, once: bool) -> Result<serde_json::Value> {
    loop {
        let (files, mut pending) = {
            let files = Files::open(&api.server)?;
            let Some(mut pending) = files.pending()? else {
                if files.saved()?.is_some() {
                    drop(files);
                    return status(api);
                }
                bail!("No pending authorization; run mh auth login first");
            };
            let current_time = now();
            if pending.expires_at <= current_time {
                cancel(api, &pending)?;
                files.remove(&files.pending)?;
                return Err(failure("expired_token", 0).into());
            }
            if pending.next_poll_at > current_time {
                if once { return show_pending(&pending, false); }
                let delay = pending.next_poll_at.min(pending.expires_at) - current_time;
                drop(files);
                std::thread::sleep(Duration::from_secs(delay));
                continue;
            }
            pending.next_poll_at = after_interval(pending.interval);
            files.write(&files.pending, &pending)?;
            (files, pending)
        };
        let response = api.request::<Token>(
            "/auth/device/token",
            None,
            Some(&[
                ("client_id", CLIENT_ID),
                ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
                ("device_code", &pending.device_code),
            ]),
            true,
        );
        match response {
            Ok(token) => {
                ensure!(
                    valid_token(&token.access_token)
                        && token.token_type.eq_ignore_ascii_case("Bearer")
                        && token.expires_in > 0
                        && token.expires_in <= 30 * 86400
                        && token.scope == "hub",
                    failure("invalid_response", 0)
                );
                token.session.validate()?;
                files.write(
                    &files.credential,
                    &Saved {
                        server: files.server.clone(),
                        access_token: token.access_token,
                    },
                )?;
                files.remove(&files.pending)?;
                return show_session(token.session);
            }
            Err(e) => {
                let Some(error) = e.downcast_ref::<Failure>() else {
                    return Err(e);
                };
                match error.code {
                    "access_denied" => {
                        files.remove(&files.pending)?;
                        return Err(e);
                    }
                    "authorization_pending" => {}
                    "invalid_grant" | "expired_token" => {
                        cancel(api, &pending)?;
                        files.remove(&files.pending)?;
                        return Err(e);
                    }
                    "slow_down" => {
                        pending.interval = (pending.interval + 5).min(3600);
                    }
                    "network_error" | "rate_limited" | "service_unavailable"
                        if error.status == 0 || error.status == 429 || error.status >= 500 =>
                    {
                        pending.interval = pending.interval.saturating_mul(2).min(3600);
                    }
                    _ => return Err(e),
                }
                pending.next_poll_at = after_interval(pending.interval);
                files.write(&files.pending, &pending)?;
                if once { return show_pending(&pending, false); }
            }
        }
    }
}
fn cancel(api: &Api, pending: &Pending) -> Result<()> {
    let response: serde_json::Value = api.request(
        "/auth/device/cancel",
        None,
        Some(&[
            ("client_id", CLIENT_ID),
            ("device_code", &pending.device_code),
        ]),
        true,
    )?;
    ensure!(
        response["status"] == "cancelled",
        failure("invalid_response", 0)
    );
    Ok(())
}

fn logout(api: &Api) -> Result<serde_json::Value> {
    let files = Files::open(&api.server)?;
    if let Some(saved) = files.saved()? {
        let response: serde_json::Value =
            api.request("/auth/cli/logout", Some(&saved.access_token), None, true)?;
        ensure!(
            response["status"] == "signed_out",
            failure("invalid_response", 0)
        );
        files.remove(&files.credential)?;
    }
    if let Some(pending) = files.pending()? {
        cancel(api, &pending)?;
        files.remove(&files.pending)?;
    }
    Ok(json!({"status":"signed_out"}))
}

pub(crate) fn server(matches: &ArgMatches) -> Result<Url> {
    configured_server(matches.get_one::<String>("server").cloned())
}
pub(crate) fn configured_server(server: Option<String>) -> Result<Url> {
    let server = server
        .or_else(|| std::env::var("MH_API_BASE_URL").ok())
        .unwrap_or_else(|| crate::build_info::get().api_default_base_url.into());
    ensure!(!server.is_empty(), "No account server is configured. Pass --server <HTTPS origin> or set MH_API_BASE_URL.");
    origin(&server)
}
pub(crate) fn saved_token(server: &Url) -> Result<String> {
    let files = Files::open(server)?;
    match files.saved()? {
        Some(saved) => Ok(saved.access_token),
        None => Err(failure("login_required", 401).into()),
    }
}

pub fn command(command: &str, matches: &ArgMatches) -> Result<()> {
    let api = Api::new(server(matches)?);
    let value = match command {
        "login" => {
            let pending = begin_login(&api, matches.get_one::<String>("name").cloned(), matches.get_flag("browser"))?;
            if matches.get_flag("no-wait") || pending["status"] == "signed_in" { pending }
            else { crate::cli::output(&pending)?; wait(&api, false)? }
        }
        "wait" => wait(&api, false)?,
        "status" => status(&api)?,
        "logout" => logout(&api)?,
        _ => unreachable!(),
    };
    crate::cli::output(&value)
}

pub(crate) fn studio_account(action: &str) -> Result<serde_json::Value> {
    let api = Api::new(configured_server(None)?);
    match action {
        "login" => begin_login(&api, Some("MotionHarness Studio".into()), true),
        "wait" => wait(&api, true),
        "status" => status(&api),
        "logout" => logout(&api),
        _ => bail!("Unknown account action"),
    }
}

pub(crate) fn while_token_current<T>(server:&Url, token:&str, operation:impl FnOnce()->Result<T>)->Result<T>{
    let files=Files::open(server)?;
    ensure!(files.saved()?.is_some_and(|saved|saved.access_token==token),crate::hub::failure("account_changed", "MotionHarness authorization changed; retry under the current account.", 0));
    operation()
}

pub(crate) fn token_identity(server: &Url, token: &str) -> Result<(String,String)> {
    let session: Session = Api::new(server.clone()).request("/auth/cli/session", Some(token), None, false)?;
    session.validate()?;
    Ok((session.user.id,session.credential.id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn studio_response_exposes_device_error_message_and_code() {
        let error = failure("access_denied", 400);
        assert_eq!(
            crate::host::errors::response(&error.into()),
            json!({
                "error": "access_denied: Authorization was refused. Run mh auth login to start again.",
                "errorCode": "access_denied",
                "message": "Authorization was refused. Start sign-in again in Studio."
            })
        );
    }

    #[test]
    fn login_required_and_invalid_token_include_next_guidance() {
        for code in ["login_required", "invalid_token"] {
            let error = failure(code, 401);
            let next = error.next.expect("auth next hint");
            assert!(next.contains("mh auth login --no-wait"));
            assert!(next.contains("mh auth wait"));
        }
        assert!(failure("rate_limited", 429).next.is_none());
    }

    #[test]
    fn origins_reject_credentials_paths_and_insecure_remote_servers() {
        for value in [
            "http://example.com",
            "https://user:secret@example.com",
            "https://example.com/path",
            "https://example.com?token=x",
            "https://example.com#x",
        ] {
            assert!(origin(value).is_err());
        }
        assert!(origin("http://localhost:8787").is_ok());
        assert!(origin("https://accounts.example.com").is_ok());
    }
}
