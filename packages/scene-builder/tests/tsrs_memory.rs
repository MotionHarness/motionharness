use anyhow::{Context, Result};
use mh_scene_builder::check_pro_types;
use std::{env, path::PathBuf, process::Command};

fn current_rss_kib() -> Result<u64> {
    let pid = std::process::id().to_string();
    let output = Command::new("ps")
        .args(["-o", "rss=", "-p", &pid])
        .output()?;
    let text = String::from_utf8(output.stdout)?;
    Ok(text.trim().parse()?)
}

#[test]
#[ignore = "requires Pro project fixture; run explicitly to measure tsrs RSS"]
fn measures_tsrs_rss_across_repeated_typechecks() -> Result<()> {
    let project = PathBuf::from(
        env::var("MH_E2E_PRO_PROJECT").context("Set MH_E2E_PRO_PROJECT to a Pro project")?,
    );
    let mut readings = Vec::new();
    readings.push(current_rss_kib()?);
    for _ in 0..5 {
        check_pro_types(&project)?;
        readings.push(current_rss_kib()?);
    }
    eprintln!("TSRS_RSS_KIB={readings:?}");
    assert_eq!(readings.len(), 6);
    Ok(())
}
