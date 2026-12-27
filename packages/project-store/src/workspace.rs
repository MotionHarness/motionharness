use crate::{files, platform};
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
    sync::{Arc, Mutex},
};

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
    platform::validate_relative(path)?;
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

fn visit_sources(
    root: &Path,
    directory: &Path,
    order: &SourceOrder,
    visit: &mut impl FnMut(String, &Path, &fs::Metadata) -> Result<()>,
) -> Result<()> {
    let mut entries = fs::read_dir(directory)?
        .map(|entry| {
            let entry = entry?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| anyhow::anyhow!("Source filenames must be UTF-8"))?;
            Ok((name, entry))
        })
        .collect::<Result<Vec<_>>>()?;
    entries.sort_by(|left, right| order.compare(&left.0, &right.0));
    for (name, entry) in entries {
        if ["node_modules", ".git", ".mh", ".tmp"].contains(&name.as_str()) {
            continue;
        }
        let path = entry.path();
        let relative = platform::portable_path(path.strip_prefix(root)?)?;
        if relative == "document.json" {
            continue;
        }
        let metadata = fs::symlink_metadata(&path)?;
        if platform::is_link(&metadata) {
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
        visit_sources(
            root,
            root,
            &SourceOrder::new()?,
            &mut |relative, path, metadata| {
                stamps.push(Some(files::ContentStamp::from_metadata(metadata)));
                files.push(SourceFile {
                    path: relative,
                    bytes: fs::read(path)?,
                });
                Ok(())
            },
        )?;
        Self::with_stamps(files, stamps)
    }

    pub fn matches_workspace(&self, root: &Path) -> Result<bool> {
        let mut stamps = self.verified.lock().unwrap();
        let mut expected = self.files.iter().zip(stamps.iter_mut());
        let mut matches = true;
        visit_sources(
            root,
            root,
            &SourceOrder::new()?,
            &mut |relative, path, metadata| {
                if !matches {
                    return Ok(());
                }
                matches = match expected.next() {
                    Some((file, verified))
                        if file.path == relative && metadata.len() == file.bytes.len() as u64 =>
                    {
                        let stamp = files::ContentStamp::from_metadata(metadata);
                        if *verified == Some(stamp) {
                            true
                        } else if fs::read(path)? == file.bytes {
                            *verified = Some(stamp);
                            true
                        } else {
                            false
                        }
                    }
                    _ => false,
                };
                Ok(())
            },
        )?;
        Ok(matches && expected.next().is_none())
    }

    pub fn first_workspace_difference(&self, root: &Path) -> Result<Option<String>> {
        let stamps = self.verified.lock().unwrap();
        let mut remaining: std::collections::HashMap<_, _> = self
            .files
            .iter()
            .zip(stamps.iter())
            .map(|(file, stamp)| (file.path.as_str(), (file, stamp)))
            .collect();
        let mut difference = None;
        visit_sources(
            root,
            root,
            &SourceOrder::new()?,
            &mut |relative, path, metadata| {
                if difference.is_some() {
                    return Ok(());
                }
                match remaining.remove(relative.as_str()) {
                    Some((file, stamp)) if metadata.len() == file.bytes.len() as u64 => {
                        let current = files::ContentStamp::from_metadata(metadata);
                        if *stamp != Some(current) && fs::read(path)? != file.bytes {
                            difference = Some(relative);
                        }
                    }
                    _ => difference = Some(relative),
                }
                Ok(())
            },
        )?;
        if difference.is_none() {
            difference = remaining.keys().min().map(|path| (*path).to_owned());
        }
        Ok(difference)
    }

    pub fn from_files(files: Vec<SourceFile>) -> Result<Self> {
        let stamps = vec![None; files.len()];
        Self::with_stamps(files, stamps)
    }

    fn with_stamps(
        files: Vec<SourceFile>,
        stamps: Vec<Option<files::ContentStamp>>,
    ) -> Result<Self> {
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
        if project.join("node_modules").is_dir() {
            platform::link_directory(
                &project.join("node_modules"),
                &directory.join("node_modules"),
            )?;
        }
        Ok(())
    }

    fn config_bytes(&self) -> Result<&[u8]> {
        self.file("mh.json")
            .or_else(|_| self.file("vmg.json"))
            .map_err(|_| anyhow::anyhow!("Missing project config mh.json"))
    }

    pub fn config(&self) -> Result<Value> {
        let config: Value = serde_json::from_slice(self.config_bytes()?)?;
        mh_edit_kernel::project::validate(&config)?;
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
    let mut docs = Vec::new();
    for document in serde_yaml::Deserializer::from_slice(bytes) {
        let mut value = Value::deserialize(document)?;
        value.sort_all_objects();
        docs.push(value);
    }
    let normalized = match docs.len() {
        0 => Value::Null,
        1 => docs.into_iter().next().unwrap(),
        _ => Value::Array(docs),
    };
    Ok(files::hash(&serde_json::to_vec(&normalized)?))
}

pub fn needs_dependencies(snapshot: &Snapshot) -> Result<bool> {
    let config: Value = serde_json::from_slice(snapshot.config_bytes()?)?;
    dependency_requirement(&config, snapshot.file("package.json").ok())
}

pub fn dependency_requirement(config: &Value, manifest: Option<&[u8]>) -> Result<bool> {
    mh_edit_kernel::project::project_type(config)?;
    let Some(bytes) = manifest else {
        return Ok(false);
    };
    let manifest: Value = serde_json::from_slice(bytes).context("Invalid package.json")?;
    if !manifest.is_object() {
        bail!("package.json must be an object");
    }
    let mut needed = false;
    for key in ["dependencies", "devDependencies", "optionalDependencies"] {
        if let Some(value) = manifest.get(key) {
            let values = value
                .as_object()
                .with_context(|| format!("package.json {key} must be an object"))?;
            if values.iter().any(|(name, version)| {
                name.trim().is_empty()
                    || version
                        .as_str()
                        .is_none_or(|version| version.trim().is_empty())
            }) {
                bail!("package.json {key} must map package names to non-empty version strings");
            }
            needed |= !values.is_empty();
        }
    }
    Ok(needed)
}

pub fn verify_dependencies(root: &Path, snapshot: &Snapshot) -> Result<()> {
    if !needs_dependencies(snapshot)? {
        return Ok(());
    }
    let lock = snapshot.file("pnpm-lock.yaml")?;
    let installed = fs::read(root.join("node_modules/.pnpm/lock.yaml"))
        .context("Installed dependencies do not match the saved lockfile")?;
    if lock_identity(lock)? != lock_identity(&installed)? {
        bail!("Installed dependencies do not match this source version’s lockfile; prepare the locked dependencies before compiling or restoring");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_snapshot_preserves_persisted_order_and_hash() -> Result<()> {
        let root = tempfile::tempdir()?;
        for name in [
            "a.ts", "_z", "z", "é", "你好", "1.ts", "10.ts", "2.ts", "a-b",
        ] {
            fs::write(
                root.path().join(name),
                if name == "a.ts" { "A.ts" } else { name },
            )?;
        }
        let snapshot = Snapshot::read(root.path())?;
        assert_eq!(
            snapshot.hash,
            "20ce4d57ef6f1f2c06fe6958879f440945a0a5cd980727001267896d4dc4bfc2"
        );
        Ok(())
    }

    #[test]
    fn lock_identity_ignores_yaml_key_order_and_comments() -> Result<()> {
        assert_eq!(
            lock_identity(b"lockfileVersion: '9.0'\nsettings:\n  b: true\n  a: false\n")?,
            lock_identity(
                b"# generated\nsettings: {a: false, b: true}\nlockfileVersion: '9.0'\n"
            )?
        );
        assert_eq!(
            lock_identity(b"lockfileVersion: '9.0'\n---\npackages:\n  b: 2\n  a: 1\n")?,
            lock_identity(b"lockfileVersion: '9.0'\n---\npackages: {a: 1, b: 2}\n")?
        );
        Ok(())
    }

    #[test]
    fn pro_project_without_declared_dependencies_does_not_require_lockfile() -> Result<()> {
        let pro_cfg = serde_json::json!({
            "version": 3,
            "projectType": "pro",
            "runtimeVersion": 1,
            "entry": "src/project.tsx"
        });
        assert!(!dependency_requirement(&pro_cfg, None)?);
        assert!(!dependency_requirement(
            &pro_cfg,
            Some(br#"{"name":"zero-dep","private":true}"#)
        )?);
        assert!(dependency_requirement(
            &pro_cfg,
            Some(br#"{"name":"with-dep","dependencies":{"three":"0.180.0"}}"#)
        )?);
        Ok(())
    }
}
