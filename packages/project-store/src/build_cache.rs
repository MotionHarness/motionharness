use crate::{
    files,
    protocol::{
        BuildArtifactManifest, BuilderKind, ProjectType, SubprojectId, RUNTIME_ENTRY_VERSION,
    },
    workspace::{self, Snapshot},
};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    ffi::{c_char, CString},
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
};
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BuilderCapability {
    RustSupported,
    RequiresViteCompat { reason: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BuildPolicy {
    Auto,
    ForceRust,
    ForceVite,
}

#[derive(Clone, Debug)]
pub struct BuildRequest {
    pub project_root: PathBuf,
    pub output_directory: PathBuf,
    pub cache_key: String,
    pub source_hash: String,
    pub runtime_entry_version: String,
    pub performance: bool,
}

#[derive(Debug)]
pub enum BuildBackendError {
    CompatibilityRequired(String),
    Failed(anyhow::Error),
}

impl std::fmt::Display for BuildBackendError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::CompatibilityRequired(reason) => write!(f, "Compatibility builder required: {reason}"),
            Self::Failed(error) => write!(f, "{error:#}"),
        }
    }
}

impl std::error::Error for BuildBackendError {}

#[derive(Clone, Debug)]
pub struct BuildResult {
    pub manifest: BuildArtifactManifest,
    pub cache_hit: bool,
    pub selection_reason: String,
}

#[derive(Debug)]
pub struct BuildError {
    pub message: String,
    pub builder: BuilderKind,
    pub attempted_source_hash: String,
    pub last_valid: Option<BuildArtifactManifest>,
}

impl std::fmt::Display for BuildError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.last_valid {
            Some(valid) => write!(
                f,
                "{} (last valid build {} for source {} retained)",
                self.message, valid.build_id, valid.source_hash
            ),
            None => write!(f, "{}", self.message),
        }
    }
}

impl std::error::Error for BuildError {}

pub trait SceneBuilderBackend: Send + Sync {
    fn kind(&self) -> BuilderKind;
    fn version(&self) -> &str;
    fn build(&self, request: &BuildRequest) -> std::result::Result<BuildArtifactManifest, BuildBackendError>;
}

pub fn inspect_builder_capability(
    snapshot: &Snapshot,
    config: &Value,
) -> Result<BuilderCapability> {
    if let Some(vite_config) = snapshot.files.iter().find(|file| {
        !file.path.contains('/') && file.path.starts_with("vite.config.")
    }) {
        return Ok(BuilderCapability::RequiresViteCompat {
            reason: format!("Project defines custom Vite configuration ({})", vite_config.path),
        });
    }
    let project_type = ProjectType::parse(mh_edit_kernel::project::validate(config)?)?;
    if project_type == ProjectType::Standard
        && config["audio"].as_array().is_some_and(|tracks| !tracks.is_empty())
    {
        return Ok(BuilderCapability::RequiresViteCompat {
            reason: "Standard audio tracks require Vite asset URL bundling".into(),
        });
    }
    Ok(BuilderCapability::RustSupported)
}

pub fn compute_cache_key(
    project_root: &Path,
    snapshot: &Snapshot,
    builder: BuilderKind,
    builder_version: &str,
    runtime_entry_version: &str,
    performance: bool,
) -> Result<String> {
    let installed_lock = match fs::read(project_root.join("node_modules/.pnpm/lock.yaml")) {
        Ok(bytes) => Some(workspace::lock_identity(&bytes)?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(error.into()),
    };
    let payload = serde_json::to_vec(&json!({
        "version": 1,
        "sourceHash": snapshot.hash,
        "installedLock": installed_lock,
        "builder": builder.as_str(),
        "builderVersion": builder_version,
        "runtimeEntryVersion": runtime_entry_version,
        "performance": performance,
    }))?;
    Ok(files::hash(&payload))
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LastValidRecord {
    version: u32,
    cache_key: String,
    manifest_path: PathBuf,
}

pub struct BuildCoordinator {
    subproject_id: SubprojectId,
    cache_dir: PathBuf,
    runtime_entry_version: String,
    performance: bool,
    policy: BuildPolicy,
    rust_backend: Option<Box<dyn SceneBuilderBackend>>,
    vite_backend: Option<Box<dyn SceneBuilderBackend>>,
}

impl BuildCoordinator {
    pub fn new(
        subproject_id: SubprojectId,
        cache_root: impl AsRef<Path>,
        policy: BuildPolicy,
    ) -> Result<Self> {
        let safe_id = files::hash(subproject_id.as_str().as_bytes());
        let cache_dir = cache_root.as_ref().join("builds").join(&safe_id[..16]);
        fs::create_dir_all(cache_dir.join("staging"))?;
        Ok(Self {
            subproject_id,
            cache_dir,
            runtime_entry_version: RUNTIME_ENTRY_VERSION.into(),
            performance: false,
            policy,
            rust_backend: None,
            vite_backend: None,
        })
    }

    pub fn with_runtime_entry_version(mut self, version: impl Into<String>) -> Self {
        self.runtime_entry_version = version.into();
        self
    }

    pub fn with_performance(mut self, performance: bool) -> Self {
        self.performance = performance;
        self
    }

    pub fn with_rust_backend(mut self, backend: Box<dyn SceneBuilderBackend>) -> Self {
        self.rust_backend = Some(backend);
        self
    }

    pub fn with_vite_backend(mut self, backend: Box<dyn SceneBuilderBackend>) -> Self {
        self.vite_backend = Some(backend);
        self
    }

    pub fn subproject_id(&self) -> &SubprojectId {
        &self.subproject_id
    }

    pub fn last_valid(&self) -> Option<BuildArtifactManifest> {
        let record_path = self.cache_dir.join("last-valid.json");
        let bytes = fs::read(record_path).ok()?;
        let record: LastValidRecord = serde_json::from_slice(&bytes).ok()?;
        if record.version != 1 {
            return None;
        }
        let manifest_bytes = fs::read(&record.manifest_path).ok()?;
        let manifest: BuildArtifactManifest = serde_json::from_slice(&manifest_bytes).ok()?;
        manifest.validate().ok()?;
        Some(manifest)
    }

    fn read_cached(&self, cache_key: &str) -> Option<BuildArtifactManifest> {
        let manifest_path = self.cache_dir.join(cache_key).join("manifest.json");
        let bytes = fs::read(&manifest_path).ok()?;
        let manifest: BuildArtifactManifest = serde_json::from_slice(&bytes).ok()?;
        if manifest.cache_key != cache_key {
            return None;
        }
        manifest.validate().ok()?;
        Some(manifest)
    }

    fn write_last_valid(&self, cache_key: &str, manifest_path: &Path) -> Result<()> {
        let record = LastValidRecord {
            version: 1,
            cache_key: cache_key.to_owned(),
            manifest_path: manifest_path.to_owned(),
        };
        files::atomic_json(&self.cache_dir.join("last-valid.json"), &record)
    }

    fn select_backend<'a>(
        &'a self,
        capability: &BuilderCapability,
    ) -> Result<(&'a dyn SceneBuilderBackend, String)> {
        match self.policy {
            BuildPolicy::ForceRust => {
                let backend = self
                    .rust_backend
                    .as_deref()
                    .context("Rust scene builder is not configured")?;
                Ok((backend, "Forced Rust scene builder".into()))
            }
            BuildPolicy::ForceVite => {
                let backend = self
                    .vite_backend
                    .as_deref()
                    .context("Vite compatibility builder is not configured")?;
                Ok((backend, "Forced Vite compatibility builder".into()))
            }
            BuildPolicy::Auto => match capability {
                BuilderCapability::RustSupported => {
                    if let Some(backend) = self.rust_backend.as_deref() {
                        Ok((backend, "Controlled project selected Rust scene builder".into()))
                    } else if let Some(backend) = self.vite_backend.as_deref() {
                        Ok((
                            backend,
                            "Rust builder unavailable; selected Vite compatibility builder".into(),
                        ))
                    } else {
                        bail!("No scene builder backend configured")
                    }
                }
                BuilderCapability::RequiresViteCompat { reason } => {
                    let backend = self.vite_backend.as_deref().with_context(|| {
                        format!(
                            "{reason}; install or configure the Vite compatibility builder package"
                        )
                    })?;
                    Ok((backend, reason.clone()))
                }
            },
        }
    }

    pub fn ensure_build(
        &self,
        project_root: &Path,
        snapshot: &Snapshot,
        config: &Value,
    ) -> std::result::Result<BuildResult, BuildError> {
        let capability = inspect_builder_capability(snapshot, config).map_err(|error| BuildError {
            message: format!("{error:#}"),
            builder: BuilderKind::RustRolldown,
            attempted_source_hash: snapshot.hash.clone(),
            last_valid: self.last_valid(),
        })?;
        let (backend, reason) = self.select_backend(&capability).map_err(|error| BuildError {
            message: format!("{error:#}"),
            builder: match capability {
                BuilderCapability::RustSupported => BuilderKind::RustRolldown,
                BuilderCapability::RequiresViteCompat { .. } => BuilderKind::ViteCompat,
            },
            attempted_source_hash: snapshot.hash.clone(),
            last_valid: self.last_valid(),
        })?;

        match self.build_with_backend(backend, project_root, snapshot, reason) {
            Ok(result) => Ok(result),
            Err((BuildBackendError::CompatibilityRequired(compat_reason), _))
                if self.policy == BuildPolicy::Auto && backend.kind() == BuilderKind::RustRolldown =>
            {
                let Some(vite) = self.vite_backend.as_deref() else {
                    return Err(BuildError {
                        message: format!(
                            "{compat_reason}; install or configure the Vite compatibility builder package"
                        ),
                        builder: BuilderKind::RustRolldown,
                        attempted_source_hash: snapshot.hash.clone(),
                        last_valid: self.last_valid(),
                    });
                };
                self.build_with_backend(vite, project_root, snapshot, compat_reason)
                    .map_err(|(error, builder)| BuildError {
                        message: error.to_string(),
                        builder,
                        attempted_source_hash: snapshot.hash.clone(),
                        last_valid: self.last_valid(),
                    })
            }
            Err((error, builder)) => Err(BuildError {
                message: error.to_string(),
                builder,
                attempted_source_hash: snapshot.hash.clone(),
                last_valid: self.last_valid(),
            }),
        }
    }

    fn build_with_backend(
        &self,
        backend: &dyn SceneBuilderBackend,
        project_root: &Path,
        snapshot: &Snapshot,
        selection_reason: String,
    ) -> std::result::Result<BuildResult, (BuildBackendError, BuilderKind)> {
        let kind = backend.kind();
        let cache_key = compute_cache_key(
            project_root,
            snapshot,
            kind,
            backend.version(),
            &self.runtime_entry_version,
            self.performance,
        )
        .map_err(|error| (BuildBackendError::Failed(error), kind))?;

        if let Some(manifest) = self.read_cached(&cache_key) {
            let manifest_path = self.cache_dir.join(&cache_key).join("manifest.json");
            let _ = self.write_last_valid(&cache_key, &manifest_path);
            return Ok(BuildResult {
                manifest,
                cache_hit: true,
                selection_reason,
            });
        }

        let staging_parent = self.cache_dir.join("staging");
        fs::create_dir_all(&staging_parent)
            .map_err(|error| (BuildBackendError::Failed(error.into()), kind))?;
        let staging_root = tempfile::Builder::new()
            .prefix("build-")
            .tempdir_in(&staging_parent)
            .map_err(|error| (BuildBackendError::Failed(error.into()), kind))?;
        let staged_files = staging_root.path().join("files");

        let request = BuildRequest {
            project_root: project_root.to_owned(),
            output_directory: staged_files.clone(),
            cache_key: cache_key.clone(),
            source_hash: snapshot.hash.clone(),
            runtime_entry_version: self.runtime_entry_version.clone(),
            performance: self.performance,
        };
        let mut manifest = backend.build(&request).map_err(|error| (error, kind))?;

        let target_dir = self.cache_dir.join(&cache_key);
        let target_files = target_dir.join("files");
        let manifest_path = target_dir.join("manifest.json");
        if !target_files.exists() {
            fs::create_dir_all(&target_dir)
                .map_err(|error| (BuildBackendError::Failed(error.into()), kind))?;
            if let Err(error) = fs::rename(&staged_files, &target_files) {
                if !target_files.exists() {
                    return Err((BuildBackendError::Failed(error.into()), kind));
                }
            }
        }
        manifest.directory = fs::canonicalize(&target_files).unwrap_or(target_files);
        manifest.cache_key = cache_key.clone();
        manifest.source_hash = snapshot.hash.clone();
        manifest.runtime_entry_version = self.runtime_entry_version.clone();
        manifest
            .validate()
            .map_err(|error| (BuildBackendError::Failed(error), kind))?;
        files::atomic_json(&manifest_path, &manifest)
            .map_err(|error| (BuildBackendError::Failed(error), kind))?;
        self.write_last_valid(&cache_key, &manifest_path)
            .map_err(|error| (BuildBackendError::Failed(error), kind))?;

        Ok(BuildResult {
            manifest,
            cache_hit: false,
            selection_reason,
        })
    }
}

static LOADED_DYLIBS: Mutex<Option<HashMap<PathBuf, &'static libloading::Library>>> =
    Mutex::new(None);

fn load_shared_library(path: &Path) -> Result<&'static libloading::Library> {
    let canonical = fs::canonicalize(path)
        .with_context(|| format!("Cannot locate scene builder library {}", path.display()))?;
    let mut guard = LOADED_DYLIBS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let map = guard.get_or_insert_with(HashMap::new);
    if let Some(library) = map.get(&canonical) {
        return Ok(*library);
    }
    let loaded = unsafe { libloading::Library::new(&canonical) }
        .with_context(|| format!("Cannot load scene builder library {}", canonical.display()))?;
    let leaked: &'static libloading::Library = Box::leak(Box::new(loaded));
    map.insert(canonical, leaked);
    Ok(leaked)
}

pub struct RolldownDylibBackend {
    library_path: PathBuf,
    core_dist_dir: PathBuf,
    typechecker_path: Option<PathBuf>,
    builder_version: String,
}

impl RolldownDylibBackend {
    pub fn new(library_path: impl AsRef<Path>, core_dist_dir: impl AsRef<Path>) -> Result<Self> {
        let library_path = fs::canonicalize(library_path.as_ref()).with_context(|| {
            format!(
                "Missing Rust scene builder library: {}",
                library_path.as_ref().display()
            )
        })?;
        let core_dist_dir = fs::canonicalize(core_dist_dir.as_ref()).with_context(|| {
            format!(
                "Missing @motionharness/core dist directory: {}",
                core_dist_dir.as_ref().display()
            )
        })?;
        let library = load_shared_library(&library_path)?;
        let builder_version = unsafe {
            match library.get::<unsafe extern "C" fn() -> *const c_char>(b"mh_scene_builder_version_v1") {
                Ok(func) => {
                    let ptr = func();
                    if ptr.is_null() {
                        "rust-rolldown-2".to_owned()
                    } else {
                        std::ffi::CStr::from_ptr(ptr).to_string_lossy().into_owned()
                    }
                }
                Err(_) => "rust-rolldown-2".to_owned(),
            }
        };
        Ok(Self {
            library_path,
            core_dist_dir,
            typechecker_path: None,
            builder_version,
        })
    }

    pub fn with_typechecker(mut self, typechecker_path: impl AsRef<Path>) -> Result<Self> {
        let path = fs::canonicalize(typechecker_path.as_ref()).with_context(|| {
            format!(
                "Missing native TypeScript 7 typechecker binary: {}",
                typechecker_path.as_ref().display()
            )
        })?;
        if !path.is_file() {
            bail!(
                "Native TypeScript 7 typechecker is not a file: {}",
                path.display()
            );
        }
        let output = std::process::Command::new(&path)
            .arg("--version")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output()
            .with_context(|| {
                format!(
                    "Failed to query TypeScript 7 typechecker version at {}",
                    path.display()
                )
            })?;
        if !output.status.success() {
            bail!(
                "Native TypeScript 7 typechecker failed --version ({}): {}",
                path.display(),
                String::from_utf8_lossy(&output.stderr).trim()
            );
        }
        let raw_version = String::from_utf8_lossy(&output.stdout);
        let version = raw_version
            .trim()
            .strip_prefix("Version ")
            .unwrap_or(raw_version.trim());
        if !version.is_empty() {
            let base = self
                .builder_version
                .split("+ts7-")
                .next()
                .unwrap_or(&self.builder_version);
            self.builder_version = format!("{base}+ts7-{version}");
        }
        self.typechecker_path = Some(path);
        Ok(self)
    }
}

impl SceneBuilderBackend for RolldownDylibBackend {
    fn kind(&self) -> BuilderKind {
        BuilderKind::RustRolldown
    }

    fn version(&self) -> &str {
        &self.builder_version
    }

    fn build(
        &self,
        request: &BuildRequest,
    ) -> std::result::Result<BuildArtifactManifest, BuildBackendError> {
        let library = load_shared_library(&self.library_path).map_err(BuildBackendError::Failed)?;
        let parent = request
            .output_directory
            .parent()
            .context("Missing build output parent")
            .map_err(BuildBackendError::Failed)?;
        let req_path = parent.join("build-request.json");
        let resp_path = parent.join("build-response.json");
        let mut payload = json!({
            "version": 1,
            "projectRoot": request.project_root,
            "directory": request.output_directory,
            "coreDistDir": self.core_dist_dir,
            "cacheKey": request.cache_key,
            "sourceHash": request.source_hash,
            "runtimeEntryVersion": request.runtime_entry_version,
            "performance": request.performance,
        });
        if let Some(typechecker) = &self.typechecker_path {
            payload["typecheckerPath"] = json!(typechecker);
        }
        files::atomic_json(&req_path, &payload).map_err(BuildBackendError::Failed)?;

        let req_c = CString::new(
            req_path
                .to_str()
                .context("Expected UTF-8 request path")
                .map_err(BuildBackendError::Failed)?,
        )
        .map_err(|error| BuildBackendError::Failed(error.into()))?;
        let resp_c = CString::new(
            resp_path
                .to_str()
                .context("Expected UTF-8 response path")
                .map_err(BuildBackendError::Failed)?,
        )
        .map_err(|error| BuildBackendError::Failed(error.into()))?;

        let code = unsafe {
            let symbol = library
                .get::<unsafe extern "C" fn(*const c_char, *const c_char) -> i32>(
                    b"mh_scene_build_v1",
                )
                .map_err(|error| BuildBackendError::Failed(error.into()))?;
            symbol(req_c.as_ptr(), resp_c.as_ptr())
        };
        let response: Value = fs::read(&resp_path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or(Value::Null);
        if code == 0 && response["status"] == "ok" {
            let mut manifest: BuildArtifactManifest =
                serde_json::from_value(response["manifest"].clone())
                    .map_err(|error| BuildBackendError::Failed(error.into()))?;
            manifest.builder_version = self.builder_version.clone();
            return Ok(manifest);
        }
        if response["status"] == "compat_required" {
            let reason = response["reason"]
                .as_str()
                .unwrap_or("Project requires the Vite compatibility builder")
                .to_owned();
            return Err(BuildBackendError::CompatibilityRequired(reason));
        }
        let message = response["message"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| format!("Rust scene builder exited with code {code}"));
        Err(BuildBackendError::Failed(anyhow::anyhow!("{message}")))
    }
}

pub struct ViteCompatBackend {
    node_executable: PathBuf,
    compat_cli_path: PathBuf,
    builder_version: String,
}

impl ViteCompatBackend {
    pub fn new(node_executable: impl AsRef<Path>, compat_cli_path: impl AsRef<Path>) -> Result<Self> {
        let compat_cli_path = fs::canonicalize(compat_cli_path.as_ref()).with_context(|| {
            format!(
                "Missing Vite compatibility builder entrypoint: {}",
                compat_cli_path.as_ref().display()
            )
        })?;
        Ok(Self {
            node_executable: node_executable.as_ref().to_owned(),
            compat_cli_path,
            builder_version: "vite-compat-1".into(),
        })
    }

    pub async fn build_async(
        &self,
        request: &BuildRequest,
        cancel: &CancellationToken,
    ) -> std::result::Result<BuildArtifactManifest, BuildBackendError> {
        if cancel.is_cancelled() {
            return Err(BuildBackendError::Failed(anyhow::anyhow!(
                "Build cancelled"
            )));
        }
        let mut command = tokio::process::Command::new(&self.node_executable);
        command
            .arg(&self.compat_cli_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = command
            .spawn()
            .context("Cannot start Vite compatibility builder")
            .map_err(BuildBackendError::Failed)?;
        let input = serde_json::to_vec(&json!({
            "version": 1,
            "projectRoot": request.project_root,
            "directory": request.output_directory,
            "performance": request.performance,
            "cacheKey": request.cache_key,
            "runtimeEntryVersion": request.runtime_entry_version,
        }))
        .map_err(|error| BuildBackendError::Failed(error.into()))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(&input)
                .await
                .map_err(|error| BuildBackendError::Failed(error.into()))?;
            stdin
                .shutdown()
                .await
                .map_err(|error| BuildBackendError::Failed(error.into()))?;
        }
        let mut stdout_reader = child
            .stdout
            .take()
            .context("Missing builder stdout")
            .map_err(BuildBackendError::Failed)?;
        let mut stderr_reader = child
            .stderr
            .take()
            .context("Missing builder stderr")
            .map_err(BuildBackendError::Failed)?;
        let stdout_task = tokio::spawn(async move {
            use tokio::io::AsyncReadExt;
            let mut buffer = Vec::new();
            stdout_reader.read_to_end(&mut buffer).await?;
            std::io::Result::Ok(buffer)
        });
        let stderr_task = tokio::spawn(async move {
            use tokio::io::AsyncReadExt;
            let mut buffer = Vec::new();
            stderr_reader.read_to_end(&mut buffer).await?;
            std::io::Result::Ok(buffer)
        });
        let status = tokio::select! {
            result = child.wait() => result.map_err(|error| BuildBackendError::Failed(error.into()))?,
            _ = cancel.cancelled() => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                return Err(BuildBackendError::Failed(anyhow::anyhow!("Build cancelled")));
            }
        };
        let stdout = stdout_task
            .await
            .map_err(|error| BuildBackendError::Failed(error.into()))?
            .map_err(|error| BuildBackendError::Failed(error.into()))?;
        let stderr = stderr_task
            .await
            .map_err(|error| BuildBackendError::Failed(error.into()))?
            .map_err(|error| BuildBackendError::Failed(error.into()))?;
        let response: Value = serde_json::from_slice(&stdout).map_err(|error| {
            let stderr = String::from_utf8_lossy(&stderr);
            BuildBackendError::Failed(anyhow::anyhow!(
                "Vite compatibility builder returned invalid response ({error}): {stderr}"
            ))
        })?;
        if response["version"] != 1 {
            return Err(BuildBackendError::Failed(anyhow::anyhow!(
                "Incompatible Vite builder protocol version"
            )));
        }
        if let Some(error) = response["error"].as_str() {
            return Err(BuildBackendError::Failed(anyhow::anyhow!("{error}")));
        }
        if !status.success() {
            return Err(BuildBackendError::Failed(anyhow::anyhow!(
                "Vite compatibility builder exited abnormally"
            )));
        }
        let manifest: BuildArtifactManifest = serde_json::from_value(response["result"].clone())
            .map_err(|error| BuildBackendError::Failed(error.into()))?;
        Ok(manifest)
    }
}

impl SceneBuilderBackend for ViteCompatBackend {
    fn kind(&self) -> BuilderKind {
        BuilderKind::ViteCompat
    }

    fn version(&self) -> &str {
        &self.builder_version
    }

    fn build(
        &self,
        request: &BuildRequest,
    ) -> std::result::Result<BuildArtifactManifest, BuildBackendError> {
        let mut command = std::process::Command::new(&self.node_executable);
        command
            .arg(&self.compat_cli_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = command
            .spawn()
            .context("Cannot start Vite compatibility builder")
            .map_err(BuildBackendError::Failed)?;
        let input = serde_json::to_vec(&json!({
            "version": 1,
            "projectRoot": request.project_root,
            "directory": request.output_directory,
            "performance": request.performance,
            "cacheKey": request.cache_key,
            "runtimeEntryVersion": request.runtime_entry_version,
        }))
        .map_err(|error| BuildBackendError::Failed(error.into()))?;
        if let Some(mut stdin) = child.stdin.take() {
            use std::io::Write;
            stdin
                .write_all(&input)
                .map_err(|error| BuildBackendError::Failed(error.into()))?;
        }
        let output = child
            .wait_with_output()
            .map_err(|error| BuildBackendError::Failed(error.into()))?;
        let response: Value = serde_json::from_slice(&output.stdout).map_err(|error| {
            let stderr = String::from_utf8_lossy(&output.stderr);
            BuildBackendError::Failed(anyhow::anyhow!(
                "Vite compatibility builder returned invalid response ({error}): {stderr}"
            ))
        })?;
        if response["version"] != 1 {
            return Err(BuildBackendError::Failed(anyhow::anyhow!(
                "Incompatible Vite builder protocol version"
            )));
        }
        if let Some(error) = response["error"].as_str() {
            return Err(BuildBackendError::Failed(anyhow::anyhow!("{error}")));
        }
        let manifest: BuildArtifactManifest = serde_json::from_value(response["result"].clone())
            .map_err(|error| BuildBackendError::Failed(error.into()))?;
        if !output.status.success() {
            return Err(BuildBackendError::Failed(anyhow::anyhow!(
                "Vite compatibility builder exited abnormally"
            )));
        }
        Ok(manifest)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{BuildArtifactEntries, BUILD_ARTIFACT_VERSION};
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };

    struct StubBackend {
        kind: BuilderKind,
        version: String,
        calls: Arc<AtomicUsize>,
        mode: Arc<Mutex<StubMode>>,
    }

    #[derive(Clone)]
    enum StubMode {
        Ok,
        Compat(String),
        Fail(String),
    }

    impl SceneBuilderBackend for StubBackend {
        fn kind(&self) -> BuilderKind {
            self.kind
        }

        fn version(&self) -> &str {
            &self.version
        }

        fn build(
            &self,
            request: &BuildRequest,
        ) -> std::result::Result<BuildArtifactManifest, BuildBackendError> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            let mode = self.mode.lock().unwrap().clone();
            match mode {
                StubMode::Compat(reason) => Err(BuildBackendError::CompatibilityRequired(reason)),
                StubMode::Fail(message) => Err(BuildBackendError::Failed(anyhow::anyhow!("{message}"))),
                StubMode::Ok => {
                    fs::create_dir_all(&request.output_directory)
                        .map_err(|error| BuildBackendError::Failed(error.into()))?;
                    fs::write(request.output_directory.join("frame.js"), b"export {};")
                        .map_err(|error| BuildBackendError::Failed(error.into()))?;
                    fs::write(request.output_directory.join("capture.js"), b"export {};")
                        .map_err(|error| BuildBackendError::Failed(error.into()))?;
                    Ok(BuildArtifactManifest {
                        version: BUILD_ARTIFACT_VERSION,
                        project_type: ProjectType::Standard,
                        build_id: format!("{}-{}", self.kind.as_str(), &request.source_hash[..8]),
                        cache_key: request.cache_key.clone(),
                        source_hash: request.source_hash.clone(),
                        builder: self.kind,
                        builder_version: self.version.clone(),
                        runtime_entry_version: request.runtime_entry_version.clone(),
                        directory: request.output_directory.clone(),
                        config: json!({
                            "version": 3,
                            "projectType": "standard",
                            "runtimeVersion": 1,
                            "entry": "scene.js",
                            "width": 320,
                            "height": 180,
                            "duration": 2,
                            "fps": 30,
                        }),
                        styles: Vec::new(),
                        assets: Vec::new(),
                        entries: BuildArtifactEntries {
                            frame: "frame.js".into(),
                            capture: "capture.js".into(),
                            discovery: None,
                        },
                        standard_audio_mutable: Some(true),
                    })
                }
            }
        }
    }

    fn make_standard_project() -> Result<tempfile::TempDir> {
        let dir = tempfile::tempdir()?;
        files::atomic_json(
            &dir.path().join("mh.json"),
            &json!({
                "version": 3,
                "projectType": "standard",
                "runtimeVersion": 1,
                "entry": "scene.js",
                "width": 320,
                "height": 180,
                "duration": 2,
                "fps": 30,
            }),
        )?;
        fs::write(dir.path().join("scene.js"), b"export default () => ({});\n")?;
        Ok(dir)
    }

    #[test]
    fn reuses_cache_on_document_edits_rebuilds_on_source_change_and_retains_last_valid_on_failure(
    ) -> Result<()> {
        let project = make_standard_project()?;
        let cache = tempfile::tempdir()?;
        let rust_calls = Arc::new(AtomicUsize::new(0));
        let rust_mode = Arc::new(Mutex::new(StubMode::Ok));
        let vite_calls = Arc::new(AtomicUsize::new(0));
        let vite_mode = Arc::new(Mutex::new(StubMode::Ok));
        let coordinator = BuildCoordinator::new(
            SubprojectId::new("clip-1")?,
            cache.path(),
            BuildPolicy::Auto,
        )?
        .with_rust_backend(Box::new(StubBackend {
            kind: BuilderKind::RustRolldown,
            version: "rust-1".into(),
            calls: rust_calls.clone(),
            mode: rust_mode.clone(),
        }))
        .with_vite_backend(Box::new(StubBackend {
            kind: BuilderKind::ViteCompat,
            version: "vite-1".into(),
            calls: vite_calls.clone(),
            mode: vite_mode.clone(),
        }));

        let snap1 = Snapshot::read(project.path())?;
        let cfg1 = snap1.config()?;
        let first = coordinator.ensure_build(project.path(), &snap1, &cfg1)?;
        assert!(!first.cache_hit);
        assert_eq!(first.manifest.builder, BuilderKind::RustRolldown);
        assert_eq!(rust_calls.load(Ordering::SeqCst), 1);

        files::atomic_json(&project.path().join("document.json"), &json!({"revision": 5}))?;
        let snap_after_doc = Snapshot::read(project.path())?;
        let second = coordinator.ensure_build(project.path(), &snap_after_doc, &cfg1)?;
        assert!(second.cache_hit);
        assert_eq!(second.manifest.build_id, first.manifest.build_id);
        assert_eq!(rust_calls.load(Ordering::SeqCst), 1);

        fs::write(project.path().join("scene.js"), b"broken syntax {{{")?;
        *rust_mode.lock().unwrap() = StubMode::Fail("TS2322 type mismatch".into());
        let snap_broken = Snapshot::read(project.path())?;
        let failure = coordinator
            .ensure_build(project.path(), &snap_broken, &cfg1)
            .unwrap_err();
        assert!(failure.message.contains("TS2322"));
        assert_eq!(vite_calls.load(Ordering::SeqCst), 0);
        let retained = failure.last_valid.expect("previous valid build retained");
        assert_eq!(retained.build_id, first.manifest.build_id);
        assert_eq!(retained.source_hash, snap1.hash);

        fs::write(project.path().join("vite.config.ts"), b"export default {};\n")?;
        let snap_vite = Snapshot::read(project.path())?;
        let compat = coordinator.ensure_build(project.path(), &snap_vite, &cfg1)?;
        assert!(!compat.cache_hit);
        assert_eq!(compat.manifest.builder, BuilderKind::ViteCompat);
        assert_eq!(vite_calls.load(Ordering::SeqCst), 1);
        Ok(())
    }

    #[test]
    fn falls_back_only_on_capability_requirement_and_invalidates_on_runtime_version() -> Result<()> {
        let project = make_standard_project()?;
        let cache = tempfile::tempdir()?;
        let rust_calls = Arc::new(AtomicUsize::new(0));
        let vite_calls = Arc::new(AtomicUsize::new(0));
        let coordinator = BuildCoordinator::new(
            SubprojectId::new("clip-2")?,
            cache.path(),
            BuildPolicy::Auto,
        )?
        .with_runtime_entry_version("entry-v1")
        .with_rust_backend(Box::new(StubBackend {
            kind: BuilderKind::RustRolldown,
            version: "rust-1".into(),
            calls: rust_calls.clone(),
            mode: Arc::new(Mutex::new(StubMode::Compat("CSS composes".into()))),
        }))
        .with_vite_backend(Box::new(StubBackend {
            kind: BuilderKind::ViteCompat,
            version: "vite-1".into(),
            calls: vite_calls.clone(),
            mode: Arc::new(Mutex::new(StubMode::Ok)),
        }));

        let snap = Snapshot::read(project.path())?;
        let cfg = snap.config()?;
        let built = coordinator.ensure_build(project.path(), &snap, &cfg)?;
        assert_eq!(built.manifest.builder, BuilderKind::ViteCompat);
        assert_eq!(rust_calls.load(Ordering::SeqCst), 1);
        assert_eq!(vite_calls.load(Ordering::SeqCst), 1);

        let upgraded = BuildCoordinator::new(
            SubprojectId::new("clip-2")?,
            cache.path(),
            BuildPolicy::ForceVite,
        )?
        .with_runtime_entry_version("entry-v2")
        .with_vite_backend(Box::new(StubBackend {
            kind: BuilderKind::ViteCompat,
            version: "vite-1".into(),
            calls: vite_calls.clone(),
            mode: Arc::new(Mutex::new(StubMode::Ok)),
        }));
        let rebuilt = upgraded.ensure_build(project.path(), &snap, &cfg)?;
        assert!(!rebuilt.cache_hit);
        assert_ne!(rebuilt.manifest.cache_key, built.manifest.cache_key);
        assert_eq!(vite_calls.load(Ordering::SeqCst), 2);
        Ok(())
    }
}
