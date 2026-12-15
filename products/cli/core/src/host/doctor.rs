use super::{files, process};
use anyhow::{bail, Context, Result};
use mh_project_store::platform;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

fn find_package_root(from: &Path, name: &str) -> Result<Option<PathBuf>> {
    for ancestor in from.ancestors() {
        let candidate = ancestor.join("node_modules").join(name);
        if candidate.join("package.json").is_file() {
            let candidate = platform::canonicalize(&candidate)?;
            if files::json(&candidate.join("package.json"))?["name"] == name {
                return Ok(Some(candidate));
            }
        }
    }
    Ok(None)
}

pub fn package_root(from: &Path, name: &str) -> Result<PathBuf> {
    find_package_root(from, name)?
        .with_context(|| format!("Missing installed host dependency: {name}"))
}
fn toolchain(root: &Path) -> Result<Value> {
    let manifest = super::build::prebuilt_manifest(root)?;
    let scene_builder = super::build::scene_builder_library(root)?;
    let builder_version = super::build::builder_version(root)?;
    let typechecker = super::build::typechecker_binary(root);
    Ok(json!({
        "builder": "rust-rolldown",
        "builderVersion": builder_version,
        "sceneBuilder": scene_builder,
        "typechecker": typechecker,
        "prebuiltShellsDigest": manifest["digest"],
        "validation": "native-scene-builder-and-prebuilt-shells",
        "buildValidated": false,
    }))
}
fn resolve_sdk_package(project: &Path) -> Result<PathBuf> {
    find_package_root(project, "@motionharness/sdk")?
        .context("Cannot resolve the project's @motionharness/sdk; run pnpm install --ignore-workspace --ignore-scripts in the project and retry mh doctor --project <directory>")
}

fn project_sdk(project: &Path) -> Result<Value> {
    let project = platform::canonicalize(project)?;
    let config_path = if project.join("mh.json").exists() { project.join("mh.json") } else { project.join("vmg.json") };
    if config_path.exists() {
        let config = files::json(&config_path)?;
        if super::domain::project::validate(&config)? == "standard" {
            let snapshot=super::workspace::Snapshot::read(&project)?;
            return Ok(json!({"directory":project,"projectType":"standard","entry":config["entry"],"dependencies":{"required":super::workspace::needs_dependencies(&snapshot)?,"prepared":super::workspace::verify_dependencies(&project,&snapshot).is_ok()},"buildValidated":false}));
        }
    }
    let directory = resolve_sdk_package(&project)?;
    let installed = files::json(&directory.join("package.json"))?;
    let exports = installed["exports"].as_object().context("Project SDK has no public exports; install a supported SDK")?;
    let root_export = exports.get(".").context("Project SDK has no root export; reinstall the SDK")?;
    let runtime_relative = root_export
        .as_str()
        .or_else(|| root_export["import"].as_str())
        .or_else(|| root_export["default"].as_str())
        .or_else(|| installed["main"].as_str())
        .context("Project SDK has no runtime entry; reinstall the SDK")?;
    let runtime_entry = platform::canonicalize(&directory.join(runtime_relative))
        .with_context(|| format!("Project SDK runtime entry missing: {runtime_relative}; reinstall the SDK"))?;
    if !platform::is_within(&runtime_entry, &directory) || !runtime_entry.is_file() {
        bail!("Project SDK runtime entry escapes its package or is not a file: {runtime_relative}");
    }
    let mut declarations = serde_json::Map::new();
    for (name, entry) in exports {
        let types = entry["types"].as_str().with_context(|| format!("Project SDK export {name} has no types entry; reinstall the SDK"))?;
        let path = platform::canonicalize(&directory.join(types)).with_context(|| format!("Project SDK declaration missing: {name} -> {types}; reinstall the SDK"))?;
        if !platform::is_within(&path, &directory) || !path.is_file() { bail!("Project SDK declaration escapes its package or is not a file: {name}"); }
        declarations.insert(name.clone(),json!(path));
    }
    if !declarations.contains_key(".") { bail!("Project SDK has no root types entry; reinstall the SDK"); }
    let matching = installed["version"] == crate::build_info::cli_version();
    Ok(json!({"directory":project,"sdk":{"version":installed["version"],"packagePath":directory,"runtimeEntry":runtime_entry,"types":declarations},
        "compatibility":{"status":if matching {"matching-version"} else {"unverified"},"cliVersion":crate::build_info::cli_version(),
            "basis":"Resolved import entry and public type files exist. Matching versions are recommended; different version numbers alone do not establish incompatibility. Build and preview verify runtime behavior.","buildValidated":false}}))
}

async fn browser_version(
    found: &super::browser::Discovered,
    timeout: Duration,
) -> Option<String> {
    if let Some(version) = &found.version {
        return Some(version.clone());
    }
    if cfg!(windows) || found.kind == super::browser::BrowserKind::Cef {
        return None;
    }
    let output = process::run(
        found.path.to_str()?,
        &["--version".into()],
        found.path.parent()?,
        None,
        &CancellationToken::new(),
        timeout,
    )
    .await
    .ok()?;
    let version = String::from_utf8(output).ok()?.lines().next()?.trim().to_owned();
    (!version.is_empty() && version.len() <= 128).then_some(version)
}
async fn browser(found: Result<super::browser::Discovered>, timeout: Duration) -> Value {
    match found {
        Ok(found) => json!({
            "engine": super::browser::kind_name(found.kind),
            "executable": found.path,
            "source": found.source,
            "version": browser_version(&found, timeout).await,
        }),
        Err(error) => json!({"executable":null,"error":format!("{error:#}")}),
    }
}

#[derive(Debug)]
pub struct Unready { status: &'static str }
impl Unready {
    pub fn exit_code(&self) -> i32 { if self.status == "environment-blocked" { 3 } else { 1 } }
}
impl std::fmt::Display for Unready {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(out, "MotionHarness is not ready: {}", self.status) }
}
impl std::error::Error for Unready {}

fn failure(error: &anyhow::Error) -> Value {
    json!({"ok":false,"error":format!("{error:#}"),"denied":crate::sandbox::denied(error)})
}

fn state_report() -> Vec<Value> {
    let mut report = Vec::new();
    let mut resolved = Vec::new();
    if crate::build_info::is_embedded() {
        resolved.push(("cache", crate::runtime_resources::cache_directory()));
    }
    resolved.push(("daemon", super::daemon::state_directory()));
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

async fn browser_launch(read_version: bool) -> (Value, Option<String>) {
    let started = Instant::now();
    let result = async {
        let scratch = tempfile::Builder::new().prefix("mh-doctor-").tempdir()?;
        let cancel = CancellationToken::new();
        let chrome = super::browser::Chrome::launch(scratch.path(), &cancel).await.context("Chrome did not start")?;
        let page = async {
            let page = chrome.new_page("about:blank").await.context("Browser could not open a page")?;
            let value = page.evaluate_value("6 * 7").await.context("Browser could not run page script")?;
            if value.as_i64() != Some(42) { bail!("Browser returned an unexpected script result"); }
            let version = if read_version {
                chrome.version_product(Duration::from_secs(2)).await
            } else { None };
            let gpu = chrome.gpu_report(Duration::from_secs(10)).await
                .unwrap_or_else(|error| json!({"error":format!("{error:#}")}));
            anyhow::Ok((gpu, version))
        }.await;
        let _ = chrome.close().await;
        page
    };
    match tokio::time::timeout(Duration::from_secs(30), result).await {
        Ok(Ok((gpu, version))) => (json!({"ok":true,"milliseconds":started.elapsed().as_millis() as u64,"gpu":gpu}), version),
        Ok(Err(error)) => (failure(&error), None),
        Err(_) => (json!({"ok":false,"error":"Chrome did not load a page within 30 seconds","denied":false}), None),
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
    let base = ["resources", "toolchain", "project", "state.cache"];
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

fn next_step(status: &str, assessment: &Assessment, sandbox: &crate::sandbox::Detection, value: &Value) -> Value {
    let causes = |list: &[(String, String)]| list.iter().map(|(_, message)| message.as_str()).collect::<Vec<_>>().join("; ");
    match status {
        "install-broken" => json!(format!("MotionHarness is not fully installed here: {}. Fix these, or ask the user when it needs their computer or consent (such as installing Chrome), then rerun mh doctor.", causes(&assessment.install))),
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
        let host=toolchain(&resources.root)?;
        let mut result=json!({"ok":true,"resources":resources,"host":host,"buildValidated":false});
        result["exportCapabilities"] = super::encoders::capabilities_local(&resources.root).await;
        let ffmpeg = crate::media_tools::resolve_local("ffmpeg");
        let ffprobe = crate::media_tools::resolve_local("ffprobe");
        let media_error = ffmpeg.as_ref().err().or_else(|| ffprobe.as_ref().err()).map(|error| format!("{error:#}"));
        result["mediaTools"] = json!({
            "ffmpeg": ffmpeg.ok().map(|path| path.to_string_lossy().into_owned()),
            "ffprobe": ffprobe.ok().map(|path| path.to_string_lossy().into_owned()),
            "sources": crate::media_tools::sources_directory(),
            "error": media_error,
        });
        if let Some(project)=project {
            match project_sdk(project) {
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
    value["browser"] = runtime.block_on(browser(super::browser::discover(), Duration::from_secs(5)));
    let loopback = loopback();
    if !value["browser"]["executable"].is_null() {
        let (launch, version) = if loopback["ok"] == true {
            runtime.block_on(browser_launch(value["browser"]["version"].is_null()))
        } else { (json!({"skipped":"network.loopback"}), None) };
        if let Some(version) = version {
            value["browser"]["version"] = json!(version);
        }
        value["browser"]["launch"] = launch;
    }
    value["network"] = json!({"loopback":loopback,"daemon":daemon(),"online":online_probe()});
    value["sandbox"] = json!(sandbox);
    value["state"] = json!(state);
    value["cli"] = json!({"version":crate::build_info::cli_version(),"executable":std::env::current_exe()?});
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
    crate::cli::output(&value)?;
    if status != "ready" {
        return Err(Unready { status }.into());
    }
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    #[test]
    fn resolves_project_symlinks_and_reports_actual_type_entries_without_installing() {
        let temp=tempfile::tempdir().unwrap();let root=temp.path();
        let package=root.join("store/sdk");let modules=root.join("project/node_modules/@motionharness");
        std::fs::create_dir_all(package.join("dist")).unwrap();std::fs::create_dir_all(&modules).unwrap();
        std::fs::write(package.join("package.json"),r#"{"name":"@motionharness/sdk","version":"0.0.1","type":"module","exports":{".":{"types":"./dist/index.d.ts","import":"./dist/index.js"}}}"#).unwrap();
        std::fs::write(package.join("dist/index.js"),"export {};").unwrap();std::fs::write(package.join("dist/index.d.ts"),"export {};").unwrap();
        std::os::unix::fs::symlink(&package,modules.join("sdk")).unwrap();
        let found=project_sdk(&root.join("project")).unwrap();
        assert_eq!(found["sdk"]["packagePath"],json!(platform::canonicalize(&package).unwrap()));
        assert_eq!(found["sdk"]["version"],"0.0.1");assert_eq!(found["compatibility"]["status"],"unverified");
        assert!(found["sdk"]["runtimeEntry"].as_str().unwrap().ends_with("/dist/index.js"));
        assert!(found["sdk"]["types"]["."].as_str().unwrap().ends_with("/dist/index.d.ts"));
        std::fs::remove_file(package.join("dist/index.d.ts")).unwrap();
        assert!(project_sdk(&root.join("project")).unwrap_err().to_string().contains("declaration missing"));
        std::fs::remove_file(modules.join("sdk")).unwrap();
        assert!(project_sdk(&root.join("project")).unwrap_err().to_string().contains("Cannot resolve"));
        assert!(!root.join("project/pnpm-lock.yaml").exists());
    }
    #[test]
    fn incomplete_config_reports_the_file_error_without_suggesting_a_pro_sdk() {
        let temp = tempfile::tempdir().unwrap();
        std::fs::write(temp.path().join("mh.json"), "{\"unfinished\":").unwrap();
        let error = project_sdk(temp.path()).unwrap_err().to_string();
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
        let found = |path: PathBuf| Ok(super::super::browser::Discovered { kind: super::super::browser::BrowserKind::Chromium, path, source: "PATH", version: None });
        let chrome = script("chrome", "echo 'Google Chrome 131.0.6778.86 '");
        let report = browser(found(chrome.clone()), Duration::from_secs(5)).await;
        assert_eq!(report, json!({"engine":"chromium","executable":chrome,"source":"PATH","version":"Google Chrome 131.0.6778.86"}));
        let hung = script("hung", "sleep 5");
        assert_eq!(browser(found(hung), Duration::from_millis(200)).await["version"], Value::Null, "A slow browser only loses its version");
        let report = browser(Err(anyhow::anyhow!("MH_BROWSER_PATH is not an executable Chrome, Chromium or Edge file: nope")), Duration::from_secs(5)).await;
        assert!(report["executable"].is_null() && report["error"].as_str().unwrap().contains("MH_BROWSER_PATH"));
    }

    fn healthy() -> Value {
        json!({"browser":{"executable":"/chrome","launch":{"ok":true}},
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

#[cfg(test)]
mod browser_version_tests {
    use super::*;

    #[tokio::test]
    async fn managed_cef_reports_manifest_version_without_launching_executable() {
        let dir = tempfile::tempdir().unwrap();
        let fake = dir.path().join("nonexistent-cef-worker");
        let expected = mh_frame_runtime::managed_cef::display_version(
            mh_frame_runtime::managed_cef::DEFAULT_CEF_VERSION,
            mh_frame_runtime::managed_cef::DEFAULT_CEF_CHROMIUM_VERSION,
        );
        let found = super::super::browser::Discovered {
            kind: super::super::browser::BrowserKind::Cef,
            path: fake,
            source: "managed",
            version: Some(expected.clone()),
        };
        let version = browser_version(&found, Duration::from_secs(1)).await;
        assert_eq!(version, Some(expected));
    }
}
