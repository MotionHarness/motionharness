use super::{daemon, files, software_updates};
use crate::{build_info, platform, runtime_resources};
use anyhow::{bail, ensure, Context, Result};
use fs2::FileExt;
use mh_managed_assets::{cef, headless_shell, pnpm};
use crate::platform::is_link;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet}, fs::{self, File}, io::IsTerminal, path::{Path, PathBuf},
    sync::OnceLock, time::{Duration, Instant},
};

pub fn confirm(message: &str, yes: bool) -> Result<()> {
    if yes { return Ok(()); }
    ensure!(std::io::stdin().is_terminal(), "{message} Pass --yes to confirm.");
    eprintln!("{message} [y/N]");
    let mut answer = String::new();
    std::io::stdin().read_line(&mut answer)?;
    ensure!(matches!(answer.trim(), "y" | "Y" | "yes"), "Cancelled");
    Ok(())
}

fn plain(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|m| !is_link(&m))
}

fn entries(path: &Path) -> impl Iterator<Item=(String,PathBuf)> {
    let children = if plain(path) { fs::read_dir(path).ok() } else { None };
    children.into_iter().flatten().filter_map(Result::ok)
        .filter(|e| plain(&e.path())).map(|e| (e.file_name().to_string_lossy().into_owned(), e.path()))
}

pub(super) fn bytes(path: &Path) -> Result<u64> { measure(path, false, None) }

fn measure(path: &Path, cleaning: bool, inventory: Option<&HashSet<PathBuf>>) -> Result<u64> {
    let meta = path.symlink_metadata()?;
    if is_link(&meta) { return Ok(0); }
    if !meta.is_dir() {
        if let Some(known) = inventory { ensure!(known.contains(path), "Unrecognized file in cache"); }
        return Ok(meta.len());
    }
    let mut total = 0;
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        if cleaning && matches!(entry.file_name().to_str(), Some("mh.json" | "vmg.json" | ".git")) {
            bail!("Project inside cache");
        }
        total += measure(&entry.path(), cleaning, inventory)?;
    }
    Ok(total)
}

fn hex(name: &str) -> bool {
    name.len() == 64 && name.bytes().all(|b| b.is_ascii_hexdigit())
}

fn lock(base: &Path, key: &str) -> Result<File> {
    platform::lock_file_in_private_directory(&base.join(format!(".mh-{key}.lock")))
}

pub(super) fn update_lease(dir: &Path) -> Result<File> {
    let file = lock(dir, "storage")?;
    file.try_lock_exclusive().context("Storage is in use")?;
    Ok(file)
}

fn versions() -> [(&'static str, &'static str); 4] {
    [("cef-", cef::DEFAULT_CEF_RUNTIME_VERSION), ("chrome-headless-shell-", headless_shell::VERSION),
     ("pnpm-", pnpm::PNPM_VERSION), ("", build_info::get().media_package_version)]
}

pub(crate) fn protect(base: &Path) -> Result<()> {
    static LEASES: OnceLock<Vec<File>> = OnceLock::new();
    if LEASES.get().is_none() {
        let mut leases = Vec::new();
        let mut hold = |key: &str| -> Result<()> {
            let f = lock(base, key)?;
            FileExt::try_lock_shared(&f).context("MotionHarness cache is being cleaned")?;
            leases.push(f);
            Ok(())
        };
        hold("cache")?;
        for (prefix, version) in versions() { hold(&format!("{prefix}{version}"))?; }
        if let Some(payload) = build_info::get().embedded {
            hold(payload.sha256)?;
        }
        let _ = LEASES.set(leases);
    }
    Ok(())
}

#[derive(Default)]
struct Scan {
    clean: bool,
    all: bool,
    automatic: bool,
    totals: BTreeMap<&'static str, u64>,
    reclaimable: u64,
    removed: u64,
    skipped: Vec<PathBuf>,
}

impl Scan {
    fn item(&mut self, category: &'static str, path: &Path, remove: bool) {
        if self.automatic && !remove { return; }
        if !plain(path) { return; }
        let manifest = match category {
            "runtime" => Some(path.join("release-manifest.json")),
            "browser" | "media" | "tools" => Some(mh_managed_assets::receipt_path(path)),
            _ => None,
        };
        let inventory = manifest.filter(|m| remove && plain(m)).map(|m| {
            let mut paths = HashSet::from([m.clone()]);
            if let Ok(data) = files::json(&m) {
                for file in data["files"].as_array().into_iter().flatten() {
                    if let Some(relative) = file["path"].as_str() { paths.insert(path.join(relative)); }
                }
            }
            paths
        });
        let Ok(size) = measure(path, remove, inventory.as_ref()) else { self.skipped.push(path.into()); return; };
        if remove && self.clean {
            let result = if path.is_dir() { fs::remove_dir_all(path) } else { fs::remove_file(path) };
            if result.is_ok() { self.removed += size; return; }
            self.skipped.push(path.into());
        }
        *self.totals.entry(category).or_default() += size;
        if remove { self.reclaimable += size; }
    }

    fn resource(&mut self, base: &Path, category: &'static str, path: &Path, key: &str, obsolete: bool) {
        if !obsolete && !self.all { return self.item(category, path, false); }
        if ["MH_CEF_RUNTIME_DIR", "MH_MEDIA_ROOT", "MH_BROWSER_PATH", "MH_PNPM"].iter()
            .filter_map(std::env::var_os).any(|p| Path::new(&p).starts_with(path)) {
            self.skipped.push(path.into());
            return self.item(category, path, false);
        }
        let guard = lock(base, key).ok().filter(|f| f.try_lock_exclusive().is_ok());
        if guard.is_none() { self.skipped.push(path.into()); }
        self.item(category, path, guard.is_some());
    }

    fn temporary(&mut self, path: &Path, name: String) {
        let marker = path.with_file_name(name);
        if !plain(&marker) || (!self.all && !old(path)) { return; }
        let Ok(file) = platform::lock_file_in_private_directory(&marker) else { return; };
        if file.try_lock_exclusive().is_ok() { self.item("temporary", path, true); }
    }

    fn resources(&mut self, base: &Path) {
        let active = build_info::get().embedded.map(|p| p.sha256);
        let mut older = Vec::new();
        for (name, path) in entries(&base.join("runtime")) {
            if let Some((key, suffix)) = name.strip_prefix('.').and_then(|n| n.split_once('-')) {
                if hex(key) && temp_suffix(suffix) && path.is_dir() {
                    self.temporary(&path, format!("{key}.lock"));
                }
                continue;
            }
            if !hex(&name) || !path.is_dir() { continue; }
            if ["mh.json","vmg.json",".git"].iter().any(|key| path.join(key).exists()) {
                self.skipped.push(path);
                continue;
            }
            let manifest = path.join("release-manifest.json");
            if !plain(&manifest) || !files::json(&manifest).is_ok_and(|m| m["format"] == "mh-cli-resources" && m["cliVersion"].is_string() && m["files"].is_array()) { continue; }
            if Some(name.as_str()) == active {
                self.resource(base, "runtime", &path, &name, false);
            } else {
                let last = base.join("runtime").join(format!("{name}.lock")).symlink_metadata().or_else(|_| path.symlink_metadata()).and_then(|m| m.modified()).ok();
                older.push((last, name, path));
            }
        }
        older.sort_unstable();
        for (i, (_, key, path)) in older.into_iter().rev().enumerate() {
            self.resource(base, "runtime", &path, &key, i > 0);
        }
        for category in ["browser", "tools", "media"] {
            for (name, path) in entries(&base.join(category)) {
                let clean_name = name.trim_start_matches('.');
                let Some((prefix, current)) = versions().into_iter().find(|(p,_)| clean_name.starts_with(p) && (!p.is_empty() || category == "media")) else { continue; };
                let Some((version, _)) = clean_name[prefix.len()..].split_once('-') else { continue; };
                if version.is_empty() || !version.bytes().all(|b| b.is_ascii_digit() || b == b'.') { continue; }
                let key = format!("{prefix}{version}");
                if name.starts_with('.') {
                    let entry = clean_name.strip_suffix(".zip.part").or_else(|| clean_name.strip_suffix(".tar.gz.part"))
                        .or_else(|| clean_name.rsplit_once('-').filter(|(_, suffix)| path.is_dir() && temp_suffix(suffix))
                            .map(|(entry, _)| entry.strip_suffix("-seed").unwrap_or(entry)));
                    if let Some(entry) = entry { self.temporary(&path, format!(".{entry}.lock")); }
                    continue;
                }
                let receipt = mh_managed_assets::receipt_path(&path);
                if !path.is_dir() { continue; }
                if receipt.exists() {
                    if !plain(&receipt) || !mh_managed_assets::read_receipt(&path).is_some_and(|r| r.version == 1 && r.entry_name == name) { continue; }
                } else if !legacy_tool(&path, prefix) { continue; }
                self.resource(base, category, &path, &key, version != current);
            }
        }
    }

    fn updates(&mut self, dir: &Path, uninstall: Option<&Path>) -> Result<()> {
        let _lease = update_lease(dir)?;
        let prepared = files::json(&dir.join("prepared.json")).unwrap_or_default();
        let current = prepared["entry"].as_str().map(Path::new);
        let uncertain = dir.join("prepared.json").exists() && current.is_none();
        let installing = std::env::var_os("MH_NPM_PACKAGE_JSON").and_then(|p| PathBuf::from(p).parent()?.parent().map(|d| d.join(".mh-update.lock"))).is_some_and(|p| p.exists());
        if self.all && installing && (uninstall.is_none() || cfg!(windows)) { bail!("An update is in progress"); }
        for (name, path) in entries(dir) {
            if name == "npm-cache" {
                self.item("updates", &path, !installing || uninstall.is_some());
            } else if uuid_suffix(&name, "stage-") {
                let live = current.is_some_and(|p| p.starts_with(&path));
                let stale = !live || prepared["version"] == build_info::cli_version();
                self.item("updates", &path, self.all || (!uncertain && !installing && stale));
            } else if uuid_suffix(&name, "run-") && (old(&path) || self.all) && (!installing || uninstall.is_some()) {
                self.item("temporary", &path, true);
            }
        }
        if self.all {
            self.remove_files(dir, &["prepared.json","check.json","report.json","attempt.json","detected.json"]);
        }
        if let Some(package) = uninstall {
            let notifier = super::updates::notifier_cache(package)?;
            if notifier.is_file() && notifier.parent().is_some_and(plain) { self.item("updates", &notifier, true); }
            let previous = files::json(&dir.join("previous.json")).unwrap_or_default();
            if let Some(backup) = previous["backup"].as_str().map(Path::new) {
                if backup.parent().and_then(|p| p.canonicalize().ok()).as_deref() == package.parent().and_then(Path::parent) && backup.file_name().and_then(|n| n.to_str()).is_some_and(|n| uuid_suffix(n,".cli-previous-")) && plain(backup) &&
                    files::json(&backup.join("package.json")).is_ok_and(|m| m["name"] == "@motionharness/cli") {
                    self.item("updates", backup, true);
                }
            }
            self.remove_files(dir, &["previous.json","transaction.json","result.json","acknowledged.json"]);
            for (name, path) in entries(dir) {
                if name.strip_prefix("worker-").and_then(|n| n.strip_suffix(".mjs")).is_some_and(hex) { self.item("updates", &path, true); }
            }
        }
        Ok(())
    }
}

fn legacy_tool(path: &Path, prefix: &str) -> bool {
    let binary = match prefix {
        "chrome-headless-shell-" => "chrome-headless-shell",
        "pnpm-" => "pnpm",
        _ => return false,
    };
    path.with_file_name(format!("{}.lock",path.file_name().unwrap().to_string_lossy())).is_file()
        && path.join(format!("{binary}{}",std::env::consts::EXE_SUFFIX)).is_file()
}

fn temp_suffix(s: &str) -> bool {
    (s.len() == 6 && s.bytes().all(|b| b.is_ascii_alphanumeric())) || uuid::Uuid::parse_str(s).is_ok()
}

fn old(path: &Path) -> bool {
    path.symlink_metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|d| d.as_secs() >= 86400)
}

fn uuid_suffix(name: &str, prefix: &str) -> bool {
    name.strip_prefix(prefix).is_some_and(|s| uuid::Uuid::parse_str(s).is_ok())
}

impl Scan {
    fn remove_files(&mut self, dir: &Path, names: &[&str]) {
        if !dir.is_absolute() || !plain(dir) { return; }
        for name in names {
            let path = dir.join(name);
            if plain(&path) && fs::remove_file(&path).is_err() { self.skipped.push(path); }
        }
    }

    fn personal_data(&mut self) -> Result<()> {
        let settings = platform::settings_directory()?;
        self.remove_files(&settings, &["studio-preferences.json","studio-preferences.lock","studio-welcome.json","studio-install.json","studio-install.lock","recent-projects.json","software-update.json","agent-sync.json","agent-sync.lock","hook-delivery.json","marker-completion.json"]);
        if plain(&settings) {
            for folder in ["studio-handoffs","hub-requests","studio-cloud-shares","studio-review-receipts"] {
                let dir = settings.join(folder);
                for (file, _) in entries(&dir) {
                    if file.strip_suffix(".json").is_some_and(|key| hex(key) || uuid::Uuid::parse_str(key).is_ok()) { self.remove_files(&dir, &[&file]); }
                }
            }
        }
        let auth = std::env::var_os("MH_AUTH_DIR").map(PathBuf::from).map(Ok).unwrap_or_else(|| platform::user_directory("auth", ".mh/auth"))?;
        for (name, _) in entries(&auth) {
            if name.split_once('.').is_some_and(|(k,s)| hex(k) && matches!(s,"lock"|"json"|"pending.json")) { self.remove_files(&auth, &[&name]); }
        }
        let data = crate::telemetry::data_directory().context("Missing telemetry directory")?;
        self.remove_files(&data, &["policy.json","policy.lock","installation-id","upload-state.json","upload.lock"]);
        if data.is_absolute() && plain(&data) {
            for name in ["outbox","recent","operation-scopes","observed-results"] {
                let folder = data.join(name);
                for (file, _) in entries(&folder) {
                    let stem = file.strip_suffix(".json").unwrap_or_default();
                    let owned = match name {
                        "observed-results" => hex(stem),
                        "operation-scopes" => uuid::Uuid::parse_str(stem).is_ok(),
                        "outbox" => stem.split_once('-').is_some_and(|(pid,id)| pid.parse::<u32>().is_ok() && uuid::Uuid::parse_str(id).is_ok()),
                        _ => file.ends_with(".stamp"),
                    };
                    if owned { self.remove_files(&folder, &[&file]); }
                }
            }
        }
        Ok(())
    }
}

pub fn automatic() {
    let _ = scan(Scan { automatic:true, clean:true, ..Default::default() }, None, false);
}

pub fn command(action: &str, all: bool) -> Result<Value> {
    if action == "reveal" {
        platform::reveal_directory(&runtime_resources::cache_directory()?.path)?;
        return Ok(json!({"ok":true}));
    }
    if all {
        if let Some(descriptor) = daemon::discover()? {
            daemon::request(&descriptor, "POST", "/daemon/prepare-update", None)?;
        }
    }
    scan(Scan { clean:action == "clean", all, ..Default::default() }, None, false)
}

pub(super) fn uninstall(purge: bool, package: &Path) -> Result<Value> {
    scan(Scan { clean:true, all:true, ..Default::default() }, Some(package), purge)
}

fn scan(mut scan: Scan, uninstall: Option<&Path>, purge: bool) -> Result<Value> {
    let base = runtime_resources::cache_directory()?.path;
    let updates = software_updates::directory()?;
    let _idle = if scan.all {
        let dir = daemon::directory()?;
        let deadline = Instant::now() + Duration::from_secs(5);
        let acquire = |p: &Path| platform::acquire_private_lock(p, deadline, "Close active MotionHarness sessions first", || Ok(()));
        Some((acquire(&dir.join("startup.lock"))?, acquire(&dir.join("daemon.lock"))?, acquire(&base.join(".mh-cache.lock"))?))
    } else { None };
    if let Err(e) = scan.updates(&updates, uninstall) {
        if scan.all { return Err(e); }
        scan.skipped.push(updates.clone());
    }
    scan.resources(&base);
    if uninstall.is_some() {
        let dir = daemon::directory()?;
        scan.remove_files(&dir, &["daemon.json","studio-home.json","daemon.log","port.json"]);
        let previews = dir.join("recent-previews");
        for (name,_) in entries(&previews) {
            if name.strip_suffix(".png").is_some_and(super::project_entries::valid_token) { scan.remove_files(&previews, &[&name]); }
        }
        if purge {
            scan.remove_files(&updates, &["channel.json","preferences.json"]);
            scan.remove_files(&dir, &["projects.json"]);
            scan.personal_data()?;
        }
    }
    Ok(json!({"ok": true, "cacheDirectory":base, "updateDirectory":updates, "categories":scan.totals,
        "totalBytes":scan.totals.values().sum::<u64>(), "reclaimableBytes":scan.reclaimable,
        "removedBytes":scan.removed, "skipped":scan.skipped}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn in_use_assets_and_pending_downloads_survive_collection() -> Result<()> {
        let root = crate::test_support::private_tmp_dir("storage-tests");
        let base = root.path();
        let browser = base.join("browser");
        platform::private_directory(&browser)?;
        let asset = |version: &str| -> Result<PathBuf> {
            let name = format!("cef-{version}-win32-x64");
            let dir = browser.join(&name);
            platform::private_directory(&dir)?;
            files::atomic_json(&mh_managed_assets::receipt_path(&dir), &json!({"version":1,"entryName":name,"files":[]}))?;
            Ok(dir)
        };
        let current = asset(cef::DEFAULT_CEF_RUNTIME_VERSION)?;
        let older = asset("0.0.1")?;
        let hold = lock(base,"cef-0.0.1")?;
        FileExt::lock_shared(&hold)?;
        let download = browser.join(".cef-0.0.1-win32-x64.zip.part");
        fs::write(&download,b"pending")?;
        let writer = platform::lock_file_in_private_directory(&browser.join(".cef-0.0.1-win32-x64.lock"))?;
        writer.lock_exclusive()?;
        let mut scan = Scan { clean:true, automatic:true, ..Default::default() };
        scan.resources(base);
        assert!(current.exists() && older.exists() && download.exists());
        drop(hold);
        scan.resources(base);
        assert!(!older.exists() && download.exists());
        File::options().write(true).open(&download)?.set_modified(std::time::SystemTime::now()-Duration::from_secs(90000))?;
        scan.resources(base);
        assert!(download.exists());
        drop(writer);
        scan.resources(base);
        assert!(current.exists() && !download.exists());
        Ok(())
    }
}
