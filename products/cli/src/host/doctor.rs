use super::{files, process};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

pub fn package_root(from: &Path, name: &str) -> Result<PathBuf> {
    for ancestor in from.ancestors() {
        let candidate = ancestor.join("node_modules").join(name);
        if candidate.join("package.json").is_file() {
            let candidate = std::fs::canonicalize(candidate)?;
            if files::json(&candidate.join("package.json"))?["name"] == name {
                return Ok(candidate);
            }
        }
    }
    bail!("Missing installed host dependency: {name}")
}
fn toolchain(root: &Path) -> Result<Value> {
    let builder = package_root(root, "@motionharness/builder")?;
    let manifest = files::json(&builder.join("package.json"))?;
    let mut versions = json!({"builder":manifest["version"]});
    for (key, name) in [
        ("sdk", "@motionharness/sdk"),
        ("react", "react"),
        ("reactDom", "react-dom"),
        ("typescript", "typescript"),
        ("reactTypes", "@types/react"),
        ("reactDomTypes", "@types/react-dom"),
        ("vite", "vite"),
        ("core", "@motionharness/core"),
        ("projectFormat", "@motionharness/project-format"),
    ] {
        let directory = package_root(&builder, name)?;
        let installed = files::json(&directory.join("package.json"))?;
        let version = installed["version"]
            .as_str()
            .context("Invalid host package version")?;
        if version.split('.').count() < 3 {
            bail!("Invalid host version: {name}");
        }
        if let Some(wanted) = manifest["dependencies"][name].as_str() {
            if wanted
                .bytes()
                .all(|byte| byte.is_ascii_digit() || byte == b'.')
                && wanted != version
            {
                bail!("Host {name} version differs from Builder");
            }
        }
        versions[key] = json!(version);
        if key == "sdk" {
            let exports = installed["exports"]
                .as_object()
                .context("SDK root declarations are absent")?;
            for (name, entry) in exports {
                let entry = entry.as_object().context("Unsupported SDK exports")?;
                if entry
                    .keys()
                    .any(|key| !["types", "import"].contains(&key.as_str()))
                    || !entry
                        .get("types")
                        .and_then(Value::as_str)
                        .is_some_and(|path| path.ends_with(".d.ts"))
                {
                    bail!("SDK {name} has unsupported exports");
                }
                for (kind, path) in entry {
                    let path = path.as_str().context("Invalid SDK export")?;
                    if kind == "import" && !path.ends_with(".js") {
                        bail!("SDK runtime entry escapes its package");
                    }
                    let target = std::fs::canonicalize(directory.join(path))?;
                    if !target.starts_with(&directory) {
                        bail!("SDK export escapes its package");
                    }
                }
            }
            if !exports
                .get(".")
                .is_some_and(|entry| entry["import"].is_string())
            {
                bail!("SDK authoring runtime is absent");
            }
        }
    }
    Ok(
        json!({"versions":versions,"validation":"installed-versions-and-sdk-declarations","buildValidated":false}),
    )
}
/// Resolve the package from the project's import context rather than assuming a
/// pnpm store layout or confusing the host's SDK with the author's dependency.
async fn project_sdk(project: &Path) -> Result<Value> {
    let project = std::fs::canonicalize(project)?;
    let config_path = if project.join("mh.json").exists() { project.join("mh.json") } else { project.join("vmg.json") };
    if config_path.exists() {
        let config = files::json(&config_path)?;
        if super::domain::project::validate(&config)? == "standard" {
            let snapshot=super::workspace::Snapshot::read(&project)?;
            return Ok(json!({"directory":project,"projectType":"standard","entry":config["entry"],"dependencies":{"required":super::workspace::needs_dependencies(&snapshot)?,"prepared":super::workspace::verify_dependencies(&project,&snapshot).is_ok()},"buildValidated":false}));
        }
    }
    let cancel = CancellationToken::new();
    let script = r#"
import {realpathSync,readFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const runtimeEntry=realpathSync(fileURLToPath(import.meta.resolve('@motionharness/sdk')));
let directory=dirname(runtimeEntry);
while(true){
  let manifest;try{manifest=JSON.parse(readFileSync(join(directory,'package.json'),'utf8'));}catch{}
  if(manifest?.name==='@motionharness/sdk'){process.stdout.write(JSON.stringify({directory,runtimeEntry}));break;}
  const parent=dirname(directory);if(parent===directory)throw new Error('Resolved SDK entry has no package manifest');directory=parent;
}
"#;
    let output = process::run("node", &["--input-type=module".into(),"--eval".into(),script.into()], &project, None, &cancel, Duration::from_secs(10)).await
        .context("Cannot resolve the project's @motionharness/sdk; run pnpm install --ignore-workspace --ignore-scripts in the project and retry mh doctor --project <directory>")?;
    let resolved: Value = serde_json::from_slice(&output)?;
    let directory = PathBuf::from(resolved["directory"].as_str().context("Missing resolved SDK directory")?);
    let installed = files::json(&directory.join("package.json"))?;
    let exports = installed["exports"].as_object().context("Project SDK has no public exports; install a supported SDK")?;
    let mut declarations = serde_json::Map::new();
    for (name, entry) in exports {
        let types = entry["types"].as_str().with_context(|| format!("Project SDK export {name} has no types entry; reinstall the SDK"))?;
        let path = std::fs::canonicalize(directory.join(types)).with_context(|| format!("Project SDK declaration missing: {name} -> {types}; reinstall the SDK"))?;
        if !path.starts_with(&directory) || !path.is_file() { bail!("Project SDK declaration escapes its package or is not a file: {name}"); }
        declarations.insert(name.clone(),json!(path));
    }
    if !declarations.contains_key(".") { bail!("Project SDK has no root types entry; reinstall the SDK"); }
    let matching = installed["version"] == env!("CARGO_PKG_VERSION");
    Ok(json!({"directory":project,"sdk":{"version":installed["version"],"packagePath":directory,"runtimeEntry":resolved["runtimeEntry"],"types":declarations},
        "compatibility":{"status":if matching {"matching-version"} else {"unverified"},"cliVersion":env!("CARGO_PKG_VERSION"),
            "basis":"Resolved import entry and public type files exist. Matching versions are recommended; different version numbers alone do not establish incompatibility. Build and preview verify runtime behavior.","buildValidated":false}}))
}

/// Chrome on Windows does not print `--version` reliably, so only Unix asks.
async fn browser_version(path: &Path, timeout: Duration) -> Option<String> {
    if cfg!(windows) { return None; }
    let output = process::run(path.to_str()?, &["--version".into()], path.parent()?, None, &CancellationToken::new(), timeout).await.ok()?;
    let version = String::from_utf8(output).ok()?.lines().next()?.trim().to_owned();
    (!version.is_empty() && version.len() <= 128).then_some(version)
}
async fn browser(found: Result<super::browser::Discovered>, timeout: Duration) -> Value {
    match found {
        Ok(found) => json!({"executable":found.path,"source":found.source,"version":browser_version(&found.path,timeout).await}),
        Err(error) => json!({"executable":null,"error":format!("{error:#}")}),
    }
}

/// Doctor printed its report; the exit code tells callers which kind of action applies.
#[derive(Debug)]
pub struct Unready { status: &'static str }
impl Unready {
    /// 3 means the environment (usually an agent sandbox) blocks a working installation.
    pub fn exit_code(&self) -> i32 { if self.status == "environment-blocked" { 3 } else { 1 } }
}
impl std::fmt::Display for Unready {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(out, "MotionHarness is not ready: {}", self.status) }
}
impl std::error::Error for Unready {}

fn failure(error: &anyhow::Error) -> Value {
    json!({"ok":false,"error":format!("{error:#}"),"denied":crate::sandbox::denied(error)})
}

/// Rebuildable directories may already have moved to a private temporary
/// fallback; user data directories are only probed, never created.
fn state_report() -> Vec<Value> {
    let mut report = Vec::new();
    #[cfg(mh_embedded)]
    let resolved = [("cache", crate::runtime_resources::cache_directory()), ("daemon", super::daemon::state_directory())];
    #[cfg(not(mh_embedded))]
    let resolved = [("daemon", super::daemon::state_directory())];
    for (purpose, result) in resolved {
        report.push(match result {
            Ok(directory) => { let mut value = json!(directory); value["writable"] = json!(true); value }
            Err(error) => { let mut value = failure(&error); value["purpose"] = json!(purpose); value["writable"] = json!(false); value }
        });
    }
    let user = |variable: &str, purpose: &str, unix: &str| -> Result<std::path::PathBuf> {
        match std::env::var_os(variable) { Some(path) => Ok(path.into()), None => crate::platform::user_directory(purpose, unix) }
    };
    let probed: [(&str, &str, Result<std::path::PathBuf>); 4] = [
        ("settings", "saving Studio preferences (theme, language, shortcuts), recent projects, update choices, agent hooks and publication drafts", crate::platform::settings_directory()),
        ("telemetry", "queuing usage events (they are skipped)", user("MH_TELEMETRY_DATA_DIR", "telemetry", ".mh/telemetry")),
        ("auth", "mh auth login", user("MH_AUTH_DIR", "auth", ".mh/auth")),
        ("deviceAssets", "the device asset library", user("MH_DEVICE_LIBRARY_PATH", "device-assets", ".mh/device-assets")),
    ];
    for (purpose, affects, path) in probed {
        report.push(match path.and_then(|path| crate::platform::probe_writable(&path).map(|()| path.clone()).map_err(|error| error.context(path.display().to_string()))) {
            Ok(path) => json!({"purpose":purpose,"path":path,"source":"user","writable":true}),
            Err(error) => { let mut value = failure(&error); value["purpose"] = json!(purpose); value["writable"] = json!(false); value["affects"] = json!(affects); value }
        });
    }
    report
}

fn loopback() -> Value {
    let result = (|| -> std::io::Result<()> {
        let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?;
        let _client = std::net::TcpStream::connect_timeout(&listener.local_addr()?, Duration::from_secs(2))?;
        listener.accept()?;
        Ok(())
    })();
    match result {
        Ok(()) => json!({"ok":true}),
        Err(error) => json!({"ok":false,"error":error.to_string(),"denied":crate::sandbox::denied_io(&error)}),
    }
}

#[cfg(feature = "auth")]
fn online(host: &str) -> Value {
    use std::net::ToSocketAddrs;
    let host_owned = host.to_owned();
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || { let _ = sender.send((host_owned.as_str(), 443).to_socket_addrs().map(|mut addresses| addresses.next().is_some())); });
    match receiver.recv_timeout(Duration::from_secs(3)) {
        Ok(Ok(true)) => json!({"ok":true,"host":host}),
        Ok(Ok(false)) => json!({"ok":false,"host":host,"error":"No address"}),
        Ok(Err(error)) => json!({"ok":false,"host":host,"error":error.to_string()}),
        Err(_) => json!({"ok":false,"host":host,"error":"DNS lookup timed out"}),
    }
}

fn online_probe() -> Value {
    #[cfg(feature = "auth")]
    if let Some(host) = crate::auth::configured_server(None)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
    {
        return online(&host);
    }
    json!({"configured":false})
}

fn daemon() -> Value {
    match super::daemon::discover() {
        Ok(Some(descriptor)) => json!({"running":true,"pid":descriptor.pid,"version":descriptor.version,"url":descriptor.url}),
        Ok(None) => json!({"running":false}),
        Err(error) => { let mut value = failure(&error); value["running"] = Value::Null; value }
    }
}

/// Finding an executable is not enough: sandboxes can abort Chrome at startup
/// or crash its renderers. Load one page the way preview and export do.
async fn browser_launch() -> Value {
    let started = Instant::now();
    let result = async {
        let scratch = tempfile::Builder::new().prefix("mh-doctor-").tempdir()?;
        let cancel = CancellationToken::new();
        let chrome = super::browser::Chrome::launch(scratch.path(), &cancel).await.context("Chrome did not start")?;
        let page = async {
            let page = chrome.browser.new_page("about:blank").await.context("Chrome could not open a page")?;
            let value: i64 = page.evaluate("6 * 7").await.context("Chrome could not run page script")?.into_value()?;
            if value != 42 { bail!("Chrome returned an unexpected script result"); }
            // Software compositing (e.g. a remote desktop without GPU access)
            // still exports, but heavy effects and WebGL render slower.
            let gpu = super::browser::gpu_report(&chrome.browser, Duration::from_secs(10)).await
                .unwrap_or_else(|error| json!({"error":format!("{error:#}")}));
            anyhow::Ok(gpu)
        }.await;
        let _ = chrome.close().await;
        page
    };
    match tokio::time::timeout(Duration::from_secs(30), result).await {
        Ok(Ok(gpu)) => json!({"ok":true,"milliseconds":started.elapsed().as_millis() as u64,"gpu":gpu}),
        Ok(Err(error)) => failure(&error),
        Err(_) => json!({"ok":false,"error":"Chrome did not load a page within 30 seconds","denied":false}),
    }
}

struct Assessment { install: Vec<(String, String)>, blocked: Vec<(String, String)>, warnings: Vec<Value> }

fn error_text(value: &Value) -> String { value["error"].as_str().unwrap_or("failed").to_owned() }

fn assess(value: &Value, sandbox: &crate::sandbox::Detection) -> Assessment {
    let confined = sandbox.confined == Some(true);
    let mut install = Vec::new();
    let mut blocked = Vec::new();
    let mut warnings = Vec::new();
    let mut classify = |id: &str, check: &Value| {
        let entry = (id.to_owned(), error_text(check));
        if check["denied"] == true { blocked.push(entry) } else { install.push(entry) }
    };
    if value["resources"]["error"].is_string() { classify("resources", &value["resources"]); }
    if value["error"].is_string() { classify("toolchain", value); }
    if value["environment"]["node"].is_string() && value["installOk"] == false && value["project"]["error"].is_null() {
        install.push(("node".into(), format!("Node {} is older than 22.15", value["environment"]["node"].as_str().unwrap_or("?"))));
    }
    if value["project"]["error"].is_string() { install.push(("project".into(), error_text(&value["project"]))); }
    if value["browser"]["executable"].is_null() { install.push(("browser".into(), error_text(&value["browser"]))); }
    for entry in value["state"].as_array().into_iter().flatten() {
        let id = format!("state.{}", entry["purpose"].as_str().unwrap_or("?"));
        if entry["writable"] == false {
            if matches!(entry["purpose"].as_str(), Some("cache" | "daemon")) {
                let entry_value = entry.clone();
                if entry_value["denied"] == true { blocked.push((id, error_text(&entry_value))) } else { install.push((id, error_text(&entry_value))) }
            } else {
                warnings.push(json!({"id":id,"message":format!("The {} directory is not writable here, which affects {}: {}", entry["purpose"].as_str().unwrap_or("?"), entry["affects"].as_str().unwrap_or("this feature"), error_text(entry))}));
            }
        } else if entry["source"] == "fallback" {
            warnings.push(json!({"id":id,"message":format!("Using {} because {} is not writable here; state there is temporary", entry["path"].as_str().unwrap_or("?"), entry["fallbackFrom"].as_str().unwrap_or("the default directory"))}));
        }
    }
    if sandbox.daemon_outlives_command == Some(false) {
        blocked.push(("process.lifetime".into(), "The sandbox stops background processes when each command ends, so the MotionHarness daemon and an open Studio cannot keep running".into()));
    }
    let network = &value["network"];
    if network["loopback"]["ok"] == false {
        let entry = ("network.loopback".to_owned(), format!("Listening on 127.0.0.1 failed: {}", error_text(&network["loopback"])));
        if network["loopback"]["denied"] == true || confined { blocked.push(entry) } else { install.push(entry) }
    }
    if network["daemon"]["denied"] == true && network["loopback"]["ok"] != false {
        blocked.push(("network.daemon".into(), error_text(&network["daemon"])));
    }
    let launch = &value["browser"]["launch"];
    if launch["ok"] == false {
        // Inside a sandbox, Chrome's own sandbox and system services are the usual cause.
        if confined || launch["denied"] == true {
            blocked.push(("browser.launch".into(), format!("Chrome cannot run inside this sandbox, which blocks Chrome's own sandbox or the system services it needs ({})", error_text(launch))));
        } else {
            install.push(("browser.launch".into(), error_text(launch)));
        }
    }
    if super::browser::hardware_compositing(&launch["gpu"]) == Some(false) {
        warnings.push(json!({"id":"browser.gpu","message":format!("Chrome composites without the GPU here ({}); rendering works, but blur, shadows, WebGL and large frames export slower. Remote desktops and virtual displays often cause this",
            launch["gpu"]["compositing"].as_str().unwrap_or("software"))}));
    }
    if value["exportCapabilities"]["mp4"] == false {
        let issue = value["exportCapabilities"]["mp4Issue"].as_str().unwrap_or("encoder check failed");
        // Only encoders that FFmpeg lists but cannot open point at the sandbox;
        // a missing FFmpeg is an installation matter and MP4 stays optional.
        if issue.contains(super::encoders::mp4::SANDBOX_BLOCKED) {
            blocked.push(("export.mp4".into(), format!("No working H.264 encoder {}", super::encoders::mp4::SANDBOX_BLOCKED)));
        } else if value["exportCapabilities"]["hevc"] == true {
            warnings.push(json!({"id":"export.mp4","message":format!("H.264 MP4 export is unavailable (MP4 falls back to H.265/HEVC): {issue}")}));
        } else {
            warnings.push(json!({"id":"export.mp4","message":format!("MP4 export is unavailable: {issue}")}));
        }
    }
    if network["online"]["ok"] == false {
        warnings.push(json!({"id":"network.online","message":format!("{} is unreachable ({}); mh auth, hub, update and dependency installs need internet access", network["online"]["host"].as_str().unwrap_or("?"), error_text(&network["online"]))}));
    }
    Assessment { install, blocked, warnings }
}

fn capabilities(assessment: &Assessment, value: &Value) -> Value {
    let capability = |needs: &[&str]| {
        let matches = |list: &[(String, String)]| list.iter().map(|(id, _)| id.clone()).filter(|id| needs.iter().any(|need| id == need || id.starts_with(&format!("{need}.")))).collect::<Vec<_>>();
        let (install, blocked) = (matches(&assessment.install), matches(&assessment.blocked));
        let status = if !install.is_empty() { "unavailable" } else if !blocked.is_empty() { "blocked" } else { "ready" };
        let blocked_by = [install, blocked].concat();
        json!({"status":status,"blockedBy":blocked_by})
    };
    let base = ["resources", "toolchain", "node", "project", "state.cache"];
    let preview = [&base[..], &["state.daemon", "network.loopback", "network.daemon", "browser"]].concat();
    let mut export = capability(&[&preview[..], &["export.mp4"]].concat());
    export["formats"] = value["exportCapabilities"]["formats"].clone();
    let online = if value["network"]["online"]["ok"] == true {
        "ready"
    } else if value["network"]["online"]["configured"] == false {
        "unconfigured"
    } else {
        "blocked"
    };
    json!({
        "projects": capability(&base),
        "preview": capability(&preview),
        "export": export,
        "studio": capability(&[&preview[..], &["process.lifetime"]].concat()),
        "online": {"status": online},
    })
}

fn blocked_features(assessment: &Assessment) -> &'static str {
    if assessment.blocked.iter().all(|(id, _)| id == "process.lifetime") { "keeping Studio open" } else { "preview and export" }
}

/// One instruction for the agent that reads this report, with the causes and
/// the fix inline. Null when MotionHarness is ready.
fn next_step(status: &str, assessment: &Assessment, sandbox: &crate::sandbox::Detection, value: &Value) -> Value {
    let causes = |list: &[(String, String)]| list.iter().map(|(_, message)| message.as_str()).collect::<Vec<_>>().join("; ");
    match status {
        "install-broken" => json!(format!("MotionHarness is not fully installed here: {}. Fix these, or ask the user when it needs their computer or consent (such as installing Chrome or Node), then rerun mh doctor.", causes(&assessment.install))),
        "environment-blocked" => {
            let mut fix = if sandbox.harness == Some("codex") {
                "Rerun the mh command with escalated sandbox permissions and a one-line justification so Codex asks the user to approve; to stop approving each command, the user can add `prefix_rule(pattern=[\"mh\"], decision=\"allow\")` to ~/.codex/rules/default.rules".to_owned()
            } else {
                "Rerun the mh command outside the sandbox through your tool's approval or escalation flow, or ask the user to let mh run outside it".to_owned()
            };
            if assessment.blocked.iter().all(|(id, _)| id.starts_with("state.") || id.starts_with("network.")) {
                let paths = value["state"].as_array().into_iter().flatten()
                    .filter(|entry| entry["writable"] == false && entry["denied"] == true)
                    .filter_map(|entry| entry["path"].as_str()).collect::<Vec<_>>();
                let mut grants = paths.iter().map(|path| format!("writes to {path}")).collect::<Vec<_>>();
                if assessment.blocked.iter().any(|(id, _)| id.starts_with("network.")) { grants.push("loopback networking on 127.0.0.1".into()); }
                fix.push_str(&format!(". Alternatively, ask the user to allow {} in the sandbox", grants.join(" and ")));
            }
            json!(format!("MotionHarness is installed correctly, but this sandbox blocks {}: {}. Do not reinstall or change project files. {fix}. Then rerun the command and mh doctor.", blocked_features(assessment), causes(&assessment.blocked)))
        }
        _ => Value::Null,
    }
}

pub fn run(project: Option<&Path>) -> Result<()> {
    let sandbox = crate::sandbox::detect();
    let state = state_report();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let resources = match crate::runtime_resources::locate(Instant::now() + Duration::from_secs(120)) {
        Ok(resources) => resources,
        Err(error) => {
            return finish(json!({"ok":false,"resources":failure(&error),"buildValidated":false}), &runtime, sandbox, state);
        }
    };
    let result=runtime.block_on(async{
        let cancel=CancellationToken::new();
        let node=process::run("node",&["--version".into()],&resources.root,None,&cancel,Duration::from_secs(10)).await?;
        let node=String::from_utf8(node)?.trim().trim_start_matches('v').to_owned();
        let host=toolchain(&resources.root)?;
        let parts=node.split('.').map(str::parse::<u32>).collect::<std::result::Result<Vec<_>,_>>()?;
        let ok=parts.len()>=2&&(parts[0]>22||parts[0]==22&&parts[1]>=15);
        let mut result=json!({"ok":ok,"resources":resources,"environment":{"node":node},"host":host,"buildValidated":false});
        result["exportCapabilities"] = super::encoders::capabilities(&resources.root).await;
        result["mediaTools"] = json!({
            "ffmpeg":crate::media_tools::executable("ffmpeg")?.to_string_lossy(),
            "ffprobe":crate::media_tools::executable("ffprobe")?.to_string_lossy(),
            "sources":if resources.source=="embedded" && resources.root.join("licenses/media").is_dir() {Some(resources.root.join("licenses/media"))} else {None},
        });
        if let Some(project)=project {
            match project_sdk(project).await {
                Ok(diagnostic)=>result["project"]=diagnostic,
                Err(error)=>{result["ok"]=json!(false);result["project"]=json!({"directory":project,"error":format!("{error:#}"),"buildValidated":false});}
            }
        }
        anyhow::Ok(result)
    });
    let value = match result {
        Ok(value) => value,
        Err(error) => {
            json!({"ok":false,"resources":resources,"error":format!("{error:#}"),"denied":crate::sandbox::denied(&error),"buildValidated":false})
        }
    };
    finish(value, &runtime, sandbox, state)
}

fn finish(mut value: Value, runtime: &tokio::runtime::Runtime, sandbox: crate::sandbox::Detection, state: Vec<Value>) -> Result<()> {
    value["installOk"] = value["ok"].clone();
    value["browser"] = runtime.block_on(browser(super::browser::discover(), Duration::from_secs(5)));
    let loopback = loopback();
    if !value["browser"]["executable"].is_null() {
        // The DevTools connection itself needs loopback.
        value["browser"]["launch"] = if loopback["ok"] == true { runtime.block_on(browser_launch()) } else { json!({"skipped":"network.loopback"}) };
    }
    value["network"] = json!({"loopback":loopback,"daemon":daemon(),"online":online_probe()});
    value["sandbox"] = json!(sandbox);
    value["state"] = json!(state);
    value["cli"] = json!({"version":env!("CARGO_PKG_VERSION"),"executable":std::env::current_exe()?});
    // Reuse the daemon's host fingerprint: a development host and a released
    // package can have the same version without containing the same runtime.
    match crate::bridge::runtime_identity() {
        Ok(identity) => value["cli"]["hostIdentity"] = json!(identity),
        Err(error) => value["cli"]["identityError"] = json!(format!("{error:#}")),
    }
    let assessment = assess(&value, &sandbox);
    let status = if !assessment.install.is_empty() { "install-broken" } else if !assessment.blocked.is_empty() { "environment-blocked" } else { "ready" };
    value["capabilities"] = capabilities(&assessment, &value);
    value["next"] = next_step(status, &assessment, &sandbox, &value);
    value["warnings"] = json!(assessment.warnings);
    value["status"] = json!(status);
    value["ok"] = json!(status == "ready");
    if let Some(object) = value.as_object_mut() { object.remove("installOk"); }
    crate::cli::output(&value)?;
    if status != "ready" {
        return Err(Unready { status }.into());
    }
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    #[tokio::test]
    async fn resolves_project_symlinks_and_reports_actual_type_entries_without_installing() {
        let temp=tempfile::tempdir().unwrap();let root=temp.path();
        let package=root.join("store/sdk");let modules=root.join("project/node_modules/@motionharness");
        std::fs::create_dir_all(package.join("dist")).unwrap();std::fs::create_dir_all(&modules).unwrap();
        std::fs::write(package.join("package.json"),r#"{"name":"@motionharness/sdk","version":"0.0.1","type":"module","exports":{".":{"types":"./dist/index.d.ts","import":"./dist/index.js"}}}"#).unwrap();
        std::fs::write(package.join("dist/index.js"),"export {};").unwrap();std::fs::write(package.join("dist/index.d.ts"),"export {};").unwrap();
        std::os::unix::fs::symlink(&package,modules.join("sdk")).unwrap();
        let found=project_sdk(&root.join("project")).await.unwrap();
        assert_eq!(found["sdk"]["packagePath"],json!(std::fs::canonicalize(&package).unwrap()));
        assert_eq!(found["sdk"]["version"],"0.0.1");assert_eq!(found["compatibility"]["status"],"unverified");
        assert!(found["sdk"]["types"]["."].as_str().unwrap().ends_with("/dist/index.d.ts"));
        std::fs::remove_file(package.join("dist/index.d.ts")).unwrap();
        assert!(project_sdk(&root.join("project")).await.unwrap_err().to_string().contains("declaration missing"));
        std::fs::remove_file(modules.join("sdk")).unwrap();
        assert!(project_sdk(&root.join("project")).await.unwrap_err().to_string().contains("Cannot resolve"));
        assert!(!root.join("project/pnpm-lock.yaml").exists());
    }
    #[tokio::test]
    async fn incomplete_config_reports_the_file_error_without_suggesting_a_pro_sdk() {
        let temp = tempfile::tempdir().unwrap();
        std::fs::write(temp.path().join("mh.json"), "{\"unfinished\":").unwrap();
        let error = project_sdk(temp.path()).await.unwrap_err().to_string();
        assert!(error.contains("Invalid JSON"), "{error}");
        assert!(error.contains("mh.json"), "{error}");
        assert!(!error.contains("SDK"), "{error}");
    }
    #[tokio::test]
    async fn reports_browser_source_version_or_actionable_error() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let script = |name: &str, body: &str| {
            let path = temp.path().join(name);
            std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        };
        let found = |path: PathBuf| Ok(super::super::browser::Discovered { path, source: "PATH" });
        let chrome = script("chrome", "echo 'Google Chrome 131.0.6778.86 '");
        let report = browser(found(chrome.clone()), Duration::from_secs(5)).await;
        assert_eq!(report, json!({"executable":chrome,"source":"PATH","version":"Google Chrome 131.0.6778.86"}));
        let hung = script("hung", "sleep 5");
        assert_eq!(browser(found(hung), Duration::from_millis(200)).await["version"], Value::Null, "A slow browser only loses its version");
        let report = browser(Err(anyhow::anyhow!("MH_BROWSER_PATH is not an executable Chrome, Chromium or Edge file: nope")), Duration::from_secs(5)).await;
        assert!(report["executable"].is_null() && report["error"].as_str().unwrap().contains("MH_BROWSER_PATH"));
    }

    fn healthy() -> Value {
        json!({"installOk":true,"environment":{"node":"24.0.0"},"browser":{"executable":"/chrome","launch":{"ok":true}},
            "exportCapabilities":{"mp4":true,"formats":["png","mp4"]},
            "state":[{"purpose":"daemon","source":"default","writable":true}],
            "network":{"loopback":{"ok":true},"daemon":{"running":false},"online":{"ok":true,"host":"api.example.com"}}})
    }
    fn judge(value: &Value, sandbox: &crate::sandbox::Detection) -> (&'static str, Value, Value) {
        let assessment = assess(value, sandbox);
        let status = if !assessment.install.is_empty() { "install-broken" } else if !assessment.blocked.is_empty() { "environment-blocked" } else { "ready" };
        (status, capabilities(&assessment, value), next_step(status, &assessment, sandbox, value))
    }

    #[test]
    fn sandbox_limits_are_reported_as_environment_blocks_with_harness_specific_actions() {
        let codex = crate::sandbox::Detection { confined: Some(true), harness: Some("codex"), network_disabled: Some(true), ..Default::default() };
        let mut value = healthy();
        value["network"]["loopback"] = json!({"ok":false,"error":"Operation not permitted","denied":true});
        value["browser"]["launch"] = json!({"skipped":"network.loopback"});
        value["exportCapabilities"] = json!({"mp4":false,"mp4Issue":format!("FFmpeg has no working H.264 encoder {}", super::super::encoders::mp4::SANDBOX_BLOCKED)});
        value["state"] = json!([{"purpose":"daemon","path":"/tmp/mh-1/daemon","source":"fallback","fallbackFrom":"/home/daemon","writable":true}]);
        let (status, capabilities, next) = judge(&value, &codex);
        assert_eq!(status, "environment-blocked");
        assert_eq!(capabilities["projects"]["status"], "ready");
        assert_eq!(capabilities["preview"], json!({"status":"blocked","blockedBy":["network.loopback"]}));
        assert_eq!(capabilities["export"]["blockedBy"], json!(["network.loopback","export.mp4"]));
        let next = next.as_str().unwrap();
        assert!(next.contains("Listening on 127.0.0.1 failed") && next.contains("Do not reinstall"), "{next}");
        assert!(next.contains("escalated sandbox permissions") && next.contains("prefix_rule(pattern=[\"mh\"]"), "{next}");
        assert!(!next.contains("allow writes"), "file grants cannot fix a blocked encoder: {next}");
    }

    #[test]
    fn chrome_failures_inside_an_unknown_sandbox_offer_generic_escalation() {
        let seatbelt = crate::sandbox::Detection { confined: Some(true), signals: vec!["seatbelt".into()], ..Default::default() };
        let mut value = healthy();
        value["browser"]["launch"] = json!({"ok":false,"error":"Chrome could not open a page: oneshot canceled","denied":false});
        let (status, capabilities, next) = judge(&value, &seatbelt);
        assert_eq!(status, "environment-blocked");
        assert_eq!(capabilities["preview"]["blockedBy"], json!(["browser.launch"]));
        assert!(next.as_str().unwrap().contains("your tool's approval or escalation flow"));
        // Outside a sandbox the same failure is a broken browser installation.
        let (status, _, next) = judge(&value, &crate::sandbox::Detection::default());
        assert_eq!(status, "install-broken");
        assert!(next.as_str().unwrap().starts_with("MotionHarness is not fully installed here: Chrome could not open a page"));
    }

    #[test]
    fn a_sandbox_that_ends_background_processes_blocks_only_studio() {
        let bubblewrap = crate::sandbox::Detection { confined: Some(true), daemon_outlives_command: Some(false), ..Default::default() };
        let (status, capabilities, next) = judge(&healthy(), &bubblewrap);
        assert_eq!(status, "environment-blocked");
        assert_eq!(capabilities["preview"]["status"], "ready");
        assert_eq!(capabilities["studio"], json!({"status":"blocked","blockedBy":["process.lifetime"]}));
        let next = next.as_str().unwrap();
        assert!(next.contains("blocks keeping Studio open") && !next.contains("allow writes"), "{next}");
    }

    #[test]
    fn software_compositing_is_a_warning_and_leaves_the_host_ready() {
        let mut value = healthy();
        value["browser"]["launch"]["gpu"] = json!({"compositing":"disabled_software","rasterization":"disabled_software","webgl":"enabled_readback"});
        let assessment = assess(&value, &Default::default());
        assert!(assessment.warnings.iter().any(|warning| warning["id"] == "browser.gpu"
            && warning["message"].as_str().unwrap().contains("disabled_software")));
        assert_eq!(judge(&value, &Default::default()).0, "ready");
        value["browser"]["launch"]["gpu"] = json!({"compositing":"enabled","rasterization":"enabled"});
        assert!(assess(&value, &Default::default()).warnings.iter().all(|warning| warning["id"] != "browser.gpu"));
    }

    #[test]
    fn missing_media_tools_and_unwritable_user_data_stay_warnings() {
        let mut value = healthy();
        value["exportCapabilities"] = json!({"mp4":false,"mp4Issue":"MP4 export requires FFmpeg with an H.264 encoder"});
        value["state"].as_array_mut().unwrap().push(json!({"purpose":"auth","writable":false,"denied":true,"error":"denied","affects":"mh auth login"}));
        value["network"]["online"] = json!({"ok":false,"host":"api.example.com","error":"lookup failed"});
        let assessment = assess(&value, &crate::sandbox::Detection::default());
        assert!(assessment.install.is_empty() && assessment.blocked.is_empty());
        let ids = assessment.warnings.iter().map(|warning| warning["id"].as_str().unwrap()).collect::<Vec<_>>();
        assert_eq!(ids, ["state.auth", "export.mp4", "network.online"]);
        assert!(assessment.warnings[1]["message"].as_str().unwrap().starts_with("MP4 export is unavailable:"));
        value["exportCapabilities"] = json!({"mp4":false,"hevc":true,"mp4Issue":"FFmpeg has no working H.264 encoder"});
        let fallback = assess(&value, &crate::sandbox::Detection::default());
        let mp4_warning = fallback.warnings.iter().find(|warning| warning["id"] == "export.mp4").unwrap();
        assert!(mp4_warning["message"].as_str().unwrap().contains("H.264 MP4 export is unavailable (MP4 falls back to H.265/HEVC)"));
    }

    #[test]
    fn unconfigured_online_service_produces_no_warning_and_reports_unconfigured() {
        let mut value = healthy();
        value["network"]["online"] = json!({"configured":false});
        let assessment = assess(&value, &crate::sandbox::Detection::default());
        assert!(assessment.warnings.is_empty());
        let (status, caps, _) = judge(&value, &crate::sandbox::Detection::default());
        assert_eq!(status, "ready");
        assert_eq!(caps["online"]["status"], "unconfigured");
    }
}
