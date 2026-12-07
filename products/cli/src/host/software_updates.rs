//! Product updates live at user/installation scope, outside project documents.
//! A detached Node worker survives the host and owns replacement and recovery.
use super::{files, process, session::Manager, studio};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::{Arc, atomic::{AtomicBool, AtomicU64, Ordering}}, time::Duration};
use tokio::sync::{Mutex, RwLock};

const WORKER: &str = include_str!(concat!(env!("OUT_DIR"), "/software-update.mjs"));
const INTERVAL: u64 = 12 * 60 * 60 * 1000;
pub(super) const CUSTOM_INTERVAL: u64 = 5 * 60 * 1000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct UpdateSource {
    pub registry: Option<String>,
    pub tag: String,
}
impl Default for UpdateSource {
    fn default() -> Self {
        Self { registry: None, tag: "latest".into() }
    }
}
impl UpdateSource {
    pub(super) fn is_custom(&self) -> bool {
        self.registry.is_some() || self.tag != "latest"
    }
    pub(super) fn to_json(&self) -> Value {
        json!({
            "custom": self.is_custom(),
            "registry": self.registry,
            "tag": self.tag,
        })
    }
}
pub(super) fn is_prerelease(version: &str) -> bool {
    version.split('+').next().unwrap_or(version).contains('-')
}
pub(super) fn is_eligible_update(target: &str, current: &str, channel: &UpdateSource) -> Result<bool> {
    let order = super::updates::compare(target, current)?;
    if target == current {
        return Ok(false);
    }
    if channel.is_custom() {
        return Ok(true);
    }
    if is_prerelease(target) {
        return Ok(false);
    }
    Ok(order == std::cmp::Ordering::Greater || is_prerelease(current))
}
fn validate_registry(value: &str) -> Result<String> {
    let parsed = url::Url::parse(value).context("Update registry must be a valid HTTP or HTTPS URL")?;
    if !matches!(parsed.scheme(), "http" | "https")
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        bail!("Update registry must be an HTTP or HTTPS URL without credentials, query or fragment");
    }
    Ok(parsed.as_str().trim_end_matches('/').to_owned())
}
fn validate_tag(value: &str) -> Result<String> {
    if value.is_empty()
        || value.len() > 64
        || value.starts_with('.')
        || value.starts_with('-')
        || !value.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
        || !value.bytes().any(|byte| byte.is_ascii_alphabetic())
    {
        bail!("Update dist-tag must contain at least one letter and only ASCII letters, digits, '.', '_' or '-'");
    }
    Ok(value.to_owned())
}
fn source(path: &std::path::Path) -> UpdateSource {
    let stored = files::json(&path.join("channel.json")).unwrap_or(Value::Null);
    let registry = stored["registry"].as_str().and_then(|value| validate_registry(value).ok());
    let tag = stored["tag"].as_str().and_then(|value| validate_tag(value).ok()).unwrap_or_else(|| "latest".into());
    UpdateSource { registry, tag }
}
fn clear_cached_update_state(path: &std::path::Path) {
    for name in ["attempt.json", "report.json", "detected.json", "prepared.json", "result.json"] {
        let _ = std::fs::remove_file(path.join(name));
    }
}
fn write_source(path: &std::path::Path, registry: Option<&str>, tag: Option<&str>) -> Result<UpdateSource> {
    if registry.is_none() && tag.is_none() {
        bail!("Specify a registry URL or --tag");
    }
    let current = source(path);
    let next = UpdateSource {
        registry: match registry {
            Some(value) => Some(validate_registry(value)?),
            None => current.registry,
        },
        tag: match tag {
            Some(value) => validate_tag(value)?,
            None => current.tag,
        },
    };
    if next.is_custom() {
        files::atomic_json(&path.join("channel.json"), &next.to_json())?;
    } else {
        let _ = std::fs::remove_file(path.join("channel.json"));
    }
    clear_cached_update_state(path);
    Ok(next)
}
fn reset_source_at(path: &std::path::Path) -> Result<UpdateSource> {
    if path.join("channel.json").exists() {
        std::fs::remove_file(path.join("channel.json"))?;
    }
    clear_cached_update_state(path);
    Ok(UpdateSource::default())
}
pub(super) fn current_source() -> Result<UpdateSource> {
    Ok(source(&directory()?))
}
pub(crate) fn current_registry() -> Result<Option<String>> {
    Ok(current_source()?.registry)
}
pub(super) fn set_source(registry: Option<&str>, tag: Option<&str>) -> Result<UpdateSource> {
    write_source(&directory()?, registry, tag)
}
pub(super) fn reset_source() -> Result<UpdateSource> {
    reset_source_at(&directory()?)
}

pub struct Service {
    state: RwLock<Value>,
    check: Mutex<()>,
    preferences: Mutex<()>,
    seen: AtomicBool,
    busy: AtomicBool,
    last_attempt: AtomicU64,
}
impl Default for Service {
    fn default() -> Self {
        Self {
            state: RwLock::new(json!({"phase":"idle","currentVersion":env!("CARGO_PKG_VERSION"),"updateAvailable":false,"prepared":false,"installSupported":false})),
            check: Mutex::new(()), preferences: Mutex::new(()), seen: AtomicBool::new(false), busy: AtomicBool::new(false), last_attempt: AtomicU64::new(0),
        }
    }
}
fn directory() -> Result<PathBuf> {
    let base = match std::env::var_os("MH_SOFTWARE_UPDATE_DIR") {
        Some(path) => PathBuf::from(path),
        None => {
            #[cfg(not(mh_embedded))]
            { PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/software-updates") }
            #[cfg(mh_embedded)]
            { crate::platform::user_directory("updates", "Library/Application Support/mh/updates")? }
        },
    };
    if !base.is_absolute() { bail!("MH_SOFTWARE_UPDATE_DIR must be absolute"); }
    let identity = std::env::var_os("MH_NPM_PACKAGE_JSON").map(PathBuf::from).unwrap_or(std::env::current_exe()?);
    let path = base.join(files::hash(identity.to_string_lossy().as_bytes()));
    files::private_directory(&path)?;
    Ok(path)
}
/// Automatic update choices belong to the person, not to one installation path:
/// a new Node version or install method keeps them. The channel stays per install.
/// An isolated update directory (tests, sandboxes) keeps its own choices.
fn policy_file() -> Result<PathBuf> {
    if std::env::var_os("MH_SOFTWARE_UPDATE_DIR").is_some() { return Ok(directory()?.join("preferences.json")); }
    Ok(crate::platform::settings_directory()?.join("software-update.json"))
}
fn policy(file: &std::path::Path) -> Value {
    let stored = files::json(file).unwrap_or(Value::Null);
    json!({"autoCheck":stored["autoCheck"].as_bool().unwrap_or(true),"autoDownload":stored["autoDownload"].as_bool().unwrap_or(true),"autoInstall":stored["autoInstall"].as_bool().unwrap_or(false)})
}
fn last_check(path: &std::path::Path, version: &str, channel: &UpdateSource) -> u64 {
    let expected = channel.to_json();
    ["attempt.json", "report.json"].into_iter().filter_map(|name| files::json(&path.join(name)).ok())
        .filter(|value| value["currentVersion"] == version && (value["channel"] == expected || (!channel.is_custom() && value["channel"].is_null())))
        .filter_map(|value| value["checkedAt"].as_u64()).max().unwrap_or(0)
}
fn failed_version(path: &std::path::Path, latest: &Value) -> bool {
    let result = files::json(&path.join("result.json")).unwrap_or(Value::Null);
    matches!(result["phase"].as_str(), Some("error" | "rolled-back" | "postponed")) && result["attemptedVersion"].is_string() && &result["attemptedVersion"] == latest
}
pub(super) fn terminal_check_enabled() -> bool {
    policy_file().map(|file| policy(&file)["autoCheck"] == true).unwrap_or(true)
}
fn write_policy(file: &std::path::Path, input: &Value) -> Result<Value> {
    let mut input = input.as_object().context("Update preferences must be an object")?.clone();
    // The shared Studio transport attaches provenance to every POST body.
    // It is request metadata, not an installation preference.
    input.remove("origin");
    if input.is_empty() { bail!("Specify an update preference"); }
    if input.get("autoInstall") == Some(&json!(true)) && (input.get("autoCheck") == Some(&json!(false)) || input.get("autoDownload") == Some(&json!(false))) {
        bail!("Automatic installation requires checking and downloads; specify consistent update preferences");
    }
    let mut result = policy(file);
    for (key, value) in &input {
        if !matches!(key.as_str(), "autoCheck" | "autoDownload" | "autoInstall") || !value.is_boolean() { bail!("Unknown or invalid update preference: {key}"); }
        result[key] = value.clone();
    }
    if result["autoInstall"] == true && (result["autoCheck"] != true || result["autoDownload"] != true) {
        if input.get("autoInstall") == Some(&json!(true)) { result["autoCheck"] = json!(true); result["autoDownload"] = json!(true); }
        else { result["autoInstall"] = json!(false); }
    }
    // The settings directory may not exist yet on a first change.
    if let Some(parent) = file.parent().filter(|parent| !parent.is_dir()) { files::private_directory(parent)?; }
    files::atomic_json(file, &result)?;
    Ok(result)
}
fn worker(path: &std::path::Path) -> Result<PathBuf> {
    let file = path.join(format!("worker-{}.mjs", files::hash(WORKER.as_bytes())));
    if std::fs::read(&file).ok().as_deref() != Some(WORKER.as_bytes()) { files::atomic_write(&file, WORKER.as_bytes())?; }
    Ok(file)
}
fn node() -> String {
    std::env::var("MH_NODE_EXEC_PATH").unwrap_or_else(|_| "node".into())
}
fn background_updates_disabled_in(ci: Option<&std::ffi::OsStr>, no_notifier: Option<&str>) -> bool {
    ci.is_some_and(|value| !value.is_empty()) || no_notifier == Some("1")
}
fn background_updates_disabled() -> bool {
    let ci = std::env::var_os("CI");
    let no_notifier = std::env::var("MH_NO_UPDATE_NOTIFIER").ok();
    background_updates_disabled_in(ci.as_deref(), no_notifier.as_deref())
}
impl Service {
    pub fn is_running(&self) -> bool { self.busy.load(Ordering::SeqCst) }
    pub async fn status(&self) -> Result<Value> {
        self.seen.store(true, Ordering::SeqCst);
        let path = directory()?;
        let mut state = self.state.read().await.clone();
        if self.busy.load(Ordering::SeqCst) && matches!(state["phase"].as_str(), Some("idle" | "ready" | "error")) {
            state["phase"] = json!("saving"); state.as_object_mut().unwrap().remove("error");
        }
        state["preferences"] = policy(&policy_file()?);
        state["channel"] = source(&path).to_json();
        state["releaseChannel"] = json!(env!("MH_RELEASE_CHANNEL"));
        if let Ok(result) = files::json(&path.join("result.json")) {
            let name=match result["phase"].as_str() {Some("complete")=>Some("software_update.completed"),Some("rolled-back")=>Some("software_update.rolled_back"),Some("error")=>Some("software_update.failed"),Some("postponed")=>Some("software_update.postponed"),_=>None};
            if let (Some(name),Some(finished))=(name,result["finishedAt"].as_u64()) {
                crate::telemetry::record_system_once(name,&finished.to_string(),json!({"source":"system","action":"install"}));
            }
            // A failure is shown once per person and attempt, in any browser.
            let acknowledged = files::json(&path.join("acknowledged.json")).ok().map(|value| value["finishedAt"].clone());
            let mut result = result;
            result["acknowledged"] = json!(acknowledged.is_some_and(|finished| finished == result["finishedAt"] && !finished.is_null()));
            state["lastResult"] = result;
        }
        Ok(state)
    }
    pub async fn handle(self: &Arc<Self>, manager: &Arc<Manager>, operation: &str, input: Value) -> Result<Value> {
        match operation {
            "status" => self.status().await,
            "preferences" => {
                let _preferences = self.preferences.lock().await;
                if self.busy.load(Ordering::SeqCst) { bail!("Software update is preparing; change preferences after it finishes"); }
                let file = policy_file()?; let before = policy(&file);
                let after = write_policy(&file, &input)?;
                if after["autoCheck"] == true && (before["autoCheck"] != true || after["autoDownload"] == true && before["autoDownload"] != true) {
                    let service = self.clone(); let manager = manager.clone();
                    tokio::spawn(async move { let _ = service.perform_check(&manager, false, true).await; });
                }
                self.status().await
            }
            "acknowledge" => {
                let finished = input["finishedAt"].as_u64().context("Specify which update result was shown")?;
                files::atomic_json(&directory()?.join("acknowledged.json"), &json!({"finishedAt":finished}))?;
                self.status().await
            }
            "check" => {
                if !self.busy.load(Ordering::SeqCst) {
                    let service = self.clone(); let manager = manager.clone();
                    tokio::spawn(async move { let _ = service.perform_check(&manager, false, true).await; });
                }
                self.status().await
            }
            "reset-channel" => {
                let _preferences = self.preferences.lock().await;
                if self.busy.load(Ordering::SeqCst) { bail!("Software update is preparing; switch update channels after it finishes"); }
                let path = directory()?;
                reset_source_at(&path)?;
                self.last_attempt.store(0, Ordering::SeqCst);
                *self.state.write().await = json!({"phase":"idle","currentVersion":env!("CARGO_PKG_VERSION"),"updateAvailable":false,"prepared":false,"installSupported":false});
                let service = self.clone(); let manager = manager.clone();
                tokio::spawn(async move { let _ = service.perform_check(&manager, false, true).await; });
                self.status().await
            }
            "start" => {
                // A browser disconnect must not cancel a partially prepared
                // multi-view transition or strand its maintenance state.
                if !self.busy.swap(true, Ordering::SeqCst) {
                    let service = self.clone(); let manager = manager.clone();
                    tokio::spawn(async move { let _ = service.run_start(&manager, false).await; });
                }
                self.status().await
            },
            _ => bail!("Unknown software update operation"),
        }
    }
    async fn perform_check(&self, manager: &Manager, download: bool, force: bool) -> Result<()> {
        let Ok(_check) = self.check.try_lock() else { return Ok(()); };
        if self.busy.load(Ordering::SeqCst) && !download { return Ok(()); }
        let path = directory()?;
        let channel = source(&path);
        let channel_json = channel.to_json();
        let interval = if channel.is_custom() { CUSTOM_INTERVAL } else { INTERVAL };
        let now = studio::now();
        let cached = files::json(&path.join("report.json")).unwrap_or(Value::Null);
        let cached_matches = cached["currentVersion"] == env!("CARGO_PKG_VERSION")
            && (cached["channel"] == channel_json || (!channel.is_custom() && cached["channel"].is_null()));
        let last = if cached_matches { self.last_attempt.load(Ordering::SeqCst) } else { 0 }
            .max(last_check(&path, env!("CARGO_PKG_VERSION"), &channel));
        if !force && now >= last && now - last < interval {
            if self.state.read().await["phase"] == "idle" && cached_matches && cached["checkedAt"].as_u64() == Some(last) {
                *self.state.write().await = cached;
            }
            return Ok(());
        }
        self.last_attempt.store(now, Ordering::SeqCst);
        let download = download || policy(&policy_file()?)["autoDownload"] == true;
        let request = path.join("check.json");
        let detected = path.join("detected.json");
        let mut detection_started = false;
        let result = async {
            files::atomic_json(&path.join("attempt.json"), &json!({"currentVersion":env!("CARGO_PKG_VERSION"),"checkedAt":now,"channel":channel_json}))?;
            if detected.exists() { std::fs::remove_file(&detected)?; }
            files::atomic_json(&request, &json!({"directory":path,"packageJson":std::env::var_os("MH_NPM_PACKAGE_JSON").map(PathBuf::from),"currentVersion":env!("CARGO_PKG_VERSION"),"download":download,"detectedPath":detected,"channel":channel_json}))?;
            detection_started = true;
            { let mut state = self.state.write().await; state["phase"] = json!(if download { "preparing" } else { "checking" }); state.as_object_mut().unwrap().remove("error"); }
            let args = [worker(&path)?.to_string_lossy().into_owned(), "prepare".into(), request.to_string_lossy().into_owned()];
            let node = node();
            let process = process::run(&node, &args, &path, None, &manager.cancel, Duration::from_secs(300));
            tokio::pin!(process);
            let mut progress = tokio::time::interval(Duration::from_millis(300));
            let mut announced = false;
            let output = loop { tokio::select! {
                output = &mut process => break output?,
                _ = progress.tick(), if !announced => {
                    if let Ok(mut report) = files::json(&detected) {
                        report["phase"] = json!(if download && report["updateAvailable"] == true && report["installSupported"] == true { "preparing" } else { "checking" });
                        *self.state.write().await = report;
                        announced = true;
                    }
                }
            }};
            let mut report: Value = serde_json::from_slice(&output)?;
            report["phase"] = json!(if report["prepared"] == true { "ready" } else { "idle" });
            report["checkedAt"] = json!(now);
            report["channel"] = channel_json.clone();
            files::atomic_json(&path.join("report.json"), &report)?;
            if force && report["prepared"] == true && failed_version(&path, &report["latestVersion"]) { let _ = std::fs::remove_file(path.join("result.json")); }
            *self.state.write().await = report;
            anyhow::Ok(())
        }.await;
        if let Err(error) = &result {
            // The worker writes this after a successful query. Read it even if
            // it exited before the progress poll saw the file.
            let detected = detection_started.then(|| files::json(&detected).ok()).flatten();
            let mut report = detected.unwrap_or_else(|| json!({
                "currentVersion": env!("CARGO_PKG_VERSION"), "updateAvailable": false,
                "prepared": false, "installSupported": false,
            }));
            report["phase"] = json!("error");
            report["error"] = json!(format!("{error:#}"));
            report["failureStage"] = json!(if download && report["updateAvailable"] == true && report["installSupported"] == true { "download" } else { "check" });
            *self.state.write().await = report;
        }
        result
    }
    pub async fn tick(self: &Arc<Self>, manager: &Arc<Manager>) {
        if self.busy.load(Ordering::SeqCst) || background_updates_disabled() { return; }
        let Ok(path) = directory() else { return; };
        let Ok(file) = policy_file() else { return; };
        let preferences = policy(&file);
        if self.seen.load(Ordering::SeqCst) && preferences["autoCheck"] == true {
            let service = self.clone(); let manager = manager.clone();
            tokio::spawn(async move { let _ = service.perform_check(&manager, false, false).await; });
        }
        let state = self.state.read().await.clone();
        if preferences["autoInstall"] == true && state["phase"] == "ready" && state["prepared"] == true && !failed_version(&path, &state["latestVersion"]) && manager.is_empty_for_update().await {
            let _ = self.start(manager, true).await;
        }
    }
    async fn start(self: &Arc<Self>, manager: &Arc<Manager>, automatic: bool) -> Result<Value> {
        if self.busy.swap(true, Ordering::SeqCst) { return self.status().await; }
        self.run_start(manager, automatic).await
    }
    async fn run_start(self: &Arc<Self>, manager: &Arc<Manager>, automatic: bool) -> Result<Value> {
        crate::telemetry::record_system("software_update.started",json!({"source":if automatic {"system"}else{"studio"},"action":"install"}));
        let result = self.launch(manager, automatic).await;
        if let Err(error) = &result {
            let finished=studio::now();
            crate::telemetry::record_system_once("software_update.postponed",&finished.to_string(),json!({"source":if automatic {"system"}else{"studio"},"action":"install","error_code":crate::telemetry::error_code(error)}));
            self.busy.store(false, Ordering::SeqCst);
            manager.resume_software_update().await;
            if let Ok(path) = directory() {
                let attempted = self.state.read().await["latestVersion"].clone();
                let _ = files::atomic_json(&path.join("result.json"), &json!({"phase":"postponed","message":format!("{error:#}"),"finishedAt":finished,"attemptedVersion":attempted}));
            }
            let mut state = self.state.write().await; state["phase"] = json!("error"); state["error"] = json!(format!("{error:#}"));
        }
        result
    }
    async fn launch(self: &Arc<Self>, manager: &Arc<Manager>, automatic: bool) -> Result<Value> {
        // Finish an already running check before choosing its prepared tree.
        // busy prevents queued background checks from crossing this boundary.
        { let _pending_check = self.check.lock().await; }
        if self.state.read().await["prepared"] != true { self.perform_check(manager, true, true).await?; }
        if self.state.read().await["prepared"] != true { bail!("An installable update is not prepared yet; check for updates again"); }
        { let mut state = self.state.write().await; state["phase"] = json!("saving"); state.as_object_mut().unwrap().remove("error"); }
        let path = directory()?;
        let projects = if automatic {
            if !manager.is_empty_for_update().await { bail!("Finish all MotionHarness sessions before automatic updating"); }
            json!([])
        } else { manager.prepare_software_update_views().await? };
        let descriptor = super::daemon::update_descriptor()?;
        let run_directory = path.join(format!("run-{}", uuid::Uuid::new_v4())); files::private_directory(&run_directory)?;
        let request = run_directory.join("request.json");
        files::atomic_json(&request, &json!({"directory":path,"runDirectory":run_directory,"packageJson":std::env::var_os("MH_NPM_PACKAGE_JSON").map(PathBuf::from),"currentVersion":env!("CARGO_PKG_VERSION"),"projects":projects,"daemon":descriptor,"daemonDirectory":super::daemon::directory()?,"channel":source(&path).to_json()}))?;
        let mut command = std::process::Command::new(node());
        command.arg(worker(&path)?).arg("serve").arg(request).current_dir(&path)
            .env_remove("MH_WINDOWS_WRAPPER_PID").env_remove("MH_WINDOWS_UPDATE_REQUEST")
            .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        #[cfg(unix)]
        { use std::os::unix::process::CommandExt; unsafe { command.pre_exec(|| { if libc::setsid() < 0 { return Err(std::io::Error::last_os_error()); } Ok(()) }); } }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // Parent job teardown must not kill an updater that has already
            // stopped the daemon. A job forbidding breakaway fails before any
            // installation changes, with the ordinary CLI as the fallback.
            // https://learn.microsoft.com/windows/win32/procthread/process-creation-flags
            command.creation_flags(0x01000000 | 0x08000000 | 0x00000200);
        }
        let mut child = command.spawn().context("Could not start the independent updater; update from a terminal with mh update")?;
        for _ in 0..150 {
            if let Ok(failure) = files::json(&run_directory.join("failure.json")) { bail!("{}", failure["error"].as_str().unwrap_or("Updater failed")); }
            if let Ok(handoff) = files::json(&run_directory.join("handoff.json")) {
                let mut state = self.state.write().await; state["phase"] = json!("restarting"); state["handoffUrl"] = handoff["handoffUrl"].clone();
                drop(state);
                // Reap the independent child without tying it to host shutdown.
                std::thread::spawn(move || { let _ = child.wait(); });
                return self.status().await;
            }
            if child.try_wait()?.is_some() { bail!("Updater exited before the restart was ready"); }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let _ = child.kill(); let _ = child.wait();
        bail!("Updater startup timed out; the current version was preserved")
    }
    pub async fn aborted(&self) {
        self.busy.store(false, Ordering::SeqCst);
        let mut state = self.state.write().await; state["phase"] = json!("error"); state.as_object_mut().unwrap().remove("handoffUrl");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn automatic_installation_requires_checking_and_downloads() -> Result<()> {
        let base = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/software-update-tests");
        std::fs::create_dir_all(&base)?;
        let path = tempfile::tempdir_in(base)?;
        assert_eq!(policy(&path.path().join("preferences.json")), json!({"autoCheck":true,"autoDownload":true,"autoInstall":false}));
        assert!(write_policy(&path.path().join("preferences.json"), &json!({"autoInstall":"true"})).is_err());
        assert!(write_policy(&path.path().join("preferences.json"), &json!({"anything":true})).is_err());
        assert!(write_policy(&path.path().join("preferences.json"), &json!({"autoInstall":true,"autoCheck":false})).is_err());
        assert_eq!(write_policy(&path.path().join("preferences.json"), &json!({"autoCheck":false,"origin":"studio"}))?["autoCheck"], false);
        assert!(write_policy(&path.path().join("preferences.json"), &json!({"origin":"studio"})).is_err());
        write_policy(&path.path().join("preferences.json"), &json!({"autoCheck":false,"autoDownload":false}))?;
        assert_eq!(write_policy(&path.path().join("preferences.json"), &json!({"autoInstall":true}))?, json!({"autoCheck":true,"autoDownload":true,"autoInstall":true}));
        assert_eq!(write_policy(&path.path().join("preferences.json"), &json!({"autoDownload":false}))?["autoInstall"], false);
        Ok(())
    }
    #[test]
    fn unsuccessful_checks_are_throttled_across_restarts_but_a_new_cli_checks_again() -> Result<()> {
        let base = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/software-update-tests");
        std::fs::create_dir_all(&base)?;
        let path = tempfile::tempdir_in(base)?;
        files::atomic_json(&path.path().join("report.json"), &json!({"currentVersion":"0.0.22","checkedAt":10}))?;
        files::atomic_json(&path.path().join("attempt.json"), &json!({"currentVersion":"0.0.22","checkedAt":20}))?;
        assert_eq!(last_check(path.path(), "0.0.22", &UpdateSource::default()), 20);
        assert_eq!(last_check(path.path(), "0.0.23", &UpdateSource::default()), 0);
        files::atomic_json(&path.path().join("result.json"), &json!({"phase":"rolled-back","attemptedVersion":"0.0.23"}))?;
        assert!(failed_version(path.path(), &json!("0.0.23")));
        assert!(!failed_version(path.path(), &json!("0.0.24")));
        Ok(())
    }
    #[test]
    fn custom_update_channel_validates_inputs_and_clears_cached_checks() -> Result<()> {
        let base = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/software-update-tests");
        std::fs::create_dir_all(&base)?;
        let path = tempfile::tempdir_in(base)?;
        assert_eq!(source(path.path()), UpdateSource::default());
        assert!(write_source(path.path(), None, None).is_err());
        assert!(write_source(path.path(), Some("ftp://registry.example.test:4873"), None).is_err());
        assert!(write_source(path.path(), Some("http://user:pass@registry.example.test:4873"), None).is_err());
        assert!(write_source(path.path(), None, Some("1.0.0")).is_err());
        assert!(write_source(path.path(), None, Some("-bad")).is_err());
        files::atomic_json(&path.path().join("report.json"), &json!({"currentVersion":"0.1.8","checkedAt":10}))?;
        let custom = write_source(path.path(), Some("http://127.0.0.1:4873/"), Some("internal"))?;
        assert_eq!(custom, UpdateSource { registry: Some("http://127.0.0.1:4873".into()), tag: "internal".into() });
        assert!(custom.is_custom());
        assert!(!path.path().join("report.json").exists());
        assert!(is_eligible_update("0.1.9-beta.1", "0.1.8", &custom)?);
        assert!(is_eligible_update("0.1.9-beta.2", "0.1.9-beta.1", &custom)?);
        assert!(!is_eligible_update("0.1.9-beta.2", "0.1.9-beta.2", &custom)?);
        let default = reset_source_at(path.path())?;
        assert_eq!(default, UpdateSource::default());
        assert!(!is_eligible_update("0.1.9-beta.1", "0.1.8", &default)?);
        assert!(is_eligible_update("0.1.8", "0.1.9-beta.1", &default)?);
        assert!(!is_eligible_update("0.1.7", "0.1.8", &default)?);
        Ok(())
    }
    #[test]
    fn background_updates_respect_ci_and_no_update_notifier_env() {
        assert!(!background_updates_disabled_in(None, None));
        assert!(!background_updates_disabled_in(Some(std::ffi::OsStr::new("")), Some("0")));
        assert!(background_updates_disabled_in(Some(std::ffi::OsStr::new("true")), None));
        assert!(background_updates_disabled_in(None, Some("1")));
    }
}
