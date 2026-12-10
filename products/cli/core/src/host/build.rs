use anyhow::{Context, Result, bail, ensure};
use mh_project_store::{
    build_cache::{invoke_scene_builder_dylib, query_scene_builder_version},
    platform,
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

#[cfg(target_os = "macos")]
pub const SCENE_BUILDER_LIBRARY: &str = "libmh_scene_builder.dylib";
#[cfg(target_os = "linux")]
pub const SCENE_BUILDER_LIBRARY: &str = "libmh_scene_builder.so";
#[cfg(target_os = "windows")]
pub const SCENE_BUILDER_LIBRARY: &str = "mh_scene_builder.dll";

#[cfg(windows)]
const TYPECHECKER_NAME: &str = "tsc.exe";
#[cfg(not(windows))]
const TYPECHECKER_NAME: &str = "tsc";

fn typechecker_package() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some("@typescript/typescript-darwin-arm64"),
        ("macos", "x86_64") => Some("@typescript/typescript-darwin-x64"),
        ("linux", "aarch64") => Some("@typescript/typescript-linux-arm64"),
        ("linux", "x86_64") => Some("@typescript/typescript-linux-x64"),
        ("windows", "aarch64") => Some("@typescript/typescript-win32-arm64"),
        ("windows", "x86_64") => Some("@typescript/typescript-win32-x64"),
        _ => None,
    }
}

pub fn community_config_url() -> String {
    std::env::var("MH_COMMUNITY_CONFIG_URL")
        .unwrap_or_else(|_| crate::build_info::get().community_default_config_url.into())
}

pub fn escape_html_attr(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub fn scene_builder_library(runtime: &Path) -> Result<PathBuf> {
    if let Some(configured) = std::env::var_os("MH_SCENE_BUILDER_DYLIB") {
        let path = PathBuf::from(configured);
        ensure!(
            path.is_file(),
            "Configured MH_SCENE_BUILDER_DYLIB does not exist: {}",
            path.display()
        );
        return Ok(platform::canonicalize(&path)?);
    }
    let mut candidates = vec![runtime.join("native").join(SCENE_BUILDER_LIBRARY)];
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(SCENE_BUILDER_LIBRARY));
        }
    }
    let profiles: [&str; 2] = if cfg!(debug_assertions) {
        ["debug", "release"]
    } else {
        ["release", "debug"]
    };
    if let Some(target_dir) = std::env::var_os("CARGO_TARGET_DIR") {
        let target_dir = PathBuf::from(target_dir);
        for profile in profiles {
            candidates.push(target_dir.join(profile).join(SCENE_BUILDER_LIBRARY));
        }
    }
    for profile in profiles {
        candidates.push(
            runtime
                .join("../../packages/scene-builder/target")
                .join(profile)
                .join(SCENE_BUILDER_LIBRARY),
        );
    }
    for candidate in candidates {
        if candidate.is_file() {
            return Ok(platform::canonicalize(&candidate)?);
        }
    }
    bail!(
        "Cannot locate native scene builder library ({SCENE_BUILDER_LIBRARY}); build packages/scene-builder or set MH_SCENE_BUILDER_DYLIB"
    )
}

pub fn typechecker_binary(runtime: &Path) -> Option<PathBuf> {
    if let Some(configured) = std::env::var_os("MH_TYPECHECKER_PATH") {
        let path = PathBuf::from(configured);
        if path.is_file() {
            return platform::canonicalize(&path).ok();
        }
    }
    let mut candidates = vec![
        runtime.join("native/ts7/lib").join(TYPECHECKER_NAME),
        runtime.join("native/ts7").join(TYPECHECKER_NAME),
    ];
    if let Some(package) = typechecker_package() {
        candidates.push(
            runtime
                .join("node_modules")
                .join(package)
                .join("lib")
                .join(TYPECHECKER_NAME),
        );
        if let Ok(canonical_runtime) = platform::canonicalize(runtime) {
            for ancestor in canonical_runtime.ancestors() {
                candidates.push(
                    ancestor
                        .join("node_modules")
                        .join(package)
                        .join("lib")
                        .join(TYPECHECKER_NAME),
                );
            }
        }
    }
    for candidate in candidates {
        if candidate.is_file() {
            if let Ok(resolved) = platform::canonicalize(&candidate) {
                return Some(resolved);
            }
        }
    }
    None
}

pub fn prebuilt_manifest(runtime: &Path) -> Result<Value> {
    let path = runtime.join("prebuilt/manifest.json");
    let bytes = fs::read(&path).with_context(|| {
        format!(
            "Missing prebuilt CLI frontend shells at {}; run pnpm --filter @motionharness/cli run build:shells",
            path.display()
        )
    })?;
    let manifest: Value = serde_json::from_slice(&bytes)
        .with_context(|| format!("Invalid prebuilt manifest {}", path.display()))?;
    ensure!(
        manifest["version"] == 1,
        "Incompatible prebuilt shell manifest version"
    );
    Ok(manifest)
}

pub fn builder_version(runtime: &Path) -> Result<String> {
    let library = scene_builder_library(runtime)?;
    query_scene_builder_version(&library)
}

fn performance_enabled() -> bool {
    std::env::var("MH_PERF").is_ok_and(|value| value == "1")
}

async fn check_pro_types_guarded(
    runtime: &Path,
    project_root: &Path,
    diagnostics_root: &Path,
    cancel: &CancellationToken,
) -> Result<()> {
    let executable = typechecker_binary(runtime).context(
        "Missing native TypeScript 7 typechecker for Pro project; provide typecheckerPath or set MH_TYPECHECKER_PATH",
    )?;
    let executable_str = executable
        .to_str()
        .context("Expected UTF-8 typechecker path")?;
    let args = vec![
        "--noEmit".to_owned(),
        "--noUncheckedSideEffectImports".to_owned(),
        "false".to_owned(),
        "--project".to_owned(),
        ".".to_owned(),
    ];
    match super::process::run_output(
        executable_str,
        &args,
        project_root,
        None,
        cancel,
        Duration::from_secs(300),
        None,
    )
    .await
    {
        Ok(_) => Ok(()),
        Err(error) => {
            let full = format!("{error:#}");
            let raw = full
                .strip_prefix(executable_str)
                .and_then(|rest| rest.strip_prefix(" failed ("))
                .and_then(|rest| rest.split_once("): "))
                .map(|(_, body)| body)
                .unwrap_or(&full);
            let formatted = format_typecheck_diagnostics(runtime, project_root, diagnostics_root, raw)
                .unwrap_or_else(|_| raw.to_owned());
            bail!("Pro TypeScript validation failed:\n{formatted}")
        }
    }
}

fn format_typecheck_diagnostics(runtime: &Path, project: &Path, diagnostics_root: &Path, raw: &str) -> Result<String> {
    let library = scene_builder_library(runtime)?;
    let scratch = tempfile::Builder::new().prefix("mh-ts-diag-").tempdir()?;
    let payload = json!({
        "version": 1,
        "mode": "format-diagnostics",
        "projectRoot": project,
        "diagnosticsRoot": diagnostics_root,
        "diagnostics": raw,
    });
    let result = invoke_scene_builder_dylib(&library, &payload, scratch.path())?;
    result["formatted"]
        .as_str()
        .map(str::to_owned)
        .context("Missing formatted diagnostics")
}

async fn run_native_build(
    runtime: &Path,
    payload: Value,
    scratch_parent: &Path,
    cancel: &CancellationToken,
) -> Result<Value> {
    if cancel.is_cancelled() {
        bail!("Build cancelled");
    }
    let library = scene_builder_library(runtime)?;
    let scratch_parent = scratch_parent.to_owned();
    let handle = tokio::task::spawn_blocking(move || {
        fs::create_dir_all(&scratch_parent)?;
        let scratch = tempfile::Builder::new()
            .prefix("mh-native-build-")
            .tempdir_in(&scratch_parent)?;
        invoke_scene_builder_dylib(&library, &payload, scratch.path())
    });
    tokio::select! {
        _ = cancel.cancelled() => bail!("Build cancelled"),
        result = handle => result.context("Native scene builder task failed")?,
    }
}

pub async fn compile_platform(
    runtime: &Path,
    project_root: &Path,
    directory: &Path,
    cancel: &CancellationToken,
) -> Result<Value> {
    let scratch_parent = directory.parent().context("Missing platform output parent")?;
    let payload = json!({
        "version": 1,
        "mode": "platform",
        "projectRoot": project_root,
        "directory": directory,
    });
    run_native_build(runtime, payload, scratch_parent, cancel).await
}

pub async fn compile_session_scene(
    runtime: &Path,
    project_type: &str,
    project_root: &Path,
    diagnostics_root: &Path,
    directory: &Path,
    external_runtime: &[String],
    capture_probe: bool,
    cancel: &CancellationToken,
) -> Result<Value> {
    let manifest = prebuilt_manifest(runtime)?;
    let scratch_parent = directory.parent().context("Missing build output parent")?;
    let mut host_entries = BTreeMap::new();
    let scene_entries: Option<Vec<&str>>;
    let external: Option<&[String]>;
    match project_type {
        "standard" => {
            for name in ["studio", "frame", "execution", "export", "preview", "view"] {
                host_entries.insert(name.to_owned(), format!("../../prebuilt/standard/{name}.js"));
            }
            scene_entries = Some(vec!["frame", "execution"]);
            external = None;
        }
        "pro" => {
            for name in ["studio", "frame", "view", "view-frame", "execution", "export"] {
                host_entries.insert(name.to_owned(), format!("../../prebuilt/pro/{name}.js"));
            }
            if capture_probe {
                ensure!(
                    runtime.join("prebuilt/pro/capture.js").is_file(),
                    "Capture probe requires a development runtime"
                );
                host_entries.insert("capture".to_owned(), "../../prebuilt/pro/capture.js".to_owned());
            }
            scene_entries = None;
            external = Some(external_runtime);
        }
        other => bail!("Unsupported project type: {other}"),
    }
    let mut payload = json!({
        "version": 1,
        "projectRoot": project_root,
        "diagnosticsRoot": diagnostics_root,
        "directory": directory,
        "hostEntries": host_entries,
        "prebuiltHosts": true,
        "skipTypecheck": project_type == "pro",
        "performance": performance_enabled(),
    });
    if let Some(entries) = scene_entries {
        payload["sceneEntries"] = json!(entries);
    }
    if let Some(specs) = external {
        payload["externalRuntime"] = json!(specs);
    }
    let mut result = if project_type == "pro" {
        let (build_result, typecheck_result) = tokio::join!(
            run_native_build(runtime, payload, scratch_parent, cancel),
            check_pro_types_guarded(runtime, project_root, diagnostics_root, cancel)
        );
        typecheck_result?;
        build_result?
    } else {
        run_native_build(runtime, payload, scratch_parent, cancel).await?
    };
    if let Some(styles) = manifest["hostStyles"].get(project_type).cloned() {
        result["hostStyles"] = styles;
    } else {
        result["hostStyles"] = json!({});
    }
    Ok(result)
}

pub fn inspect_sdk_symbol(runtime: &Path, project: &Path, symbol: &str) -> Result<Value> {
    let library = scene_builder_library(runtime)?;
    let scratch = tempfile::Builder::new().prefix("mh-sdk-ref-").tempdir()?;
    let payload = json!({
        "version": 1,
        "mode": "sdk-reference",
        "projectRoot": project,
        "symbol": symbol,
    });
    invoke_scene_builder_dylib(&library, &payload, scratch.path())
}

#[cfg(feature = "auth")]
pub async fn compile_hub_scene(
    runtime: &Path,
    project_type: &str,
    project_root: &Path,
    directory: &Path,
    cancel: &CancellationToken,
) -> Result<Value> {
    let _ = prebuilt_manifest(runtime)?;
    let scratch_parent = directory.parent().context("Missing Hub build output parent")?;
    let mut host_entries = BTreeMap::new();
    let scene_entries: Option<Vec<&str>>;
    let hub_prebuilt = runtime.join("prebuilt").join("hub");
    match project_type {
        "standard" => {
            let scene_host = hub_prebuilt.join("standard-scene.js");
            let studio_host = hub_prebuilt.join("standard-studio.js");
            ensure!(scene_host.is_file(), "Missing prebuilt Hub standard-scene host");
            ensure!(studio_host.is_file(), "Missing prebuilt Hub standard-studio host");
            host_entries.insert(
                "frame".to_owned(),
                platform::canonicalize(&scene_host)?.to_string_lossy().into_owned(),
            );
            host_entries.insert(
                "studio/runtime".to_owned(),
                platform::canonicalize(&studio_host)?.to_string_lossy().into_owned(),
            );
            scene_entries = Some(vec!["frame", "studio/runtime"]);
        }
        "pro" => {
            let pro_scene = hub_prebuilt.join("pro-scene.js");
            let pro_panel = hub_prebuilt.join("pro-panel.js");
            let studio_runtime = hub_prebuilt.join("pro-studio-runtime.js");
            let studio_control = hub_prebuilt.join("pro-studio-control.js");
            ensure!(pro_scene.is_file(), "Missing prebuilt Hub pro-scene host");
            ensure!(pro_panel.is_file(), "Missing prebuilt Hub pro-panel host");
            ensure!(studio_runtime.is_file(), "Missing prebuilt Hub pro-studio-runtime host");
            ensure!(studio_control.is_file(), "Missing prebuilt Hub pro-studio-control host");
            host_entries.insert(
                "frame".to_owned(),
                platform::canonicalize(&pro_scene)?.to_string_lossy().into_owned(),
            );
            host_entries.insert(
                "experience".to_owned(),
                platform::canonicalize(&pro_panel)?.to_string_lossy().into_owned(),
            );
            host_entries.insert(
                "studio-runtime".to_owned(),
                platform::canonicalize(&studio_runtime)?.to_string_lossy().into_owned(),
            );
            host_entries.insert(
                "studio-control".to_owned(),
                platform::canonicalize(&studio_control)?.to_string_lossy().into_owned(),
            );
            scene_entries = None;
        }
        other => bail!("Unsupported Hub project type: {other}"),
    }
    let mut payload = json!({
        "version": 1,
        "projectRoot": project_root,
        "diagnosticsRoot": project_root,
        "directory": directory,
        "hostEntries": host_entries,
        "prebuiltHosts": false,
        "skipTypecheck": project_type == "pro",
        "performance": false,
    });
    if let Some(entries) = scene_entries {
        payload["sceneEntries"] = json!(entries);
    }
    if project_type == "pro" {
        let (build_result, typecheck_result) = tokio::join!(
            run_native_build(runtime, payload, scratch_parent, cancel),
            check_pro_types_guarded(runtime, project_root, project_root, cancel)
        );
        typecheck_result?;
        build_result
    } else {
        run_native_build(runtime, payload, scratch_parent, cancel).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn compiles_standard_scene_and_rejects_vite_config_natively() -> Result<()> {
        let runtime = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        if !runtime.join("prebuilt/manifest.json").is_file()
            || scene_builder_library(runtime).is_err()
        {
            return Ok(());
        }
        let temp = tempfile::tempdir()?;
        let project = temp.path().join("project");
        fs::create_dir_all(&project)?;
        fs::write(
            project.join("mh.json"),
            r#"{"version":3,"projectType":"standard","runtimeVersion":1,"entry":"scene.js","width":320,"height":180,"duration":2,"fps":30}"#,
        )?;
        fs::write(
            project.join("scene.js"),
            "export default function() { return { prepareFrame() {}, dispose() {} }; }\n",
        )?;
        let out = temp.path().join("out");
        let cancel = CancellationToken::new();
        let built = compile_session_scene(runtime, "standard", &project, &project, &out, &[], false, &cancel)
            .await?;
        assert_eq!(built["builder"], "rust-rolldown");
        assert!(out.join("frame.js").is_file());
        assert!(out.join("studio.js").is_file());
        assert!(fs::read_to_string(out.join("frame.js"))?.contains("../../prebuilt/standard/frame.js"));

        fs::write(project.join("vite.config.js"), "export default {};\n")?;
        let error = compile_session_scene(
            runtime,
            "standard",
            &project,
            &project,
            &temp.path().join("out-rejected"),
            &[],
            false,
            &cancel,
        )
        .await
        .unwrap_err();
        assert!(error.to_string().contains("Custom Vite configuration"));
        Ok(())
    }
}
