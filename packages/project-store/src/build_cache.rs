use crate::{
    files, platform,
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

#[derive(Clone, Debug)]
pub struct BuildRequest {
    pub project_root: PathBuf,
    pub diagnostics_root: Option<PathBuf>,
    pub output_directory: PathBuf,
    pub cache_key: String,
    pub source_hash: String,
    pub runtime_entry_version: String,
    pub performance: bool,
}

#[derive(Clone, Debug)]
pub struct BuildResult {
    pub manifest: BuildArtifactManifest,
    pub cache_hit: bool,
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
    fn build(&self, request: &BuildRequest) -> Result<BuildArtifactManifest>;
}

pub fn validate_native_project(snapshot: &Snapshot, config: &Value) -> Result<ProjectType> {
    if let Some(vite_config) = snapshot
        .files
        .iter()
        .find(|file| !file.path.contains('/') && file.path.starts_with("vite.config."))
    {
        bail!(
            "Custom Vite configuration ({}) is not supported by the native MotionHarness builder.",
            vite_config.path
        );
    }
    ProjectType::parse(mh_edit_kernel::project::validate(config)?)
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
    backend: Option<Box<dyn SceneBuilderBackend>>,
}

impl BuildCoordinator {
    pub fn new(subproject_id: SubprojectId, cache_root: impl AsRef<Path>) -> Result<Self> {
        let safe_id = files::hash(subproject_id.as_str().as_bytes());
        let cache_dir = cache_root.as_ref().join("builds").join(&safe_id[..16]);
        fs::create_dir_all(cache_dir.join("staging"))?;
        Ok(Self {
            subproject_id,
            cache_dir,
            runtime_entry_version: RUNTIME_ENTRY_VERSION.into(),
            performance: false,
            backend: None,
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
        self.backend = Some(backend);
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

    pub fn ensure_build(
        &self,
        project_root: &Path,
        snapshot: &Snapshot,
        config: &Value,
    ) -> std::result::Result<BuildResult, BuildError> {
        let fail = |error: anyhow::Error| BuildError {
            message: format!("{error:#}"),
            builder: BuilderKind::RustRolldown,
            attempted_source_hash: snapshot.hash.clone(),
            last_valid: self.last_valid(),
        };
        validate_native_project(snapshot, config).map_err(fail)?;
        let backend = self
            .backend
            .as_deref()
            .context("Native Rust scene builder is not configured")
            .map_err(fail)?;
        let kind = backend.kind();
        let cache_key = compute_cache_key(
            project_root,
            snapshot,
            kind,
            backend.version(),
            &self.runtime_entry_version,
            self.performance,
        )
        .map_err(fail)?;

        if let Some(manifest) = self.read_cached(&cache_key) {
            let manifest_path = self.cache_dir.join(&cache_key).join("manifest.json");
            let _ = self.write_last_valid(&cache_key, &manifest_path);
            return Ok(BuildResult {
                manifest,
                cache_hit: true,
            });
        }

        let staging_parent = self.cache_dir.join("staging");
        fs::create_dir_all(&staging_parent).map_err(|e| fail(e.into()))?;
        let staging_root = tempfile::Builder::new()
            .prefix("build-")
            .tempdir_in(&staging_parent)
            .map_err(|e| fail(e.into()))?;
        let staged_files = staging_root.path().join("files");

        let request = BuildRequest {
            project_root: project_root.to_owned(),
            diagnostics_root: None,
            output_directory: staged_files.clone(),
            cache_key: cache_key.clone(),
            source_hash: snapshot.hash.clone(),
            runtime_entry_version: self.runtime_entry_version.clone(),
            performance: self.performance,
        };
        let mut manifest = backend.build(&request).map_err(fail)?;

        let target_dir = self.cache_dir.join(&cache_key);
        let target_files = target_dir.join("files");
        let manifest_path = target_dir.join("manifest.json");
        if !target_files.exists() {
            fs::create_dir_all(&target_dir).map_err(|e| fail(e.into()))?;
            if let Err(error) = fs::rename(&staged_files, &target_files) {
                if !target_files.exists() {
                    return Err(fail(error.into()));
                }
            }
        }
        manifest.directory = platform::canonicalize(&target_files).unwrap_or(target_files);
        manifest.cache_key = cache_key.clone();
        manifest.source_hash = snapshot.hash.clone();
        manifest.runtime_entry_version = self.runtime_entry_version.clone();
        manifest.validate().map_err(fail)?;
        files::atomic_json(&manifest_path, &manifest).map_err(fail)?;
        self.write_last_valid(&cache_key, &manifest_path)
            .map_err(fail)?;

        Ok(BuildResult {
            manifest,
            cache_hit: false,
        })
    }
}

static LOADED_DYLIBS: Mutex<Option<HashMap<PathBuf, &'static libloading::Library>>> =
    Mutex::new(None);

fn load_shared_library(path: &Path) -> Result<&'static libloading::Library> {
    let canonical = platform::canonicalize(path)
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

pub fn query_scene_builder_version(library_path: &Path) -> Result<String> {
    let library = load_shared_library(library_path)?;
    let version = unsafe {
        match library.get::<unsafe extern "C" fn() -> *const c_char>(b"mh_scene_builder_version_v1") {
            Ok(func) => {
                let ptr = func();
                if ptr.is_null() {
                    "rust-rolldown-4".to_owned()
                } else {
                    std::ffi::CStr::from_ptr(ptr).to_string_lossy().into_owned()
                }
            }
            Err(_) => "rust-rolldown-4".to_owned(),
        }
    };
    Ok(version)
}

pub fn invoke_scene_builder_dylib(
    library_path: &Path,
    payload: &Value,
    scratch_dir: &Path,
) -> Result<Value> {
    let library = load_shared_library(library_path)?;
    fs::create_dir_all(scratch_dir)?;
    let work = tempfile::Builder::new()
        .prefix("mh-build-ipc-")
        .tempdir_in(scratch_dir)?;
    let req_path = work.path().join("build-request.json");
    let resp_path = work.path().join("build-response.json");
    files::atomic_json(&req_path, payload)?;

    let req_c = CString::new(req_path.to_str().context("Expected UTF-8 request path")?)?;
    let resp_c = CString::new(resp_path.to_str().context("Expected UTF-8 response path")?)?;

    let code = unsafe {
        let symbol = library
            .get::<unsafe extern "C" fn(*const c_char, *const c_char) -> i32>(
                b"mh_scene_build_v1",
            )?;
        symbol(req_c.as_ptr(), resp_c.as_ptr())
    };
    let response: Value = fs::read(&resp_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or(Value::Null);
    if code == 0 && response["status"] == "ok" {
        return Ok(response["manifest"].clone());
    }
    let message = response["message"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| format!("Rust scene builder exited with code {code}"));
    bail!("{message}")
}

pub struct RolldownDylibBackend {
    library_path: PathBuf,
    core_dist_dir: PathBuf,
    typechecker_path: Option<PathBuf>,
    pro_runtime_dir: Option<PathBuf>,
    builder_version: String,
}

fn set_version_tag(version: &str, prefix: &str, value: &str) -> String {
    let stripped = match version.split_once(prefix) {
        Some((head, tail)) => match tail.find('+') {
            Some(idx) => format!("{head}{}", &tail[idx..]),
            None => head.to_owned(),
        },
        None => version.to_owned(),
    };
    format!("{stripped}{prefix}{value}")
}

impl RolldownDylibBackend {
    pub fn new(library_path: impl AsRef<Path>, core_dist_dir: impl AsRef<Path>) -> Result<Self> {
        let library_path = platform::canonicalize(library_path.as_ref()).with_context(|| {
            format!(
                "Missing Rust scene builder library: {}",
                library_path.as_ref().display()
            )
        })?;
        let core_dist_dir = platform::canonicalize(core_dist_dir.as_ref()).with_context(|| {
            format!(
                "Missing @motionharness/core dist directory: {}",
                core_dist_dir.as_ref().display()
            )
        })?;
        let builder_version = query_scene_builder_version(&library_path)?;
        Ok(Self {
            library_path,
            core_dist_dir,
            typechecker_path: None,
            pro_runtime_dir: None,
            builder_version,
        })
    }

    pub fn with_pro_runtime(mut self, pro_runtime_dir: impl AsRef<Path>) -> Result<Self> {
        let dir = platform::canonicalize(pro_runtime_dir.as_ref()).with_context(|| {
            format!(
                "Missing built-in Pro runtime directory: {}",
                pro_runtime_dir.as_ref().display()
            )
        })?;
        let mut fingerprint_input = Vec::new();
        for rel in [
            "node_modules/@motionharness/sdk/package.json",
            "node_modules/@motionharness/sdk/dist/index.js",
            "node_modules/@motionharness/sdk/dist/host.js",
            "node_modules/react/package.json",
            "node_modules/react-dom/package.json",
        ] {
            let pkg_path = dir.join(rel);
            let bytes = fs::read(&pkg_path).with_context(|| {
                format!(
                    "Incomplete built-in Pro runtime directory (missing {}): {}",
                    rel,
                    dir.display()
                )
            })?;
            fingerprint_input.extend_from_slice(rel.as_bytes());
            fingerprint_input.push(0);
            fingerprint_input.extend_from_slice(&bytes);
            fingerprint_input.push(0);
        }
        let digest = files::hash(&fingerprint_input);
        let short = &digest[..12];
        self.builder_version = set_version_tag(&self.builder_version, "+prort-", short);
        self.pro_runtime_dir = Some(dir);
        Ok(self)
    }

    pub fn with_typechecker(mut self, typechecker_path: impl AsRef<Path>) -> Result<Self> {
        let path = platform::canonicalize(typechecker_path.as_ref()).with_context(|| {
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
            self.builder_version = set_version_tag(&self.builder_version, "+ts7-", version);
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

    fn build(&self, request: &BuildRequest) -> Result<BuildArtifactManifest> {
        let parent = request
            .output_directory
            .parent()
            .context("Missing build output parent")?;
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
        if let Some(diagnostics_root) = &request.diagnostics_root {
            payload["diagnosticsRoot"] = json!(diagnostics_root);
        }
        if let Some(typechecker) = &self.typechecker_path {
            payload["typecheckerPath"] = json!(typechecker);
        }
        if let Some(pro_runtime) = &self.pro_runtime_dir {
            payload["proRuntimeDir"] = json!(pro_runtime);
        }
        let manifest_val = invoke_scene_builder_dylib(&self.library_path, &payload, parent)?;
        let mut manifest: BuildArtifactManifest = serde_json::from_value(manifest_val)?;
        manifest.builder_version = self.builder_version.clone();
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
        version: String,
        calls: Arc<AtomicUsize>,
        fail_message: Arc<Mutex<Option<String>>>,
    }

    impl SceneBuilderBackend for StubBackend {
        fn kind(&self) -> BuilderKind {
            BuilderKind::RustRolldown
        }

        fn version(&self) -> &str {
            &self.version
        }

        fn build(&self, request: &BuildRequest) -> Result<BuildArtifactManifest> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if let Some(message) = self.fail_message.lock().unwrap().clone() {
                bail!("{message}");
            }
            fs::create_dir_all(&request.output_directory)?;
            fs::write(request.output_directory.join("frame.js"), b"export {};")?;
            fs::write(request.output_directory.join("capture.js"), b"export {};")?;
            Ok(BuildArtifactManifest {
                version: BUILD_ARTIFACT_VERSION,
                project_type: ProjectType::Standard,
                build_id: format!("rust-rolldown-{}", &request.source_hash[..8]),
                cache_key: request.cache_key.clone(),
                source_hash: request.source_hash.clone(),
                builder: BuilderKind::RustRolldown,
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
        let calls = Arc::new(AtomicUsize::new(0));
        let fail_message = Arc::new(Mutex::new(None));
        let coordinator =
            BuildCoordinator::new(SubprojectId::new("clip-1")?, cache.path())?.with_rust_backend(
                Box::new(StubBackend {
                    version: "rust-4".into(),
                    calls: calls.clone(),
                    fail_message: fail_message.clone(),
                }),
            );

        let snap1 = Snapshot::read(project.path())?;
        let cfg1 = snap1.config()?;
        let first = coordinator.ensure_build(project.path(), &snap1, &cfg1)?;
        assert!(!first.cache_hit);
        assert_eq!(first.manifest.builder, BuilderKind::RustRolldown);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        files::atomic_json(&project.path().join("document.json"), &json!({"revision": 5}))?;
        let snap_after_doc = Snapshot::read(project.path())?;
        let second = coordinator.ensure_build(project.path(), &snap_after_doc, &cfg1)?;
        assert!(second.cache_hit);
        assert_eq!(second.manifest.build_id, first.manifest.build_id);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        fs::write(project.path().join("scene.js"), b"broken syntax {{{")?;
        *fail_message.lock().unwrap() = Some("TS2322 type mismatch".into());
        let snap_broken = Snapshot::read(project.path())?;
        let failure = coordinator
            .ensure_build(project.path(), &snap_broken, &cfg1)
            .unwrap_err();
        assert!(failure.message.contains("TS2322"));
        let retained = failure.last_valid.expect("previous valid build retained");
        assert_eq!(retained.build_id, first.manifest.build_id);
        assert_eq!(retained.source_hash, snap1.hash);

        fs::write(project.path().join("vite.config.ts"), b"export default {};\n")?;
        let snap_vite = Snapshot::read(project.path())?;
        let vite_err = coordinator
            .ensure_build(project.path(), &snap_vite, &cfg1)
            .unwrap_err();
        assert!(vite_err.message.contains("Custom Vite configuration"));
        assert!(vite_err.last_valid.is_some());
        Ok(())
    }

    #[test]
    fn invalidates_cache_when_runtime_entry_version_changes() -> Result<()> {
        let project = make_standard_project()?;
        let cache = tempfile::tempdir()?;
        let calls = Arc::new(AtomicUsize::new(0));
        let fail_message = Arc::new(Mutex::new(None));
        let snap = Snapshot::read(project.path())?;
        let cfg = snap.config()?;

        let coord_v1 = BuildCoordinator::new(SubprojectId::new("clip-2")?, cache.path())?
            .with_runtime_entry_version("v1")
            .with_rust_backend(Box::new(StubBackend {
                version: "rust-4".into(),
                calls: calls.clone(),
                fail_message: fail_message.clone(),
            }));
        let b1 = coord_v1.ensure_build(project.path(), &snap, &cfg)?;
        assert!(!b1.cache_hit);

        let coord_v2 = BuildCoordinator::new(SubprojectId::new("clip-2")?, cache.path())?
            .with_runtime_entry_version("v2")
            .with_rust_backend(Box::new(StubBackend {
                version: "rust-4".into(),
                calls: calls.clone(),
                fail_message,
            }));
        let b2 = coord_v2.ensure_build(project.path(), &snap, &cfg)?;
        assert!(!b2.cache_hit);
        assert_ne!(b1.manifest.cache_key, b2.manifest.cache_key);
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        Ok(())
    }
}
