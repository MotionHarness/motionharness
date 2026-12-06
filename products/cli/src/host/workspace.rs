use super::{files, process};
use anyhow::{bail, Context, Result};
use icu_collator::{options::CollatorOptions, Collator, CollatorBorrowed};
use icu_locale_core::locale;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    cmp::Ordering,
    fs,
    path::{Component, Path},
    time::Duration,
    sync::{Arc, Mutex},
};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Serialize, Deserialize)]
pub struct SourceFile {
    pub path: String,
    pub bytes: Vec<u8>,
}
#[derive(Clone)]
pub struct Snapshot {
    pub files: Arc<[SourceFile]>,
    pub hash: String,
    verified: Arc<Mutex<Vec<Option<files::ContentStamp>>>>,
}

// Preserve the en-US ICU collation used for source identities, including
// punctuation/case/accent order. Compiled ICU4X data works on every supported
// host without depending on macOS's libicucore or versioned Linux ICU symbols.
// Comparing raw UTF-8 bytes would change existing source identities.
struct SourceOrder(CollatorBorrowed<'static>);
impl SourceOrder {
    fn new() -> Result<Self> {
        Collator::try_new(locale!("en-US").into(), CollatorOptions::default())
            .map(Self)
            .map_err(|error| {
                anyhow::anyhow!("Could not initialize source filename collation: {error}")
            })
    }
    fn compare(&self, left: &str, right: &str) -> Ordering {
        self.0.compare(left, right)
    }
}

pub fn relative_path(path: &str) -> Result<()> {
    crate::platform::validate_relative(path)?;
    if path.is_empty()
        || path.contains(['\\', '\0'])
        || Path::new(path).is_absolute()
        || path
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
        || Path::new(path)
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        bail!("Invalid workspace-relative path: {path}");
    }
    Ok(())
}

// Use the same source set, link policy and ordering for building and for
// checking an export. The fingerprint continues to describe bytes, not mtimes.
fn visit_sources(root: &Path, directory: &Path, order: &SourceOrder,
    visit: &mut impl FnMut(String, &Path, &fs::Metadata) -> Result<()>) -> Result<()> {
    let mut entries = fs::read_dir(directory)?.map(|entry| {
        let entry = entry?;
        let name = entry.file_name().into_string().map_err(|_| anyhow::anyhow!("Source filenames must be UTF-8"))?;
        Ok((name, entry))
    }).collect::<Result<Vec<_>>>()?;
    entries.sort_by(|left, right| order.compare(&left.0, &right.0));
    for (name, entry) in entries {
        if ["node_modules", ".git", ".mh", ".tmp"].contains(&name.as_str()) { continue; }
        let path = entry.path();
        let relative = crate::platform::portable_path(path.strip_prefix(root)?)?;
        if relative == "document.json" { continue; }
        let metadata = fs::symlink_metadata(&path)?;
        if crate::platform::is_link(&metadata) {
            if relative.split('/').any(|part| part == ".venv") {
                bail!("Source symlinks are not supported: {relative}. If this is a rebuildable Python environment, put it under .tmp/ and keep its scripts and dependency requirements in the project.");
            }
            bail!("Source symlinks are not supported: {relative}");
        }
        if metadata.is_dir() {
            visit_sources(root, &path, order, visit)?;
        } else if metadata.is_file() {
            visit(relative, &path, &metadata)?;
        }
    }
    Ok(())
}

impl Snapshot {
    pub fn read(root: &Path) -> Result<Self> {
        let mut files = Vec::new();
        let mut stamps = Vec::new();
        visit_sources(root, root, &SourceOrder::new()?, &mut |relative, path, metadata| {
            // Take the stamp before reading. Any intervening write makes it miss
            // on the next check instead of blessing bytes we did not read.
            stamps.push(Some(files::ContentStamp::from_metadata(metadata)));
            files.push(SourceFile { path: relative, bytes: fs::read(path)? });
            Ok(())
        })?;
        Self::with_stamps(files, stamps)
    }

    /// Verify every path, but only reread bytes whose identity may have changed.
    /// Restored snapshots compare bytes on first use; Windows does so every time.
    pub fn matches_workspace(&self, root: &Path) -> Result<bool> {
        let mut stamps = self.verified.lock().unwrap();
        let mut expected = self.files.iter().zip(stamps.iter_mut());
        let mut matches = true;
        visit_sources(root, root, &SourceOrder::new()?, &mut |relative, path, metadata| {
            if !matches { return Ok(()); }
            matches = match expected.next() {
                Some((file, verified)) if file.path == relative && metadata.len() == file.bytes.len() as u64 => {
                    let stamp = files::ContentStamp::from_metadata(metadata);
                    if *verified == Some(stamp) { true }
                    else if fs::read(path)? == file.bytes { *verified = Some(stamp); true }
                    else { false }
                }
                _ => false,
            };
            Ok(())
        })?;
        Ok(matches && expected.next().is_none())
    }

    /// Identify a current source difference after a version change. If a source
    /// changed back, or the scan fails, this cannot identify the earlier event.
    pub fn first_workspace_difference(&self, root: &Path) -> Result<Option<String>> {
        let stamps = self.verified.lock().unwrap();
        let mut remaining: std::collections::HashMap<_, _> = self.files.iter().zip(stamps.iter())
            .map(|(file, stamp)| (file.path.as_str(), (file, stamp))).collect();
        let mut difference = None;
        visit_sources(root, root, &SourceOrder::new()?, &mut |relative, path, metadata| {
            if difference.is_some() { return Ok(()); }
            match remaining.remove(relative.as_str()) {
                Some((file, stamp)) if metadata.len() == file.bytes.len() as u64 => {
                    let current = files::ContentStamp::from_metadata(metadata);
                    if *stamp != Some(current) && fs::read(path)? != file.bytes { difference = Some(relative); }
                },
                _ => difference = Some(relative),
            }
            Ok(())
        })?;
        if difference.is_none() { difference = remaining.keys().min().map(|path| (*path).to_owned()); }
        Ok(difference)
    }

    pub fn from_files(files: Vec<SourceFile>) -> Result<Self> {
        let stamps = vec![None; files.len()];
        Self::with_stamps(files, stamps)
    }

    fn with_stamps(files: Vec<SourceFile>, stamps: Vec<Option<files::ContentStamp>>) -> Result<Self> {
        let mut digest = Sha256::new();
        let mut paths = std::collections::HashSet::new();
        for file in &files {
            relative_path(&file.path)?;
            if !paths.insert(&file.path) {
                bail!("Duplicate source path: {}", file.path);
            }
            digest.update(serde_json::to_vec(&json!([file.path, file.bytes.len()]))?);
            digest.update(&file.bytes);
        }
        Ok(Self {
            files: files.into(),
            verified: Arc::new(Mutex::new(stamps)),
            hash: format!("{:x}", digest.finalize()),
        })
    }

    pub fn materialize(&self, project: &Path, directory: &Path) -> Result<()> {
        fs::create_dir_all(directory)?;
        for file in self.files.iter() {
            relative_path(&file.path)?;
            let path = directory.join(&file.path);
            fs::create_dir_all(path.parent().unwrap())?;
            fs::write(&path, &file.bytes)?;
        }
        if project.join("node_modules").is_dir() { crate::platform::link_directory(&project.join("node_modules"), &directory.join("node_modules"))?; }
        Ok(())
    }

    /// vmg.json is the legacy name; a missing config is reported as mh.json.
    fn config_bytes(&self) -> Result<&[u8]> {
        self.file("mh.json").or_else(|_| self.file("vmg.json")).map_err(|_| anyhow::anyhow!("Missing project config mh.json"))
    }

    pub fn config(&self) -> Result<Value> {
        let config: Value = serde_json::from_slice(self.config_bytes()?)?;
        super::domain::project::validate(&config)?;
        Ok(config)
    }

    pub fn file(&self, name: &str) -> Result<&[u8]> {
        self.files
            .iter()
            .find(|file| file.path == name)
            .map(|file| file.bytes.as_slice())
            .with_context(|| format!("Missing source file: {name}"))
    }
}

pub fn lock_identity(bytes: &[u8]) -> Result<String> {
    fn canonical(value: Value) -> Value {
        match value {
            Value::Object(values) => {
                let mut pairs = values.into_iter().collect::<Vec<_>>();
                pairs.sort_by(|left, right| left.0.encode_utf16().cmp(right.0.encode_utf16()));
                Value::Object(
                    pairs
                        .into_iter()
                        .map(|(key, value)| (key, canonical(value)))
                        .collect(),
                )
            }
            Value::Array(values) => Value::Array(values.into_iter().map(canonical).collect()),
            value => value,
        }
    }
    let value: Value = serde_yaml::from_slice(bytes)?;
    Ok(files::hash(&serde_json::to_vec(&canonical(value))?))
}

pub fn needs_dependencies(snapshot: &Snapshot) -> Result<bool> {
    // Restoring an unverified package must not require runnable scene settings.
    // Still reject unknown project contracts before deciding whether to install.
    let config: Value = serde_json::from_slice(snapshot.config_bytes()?)?;
    dependency_requirement(&config, snapshot.file("package.json").ok())
}

/// Shared by runnable projects and delivery notes; invalid manifests are never empty dependencies.
pub fn dependency_requirement(config: &Value, manifest: Option<&[u8]>) -> Result<bool> {
    let mut needed = super::domain::project::project_type(config)? != "standard";
    let Some(bytes) = manifest else { return Ok(needed); };
    let manifest: Value = serde_json::from_slice(bytes).context("Invalid package.json")?;
    if !manifest.is_object() { bail!("package.json must be an object"); }
    for key in ["dependencies", "devDependencies", "optionalDependencies"] {
        if let Some(value) = manifest.get(key) {
            let values = value.as_object().with_context(|| format!("package.json {key} must be an object"))?;
            if values.iter().any(|(name, version)| name.trim().is_empty() || version.as_str().is_none_or(|version| version.trim().is_empty())) {
                bail!("package.json {key} must map package names to non-empty version strings");
            }
            needed |= !values.is_empty();
        }
    }
    Ok(needed)
}

pub fn verify_dependencies(root: &Path, snapshot: &Snapshot) -> Result<()> {
    if !needs_dependencies(snapshot)? { return Ok(()); }
    let lock = snapshot.file("pnpm-lock.yaml")?;
    let installed = fs::read(root.join("node_modules/.pnpm/lock.yaml"))
        .context("Installed dependencies do not match the saved lockfile")?;
    if lock_identity(lock)? != lock_identity(&installed)? {
        bail!("Installed dependencies do not match this source version’s lockfile; prepare the locked dependencies before compiling or restoring");
    }
    Ok(())
}

pub async fn require_pnpm(root: &Path, cancel: &CancellationToken) -> Result<()> {
    let output = process::run(
        "pnpm",
        &["--ignore-workspace".into(), "--version".into()],
        root,
        None,
        cancel,
        Duration::from_secs(10),
    )
    .await
    .context("Installing project dependencies requires pnpm 10 or later on PATH")?;
    let version = String::from_utf8(output).context("Could not read the pnpm version")?;
    let version = version.trim();
    let major = version.split('.').next().and_then(|value| value.parse::<u32>().ok());
    if !major.is_some_and(|major| major >= 10) {
        bail!("Installing project dependencies requires pnpm 10 or later (found {version:?})");
    }
    Ok(())
}

pub async fn prepare_dependencies(
    root: &Path,
    snapshot: &Snapshot,
    cancel: &CancellationToken,
) -> Result<()> {
    if !needs_dependencies(snapshot)? { return Ok(()); }
    let unchanged = || -> Result<()> {
        for name in ["package.json", "pnpm-lock.yaml"] {
            let path = root.join(name);
            let bytes = fs::read(&path).map_err(|error| {
                let message = match (error.kind(), name) {
                    (std::io::ErrorKind::NotFound, "pnpm-lock.yaml") => format!(
                        "Missing project lockfile: {}. Run `pnpm install --ignore-workspace --ignore-scripts` in {} to generate it, then retry",
                        path.display(), root.display()
                    ),
                    (std::io::ErrorKind::NotFound, "package.json") => format!(
                        "Missing project manifest: {}. Open the project directory containing package.json, or restore package.json, then retry",
                        path.display()
                    ),
                    _ => format!(
                        "Cannot read project dependency file: {}. Check that this path is a readable file, then retry",
                        path.display()
                    ),
                };
                anyhow::Error::new(error).context(message)
            })?;
            if bytes != snapshot.file(name)? {
                bail!("Dependency inputs changed during preparation; retry with current work");
            }
        }
        Ok(())
    };
    unchanged()?;
    if verify_dependencies(root, snapshot).is_ok() {
        return Ok(());
    }
    require_pnpm(root, cancel).await?;
    unchanged()?;
    process::run(
        "pnpm",
        &[
            "install",
            "--ignore-workspace",
            "--frozen-lockfile",
            "--ignore-scripts",
        ]
        .map(str::to_owned),
        root,
        None,
        cancel,
        Duration::from_secs(120),
    )
    .await?;
    unchanged()?;
    verify_dependencies(root, snapshot)
}

pub async fn prepare_snapshot_dependencies(
    root: &Path,
    snapshot: &Snapshot,
    source_root: &Path,
    cancel: &CancellationToken,
) -> Result<()> {
    if verify_dependencies(root, snapshot).is_ok() {
        return Ok(());
    }
    let modules = source_root.join("node_modules");
    if fs::symlink_metadata(&modules).is_ok_and(|metadata| crate::platform::is_link(&metadata)) {
        #[cfg(windows)]
        junction::delete(&modules)?;
        #[cfg(unix)]
        fs::remove_file(modules)?;
    }
    prepare_dependencies(source_root, snapshot, cancel).await
}

pub fn initialize_standard(directory: &Path) -> Result<()> {
    let mut inputs = super::scaffold::standard_files();
    let manifest = directory.join("package.json");
    match fs::symlink_metadata(&manifest) {
        // Keep existing dependencies, module mode and user fields byte-for-byte.
        Ok(metadata) if metadata.is_file() && !crate::platform::is_link(&metadata) => {},
        Ok(_) => bail!("Project manifest must be a regular file, not a directory or link: {}", manifest.display()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            // A local manifest keeps package managers from selecting a parent
            // project. Empty dependencies do not require an install or lockfile.
            inputs.push(("package.json", b"{\n  \"private\": true,\n  \"dependencies\": {}\n}\n".to_vec()));
        },
        Err(error) => return Err(error).with_context(|| format!("Cannot inspect {}", manifest.display())),
    }
    initialize_files(directory, inputs)
}

pub fn initialize(directory: &Path, runtime: &Path, sdk: Option<&str>) -> Result<()> {
    let mut inputs = Vec::new();
    let candidate = runtime.join("node/sdk-candidate.tgz");
    let sdk = match sdk {
        Some(sdk) => sdk,
        None if candidate.is_file() => {
            inputs.push(("vendor/mh-sdk.tgz", fs::read(candidate)?));
            "file:./vendor/mh-sdk.tgz"
        }
        None => env!("CARGO_PKG_VERSION"),
    };
    inputs.extend(super::scaffold::pro_files(sdk));
    initialize_files(directory, inputs)
}

/// Both project types may be added to an existing asset directory. Preflight all
/// destinations, then use exclusive creation and roll back only our own files.
fn initialize_files(directory: &Path, mut inputs: Vec<(&str, Vec<u8>)>) -> Result<()> {
    use std::io::Write;
    fn metadata(path: &Path) -> Result<Option<fs::Metadata>> {
        match fs::symlink_metadata(path) {
            Ok(value) => Ok(Some(value)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error).with_context(|| format!("Cannot inspect {}", path.display())),
        }
    }
    let mut directories = std::collections::BTreeSet::from([directory.to_path_buf()]);
    // Include missing ancestors so a nested destination works without a
    // separate mkdir step. Existing ancestors are never removed on failure.
    let mut ancestor = directory;
    while let Some(parent) = ancestor.parent().filter(|path| !path.as_os_str().is_empty()) {
        if metadata(parent)?.is_some() { break; }
        directories.insert(parent.to_path_buf());
        ancestor = parent;
    }
    for name in ["mh.json", "vmg.json"] {
        if metadata(&directory.join(name))?.is_some() {
            bail!("Project config already exists: {}. Open this project with mh open, or choose a different directory for mh new", directory.join(name).display());
        }
    }
    // A user's ignore rules belong to the user; don't overwrite or extend them.
    // Search tools such as ripgrep read .gitignore only inside a git repository;
    // .ignore keeps dependencies out of searches in any project directory.
    for name in [".gitignore", ".ignore"] {
        if metadata(&directory.join(name))?.is_none() {
            inputs.push((name, b"node_modules/\n.mh/\n.tmp/\n".to_vec()));
        }
    }
    for (name, _) in &inputs {
        let path = directory.join(name);
        if metadata(&path)?.is_some() {
            bail!("Project initialization would overwrite {}. Move that file or choose a different directory for mh new; existing files were kept", path.display());
        }
        let mut parent = path.parent().unwrap();
        while parent != directory {
            directories.insert(parent.to_path_buf());
            parent = parent.parent().context("Generated path escaped its project")?;
        }
    }
    let mut missing_directories = Vec::new();
    for path in directories {
        match metadata(&path)? {
            Some(value) if value.is_dir() && !crate::platform::is_link(&value) => {},
            Some(_) => bail!("Project directory must be a regular directory, not a file or link: {}", path.display()),
            None => missing_directories.push(path),
        }
    }
    let mut created_files = Vec::new();
    let mut created_directories = Vec::new();
    let result = (|| -> Result<()> {
        for path in missing_directories {
            fs::create_dir(&path).with_context(|| format!("Cannot create project directory {}", path.display()))?;
            created_directories.push(path);
        }
        for (name, bytes) in inputs {
            let path = directory.join(name);
            let mut file = fs::OpenOptions::new().create_new(true).write(true).open(&path)
                .with_context(|| format!("Cannot create {}; existing files were kept", path.display()))?;
            created_files.push(path);
            file.write_all(&bytes)?;
        }
        Ok(())
    })();
    if result.is_err() {
        for path in created_files.into_iter().rev() { let _ = fs::remove_file(path); }
        for path in created_directories.into_iter().rev() { let _ = fs::remove_dir(path); }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dependency_detection_does_not_require_runnable_settings() -> Result<()> {
        let config = json!({"version":3,"projectType":"standard","runtimeVersion":1,"entry":"src/scene.js","width":0,"height":720,"duration":2,"fps":30});
        let snapshot = |config: &Value, manifest: Option<Value>| -> Result<Snapshot> {
            let mut files = vec![SourceFile { path: "mh.json".into(), bytes: serde_json::to_vec(config)? }];
            if let Some(manifest) = manifest { files.push(SourceFile { path: "package.json".into(), bytes: serde_json::to_vec(&manifest)? }); }
            Snapshot::from_files(files)
        };
        let unfinished = snapshot(&config, None)?;
        assert!(unfinished.config().is_err());
        assert!(!needs_dependencies(&unfinished)?);
        assert!(!needs_dependencies(&snapshot(&config, Some(json!({"dependencies":{}})))?)?);
        assert!(needs_dependencies(&snapshot(&config, Some(json!({"dependencies":{"three":"0.180.0"}})))?)?);
        for manifest in [json!([]), json!({"dependencies":[]}), json!({"dependencies":{"three":null}}), json!({"devDependencies":{"three":""}})] {
            assert!(needs_dependencies(&snapshot(&config, Some(manifest))?).is_err());
        }
        let mut unknown = config.clone();
        unknown["projectType"] = json!("unknown");
        assert!(needs_dependencies(&snapshot(&unknown, None)?).is_err());
        assert!(needs_dependencies(&snapshot(&json!({"version":2,"entry":"src/project.ts"}), None)?)?);
        Ok(())
    }

    #[test]
    fn export_source_check_detects_same_size_edits_and_changes_to_the_source_set() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("scene.js");
        fs::write(&path, "before")?;
        let snapshot = Snapshot::read(root.path())?;
        let modified = fs::metadata(&path)?.modified()?;
        fs::write(&path, "change")?;
        fs::File::options().write(true).open(&path)?.set_times(fs::FileTimes::new().set_modified(modified))?;
        assert!(!snapshot.matches_workspace(root.path())?);
        fs::write(&path, "before")?;
        assert!(snapshot.matches_workspace(root.path())?, "identical replacement is valid");
        let added = root.path().join("new.css");
        fs::write(&added, "")?;
        assert!(!snapshot.matches_workspace(root.path())?);
        fs::remove_file(added)?;
        fs::write(root.path().join("document.json"), "{}")?;
        assert!(snapshot.matches_workspace(root.path())?);
        fs::rename(&path, root.path().join("moved.js"))?;
        assert!(!snapshot.matches_workspace(root.path())?);
        Ok(())
    }

    #[test]
    fn source_snapshot_preserves_persisted_order_and_hash() -> Result<()> {
        let temporary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/workspace-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(temporary)?;
        for name in [
            "a.ts", "_z", "z", "é", "你好", "1.ts", "10.ts", "2.ts", "a-b",
        ] {
            // The original fixture overwrote a.ts with A.ts on a
            // case-insensitive filesystem. Preserve those bytes explicitly.
            fs::write(
                root.path().join(name),
                if name == "a.ts" { "A.ts" } else { name },
            )?;
        }
        let snapshot = Snapshot::read(root.path())?;
        let expected = json!({"hash":"20ce4d57ef6f1f2c06fe6958879f440945a0a5cd980727001267896d4dc4bfc2","paths":["_z","1.ts","10.ts","2.ts","a-b","a.ts","é","z","你好"]});
        assert_eq!(
            json!(snapshot
                .files
                .iter()
                .map(|file| &file.path)
                .collect::<Vec<_>>()),
            expected["paths"]
        );
        assert_eq!(snapshot.hash, expected["hash"]);
        Ok(())
    }

    #[test]
    fn source_order_matches_node_en_us_collation() -> Result<()> {
        let names = [
            "a.ts", "A.ts", "_z", "z", "é", "e\u{301}", "你好", "1.ts", "10.ts", "2.ts", "a-b",
            "a_b", "a b", "Å", "ä", "Ω", "Я", "日本", "🙂", "ﬀ", "ff",
        ];
        let output = std::process::Command::new("node")
            .args([
                "-e",
                "const names = JSON.parse(process.argv[1]); console.log(JSON.stringify(names.sort(new Intl.Collator('en-US').compare)));",
                &serde_json::to_string(&names)?,
            ])
            .output()
            .context("Node.js is required to verify source collation compatibility")?;
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let expected: Vec<String> = serde_json::from_slice(&output.stdout)?;
        let order = SourceOrder::new()?;
        let mut actual = names.to_vec();
        actual.sort_by(|left, right| order.compare(left, right));
        assert_eq!(actual, expected);
        assert_eq!(order.compare("a.ts", "A.ts"), Ordering::Less);
        assert_eq!(order.compare("é", "e\u{301}"), Ordering::Equal);
        Ok(())
    }

    #[test]
    fn difference_reports_current_added_changed_or_removed_source() -> Result<()> {
        let temporary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/workspace-diagnostics-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(&temporary)?;
        fs::write(root.path().join("scene.js"), b"one")?;
        let snapshot = Snapshot::read(root.path())?;
        assert_eq!(snapshot.first_workspace_difference(root.path())?, None);
        fs::write(root.path().join("scene.js"), b"two")?;
        assert_eq!(snapshot.first_workspace_difference(root.path())?.as_deref(), Some("scene.js"));
        fs::write(root.path().join("scene.js"), b"one")?;
        fs::write(root.path().join("extra.js"), b"extra")?;
        assert_eq!(snapshot.first_workspace_difference(root.path())?.as_deref(), Some("extra.js"));
        fs::remove_file(root.path().join("extra.js"))?;
        fs::remove_file(root.path().join("scene.js"))?;
        assert_eq!(snapshot.first_workspace_difference(root.path())?.as_deref(), Some("scene.js"));
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn venv_diagnostic_retains_source_link_rejection() -> Result<()> {
        let temporary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/workspace-diagnostics-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(&temporary)?;
        fs::create_dir_all(root.path().join(".venv/bin"))?;
        std::os::unix::fs::symlink("python3", root.path().join(".venv/bin/python"))?;
        let message = format!("{:#}", Snapshot::read(root.path()).err().unwrap());
        assert!(message.contains(".venv/bin/python") && message.contains(".tmp/"));
        fs::rename(root.path().join(".venv"), root.path().join(".tmp"))?;
        Snapshot::read(root.path())?;
        std::os::unix::fs::symlink("other.js", root.path().join("scene.js"))?;
        let message = format!("{:#}", Snapshot::read(root.path()).err().unwrap());
        assert!(message.contains("scene.js") && !message.contains("Python environment"));
        Ok(())
    }

    #[test]
    fn temporary_outputs_do_not_change_source_identity() -> Result<()> {
        let temporary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/workspace-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(temporary)?;
        fs::write(root.path().join("source.ts"), "export {};")?;
        let before = Snapshot::read(root.path())?;
        fs::create_dir_all(root.path().join(".tmp/previews/run"))?;
        fs::write(root.path().join(".tmp/previews/run/frame.png"), b"preview")?;
        fs::write(root.path().join(".tmp/scratch.ts"), "invalid scratch")?;
        let after = Snapshot::read(root.path())?;
        assert_eq!(before.hash, after.hash);
        assert_eq!(after.files.len(), 1);
        Ok(())
    }

    #[test]
    fn standard_initialization_creates_a_local_manifest_without_install_inputs() -> Result<()> {
        let temporary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/workspace-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(temporary)?;
        fs::write(root.path().join("package.json"), "{\"dependencies\":{\"parent-only\":\"1.0.0\"}}")?;
        let project = root.path().join("child");
        initialize_standard(&project)?;
        let snapshot = Snapshot::read(&project)?;
        let manifest: Value = serde_json::from_slice(snapshot.file("package.json")?)?;
        assert_eq!(manifest, json!({"private":true,"dependencies":{}}));
        assert!(!needs_dependencies(&snapshot)?);
        verify_dependencies(&project, &snapshot)?;
        assert!(!project.join("pnpm-lock.yaml").exists());
        assert!(!project.join("node_modules").exists());
        assert_eq!(snapshot.files.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(),
            vec![".gitignore", ".ignore", "mh.json", "package.json", "src/scene.js"]);
        Ok(())
    }

    #[test]
    fn standard_initialization_preserves_existing_manifests_and_assets() -> Result<()> {
        let temporary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/workspace-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(temporary)?;
        for (index, manifest) in [
            "{\n  \"type\": \"module\", \"dependencies\": {\"three\": \"0.180.0\"}, \"custom\": true\n}\n",
            "{\"type\":\"commonjs\",\"scripts\":{\"build\":\"node helper.js\"}}\n",
            "{\"private\":true}",
            // Initialization does not add new content validation to existing files.
            "{ unfinished manifest",
        ].iter().enumerate() {
            let project = root.path().join(index.to_string());
            fs::create_dir_all(project.join("assets"))?;
            fs::write(project.join("assets/original.svg"), "original asset")?;
            fs::write(project.join("package.json"), manifest)?;
            initialize_standard(&project)?;
            assert_eq!(fs::read_to_string(project.join("package.json"))?, *manifest);
            assert_eq!(fs::read_to_string(project.join("assets/original.svg"))?, "original asset");
            assert!(!project.join("pnpm-lock.yaml").exists());
            assert!(!project.join("node_modules").exists());
        }
        let invalid = root.path().join("invalid");
        fs::create_dir_all(invalid.join("package.json"))?;
        assert!(initialize_standard(&invalid).unwrap_err().to_string().contains("manifest must be a regular file"));
        assert_eq!(fs::read_dir(&invalid)?.count(), 1);
        Ok(())
    }

    #[test]
    fn initialization_rolls_back_created_manifest_on_exclusive_write_failure() -> Result<()> {
        let temporary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/workspace-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(temporary)?;
        fs::write(root.path().join("asset.svg"), "original asset")?;
        // Duplicate destinations simulate an exclusive-create collision after
        // preflight, when rollback must include the manifest and new directories.
        let result = initialize_files(root.path(), vec![
            ("package.json", b"{\"private\":true,\"dependencies\":{}}".to_vec()),
            ("src/scene.js", b"export default () => ({});".to_vec()),
            ("src/scene.js", b"conflict".to_vec()),
        ]);
        assert!(result.unwrap_err().to_string().contains("existing files were kept"));
        assert_eq!(fs::read_dir(root.path())?.count(), 1);
        assert_eq!(fs::read_to_string(root.path().join("asset.svg"))?, "original asset");
        Ok(())
    }

    #[test]
    #[cfg(unix)]
    fn standard_initialization_rejects_linked_manifests_without_writes() -> Result<()> {
        let temporary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/workspace-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(temporary)?;
        let target = root.path().join("existing.json");
        fs::write(&target, "{\"private\":true}")?;
        for name in ["existing.json", "missing.json"] {
            let project = root.path().join(format!("project-{name}"));
            fs::create_dir(&project)?;
            std::os::unix::fs::symlink(root.path().join(name), project.join("package.json"))?;
            assert!(initialize_standard(&project).unwrap_err().to_string().contains("manifest must be a regular file"));
            assert_eq!(fs::read_dir(&project)?.count(), 1);
        }
        assert_eq!(fs::read_to_string(&target)?, "{\"private\":true}");
        Ok(())
    }

    #[test]
    fn initialization_preserves_existing_destinations_and_creates_new_projects() -> Result<()> {
        let temporary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/standard-next/workspace-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(temporary)?;
        let runtime = root.path().join("runtime");
        for kind in ["standard", "pro"] {
            let initialize_project = |path: &Path| if kind == "standard" { initialize_standard(path) } else { initialize(path, &runtime, None) };
            let destination = root.path().join(kind);
            fs::create_dir_all(destination.join("assets"))?;
            fs::create_dir(destination.join("src"))?;
            fs::write(destination.join("assets/original.svg"), "original asset")?;
            fs::write(destination.join("src/existing.js"), "existing source")?;
            fs::write(destination.join(".gitignore"), "my-custom-rule\n")?;
            initialize_project(&destination)?;
            assert_eq!(fs::read_to_string(destination.join("assets/original.svg"))?, "original asset");
            assert_eq!(fs::read_to_string(destination.join("src/existing.js"))?, "existing source");
            assert_eq!(fs::read_to_string(destination.join(".gitignore"))?, "my-custom-rule\n");
            assert_eq!(Snapshot::read(&destination)?.config()?["projectType"], kind);
            let before = Snapshot::read(&destination)?.hash;
            assert!(initialize_project(&destination).unwrap_err().to_string().contains("Project config already exists"));
            assert_eq!(Snapshot::read(&destination)?.hash, before);

            // A conflict late in the template must not leave earlier files behind.
            let conflict = root.path().join(format!("{kind}-conflict"));
            fs::create_dir_all(conflict.join("src"))?;
            let entry = if kind == "standard" { "src/scene.js" } else { "src/project.ts" };
            fs::write(conflict.join(entry), "existing entry")?;
            let before = Snapshot::read(&conflict)?.hash;
            assert!(initialize_project(&conflict).unwrap_err().to_string().contains("would overwrite"));
            assert_eq!(Snapshot::read(&conflict)?.hash, before);

            let fresh = root.path().join(format!("{kind}-fresh/nested/project"));
            initialize_project(&fresh)?;
            assert_eq!(Snapshot::read(&fresh)?.config()?["projectType"], kind);
            assert!(fresh.join(".gitignore").is_file());
        }
        let file = root.path().join("existing-file");
        fs::write(&file, "existing file")?;
        assert!(initialize(&file, &runtime, None).is_err());
        assert_eq!(fs::read_to_string(file)?, "existing file");
        Ok(())
    }

    #[test]
    #[cfg(unix)]
    fn initialization_rejects_linked_template_directories_without_writes() -> Result<()> {
        let temporary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/standard-next/workspace-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(temporary)?;
        let outside = root.path().join("assets");
        fs::create_dir(&outside)?;
        let destination = root.path().join("project");
        fs::create_dir(&destination)?;
        std::os::unix::fs::symlink(&outside, destination.join("src"))?;
        assert!(initialize_standard(&destination).is_err());
        assert_eq!(fs::read_dir(&outside)?.count(), 0);
        assert_eq!(fs::read_dir(&destination)?.count(), 1);
        Ok(())
    }

    #[test]
    fn lock_identity_ignores_yaml_key_order_and_comments() -> Result<()> {
        assert_eq!(
            lock_identity(b"lockfileVersion: '9.0'\nsettings:\n  b: true\n  a: false\n")?,
            lock_identity(b"# generated\nsettings: {a: false, b: true}\nlockfileVersion: '9.0'\n")?
        );
        Ok(())
    }
}
