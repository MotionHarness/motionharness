use anyhow::{bail, ensure, Context, Result};
use mh_frame_runtime::session::{FrameOutcome, RenderSession, SessionConfig};
use mh_project_store::{
    build_cache::{BuildCoordinator, BuildPolicy, RolldownDylibBackend, ViteCompatBackend},
    protocol::{AlphaMode, EditOperation, FrameRequest, SubprojectId},
    store::ProjectStore,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    time::Instant,
};
use tempfile::NamedTempFile;
use tokio_util::sync::CancellationToken;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchFrameSpec {
    label: String,
    output: PathBuf,
    time: f64,
    width: u32,
    height: u32,
    #[serde(default)]
    alpha: Option<String>,
    #[serde(default)]
    playhead_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchSpec {
    frames: Vec<BatchFrameSpec>,
}

fn current_rss_kib() -> Option<u64> {
    let pid = std::process::id().to_string();
    let output = Command::new("ps").args(["-o", "rss=", "-p", &pid]).output().ok()?;
    String::from_utf8(output.stdout).ok()?.trim().parse().ok()
}

fn parse_alpha(value: Option<&str>) -> AlphaMode {
    match value {
        Some("none") => AlphaMode::None,
        _ => AlphaMode::Straight,
    }
}

fn locate_builder_coordinator(
    subproject_id: SubprojectId,
    cache_root: &Path,
) -> Result<BuildCoordinator> {
    let policy = match env::var("MH_HOST_BUILD_POLICY").as_deref() {
        Ok("rust") => BuildPolicy::ForceRust,
        Ok("vite") => BuildPolicy::ForceVite,
        _ => BuildPolicy::Auto,
    };
    let mut coordinator = BuildCoordinator::new(subproject_id, cache_root, policy)?;
    if let (Some(dylib), Some(core_dist)) = (
        env::var_os("MH_SCENE_BUILDER_DYLIB"),
        env::var_os("MH_CORE_DIST"),
    ) {
        let mut backend = RolldownDylibBackend::new(PathBuf::from(dylib), PathBuf::from(core_dist))?;
        if let Some(typechecker) = env::var_os("MH_TYPECHECKER_PATH") {
            backend = backend.with_typechecker(PathBuf::from(typechecker))?;
        }
        coordinator = coordinator.with_rust_backend(Box::new(backend));
    }
    if let Some(compat_cli) = env::var_os("MH_BUILDER_COMPAT_CLI") {
        let node = env::var_os("MH_NODE_EXECUTABLE")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("node"));
        coordinator = coordinator
            .with_vite_backend(Box::new(ViteCompatBackend::new(node, PathBuf::from(compat_cli))?));
    }
    Ok(coordinator)
}

fn write_png(output_path: &Path, bytes: &[u8]) -> Result<()> {
    ensure!(!output_path.exists(), "Output PNG already exists: {}", output_path.display());
    let parent = output_path.parent().context("Missing output PNG directory")?;
    fs::create_dir_all(parent)?;
    let mut temp = NamedTempFile::new_in(parent)?;
    temp.write_all(bytes)?;
    temp.persist_noclobber(output_path)?;
    Ok(())
}

async fn run_batch(project: PathBuf, spec_path: PathBuf) -> Result<()> {
    let spec: BatchSpec = serde_json::from_slice(&fs::read(&spec_path)?)?;
    let scratch = PathBuf::from(
        env::var("MH_HOST_SCRATCH").context("Set MH_HOST_SCRATCH to a writable directory")?,
    );
    fs::create_dir_all(&scratch)?;
    let cache_dir = env::var_os("MH_HOST_CACHE")
        .map(PathBuf::from)
        .unwrap_or_else(|| scratch.join("cache"));
    let browser = PathBuf::from(
        env::var("MH_BROWSER_PATH").context("Set MH_BROWSER_PATH to Chrome Headless Shell")?,
    );
    let subproject_id = SubprojectId::new(
        env::var("MH_SUBPROJECT_ID")
            .unwrap_or_else(|_| project.to_string_lossy().into_owned()),
    )?;

    let rss_start = current_rss_kib();
    let t_open = Instant::now();
    let mut store = ProjectStore::open(&project, subproject_id.clone())?;
    let open_ms = t_open.elapsed().as_secs_f64() * 1000.0;
    let rss_after_open = current_rss_kib();

    let coordinator = locate_builder_coordinator(subproject_id.clone(), &cache_dir)?;
    let t_build = Instant::now();
    let built = coordinator
        .ensure_build(store.root(), store.snapshot(), store.config())
        .map_err(|error| anyhow::anyhow!("{error}"))?;
    let build_ms = t_build.elapsed().as_secs_f64() * 1000.0;
    let rss_after_build = current_rss_kib();

    let cancel = CancellationToken::new();
    let t_session = Instant::now();
    let session = RenderSession::start(SessionConfig::new(browser, &scratch), &cancel).await?;
    let session_start_ms = t_session.elapsed().as_secs_f64() * 1000.0;
    let browser_pid = session.browser_pid().await;
    let profile_dir = session.profile_dir().await;

    let run_result: Result<Value> = async {
        let t_mount = Instant::now();
        let mounted = session
            .mount_artifact(
                subproject_id.clone(),
                &built.manifest,
                Some(store.root()),
                &cancel,
            )
            .await?;
        let mount_ms = t_mount.elapsed().as_secs_f64() * 1000.0;
        let loaded = store.ensure_document(&mounted.schema)?;
        let mut frame_reports = Vec::with_capacity(spec.frames.len());
        for (idx, item) in spec.frames.iter().enumerate() {
            let outcome = session
                .render_frame(
                    &loaded.document,
                    FrameRequest {
                        subproject_id: subproject_id.clone(),
                        build_id: built.manifest.build_id.clone(),
                        revision: loaded.revision,
                        request_id: (idx as u64) + 1,
                        playhead_id: item.playhead_id.clone().unwrap_or_else(|| "motion".into()),
                        time: item.time,
                        width: item.width,
                        height: item.height,
                        alpha: parse_alpha(item.alpha.as_deref()),
                    },
                    &cancel,
                )
                .await?;
            let FrameOutcome::Rendered(receipt) = outcome else {
                bail!("Unexpected non-rendered outcome for {}", item.label);
            };
            write_png(&item.output, &receipt.png)?;
            frame_reports.push(json!({
                "label": item.label,
                "time": receipt.metadata.time,
                "width": receipt.metadata.width,
                "height": receipt.metadata.height,
                "alpha": receipt.metadata.alpha.as_str(),
                "sessionReused": receipt.metadata.session_reused,
                "sceneReused": receipt.metadata.scene_reused,
                "captureMs": receipt.metadata.capture_ms,
                "totalMs": receipt.metadata.total_ms,
                "pngBytes": receipt.png.len(),
            }));
        }
        let rss_after_render = current_rss_kib();
        Ok(json!({
            "projectType": built.manifest.project_type.as_str(),
            "builder": built.manifest.builder.as_str(),
            "builderVersion": built.manifest.builder_version,
            "selectionReason": built.selection_reason,
            "cacheHit": built.cache_hit,
            "buildId": built.manifest.build_id,
            "buildDir": built.manifest.directory,
            "standardAudioMutable": built.manifest.standard_audio_mutable,
            "revision": loaded.revision,
            "styles": built.manifest.styles.len(),
            "assets": built.manifest.assets.len(),
            "timingsMs": {
                "openSnapshot": open_ms,
                "build": build_ms,
                "sessionStart": session_start_ms,
                "mount": mount_ms,
            },
            "rssKib": {
                "start": rss_start,
                "afterOpen": rss_after_open,
                "afterBuild": rss_after_build,
                "afterRender": rss_after_render,
            },
            "browserPid": browser_pid,
            "frames": frame_reports,
        }))
    }
    .await;

    let close_result = session.close().await;
    let mut summary = run_result?;
    close_result?;
    let profile_cleaned = profile_dir.as_ref().is_some_and(|dir| !dir.exists());
    summary["profileCleaned"] = json!(profile_cleaned);
    println!("{summary}");
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    if args.len() == 3 && args[0] == "--batch" {
        let project = fs::canonicalize(&args[1])?;
        return run_batch(project, PathBuf::from(&args[2])).await;
    }
    if !(5..=6).contains(&args.len()) {
        bail!("Usage: independent-host PROJECT OUTPUT.png SECONDS WIDTH HEIGHT [edit.json] | --batch PROJECT SPEC.json");
    }
    let project = fs::canonicalize(&args[0])?;
    let output_path = env::current_dir()?.join(&args[1]);
    let time: f64 = args[2].parse()?;
    let width: u32 = args[3].parse()?;
    let height: u32 = args[4].parse()?;
    let edit_path = args.get(5).map(PathBuf::from);
    ensure!(!output_path.exists(), "Output PNG already exists");

    let scratch = PathBuf::from(
        env::var("MH_HOST_SCRATCH").context("Set MH_HOST_SCRATCH to a writable directory")?,
    );
    fs::create_dir_all(&scratch)?;
    let cache_dir = env::var_os("MH_HOST_CACHE")
        .map(PathBuf::from)
        .unwrap_or_else(|| scratch.join("cache"));
    let browser = PathBuf::from(
        env::var("MH_BROWSER_PATH").context("Set MH_BROWSER_PATH to Chrome Headless Shell")?,
    );

    let subproject_id = SubprojectId::new(
        env::var("MH_SUBPROJECT_ID")
            .unwrap_or_else(|_| project.to_string_lossy().into_owned()),
    )?;
    let mut store = ProjectStore::open(&project, subproject_id.clone())?;
    let coordinator = locate_builder_coordinator(subproject_id.clone(), &cache_dir)?;
    let built = coordinator
        .ensure_build(store.root(), store.snapshot(), store.config())
        .map_err(|error| anyhow::anyhow!("{error}"))?;

    let cancel = CancellationToken::new();
    let session = RenderSession::start(SessionConfig::new(browser, &scratch), &cancel).await?;
    let run_result: Result<Value> = async {
        let mounted = session
            .mount_artifact(
                subproject_id.clone(),
                &built.manifest,
                Some(store.root()),
                &cancel,
            )
            .await?;

        let (document, revision) = if let Some(edit_file) = edit_path.as_deref() {
            let payload: Value = serde_json::from_slice(&fs::read(edit_file)?)?;
            let command = payload["command"]
                .as_str()
                .context("Missing edit command")?
                .to_owned();
            let request = payload["request"].clone();
            let expected_revision = request["expectedRevision"]
                .as_u64()
                .context("Missing expectedRevision in edit request")?;
            let receipt = store.apply_edit(
                &mounted.schema,
                &EditOperation {
                    subproject_id: subproject_id.clone(),
                    expected_revision,
                    command,
                    request,
                },
            )?;
            (receipt.document, receipt.revision)
        } else {
            let loaded = store.ensure_document(&mounted.schema)?;
            (loaded.document, loaded.revision)
        };

        let alpha = parse_alpha(env::var("MH_HOST_ALPHA").ok().as_deref());
        let outcome = session
            .render_frame(
                &document,
                FrameRequest {
                    subproject_id: subproject_id.clone(),
                    build_id: built.manifest.build_id.clone(),
                    revision,
                    request_id: 1,
                    playhead_id: "motion".into(),
                    time,
                    width,
                    height,
                    alpha,
                },
                &cancel,
            )
            .await?;
        let FrameOutcome::Rendered(receipt) = outcome else {
            bail!("Unexpected non-rendered outcome");
        };
        write_png(&output_path, &receipt.png)?;
        Ok(json!({
            "projectType": built.manifest.project_type.as_str(),
            "builder": built.manifest.builder.as_str(),
            "cacheHit": built.cache_hit,
            "buildId": built.manifest.build_id,
            "revision": receipt.metadata.revision,
            "assets": built.manifest.assets.len(),
            "time": receipt.metadata.time,
            "width": receipt.metadata.width,
            "height": receipt.metadata.height,
            "alpha": receipt.metadata.alpha.as_str(),
            "captureMs": receipt.metadata.capture_ms,
            "totalMs": receipt.metadata.total_ms,
            "pngBytes": receipt.png.len(),
        }))
    }
    .await;

    let close_result = session.close().await;
    let summary = run_result?;
    close_result?;
    println!("{summary}");
    Ok(())
}
