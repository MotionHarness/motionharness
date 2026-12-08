use anyhow::{bail, Context, Result};
use flate2::read::GzDecoder;
use fs2::FileExt;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::{Cursor, Read},
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

#[derive(Deserialize)]
struct MediaManifest {
    format: String,
    platform: String,
    binaries: BTreeMap<String, String>,
}

fn current_platform() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some("darwin-arm64"),
        ("macos", "x86_64") => Some("darwin-x64"),
        ("windows", "x86_64") => Some("win32-x64"),
        _ => None,
    }
}

fn tool_filename(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_owned()
    }
}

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

fn sha256_file(path: &Path) -> Result<String> {
    let mut file = File::open(path)?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn verify_media_directory(root: &Path, expected_platform: &str) -> Result<()> {
    let manifest_path = root.join("licenses/media/build.json");
    let manifest: MediaManifest = serde_json::from_slice(
        &fs::read(&manifest_path)
            .with_context(|| format!("Missing media manifest at {}", manifest_path.display()))?,
    )
    .context("Invalid media manifest")?;
    if manifest.format != "mh-media-build" || manifest.platform != expected_platform {
        bail!(
            "Media bundle platform mismatch: expected {expected_platform}, found {}",
            manifest.platform
        );
    }
    for tool in ["ffmpeg", "ffprobe"] {
        let expected_hash = manifest
            .binaries
            .get(tool)
            .with_context(|| format!("Media manifest missing {tool} digest"))?;
        let binary = root.join("media").join(tool_filename(tool));
        if !binary.is_file() {
            bail!("Media binary missing at {}", binary.display());
        }
        if sha256_file(&binary)? != *expected_hash {
            bail!("Media binary digest mismatch for {tool} at {}", binary.display());
        }
    }
    Ok(())
}

fn has_media_binaries(root: &Path) -> bool {
    root.join("media").join(tool_filename("ffmpeg")).is_file()
        && root.join("media").join(tool_filename("ffprobe")).is_file()
}

fn parse_checksums(text: &str, filename: &str) -> Option<String> {
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some((digest, name)) = trimmed.split_once("  ") {
            if name == filename
                && digest.len() == 64
                && digest.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            {
                return Some(digest.to_owned());
            }
        }
    }
    None
}

fn validate_archive_relative(path: &str) -> Result<String> {
    let normalized = path.trim_start_matches("./");
    if normalized.is_empty()
        || normalized.starts_with('/')
        || normalized.contains(['\\', '\0', ':'])
        || normalized.split('/').any(|part| part.is_empty() || part == "." || part == "..")
    {
        bail!("Unsafe media archive path: {path}");
    }
    Ok(normalized.to_owned())
}

fn strip_top_directory(path: &str, expected_prefix: &str) -> Result<Option<String>> {
    let normalized = validate_archive_relative(path)?;
    if let Some(rest) = normalized.strip_prefix(expected_prefix) {
        if rest.is_empty() {
            return Ok(None);
        }
        return Ok(Some(validate_archive_relative(rest)?));
    }
    Ok(Some(normalized))
}

fn extract_media_archive(
    archive_bytes: &[u8],
    is_zip: bool,
    destination: &Path,
    expected_prefix: &str,
) -> Result<()> {
    if is_zip {
        let mut archive = zip::ZipArchive::new(Cursor::new(archive_bytes))
            .context("Invalid media ZIP archive")?;
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index)?;
            let name = entry.name().to_owned();
            if name.ends_with('/') {
                continue;
            }
            let Some(relative) = strip_top_directory(&name, expected_prefix)? else {
                continue;
            };
            let target = destination.join(&relative);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut output = OpenOptions::new().write(true).create_new(true).open(&target)?;
            std::io::copy(&mut entry, &mut output)?;
        }
    } else {
        let mut archive = tar::Archive::new(GzDecoder::new(archive_bytes));
        for entry in archive.entries()? {
            let mut entry = entry?;
            let entry_type = entry.header().entry_type();
            if entry_type.is_dir() {
                continue;
            }
            if !entry_type.is_file() {
                bail!("Unexpected non-regular entry in media archive");
            }
            let raw_name = std::str::from_utf8(&entry.path_bytes())?.to_owned();
            let Some(relative) = strip_top_directory(&raw_name, expected_prefix)? else {
                continue;
            };
            let target = destination.join(&relative);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut output = OpenOptions::new().write(true).create_new(true).open(&target)?;
            std::io::copy(&mut entry, &mut output)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = if relative.starts_with("media/") { 0o755 } else { 0o644 };
                output.set_permissions(fs::Permissions::from_mode(mode))?;
            }
        }
    }
    Ok(())
}

fn fetch_bytes(url: &str, timeout: Duration) -> Result<Vec<u8>> {
    let agent = ureq::AgentBuilder::new().timeout(timeout).build();
    let response = agent
        .get(url)
        .call()
        .with_context(|| format!("Failed to download media asset from {url}"))?;
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(512 * 1024 * 1024)
        .read_to_end(&mut bytes)?;
    Ok(bytes)
}

fn acquire_media_lock(path: &Path, deadline: Instant) -> Result<File> {
    let file = crate::platform::lock_file_in_private_directory(path)
        .with_context(|| format!("Open media cache lock {}", path.display()))?;
    loop {
        crate::check_cancel(deadline)?;
        match file.try_lock_exclusive() {
            Ok(()) => return Ok(file),
            Err(error) if crate::platform::lock_contended(&error) || error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error.into()),
        }
        thread::sleep(Duration::from_millis(20));
    }
}

fn provision_media_cache(cache_base: &Path, platform: &str, media_version: &str, base_url: &str) -> Result<PathBuf> {
    let deadline = Instant::now() + Duration::from_secs(300);
    let media_parent = cache_base.join("media");
    crate::platform::private_directory(&media_parent)?;
    let entry_name = format!("{media_version}-{platform}");
    let target = media_parent.join(&entry_name);
    let _lock = acquire_media_lock(&media_parent.join(format!("{entry_name}.lock")), deadline)?;
    if has_media_binaries(&target) {
        verify_media_directory(&target, platform)?;
        return Ok(target);
    }
    let is_zip = platform.starts_with("win32-");
    let ext = if is_zip { "zip" } else { "tar.gz" };
    let stem = format!("motionharness-media-{media_version}-{platform}");
    let filename = format!("{stem}.{ext}");
    let trimmed_base = base_url.trim_end_matches('/');
    let checksums_url = format!("{trimmed_base}/SHA256SUMS.txt");
    let checksums_bytes = fetch_bytes(&checksums_url, Duration::from_secs(30))?;
    let checksums_text = String::from_utf8(checksums_bytes).context("Invalid media SHA256SUMS.txt")?;
    let expected_sha256 = parse_checksums(&checksums_text, &filename)
        .with_context(|| format!("Media checksum missing for {filename}"))?;
    let archive_url = format!("{trimmed_base}/{filename}");
    let archive_bytes = fetch_bytes(&archive_url, Duration::from_secs(240))?;
    let actual_sha256 = format!("{:x}", Sha256::digest(&archive_bytes));
    if actual_sha256 != expected_sha256 {
        bail!("Downloaded media archive digest mismatch for {filename}");
    }
    let prefix = format!(".{entry_name}-");
    #[cfg(unix)]
    let temporary = {
        use std::os::unix::fs::PermissionsExt;
        tempfile::Builder::new()
            .prefix(&prefix)
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir_in(&media_parent)?
    };
    #[cfg(windows)]
    let temporary = {
        let security = crate::platform::windows::PrivateSecurity::new()?;
        security.temp_directory(&media_parent, &prefix)?
    };
    extract_media_archive(&archive_bytes, is_zip, temporary.path(), &format!("{stem}/"))?;
    verify_media_directory(temporary.path(), platform)?;
    let parent = cap_std::fs::Dir::open_ambient_dir(&media_parent, cap_std::ambient_authority())
        .context("Open media cache parent")?;
    crate::atomic_directory::rename_new(
        &parent,
        temporary.path().file_name().unwrap(),
        std::ffi::OsStr::new(&entry_name),
    )
    .context("Publish verified media cache")?;
    Ok(target)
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
    if has_media_binaries(&resources.root) {
        return Ok(Some(resources.root));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            if has_media_binaries(exe_dir) {
                return Ok(Some(exe_dir.to_path_buf()));
            }
        }
    }
    let info = crate::build_info::get();
    let cache_base = crate::runtime_resources::cache_base()?;
    let cached = cache_base
        .join("media")
        .join(format!("{}-{platform}", info.media_package_version));
    if has_media_binaries(&cached) {
        verify_media_directory(&cached, platform)?;
        return Ok(Some(cached));
    }
    if allow_download && std::env::var_os("MH_MEDIA_AUTO_DOWNLOAD").as_deref() != Some(std::ffi::OsStr::new("0")) {
        let base_url = std::env::var("MH_MEDIA_DOWNLOAD_BASE_URL").unwrap_or_else(|_| {
            format!(
                "https://github.com/{}/releases/download/media-v{}",
                info.repository, info.media_package_version
            )
        });
        if let Ok(provisioned) = provision_media_cache(&cache_base, platform, info.media_package_version, &base_url) {
            return Ok(Some(provisioned));
        }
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
    use serde_json::json;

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
        extract_media_archive(&archive, false, out.path(), "motionharness-media-1.0.0-darwin-arm64/")?;
        assert_eq!(fs::read(out.path().join("media/ffmpeg"))?, b"ff");
        assert_eq!(fs::read(out.path().join("licenses/media/build.json"))?, b"{}");
        assert!(parse_checksums(&format!("{}  file.tar.gz\n", "a".repeat(64)), "file.tar.gz").is_some());
        assert!(parse_checksums("bad  file.tar.gz\n", "file.tar.gz").is_none());
        Ok(())
    }
}
