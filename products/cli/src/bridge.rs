//! One optional Resolve component. Its runtime is installed explicitly and is
//! never part of the core CLI payload or loaded to answer an absent status.
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::{fs, io::{Read, Write}, path::{Component, Path, PathBuf}, process::{Command, Stdio}, time::{Duration, Instant}};
use fs2::FileExt;
use crate::host::files;
const PACKAGE: &str = "@motionharness/bridge-davinci";
const COMPONENT_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug)]
pub struct Failure(pub Value);
impl std::fmt::Display for Failure { fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "{}", self.0["message"].as_str().unwrap_or("DaVinci bridge failed")) } }
impl std::error::Error for Failure {}

fn root() -> Result<PathBuf> {
    let path = std::env::var_os("MH_BRIDGE_DIR").map(PathBuf::from).map(Ok).unwrap_or_else(|| crate::platform::user_directory("bridge", "Library/Application Support/mh/bridge"))?;
    if !path.is_absolute() { bail!("MH_BRIDGE_DIR must be absolute"); }
    Ok(path.join("davinci"))
}
fn installation(root: &Path) -> Result<Option<Value>> {
    match fs::read(root.join("installation.json")) {
        Ok(bytes) => { let record: Value = serde_json::from_slice(&bytes)?;
            if record["protocol"] != 1 || record["component"] != "davinci" { bail!("Unsupported DaVinci component installation; run mh bridge davinci install to repair it"); }
            Ok(Some(record)) },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None), Err(error) => Err(error.into()),
    }
}
fn absent() -> Value { json!({"installed":false,"connected":false,"component":"davinci","bindings":[],"activeTask":null,"reason":"可选达芬奇组件尚未安装。","installCommand":"mh bridge davinci install"}) }
fn try_installation_exclusive(lock: &fs::File) -> Result<()> {
    match FileExt::try_lock_exclusive(lock) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => Err(Failure(json!({
            "code":"TASK_BUSY","message":"桥接请求或后台任务仍在运行，请完成或取消后重试安装或卸载。","retryable":true
        })).into()),
        Err(error) => Err(error.into()),
    }
}
fn require_idle_workspace(workspace: &Path) -> Result<()> {
    let catalog = match fs::read(workspace.join("catalog.json")) {
        Ok(bytes) => serde_json::from_slice::<Value>(&bytes)?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    if catalog["schemaVersion"] != 1 { bail!("Unsupported bridge workspace; installation was not changed"); }
    let jobs = catalog["jobs"].as_object().context("Invalid bridge task catalog; installation was not changed")?;
    if jobs.values().any(|job| !matches!(job["phase"].as_str(), Some("completed"|"failed"|"cancelled"|"outcome-unknown"))) {
        return Err(Failure(json!({"code":"TASK_BUSY","message":"桥接仍有任务运行，请等待完成或取消后修复安装。","retryable":true})).into());
    }
    Ok(())
}
fn owned_directory(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if !metadata.is_dir() || metadata.file_type().is_symlink() => bail!("Managed component directory was replaced; installation was not changed: {}", path.display()),
        Ok(_) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => { fs::create_dir(path)?; Ok(()) },
        Err(error) => Err(error.into()),
    }
}

fn safe_relative(value: &str) -> Result<PathBuf> {
    let path = PathBuf::from(value);
    if path.as_os_str().is_empty() || path.components().any(|part| !matches!(part, Component::Normal(_))) { bail!("Component manifest has an unsafe resource path"); }
    Ok(path)
}
fn verified_manifest(package: &Path) -> Result<Value> {
    let value = files::json(&package.join("bridge-manifest.json"))?;
    if value["schemaVersion"] != 1 || value["protocol"].as_u64().is_none() || value["name"] != PACKAGE
        || value["version"].as_str().is_none() || value["cliVersion"].as_str().is_none() { bail!("Invalid DaVinci component manifest"); }
    let entries = value["files"].as_array().context("Component files are missing")?;
    if !entries.iter().any(|entry| entry["path"] == "dist/runner.mjs") { bail!("Component runner is missing"); }
    for entry in entries {
        let relative = safe_relative(entry["path"].as_str().context("Invalid component path")?)?;
        let path = package.join(relative);
        if !fs::canonicalize(&path)?.starts_with(package) || !fs::symlink_metadata(&path)?.is_file() { bail!("Component resource escapes the package"); }
        if files::hash(&fs::read(&path)?) != entry["sha256"].as_str().context("Invalid component hash")? { bail!("Component resource verification failed: {}", path.display()); }
    }
    Ok(value)
}
fn compatibility_reason(value: &Value, cli_version: &str) -> Result<Option<String>> {
    use std::cmp::Ordering;
    let protocol = value["protocol"].as_u64().context("Invalid component protocol")?;
    if protocol != 1 { return Ok(Some(format!("DaVinci component protocol {protocol} is not supported by this CLI (protocol 1)"))); }
    let compatible = if let Some(range) = value.get("cliRange") {
        let fields = range.as_object().context("Invalid component cliRange")?;
        if fields.len() != 2 { bail!("cliRange requires minInclusive and maxExclusive"); }
        let min = range["minInclusive"].as_str().context("Missing cliRange.minInclusive")?;
        let max = range["maxExclusive"].as_str().context("Missing cliRange.maxExclusive")?;
        if crate::host::updates::compare(min, max)? != Ordering::Less { bail!("Invalid component CLI range"); }
        crate::host::updates::compare(cli_version, min)? != Ordering::Less && crate::host::updates::compare(cli_version, max)? == Ordering::Less
    } else { value["cliVersion"].as_str().context("Missing component cliVersion")? == cli_version };
    Ok((!compatible).then(|| format!("DaVinci component {} does not support CLI {cli_version}; declared CLI compatibility: {}",
        value["version"].as_str().unwrap_or("unknown"), value.get("cliRange").unwrap_or(&value["cliVersion"]))))
}
fn require_compatible(value: &Value) -> Result<()> {
    if let Some(reason) = compatibility_reason(value, env!("CARGO_PKG_VERSION"))? {
        return Err(Failure(json!({"code":"COMPONENT_INCOMPATIBLE","message":reason,"repairCommand":"mh bridge davinci install","installationPreserved":true})).into());
    }
    Ok(())
}
fn manifest(package: &Path) -> Result<Value> {
    let value = verified_manifest(package)?; require_compatible(&value)?; Ok(value)
}
fn installed_manifest(root: &Path, record: &Value) -> Result<(PathBuf, Value)> {
    let relative = safe_relative(record["package"].as_str().context("Missing installed component path")?)?;
    let package = fs::canonicalize(root.join(relative))?;
    if !package.starts_with(fs::canonicalize(root)?) { bail!("Installed component escapes its managed directory"); }
    let checked = verified_manifest(&package)?;
    if files::hash(&serde_json::to_vec(&checked)?) != record["manifestSha256"] { bail!("Installed component manifest changed; run mh bridge davinci install to repair it"); }
    Ok((package, checked))
}
fn package_path(root: &Path, record: &Value) -> Result<PathBuf> {
    let (package, checked) = installed_manifest(root, record)?; require_compatible(&checked)?; Ok(package)
}
fn unavailable(code: &str, reason: String, record: Option<&Value>) -> Value {
    json!({"installed":true,"available":false,"connected":false,"component":"davinci",
        "version":record.map(|value|value["version"].clone()),"bindings":[],"activeTask":null,
        "code":code,"reason":reason,"repairCommand":"mh bridge davinci install",
        "installationPreserved":true,"manifestSha256":record.map(|value|value["manifestSha256"].clone())})
}
fn installation_status(root: &Path) -> Value {
    let record = match installation(root) { Ok(record) => record, Err(error) => return unavailable("COMPONENT_INVALID", format!("{error:#}"), None) };
    if root.join("native-install.pending.json").exists() {
        let mut status = unavailable("INSTALLATION_REPAIR_REQUIRED", "DaVinci entry installation is unfinished. Wait for any current install, then run mh bridge davinci install to repair it.".into(), record.as_ref());
        status["installed"] = json!(record.is_some()); status["installationPending"] = json!(true); return status;
    }
    let Some(record) = record else { return absent(); };
    let checked = match installed_manifest(root, &record) { Ok((_, checked)) => checked, Err(error) => return unavailable("COMPONENT_INVALID", format!("{error:#}"), Some(&record)) };
    let mut status = match compatibility_reason(&checked, env!("CARGO_PKG_VERSION")) {
        Ok(None) => json!({"installed":true,"available":true,"component":"davinci","version":checked["version"],"manifestSha256":record["manifestSha256"],"installationPreserved":true}),
        Ok(Some(reason)) => unavailable("COMPONENT_INCOMPATIBLE", reason, Some(&record)),
        Err(error) => unavailable("COMPONENT_INVALID", format!("{error:#}"), Some(&record)),
    };
    status["compatibility"] = json!({"protocol":checked["protocol"],"cliVersion":checked["cliVersion"],"cliRange":checked.get("cliRange"),"compatible":status["available"]}); status
}
/// Pure native read. The updater asks the candidate binary, not the old host's
/// opinion about a future release. No runner, daemon, Resolve or telemetry.
pub fn compatibility_report() -> Result<Value> {
    Ok(json!({"format":"mh-bridge-compatibility-v1","host":{"cliVersion":env!("CARGO_PKG_VERSION"),"protocol":1,
        "componentPackage":PACKAGE,"componentVersion":COMPONENT_VERSION},"component":installation_status(&root()?)}))
}
pub fn cli_update_lease() -> Result<Option<fs::File>> {
    let root = root()?;
    if installation(&root)?.is_none() && !root.join("native-install.pending.json").exists() { return Ok(None); }
    let lock = files::lock_file(&root.join("install.lock"))?; try_installation_exclusive(&lock)?;
    if let Some(record) = installation(&root)? {
        let workspace = record["workspace"].as_str().map(PathBuf::from).unwrap_or_else(||root.join("workspace")); require_idle_workspace(&workspace)?;
    }
    Ok(Some(lock))
}

// Development hosts have no embedded payload archive. Fingerprint the native
// executable and authored host/runtime modules, then verify again after render.
pub fn runtime_identity() -> Result<String> {
    let location = crate::runtime_resources::locate(Instant::now() + Duration::from_secs(30))?;
    let mut rows = vec![("native".to_owned(), files::hash(&fs::read(std::env::current_exe()?)?))];
    fn visit(root: &Path, directory: &Path, prefix: &str, rows: &mut Vec<(String,String)>) -> Result<()> {
        for entry in fs::read_dir(directory)? {
            let entry=entry?; let path=entry.path(); let kind=entry.file_type()?;
            if kind.is_symlink() { continue; }
            if kind.is_dir() { if !matches!(entry.file_name().to_str(),Some("node_modules"|"target"|".tmp"|".git"|"tests")) { visit(root,&path,prefix,rows)?; } }
            else if path.extension().is_some_and(|extension|matches!(extension.to_str(),Some("js"|"mjs"|"ts"|"tsx"|"json"|"wasm"))) {
                rows.push((format!("{prefix}/{}",path.strip_prefix(root)?.to_string_lossy()),files::hash(&fs::read(path)?)));
            }
        }
        Ok(())
    }
    visit(&location.root.join("node"), &location.root.join("node"), "host", &mut rows)?;
    for name in ["core","builder","project-format","sdk"] {
        let package=crate::host::doctor::package_root(&location.root,&format!("@motionharness/{name}"))?;
        if package.join("dist").is_dir() { visit(&package.join("dist"),&package.join("dist"),name,&mut rows)?; }
        rows.push((format!("{name}/package.json"),files::hash(&fs::read(package.join("package.json"))?)));
    }
    rows.sort(); Ok(files::hash(&serde_json::to_vec(&rows)?))
}

fn run_runner(package: &Path, operation: &str, project: Option<&Path>, input: Value, root: &Path, workspace: &Path, installation_lease: Option<&fs::File>) -> Result<Value> {
    let manifest = files::json(&package.join("bridge-manifest.json"))?;
    let runner = package.join("dist/runner.mjs");
    let wanted = manifest["files"].as_array().context("Invalid component files")?.iter().find(|entry| entry["path"] == "dist/runner.mjs").context("Runner is missing from manifest")?;
    if files::hash(&fs::read(&runner)?) != wanted["sha256"] { bail!("DaVinci component runner changed; run mh bridge davinci install to repair it"); }
    let executable = std::env::current_exe()?;
    let toolchain = match fs::read(root.join("toolchain.json")) {
        Ok(bytes) => serde_json::from_slice::<Value>(&bytes)?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => json!({}),
        Err(error) => return Err(error.into()),
    };
    let saved_tool = |name: &str| -> Option<PathBuf> {
        toolchain["tools"][name].as_str().map(PathBuf::from).filter(|path|path.is_absolute() && path.is_file())
    };
    let node = std::env::var_os("MH_NODE").or_else(||saved_tool("node").map(PathBuf::into_os_string)).unwrap_or_else(|| "node".into());
    // Reuse the host's lease guard: it keeps the Node leader waitable until its
    // owned process group is gone. Detached task workers keep their own group.
    #[cfg(unix)]
    let (mut command, reader, writer) = {
        use std::os::{fd::AsRawFd, unix::{net::UnixStream, process::CommandExt}};
        let (reader, writer) = UnixStream::pair()?;
        let fd = reader.as_raw_fd();
        let installation_fd = installation_lease.map(|file| file.as_raw_fd());
        let mut command = Command::new(&executable);
        command.env_remove("MH_BRIDGE_INSTALL_LEASE_FD").env_remove("MH_BRIDGE_WORKER_LEASE_FD").env_remove("MH_BRIDGE_WORKER_READY_FD");
        if let Some(lease_fd) = installation_fd { command.env("MH_BRIDGE_INSTALL_LEASE_FD", lease_fd.to_string()); }
        command.args(["--internal-process-guard", &fd.to_string()]).arg(&node);
        unsafe { command.pre_exec(move || {
            let flags = libc::fcntl(fd, libc::F_GETFD);
            if flags < 0 || libc::fcntl(fd, libc::F_SETFD, flags & !libc::FD_CLOEXEC) < 0 { return Err(std::io::Error::last_os_error()); }
            if let Some(lease_fd) = installation_fd {
                let flags = libc::fcntl(lease_fd, libc::F_GETFD);
                if flags < 0 || libc::fcntl(lease_fd, libc::F_SETFD, flags & !libc::FD_CLOEXEC) < 0 { return Err(std::io::Error::last_os_error()); }
            }
            Ok(())
        }); }
        (command, reader, writer)
    };
    #[cfg(not(unix))]
    let mut command = Command::new(&node);
    let mut search: Vec<PathBuf> = ["node", "pnpm", "ffmpeg", "ffprobe"].iter().filter_map(|name|saved_tool(name)).filter_map(|path|path.parent().map(Path::to_owned)).collect();
    if let Some(existing) = std::env::var_os("PATH") { search.extend(std::env::split_paths(&existing)); }
    command.env("PATH", std::env::join_paths(search)?);
    for (name, variable) in [("ffmpeg", "MH_FFMPEG"), ("ffprobe", "MH_FFPROBE")] {
        command.env(variable, crate::media_tools::executable(name)?);
    }
    command.arg(&runner).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)] { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
    let mut child = command.spawn().context("Node.js 22.15+ is required by the optional DaVinci component")?;
    #[cfg(unix)]
    let mut lease = { drop(reader); Some(writer) };
    let result = (|| -> Result<Value> {
    // Production never silently falls back to an unsupervised detached worker.
    let worker_mode = if cfg!(unix) && installation_lease.is_some() { "supervised" } else { "unavailable" };
    let envelope = json!({"operation":operation,"workspace":workspace,"projectPath":project,"input":input,"configRoot":root,"componentRoot":package,"cliPath":executable,"workerMode":worker_mode});
    child.stdin.take().context("Bridge input unavailable")?.write_all(serde_json::to_string(&envelope)?.as_bytes())?;
    let mut stdout = child.stdout.take().context("Bridge output unavailable")?;
    let mut stderr = child.stderr.take().context("Bridge diagnostics unavailable")?;
    let out = std::thread::spawn(move || { let mut bytes = Vec::new(); stdout.by_ref().take(16 * 1024 * 1024).read_to_end(&mut bytes).map(|_|bytes) });
    let err = std::thread::spawn(move || { let mut bytes = Vec::new(); stderr.by_ref().take(1024 * 1024).read_to_end(&mut bytes).map(|_|bytes) });
    // Ordinary native readback can take 120 seconds. A12 Take transactions scan
    // all original usages at each checkpoint; their explicit recovery may take
    // up to 15 minutes. New mutations still acknowledge a detached job quickly.
    // The lease guard retains ownership and reaps inline descendants on timeout.
    let deadline = Instant::now() + Duration::from_secs(if operation == "recover" { 1200 } else if matches!(operation,"doctor"|"inspect"|"edit") {180} else {135});
    let status = loop {
        if let Some(status) = child.try_wait()? { break status; }
        if Instant::now() >= deadline {
            #[cfg(unix)] { lease.take(); }
            #[cfg(not(unix))] { let _ = child.kill(); }
            let _ = child.wait();
            bail!("DaVinci bridge request timed out; query the original task before retrying a mutation");
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    let bytes = out.join().map_err(|_|anyhow::anyhow!("Bridge output reader failed"))??;
    let diagnostics = err.join().map_err(|_|anyhow::anyhow!("Bridge diagnostics reader failed"))??;
    let response: Value = serde_json::from_slice(&bytes).with_context(|| format!("Bridge returned invalid JSON: {}", String::from_utf8_lossy(&diagnostics)))?;
    if response["ok"] != true { return Err(Failure(response["error"].clone()).into()); }
    if !status.success() { bail!("Bridge exited unsuccessfully after returning a result"); }
    Ok(response["result"].clone())
    })();
    #[cfg(unix)] { lease.take(); }
    #[cfg(not(unix))] { if result.is_err() { let _ = child.kill(); } }
    let _ = child.wait();
    result
}

pub fn request(operation: &str, project: Option<&Path>, input: Value) -> Result<Value> {
    let started=std::time::Instant::now();
    let result=request_inner(operation,project,input);
    let mutation=matches!(operation,"send"|"update"|"insert"|"restore"|"relink"|"install"|"uninstall"|"apply"|"sync"|"duplicate"|"render"|"adopt"|"bind");
    match &result {
        Ok(value) if value["taskId"].is_string() && ["completed","failed","cancelled","outcome-unknown"].contains(&value["phase"].as_str().unwrap_or("")) => {
            let action=value["operation"].as_str().filter(|action|["send","update","insert","restore","relink","apply","sync","duplicate","render","adopt","bind"].contains(action)).unwrap_or("task");
            let phase=value["phase"].as_str().unwrap();
            let name=match phase {"completed"=>"bridge.completed","cancelled"=>"bridge.cancelled","outcome-unknown"=>"bridge.outcome_unknown",_=>"bridge.failed"};
            crate::telemetry::record_system_once(name,value["taskId"].as_str().unwrap(),json!({"source":"system","action":action}));
        },
        Ok(value) if mutation && !value["taskId"].is_string() => crate::telemetry::record_system("bridge.completed",json!({"source":"system","action":operation,"duration_ms":started.elapsed().as_millis() as u64})),
        Err(error) if mutation => crate::telemetry::record_system("bridge.failed",json!({"source":"system","action":operation,"error_code":crate::telemetry::error_code(error),"duration_ms":started.elapsed().as_millis() as u64})),
        _ => {},
    }
    result
}
fn request_inner(operation: &str, project: Option<&Path>, mut input: Value) -> Result<Value> {
    let root = root()?;
    let maintenance = operation == "uninstall" || operation == "legacy-retire-entries" && input["apply"] == true
        || operation == "doctor" && input["repairConnection"] == true;
    if operation == "install" { return install(&root, input); }
    if operation == "runtime-identity" { return Ok(json!({"sha256":runtime_identity()?})); }
    if matches!(operation, "status" | "doctor") {
        let status = installation_status(&root);
        if status["installed"] == false || status["available"] == false { return Ok(status); }
    }
    // Workers inherit the same shared open-file-description before ACK. Only
    // close descriptors: unlock would also unlock the worker's inherited lease.
    // No writer waits behind a worker, so task/cancel can still acquire shared
    // leases. A never-installed status remains read-only.
    let installation_lock = if root.join("install.lock").exists() || root.join("installation.json").exists() {
        let lock = files::lock_file(&root.join("install.lock"))?;
        if maintenance { try_installation_exclusive(&lock)?; } else { FileExt::lock_shared(&lock)?; }
        Some(lock)
    } else { None };
    if root.join("native-install.pending.json").exists() {
        let status = installation_status(&root);
        if matches!(operation, "status" | "doctor") { return Ok(status); }
        return Err(Failure(json!({"code":"INSTALLATION_REPAIR_REQUIRED","message":status["reason"],
            "repairCommand":"mh bridge davinci install","installationPreserved":true})).into());
    }
    let record = installation(&root)?;
    if record.is_none() && matches!(operation,"status"|"doctor"|"uninstall") { return Ok(absent()); }
    let record = record.context("DaVinci component is not installed. Run mh bridge davinci install")?;
    if maintenance {
        let installed_workspace = record["workspace"].as_str().map(PathBuf::from).unwrap_or_else(||root.join("workspace"));
        require_idle_workspace(&installed_workspace)?;
    }
    let package = package_path(&root, &record)?;
    let workspace = input.as_object_mut().and_then(|value|value.remove("workspace")).and_then(|value|value.as_str().map(PathBuf::from))
        .or_else(||record["workspace"].as_str().map(PathBuf::from)).unwrap_or_else(||root.join("workspace"));
    if !workspace.is_absolute() { bail!("Bridge workspace must be absolute"); }
    if maintenance { require_idle_workspace(&workspace)?; }
    let result = run_runner(&package, operation, project, input, &root, &workspace, installation_lock.as_ref())?;
    if operation == "uninstall" { fs::remove_file(root.join("installation.json"))?; }
    Ok(result)
}

fn install(root: &Path, input: Value) -> Result<Value> {
    files::private_directory(root)?;
    let lock = files::lock_file(&root.join("install.lock"))?; try_installation_exclusive(&lock)?;
    let previous = installation(root)?;
    let previous_workspace = previous.as_ref().and_then(|record|record["workspace"].as_str()).map(PathBuf::from);
    let workspace = input["workspace"].as_str().map(PathBuf::from).or_else(||previous_workspace.clone()).unwrap_or_else(||root.join("workspace"));
    if !workspace.is_absolute() { bail!("Bridge workspace must be absolute"); }
    if let Some(path) = &previous_workspace { require_idle_workspace(path)?; }
    require_idle_workspace(&workspace)?;
    let staging = root.join(format!(".install-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&staging)?;
    let result = (|| -> Result<Value> {
        let cached = previous.as_ref().filter(|record| record["version"].as_str() == Some(COMPONENT_VERSION))
            .and_then(|record| installed_manifest(root, record).ok()).filter(|(_, manifest)| require_compatible(manifest).is_ok()).map(|(path, _)| path);
        let source = if let Some(path) = input["packagePath"].as_str() { fs::canonicalize(path).context("Component packagePath must be a built package directory")? }
        else if let Some(path) = cached { path }
        else {
            // The optional package is fetched only in response to install. Its
            // bundled runner has no lifecycle scripts and no mandatory CLI dependency.
            let mut npm = Command::new(if cfg!(windows) {"npm.cmd"} else {"npm"});
            npm.args(["install", "--ignore-scripts", "--no-audit", "--no-fund", "--prefix"])
                .arg(&staging).arg(format!("{PACKAGE}@{COMPONENT_VERSION}"));
            if let Some(registry) = crate::host::software_updates::current_registry()? {
                npm.arg("--registry").arg(&registry).arg(format!("--@motionharness:registry={registry}"));
            }
            let status = npm.stdout(Stdio::null()).status()
                .context("npm is required to download the optional component; alternatively supply --package <built-directory>")?;
            if !status.success() { bail!("Optional component download failed; no installation was activated"); }
            fs::canonicalize(staging.join("node_modules/@motionharness/bridge-davinci"))?
        };
        let checked = manifest(&source)?;
        let identity = files::hash(&serde_json::to_vec(&checked)?);
        let relative = PathBuf::from("versions").join(&identity);
        let destination = root.join(&relative);
        owned_directory(&root.join("versions"))?;
        let metadata = match fs::symlink_metadata(&destination) { Ok(value) => Some(value), Err(error) if error.kind() == std::io::ErrorKind::NotFound => None, Err(error) => return Err(error.into()) };
        let existing = metadata.is_some();
        let intact = metadata.as_ref().is_some_and(|value|!value.file_type().is_symlink())
            && fs::canonicalize(&destination).ok().and_then(|path|manifest(&path).ok())
                .is_some_and(|value|serde_json::to_vec(&value).ok().is_some_and(|bytes|files::hash(&bytes) == identity));
        let mut quarantined = None;
        if !intact {
            let candidate = staging.join("verified"); fs::create_dir(&candidate)?;
            for entry in checked["files"].as_array().unwrap() {
                let path = safe_relative(entry["path"].as_str().unwrap())?;
                let target = candidate.join(&path); fs::create_dir_all(target.parent().unwrap())?;
                fs::copy(source.join(path), target)?;
            }
            files::atomic_json(&candidate.join("bridge-manifest.json"), &checked)?;
            manifest(&fs::canonicalize(&candidate)?)?;
            if existing {
                let quarantine = root.join("quarantine"); owned_directory(&quarantine)?;
                let retained = quarantine.join(format!("{identity}-{}", uuid::Uuid::new_v4()));
                fs::rename(&destination, &retained)?;
                quarantined = Some(retained);
            }
            if let Err(error) = fs::rename(candidate, &destination) {
                if let Some(retained) = &quarantined { let _ = fs::rename(retained, &destination); }
                return Err(error.into());
            }
        }
        let token = uuid::Uuid::new_v4().to_string();
        let finish_native = || -> Result<()> {
            if root.join("native-install.pending.json").exists() {
                run_runner(&destination, "install-complete", None, json!({}), root, &workspace, Some(&lock))?;
            }
            Ok(())
        };
        let native = match run_runner(&destination, "install", None, json!({"activationToken":token}), root, &workspace, Some(&lock)) {
            Ok(value) => value,
            Err(error) => {
                if let Err(recovery) = finish_native() { bail!("INSTALL_RECOVERY_REQUIRED: {error}; {recovery}. Run mh bridge davinci install after repairing directory access; original entry backups are retained"); }
                return Err(error);
            }
        };
        let record = json!({"protocol":1,"component":"davinci","version":checked["version"],"package":relative,"manifestSha256":identity,"workspace":workspace,"cliVersion":env!("CARGO_PKG_VERSION"),"nativeTransactionToken":token});
        let activation = files::atomic_json(&root.join("installation.json"), &record);
        // A directory sync may fail after the atomic rename. Read the activation
        // token before deciding whether the native resources must be restored.
        let active = installation(root).ok().flatten().is_some_and(|value|value["nativeTransactionToken"] == token);
        if !active {
            finish_native().context("INSTALL_RECOVERY_REQUIRED: previous native entry could not be fully restored; backups are retained")?;
            return Err(activation.err().unwrap_or_else(||anyhow::anyhow!("Installation activation changed before readback")));
        }
        finish_native().context("Component activated, but native installation cleanup needs repair; run mh bridge davinci install")?;
        Ok(json!({"installed":true,"component":"davinci","version":checked["version"],"workspace":workspace,"native":native,"restartResolveRequired":true,"quarantinedPackage":quarantined,
            "activationWarning":activation.err().map(|error|error.to_string())}))
    })();
    let _ = fs::remove_dir_all(staging);
    result
}

/// Bridge-specific detached supervisor. The original CLI can exit after ACK;
/// its inherited shared installation lease remains held through group cleanup.
#[cfg(unix)]
pub fn run_worker(args: &[std::ffi::OsString]) -> Result<i32> {
    use std::os::{fd::{AsRawFd, FromRawFd}, unix::{fs::MetadataExt, net::UnixStream, process::CommandExt}};
    if args.len() != 7 { bail!("Invalid bridge worker arguments"); }
    let installation_fd: i32 = args[0].to_str().context("Invalid installation descriptor")?.parse()?;
    let ready_fd: i32 = args[1].to_str().context("Invalid readiness descriptor")?.parse()?;
    if installation_fd < 3 || ready_fd < 3 || installation_fd == ready_fd { bail!("Invalid bridge worker descriptors"); }
    let config_root = PathBuf::from(args[2].clone());
    let component = PathBuf::from(args[3].clone());
    let workspace = PathBuf::from(args[4].clone());
    let task_id = args[5].to_str().context("Invalid bridge task id")?;
    let node = PathBuf::from(args[6].clone());
    if !config_root.is_absolute() || !component.is_absolute() || !workspace.is_absolute() || !node.is_absolute()
        || !task_id.starts_with("task-") || !task_id.chars().all(|c|c.is_ascii_alphanumeric() || c == '-') {
        bail!("Invalid bridge worker context");
    }
    // Take ownership without re-locking or unlocking the shared description.
    let installation_lease = unsafe { fs::File::from_raw_fd(installation_fd) };
    let ready = unsafe { fs::File::from_raw_fd(ready_fd) };
    let expected = fs::metadata(config_root.join("install.lock"))?;
    let actual = installation_lease.metadata()?;
    if !actual.is_file() || actual.dev() != expected.dev() || actual.ino() != expected.ino() { bail!("Bridge installation lease does not match its component"); }
    for fd in [installation_fd, ready_fd] {
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFD) };
        if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC) } < 0 { return Err(std::io::Error::last_os_error().into()); }
    }
    let record = installation(&config_root)?.context("Bridge component was uninstalled before worker startup")?;
    if fs::canonicalize(&component)? != package_path(&config_root, &record)? { bail!("Bridge worker component changed before startup"); }
    let (reader, writer) = UnixStream::pair()?;
    let writer_fd = writer.as_raw_fd();
    let mut command = Command::new(node);
    command.arg(component.join("dist/runner.mjs")).arg("--worker").arg(&workspace).arg(task_id).arg(&config_root)
        .env("MH_BRIDGE_INSTALL_LEASE_FD", installation_fd.to_string())
        .env("MH_BRIDGE_WORKER_LEASE_FD", writer_fd.to_string())
        .env("MH_BRIDGE_WORKER_READY_FD", ready_fd.to_string())
        .stdin(Stdio::null()).stdout(Stdio::inherit()).stderr(Stdio::inherit());
    unsafe { command.pre_exec(move || {
        // The worker also keeps the shared lock: a lone supervisor SIGKILL
        // must not permit installation while that worker is still alive.
        for fd in [writer_fd, installation_fd, ready_fd] {
            let flags = libc::fcntl(fd, libc::F_GETFD);
            if flags < 0 || libc::fcntl(fd, libc::F_SETFD, flags & !libc::FD_CLOEXEC) < 0 { return Err(std::io::Error::last_os_error()); }
        }
        Ok(())
    }); }
    let result = crate::host::process_guard::supervise(command, reader, move || {
        // Only the Node worker retains this peer. Its exit/SIGKILL wakes the
        // supervisor; external commands do not inherit extra Node stdio.
        drop(writer);
        // The worker confirms readiness only after its task lock and durable
        // preparing phase exist. Merely spawning Node is not an acknowledgement.
        drop(ready);
        Ok(())
    });
    // supervise has killed the owned group and reaped its reserved leader.
    drop(installation_lease);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn component_compatibility_keeps_legacy_exact_and_bounds_declared_ranges() -> Result<()> {
        let exact = json!({"version":"fixture","protocol":1,"cliVersion":"1.2.3"});
        assert!(compatibility_reason(&exact, "1.2.3")?.is_none()); assert!(compatibility_reason(&exact, "1.2.4")?.is_some());
        let mut ranged = exact.clone(); ranged["cliRange"] = json!({"minInclusive":"1.2.3","maxExclusive":"1.3.0"});
        assert!(compatibility_reason(&ranged, "1.2.3")?.is_none()); assert!(compatibility_reason(&ranged, "1.2.9")?.is_none());
        for version in ["1.2.2","1.3.0"] { assert!(compatibility_reason(&ranged, version)?.is_some()); }
        ranged["protocol"] = json!(2); assert!(compatibility_reason(&ranged, "1.2.4")?.is_some()); ranged["protocol"] = json!(1);
        ranged["cliRange"] = json!({"minInclusive":"1.2.3","maxExclusive":"1.2.3"}); assert!(compatibility_reason(&ranged, "1.2.3").is_err());
        ranged["cliRange"] = json!({"minInclusive":"1.2.3"}); assert!(compatibility_reason(&ranged, "1.2.3").is_err()); Ok(())
    }

    #[test] fn component_ranges_hold_internal_prereleases_and_stop_at_the_next_minor() -> Result<()> {
        // The shape build-bundle.mjs writes: from BRIDGE_MIN_CLI to the next minor of its own CLI.
        let component = json!({"version":"0.1.9-beta.202612032143","protocol":1,"cliVersion":"0.1.9-beta.202612032143",
            "cliRange":{"minInclusive":"0.1.0","maxExclusive":"0.2.0-0"}});
        for version in ["0.1.0","0.1.9-beta.202612031741","0.1.9-beta.202612032143","0.1.9","0.1.12"] {
            assert!(compatibility_reason(&component, version)?.is_none(), "{version}");
        }
        for version in ["0.0.9","0.1.0-beta.1","0.2.0-beta.1","0.2.0","1.0.0"] { assert!(compatibility_reason(&component, version)?.is_some(), "{version}"); }
        Ok(())
    }

    #[test] fn manifest_paths_cannot_escape_installation() {
        for value in ["", "/tmp/file", "../file", "dist/../file", "."] { assert!(safe_relative(value).is_err(), "{value}"); }
        assert!(safe_relative("dist/runner.mjs").is_ok());
    }
}
