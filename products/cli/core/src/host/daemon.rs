use super::files;
use crate::platform::lock_file_in_private_directory;
use anyhow::{bail, Context, Result};
use axum::{
    body::Body,
    extract::{Request, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::any,
    Json, Router,
};
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Arc,
    time::{Duration, Instant},
};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;

pub(super) mod network;

pub const PROTOCOL: u32 = 1;
const LOCAL_NETWORK_PERMISSION_HELP: &str = "Local network permission denied for the MotionHarness daemon (127.0.0.1); an agent sandbox or a local-network policy blocks loopback, run `mh doctor`";
pub const LOCAL_NETWORK_DENIED_EXIT: i32 = 77;

#[derive(Debug)]
pub struct LocalNetworkDenied;

impl std::fmt::Display for LocalNetworkDenied {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str(LOCAL_NETWORK_PERMISSION_HELP)
    }
}

fn transport_io_error(error: &ureq::Transport) -> Option<&std::io::Error> {
    let mut cause = std::error::Error::source(error);
    while let Some(error) = cause {
        if let Some(error) = error.downcast_ref::<std::io::Error>() {
            return Some(error);
        }
        cause = error.source();
    }
    None
}

fn transport_failure(error: ureq::Transport) -> anyhow::Error {
    if transport_io_error(&error).is_some_and(|error| error.kind() == std::io::ErrorKind::PermissionDenied) {
        anyhow::Error::new(error).context(LocalNetworkDenied)
    } else {
        anyhow::Error::new(error).context("Could not communicate with the local MotionHarness daemon")
    }
}

fn unavailable_probe(error: ureq::Transport) -> Result<bool> {
    if transport_io_error(&error).is_some_and(|error| matches!(error.kind(),
        std::io::ErrorKind::ConnectionRefused | std::io::ErrorKind::ConnectionReset |
        std::io::ErrorKind::ConnectionAborted | std::io::ErrorKind::NotConnected |
        std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock |
        std::io::ErrorKind::UnexpectedEof | std::io::ErrorKind::BrokenPipe
    )) {
        Ok(false)
    } else {
        Err(transport_failure(error))
    }
}

fn listener_failure(error: std::io::Error, port: u16) -> anyhow::Error {
    let context = match error.kind() {
        std::io::ErrorKind::PermissionDenied => return anyhow::Error::new(error).context(LocalNetworkDenied),
        std::io::ErrorKind::AddrInUse => format!("MotionHarness port {port} is occupied; close the conflicting service before restarting MotionHarness"),
        _ => format!("Could not listen for the MotionHarness daemon on 127.0.0.1:{port}"),
    };
    anyhow::Error::new(error).context(context)
}

fn startup_failure(directory: &Path, start_offset: u64, message: &str) -> anyhow::Error {
    let path = directory.join("daemon.log");
    let excerpt = (|| -> std::io::Result<String> {
        let mut file = fs::File::open(&path)?;
        let end = file.metadata()?.len();
        file.seek(SeekFrom::Start(start_offset.max(end.saturating_sub(4096)).min(end)))?;
        let mut bytes = Vec::new();
        file.take(4096).read_to_end(&mut bytes)?;
        let text = String::from_utf8_lossy(&bytes);
        let lines = text.lines().filter(|line| !line.trim().is_empty()).collect::<Vec<_>>();
        let excerpt = lines[lines.len().saturating_sub(6)..].join("\n").chars()
            .filter(|character| !character.is_control() || matches!(character, '\n' | '\t'))
            .collect::<String>();
        Ok(excerpt.chars().skip(excerpt.chars().count().saturating_sub(2048)).collect())
    })().unwrap_or_default();
    if excerpt.is_empty() {
        anyhow::anyhow!("{message}; see {}", path.display())
    } else {
        anyhow::anyhow!("{message}. Startup log:\n{excerpt}\nFull log: {}", path.display())
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Descriptor {
    pub protocol: u32,
    pub version: String,
    pub pid: u32,
    pub url: String,
    pub token: String,
    pub instance_id: String,
}

pub fn directory() -> Result<PathBuf> {
    Ok(state_directory()?.path)
}

fn recent_projects_file(daemon_directory: &std::path::Path) -> PathBuf {
    if std::env::var_os("MH_DAEMON_DIR").is_none() {
        if let Ok(settings) = crate::platform::settings_directory() {
            if files::private_directory(&settings).is_ok() { return settings.join("recent-projects.json"); }
        }
    }
    daemon_directory.join("projects.json")
}

pub fn state_directory() -> Result<crate::platform::StateDirectory> {
    crate::platform::state_directory("daemon", "MH_DAEMON_DIR", || {
        crate::platform::user_directory("daemon", "Library/Application Support/mh/daemon")
    })
}

fn read_descriptor() -> Result<Option<Descriptor>> {
    match fs::read(directory()?.join("daemon.json")) {
        Ok(bytes) => Ok(Some(
            serde_json::from_slice(&bytes).context("Invalid daemon discovery file")?,
        )),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

pub(super) fn update_descriptor() -> Result<Descriptor> {
    let descriptor = read_descriptor()?.context("The current daemon is not registered")?;
    check_descriptor(&descriptor)?;
    if descriptor.pid != std::process::id() { bail!("Daemon identity changed before updating"); }
    Ok(descriptor)
}

fn check_descriptor(descriptor: &Descriptor) -> Result<()> {
    let url = url::Url::parse(&descriptor.url)?;
    if url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || url.port().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || descriptor.token.is_empty()
    {
        bail!("Invalid daemon address");
    }
    Ok(())
}

pub fn request(
    descriptor: &Descriptor,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> Result<Value> {
    check_descriptor(descriptor)?;
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(Duration::from_secs(180))
        .build();
    let request = agent
        .request(method, &format!("{}{path}", descriptor.url))
        .set("Authorization", &format!("Bearer {}", descriptor.token));
    let response = match body {
        Some(body) => request
            .set("Content-Type", "application/json")
            .send_string(&serde_json::to_string(&body)?),
        None => request.call(),
    };
    let (ok, response) = match response {
        Ok(response) => (true, response),
        Err(ureq::Error::Status(_, response)) => (false, response),
        Err(ureq::Error::Transport(error)) => return Err(transport_failure(error)),
    };
    let result: Value = serde_json::from_str(&response.into_string()?)?;
    if !ok {
        if path == "/daemon/sessions/open" {
            use super::errors::StudioOpenFailure;
            if let Ok(failure @ StudioOpenFailure::StudioBrowserUnavailable { .. }) =
                StudioOpenFailure::deserialize(&result)
            {
                return Err(failure.into());
            }
        }
        bail!(
            "{}",
            result["error"].as_str().unwrap_or("Daemon request failed")
        );
    }
    Ok(result)
}

#[derive(Debug, PartialEq, Eq)]
enum ProbeResult {
    Unavailable,
    Compatible,
    VersionMismatch,
    ProtocolMismatch,
}

fn probe_raw(descriptor: &Descriptor) -> Result<ProbeResult> {
    check_descriptor(descriptor)?;
    let response = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(Duration::from_millis(700))
        .build()
        .get(&format!("{}/daemon/status", descriptor.url))
        .set("Authorization", &format!("Bearer {}", descriptor.token))
        .call();
    let response = match response {
        Ok(response) => response,
        Err(ureq::Error::Transport(error)) => {
            unavailable_probe(error)?;
            return Ok(ProbeResult::Unavailable);
        }
        Err(error) => return Err(error.into()),
    };
    let status: Value = serde_json::from_str(&response.into_string()?)?;
    if status["instanceId"] != descriptor.instance_id || status["pid"] != descriptor.pid {
        bail!("Daemon identity changed; retry");
    }
    if descriptor.protocol != PROTOCOL {
        return Ok(ProbeResult::ProtocolMismatch);
    }
    if descriptor.version != crate::build_info::cli_version() {
        return Ok(ProbeResult::VersionMismatch);
    }
    Ok(ProbeResult::Compatible)
}

fn incompatible_daemon_error(descriptor: &Descriptor) -> anyhow::Error {
    anyhow::anyhow!(
        "Daemon version {} is incompatible with this CLI; run `mh daemon stop` before restarting",
        descriptor.version
    )
}

fn discover_any() -> Result<Option<Descriptor>> {
    match read_descriptor()? {
        Some(descriptor) => match probe_raw(&descriptor)? {
            ProbeResult::Unavailable => Ok(None),
            ProbeResult::Compatible | ProbeResult::VersionMismatch | ProbeResult::ProtocolMismatch => Ok(Some(descriptor)),
        },
        None => Ok(None),
    }
}

pub fn discover() -> Result<Option<Descriptor>> {
    match read_descriptor()? {
        Some(descriptor) => match probe_raw(&descriptor)? {
            ProbeResult::Unavailable => Ok(None),
            ProbeResult::Compatible => Ok(Some(descriptor)),
            ProbeResult::VersionMismatch | ProbeResult::ProtocolMismatch => {
                Err(incompatible_daemon_error(&descriptor))
            }
        },
        None => Ok(None),
    }
}

fn stop_running_daemon(descriptor: &Descriptor, deadline: Instant) -> Result<()> {
    request(descriptor, "POST", "/daemon/stop", Some(json!({})))?;
    loop {
        let lifetime = lock_file_in_private_directory(&directory()?.join("daemon.lock"))?;
        if lifetime.try_lock_exclusive().is_ok() {
            return Ok(());
        }
        if Instant::now() >= deadline {
            bail!("Daemon is still stopping; inspect daemon logs");
        }
        std::thread::sleep(Duration::from_millis(30));
    }
}

#[cfg(target_os = "linux")]
fn daemon_command(executable: PathBuf) -> Command {
    if !systemd_user_scopes_available() {
        return Command::new(executable);
    }
    let mut command = Command::new("systemd-run");
    command
        .args(["--user", "--scope", "--quiet", "--collect", "--description=MotionHarness daemon"])
        .arg(format!("--unit=motionharness-daemon-{}", uuid::Uuid::new_v4().simple()))
        .arg("--")
        .arg(executable);
    command
}

#[cfg(not(target_os = "linux"))]
fn daemon_command(executable: PathBuf) -> Command {
    Command::new(executable)
}

#[cfg(target_os = "linux")]
fn systemd_user_scopes_available() -> bool {
    let Ok(mut probe) = Command::new("systemd-run")
        .args(["--user", "--scope", "--quiet", "--collect", "--", "true"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return false;
    };
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        match probe.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = probe.kill();
                let _ = probe.wait();
                return false;
            }
        }
    }
}

pub fn ensure() -> Result<Descriptor> {
    let directory = directory()?;
    let startup = lock_file_in_private_directory(&directory.join("startup.lock"))?;
    let deadline = Instant::now() + Duration::from_secs(30);
    while let Err(error) = startup.try_lock_exclusive() {
        if !crate::platform::lock_contended(&error) {
            return Err(error.into());
        }
        if Instant::now() >= deadline {
            bail!("Timed out waiting for daemon startup");
        }
        std::thread::sleep(Duration::from_millis(30));
    }
    if let Some(descriptor) = read_descriptor()? {
        match probe_raw(&descriptor)? {
            ProbeResult::Compatible => return Ok(descriptor),
            ProbeResult::VersionMismatch => {
                stop_running_daemon(&descriptor, deadline)?;
            }
            ProbeResult::ProtocolMismatch => return Err(incompatible_daemon_error(&descriptor)),
            ProbeResult::Unavailable => {}
        }
    }
    let lifetime = lock_file_in_private_directory(&directory.join("daemon.lock"))?;
    if lifetime.try_lock_exclusive().is_ok() {
        match fs::remove_file(directory.join("daemon.json")) {
            Ok(()) => {},
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
            Err(error) => return Err(error.into()),
        }
        fs2::FileExt::unlock(&lifetime)?;
        let log = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(directory.join("daemon.log"))?;
        let log_offset = log.metadata()?.len();
        let mut command = daemon_command(std::env::current_exe()?);
        command.env_remove("MH_WINDOWS_WRAPPER_PID");
        if state_directory()?.source == "fallback" { command.env("MH_DAEMON_DIR", &directory); }
        if crate::build_info::is_embedded() {
            if let Ok(cache) = crate::runtime_resources::cache_directory() {
                if cache.source == "fallback" { command.env("MH_CACHE_DIR", &cache.path); }
            }
        }
        command
            .arg("--internal-daemon")
            .stdin(Stdio::null())
            .stdout(log.try_clone()?)
            .stderr(log);
        #[cfg(unix)]
        unsafe {
            command.pre_exec(|| {
                if libc::setsid() < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        #[cfg(windows)]
        let mut child = {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x01000000 | 0x08000000 | 0x00000200);
            match command.spawn() {
                Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
                    command.creation_flags(0x08000000 | 0x00000200);
                    command.spawn()
                }
                result => result,
            }.context("Could not start Rust daemon")?
        };
        #[cfg(unix)]
        let mut child = command.spawn().context("Could not start Rust daemon")?;
        loop {
            if let Some(status) = child.try_wait()? {
                let failure = startup_failure(&directory, log_offset, &format!("Daemon exited during startup ({status})"));
                return Err(if status.code() == Some(LOCAL_NETWORK_DENIED_EXIT) {
                    failure.context(LocalNetworkDenied)
                } else {
                    failure
                });
            }
            if let Some(descriptor) = discover()? {
                return Ok(descriptor);
            }
            if Instant::now() >= deadline {
                return Err(startup_failure(&directory, log_offset, "Daemon startup timed out"));
            }
            std::thread::sleep(Duration::from_millis(30));
        }
    }
    loop {
        if let Some(descriptor) = discover()? {
            return Ok(descriptor);
        }
        if Instant::now() >= deadline {
            bail!("Existing daemon owns its lock but is not responding; inspect daemon logs");
        }
        std::thread::sleep(Duration::from_millis(30));
    }
}

struct Daemon {
    descriptor: Descriptor,
    host_identity: Option<String>,
    shutdown: CancellationToken,
    sessions: Arc<super::session::Manager>,
    network_config: network::Config,
    network: tokio::sync::Mutex<Option<network::Server>>,
}

impl Daemon {
    async fn set_network(self: &Arc<Self>, enabled: bool) -> Result<()> {
        let mut network = self.network.lock().await;
        if enabled {
            if self.shutdown.is_cancelled() { bail!("Daemon is stopping"); }
            if network.is_none() {
                let router = Router::new().fallback(any(route)).with_state(self.clone());
                *network = Some(network::Server::start(&directory()?, &self.network_config, router, self.shutdown.child_token())?);
            }
        } else if let Some(server) = network.take() {
            server.stop().await;
        }
        Ok(())
    }

    async fn home_receipt(&self, mut value: Value) -> Value {
        let Some(local) = value["url"].as_str().map(str::to_owned) else {
            return value;
        };
        let Some(path) = local.strip_prefix(&self.descriptor.url) else {
            return value;
        };
        let network = self.network.lock().await;
        if let Some(network) = network.as_ref() {
            let mut urls = vec![local.clone()];
            match network.origins() {
                Ok(origins) => urls.extend(origins.into_iter().map(|origin| format!("{origin}{path}"))),
                Err(cause) => eprintln!("Could not enumerate MotionHarness network addresses: {cause:#}"),
            }
            if let Some(object) = value.as_object_mut() {
                object.insert("urls".into(), json!(urls));
            }
        }
        value
    }

    async fn open_receipt(&self, mut session: Value, enabled: bool) -> Result<Value> {
        let object = session.as_object_mut().context("Invalid project session")?;
        let local = object.remove("url").context("Studio URL unavailable")?;
        let local = local.as_str().context("Invalid Studio URL")?;
        let path = local.strip_prefix(&self.descriptor.url).context("Invalid local Studio URL")?;
        let network = self.network.lock().await;
        let mut urls = vec![local.to_owned()];
        if let Some(network) = network.as_ref().filter(|_| enabled) {
            match network.origins() {
                Ok(origins) => urls.extend(origins.into_iter().map(|origin| format!("{origin}{path}"))),
                Err(cause) => eprintln!("Could not enumerate MotionHarness network addresses: {cause:#}"),
            }
            object.insert("networkPreviewPort".into(), json!(network.preview_port()));
        }
        object.insert("urls".into(), json!(urls));
        Ok(session)
    }
}

fn error(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error":message}))).into_response()
}

fn has_host_value<B>(request: &Request<B>, origin: &str) -> bool {
    request.headers().get(header::HOST).and_then(|value| value.to_str().ok()) == origin.strip_prefix("http://")
}

fn has_host(request: &Request<Body>, origin: &str) -> bool {
    has_host_value(request, origin)
}

fn matches_origin(request: &Request<Body>, origin: &str) -> bool {
    request.headers().get(header::ORIGIN).is_none_or(|value| value.to_str().ok() == Some(origin))
}

async fn route_preview(daemon: &Daemon, request: Request<Body>, preview_origin: &str, parent_origin: &str) -> Response {
    if request.method() != axum::http::Method::GET || !matches_origin(&request, preview_origin) {
        return error(StatusCode::FORBIDDEN, "Preview origin required");
    }
    let Some((token, path)) = standard_preview_path(request.uri().path()) else {
        return error(StatusCode::FORBIDDEN, "Read-only preview route required");
    };
    match daemon.sessions.get_token(token).await {
        Some(session) => match session.standard_preview_route(path, parent_origin, request.headers()).await {
            Ok(response) => response,
            Err(cause) => error(StatusCode::NOT_FOUND, &format!("{cause:#}")),
        },
        None => error(StatusCode::NOT_FOUND, "Unknown preview session"),
    }
}

async fn route(State(daemon): State<Arc<Daemon>>, mut request: Request<Body>) -> Response {
    if let Some(socket) = request.extensions().get::<network::Socket>().cloned() {
        let forbidden_host = if socket.policy.has_configured_origins() {
            "Use an allowed Studio address"
        } else {
            "Use the Studio IP address and port"
        };
        if socket.is_preview {
            let Some((preview_origin, parent_origin)) = socket.policy.resolve_preview(&request, &socket, true) else {
                return error(StatusCode::FORBIDDEN, forbidden_host);
            };
            return route_preview(&daemon, request, &preview_origin, &parent_origin).await;
        }
        if let Some((preview_origin, parent_origin)) = socket.policy.resolve_preview(&request, &socket, false) {
            return route_preview(&daemon, request, &preview_origin, &parent_origin).await;
        }
        let Some(address) = socket.policy.resolve_studio(&request, &socket) else {
            return error(StatusCode::FORBIDDEN, forbidden_host);
        };
        if !matches_origin(&request, &address.origin) { return error(StatusCode::FORBIDDEN, "Studio origin required"); }
        if address.origin == address.preview_origin
            && request.method() == axum::http::Method::GET
            && is_single_origin_preview_route(request.uri().path())
        {
            return route_preview(&daemon, request, &address.preview_origin, &address.origin).await;
        }
        request.extensions_mut().insert(address);
    } else {
        let origin = &daemon.descriptor.url;
        let preview_origin = origin.replacen("http://127.0.0.1:", "http://localhost:", 1);
        if has_host(&request, &preview_origin) { return route_preview(&daemon, request, &preview_origin, origin).await; }
        if !has_host(&request, origin) || !matches_origin(&request, origin) {
            return error(StatusCode::FORBIDDEN, "Local origin required");
        }
    }
    let path = request.uri().path().to_owned();
    if let Some(path) = path.strip_prefix("/projects/") {
        let (first, rest) = path.split_once('/').unwrap_or((path, ""));
        let (second, route) = rest.split_once('/').unwrap_or((rest, ""));
        let (token, path) = if super::project_entries::valid_token(second) {
            (second, format!("/{route}"))
        } else { (first, format!("/{rest}")) };
        return match daemon.sessions.route_entry(token, &path, request).await {
            Ok(response) => response,
            Err(cause) => (if cause.to_string() == "Unknown project entry" { StatusCode::NOT_FOUND } else { StatusCode::CONFLICT }, Json(super::errors::response(&cause))).into_response(),
        };
    }
    if let Some(path) = path.strip_prefix("/s/") {
        let (token, route) = path
            .split_once('/')
            .map(|(token, route)| (token, format!("/{route}")))
            .unwrap_or((path, "/".into()));
        return match daemon.sessions.get_token(token).await {
            Some(session) => match session.route(&route, request).await {
                Ok(response) => response,
                Err(cause) => (StatusCode::CONFLICT, Json(super::errors::response(&cause))).into_response(),
            },
            None => error(StatusCode::NOT_FOUND, "Unknown session"),
        };
    }
    if let Some(path) = path.strip_prefix("/home/") {
        let (token, route) = path.split_once('/').unwrap_or((path, ""));
        let route = format!("/{route}");
        return match daemon.sessions.route_home(token, &route, request).await {
            Ok(response) => response,
            Err(cause) => (StatusCode::CONFLICT, Json(super::errors::response(&cause))).into_response(),
        };
    }
    if let Some(address) = request.extensions().get::<network::StudioAddress>() {
        if request.method() == axum::http::Method::GET && path == "/" {
            return axum::response::Redirect::temporary(&daemon.sessions.home_url_at(&address.origin)).into_response();
        }
        return error(StatusCode::FORBIDDEN, "Daemon management is local only");
    }
    error(StatusCode::NOT_FOUND, "Not found")
}

async fn control_route(State(daemon): State<Arc<Daemon>>, request: Request<Body>) -> Response {
    if !has_host(&request, &daemon.descriptor.url) || !matches_origin(&request, &daemon.descriptor.url) {
        return error(StatusCode::FORBIDDEN, "Local origin required");
    }
    let authorized = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value == format!("Bearer {}", daemon.descriptor.token));
    if !authorized {
        return error(StatusCode::UNAUTHORIZED, "Daemon authentication required");
    }
    let request = if request.method() == axum::http::Method::POST
        && matches!(request.uri().path(), "/daemon/stop" | "/daemon/software-update/commit" | "/daemon/software-update/abort" | "/daemon/prepare-update") {
        let (parts, body) = request.into_parts();
        let drained = tokio::select! {
            result = axum::body::to_bytes(body, 64 * 1024) => result,
            _ = daemon.shutdown.cancelled() => return error(StatusCode::CONFLICT, "Daemon is stopping"),
        };
        if let Err(cause) = drained { return error(StatusCode::BAD_REQUEST, &cause.to_string()); }
        Request::from_parts(parts, Body::empty())
    } else { request };
    match (request.method().as_str(), request.uri().path()) {
        ("POST", "/daemon/home") => {
            let result = async {
                let input: Value = serde_json::from_slice(&axum::body::to_bytes(request.into_body(), 4096).await?)?;
                let value = daemon.sessions.open_home(input["browser"] != false, input["firstInstall"] == true, &input).await?;
                Ok::<_, anyhow::Error>(daemon.home_receipt(value).await)
            }.await;
            match result {
                Ok(value) => Json(value).into_response(),
                Err(cause) => (StatusCode::CONFLICT, Json(super::errors::response(&cause))).into_response()
            }
        },
        #[cfg(feature = "auth")]
        ("POST", "/daemon/publication") => {
            let result = async {
                let input: Value = serde_json::from_slice(&axum::body::to_bytes(request.into_body(), 256 * 1024).await?)?;
                let action = input["action"].as_str().context("Publication action required")?.to_owned();
                daemon.sessions.publish_route(&action,input["input"].clone()).await
            }.await;
            match result {
                Ok(value) => Json(value).into_response(),
                Err(cause) => (StatusCode::CONFLICT, Json(super::errors::response(&cause))).into_response()
            }
        },
        ("GET", "/daemon/status") => {
            let state = daemon.sessions.list().await;
            let network_status = {
                let network = daemon.network.lock().await;
                network
                    .as_ref()
                    .map(|server| server.status(daemon.network_config.keep_alive))
                    .unwrap_or_else(|| json!({"enabled":false,"keepAlive":daemon.network_config.keep_alive}))
            };
            Json(json!({"running":true,"pid":std::process::id(),"protocol":PROTOCOL,"version":crate::build_info::cli_version(),"instanceId":daemon.descriptor.instance_id,"hostIdentity":daemon.host_identity,"idleTimeoutSeconds":600,"network":network_status,"sessions":state["sessions"],"historyCache":state["historyCache"]})).into_response()
        },
        ("POST", "/daemon/stop") => { daemon.shutdown.cancel(); Json(json!({"stopping":true})).into_response() },
        ("POST", "/daemon/software-update/commit") => {
            if !daemon.sessions.software_updates.is_running() { return error(StatusCode::CONFLICT, "No software update is pending"); }
            match daemon.sessions.commit_software_update().await {
                Ok(()) => { daemon.shutdown.cancel(); Json(json!({"stopping":true})).into_response() },
                Err(cause) => error(StatusCode::CONFLICT, &format!("{cause:#}")),
            }
        },
        ("POST", "/daemon/software-update/abort") => {
            daemon.sessions.resume_software_update().await;
            daemon.sessions.software_updates.aborted().await;
            Json(json!({"resumed":true})).into_response()
        },
        ("POST", "/daemon/prepare-update") => {
            match daemon.sessions.prepare_update().await {
                Ok(()) => { daemon.shutdown.cancel(); Json(json!({"stopping":true})).into_response() },
                Err(cause) => error(StatusCode::CONFLICT, &format!("{cause:#}")),
            }
        },
        ("GET", "/daemon/sessions") => Json(daemon.sessions.list().await).into_response(),
        ("POST", "/daemon/sessions/open" | "/daemon/sessions/close") => {
            let opening = request.uri().path().ends_with("/open");
            let result = async {
                let bytes = tokio::select! { result = axum::body::to_bytes(request.into_body(), 64 * 1024) => result?, _ = daemon.shutdown.cancelled() => bail!("Daemon is stopping") };
                let input: Value = serde_json::from_slice(&bytes)?;
                if opening {
                    let directory = std::path::Path::new(input["directory"].as_str().context("Project directory required")?);
                    let network = input["network"].as_bool();
                    if let Some(enabled) = network { daemon.set_network(enabled).await?; }
                    let session = if input["browser"] == true {
                        daemon.sessions.open_browser(directory, input["captureProbe"] == true).await?
                    } else { daemon.sessions.open_with_options(directory, input["captureProbe"] == true, input["autoBrowser"] != false, input["announce"] == true).await? };
                    match network {
                        Some(enabled) => daemon.open_receipt(session, enabled).await,
                        None => Ok(session),
                    }
                } else { daemon.sessions.close(input["sessionId"].as_str().context("Session ID required")?, input["keepStudio"] == true).await }
            }.await;
            match result {
                Ok(value) => Json(value).into_response(),
                Err(cause) => (StatusCode::CONFLICT, Json(super::errors::response(&cause))).into_response(),
            }
        },
        _ => error(StatusCode::NOT_FOUND, "Not found"),
    }
}

fn standard_preview_path(path: &str) -> Option<(&str, &str)> {
    let path = path.strip_prefix("/s/")?;
    let (token, rest) = path.split_once('/')?;
    if token.is_empty() { return None; }
    let route = &path[token.len()..];
    (rest.starts_with("preview/") || rest.starts_with("build/") || rest.starts_with("platform/") || rest.starts_with("prebuilt/")).then_some((token, route))
}

fn is_single_origin_preview_route(path: &str) -> bool {
    standard_preview_path(path).is_some_and(|(_, route)| {
        route.starts_with("/preview/") && !route.starts_with("/preview/frame/")
    })
}

struct Registration {
    path: PathBuf,
    instance_id: String,
}
impl Drop for Registration {
    fn drop(&mut self) {
        if files::json(&self.path)
            .ok()
            .is_some_and(|value| value["instanceId"] == self.instance_id)
        {
            let _ = fs::remove_file(&self.path);
        }
    }
}

pub async fn serve() -> Result<()> {
    super::process_guard::enable();
    let directory = directory()?;
    let lock = lock_file_in_private_directory(&directory.join("daemon.lock"))?;
    lock.try_lock_exclusive()
        .context("A daemon already owns this user directory")?;
    let listener = browser_listener_in(Some(&directory)).await?;
    let descriptor = Descriptor {
        protocol: PROTOCOL,
        version: crate::build_info::cli_version().into(),
        pid: std::process::id(),
        url: format!("http://{}", listener.local_addr()?),
        token: format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        ),
        instance_id: uuid::Uuid::new_v4().to_string(),
    };
    let shutdown = CancellationToken::new();
    let runtime = crate::runtime_resources::locate(Instant::now() + Duration::from_secs(120))?;
    let mut manager = super::session::Manager::new(
        runtime.root,
        descriptor.url.clone(),
    );
    manager.load_home_capability(&directory)?;
    let practice=directory.join("tutorial");
    if practice.is_dir() { fs::remove_dir_all(practice).context("Clean up abandoned tutorial")?; }
    *manager.entries.get_mut() = super::project_entries::ProjectEntries::load(recent_projects_file(&directory))?;
    let sessions = Arc::new(manager);
    let network_config = network::Config::from_env()?;
    let keep_alive = network_config.keep_alive;
    let auto_network = network_config.auto_enable_network();
    let host_identity = crate::bridge::runtime_identity().ok();
    let daemon = Arc::new(Daemon {
        host_identity,
        descriptor: descriptor.clone(),
        shutdown: shutdown.clone(),
        sessions: sessions.clone(),
        network_config,
        network: Default::default(),
    });
    if auto_network {
        daemon.set_network(true).await?;
    }
    let router = Router::new().route("/daemon/{*route}", any(control_route)).fallback(any(route)).with_state(daemon.clone());
    files::atomic_json(&directory.join("daemon.json"), &descriptor)?;
    let _registration = Registration {
        path: directory.join("daemon.json"),
        instance_id: descriptor.instance_id,
    };
    eprintln!(
        "Rust daemon ready: {} (pid {})",
        descriptor.url, descriptor.pid
    );
    let telemetry_shutdown = shutdown.clone();
    let telemetry_worker = tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(5));
        loop {
            tokio::select! {
                _ = telemetry_shutdown.cancelled() => break,
                _ = interval.tick() => crate::telemetry::start_uploader(),
            }
        }
    });
    let idle_sessions = sessions.clone();
    let idle_shutdown = shutdown.clone();
    let idle_worker = tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(5));
        loop {
            tokio::select! {
                _ = idle_shutdown.cancelled() => break,
                _ = interval.tick() => {
                    idle_sessions.software_updates.tick(&idle_sessions).await;
                    if !idle_sessions.software_updates.is_running() && idle_sessions.reap_idle_with_keep_alive(keep_alive).await { idle_shutdown.cancel(); break; }
                }
            }
        }
    });
    let cleanup_done = CancellationToken::new();
    let cleaned = cleanup_done.clone();
    let server = std::future::IntoFuture::into_future(axum::serve(listener, router).with_graceful_shutdown(async move {
        tokio::select! { _ = shutdown.cancelled() => {}, _ = crate::platform::termination() => {} }
        shutdown.cancel();
        let _ = daemon.set_network(false).await;
        sessions.shutdown().await;
        cleaned.cancel();
    }));
    tokio::pin!(server);
    tokio::select! {
        result = &mut server => result?,
        _ = cleanup_done.cancelled() => {
            if let Ok(result) = tokio::time::timeout(Duration::from_secs(5), &mut server).await { result?; }
        }
    }
    idle_worker.abort();
    telemetry_worker.abort();
    crate::telemetry::start_uploader();
    eprintln!("Rust daemon stopped");
    Ok(())
}

fn browser_port_allowed(port: u16) -> bool {
    port >= 1024 && !matches!(port, 1719 | 1720 | 1723 | 2049 | 3659 | 4045 | 5060 | 5061 | 6000 | 6566 | 6665..=6669 | 6697 | 10080)
}

async fn browser_listener_in(directory: Option<&std::path::Path>) -> Result<TcpListener> {
    let record = directory.map(|directory| directory.join("port.json"));
    if let Some(path) = &record {
        match fs::read(path) {
            Ok(bytes) => {
                let port: u16 = serde_json::from_slice(&bytes).context("Invalid MotionHarness port record")?;
                if !browser_port_allowed(port) { bail!("Stored MotionHarness port is not browser-compatible"); }
                return TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await
                    .map_err(|error| listener_failure(error, port));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    for _ in 0..128 {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await
            .map_err(|error| listener_failure(error, 0))?;
        if browser_port_allowed(listener.local_addr()?.port()) {
            if let Some(path) = &record { files::atomic_json(path, &listener.local_addr()?.port())?; }
            return Ok(listener);
        }
    }
    bail!("Could not allocate a browser-compatible loopback port; check the system's TCP ephemeral port range")
}

#[cfg(test)]
mod browser_port_tests {
    use super::*;

    #[test]
    fn preview_routes_do_not_expose_studio_or_daemon_controls() {
        assert_eq!(standard_preview_path("/s/token/preview/1"), Some(("token", "/preview/1")));
        assert_eq!(standard_preview_path("/s/token/build/1/frame.js"), Some(("token", "/build/1/frame.js")));
        assert_eq!(standard_preview_path("/s/token/prebuilt/standard/preview.js"), Some(("token", "/prebuilt/standard/preview.js")));
        for path in ["/s/token/api/state", "/s/token/api/studio/report", "/s/token/", "/daemon/status", "/projects/demo/token", "/s//preview/1"] {
            assert!(standard_preview_path(path).is_none(), "{path}");
        }
    }

    #[test]
    fn excludes_browser_protocol_ports_from_custom_ephemeral_ranges() {
        for port in [0, 1023, 1719, 1720, 1723, 2049, 3659, 4045, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080] {
            assert!(!browser_port_allowed(port), "restricted port {port}");
        }
        for port in [1024, 4046, 8000, 10081, 49152, 65535] { assert!(browser_port_allowed(port)); }
    }

    #[tokio::test]
    async fn restarts_reuse_the_port_and_report_conflicts_without_changing_it() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let first = browser_listener_in(Some(directory.path())).await?;
        let address = first.local_addr()?;
        assert!(browser_listener_in(Some(directory.path())).await.is_err());
        drop(first);
        let reopened = browser_listener_in(Some(directory.path())).await?;
        assert_eq!(reopened.local_addr()?, address);
        Ok(())
    }
    #[tokio::test]
    async fn bound_listener_is_browser_compatible_and_accepts_connections() -> Result<()> {
        let listener = browser_listener_in(None).await?;
        let address = listener.local_addr()?;
        assert!(address.ip().is_loopback());
        assert!(browser_port_allowed(address.port()));
        let client = tokio::net::TcpStream::connect(address).await?;
        let (server, _) = listener.accept().await?;
        drop((client, server));
        Ok(())
    }
}

#[cfg(test)]
mod connection_diagnostic_tests {
    use super::*;

    fn transport(kind: std::io::ErrorKind) -> ureq::Transport {
        match ureq::Error::from(std::io::Error::new(kind, "operating system detail")) {
            ureq::Error::Transport(error) => error,
            _ => unreachable!(),
        }
    }

    #[test]
    fn denied_connection_is_an_error_instead_of_an_absent_daemon() {
        let error = unavailable_probe(transport(std::io::ErrorKind::PermissionDenied)).unwrap_err();
        let message = format!("{error:#}");
        assert!(message.contains(LOCAL_NETWORK_PERMISSION_HELP));
        assert!(message.contains("operating system detail"));
    }

    #[test]
    fn transient_connections_still_allow_startup_and_stale_registration_recovery() {
        for kind in [std::io::ErrorKind::ConnectionRefused, std::io::ErrorKind::ConnectionReset,
            std::io::ErrorKind::TimedOut, std::io::ErrorKind::UnexpectedEof] {
            assert!(!unavailable_probe(transport(kind)).unwrap(), "{kind:?}");
        }
        assert!(unavailable_probe(transport(std::io::ErrorKind::InvalidInput)).is_err());
    }

    #[test]
    fn denied_listener_is_not_misreported_as_an_occupied_port() {
        let error = listener_failure(std::io::Error::from(std::io::ErrorKind::PermissionDenied), 12345);
        assert!(format!("{error:#}").contains(LOCAL_NETWORK_PERMISSION_HELP));
        assert!(!format!("{error:#}").contains("occupied"));
        let occupied = listener_failure(std::io::Error::from(std::io::ErrorKind::AddrInUse), 12345);
        assert!(format!("{occupied:#}").contains("port 12345 is occupied"));
    }

    #[test]
    fn startup_failure_returns_only_this_attempt_and_bounds_the_tail() -> Result<()> {
        let temporary = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../.tmp");
        fs::create_dir_all(&temporary)?;
        let directory = tempfile::tempdir_in(temporary)?;
        let path = directory.path().join("daemon.log");
        let old = "unrelated old startup failure\n";
        fs::write(&path, format!("{old}current startup failure\n"))?;
        let error = startup_failure(directory.path(), old.len() as u64, "Daemon exited during startup");
        let message = format!("{error:#}");
        assert!(!message.contains("unrelated old startup"));
        assert!(message.contains("current startup failure"));
        fs::write(&path, format!("{old}{}\nlast failure reason\n", "x".repeat(10000)))?;
        let message = format!("{:#}", startup_failure(directory.path(), old.len() as u64, "Daemon exited during startup"));
        assert!(message.contains("last failure reason"));
        assert!(message.len() < 2400);
        assert!(!message.contains("unrelated old startup"));
        Ok(())
    }

    #[test]
    fn probe_raw_distinguishes_compatible_version_mismatch_and_protocol_mismatch() -> Result<()> {
        use std::io::Write;
        let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
        let addr = listener.local_addr()?;
        let server = std::thread::spawn(move || {
            for _ in 0..3 {
                let Ok((mut stream, _)) = listener.accept() else { break; };
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf);
                let body = r#"{"running":true,"pid":4242,"instanceId":"inst-1"}"#;
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(response.as_bytes());
            }
        });
        let base = Descriptor {
            pid: 4242,
            url: format!("http://127.0.0.1:{}", addr.port()),
            token: "tok".into(),
            protocol: PROTOCOL,
            version: crate::build_info::cli_version().into(),
            instance_id: "inst-1".into(),
        };
        assert_eq!(probe_raw(&base)?, ProbeResult::Compatible);

        let old_version = Descriptor { version: "0.0.1-old".into(), ..base.clone() };
        assert_eq!(probe_raw(&old_version)?, ProbeResult::VersionMismatch);
        let err = format!("{:#}", incompatible_daemon_error(&old_version));
        assert!(err.contains("incompatible with this CLI") && err.contains("mh daemon stop"));

        let old_protocol = Descriptor { protocol: PROTOCOL + 1, ..base };
        assert_eq!(probe_raw(&old_protocol)?, ProbeResult::ProtocolMismatch);

        let _ = server.join();
        Ok(())
    }
}

pub fn command(args: &[String]) -> Result<()> {
    let operation = args.first().map(String::as_str).unwrap_or("status");
    if args.len() > 1 {
        bail!("Usage: mh daemon start|status|logs|stop");
    }
    let result = match operation {
        "start" => {
            let descriptor = ensure()?;
            request(&descriptor, "GET", "/daemon/status", None)?
        }
        "status" => match discover_any()? {
            Some(descriptor) => request(&descriptor, "GET", "/daemon/status", None)?,
            None => json!({"running":false}),
        },
        "stop" => match discover_any()? {
            Some(descriptor) => {
                stop_running_daemon(&descriptor, Instant::now() + Duration::from_secs(30))?;
                json!({"stopped":true})
            }
            None => json!({"stopped":true}),
        },
        "logs" => {
            let path = directory()?.join("daemon.log");
            let text = match fs::read_to_string(&path) {
                Ok(text) => text,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
                Err(error) => return Err(error.into()),
            };
            json!({"path":path,"lines":text.lines().rev().take(200).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>()})
        }
        _ => bail!("Usage: mh daemon start|status|logs|stop"),
    };
    crate::cli::output(&result)?;
    Ok(())
}
