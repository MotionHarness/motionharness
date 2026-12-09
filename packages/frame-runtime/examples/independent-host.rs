use anyhow::{bail, ensure, Context, Result};
use mh_frame_runtime::session::{FrameOutcome, RenderSession, SessionConfig};
use mh_project_store::{
    build_cache::{BuildCoordinator, BuildPolicy, RolldownDylibBackend, ViteCompatBackend},
    protocol::{AlphaMode, EditOperation, FrameRequest, SubprojectId},
    store::ProjectStore,
};
use serde_json::{json, Value};
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use tokio_util::sync::CancellationToken;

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

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    if !(5..=6).contains(&args.len()) {
        bail!("Usage: independent-host PROJECT OUTPUT.png SECONDS WIDTH HEIGHT [edit.json]");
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

        let alpha = match env::var("MH_HOST_ALPHA").as_deref() {
            Ok("none") => AlphaMode::None,
            _ => AlphaMode::Straight,
        };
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
        let parent = output_path
            .parent()
            .context("Missing output PNG directory")?;
        fs::create_dir_all(parent)?;
        let mut temp = NamedTempFile::new_in(parent)?;
        temp.write_all(&receipt.png)?;
        temp.persist_noclobber(&output_path)?;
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
