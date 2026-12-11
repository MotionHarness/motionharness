use crate::{
    archive::{ArchiveFormat, Checksum},
    engine::{provision_asset, AssetError, AssetSpec, AssetStatus, DownloadSource},
    fs_util::is_usable_executable,
    paths::{
        auto_download_enabled, default_cache_base, download_base_urls, env_override, StoragePolicy,
    },
    receipt::{receipt_path, verify_receipt},
};
use anyhow::{bail, Context, Result};
use std::{
    ffi::OsString,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

pub const PNPM_VERSION: &str = "12.28.0";

const DEFAULT_CDN_BASE_URL: &str =
    "https://downloads.motionharness.top/motionharness/tools/pnpm/v12.28.0";
const UPSTREAM_BASE_URL: &str = "https://github.com/pnpm/pnpm/releases/download/v12.28.0";

#[derive(Clone, Copy, Debug)]
struct PnpmRelease {
    platform: &'static str,
    filename: &'static str,
    format: ArchiveFormat,
    sha256: &'static str,
    binary: &'static str,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolvedPnpm {
    pub path: OsString,
    pub source: &'static str,
}

#[derive(Clone, Debug)]
pub struct PnpmOptions {
    pub policy: StoragePolicy,
    pub allow_download: bool,
    pub allow_path_fallback: bool,
    pub deadline: Option<Instant>,
}

fn current_release() -> Option<PnpmRelease> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some(PnpmRelease {
            platform: "darwin-arm64",
            filename: "pnpm-darwin-arm64.tar.gz",
            format: ArchiveFormat::TarGz,
            sha256: "225ea13d30ad851f9a73ef71afb5b99e23516d6ec53ba53f1766d370ef0f3e1c",
            binary: "pnpm",
        }),
        ("macos", "x86_64") => Some(PnpmRelease {
            platform: "darwin-x64",
            filename: "pnpm-darwin-x64.tar.gz",
            format: ArchiveFormat::TarGz,
            sha256: "6b483fd36d63a64fcf59f33baa51ef780def1b195cc78f34d459328e49984a55",
            binary: "pnpm",
        }),
        ("linux", "aarch64") => Some(PnpmRelease {
            platform: "linux-arm64",
            filename: "pnpm-linux-arm64.tar.gz",
            format: ArchiveFormat::TarGz,
            sha256: "ba1f5acb84b931e38fc5271251f8e0664081e2fa2ca4de36dd64063e155d4491",
            binary: "pnpm",
        }),
        ("linux", "x86_64") => Some(PnpmRelease {
            platform: "linux-x64",
            filename: "pnpm-linux-x64.tar.gz",
            format: ArchiveFormat::TarGz,
            sha256: "1ff4db79e0b3d029189e7c1ae8e23e7de1ea0136f180e7e87fcbb283af1e0ee4",
            binary: "pnpm",
        }),
        ("windows", "aarch64") => Some(PnpmRelease {
            platform: "win32-arm64",
            filename: "pnpm-win32-arm64.zip",
            format: ArchiveFormat::Zip,
            sha256: "635ff5fd5c73fc8a37b351a2f125045821d648556dfbe6c3823148254e2c905f",
            binary: "pnpm.exe",
        }),
        ("windows", "x86_64") => Some(PnpmRelease {
            platform: "win32-x64",
            filename: "pnpm-win32-x64.zip",
            format: ArchiveFormat::Zip,
            sha256: "5082ff8539cf12b5a47e860c70e474659c9947c0ef73a57dcc8f4dd1ea85c61a",
            binary: "pnpm.exe",
        }),
        _ => None,
    }
}

fn verify_directory(dir: &Path, binary: &str) -> Result<()> {
    let exe = dir.join(binary);
    if !is_usable_executable(&exe) {
        bail!(
            "Managed pnpm binary missing or not executable at {}",
            exe.display()
        );
    }
    Ok(())
}

fn verify_legacy_seed(dir: &Path, binary: &str, expected_version: &str) -> Result<()> {
    verify_directory(dir, binary)?;
    let exe = dir.join(binary);
    let output = Command::new(&exe)
        .arg("--version")
        .current_dir(dir)
        .env("npm_config_manage_package_manager_versions", "false")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .with_context(|| format!("Failed to probe seed pnpm version at {}", exe.display()))?;
    if !output.status.success() {
        bail!("Seed pnpm at {} failed --version check", exe.display());
    }
    let version = String::from_utf8_lossy(&output.stdout);
    if version.trim() != expected_version {
        bail!(
            "Seed pnpm version mismatch at {}: expected {expected_version}, found {}",
            exe.display(),
            version.trim()
        );
    }
    Ok(())
}

fn build_spec(release: PnpmRelease, base_urls: &[String]) -> AssetSpec {
    let entry_name = format!("pnpm-{PNPM_VERSION}-{}", release.platform);
    let sources = base_urls
        .iter()
        .map(|base_url| DownloadSource {
            url: format!("{}/{}", base_url.trim_end_matches('/'), release.filename),
            checksum: Checksum::Sha256(release.sha256.to_owned()),
        })
        .collect();
    AssetSpec {
        category: "tools".to_owned(),
        entry_name,
        sources,
        format: release.format,
        strip_prefix: String::new(),
        expected_size: None,
        max_bytes: 128 * 1024 * 1024,
        timeout: Duration::from_secs(180),
        allowed_files: None,
        expected_file_sha256s: None,
        user_agent: "MotionHarness/0.1".to_owned(),
    }
}

fn provision_with_release(
    policy: &StoragePolicy,
    release: PnpmRelease,
    base_urls: &[String],
    allow_download: bool,
    deadline: Option<Instant>,
    cancel: &AtomicBool,
    on_status: &mut dyn FnMut(AssetStatus),
) -> Result<PathBuf, AssetError> {
    let spec = build_spec(release, base_urls);
    let dir = provision_asset(
        policy,
        &spec,
        allow_download,
        deadline,
        cancel,
        |d| is_usable_executable(&d.join(release.binary)),
        |d| verify_directory(d, release.binary),
        |d| verify_legacy_seed(d, release.binary, PNPM_VERSION),
        |relative, mode| relative == release.binary || mode.is_some_and(|m| m & 0o111 != 0),
        || Ok(()),
        on_status,
    )?;
    Ok(dir.join(release.binary))
}

pub fn resolve_cached(cache_base: &Path) -> Option<PathBuf> {
    let release = current_release()?;
    let entry_name = format!("pnpm-{PNPM_VERSION}-{}", release.platform);
    let dir = cache_base.join("tools").join(&entry_name);
    let exe = dir.join(release.binary);
    if !is_usable_executable(&exe) {
        return None;
    }
    if receipt_path(&dir).is_file() {
        let cancel = AtomicBool::new(false);
        verify_receipt(&dir, &entry_name, Some(release.sha256), false, &cancel).ok()?;
    }
    Some(exe)
}

pub fn resolve_with_options(
    options: &PnpmOptions,
    cancel: &AtomicBool,
    on_status: &mut dyn FnMut(AssetStatus),
) -> Result<ResolvedPnpm, AssetError> {
    if let Some(configured) = env_override("MH_PNPM", "pnpm")? {
        return Ok(ResolvedPnpm {
            path: configured,
            source: "MH_PNPM",
        });
    }
    if let Some(release) = current_release() {
        for bundled_root in &options.policy.bundled_roots {
            let candidate = bundled_root.join("tools").join(release.binary);
            if is_usable_executable(&candidate) {
                return Ok(ResolvedPnpm {
                    path: candidate.into_os_string(),
                    source: "bundled",
                });
            }
        }
        let allow_download =
            options.allow_download && auto_download_enabled("MH_PNPM_AUTO_DOWNLOAD");
        let base_urls = download_base_urls(
            "MH_PNPM_DOWNLOAD_BASE_URL",
            &[DEFAULT_CDN_BASE_URL, UPSTREAM_BASE_URL],
        );
        match provision_with_release(
            &options.policy,
            release,
            &base_urls,
            allow_download,
            options.deadline,
            cancel,
            on_status,
        ) {
            Ok(path) => {
                return Ok(ResolvedPnpm {
                    path: path.into_os_string(),
                    source: "managed",
                });
            }
            Err(AssetError::Cancelled) => return Err(AssetError::Cancelled),
            Err(error) if !options.allow_path_fallback => return Err(error),
            Err(_) => {}
        }
    }
    if options.allow_path_fallback {
        return Ok(ResolvedPnpm {
            path: OsString::from("pnpm"),
            source: "PATH",
        });
    }
    Err(AssetError::Other(anyhow::anyhow!(
        "Could not resolve managed pnpm for {}-{}",
        std::env::consts::OS,
        std::env::consts::ARCH
    )))
}

pub fn resolve(cache_base_override: Option<&Path>, allow_download: bool) -> Result<ResolvedPnpm> {
    if let Some(configured) = env_override("MH_PNPM", "pnpm")? {
        return Ok(ResolvedPnpm {
            path: configured,
            source: "MH_PNPM",
        });
    }
    if let Some(release) = current_release() {
        let cache_base = match cache_base_override {
            Some(path) => Ok(path.to_path_buf()),
            None => default_cache_base(),
        };
        if let Ok(cache_base) = cache_base {
            let policy = StoragePolicy::strict_cache(cache_base);
            let options = PnpmOptions {
                policy,
                allow_download,
                allow_path_fallback: true,
                deadline: Some(Instant::now() + Duration::from_secs(240)),
            };
            let cancel = AtomicBool::new(false);
            if let Ok(resolved) = resolve_with_options(&options, &cancel, &mut |_| {}) {
                return Ok(resolved);
            }
            let _ = release;
        }
    }
    Ok(ResolvedPnpm {
        path: OsString::from("pnpm"),
        source: "PATH",
    })
}

pub fn executable(cache_base_override: Option<&Path>) -> Result<OsString> {
    resolve(cache_base_override, true)
        .context("Could not resolve pnpm executable")
        .map(|resolved| resolved.path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::archive::sha256_bytes;
    use flate2::{write::GzEncoder, Compression};
    use std::io::{Read, Write};

    #[test]
    fn provisions_reuses_and_hardlink_seeds_pinned_pnpm() -> Result<()> {
        let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
        let bytes = b"#!/bin/sh\necho 12.28.0\n";
        let mut header = tar::Header::new_ustar();
        header.set_size(bytes.len() as u64);
        header.set_mode(0o755);
        header.set_cksum();
        tar.append_data(&mut header, "pnpm", bytes.as_slice())?;
        let archive = tar.into_inner()?.finish()?;
        let digest = Box::leak(sha256_bytes(&archive).into_boxed_str());

        let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
        let addr = listener.local_addr()?;
        let payload = archive.clone();
        let server = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut req = [0u8; 1024];
                let _ = stream.read(&mut req);
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    payload.len()
                );
                let _ = stream.write_all(header.as_bytes());
                let _ = stream.write_all(&payload);
            }
        });

        let cache = tempfile::tempdir()?;
        let release = PnpmRelease {
            platform: "test-arch",
            filename: "pnpm-test.tar.gz",
            format: ArchiveFormat::TarGz,
            sha256: digest,
            binary: if cfg!(windows) { "pnpm.exe" } else { "pnpm" },
        };
        let base_url = format!("http://{addr}");
        let deadline = Some(Instant::now() + Duration::from_secs(30));
        let cancel = AtomicBool::new(false);
        #[cfg(unix)]
        {
            let sources = vec!["http://127.0.0.1:1".to_owned(), base_url];
            let policy = StoragePolicy::strict_cache(cache.path().to_path_buf());
            let path = provision_with_release(
                &policy,
                release,
                &sources,
                true,
                deadline,
                &cancel,
                &mut |_| {},
            )?;
            let _ = server.join();
            assert!(is_usable_executable(&path));

            let app_root = tempfile::tempdir()?;
            let app_policy = StoragePolicy::app_managed(
                app_root.path().to_path_buf(),
                vec![cache.path().to_path_buf()],
                Vec::new(),
            );
            let seeded = provision_with_release(
                &app_policy,
                release,
                &["http://127.0.0.1:1".to_owned()],
                false,
                deadline,
                &cancel,
                &mut |_| {},
            )?;
            assert!(is_usable_executable(&seeded));
            assert_ne!(path, seeded);

            use std::os::unix::fs::MetadataExt;
            assert_eq!(
                std::fs::metadata(&path)?.ino(),
                std::fs::metadata(&seeded)?.ino()
            );

            std::fs::remove_dir_all(cache.path())?;
            assert!(is_usable_executable(&seeded));
        }
        #[cfg(windows)]
        let _ = (server, cache, release, base_url, deadline, cancel);
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn rejects_legacy_seed_with_wrong_pnpm_version() -> Result<()> {
        let seed_root = tempfile::tempdir()?;
        let legacy_dir = seed_root.path().join("tools").join("pnpm-12.28.0-test-arch");
        std::fs::create_dir_all(&legacy_dir)?;
        let exe = legacy_dir.join("pnpm");
        std::fs::write(&exe, b"#!/bin/sh\necho 10.33.0\n")?;
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755))?;
        assert!(verify_legacy_seed(&legacy_dir, "pnpm", PNPM_VERSION).is_err());

        std::fs::write(&exe, b"#!/bin/sh\necho 12.28.0\n")?;
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755))?;
        verify_legacy_seed(&legacy_dir, "pnpm", PNPM_VERSION)?;
        Ok(())
    }
}
