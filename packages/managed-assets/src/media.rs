use crate::{
    archive::{sha256_file, ArchiveFormat, Checksum},
    engine::{provision_asset, AssetError, AssetSpec, AssetStatus, DownloadSource},
    paths::{auto_download_enabled, download_base_urls, StoragePolicy},
};
use anyhow::{bail, Context, Result};
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

pub const DEFAULT_MEDIA_PACKAGE_VERSION: &str = "1.0.0";
pub const DEFAULT_MEDIA_REPOSITORY: &str = "MotionHarness/motionharness";
pub const DEFAULT_CDN_BASE_URL: &str = "https://downloads.motionharness.top/motionharness/media";

#[derive(Deserialize)]
struct MediaManifest {
    format: String,
    platform: String,
    binaries: BTreeMap<String, String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolvedMediaRoot {
    pub root: PathBuf,
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
    pub source: &'static str,
}

#[derive(Clone, Debug)]
pub struct MediaOptions {
    pub policy: StoragePolicy,
    pub version: String,
    pub repository: String,
    pub allow_download: bool,
    pub auto_download_envs: Vec<String>,
    pub download_base_url_env: String,
    pub deadline: Option<Instant>,
}

impl MediaOptions {
    pub fn for_policy(policy: StoragePolicy, allow_download: bool) -> Self {
        Self {
            policy,
            version: DEFAULT_MEDIA_PACKAGE_VERSION.to_owned(),
            repository: DEFAULT_MEDIA_REPOSITORY.to_owned(),
            allow_download,
            auto_download_envs: vec!["MH_MEDIA_AUTO_DOWNLOAD".to_owned()],
            download_base_url_env: "MH_MEDIA_DOWNLOAD_BASE_URL".to_owned(),
            deadline: Some(Instant::now() + Duration::from_secs(300)),
        }
    }
}

pub fn current_platform() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some("darwin-arm64"),
        ("macos", "x86_64") => Some("darwin-x64"),
        ("windows", "x86_64") => Some("win32-x64"),
        _ => None,
    }
}

pub fn tool_filename(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_owned()
    }
}

pub fn has_media_binaries(root: &Path) -> bool {
    root.join("media").join(tool_filename("ffmpeg")).is_file()
        && root.join("media").join(tool_filename("ffprobe")).is_file()
}

pub fn verify_media_directory(root: &Path, expected_platform: &str) -> Result<()> {
    let manifest_path = root.join("licenses").join("media").join("build.json");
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
            bail!(
                "Media binary digest mismatch for {tool} at {}",
                binary.display()
            );
        }
    }
    Ok(())
}

fn resolved_from_root(root: PathBuf, source: &'static str) -> ResolvedMediaRoot {
    let ffmpeg = root.join("media").join(tool_filename("ffmpeg"));
    let ffprobe = root.join("media").join(tool_filename("ffprobe"));
    ResolvedMediaRoot {
        root,
        ffmpeg,
        ffprobe,
        source,
    }
}

pub fn build_media_spec(platform: &str, version: &str, base_urls: &[String]) -> AssetSpec {
    let entry_name = format!("{version}-{platform}");
    let is_zip = platform.starts_with("win32-");
    let ext = if is_zip { "zip" } else { "tar.gz" };
    let stem = format!("motionharness-media-{version}-{platform}");
    let filename = format!("{stem}.{ext}");
    let strip_prefix = format!("{stem}/");
    let sources = base_urls
        .iter()
        .map(|base_url| {
            let trimmed = base_url.trim_end_matches('/');
            DownloadSource {
                url: format!("{trimmed}/{filename}"),
                checksum: Checksum::ChecksumsFile {
                    url: format!("{trimmed}/SHA256SUMS.txt"),
                    filename: filename.clone(),
                },
            }
        })
        .collect();
    AssetSpec {
        category: "media".to_owned(),
        entry_name,
        sources,
        format: if is_zip {
            ArchiveFormat::Zip
        } else {
            ArchiveFormat::TarGz
        },
        strip_prefix,
        expected_size: None,
        max_bytes: 512 * 1024 * 1024,
        timeout: Duration::from_secs(240),
        allowed_files: None,
        expected_file_sha256s: None,
        user_agent: "MotionHarness/0.1".to_owned(),
    }
}

pub fn find_bundled_media_root(bundled_roots: &[PathBuf]) -> Option<ResolvedMediaRoot> {
    for root in bundled_roots {
        if has_media_binaries(root) {
            return Some(resolved_from_root(root.clone(), "bundled"));
        }
    }
    None
}

pub fn resolve_media_root_with_platform(
    options: &MediaOptions,
    platform: &str,
    cancel: &AtomicBool,
    check_cancel: &impl Fn() -> Result<()>,
    on_status: &mut dyn FnMut(AssetStatus),
) -> Result<ResolvedMediaRoot, AssetError> {
    if let Some(bundled) = find_bundled_media_root(&options.policy.bundled_roots) {
        return Ok(bundled);
    }

    let allow_download = options.allow_download
        && options
            .auto_download_envs
            .iter()
            .all(|env| auto_download_enabled(env));
    let cdn_url = format!("{DEFAULT_CDN_BASE_URL}/v{}", options.version);
    let upstream_url = format!(
        "https://github.com/{}/releases/download/media-v{}",
        options.repository, options.version
    );
    let base_urls = download_base_urls(&options.download_base_url_env, &[&cdn_url, &upstream_url]);
    let spec = build_media_spec(platform, &options.version, &base_urls);

    let root = provision_asset(
        &options.policy,
        &spec,
        allow_download,
        options.deadline,
        cancel,
        has_media_binaries,
        |dir| verify_media_directory(dir, platform),
        |dir| verify_media_directory(dir, platform),
        |relative, _| relative.starts_with("media/"),
        check_cancel,
        on_status,
    )?;
    Ok(resolved_from_root(root, "managed"))
}

pub fn resolve_media_root(
    options: &MediaOptions,
    cancel: &AtomicBool,
    check_cancel: &impl Fn() -> Result<()>,
    on_status: &mut dyn FnMut(AssetStatus),
) -> Result<Option<ResolvedMediaRoot>, AssetError> {
    if let Some(bundled) = find_bundled_media_root(&options.policy.bundled_roots) {
        return Ok(Some(bundled));
    }
    let Some(platform) = current_platform() else {
        return Ok(None);
    };
    resolve_media_root_with_platform(options, platform, cancel, check_cancel, on_status).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::archive::sha256_bytes;
    use flate2::{write::GzEncoder, Compression};
    use serde_json::json;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    fn build_media_archive(platform: &str, version: &str) -> Result<(Vec<u8>, String, String)> {
        let ffmpeg_bytes = b"#!/bin/sh\necho ffmpeg\n";
        let ffprobe_bytes = b"#!/bin/sh\necho ffprobe\n";
        let manifest = serde_json::to_vec(&json!({
            "format": "mh-media-build",
            "platform": platform,
            "binaries": {
                "ffmpeg": sha256_bytes(ffmpeg_bytes),
                "ffprobe": sha256_bytes(ffprobe_bytes),
            }
        }))?;
        let stem = format!("motionharness-media-{version}-{platform}");
        let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
        for (rel, mode, body) in [
            (
                format!("{stem}/media/{}", tool_filename("ffmpeg")),
                0o755,
                ffmpeg_bytes.as_slice(),
            ),
            (
                format!("{stem}/media/{}", tool_filename("ffprobe")),
                0o755,
                ffprobe_bytes.as_slice(),
            ),
            (
                format!("{stem}/licenses/media/build.json"),
                0o644,
                manifest.as_slice(),
            ),
        ] {
            let mut header = tar::Header::new_ustar();
            header.set_size(body.len() as u64);
            header.set_mode(mode);
            header.set_cksum();
            tar.append_data(&mut header, rel, body)?;
        }
        let archive = tar.into_inner()?.finish()?;
        let filename = format!("{stem}.tar.gz");
        let sums = format!("{}  {filename}\n", sha256_bytes(&archive));
        Ok((archive, filename, sums))
    }

    #[test]
    fn downloads_verifies_hardlink_seeds_and_heals_tampered_media() -> Result<()> {
        let platform = "darwin-arm64";
        let version = "1.0.0";
        let (archive, filename, sums) = build_media_archive(platform, version)?;

        let listener = TcpListener::bind("127.0.0.1:0")?;
        let addr = listener.local_addr()?;
        let payload = archive.clone();
        let sums_body = sums.into_bytes();
        let expected_archive_path = format!("/{filename}");
        let server = std::thread::spawn(move || {
            for _ in 0..4 {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request_line = String::new();
                if reader.read_line(&mut request_line).unwrap_or(0) == 0 {
                    continue;
                }
                let path = request_line.split_whitespace().nth(1).unwrap_or("/");
                let body = if path == "/SHA256SUMS.txt" {
                    &sums_body
                } else if path == expected_archive_path {
                    &payload
                } else {
                    let _ = stream.write_all(
                        b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    );
                    continue;
                };
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(header.as_bytes());
                let _ = stream.write_all(body);
            }
        });

        let cli_cache = tempfile::tempdir()?;
        let app_root = tempfile::tempdir()?;
        let cancel = AtomicBool::new(false);
        let base_url = format!("http://{addr}");

        let cli_spec = build_media_spec(platform, version, &[base_url.clone()]);
        let cli_policy = StoragePolicy::strict_cache(cli_cache.path().to_path_buf());
        let cli_dir = provision_asset(
            &cli_policy,
            &cli_spec,
            true,
            Some(Instant::now() + Duration::from_secs(30)),
            &cancel,
            has_media_binaries,
            |d| verify_media_directory(d, platform),
            |d| verify_media_directory(d, platform),
            |rel, _| rel.starts_with("media/"),
            || Ok(()),
            &mut |_| {},
        )?;
        assert!(has_media_binaries(&cli_dir));

        let app_policy = StoragePolicy::app_managed(
            app_root.path().to_path_buf(),
            vec![cli_cache.path().to_path_buf()],
            Vec::new(),
        );
        let offline_spec = build_media_spec(platform, version, &["http://127.0.0.1:1".to_owned()]);
        let app_dir = provision_asset(
            &app_policy,
            &offline_spec,
            false,
            Some(Instant::now() + Duration::from_secs(30)),
            &cancel,
            has_media_binaries,
            |d| verify_media_directory(d, platform),
            |d| verify_media_directory(d, platform),
            |rel, _| rel.starts_with("media/"),
            || Ok(()),
            &mut |_| {},
        )?;
        assert!(has_media_binaries(&app_dir));
        assert_ne!(cli_dir, app_dir);

        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let cli_ff = cli_dir.join("media").join(tool_filename("ffmpeg"));
            let app_ff = app_dir.join("media").join(tool_filename("ffmpeg"));
            assert_eq!(fs::metadata(&cli_ff)?.ino(), fs::metadata(&app_ff)?.ino());
        }

        fs::remove_dir_all(cli_cache.path())?;
        verify_media_directory(&app_dir, platform)?;

        let app_ff = app_dir.join("media").join(tool_filename("ffmpeg"));
        fs::write(&app_ff, b"corrupted")?;
        let healed_dir = provision_asset(
            &app_policy,
            &cli_spec,
            true,
            Some(Instant::now() + Duration::from_secs(30)),
            &cancel,
            has_media_binaries,
            |d| verify_media_directory(d, platform),
            |d| verify_media_directory(d, platform),
            |rel, _| rel.starts_with("media/"),
            || Ok(()),
            &mut |_| {},
        )?;
        assert_eq!(healed_dir, app_dir);
        verify_media_directory(&healed_dir, platform)?;
        let _ = server.join();
        Ok(())
    }
}
