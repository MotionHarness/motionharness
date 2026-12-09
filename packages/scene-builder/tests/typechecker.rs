use anyhow::{Context, Result};
use mh_scene_builder::check_pro_types;
use std::{env, fs, path::PathBuf, process::Command};

fn current_rss_kib() -> Result<u64> {
    let pid = std::process::id().to_string();
    let output = Command::new("ps")
        .args(["-o", "rss=", "-p", &pid])
        .output()?;
    let text = String::from_utf8(output.stdout)?;
    Ok(text.trim().parse()?)
}

#[tokio::test]
#[ignore = "requires Pro project fixture and TS7 binary; run explicitly"]
async fn measures_ts7_rss_and_captures_diagnostics_across_repeated_typechecks() -> Result<()> {
    let project = PathBuf::from(
        env::var("MH_E2E_PRO_PROJECT").context("Set MH_E2E_PRO_PROJECT to a Pro project")?,
    );
    let typechecker = PathBuf::from(
        env::var("MH_TYPECHECKER_PATH").context("Set MH_TYPECHECKER_PATH to TS7 tsc binary")?,
    );
    let mut readings = Vec::new();
    readings.push(current_rss_kib()?);
    for _ in 0..5 {
        check_pro_types(&project, Some(&typechecker)).await?;
        readings.push(current_rss_kib()?);
    }
    eprintln!("TS7_RSS_KIB={readings:?}");
    assert_eq!(readings.len(), 6);
    let growth_kib = readings[5].saturating_sub(readings[1]);
    assert!(
        growth_kib < 4096,
        "Expected flat host RSS across TS7 subprocess runs, got growth {growth_kib} KiB ({readings:?})"
    );

    let config: serde_json::Value = serde_json::from_slice(&fs::read(project.join("mh.json"))?)?;
    let entry = project.join(config["entry"].as_str().context("Missing Pro entry")?);
    let original = fs::read(&entry)?;
    fs::write(
        &entry,
        [original.as_slice(), b"\nconst brokenTs7: string = 42;\n"].concat(),
    )?;
    let check_result = check_pro_types(&project, Some(&typechecker)).await;
    fs::write(&entry, &original)?;
    let err = check_result.unwrap_err().to_string();
    assert!(
        err.contains("TS2322"),
        "Expected TS2322 diagnostic in captured output, got: {err}"
    );
    Ok(())
}
