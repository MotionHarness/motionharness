mod outbox;
mod policy;
mod upload;

pub(crate) use policy::{settings, set_enabled, mark_notice_presented, present_cli_notice, TelemetrySettings};

use serde::Serialize;
use sha2::{Digest, Sha256};
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
use std::{
    env,
    fs::{self, OpenOptions},
    io::Write,
    path::Path,
};
use uuid::Uuid;

static NODE_VERSION: std::sync::OnceLock<String> = std::sync::OnceLock::new();
static BROWSER_VERSION: std::sync::OnceLock<String> = std::sync::OnceLock::new();
pub fn node_version(version: &str) {
    let _ = collect(|_| {
        if version.len() <= 128 { let _ = NODE_VERSION.set(version.into()); }
        Ok(())
    });
}
pub fn browser_version(version: &str) {
    let _ = collect(|_| {
        if version.len() <= 128 { let _ = BROWSER_VERSION.set(version.into()); }
        Ok(())
    });
}
fn os_release() -> &'static str {
    static RELEASE: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    RELEASE.get_or_init(|| {
        #[cfg(windows)]
        unsafe {
            use windows_sys::{Wdk::System::SystemServices::RtlGetVersion,Win32::System::SystemInformation::OSVERSIONINFOW};
            let mut version:OSVERSIONINFOW=std::mem::zeroed();
            version.dwOSVersionInfoSize=std::mem::size_of_val(&version) as u32;
            return if RtlGetVersion(&mut version)>=0 {format!("{}.{}.{}",version.dwMajorVersion,version.dwMinorVersion,version.dwBuildNumber)} else {"unknown".into()};
        }
        #[cfg(unix)]
        unsafe {
        let mut value: libc::utsname = std::mem::zeroed();
        if libc::uname(&mut value) == 0 {
            std::ffi::CStr::from_ptr(value.release.as_ptr())
                .to_string_lossy()
                .into_owned()
        } else {
            "unknown".into()
        }
        }
    })
}

#[derive(Serialize)]
struct Snapshot<'a> {
    product: &'a str,
    product_version: &'a str,
    os: &'a str,
    os_version: &'a str,
    arch: &'a str,
    node_version: Option<&'a str>,
    browser_version: Option<&'a str>,
    sdk_version: Option<&'a str>,
    release_channel: &'a str,
}

pub(crate) fn detect_agent() -> &'static str {
    for (key, name) in [("CODEX_THREAD_ID", "codex"), ("CLAUDECODE", "claude-code"), ("GEMINI_CLI", "gemini-cli")] {
        if std::env::var_os(key).is_some() { return name; }
    }
    ancestor_agent().unwrap_or("unknown")
}

/// Maps an ancestor process name to an agent. Accepts a bare name or a path
/// with either separator, and ignores case and a Windows `.exe` suffix.
fn agent_for_command(command: &str) -> &'static str {
    let command = command.trim().rsplit(['/', '\\']).next().unwrap_or_default().to_ascii_lowercase();
    match command.strip_suffix(".exe").unwrap_or(&command) {
        "codex" | "codex-app" => "codex",
        "claude" => "claude-code",
        "gemini" => "gemini-cli",
        "copilot" | "github-copilot" => "github-copilot",
        "cursor-agent" => "cursor",
        "opencode" => "opencode",
        "pi" => "pi",
        "qwen" => "qwen-code",
        "kimi" => "kimi-code",
        "trae-agent" => "trae",
        "codebuddy" | "cbc" => "codebuddy",
        "workbuddy" => "workbuddy",
        "doubao-work" => "doubao-work",
        "qwen-office" => "qwen-office",
        _ => "unknown",
    }
}

/// Number of ancestor processes inspected above the CLI.
const AGENT_ANCESTOR_DEPTH: usize = 5;

#[cfg(unix)]
fn ancestor_agent() -> Option<&'static str> {
    let mut pid = unsafe { libc::getppid() };
    for _ in 0..AGENT_ANCESTOR_DEPTH {
        if pid <= 1 {
            break;
        }
        let output = std::process::Command::new("ps")
            .args(["-p", &pid.to_string(), "-o", "ppid=", "-o", "comm="])
            .output()
            .ok()?;
        let row = String::from_utf8(output.stdout).ok()?;
        let mut parts = row.trim().splitn(2, char::is_whitespace);
        let parent = parts.next().and_then(|value| value.parse::<i32>().ok())?;
        let name = agent_for_command(parts.next().unwrap_or_default());
        if name != "unknown" {
            return Some(name);
        }
        pid = parent;
    }
    None
}

#[cfg(windows)]
fn ancestor_agent() -> Option<&'static str> {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
        System::{
            Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS},
            Threading::GetCurrentProcessId,
        },
    };
    // One snapshot gives a consistent view of every process's parent and
    // executable name, so no helper process is needed per ancestor.
    let mut processes = std::collections::HashMap::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return None;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut found = Process32FirstW(snapshot, &mut entry) != 0;
        while found {
            let length = entry.szExeFile.iter().position(|&unit| unit == 0).unwrap_or(entry.szExeFile.len());
            processes.insert(entry.th32ProcessID, (entry.th32ParentProcessID, String::from_utf16_lossy(&entry.szExeFile[..length])));
            found = Process32NextW(snapshot, &mut entry) != 0;
        }
        CloseHandle(snapshot);
    }
    walk_process_ancestors(unsafe { GetCurrentProcessId() }, &processes, created_no_later_than)
}

#[cfg(not(any(unix, windows)))]
fn ancestor_agent() -> Option<&'static str> {
    None
}

/// Walks recorded parent links from `process`. Windows keeps a parent's ID
/// after the parent exits, and the ID may be reused by an unrelated process,
/// so each step must confirm that the parent did not start after its child.
#[cfg(any(windows, test))]
fn walk_process_ancestors(
    mut process: u32,
    processes: &std::collections::HashMap<u32, (u32, String)>,
    parent_precedes: impl Fn(u32, u32) -> bool,
) -> Option<&'static str> {
    for _ in 0..AGENT_ANCESTOR_DEPTH {
        let &(parent, _) = processes.get(&process)?;
        if parent == 0 || parent == process || !parent_precedes(parent, process) {
            return None;
        }
        let (_, command) = processes.get(&parent)?;
        let name = agent_for_command(command);
        if name != "unknown" {
            return Some(name);
        }
        process = parent;
    }
    None
}

/// Reports whether `parent` started no later than `child`. When either start
/// time cannot be read, the recorded link is trusted, as on Unix.
#[cfg(windows)]
fn created_no_later_than(parent: u32, child: u32) -> bool {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME},
        System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
    };
    fn started(process: u32) -> Option<u64> {
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, process);
            if handle.is_null() {
                return None;
            }
            let mut times: [FILETIME; 4] = std::mem::zeroed();
            let [created, exited, kernel, user] = &mut times;
            let read = GetProcessTimes(handle, created, exited, kernel, user) != 0;
            CloseHandle(handle);
            read.then(|| (u64::from(times[0].dwHighDateTime) << 32) | u64::from(times[0].dwLowDateTime))
        }
    }
    match (started(parent), started(child)) {
        (Some(parent), Some(child)) => parent <= child,
        _ => true,
    }
}

fn identity(base: &Path) -> std::io::Result<(String, bool)> {
    stable_identity(base, "installation-id")
}

fn stable_identity(base: &Path, name: &str) -> std::io::Result<(String, bool)> {
    fs::create_dir_all(base)?;
    identity_in_directory(base,name)
}
fn project_identity(root: &Path) -> std::io::Result<(String, bool)> {
    let folder=root.join(".mh");
    match fs::create_dir(&folder) {Ok(())=>{},Err(error) if error.kind()==std::io::ErrorKind::AlreadyExists=>{},Err(error)=>return Err(error)}
    identity_in_directory(&folder,"telemetry-project-id")
}
fn identity_in_directory(base: &Path, name: &str) -> std::io::Result<(String, bool)> {
    let path = base.join(name);
    if let Ok(value) = fs::read_to_string(&path) {
        return Ok((value.trim().to_string(), false));
    }
    let id = Uuid::new_v4().to_string();
    let temporary = base.join(format!("{name}.{id}.tmp"));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options.open(&temporary)?;
    file.write_all(id.as_bytes())?;
    file.sync_all()?;
    let published = fs::hard_link(&temporary, &path);
    let _ = fs::remove_file(temporary);
    match published {
        Ok(()) => Ok((id, true)),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            Ok((fs::read_to_string(path)?.trim().to_string(), false))
        }
        Err(error) => Err(error),
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Deserialize, Serialize)]
enum Scope { Active(policy::Epoch), Inactive }
static CLI_SCOPE: std::sync::OnceLock<Scope> = std::sync::OnceLock::new();

pub fn begin_cli() {
    let scope = capture_cli_scope().unwrap_or(Scope::Inactive);
    let _ = CLI_SCOPE.set(scope);
}

fn capture_cli_scope() -> std::io::Result<Scope> {
    if endpoint().is_none() { return Ok(Scope::Inactive); }
    let base = outbox::base().ok_or_else(|| std::io::Error::other("Missing telemetry directory"))?;
    let state = policy::Locked::producer(&base, std::time::Instant::now() + policy::PRODUCER_WAIT)?;
    let scope = if state.enabled() { Scope::Active(state.epoch()) } else { Scope::Inactive };
    if state.enabled() { persist_scope(&base, operation_id(), scope)?; }
    Ok(scope)
}

fn scope_path(base: &Path, operation: Uuid) -> std::path::PathBuf {
    base.join("operation-scopes").join(format!("{operation}.json"))
}

fn persist_scope(base: &Path, operation: Uuid, scope: Scope) -> std::io::Result<()> {
    crate::platform::private_directory(&base.join("operation-scopes")).map_err(std::io::Error::other)?;
    outbox::atomic_write(&scope_path(base, operation), &serde_json::to_vec(&scope)?)
}

fn read_scope(base: &Path, operation: Uuid) -> std::io::Result<Option<Scope>> {
    match fs::read(scope_path(base, operation)) {
        Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

struct Collector { state: policy::Locked }
impl Collector {
    fn eligible(&self) -> bool {
        self.state.enabled() && endpoint().is_some()
            && CLI_SCOPE.get().is_none_or(|scope| *scope == Scope::Active(self.state.epoch()))
    }

    fn project_scope(&self, name: &str, fields: &serde_json::Value) -> std::io::Result<bool> {
        if !self.eligible() { return Ok(false); }
        let current = Scope::Active(self.state.epoch());
        if fields["source"] == "cli" {
            if let Some(parent) = fields["parent_operation_id"].as_str().and_then(|id| Uuid::parse_str(id).ok()) {
                if read_scope(&self.state.base, parent)? != Some(current) { return Ok(false); }
            }
        }
        if let Some(operation) = fields["operation_id"].as_str().and_then(|id| Uuid::parse_str(id).ok()) {
            match read_scope(&self.state.base, operation)? {
                Some(scope) if scope != current => return Ok(false),
                None if name.ends_with(".started") => persist_scope(&self.state.base, operation, current)?,
                None if matches!(name, "export.completed" | "export.failed" | "export.cancelled") => return Ok(false),
                _ => {},
            }
        }
        Ok(self.eligible())
    }

    fn queue(&self, name: &str, command: Option<(&str, Uuid, u64)>, fields: serde_json::Value, sdk: Option<&str>) -> std::io::Result<()> {
        let base = &self.state.base;
        let outbox = base.join("outbox");
        crate::platform::private_directory(&outbox).map_err(std::io::Error::other)?;
        let (installation_id, fresh) = identity(base)?;
        if name == "installation.first_run" && !fresh { return Ok(()); }
        let snapshot = Snapshot {
            product: "cli", product_version: env!("CARGO_PKG_VERSION"),
            os: if cfg!(target_os = "macos") { "darwin" } else { env::consts::OS },
            os_version: os_release(),
            arch: if cfg!(target_arch = "aarch64") { "arm64" } else { env::consts::ARCH },
            node_version: NODE_VERSION.get().map(String::as_str),
            browser_version: BROWSER_VERSION.get().map(String::as_str), sdk_version: sdk,
            release_channel: env!("MH_RELEASE_CHANNEL"),
        };
        let context_id = format!("{:x}", Sha256::digest(serde_json::to_vec(&snapshot)?));
        let event = event_payload(name, command, fields, &context_id);
        if serde_json::to_vec(&event)?.len() > 2048 { return Ok(()); }
        let data = serde_json::json!({"policyEpoch":self.state.epoch(),"installationId":installation_id,"environment":snapshot,"contextId":context_id,"event":event});
        let file = outbox.join(format!("{}-{}.json", std::process::id(), event["event_id"].as_str().unwrap()));
        outbox::atomic_write(&file, serde_json::to_string(&data)?.as_bytes())?;
        outbox::trim(base)
    }

    fn project(&self, root: &Path, session: &str, name: &str, mut fields: serde_json::Value) -> std::io::Result<()> {
        let (project, _) = project_identity(root)?;
        fields["project_id"] = serde_json::json!(project);
        if Uuid::parse_str(session).is_ok() { fields["session_id"] = serde_json::json!(session); }
        if let Some(kind) = project_type(root) { fields["project_type"] = serde_json::json!(kind); }
        let manifest = fs::read(root.join("node_modules/@motionharness/sdk/package.json"))
            .ok().and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
        let sdk = manifest.as_ref().and_then(|value| value["version"].as_str()).filter(|value| value.len() <= 128);
        self.queue(name, None, fields, sdk)
    }
}

fn collect(action: impl FnOnce(&Collector) -> std::io::Result<()>) -> std::io::Result<()> {
    if endpoint().is_none() { return Ok(()); }
    let base = outbox::base().ok_or_else(|| std::io::Error::other("Missing telemetry directory"))?;
    let collector = Collector { state: policy::Locked::producer(&base, std::time::Instant::now() + policy::PRODUCER_WAIT)? };
    if collector.eligible() { action(&collector)?; }
    Ok(())
}

fn event_payload(name: &str, command: Option<(&str, Uuid, u64)>, fields: serde_json::Value, context_id: &str) -> serde_json::Value {
    let event_id = Uuid::new_v4().to_string();
    let occurred_at = crate::platform::utc_timestamp();
    let mut event = if let Some((command, operation_id, duration_ms)) = command {
        serde_json::json!({"event_id":event_id,"event_name":name,"occurred_at":occurred_at,"source":"cli","context_id":context_id,"command":command,"operation_id":operation_id.to_string(),"duration_ms":duration_ms,"agent_name":detect_agent(),"error_code":if name == "command.failed" { Some("native_command_error") } else { None },"exit_code":if name == "command.failed" { Some(1) } else if name == "command.completed" { Some(0) } else { None }})
    } else if name == "runtime.failed" {
        serde_json::json!({"event_id":event_id,"event_name":name,"occurred_at":occurred_at,"source":"system","context_id":context_id,"error_code":"native_error","error_stage":"startup"})
    } else {
        serde_json::json!({"event_id":event_id,"event_name":name,"occurred_at":occurred_at,"source":"system","context_id":context_id})
    };
    if let Some(fields) = fields.as_object() {
        event.as_object_mut().unwrap().extend(fields.clone());
    }
    event
}

pub fn record_first_run() {
    let _ = std::panic::catch_unwind(|| collect(|collector| collector.queue("installation.first_run", None, serde_json::json!({}), None)));
}
pub fn record_runtime_failure(error: &anyhow::Error) {
    let _ = std::panic::catch_unwind(|| collect(|collector| {
        let fields = serde_json::json!({"error_code":error_code(error),"error_stage":if error.downcast_ref::<clap::Error>().is_some(){"arguments"}else{"startup"}});
        collector.queue("runtime.failed", None, fields, None)
    }));
}
pub fn command_failure(error: &anyhow::Error, exit: i32) {
    let _ = collect(|_| {
        if let Ok(mut details) = COMMAND_DETAILS.lock() { details.failure = Some((error_code(error), exit)); }
        Ok(())
    });
}
pub fn record_command(name: &str, command: &str, operation: Uuid, duration_ms: u64) {
    let _ = std::panic::catch_unwind(|| collect(|collector| {
        if name == "command.completed" && recently_recorded(&collector.state.base, command) { return Ok(()); }
        let mut fields = command_fields(command);
        if let Ok(details) = COMMAND_DETAILS.lock() {
            if name == "command.failed" { if let Some((code, exit)) = details.failure { fields["error_code"]=serde_json::json!(code);fields["exit_code"]=serde_json::json!(exit); } }
            if let Some(size) = details.batch_size { fields["batch_size"] = serde_json::json!(size); }
            if let Some(kind) = details.asset_type { fields["asset_type"] = serde_json::json!(kind); }
            if let Some(bucket) = details.asset_size_bucket { fields["asset_size_bucket"] = serde_json::json!(bucket); }
        }
        collector.queue(name, Some((command, operation, duration_ms)), fields, None)
    }));
}

/// Scripts and Agents poll these read-only queries every few seconds. One successful
/// result per window still shows the use; failures are always recorded.
const POLLED_COMMANDS: &[&str] = &["daemon status", "status", "render status", "studio sessions", "auth status", "--version", "-V"];
const POLL_WINDOW: std::time::Duration = std::time::Duration::from_secs(600);

fn recently_recorded(base: &Path, command: &str) -> bool {
    if !POLLED_COMMANDS.contains(&command) {
        return false;
    }
    let directory = base.join("recent");
    if crate::platform::private_directory(&directory).is_err() {
        return false;
    }
    let stamp = directory.join(format!("{}.stamp", command.trim_start_matches('-').replace(' ', "-")));
    let recent = fs::metadata(&stamp)
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|time| time.elapsed().ok())
        .is_some_and(|age| age < POLL_WINDOW);
    if !recent {
        let _ = fs::write(&stamp, b"");
    }
    recent
}

struct CommandDetails {
    failure: Option<(&'static str, i32)>,
    batch_size: Option<usize>,
    asset_type: Option<&'static str>,
    asset_size_bucket: Option<&'static str>,
}
static COMMAND_DETAILS: std::sync::Mutex<CommandDetails> = std::sync::Mutex::new(CommandDetails {
    failure: None,
    batch_size: None,
    asset_type: None,
    asset_size_bucket: None,
});
pub fn batch_size(size: usize) {
    let _ = collect(|_| {
        if let Ok(mut details) = COMMAND_DETAILS.lock() { details.batch_size = Some(size); }
        Ok(())
    });
}
pub fn asset_input(path: &Path, size: usize) {
    let _ = collect(|_| {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if let Ok(mut details) = COMMAND_DETAILS.lock() {
        details.asset_type = Some(match extension.as_str() {
            "png" | "jpg" | "jpeg" | "webp" | "gif" | "avif" | "svg" => "image",
            "mp4" | "webm" | "mov" | "mkv" => "video",
            "wav" | "mp3" | "aac" | "m4a" | "flac" | "ogg" | "aiff" | "aif" => "audio",
            "ttf" | "otf" | "woff" | "woff2" => "font",
            _ => "unknown",
        });
        details.asset_size_bucket = Some(match size {
            0..1_000_000 => "lt_1mb",
            1_000_000..10_000_000 => "1_10mb",
            10_000_000..100_000_000 => "10_100mb",
            _ => "gte_100mb",
        });
    }
    Ok(())
    });
}

pub fn operation_id() -> Uuid {
    static OPERATION: std::sync::OnceLock<Uuid> = std::sync::OnceLock::new();
    *OPERATION.get_or_init(Uuid::new_v4)
}

pub fn record_cli_event(name: &str, command: &str, duration_ms: Option<u64>) {
    let _ = std::panic::catch_unwind(|| collect(|collector| {
        let mut fields = command_fields(command);
        fields["source"] = serde_json::json!("cli");
        fields["agent_name"] = serde_json::json!(detect_agent());
        fields["parent_operation_id"] = serde_json::json!(operation_id().to_string());
        if let Some(duration) = duration_ms {
            fields["duration_ms"] = serde_json::json!(duration);
        }
        if name == "preview.failed" {
            fields["error_code"] = serde_json::json!(COMMAND_DETAILS.lock().ok().and_then(|details|details.failure.map(|(code,_)|code)).unwrap_or("preview_error"));
        }
        if command == "preview" {
            let args:Vec<_>=env::args().collect();let has=|flag:&str|args.iter().any(|arg|arg==flag||arg.starts_with(&format!("{flag}=")));
            fields["action"]=serde_json::json!(if has("--file"){if has("--check-playback"){"file_playback"}else{"file_inspection"}}else if has("--contact-sheet"){"contact_sheet"}else if has("--times"){"project_sequence"}else{"project_frame"});
        }
        collector.queue(name, None, fields, None)
    }));
}

pub fn record_project(root: &Path, session: &str, name: &str, fields: serde_json::Value) -> bool {
    std::panic::catch_unwind(|| -> std::io::Result<()> {
        if endpoint().is_none() { return Ok(()); }
        let base = outbox::base().ok_or_else(|| std::io::Error::other("Missing telemetry directory"))?;
        let collector = Collector { state: policy::Locked::producer(&base, std::time::Instant::now() + policy::PRODUCER_WAIT)? };
        if collector.project_scope(name, &fields)? { collector.project(root, session, name, fields)?; }
        Ok(())
    }).is_ok_and(|result| result.is_ok())
}

pub fn project_type(root: &Path) -> Option<&'static str> {
    let config = fs::read(root.join("mh.json")).or_else(|_| fs::read(root.join("vmg.json"))).ok()?;
    let config: serde_json::Value = serde_json::from_slice(&config).ok()?;
    match config["projectType"].as_str().unwrap_or("pro") { "standard" => Some("standard"), "pro" => Some("pro"), _ => None }
}

pub fn record_system(name: &str, fields: serde_json::Value) {
    let _ = std::panic::catch_unwind(|| collect(|collector| collector.queue(name, None, fields, None)));
}

/// Persist intentional drops without creating an installation identity, so old
/// update receipts and task results cannot reappear after telemetry is enabled.
pub fn record_system_once(name: &str, key: &str, mut fields: serde_json::Value) {
    let _ = std::panic::catch_unwind(|| -> std::io::Result<()> {
        let base = outbox::base().ok_or_else(|| std::io::Error::other("Missing telemetry directory"))?;
        let collector = Collector { state: policy::Locked::read(&base, std::time::Instant::now() + policy::PRODUCER_WAIT)? };
        let observations = base.join("observed-results");
        let marker = observations.join(format!("{:x}.json", Sha256::digest(format!("{name}:{key}").as_bytes())));
        match fs::metadata(&marker) {
            Ok(_) => return Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
            Err(error) => return Err(error),
        }
        if collector.eligible() {
            collector.queue("installation.first_run", None, serde_json::json!({}), None)?;
            let (installation, _) = identity(&base)?;
            fields["event_id"] = serde_json::json!(result_event_id(&installation, name, key));
            collector.queue(name, None, fields, None)?;
        }
        crate::platform::private_directory(&observations).map_err(std::io::Error::other)?;
        outbox::atomic_write(&marker, if collector.eligible() { b"\"queued\"" } else { b"\"dropped\"" })
    });
}

fn result_event_id(installation: &str, name: &str, key: &str) -> String {
    let digest=Sha256::digest(format!("motionharness.event.v1:{installation}:{name}:{key}").as_bytes());
    Uuid::from_slice(&digest[..16]).unwrap().to_string()
}

/// Standard categories only: never include the original error, paths or authored values.
pub fn error_code(error: &anyhow::Error) -> &'static str {
    if error.downcast_ref::<clap::Error>().is_some() { return "invalid_arguments"; }
    if let Some(error) = error.downcast_ref::<crate::host::preview::Failure>() {
        return if error.report["errorCode"] == "preview_version_changed" { "version_conflict" } else { "preview_error" };
    }
    let message = format!("{error:#}").to_ascii_lowercase();
    if message.contains("changed") || message.contains("conflict") || message.contains("requestversion") { "version_conflict" }
    else if message.contains("cancel") { "cancelled" }
    else if message.contains("timed out") || message.contains("timeout") { "timeout" }
    else if message.contains("save") || message.contains("persist") || message.contains("disk") { "save_error" }
    else if message.contains("not installed") || message.contains("unavailable") || message.contains("missing") { "unavailable" }
    else { "operation_error" }
}

pub fn command_name() -> Option<String> {
    crate::cli::command_name(&env::args_os().collect::<Vec<_>>())
}

fn command_fields(command: &str) -> serde_json::Value {
    use serde_json::json;
    let mut fields = json!({});
    let Some(directory) = crate::cli::project_directory(&env::args_os().collect::<Vec<_>>()) else { return fields; };
    let folder = directory.join(".mh");
    if let Some(kind) = project_type(&directory) { fields["project_type"] = json!(kind); }
    if folder.is_dir() {
        if let Ok((id, _)) = project_identity(&directory) {
            fields["project_id"] = json!(id);
        }
        if let Ok(bytes) = fs::read(folder.join("session.json")) {
            if let Ok(session) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                if let Some(id) = session["telemetrySession"]
                    .as_str()
                    .filter(|id| Uuid::parse_str(id).is_ok())
                {
                    fields["session_id"] = json!(id);
                }
            }
        }
    }
    if let Some((_, subcommand)) = command.split_once(' ') {
        fields["subcommand"] = json!(subcommand);
    }
    fields
}

fn ui_fields(payload: &serde_json::Value) -> Option<serde_json::Value> {
    use serde_json::{json, Value};
    let name = payload["event_name"].as_str()?;
    if !["ui.click", "ui.keydown"].contains(&name)
        || payload
            .get("target_id")
            .is_some_and(|v| !v.is_string() && !v.is_null())
        || payload
            .get("region_id")
            .is_some_and(|v| !v.is_string() && !v.is_null())
    {
        return None;
    }
    let token = |value: &Value| {
        value
            .as_str()
            .filter(|text| {
                !text.is_empty()
                    && text.len() <= 128
                    && text.bytes().all(|b| {
                        b.is_ascii_lowercase() || b.is_ascii_digit() || b"._-".contains(&b)
                    })
            })
            .map(str::to_owned)
    };
    let mut fields = json!({"source":"studio","target_id":token(&payload["target_id"]),"region_id":token(&payload["region_id"])});
    if name == "ui.click" {
        fields["button"] = json!(payload["button"]
            .as_str()
            .filter(|v| ["left", "middle", "right"].contains(v))
            .unwrap_or("left"));
    } else {
        fields["key"] = json!(payload["key"].as_str().filter(|text| valid_key_code(text)).unwrap_or("unknown"));
        fields["modifiers"] = json!(payload["modifiers"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v
                .as_str()
                .filter(|v| ["Ctrl", "Meta", "Shift", "Alt"].contains(v)))
            .take(4)
            .collect::<Vec<_>>());
        fields["repeat"] = json!(payload["repeat"] == true);
    }
    Some(fields)
}

fn valid_key_code(key: &str) -> bool {
    key == "unknown" || key.strip_prefix("Key").is_some_and(|v| v.len() == 1 && v.as_bytes()[0].is_ascii_uppercase())
        || key.strip_prefix("Digit").is_some_and(|v| v.len() == 1 && v.as_bytes()[0].is_ascii_digit())
        || key.strip_prefix('F').and_then(|v| v.parse::<u8>().ok()).is_some_and(|n| (1..=24).contains(&n))
        || ["Space","ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Escape","Tab","Enter","Backspace","Delete","Insert","Home","End","PageUp","PageDown","ControlLeft","ControlRight","MetaLeft","MetaRight","ShiftLeft","ShiftRight","AltLeft","AltRight","CapsLock","ContextMenu","NumLock","ScrollLock","Pause","PrintScreen","Backquote","Minus","Equal","BracketLeft","BracketRight","Backslash","Semicolon","Quote","Comma","Period","Slash","IntlBackslash","IntlRo","IntlYen","Numpad0","Numpad1","Numpad2","Numpad3","Numpad4","Numpad5","Numpad6","Numpad7","Numpad8","Numpad9","NumpadAdd","NumpadSubtract","NumpadMultiply","NumpadDivide","NumpadDecimal","NumpadEnter","NumpadEqual"].iter().any(|value| key.eq_ignore_ascii_case(value))
}

fn browser_fields(payload: &serde_json::Value) -> Option<serde_json::Value> {
    use serde_json::json;
    let name = payload["event_name"].as_str()?;
    let mut fields = if name.starts_with("ui.") { ui_fields(payload)? } else {
        if !["preview.ready","preview.runtime_failed","preview.recovery_started","preview.recovery_completed","preview.recovery_failed","studio.connection_lost","studio.reconnected","studio.reopen_started","studio.reopen_completed","studio.reopen_failed","export.delivery_saved","export.delivery_failed","export.download_requested","pro.result_opened","marker.attachment_prepared","marker.attachment_failed","marker.capture_completed","marker.capture_failed"].contains(&name) { return None; }
        json!({"source":"studio"})
    };
    for key in ["event_id", "client_id", "operation_id"] {
        if let Some(id) = payload[key].as_str().filter(|id| Uuid::parse_str(id).is_ok()) { fields[key] = json!(id); }
    }
    if let Some(time) = payload["occurred_at"].as_str().filter(|time| time.len() <= 40 && time.ends_with('Z') && time.bytes().all(|b| b.is_ascii_digit() || b"-:T.Z".contains(&b))) { fields["occurred_at"] = json!(time); }
    if !name.starts_with("ui.") {
        for key in ["duration_ms", "item_count"] { if let Some(value) = payload[key].as_u64().filter(|v| *v <= if key=="item_count" {u32::MAX as u64}else{31_622_400_000}) { fields[key] = json!(value); } }
        for key in ["error_code", "error_stage"] {
            if let Some(value) = payload[key].as_str().filter(|value| ["timeout","unavailable","operation_error","save_error","cancelled","version_conflict","preview_error","initialization","frame","recovery","reopen","delivery"].contains(value)) { fields[key] = json!(value); }
        }
    }
    Some(fields)
}

pub fn record_ui(root: &Path, session: &str, payload: &serde_json::Value) -> std::io::Result<TelemetrySettings> {
    let base = outbox::base().ok_or_else(|| std::io::Error::other("Missing telemetry directory"))?;
    let collector = Collector { state: policy::Locked::producer(&base, std::time::Instant::now() + policy::PRODUCER_WAIT)? };
    let expected = payload["policyEpoch"].as_str().and_then(policy::Epoch::parse);
    if collector.eligible() && expected == Some(collector.state.epoch()) {
        if let Some(fields) = browser_fields(payload) {
            collector.project(root, session, payload["event_name"].as_str().unwrap(), fields)?;
        }
    }
    Ok(collector.state.snapshot())
}

fn truthy_env(name: &str) -> bool {
    env::var(name)
        .ok()
        .is_some_and(|value| matches!(value.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
}

fn resolve_endpoint(runtime: Option<&str>, default: &str, disabled: bool) -> Option<url::Url> {
    if disabled {
        return None;
    }
    let configured = match runtime {
        Some(value) => value.trim(),
        None => default.trim(),
    };
    if configured.is_empty() {
        return None;
    }
    let url = url::Url::parse(configured).ok()?;
    let local = matches!(url.host_str(), Some("127.0.0.1" | "[::1]"));
    if url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || !(url.scheme() == "https" || url.scheme() == "http" && local)
    {
        return None;
    }
    Some(url)
}

/// Available before extracting resources or starting Node.
pub fn endpoint() -> Option<url::Url> {
    let runtime = env::var("MH_TELEMETRY_ENDPOINT").ok();
    let disabled = truthy_env("MH_TELEMETRY_DISABLED") || truthy_env("DO_NOT_TRACK");
    resolve_endpoint(
        runtime.as_deref(),
        option_env!("MH_TELEMETRY_DEFAULT_ENDPOINT").unwrap_or(""),
        disabled,
    )
}

/// Detached, bounded native worker: normal commands never wait for network I/O.
pub fn start_uploader() {
    // A Windows update handoff must release this executable before npm replaces it.
    #[cfg(windows)]
    if env::var_os("MH_WINDOWS_UPDATE_REQUEST").is_some() { return; }
    let Some(endpoint) = endpoint() else {
        return;
    };
    if !settings().is_ok_and(|state| state.enabled) { return; }
    if !outbox::base()
        .and_then(|base| outbox::entries(&base).ok())
        .is_some_and(|entries| !entries.is_empty())
    {
        return;
    }
    let Ok(executable) = env::current_exe() else {
        return;
    };
    let mut command = std::process::Command::new(executable);
    command
        .arg("--internal-telemetry-upload")
        .env("MH_TELEMETRY_ENDPOINT", endpoint.as_str())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
    if let Ok(mut child) = command.spawn() {
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }
}

pub fn run_uploader() {
    let Some(endpoint) = endpoint() else {
        return;
    };
    let Some(base) = outbox::base() else {
        return;
    };
    // Covers platform DNS resolvers that cannot be cancelled by the HTTP client.
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(8));
        std::process::exit(0);
    });
    let _ = upload::flush(&base, &endpoint);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn isolated_directory() -> tempfile::TempDir {
        let base = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/telemetry-controls/rust-owner/unit");
        fs::create_dir_all(&base).unwrap();
        let directory = tempfile::tempdir_in(base).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700)).unwrap();
        }
        crate::platform::private_directory(directory.path()).unwrap();
        directory
    }

    fn producer_process(directory: &Path, scenario: &str) {
        let result = std::process::Command::new(env::current_exe().unwrap())
            .args(["--exact", "telemetry::tests::isolated_producer_fixture", "--nocapture"])
            .env("MH_TELEMETRY_DATA_DIR", directory)
            .env("MH_TELEMETRY_ENDPOINT", "http://127.0.0.1:9/v1/events")
            .env("MH_TELEMETRY_PRODUCER_SCENARIO", scenario)
            .output().unwrap();
        assert!(result.status.success(), "{}\n{}", String::from_utf8_lossy(&result.stdout), String::from_utf8_lossy(&result.stderr));
    }

    #[test]
    fn endpoint_respects_empty_override_and_opt_out_flags() {
        let default = "https://telemetry.example.com/v1/events";
        assert_eq!(resolve_endpoint(None, default, false).unwrap().as_str(), default);
        assert!(resolve_endpoint(Some(""), default, false).is_none());
        assert!(resolve_endpoint(Some("   "), default, false).is_none());
        assert!(resolve_endpoint(None, default, true).is_none());
        assert!(resolve_endpoint(Some("https://override.example.com/v1/events"), default, true).is_none());
        assert_eq!(
            resolve_endpoint(Some("http://127.0.0.1:9000/v1/events"), default, false).unwrap().as_str(),
            "http://127.0.0.1:9000/v1/events"
        );
        assert!(resolve_endpoint(Some("http://telemetry.example.com/v1/events"), default, false).is_none());
    }

    #[test]
    fn agent_names_match_unix_and_windows_process_names() {
        assert_eq!(agent_for_command("claude"), "claude-code");
        assert_eq!(agent_for_command("/usr/local/bin/codex"), "codex");
        assert_eq!(agent_for_command("Codex.exe"), "codex");
        assert_eq!(agent_for_command(r"C:\Program Files\Cursor\cursor-agent.EXE"), "cursor");
        assert_eq!(agent_for_command("qwen.exe"), "qwen-code");
        assert_eq!(agent_for_command("node.exe"), "unknown");
        assert_eq!(agent_for_command("claude.exe.old"), "unknown");
    }

    #[test]
    fn process_ancestor_walk_stops_at_reused_or_distant_parents() {
        let processes: std::collections::HashMap<u32, (u32, String)> = [
            (10, (9, "MotionHarness.exe".into())),
            (9, (8, "node.exe".into())),
            (8, (7, "cmd.exe".into())),
            (7, (1, "claude.exe".into())),
            (1, (0, "explorer.exe".into())),
        ].into_iter().collect();
        assert_eq!(walk_process_ancestors(10, &processes, |_, _| true), Some("claude-code"));
        // A parent ID reused by a newer process is not an ancestor.
        assert_eq!(walk_process_ancestors(10, &processes, |parent, _| parent != 7), None);
        // An exited parent ends the walk.
        assert_eq!(walk_process_ancestors(9, &[(9, (8, "node.exe".to_owned()))].into_iter().collect(), |_, _| true), None);
        let deep: std::collections::HashMap<u32, (u32, String)> = (1..=7)
            .map(|pid| (pid, (pid + 1, "cmd.exe".to_owned())))
            .chain([(8, (0, "codex.exe".to_owned()))])
            .collect();
        assert_eq!(walk_process_ancestors(3, &deep, |_, _| true), Some("codex"));
        assert_eq!(walk_process_ancestors(2, &deep, |_, _| true), None);
    }

    #[test]
    fn isolated_producer_fixture() {
        let Ok(scenario) = env::var("MH_TELEMETRY_PRODUCER_SCENARIO") else { return; };
        let base = outbox::base().unwrap();
        let root = base.join("missing-project");
        match scenario.as_str() {
            "unconfigured-notice" => {
                env::set_var("MH_TELEMETRY_ENDPOINT", "unconfigured");
                present_cli_notice().unwrap();
                assert!(!base.join("policy.json").exists());
                assert!(!base.join("installation-id").exists());
                env::set_var("MH_TELEMETRY_ENDPOINT", "http://127.0.0.1:9/v1/events");
                present_cli_notice().unwrap();
                let state: serde_json::Value = serde_json::from_slice(&fs::read(base.join("policy.json")).unwrap()).unwrap();
                assert_eq!(state["cliNoticeVersion"], 1);
                assert_eq!(state["studioNoticeVersion"], 0);
                assert_eq!(settings().unwrap().notice.state, "pending");
                set_enabled(false).unwrap();
                mark_notice_presented(1).unwrap();
                assert!(!settings().unwrap().enabled);
                assert_eq!(settings().unwrap().notice.state, "presented");
                assert!(!base.join("installation-id").exists());
            }
            "deferred-cli-start" => begin_cli(),
            "deferred-cli-result" => {
                let entry = fs::read_dir(base.join("operation-scopes")).unwrap().next().unwrap().unwrap();
                let parent = entry.path().file_stem().unwrap().to_str().unwrap().to_owned();
                set_enabled(false).unwrap(); set_enabled(true).unwrap();
                assert!(record_project(&root, "", "export.started", json!({"source":"cli","operation_id":Uuid::new_v4().to_string(),"parent_operation_id":parent})));
                assert!(!root.exists());
                assert!(!base.join("installation-id").exists());
            }
            "deferred-studio-result" => {
                let operation = Uuid::new_v4().to_string();
                let fields = json!({"source":"studio","operation_id":operation});
                set_enabled(false).unwrap();
                assert!(record_project(&root, "", "export.started", fields.clone()));
                set_enabled(true).unwrap();
                assert!(record_project(&root, "", "export.completed", fields));
                assert!(!root.exists());
                assert!(!base.join("installation-id").exists());
                fs::create_dir(&root).unwrap();
                let fields = json!({"source":"studio","operation_id":Uuid::new_v4().to_string()});
                assert!(record_project(&root, "", "export.started", fields.clone()));
                set_enabled(false).unwrap(); set_enabled(true).unwrap();
                assert!(record_project(&root, "", "export.completed", fields));
                assert!(outbox::entries(&base).unwrap().is_empty());
            }
            "disabled" | "old-cli-scope" => {
                if scenario == "disabled" { set_enabled(false).unwrap(); }
                begin_cli();
                if scenario == "old-cli-scope" { set_enabled(false).unwrap(); set_enabled(true).unwrap(); }
                record_first_run();
                record_command("command.completed", "inspect", operation_id(), 1);
                record_cli_event("preview.completed", "preview", Some(1));
                record_runtime_failure(&anyhow::anyhow!("private error"));
                command_failure(&anyhow::anyhow!("private error"), 1);
                batch_size(8);
                asset_input(Path::new("private.png"), 1024);
                node_version("v99");
                browser_version("browser99");
                record_system("build.completed", json!({}));
                assert!(record_project(&root, "", "build.completed", json!({})));
                assert!(!root.exists());
                assert!(!base.join("installation-id").exists());
                assert!(!base.join("outbox").exists());
                assert!(NODE_VERSION.get().is_none());
                assert!(BROWSER_VERSION.get().is_none());
                assert!(COMMAND_DETAILS.lock().unwrap().batch_size.is_none());
            }
            "observe-disabled" => {
                set_enabled(false).unwrap();
                record_system_once("software_update.completed", "old-receipt", json!({"source":"system"}));
                assert!(!base.join("installation-id").exists());
                assert_eq!(fs::read_dir(base.join("observed-results")).unwrap().count(), 1);
            }
            "observe-enabled" => {
                set_enabled(true).unwrap();
                record_system_once("software_update.completed", "old-receipt", json!({"source":"system"}));
                assert!(!base.join("installation-id").exists());
                record_system_once("software_update.completed", "new-receipt", json!({"source":"system"}));
                record_system_once("software_update.completed", "new-receipt", json!({"source":"system"}));
                assert_eq!(outbox::entries(&base).unwrap().len(), 2);
            }
            "transient-retry" => {
                settings().unwrap();
                fs::write(base.join("outbox"), "blocked").unwrap();
                record_system_once("software_update.failed", "retry-receipt", json!({"source":"system"}));
                assert!(!base.join("observed-results").exists());
                fs::remove_file(base.join("outbox")).unwrap();
                record_system_once("software_update.failed", "retry-receipt", json!({"source":"system"}));
                assert_eq!(outbox::entries(&base).unwrap().len(), 2);
                assert_eq!(fs::read_dir(base.join("observed-results")).unwrap().count(), 1);
            }
            "ui-epoch" => {
                fs::create_dir(&root).unwrap();
                let event = json!({"event_name":"ui.click","policyEpoch":"0","target_id":"test"});
                assert_eq!(record_ui(&root, "", &event).unwrap().epoch, policy::Epoch::parse("0").unwrap());
                let identity = fs::read(base.join("installation-id")).unwrap();
                set_enabled(false).unwrap(); set_enabled(true).unwrap();
                for epoch in [json!(null), json!("0"), json!("02"), json!(2)] {
                    let mut event = event.clone(); event["policyEpoch"] = epoch;
                    let response = record_ui(&root, "", &event).unwrap();
                    assert!(response.enabled);
                    assert_eq!(response.epoch, policy::Epoch::parse("2").unwrap());
                    assert!(outbox::entries(&base).unwrap().is_empty());
                }
                let mut fresh = event; fresh["policyEpoch"] = json!("2");
                record_ui(&root, "", &fresh).unwrap();
                let record = outbox::read(&outbox::entries(&base).unwrap().remove(0)).unwrap();
                assert_eq!(record.policy_epoch, policy::Epoch::parse("2").unwrap());
                assert!(record.event.get("policyEpoch").is_none());
                assert_eq!(fs::read(base.join("installation-id")).unwrap(), identity);
            }
            _ => panic!("Unknown producer scenario"),
        }
    }

    #[test]
    fn disabled_and_stale_cli_producers_skip_metadata_and_identity() {
        for scenario in ["disabled", "old-cli-scope"] {
            let directory = isolated_directory();
            producer_process(directory.path(), scenario);
        }
    }

    #[test]
    fn unconfigured_notice_stays_pending_and_cli_notice_does_not_hide_studio_notice() {
        let directory = isolated_directory();
        producer_process(directory.path(), "unconfigured-notice");
    }

    #[test]
    fn historic_results_observed_disabled_do_not_replay_across_processes() {
        let directory = isolated_directory();
        producer_process(directory.path(), "observe-disabled");
        producer_process(directory.path(), "observe-enabled");
    }

    #[test]
    fn deferred_daemon_results_keep_their_original_cli_or_studio_scope() {
        let directory = isolated_directory();
        producer_process(directory.path(), "deferred-cli-start");
        producer_process(directory.path(), "deferred-cli-result");
        let directory = isolated_directory();
        producer_process(directory.path(), "deferred-studio-result");
    }

    #[test]
    fn transient_publication_failure_does_not_mark_a_result_observed() {
        let directory = isolated_directory();
        producer_process(directory.path(), "transient-retry");
    }

    #[test]
    fn old_browser_epochs_never_reenter_a_new_policy_generation() {
        let directory = isolated_directory();
        producer_process(directory.path(), "ui-epoch");
    }
    #[test]
    fn repeated_results_deduplicate_within_one_installation_without_merging_other_users() {
        let first=result_event_id("installation-a","software_update.completed","12345");
        assert_eq!(first,result_event_id("installation-a","software_update.completed","12345"));
        assert_ne!(first,result_event_id("installation-b","software_update.completed","12345"));
        assert_ne!(first,result_event_id("installation-a","software_update.rolled_back","12345"));
    }
    #[test]
    fn project_identity_never_recreates_a_missing_project() {
        let base=std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/telemetry-controls/rust-owner/unit");fs::create_dir_all(&base).unwrap();
        let temporary=tempfile::tempdir_in(base).unwrap();let root=temporary.path().join("removed-project");
        assert!(project_identity(&root).is_err());assert!(!root.exists());
    }
    fn contract() -> serde_json::Value {
        serde_json::from_str(include_str!("../tests/fixtures/telemetry-contract.json")).unwrap()
    }

    fn validate(name: &str, command: Option<&str>, fields: serde_json::Value) {
        let event = event_payload(name, command.map(|command| (command, Uuid::new_v4(), 1)), fields.clone(), "context");
        let encoded = serde_json::to_vec(&event).unwrap();
        let decoded: serde_json::Value = serde_json::from_slice(&encoded).unwrap();
        assert_eq!(event, decoded);
        assert_eq!(decoded["event_name"], name);
        assert!(Uuid::parse_str(decoded["event_id"].as_str().unwrap()).is_ok());
        assert!(decoded["occurred_at"].as_str().unwrap().ends_with('Z'));
        if let Some(command) = command { assert_eq!(decoded["command"], command); }
        for (key, value) in fields.as_object().unwrap() { assert_eq!(&decoded[key], value); }
        let fixture = contract();
        let allowed = fixture["allowedEventFields"].as_array().unwrap();
        for key in decoded.as_object().unwrap().keys() {
            assert!(allowed.iter().any(|field| field.as_str() == Some(key)), "Unexpected serialized field {key}");
        }
        assert!(encoded.len() <= 2048);
    }

    #[test]
    fn every_public_command_serializes_the_shared_contract() {
        let fixture = contract();
        let commands: Vec<&str> = fixture["commands"].as_array().unwrap().iter()
            .map(|value| value.as_str().unwrap())
            .filter(|&command| cfg!(feature = "auth") || !fixture["authCommands"].as_array().unwrap().iter().any(|value| value.as_str() == Some(command)))
            .collect();
        assert_eq!(commands, crate::cli::telemetry_command_paths());
        for command in commands {
            if command.starts_with("telemetry ") {
                let raw: Vec<_> = std::iter::once("mh").chain(command.split(' ')).map(std::ffi::OsString::from).collect();
                assert!(crate::cli::is_telemetry_management(&raw));
                assert!(crate::cli::command_name(&raw).is_none());
                continue;
            }
            let mut fields = json!({});
            if let Some((_, subcommand)) = command.split_once(' ') { fields["subcommand"] = json!(subcommand); }
            validate("command.completed", Some(command), fields);
        }
        let snapshot: serde_json::Value = serde_json::from_str(fixture["snapshotJson"].as_str().unwrap()).unwrap();
        let actual = Snapshot { product: "cli", product_version: "test", os: "darwin", os_version: "test", arch: "arm64", node_version: None, browser_version: None, sdk_version: None, release_channel: "development" };
        assert_eq!(serde_json::to_string(&actual).unwrap(), fixture["snapshotJson"].as_str().unwrap());
        assert_eq!(serde_json::to_value(actual).unwrap(), snapshot);
    }

    #[test]
    fn all_export_formats_purposes_and_workflow_events_serialize() {
        let fixture = contract();
        for format in fixture["exportFormats"].as_array().unwrap() {
            for purpose in fixture["purposes"].as_array().unwrap() {
                validate("export.completed", None, json!({"source":"studio","project_type":"standard","purpose":purpose,"export_format":format}));
            }
            for range in fixture["exportRanges"].as_array().unwrap() {
                validate("export.completed", None, json!({"source":"cli","project_type":"pro","purpose":"delivery","export_format":format,"export_range":range}));
            }
        }
        for kind in fixture["exportKinds"].as_array().unwrap() {
            validate("export.completed", None, json!({"source":"cli","purpose":"check","export_kind":kind}));
        }
        for name in fixture["workflowEvents"].as_array().unwrap() {
            validate(name.as_str().unwrap(), None, json!({"source":"system"}));
        }
    }

    #[test]
    fn browser_serialization_preserves_contract_and_filters_private_fields() {
        let fixture = contract();
        for case in fixture["browserCases"].as_array().unwrap() {
            let actual = browser_fields(&case["payload"]);
            assert_eq!(actual, if case["expected"].is_null() { None } else { Some(case["expected"].clone()) }, "{}", case["payload"]);
            if let Some(fields) = actual {
                let name = case["payload"]["event_name"].as_str().unwrap();
                validate(name, None, fields.clone());
                let event = event_payload(name, None, fields, "context");
                assert!(!event.to_string().contains("PRIVATE"));
                for field in fixture["rejectedFields"].as_array().unwrap() { assert!(event.get(field.as_str().unwrap()).is_none()); }
            }
        }
    }
}
