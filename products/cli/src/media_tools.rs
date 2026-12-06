//! Media tools run as standalone processes. Linux uses tools installed on PATH.
use anyhow::{bail, Result};
use std::{ffi::OsString, path::Path};

fn select(name: &str, configured: Option<OsString>, resources: Option<&Path>) -> Result<OsString> {
    if let Some(path) = configured {
        if path.is_empty() { bail!("The {name} override must not be empty"); }
        return Ok(path);
    }
    if let Some(root) = resources {
        let path = root.join("media").join(if cfg!(windows) { format!("{name}.exe") } else { name.to_owned() });
        if !path.is_file() { bail!("Bundled {name} is missing at {}; reinstall MotionHarness or set MH_{}", path.display(), name.to_ascii_uppercase()); }
        return Ok(path.into_os_string());
    }
    Ok(name.into())
}

pub fn executable(name: &str) -> Result<OsString> {
    if !matches!(name, "ffmpeg" | "ffprobe") { bail!("Unknown media tool: {name}"); }
    let configured = std::env::var_os(format!("MH_{}", name.to_ascii_uppercase()));
    // Explicit replacements live outside the immutable installation cache and
    // are not restricted to our bundled version or digest.
    if configured.is_some() { return select(name, configured, None); }
    #[cfg(all(mh_embedded, not(target_os = "linux")))]
    {
        use anyhow::Context;
        let resources = crate::runtime_resources::locate(std::time::Instant::now() + std::time::Duration::from_secs(120))
            .context("Cannot prepare bundled media tools")?;
        select(name, None, Some(&resources.root))
    }
    #[cfg(any(not(mh_embedded), target_os = "linux"))]
    select(name, None, None)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn overrides_and_development_path_do_not_depend_on_bundled_files() -> Result<()> {
        assert_eq!(select("ffmpeg", Some("custom encoder".into()), Some(Path::new("missing")))?, OsString::from("custom encoder"));
        assert_eq!(select("ffprobe", None, None)?, OsString::from("ffprobe"));
        assert!(select("ffmpeg", Some("".into()), None).is_err());
        Ok(())
    }
    #[test]
    fn a_broken_installation_does_not_silently_select_path() {
        assert!(select("ffmpeg", None, Some(Path::new("missing-media-resources"))).unwrap_err().to_string().contains("Bundled ffmpeg is missing"));
    }
}
