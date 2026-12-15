use crate::{
    archive::{sha256_file, validate_archive_relative, ArchiveFormat, Checksum},
    engine::{provision_asset, AssetError, AssetSpec, AssetStatus, DownloadSource},
    fs_util::is_usable_executable,
    paths::{auto_download_enabled, default_cache_base, download_base_urls, StoragePolicy},
    receipt::{receipt_path, verify_receipt},
};
use anyhow::{bail, Context, Result};
use serde::Deserialize;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

pub const DEFAULT_CEF_RUNTIME_VERSION: &str = "1.0.0";
pub const DEFAULT_CEF_VERSION: &str = "158.0.7+g8900448+chromium-158.0.8127.108";
pub const DEFAULT_CEF_CHROMIUM_VERSION: &str = "158.0.8127.108";
pub const CEF_PROTOCOL_VERSION: u32 = 1;
pub const DEFAULT_CEF_REPOSITORY: &str = "MotionHarness/motionharness";
pub const DEFAULT_CDN_BASE_URL: &str = "https://downloads.motionharness.top/motionharness/browser/cef";
pub const CEF_MANIFEST_FILENAME: &str = "manifest.json";

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CefManifest {
    format: String,
    format_version: u32,
    version: String,
    platform: String,
    cef_version: String,
    chromium_version: String,
    protocol_version: u32,
    worker: String,
    worker_sha256: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolvedCefRuntime {
    pub root: PathBuf,
    pub worker: PathBuf,
    pub version: String,
    pub cef_version: String,
    pub chromium_version: String,
    pub source: &'static str,
}

#[derive(Clone, Debug)]
pub struct CefOptions {
    pub policy: StoragePolicy,
    pub version: String,
    pub repository: String,
    pub allow_download: bool,
    pub deadline: Option<Instant>,
}

impl CefOptions {
    pub fn for_policy(policy: StoragePolicy, allow_download: bool) -> Self {
        Self {
            policy,
            version: DEFAULT_CEF_RUNTIME_VERSION.to_owned(),
            repository: DEFAULT_CEF_REPOSITORY.to_owned(),
            allow_download,
            deadline: Some(Instant::now() + Duration::from_secs(360)),
        }
    }
}

pub fn current_platform() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some("darwin-arm64"),
        ("macos", "x86_64") => Some("darwin-x64"),
        ("windows", "x86_64") => Some("win32-x64"),
        ("linux", "x86_64") => Some("linux-x64"),
        ("linux", "aarch64") => Some("linux-arm64"),
        _ => None,
    }
}

pub fn default_worker_relative(platform: &str) -> &'static str {
    if platform.starts_with("darwin-") {
        "MotionHarness CEF.app/Contents/MacOS/MotionHarness CEF"
    } else if platform.starts_with("win32-") {
        "mh-cef-worker.exe"
    } else {
        "mh-cef-worker"
    }
}

pub fn entry_name(version: &str, platform: &str) -> String {
    format!("cef-{version}-{platform}")
}

pub fn archive_filename(version: &str, platform: &str) -> String {
    let ext = if platform.starts_with("win32-") {
        "zip"
    } else {
        "tar.gz"
    };
    format!("motionharness-cef-{version}-{platform}.{ext}")
}

pub fn display_version(cef_version: &str, chromium_version: &str) -> String {
    if cef_version.contains(chromium_version) {
        format!("CEF {cef_version}")
    } else {
        format!("CEF {cef_version} (Chromium {chromium_version})")
    }
}

fn join_portable(root: &Path, relative: &str) -> PathBuf {
    relative
        .split('/')
        .fold(root.to_path_buf(), |acc, part| acc.join(part))
}

fn read_manifest(dir: &Path) -> Result<CefManifest> {
    let path = dir.join(CEF_MANIFEST_FILENAME);
    let bytes = fs::read(&path)
        .with_context(|| format!("Missing CEF runtime manifest at {}", path.display()))?;
    serde_json::from_slice(&bytes)
        .with_context(|| format!("Invalid CEF runtime manifest at {}", path.display()))
}

fn has_runtime_files(dir: &Path) -> bool {
    let Ok(manifest) = read_manifest(dir) else {
        return false;
    };
    let Ok(relative) = validate_archive_relative(&manifest.worker) else {
        return false;
    };
    is_usable_executable(&join_portable(dir, &relative))
}

fn verify_manifest_and_worker(
    dir: &Path,
    expected_platform: Option<&str>,
    verify_worker_hash: bool,
) -> Result<(CefManifest, PathBuf)> {
    let manifest = read_manifest(dir)?;
    if manifest.format != "mh-cef-runtime" || manifest.format_version != 1 {
        bail!(
            "Unsupported CEF runtime manifest format {} v{} at {}",
            manifest.format,
            manifest.format_version,
            dir.display()
        );
    }
    if let Some(platform) = expected_platform {
        if manifest.platform != platform {
            bail!(
                "CEF runtime platform mismatch at {}: expected {platform}, found {}",
                dir.display(),
                manifest.platform
            );
        }
    }
    if manifest.protocol_version != CEF_PROTOCOL_VERSION {
        bail!(
            "CEF runtime protocol mismatch at {}: expected v{CEF_PROTOCOL_VERSION}, found v{}",
            dir.display(),
            manifest.protocol_version
        );
    }
    let relative = validate_archive_relative(&manifest.worker)?;
    let worker = join_portable(dir, &relative);
    if !is_usable_executable(&worker) {
        bail!(
            "CEF worker executable is missing or not executable at {}",
            worker.display()
        );
    }
    if verify_worker_hash {
        let actual = sha256_file(&worker)?;
        if !actual.eq_ignore_ascii_case(&manifest.worker_sha256) {
            bail!(
                "CEF worker SHA-256 mismatch at {}: expected {}, found {actual}",
                worker.display(),
                manifest.worker_sha256
            );
        }
    }
    Ok((manifest, worker))
}

pub fn resolve_directory(
    dir: &Path,
    expected_platform: Option<&str>,
    source: &'static str,
    verify_worker_hash: bool,
) -> Result<ResolvedCefRuntime> {
    let (manifest, worker) =
        verify_manifest_and_worker(dir, expected_platform, verify_worker_hash)?;
    Ok(ResolvedCefRuntime {
        root: dir.to_path_buf(),
        worker,
        version: manifest.version,
        cef_version: manifest.cef_version,
        chromium_version: manifest.chromium_version,
        source,
    })
}

pub fn build_spec(platform: &str, version: &str, base_urls: &[String]) -> AssetSpec {
    let is_zip = platform.starts_with("win32-");
    let stem = format!("motionharness-cef-{version}-{platform}");
    let filename = archive_filename(version, platform);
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
        category: "browser".to_owned(),
        entry_name: entry_name(version, platform),
        sources,
        format: if is_zip {
            ArchiveFormat::Zip
        } else {
            ArchiveFormat::TarGz
        },
        strip_prefix: format!("{stem}/"),
        expected_size: None,
        max_bytes: 512 * 1024 * 1024,
        timeout: Duration::from_secs(360),
        allowed_files: None,
        expected_file_sha256s: None,
        user_agent: "MotionHarness/0.1".to_owned(),
    }
}

fn is_executable_entry(relative: &str, mode: Option<u32>, worker_relative: &str) -> bool {
    relative == worker_relative
        || relative.contains("/Contents/MacOS/")
        || relative.ends_with("/Chromium Embedded Framework")
        || relative.ends_with(".dylib")
        || relative.ends_with(".so")
        || relative.contains(".so.")
        || mode.is_some_and(|m| m & 0o111 != 0)
}

pub fn find_bundled_runtime(
    bundled_roots: &[PathBuf],
    version: &str,
    platform: &str,
) -> Option<ResolvedCefRuntime> {
    let entry = entry_name(version, platform);
    for bundled_root in bundled_roots {
        for candidate in [
            bundled_root.join("browser").join(&entry),
            bundled_root.join("browser").join("cef"),
        ] {
            if let Ok(resolved) = resolve_directory(&candidate, Some(platform), "bundled", false) {
                return Some(resolved);
            }
        }
    }
    None
}

pub fn resolve_from_env() -> Result<Option<ResolvedCefRuntime>> {
    let Some(value) = std::env::var_os("MH_CEF_RUNTIME_DIR") else {
        return Ok(None);
    };
    if value.is_empty() {
        bail!("MH_CEF_RUNTIME_DIR must not be empty");
    }
    let dir = PathBuf::from(value);
    resolve_directory(&dir, current_platform(), "MH_CEF_RUNTIME_DIR", true)
        .with_context(|| format!("Invalid MH_CEF_RUNTIME_DIR: {}", dir.display()))
        .map(Some)
}

pub fn resolve_cached(cache_base: &Path) -> Option<ResolvedCefRuntime> {
    let platform = current_platform()?;
    resolve_cached_for(cache_base, DEFAULT_CEF_RUNTIME_VERSION, platform)
}

pub fn resolve_cached_for(
    cache_base: &Path,
    version: &str,
    platform: &str,
) -> Option<ResolvedCefRuntime> {
    let entry = entry_name(version, platform);
    let dir = cache_base.join("browser").join(&entry);
    let resolved = resolve_directory(&dir, Some(platform), "managed", false).ok()?;
    if receipt_path(&dir).is_file() {
        let cancel = AtomicBool::new(false);
        verify_receipt(&dir, &entry, None, false, &cancel).ok()?;
    }
    Some(resolved)
}

pub fn resolve_with_platform(
    options: &CefOptions,
    platform: &str,
    cancel: &AtomicBool,
    check_cancel: &impl Fn() -> Result<()>,
    on_status: &mut dyn FnMut(AssetStatus),
) -> Result<ResolvedCefRuntime, AssetError> {
    if let Some(bundled) =
        find_bundled_runtime(&options.policy.bundled_roots, &options.version, platform)
    {
        return Ok(bundled);
    }
    let allow_download = options.allow_download && auto_download_enabled("MH_CEF_AUTO_DOWNLOAD");
    let cdn_url = format!("{DEFAULT_CDN_BASE_URL}/v{}", options.version);
    let upstream_url = format!(
        "https://github.com/{}/releases/download/cef-v{}",
        options.repository, options.version
    );
    let base_urls = download_base_urls("MH_CEF_DOWNLOAD_BASE_URL", &[&cdn_url, &upstream_url]);
    let spec = build_spec(platform, &options.version, &base_urls);
    let worker_relative = default_worker_relative(platform);
    let dir = provision_asset(
        &options.policy,
        &spec,
        allow_download,
        options.deadline,
        cancel,
        has_runtime_files,
        |d| verify_manifest_and_worker(d, Some(platform), true).map(|_| ()),
        |d| verify_manifest_and_worker(d, Some(platform), true).map(|_| ()),
        |relative, mode| is_executable_entry(relative, mode, worker_relative),
        check_cancel,
        on_status,
    )?;
    resolve_directory(&dir, Some(platform), "managed", false).map_err(AssetError::Other)
}

pub fn resolve_with_options(
    options: &CefOptions,
    cancel: &AtomicBool,
    on_status: &mut dyn FnMut(AssetStatus),
) -> Result<Option<ResolvedCefRuntime>, AssetError> {
    let Some(platform) = current_platform() else {
        return Ok(None);
    };
    match resolve_with_platform(options, platform, cancel, &|| Ok(()), on_status) {
        Ok(resolved) => Ok(Some(resolved)),
        Err(AssetError::Disabled(_)) => Ok(None),
        Err(err) => Err(err),
    }
}

pub fn resolve(
    cache_base_override: Option<&Path>,
    allow_download: bool,
) -> Result<Option<ResolvedCefRuntime>> {
    let Some(_) = current_platform() else {
        return Ok(None);
    };
    let cache_base = match cache_base_override {
        Some(path) => path.to_path_buf(),
        None => default_cache_base()?,
    };
    let options = CefOptions::for_policy(StoragePolicy::strict_cache(cache_base), allow_download);
    let cancel = AtomicBool::new(false);
    resolve_with_options(&options, &cancel, &mut |_| {}).map_err(|err| anyhow::anyhow!("{err}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::archive::sha256_bytes;
    use flate2::{write::GzEncoder, Compression};
    use serde_json::json;
    use std::{
        io::{BufRead, BufReader, Write},
        net::TcpListener,
    };

    fn build_cef_archive(
        platform: &str,
        version: &str,
        protocol_version: u32,
    ) -> Result<(Vec<u8>, String, String)> {
        let worker_name = if cfg!(windows) {
            "mh-cef-worker.exe"
        } else {
            "mh-cef-worker"
        };
        let worker_bytes = b"#!/bin/sh\necho cef-worker\n";
        let manifest = serde_json::to_vec(&json!({
            "format": "mh-cef-runtime",
            "formatVersion": 1,
            "version": version,
            "platform": platform,
            "cefVersion": DEFAULT_CEF_VERSION,
            "chromiumVersion": DEFAULT_CEF_CHROMIUM_VERSION,
            "protocolVersion": protocol_version,
            "worker": worker_name,
            "workerSha256": sha256_bytes(worker_bytes),
        }))?;
        let stem = format!("motionharness-cef-{version}-{platform}");
        let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
        for (rel, mode, body) in [
            (format!("{stem}/{worker_name}"), 0o755, worker_bytes.as_slice()),
            (format!("{stem}/manifest.json"), 0o644, manifest.as_slice()),
            (format!("{stem}/icudtl.dat"), 0o644, b"icu".as_slice()),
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

    fn serve_files(files: Vec<(String, Vec<u8>)>, max_requests: usize) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for _ in 0..max_requests {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request_line = String::new();
                if reader.read_line(&mut request_line).unwrap_or(0) == 0 {
                    continue;
                }
                let path = request_line.split_whitespace().nth(1).unwrap_or("/");
                if let Some((_, body)) = files.iter().find(|(name, _)| name == path) {
                    let header = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = stream.write_all(header.as_bytes());
                    let _ = stream.write_all(body);
                } else {
                    let _ = stream.write_all(
                        b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    );
                }
            }
        });
        format!("http://{addr}")
    }

    #[test]
    fn downloads_verifies_and_reuses_cef_runtime_with_seed_and_healing() -> Result<()> {
        let platform = "linux-x64";
        let version = DEFAULT_CEF_RUNTIME_VERSION;
        let (archive, filename, sums) = build_cef_archive(platform, version, CEF_PROTOCOL_VERSION)?;
        let base_url = serve_files(
            vec![
                (format!("/{filename}"), archive),
                ("/SHA256SUMS.txt".to_owned(), sums.into_bytes()),
            ],
            4,
        );
        let cli_cache = tempfile::tempdir()?;
        let app_root = tempfile::tempdir()?;
        let cancel = AtomicBool::new(false);
        let spec = build_spec(platform, version, &[base_url]);
        let cli_policy = StoragePolicy::strict_cache(cli_cache.path().to_path_buf());
        let cli_dir = provision_asset(
            &cli_policy,
            &spec,
            true,
            Some(Instant::now() + Duration::from_secs(30)),
            &cancel,
            has_runtime_files,
            |d| verify_manifest_and_worker(d, Some(platform), true).map(|_| ()),
            |d| verify_manifest_and_worker(d, Some(platform), true).map(|_| ()),
            |rel, mode| is_executable_entry(rel, mode, default_worker_relative(platform)),
            || Ok(()),
            &mut |_| {},
        )?;
        let cached = resolve_cached_for(cli_cache.path(), version, platform).unwrap();
        assert_eq!(cached.root, cli_dir);
        assert_eq!(cached.cef_version, DEFAULT_CEF_VERSION);

        let app_policy = StoragePolicy::app_managed(
            app_root.path().to_path_buf(),
            vec![cli_cache.path().to_path_buf()],
            Vec::new(),
        );
        let offline_spec = build_spec(platform, version, &["http://127.0.0.1:1".to_owned()]);
        let app_dir = provision_asset(
            &app_policy,
            &offline_spec,
            false,
            Some(Instant::now() + Duration::from_secs(30)),
            &cancel,
            has_runtime_files,
            |d| verify_manifest_and_worker(d, Some(platform), true).map(|_| ()),
            |d| verify_manifest_and_worker(d, Some(platform), true).map(|_| ()),
            |rel, mode| is_executable_entry(rel, mode, default_worker_relative(platform)),
            || Ok(()),
            &mut |_| {},
        )?;
        assert_ne!(cli_dir, app_dir);

        let worker_name = if cfg!(windows) {
            "mh-cef-worker.exe"
        } else {
            "mh-cef-worker"
        };
        fs::write(app_dir.join(worker_name), b"tampered")?;
        let healed = provision_asset(
            &app_policy,
            &spec,
            true,
            Some(Instant::now() + Duration::from_secs(30)),
            &cancel,
            has_runtime_files,
            |d| verify_manifest_and_worker(d, Some(platform), true).map(|_| ()),
            |d| verify_manifest_and_worker(d, Some(platform), true).map(|_| ()),
            |rel, mode| is_executable_entry(rel, mode, default_worker_relative(platform)),
            || Ok(()),
            &mut |_| {},
        )?;
        assert_eq!(healed, app_dir);
        assert!(verify_manifest_and_worker(&healed, Some(platform), true).is_ok());
        Ok(())
    }

    #[test]
    fn rejects_protocol_mismatch_and_bad_checksum() -> Result<()> {
        let platform = "linux-x64";
        let version = DEFAULT_CEF_RUNTIME_VERSION;
        let (bad_proto, filename, sums) =
            build_cef_archive(platform, version, CEF_PROTOCOL_VERSION + 1)?;
        let proto_url = serve_files(
            vec![
                (format!("/{filename}"), bad_proto.clone()),
                ("/SHA256SUMS.txt".to_owned(), sums.into_bytes()),
            ],
            2,
        );
        let cache = tempfile::tempdir()?;
        let cancel = AtomicBool::new(false);
        let policy = StoragePolicy::strict_cache(cache.path().to_path_buf());
        let proto_spec = build_spec(platform, version, &[proto_url]);
        let err = provision_asset(
            &policy,
            &proto_spec,
            true,
            Some(Instant::now() + Duration::from_secs(30)),
            &cancel,
            has_runtime_files,
            |d| verify_manifest_and_worker(d, Some(platform), true).map(|_| ()),
            |d| verify_manifest_and_worker(d, Some(platform), true).map(|_| ()),
            |rel, mode| is_executable_entry(rel, mode, default_worker_relative(platform)),
            || Ok(()),
            &mut |_| {},
        )
        .unwrap_err();
        assert!(err.to_string().contains("protocol mismatch"), "{err}");

        let bad_sum_url = serve_files(
            vec![
                (format!("/{filename}"), bad_proto),
                (
                    "/SHA256SUMS.txt".to_owned(),
                    format!("{}  {filename}\n", "0".repeat(64)).into_bytes(),
                ),
            ],
            2,
        );
        let bad_sum_spec = build_spec(platform, version, &[bad_sum_url]);
        let err = provision_asset(
            &policy,
            &bad_sum_spec,
            true,
            Some(Instant::now() + Duration::from_secs(30)),
            &cancel,
            has_runtime_files,
            |d| verify_manifest_and_worker(d, Some(platform), true).map(|_| ()),
            |d| verify_manifest_and_worker(d, Some(platform), true).map(|_| ()),
            |rel, mode| is_executable_entry(rel, mode, default_worker_relative(platform)),
            || Ok(()),
            &mut |_| {},
        )
        .unwrap_err();
        assert!(err.to_string().contains("digest mismatch"), "{err}");
        Ok(())
    }

    #[test]
    fn disabled_download_returns_disabled_error() {
        let cache = tempfile::tempdir().unwrap();
        let policy = StoragePolicy::strict_cache(cache.path().to_path_buf());
        let spec = build_spec("linux-x64", DEFAULT_CEF_RUNTIME_VERSION, &["http://127.0.0.1:1".to_owned()]);
        let err = provision_asset(
            &policy,
            &spec,
            false,
            Some(Instant::now() + Duration::from_secs(10)),
            &AtomicBool::new(false),
            has_runtime_files,
            |_| Ok(()),
            |_| Ok(()),
            |_, _| false,
            || Ok(()),
            &mut |_| {},
        )
        .unwrap_err();
        assert!(matches!(err, AssetError::Disabled(_)));
    }
}
