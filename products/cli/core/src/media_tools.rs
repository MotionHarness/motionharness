use anyhow::{bail, Context, Result};
use mh_managed_assets::{
    media::{
        current_platform, has_media_binaries, resolve_media_root_with_platform, tool_filename,
        verify_media_directory, MediaOptions,
    },
    StoragePolicy,
};
use std::{
    ffi::OsString,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

fn select(name: &str, configured: Option<OsString>, resources: Option<&Path>) -> Result<OsString> {
    if let Some(path) = configured {
        if path.is_empty() {
            bail!("The {name} override must not be empty");
        }
        return Ok(path);
    }
    if let Some(root) = resources {
        let path = root.join("media").join(tool_filename(name));
        if !path.is_file() {
            bail!(
                "Bundled {name} is missing at {}; reinstall MotionHarness or set MH_{}",
                path.display(),
                name.to_ascii_uppercase()
            );
        }
        return Ok(path.into_os_string());
    }
    Ok(name.into())
}

fn resolve_media_root(allow_download: bool) -> Result<Option<PathBuf>> {
    if !crate::build_info::is_embedded() {
        return Ok(None);
    }
    let Some(platform) = current_platform() else {
        return Ok(None);
    };
    if let Some(configured_root) = std::env::var_os("MH_MEDIA_ROOT") {
        if configured_root.is_empty() {
            bail!("MH_MEDIA_ROOT must not be empty");
        }
        let path = PathBuf::from(configured_root);
        if path.join("licenses/media/build.json").is_file() {
            verify_media_directory(&path, platform)?;
        }
        return Ok(Some(path));
    }
    let resources = crate::runtime_resources::locate(Instant::now() + Duration::from_secs(120))
        .context("Cannot prepare bundled media tools")?;
    let mut bundled_roots = vec![resources.root];
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            bundled_roots.push(exe_dir.to_path_buf());
        }
    }
    for candidate in &bundled_roots {
        if has_media_binaries(candidate) {
            return Ok(Some(candidate.clone()));
        }
    }
    let info = crate::build_info::get();
    let cache_base = crate::runtime_resources::cache_base()?;
    let mut policy = StoragePolicy::strict_cache(cache_base);
    policy.bundled_roots = bundled_roots;
    let deadline = Instant::now() + Duration::from_secs(300);
    let options = MediaOptions {
        policy,
        version: info.media_package_version.to_owned(),
        repository: info.repository.to_owned(),
        allow_download,
        auto_download_envs: vec!["MH_MEDIA_AUTO_DOWNLOAD".to_owned()],
        download_base_url_env: "MH_MEDIA_DOWNLOAD_BASE_URL".to_owned(),
        deadline: Some(deadline),
    };
    let cancel = AtomicBool::new(false);
    if let Ok(resolved) = resolve_media_root_with_platform(
        &options,
        platform,
        &cancel,
        &|| crate::check_cancel(deadline),
        &mut |_| {},
    ) {
        return Ok(Some(resolved.root));
    }
    bail!(
        "MotionHarness media tools are not installed for {platform}. Reinstall @motionharness/cli with optional dependencies (@motionharness/media-{platform}@{}), extract motionharness-media-{}-{platform} next to MotionHarness, or set MH_FFMPEG and MH_FFPROBE.",
        info.media_package_version,
        info.media_package_version
    )
}

fn resolve_executable(name: &str, allow_download: bool) -> Result<OsString> {
    if !matches!(name, "ffmpeg" | "ffprobe") {
        bail!("Unknown media tool: {name}");
    }
    let configured = std::env::var_os(format!("MH_{}", name.to_ascii_uppercase()));
    if configured.is_some() {
        return select(name, configured, None);
    }
    if crate::build_info::is_embedded() && current_platform().is_some() {
        let root = resolve_media_root(allow_download)?;
        return select(name, None, root.as_deref());
    }
    select(name, None, None)
}

pub fn executable(name: &str) -> Result<OsString> {
    resolve_executable(name, true)
}

pub fn resolve_local(name: &str) -> Result<OsString> {
    resolve_executable(name, false)
}

pub fn sources_directory() -> Option<PathBuf> {
    let root = resolve_media_root(false).ok()??;
    let sources = root.join("licenses/media");
    sources.is_dir().then_some(sources)
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::GzEncoder, Compression};
    use mh_managed_assets::{extract_archive, parse_checksums, ArchiveFormat};
    use serde_json::json;
    use sha2::{Digest, Sha256};
    use std::fs;

    #[test]
    fn overrides_and_development_path_do_not_depend_on_bundled_files() -> Result<()> {
        assert_eq!(
            select("ffmpeg", Some("custom encoder".into()), Some(Path::new("missing")))?,
            OsString::from("custom encoder")
        );
        assert_eq!(select("ffprobe", None, None)?, OsString::from("ffprobe"));
        assert!(select("ffmpeg", Some("".into()), None).is_err());
        Ok(())
    }

    #[test]
    fn a_broken_installation_does_not_silently_select_path() {
        assert!(select("ffmpeg", None, Some(Path::new("missing-media-resources")))
            .unwrap_err()
            .to_string()
            .contains("Bundled ffmpeg is missing"));
    }

    #[test]
    fn verify_media_directory_checks_manifest_and_digests() -> Result<()> {
        let root = tempfile::tempdir()?;
        fs::create_dir_all(root.path().join("media"))?;
        fs::create_dir_all(root.path().join("licenses/media"))?;
        let ffmpeg_bytes = b"fake-ffmpeg";
        let ffprobe_bytes = b"fake-ffprobe";
        fs::write(root.path().join("media").join(tool_filename("ffmpeg")), ffmpeg_bytes)?;
        fs::write(root.path().join("media").join(tool_filename("ffprobe")), ffprobe_bytes)?;
        let manifest = json!({
            "format": "mh-media-build",
            "platform": "darwin-arm64",
            "binaries": {
                "ffmpeg": format!("{:x}", Sha256::digest(ffmpeg_bytes)),
                "ffprobe": format!("{:x}", Sha256::digest(ffprobe_bytes)),
            }
        });
        fs::write(root.path().join("licenses/media/build.json"), serde_json::to_vec(&manifest)?)?;
        verify_media_directory(root.path(), "darwin-arm64")?;
        assert!(verify_media_directory(root.path(), "darwin-x64").is_err());
        fs::write(root.path().join("media").join(tool_filename("ffmpeg")), b"tampered")?;
        assert!(verify_media_directory(root.path(), "darwin-arm64").is_err());
        Ok(())
    }

    #[test]
    fn extract_media_archive_unpacks_tar_gz_and_rejects_traversal() -> Result<()> {
        let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
        for (name, bytes) in [
            ("motionharness-media-1.0.0-darwin-arm64/media/ffmpeg", b"ff".as_slice()),
            ("motionharness-media-1.0.0-darwin-arm64/licenses/media/build.json", b"{}".as_slice()),
        ] {
            let mut header = tar::Header::new_ustar();
            header.set_size(bytes.len() as u64);
            header.set_mode(0o755);
            header.set_cksum();
            tar.append_data(&mut header, name, bytes)?;
        }
        let archive = tar.into_inner()?.finish()?;
        let out = tempfile::tempdir()?;
        extract_archive(
            &archive,
            ArchiveFormat::TarGz,
            out.path(),
            "motionharness-media-1.0.0-darwin-arm64/",
            |relative, _| relative.starts_with("media/"),
        )?;
        assert_eq!(fs::read(out.path().join("media/ffmpeg"))?, b"ff");
        assert_eq!(fs::read(out.path().join("licenses/media/build.json"))?, b"{}");
        assert!(parse_checksums(&format!("{}  file.tar.gz\n", "a".repeat(64)), "file.tar.gz").is_some());
        assert!(parse_checksums("bad  file.tar.gz\n", "file.tar.gz").is_none());
        Ok(())
    }
}
