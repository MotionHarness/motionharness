pub use mh_project_store::workspace::{
    dependency_requirement, needs_dependencies, relative_path, verify_dependencies, Snapshot,
    SourceFile,
};

use super::process;
use anyhow::{bail, Context, Result};
use std::{fs, path::Path, time::Duration};
use tokio_util::sync::CancellationToken;

pub async fn pnpm_executable() -> Result<String> {
    let cache_base = crate::runtime_resources::cache_base().ok();
    let resolved = tokio::task::spawn_blocking(move || {
        mh_project_store::managed_pnpm::executable(cache_base.as_deref())
    })
    .await??;
    Ok(resolved.to_string_lossy().into_owned())
}

pub async fn run_pnpm(
    args: &[String],
    cwd: &Path,
    cancel: &CancellationToken,
    timeout: Duration,
) -> Result<Vec<u8>> {
    let program = pnpm_executable().await?;
    process::run_with_env(
        &program,
        args,
        cwd,
        &[("npm_config_manage_package_manager_versions", "false")],
        None,
        cancel,
        timeout,
    )
    .await
}

pub async fn require_pnpm(root: &Path, cancel: &CancellationToken) -> Result<()> {
    let output = run_pnpm(
        &["--ignore-workspace".into(), "--version".into()],
        root,
        cancel,
        Duration::from_secs(10),
    )
    .await
    .context("Installing project dependencies requires pnpm 10 or later on PATH")?;
    let version = String::from_utf8(output).context("Could not read the pnpm version")?;
    let version = version.trim();
    let major = version
        .split('.')
        .next()
        .and_then(|value| value.parse::<u32>().ok());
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
    if !needs_dependencies(snapshot)? {
        return Ok(());
    }
    let unchanged = || -> Result<()> {
        for name in ["package.json", "pnpm-lock.yaml"] {
            let path = root.join(name);
            let bytes = fs::read(&path).map_err(|error| {
                let message = match (error.kind(), name) {
                    (std::io::ErrorKind::NotFound, "pnpm-lock.yaml") => format!(
                        "Missing project lockfile: {}. Run `pnpm install --ignore-workspace --ignore-scripts` in {} to generate it, then retry",
                        path.display(),
                        root.display()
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
    run_pnpm(
        &[
            "install",
            "--ignore-workspace",
            "--frozen-lockfile",
            "--ignore-scripts",
        ]
        .map(str::to_owned),
        root,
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
        Ok(metadata) if metadata.is_file() && !crate::platform::is_link(&metadata) => {}
        Ok(_) => bail!(
            "Project manifest must be a regular file, not a directory or link: {}",
            manifest.display()
        ),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            inputs.push((
                "package.json",
                b"{\n  \"private\": true,\n  \"dependencies\": {}\n}\n".to_vec(),
            ));
        }
        Err(error) => {
            return Err(error).with_context(|| format!("Cannot inspect {}", manifest.display()))
        }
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
        None => crate::build_info::cli_version(),
    };
    inputs.extend(super::scaffold::pro_files(sdk));
    initialize_files(directory, inputs)
}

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
    let mut ancestor = directory;
    while let Some(parent) = ancestor
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
    {
        if metadata(parent)?.is_some() {
            break;
        }
        directories.insert(parent.to_path_buf());
        ancestor = parent;
    }
    for name in ["mh.json", "vmg.json"] {
        if metadata(&directory.join(name))?.is_some() {
            bail!(
                "Project config already exists: {}. Open this project with mh open, or choose a different directory for mh new",
                directory.join(name).display()
            );
        }
    }
    for name in [".gitignore", ".ignore"] {
        if metadata(&directory.join(name))?.is_none() {
            inputs.push((name, b"node_modules/\n.mh/\n.tmp/\n".to_vec()));
        }
    }
    for (name, _) in &inputs {
        let path = directory.join(name);
        if metadata(&path)?.is_some() {
            bail!(
                "Project initialization would overwrite {}. Move that file or choose a different directory for mh new; existing files were kept",
                path.display()
            );
        }
        let mut parent = path.parent().unwrap();
        while parent != directory {
            directories.insert(parent.to_path_buf());
            parent = parent
                .parent()
                .context("Generated path escaped its project")?;
        }
    }
    let mut missing_directories = Vec::new();
    for path in directories {
        match metadata(&path)? {
            Some(value) if value.is_dir() && !crate::platform::is_link(&value) => {}
            Some(_) => bail!(
                "Project directory must be a regular directory, not a file or link: {}",
                path.display()
            ),
            None => missing_directories.push(path),
        }
    }
    let mut created_files = Vec::new();
    let mut created_directories = Vec::new();
    let result = (|| -> Result<()> {
        for path in missing_directories {
            fs::create_dir(&path)
                .with_context(|| format!("Cannot create project directory {}", path.display()))?;
            created_directories.push(path);
        }
        for (name, bytes) in inputs {
            let path = directory.join(name);
            let mut file = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&path)
                .with_context(|| {
                    format!("Cannot create {}; existing files were kept", path.display())
                })?;
            created_files.push(path);
            file.write_all(&bytes)?;
        }
        Ok(())
    })();
    if result.is_err() {
        for path in created_files.into_iter().rev() {
            let _ = fs::remove_file(path);
        }
        for path in created_directories.into_iter().rev() {
            let _ = fs::remove_dir(path);
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn standard_initialization_creates_a_local_manifest_without_install_inputs() -> Result<()> {
        let temporary =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../.tmp/workspace-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(temporary)?;
        fs::write(
            root.path().join("package.json"),
            "{\"dependencies\":{\"parent-only\":\"1.0.0\"}}",
        )?;
        let project = root.path().join("child");
        initialize_standard(&project)?;
        let snapshot = Snapshot::read(&project)?;
        let manifest: Value = serde_json::from_slice(snapshot.file("package.json")?)?;
        assert_eq!(manifest, json!({"private":true,"dependencies":{}}));
        assert!(!needs_dependencies(&snapshot)?);
        verify_dependencies(&project, &snapshot)?;
        assert!(!project.join("pnpm-lock.yaml").exists());
        assert!(!project.join("node_modules").exists());
        assert_eq!(
            snapshot
                .files
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>(),
            vec![
                ".gitignore",
                ".ignore",
                "mh.json",
                "package.json",
                "src/scene.js"
            ]
        );
        Ok(())
    }

    #[test]
    fn initialization_preserves_existing_destinations_and_creates_new_projects() -> Result<()> {
        let temporary = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../.tmp/standard-next/workspace-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(temporary)?;
        let runtime = root.path().join("runtime");
        for kind in ["standard", "pro"] {
            let initialize_project = |path: &Path| {
                if kind == "standard" {
                    initialize_standard(path)
                } else {
                    initialize(path, &runtime, None)
                }
            };
            let destination = root.path().join(kind);
            fs::create_dir_all(destination.join("assets"))?;
            fs::create_dir(destination.join("src"))?;
            fs::write(destination.join("assets/original.svg"), "original asset")?;
            fs::write(destination.join("src/existing.js"), "existing source")?;
            fs::write(destination.join(".gitignore"), "my-custom-rule\n")?;
            initialize_project(&destination)?;
            assert_eq!(
                fs::read_to_string(destination.join("assets/original.svg"))?,
                "original asset"
            );
            assert_eq!(
                fs::read_to_string(destination.join("src/existing.js"))?,
                "existing source"
            );
            assert_eq!(
                fs::read_to_string(destination.join(".gitignore"))?,
                "my-custom-rule\n"
            );
            assert_eq!(Snapshot::read(&destination)?.config()?["projectType"], kind);
            let before = Snapshot::read(&destination)?.hash;
            assert!(initialize_project(&destination)
                .unwrap_err()
                .to_string()
                .contains("Project config already exists"));
            assert_eq!(Snapshot::read(&destination)?.hash, before);
        }
        Ok(())
    }
}
