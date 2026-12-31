use super::{doctor, files, process};
use anyhow::{bail, Context as _, Result};
use serde_json::{json, Value};
use std::{
    cmp::Ordering,
    fs,
    io::IsTerminal,
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;
#[cfg(unix)]
use std::io::Write;

const PACKAGE: &str = "@motionharness/cli";
const PLATFORM: &str = if cfg!(windows) {
    "@motionharness/cli-win32-x64"
} else if cfg!(target_os = "linux") {
    if cfg!(target_arch = "aarch64") {
        "@motionharness/cli-linux-arm64"
    } else {
        "@motionharness/cli-linux-x64"
    }
} else if cfg!(target_arch = "x86_64") {
    "@motionharness/cli-darwin-x64"
} else {
    "@motionharness/cli-darwin-arm64"
};
const REPAIR: &str = "npm install -g @motionharness/cli@latest --include=optional --ignore-scripts";
const INTERVAL: u64 = 12 * 60 * 60 * 1000;
#[derive(Debug)]
pub struct ReportedFailure;
impl std::fmt::Display for ReportedFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Command reported failure")
    }
}
impl std::error::Error for ReportedFailure {}

#[derive(Debug)]
pub struct Interrupted {
    pub signal: i32,
    detail: String,
}
impl std::fmt::Display for Interrupted {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "Update interrupted (signal {}): {}",
            self.signal, self.detail
        )
    }
}
impl std::error::Error for Interrupted {}

fn version(value: &str) -> Result<(Vec<&str>, Option<Vec<&str>>)> {
    let (version, build) = value
        .split_once('+')
        .map(|(a, b)| (a, Some(b)))
        .unwrap_or((value, None));
    let valid_identifier = |id: &str| {
        !id.is_empty()
            && id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    };
    if build.is_some_and(|build| !build.split('.').all(valid_identifier)) {
        bail!("Invalid npm version: {value}");
    }
    let (core, pre) = version
        .split_once('-')
        .map(|(a, b)| (a, Some(b.split('.').collect::<Vec<_>>())))
        .unwrap_or((version, None));
    let core = core.split('.').collect::<Vec<_>>();
    if core.len() != 3
        || core.iter().any(|part| {
            part.is_empty()
                || !part.bytes().all(|byte| byte.is_ascii_digit())
                || part.len() > 1 && part.starts_with('0')
        })
        || pre.as_ref().is_some_and(|parts| {
            parts.iter().any(|part| {
                !valid_identifier(part)
                    || part.bytes().all(|byte| byte.is_ascii_digit())
                        && part.len() > 1
                        && part.starts_with('0')
            })
        })
    {
        bail!("Invalid npm version: {value}");
    }
    Ok((core, pre))
}
fn numeric(a: &str, b: &str) -> Ordering {
    a.len().cmp(&b.len()).then_with(|| a.cmp(b))
}
pub fn compare(a: &str, b: &str) -> Result<Ordering> {
    let (a, ap) = version(a)?;
    let (b, bp) = version(b)?;
    for (a, b) in a.iter().zip(&b) {
        let order = numeric(a, b);
        if order != Ordering::Equal {
            return Ok(order);
        }
    }
    let (ap, bp) = match (ap, bp) {
        (None, None) => return Ok(Ordering::Equal),
        (None, Some(_)) => return Ok(Ordering::Greater),
        (Some(_), None) => return Ok(Ordering::Less),
        (Some(a), Some(b)) => (a, b),
    };
    for index in 0..ap.len().max(bp.len()) {
        match (ap.get(index), bp.get(index)) {
            (None, Some(_)) => return Ok(Ordering::Less),
            (Some(_), None) => return Ok(Ordering::Greater),
            (Some(a), Some(b)) if a != b => {
                let (an, bn) = (
                    a.bytes().all(|c| c.is_ascii_digit()),
                    b.bytes().all(|c| c.is_ascii_digit()),
                );
                return Ok(match (an, bn) {
                    (true, true) => numeric(a, b),
                    (true, false) => Ordering::Less,
                    (false, true) => Ordering::Greater,
                    _ => a.cmp(b),
                });
            }
            _ => {}
        }
    }
    Ok(Ordering::Equal)
}
#[derive(Debug, PartialEq)]
struct Options {
    check: bool,
    json: bool,
    timeout: u64,
}
fn parse_timeout(value: Option<&str>) -> Result<u64> {
    let Some(value) = value else {
        return Ok(120);
    };
    if value.is_empty() || !value.bytes().all(|c| c.is_ascii_digit()) {
        bail!("timeout-seconds must be between 1 and 3600");
    }
    let timeout = value.parse()?;
    if !(1..=3600).contains(&timeout) {
        bail!("timeout-seconds must be between 1 and 3600");
    }
    Ok(timeout)
}
fn entry() -> Result<PathBuf> {
    let path = PathBuf::from(
        std::env::var_os("MH_NPM_PACKAGE_JSON")
            .context("Use the npm installation's mh command to update MotionHarness")?,
    );
    if !path.is_absolute() {
        bail!("Invalid npm entry path");
    }
    let path = fs::canonicalize(path)?;
    let manifest = files::json(&path)?;
    if manifest["name"] != PACKAGE {
        bail!("Invalid npm entry package");
    }
    version(
        manifest["version"]
            .as_str()
            .context("Invalid npm version")?,
    )?;
    Ok(path)
}
fn is_supported_platform(os: &str, arch: &str, env: &str) -> bool {
    match os {
        "macos" => matches!(arch, "aarch64" | "x86_64"),
        "windows" => arch == "x86_64",
        "linux" => matches!(arch, "x86_64" | "aarch64") && env == "gnu",
        _ => false,
    }
}
pub fn resolve_binary(package_json: &Path) -> Result<PathBuf> {
    let target_env = if cfg!(target_env = "gnu") { "gnu" } else { "" };
    if !is_supported_platform(std::env::consts::OS, std::env::consts::ARCH, target_env) {
        bail!("This platform is not supported by MotionHarness");
    }
    let entry = files::json(package_json)?;
    let root = doctor::package_root(
        package_json.parent().context("Invalid npm entry path")?,
        PLATFORM,
    )
    .with_context(|| format!("Missing {PLATFORM}; reinstall {PACKAGE} with --include=optional"))?;
    let platform = files::json(&root.join("package.json"))?;
    if platform["name"] != PLATFORM
        || platform["version"] != entry["version"]
        || entry["optionalDependencies"][PLATFORM] != entry["version"]
    {
        bail!("MotionHarness platform package version mismatch; reinstall {PACKAGE}");
    }
    Ok(root.join(if cfg!(windows){"bin/MotionHarness.exe"}else{"bin/MotionHarness"}))
}
struct Context {
    cancel: CancellationToken,
    signal: std::sync::Arc<std::sync::atomic::AtomicI32>,
    deadline: Instant,
    cwd: PathBuf,
    channel: super::software_updates::UpdateSource,
}
impl Context {
    async fn run(&self, program: &str, args: &[String]) -> Result<String> {
        let remaining = self.deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            bail!("Update timed out");
        }
        let output = process::run_with_signal(
            program,
            args,
            &self.cwd,
            None,
            &self.cancel,
            remaining,
            Some(&self.signal),
        )
        .await?;
        if output.len() > 2 * 1024 * 1024 {
            bail!("npm output exceeded limit");
        }
        Ok(String::from_utf8(output)?.trim().to_owned())
    }
    async fn npm(&self, args: &[&str]) -> Result<String> {
        self.run(
            "npm",
            &args.iter().map(|arg| arg.to_string()).collect::<Vec<_>>(),
        )
        .await
    }
    async fn npm_registry(&self, args: &[&str]) -> Result<String> {
        let mut owned: Vec<String> = args.iter().map(|arg| arg.to_string()).collect();
        if let Some(registry) = &self.channel.registry {
            owned.push("--registry".into());
            owned.push(registry.clone());
        }
        self.run("npm", &owned).await
    }
    async fn latest(&self) -> Result<String> {
        let latest: Value = serde_json::from_str(
            &self
                .npm_registry(&[
                    "view",
                    &format!("{PACKAGE}@{}", self.channel.tag),
                    "version",
                    "--json",
                    "--prefer-online",
                    "--global",
                ])
                .await?,
        )?;
        let latest = latest.as_str().context("Invalid npm version")?;
        version(latest)?;
        Ok(latest.into())
    }
    fn cancelled(&self) -> Result<()> {
        if self.cancel.is_cancelled() {
            bail!("Update interrupted");
        }
        if Instant::now() >= self.deadline {
            bail!("Update timed out");
        }
        Ok(())
    }
}
struct Installation {
    root: PathBuf,
    prefix: PathBuf,
}
async fn installation(package_json: &Path, ctx: &Context) -> Result<Option<Installation>> {
    let root = PathBuf::from(ctx.npm(&["root", "--global"]).await?);
    let prefix = PathBuf::from(ctx.npm(&["prefix", "--global"]).await?);
    if !root.is_absolute() || !prefix.is_absolute() {
        return Ok(None);
    }
    let Ok(root) = fs::canonicalize(root) else {
        return Ok(None);
    };
    if fs::canonicalize(package_json)? != root.join(PACKAGE).join("package.json")
        || root.join(".modules.yaml").exists()
        || root.join(".yarn-integrity").exists()
        || fs::canonicalize(prefix.join(if cfg!(windows){"node_modules"}else{"lib/node_modules"}))
            .ok()
            .as_ref()
            != Some(&root)
    {
        return Ok(None);
    }
    if files::json(package_json)?["name"] != PACKAGE {
        return Ok(None);
    }
    Ok(Some(Installation { root, prefix }))
}
#[cfg(unix)]
struct UpdateLock {
    path: PathBuf,
}
#[cfg(unix)]
impl Drop for UpdateLock {
    fn drop(&mut self) {
        if files::json(&self.path)
            .ok()
            .is_some_and(|value| value["pid"] == std::process::id())
        {
            let _ = fs::remove_file(&self.path);
        }
    }
}
#[cfg(unix)]
async fn installation_lock(root: &Path, ctx: &Context) -> Result<UpdateLock> {
    let path = root.join("@motionharness/.mh-update.lock");
    loop {
        ctx.cancelled()?;
        let mut open=fs::OpenOptions::new(); open.write(true).create_new(true); crate::platform::resource_options(&mut open);
        match open.open(&path)
        {
            Ok(mut file) => {
                if let Err(error) = file.write_all(
                    serde_json::to_string(
                        &json!({"pid":std::process::id(),"createdAt":super::studio::now()}),
                    )?
                    .as_bytes(),
                ) {
                    let _ = fs::remove_file(&path);
                    return Err(error.into());
                }
                return Ok(UpdateLock { path });
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                if let Ok(owner) = files::json(&path) {
                    if let Some(pid) = owner["pid"]
                        .as_i64()
                        .filter(|pid| *pid > 0 && *pid <= i32::MAX as i64)
                    {
                        if !crate::platform::process_alive(pid as u32) {
                            bail!("Stale update lock: {}. Remove it after confirming no update is running.",path.display());
                        }
                    }
                }
                tokio::select! {_=ctx.cancel.cancelled()=>bail!("Update interrupted"),_=tokio::time::sleep(Duration::from_millis(100))=>{}}
            }
            Err(error) => return Err(error.into()),
        }
    }
}
#[cfg(unix)]
async fn read_bridge_report(binary: &Path, cli_version: &str, previous: &Value, ctx: &Context) -> Result<Value> {
    let report: Value = serde_json::from_str(&ctx.run(&binary.to_string_lossy(), &["--internal-bridge-compatibility".into()]).await?)?;
    if report["format"] != "mh-bridge-compatibility-v1" || report["host"]["cliVersion"] != cli_version
        || report["host"]["protocol"].as_u64().is_none() || report["host"]["componentPackage"] != "@motionharness/bridge-davinci"
        || report["component"]["installed"] != true || !report["component"]["available"].is_boolean()
        || report["component"]["manifestSha256"] != previous["component"]["manifestSha256"] {
        bail!("Candidate CLI did not verify the same installed DaVinci component");
    }
    Ok(report)
}
#[cfg(unix)]
async fn candidate_bridge_report(latest: &str, previous: &Value, ctx: &Context) -> Result<Value> {
    let staging = tempfile::Builder::new().prefix("mh-bridge-update-").tempdir()?;
    ctx.npm_registry(&["install", "--global=false", "--prefix", &staging.path().to_string_lossy(), &format!("{PLATFORM}@{latest}"),
        "--ignore-scripts", "--no-audit", "--no-fund", "--no-package-lock", "--no-save"]).await?;
    let package = staging.path().join("node_modules").join(PLATFORM);
    let metadata = files::json(&package.join("package.json"))?;
    if metadata["name"] != PLATFORM || metadata["version"] != latest { bail!("Candidate platform package version differs"); }
    let binary = fs::canonicalize(package.join("bin/MotionHarness"))?;
    if !binary.starts_with(fs::canonicalize(staging.path())?) { bail!("Candidate binary escapes its staging directory"); }
    read_bridge_report(&binary, latest, previous, ctx).await
}

async fn stop_idle(ctx: &Context) -> Result<()> {
    if let Some(descriptor) = super::daemon::discover()? {
        super::daemon::request(&descriptor, "POST", "/daemon/prepare-update", None)?;
        while super::daemon::discover()?.is_some() { ctx.cancelled()?; tokio::time::sleep(Duration::from_millis(50)).await; }
    }
    Ok(())
}

pub fn uninstall(purge: bool) -> Result<()> {
    let package = entry().context("Use the package manager that installed MotionHarness to uninstall it")?;
    tokio::runtime::Builder::new_current_thread().enable_all().build()?.block_on(async {
        let ctx = Context {
            cancel: CancellationToken::new(), signal: Default::default(),
            deadline: Instant::now() + Duration::from_secs(120),
            cwd: crate::platform::home()?, channel: Default::default(),
        };
        let location = installation(&package, &ctx).await?
            .context("Use the original package manager to uninstall this non-global or linked installation")?;
        if fs::canonicalize(resolve_binary(&package)?)? != fs::canonicalize(std::env::current_exe()?)? {
            bail!("The running executable does not belong to this npm installation");
        }
        #[cfg(windows)]
        let request = PathBuf::from(std::env::var_os("MH_WINDOWS_UPDATE_REQUEST").context("Run mh uninstall from the npm launcher")?);
        #[cfg(unix)]
        let _lock = installation_lock(&location.root, &ctx).await?;
        stop_idle(&ctx).await?;
        let mut summary = super::storage::uninstall(purge, &package)?;
        summary["uninstalled"] = json!(true);
        #[cfg(windows)]
        return files::atomic_json(&request, &json!({"uninstall":true,"prefix":location.prefix,"root":location.root,"packageJson":package,"summary":summary,"json":!crate::cli::text_output_enabled(),"timeoutSeconds":120}));
        #[cfg(unix)]
        {
            ctx.npm(&["uninstall", "--global", "--prefix", &location.prefix.to_string_lossy(), PACKAGE, "--ignore-scripts", "--no-audit", "--no-fund"]).await?;
            if package.exists() { bail!("npm did not remove the MotionHarness installation"); }
            crate::cli::output(&summary)
        }
    })
}

async fn update(package_json: &Path, options: &Options, ctx: &Context) -> Result<Value> {
    let original = files::json(package_json)?;
    let latest = ctx.latest().await?;
    let current_version = original["version"].as_str().context("Invalid npm version")?;
    let mut summary = json!({"ok":true,"currentVersion":current_version,"latestVersion":latest,"updateAvailable":super::software_updates::is_eligible_update(&latest,current_version,&ctx.channel)?,"updated":false,"channel":ctx.channel.to_json()});
    let bridge_before = crate::bridge::compatibility_report()?;
    let has_bridge = bridge_before["component"]["installed"] == true || bridge_before["component"]["installationPending"] == true;
    if has_bridge { summary["bridgeDavinci"] = json!({"current":bridge_before,"candidateVerified":false}); }
    if options.check {
        return Ok(summary);
    }
    let Some(location) = installation(package_json, ctx).await? else {
        summary["ok"] = json!(false);
        summary["message"]=json!(format!("Automatic updates require a confirmed npm global installation. For a project dependency use its package manager; for npx run npx {PACKAGE}@latest; for pnpm/yarn use their global update command. For npm global installation: {REPAIR}"));
        return Ok(summary);
    };
    if summary["updateAvailable"] != true {
        return Ok(summary);
    }
    #[cfg(unix)]
    let _lock = installation_lock(&location.root, ctx).await?;
    let current = files::json(package_json)?;
    summary["currentVersion"] = current["version"].clone();
    summary["updateAvailable"] = json!(super::software_updates::is_eligible_update(
        &latest,
        current["version"].as_str().context("Invalid npm version")?,
        &ctx.channel,
    )?);
    if summary["updateAvailable"] != true {
        return Ok(summary);
    }
    let available: Value = serde_json::from_str(
        &ctx.npm_registry(&[
            "view",
            &format!("{PLATFORM}@{latest}"),
            "version",
            "--json",
            "--prefer-online",
            "--global",
        ])
        .await?,
    )?;
    if available != latest {
        bail!("Missing matching platform package {PLATFORM}@{latest}");
    }
    #[cfg(windows)]
    if has_bridge {
        summary["ok"] = json!(false); summary["code"] = json!("COMPONENT_UPDATE_UNAVAILABLE");
        summary["message"] = json!("Automatic CLI upgrades with an installed DaVinci component are not supported on this platform. The current CLI and component were preserved.");
        return Ok(summary);
    }
    #[cfg(unix)]
    let _bridge_lease = if has_bridge { crate::bridge::cli_update_lease()? } else { None };
    #[cfg(unix)]
    let bridge_candidate = if has_bridge {
        let current = crate::bridge::compatibility_report()?;
        if current["component"]["installationPending"] == true || current["component"]["code"] == "COMPONENT_INVALID" {
            summary["ok"] = json!(false); summary["code"] = json!("INSTALLATION_REPAIR_REQUIRED");
            summary["message"] = json!("Repair the DaVinci component with mh bridge davinci install before updating. The current CLI and component were preserved.");
            summary["bridgeDavinci"] = json!({"current":current,"candidateVerified":false}); return Ok(summary);
        }
        if current["component"]["installed"] != true { bail!("DaVinci installation changed before the update; retry"); }
        let candidate = candidate_bridge_report(&latest, &current, ctx).await
            .context("Could not verify the target CLI's DaVinci compatibility; the current CLI was preserved")?;
        summary["bridgeDavinci"] = json!({"current":current,"candidate":candidate,"candidateVerified":true});
        if candidate["component"]["available"] != true {
            summary["ok"] = json!(false); summary["code"] = json!("COMPONENT_INCOMPATIBLE");
            summary["message"] = json!("The installed DaVinci component is not compatible with the target CLI. The current CLI and entry points were preserved. Install a component compatible with both versions before retrying, or explicitly uninstall the component, update the CLI, then reinstall it; source projects and media are retained.");
            summary["repairCommands"] = json!(["mh bridge davinci uninstall","mh update","mh bridge davinci install"]); return Ok(summary);
        }
        Some(candidate)
    } else { None };
    ctx.cancelled()?;
    stop_idle(ctx).await?;
    #[cfg(windows)]
    {
        let request=PathBuf::from(std::env::var_os("MH_WINDOWS_UPDATE_REQUEST").context("Use the npm installation's mh command to update MotionHarness on Windows")?);
        if !request.is_absolute() { bail!("Invalid Windows update handoff"); }
        files::atomic_json(&request,&json!({"prefix":location.prefix,"root":location.root,"packageJson":package_json,"latest":latest,"summary":summary,"json":options.json,"timeoutSeconds":ctx.deadline.saturating_duration_since(Instant::now()).as_secs().max(1),"channel":ctx.channel.to_json()}))?;
        return Ok(json!({"handoff":true}));
    }
    #[cfg(unix)]
    {
    let install = async {
        ctx.npm_registry(&[
            "install",
            "--global",
            "--prefix",
            &location.prefix.to_string_lossy(),
            &format!("{PACKAGE}@{latest}"),
            "--include=optional",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
        ])
        .await?;
        ctx.cancelled()?;
        if files::json(package_json)?["version"] != latest {
            bail!("Installed entry package does not match the requested version");
        }
        let binary = resolve_binary(package_json)?;
        if ctx
            .run(&binary.to_string_lossy(), &["--version".into()])
            .await?
            != format!("mh {latest}")
        {
            bail!("Installed native binary version does not match the requested version");
        }
        if let Some(candidate) = &bridge_candidate {
            let installed = read_bridge_report(&binary, &latest, candidate, ctx).await?;
            if &installed != candidate { bail!("Installed CLI compatibility differs from the verified candidate"); }
            summary["bridgeDavinci"]["installed"] = installed;
            summary["bridgeDavinci"]["installedVerified"] = json!(true);
        }
        anyhow::Ok(())
    }
    .await;
    if let Err(error) = install {
        let prefix = location.prefix.to_string_lossy().replace('\'', "'\\''");
        bail!("{error:#}\nInstallation may be incomplete. Repair the same npm prefix with: npm install -g --prefix '{prefix}' {PACKAGE}@{latest} --include=optional --ignore-scripts");
    }
    summary["updated"] = json!(true);
    summary["installedVersion"] = json!(latest);
    Ok(summary)
    }
}
pub fn channel_command(action: &str, registry: Option<&str>, tag: Option<&str>, json_output: bool) -> Result<()> {
    let channel = match action {
        "show" => super::software_updates::current_source()?,
        "set" => super::software_updates::set_source(registry, tag)?,
        "reset" => super::software_updates::reset_source()?,
        _ => bail!("Unknown update channel action: {action}"),
    };
    let payload = json!({"ok": true, "channel": channel.to_json()});
    if json_output {
        println!("{}", serde_json::to_string(&payload)?);
    } else if channel.is_custom() {
        println!(
            "Update channel: custom (registry: {}, tag: {})",
            channel.registry.as_deref().unwrap_or("default"),
            channel.tag
        );
    } else {
        println!("Update channel: default (npm latest)");
    }
    Ok(())
}
pub fn command(check: bool, json: bool, timeout_seconds: Option<&str>) -> Result<()> {
    let options = Options {
        check,
        json,
        timeout: parse_timeout(timeout_seconds)?,
    };
    let package_json = entry()?;
    let channel = super::software_updates::current_source()?;
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;
    let result = runtime.block_on(async {
        let cancel = CancellationToken::new();
        let ctx = Context {
            cancel: cancel.clone(),
            signal: std::sync::Arc::new(std::sync::atomic::AtomicI32::new(0)),
            deadline: Instant::now() + Duration::from_secs(options.timeout),
            cwd: crate::platform::home().unwrap_or(std::env::current_dir()?),
            channel,
        };
        let received = ctx.signal.clone();
        let signals = tokio::spawn(async move {
            let signal = crate::platform::termination().await.unwrap_or(libc::SIGTERM);
            received.store(signal, std::sync::atomic::Ordering::SeqCst);
            cancel.cancel();
        });
        let result = update(&package_json, &options, &ctx).await;
        signals.abort();
        let signal = ctx.signal.load(std::sync::atomic::Ordering::SeqCst);
        if signal != 0 {
            return Err(Interrupted {
                signal,
                detail: result
                    .err()
                    .map(|error| format!("{error:#}"))
                    .unwrap_or_default(),
            }
            .into());
        }
        result
    })?;
    if result["handoff"]==true { return Ok(()); }
    if options.json {
        println!("{}", serde_json::to_string(&result)?);
    } else if let Some(message) = result["message"].as_str() {
        println!("{message}");
    } else if result["updated"] == true {
        println!(
            "MotionHarness updated: {} → {}",
            result["currentVersion"].as_str().unwrap(),
            result["installedVersion"].as_str().unwrap()
        );
    } else if result["updateAvailable"] == true {
        println!(
            "MotionHarness update available: {} → {}. Run mh update.",
            result["currentVersion"].as_str().unwrap(),
            result["latestVersion"].as_str().unwrap()
        );
    } else {
        println!(
            "MotionHarness {} is up to date (latest: {}).",
            result["currentVersion"].as_str().unwrap(),
            result["latestVersion"].as_str().unwrap()
        );
    }
    if result["ok"] == false {
        return Err(ReportedFailure.into());
    }
    Ok(())
}

pub(super) fn notifier_cache(package_json: &Path) -> Result<PathBuf> {
    let home = crate::platform::home()?;
    let base = std::env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .map(|path| path.join("mh"))
        .unwrap_or(if cfg!(windows){crate::platform::user_directory("cache", "Library/Caches/mh")?}else{home.join("Library/Caches/mh")});
    Ok(base.join("updates").join(format!(
        "{}.json",
        files::hash(package_json.to_string_lossy().as_bytes())
    )))
}

async fn notify(package_json: PathBuf, ctx: Context) -> Result<()> {
    let current = files::json(&package_json)?["version"]
        .as_str()
        .context("Invalid npm version")?
        .to_owned();
    let cache = notifier_cache(&package_json)?;
    let now = super::studio::now();
    let cached = files::json(&cache).unwrap_or(Value::Null);
    let interval = if ctx.channel.is_custom() { super::software_updates::CUSTOM_INTERVAL } else { INTERVAL };
    let channel_json = ctx.channel.to_json();
    let cache_matches = cached["channel"] == channel_json || (!ctx.channel.is_custom() && cached["channel"].is_null());
    let latest = if cache_matches
        && cached["checkedAt"]
            .as_u64()
            .is_some_and(|checked| now >= checked && now - checked < interval)
    {
        cached["latest"].as_str().map(str::to_owned)
    } else {
        files::private_directory(cache.parent().unwrap())?;
        files::atomic_json(&cache, &json!({"checkedAt":now,"channel":channel_json}))?;
        let latest = ctx.latest().await?;
        ctx.cancelled()?;
        files::atomic_json(&cache, &json!({"checkedAt":now,"latest":latest,"channel":channel_json}))?;
        Some(latest)
    };
    ctx.cancelled()?;
    if let Some(latest) = latest {
        if super::software_updates::is_eligible_update(&latest, &current, &ctx.channel)? {
            eprintln!("MotionHarness update available: {current} → {latest}. Run mh update (npm global installs); otherwise update with your package manager.");
        }
    }
    Ok(())
}
pub struct Notifier {
    cancel: CancellationToken,
    thread: Option<thread::JoinHandle<()>>,
}
impl Notifier {
    pub fn start(args: &[String]) -> Option<Self> {
        let text_output = args.windows(2).any(|pair| pair == ["--output-format", "text"]) || args.iter().any(|arg|arg=="--output-format=text");
        if !text_output || !std::io::stdin().is_terminal()
            || !std::io::stderr().is_terminal()
            || std::env::var_os("CI").is_some_and(|value| !value.is_empty())
            || std::env::var("MH_NO_UPDATE_NOTIFIER").as_deref() == Ok("1")
            || args.iter().any(|arg| {
                ["--json", "--help", "-h", "--version", "-V", "update"].contains(&arg.as_str())
            })
        {
            return None;
        }
        let package = entry().ok()?;
        if !super::software_updates::terminal_check_enabled() { return None; }
        let channel = super::software_updates::current_source().unwrap_or_default();
        let cancel = CancellationToken::new();
        let token = cancel.clone();
        let thread = thread::spawn(move || {
            if let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            {
                let cwd = crate::platform::home().unwrap_or_else(|_|std::env::current_dir().unwrap_or_default());
                let _ = runtime.block_on(notify(
                    package,
                    Context {
                        cancel: token,
                        signal: std::sync::Arc::new(std::sync::atomic::AtomicI32::new(0)),
                        deadline: Instant::now() + Duration::from_secs(3),
                        cwd,
                        channel,
                    },
                ));
            }
        });
        Some(Self {
            cancel,
            thread: Some(thread),
        })
    }
}
impl Drop for Notifier {
    fn drop(&mut self) {
        self.cancel.cancel();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn semver_matches_npm_ordering() -> Result<()> {
        for (a, b) in [
            ("0.9.9", "1.0.0"),
            ("1.0.0-alpha", "1.0.0-alpha.1"),
            ("1.0.0-alpha.9", "1.0.0-alpha.10"),
            ("1.0.0-1", "1.0.0-a"),
            ("1.0.0-rc.1", "1.0.0"),
            ("9007199254740992.0.0", "9007199254740993.0.0"),
        ] {
            assert_eq!(compare(a, b)?, Ordering::Less);
        }
        assert_eq!(compare("1.2.3+one", "1.2.3+two")?, Ordering::Equal);
        for invalid in [
            "1.0",
            "01.0.0",
            "1.0.0-01",
            "1.0.0-",
            "1.0.0+",
            "1.0.0;echo",
        ] {
            assert!(version(invalid).is_err());
        }
        Ok(())
    }
    #[test]
    fn update_options_are_bounded() -> Result<()> {
        assert_eq!(parse_timeout(None)?, 120);
        assert_eq!(parse_timeout(Some("5"))?, 5);
        assert!(parse_timeout(Some("0")).is_err());
        assert!(parse_timeout(Some("3601")).is_err());
        assert!(parse_timeout(Some("abc")).is_err());
        Ok(())
    }
    #[test]
    fn supported_platforms_include_linux_arm64() {
        for (os, arch, env) in [
            ("macos", "aarch64", ""),
            ("macos", "x86_64", ""),
            ("windows", "x86_64", ""),
            ("linux", "x86_64", "gnu"),
            ("linux", "aarch64", "gnu"),
        ] {
            assert!(is_supported_platform(os, arch, env), "{os}-{arch}-{env}");
        }
        for (os, arch, env) in [
            ("linux", "aarch64", "musl"),
            ("linux", "x86_64", ""),
            ("windows", "aarch64", ""),
            ("freebsd", "x86_64", ""),
        ] {
            assert!(!is_supported_platform(os, arch, env), "{os}-{arch}-{env}");
        }
    }
}
