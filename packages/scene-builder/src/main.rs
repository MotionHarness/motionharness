use anyhow::{Result, bail};
use mh_scene_builder::{SceneBuildRequest, build_scene};
use std::{env, fs, path::PathBuf};

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    if !(4..=5).contains(&args.len()) {
        bail!("Usage: mh-scene-builder PROJECT OUTPUT_DIR CORE_DIST_DIR MANIFEST_JSON [TYPECHECKER_PATH]");
    }
    let manifest = build_scene(&SceneBuildRequest {
        version: 1,
        project_root: PathBuf::from(&args[0]),
        directory: PathBuf::from(&args[1]),
        core_dist_dir: Some(PathBuf::from(&args[2])),
        typechecker_path: args.get(4).map(PathBuf::from),
        ..Default::default()
    })
    .await?;
    fs::write(&args[3], serde_json::to_vec_pretty(&manifest)?)?;
    Ok(())
}
