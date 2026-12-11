use crate::{
    archive::{ArchiveFormat, Checksum},
    engine::{provision_asset, AssetError, AssetSpec, AssetStatus, DownloadSource},
    fs_util::is_usable_executable,
    paths::{auto_download_enabled, default_cache_base, download_base_urls, StoragePolicy},
    receipt::{receipt_path, verify_receipt},
};
use anyhow::{bail, Context, Result};
use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

pub const HEADLESS_SHELL_VERSION: &str = "159.0.8154.59";

const DEFAULT_CDN_BASE_URL: &str =
    "https://downloads.motionharness.top/motionharness/browser/chrome-headless-shell";
const UPSTREAM_BASE_URL: &str = "https://storage.googleapis.com/chrome-for-testing-public";

#[derive(Clone, Copy, Debug)]
struct HeadlessShellRelease {
    platform: &'static str,
    sha256: &'static str,
    binary: &'static str,
}

#[derive(Clone, Debug)]
pub struct BrowserOptions {
    pub policy: StoragePolicy,
    pub allow_download: bool,
    pub deadline: Option<Instant>,
}

fn current_release() -> Option<HeadlessShellRelease> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some(HeadlessShellRelease {
            platform: "mac-arm64",
            sha256: "ecc6d4de24a3b0319fd1c6b7c284d05c6798ce4649c4b74a7d657fd6ad1b4c3b",
            binary: "chrome-headless-shell",
        }),
        ("macos", "x86_64") => Some(HeadlessShellRelease {
            platform: "mac-x64",
            sha256: "a4d6ed656087e7465f2a72a59878680497b3b1771c38fa10292b576bd0bc6566",
            binary: "chrome-headless-shell",
        }),
        ("linux", "x86_64") => Some(HeadlessShellRelease {
            platform: "linux64",
            sha256: "175781202ddace36fc99c5f7ea3d610bb43a6e0bebe318ac61fd4480b0d3f693",
            binary: "chrome-headless-shell",
        }),
        ("linux", "aarch64") => Some(HeadlessShellRelease {
            platform: "linux-arm64",
            sha256: "d5ab64c278bdc6902aa45101a5b35901436e6f1334c4792a5272a1f1976f1359",
            binary: "chrome-headless-shell",
        }),
        ("windows", "x86_64") => Some(HeadlessShellRelease {
            platform: "win64",
            sha256: "634e2d077112b1e86f8cdea50aaecd6c47e53c247009fe9c200c54aa281f2ea2",
            binary: "chrome-headless-shell.exe",
        }),
        _ => None,
    }
}

fn verify_directory(dir: &Path, binary: &str) -> Result<()> {
    let exe = dir.join(binary);
    if !is_usable_executable(&exe) {
        bail!(
            "Managed Chrome Headless Shell binary missing or not executable at {}",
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
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .with_context(|| {
            format!(
                "Failed to probe seed Chrome Headless Shell version at {}",
                exe.display()
            )
        })?;
    if !output.status.success() {
        bail!(
            "Seed Chrome Headless Shell at {} failed --version check",
            exe.display()
        );
    }
    let version = String::from_utf8_lossy(&output.stdout);
    if !version.contains(expected_version) {
        bail!(
            "Seed Chrome Headless Shell version mismatch at {}: expected {expected_version}, found {}",
            exe.display(),
            version.trim()
        );
    }
    Ok(())
}

fn build_spec(release: HeadlessShellRelease, base_urls: &[String]) -> AssetSpec {
    let entry_name = format!(
        "chrome-headless-shell-{HEADLESS_SHELL_VERSION}-{}",
        release.platform
    );
    let strip_prefix = format!("chrome-headless-shell-{}/", release.platform);
    let sources = base_urls
        .iter()
        .map(|base_url| DownloadSource {
            url: format!(
                "{}/{HEADLESS_SHELL_VERSION}/{}/chrome-headless-shell-{}.zip",
                base_url.trim_end_matches('/'),
                release.platform,
                release.platform
            ),
            checksum: Checksum::Sha256(release.sha256.to_owned()),
        })
        .collect();
    AssetSpec {
        category: "browser".to_owned(),
        entry_name,
        sources,
        format: ArchiveFormat::Zip,
        strip_prefix,
        expected_size: None,
        max_bytes: 512 * 1024 * 1024,
        timeout: Duration::from_secs(300),
        allowed_files: None,
        expected_file_sha256s: None,
        user_agent: "MotionHarness/0.1".to_owned(),
    }
}

fn provision_with_release(
    policy: &StoragePolicy,
    release: HeadlessShellRelease,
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
        |d| verify_legacy_seed(d, release.binary, HEADLESS_SHELL_VERSION),
        |relative, mode| {
            relative == release.binary
                || relative.ends_with(".dylib")
                || relative.ends_with(".so")
                || mode.is_some_and(|m| m & 0o111 != 0)
        },
        || Ok(()),
        on_status,
    )?;
    Ok(dir.join(release.binary))
}

pub fn resolve_cached(cache_base: &Path) -> Option<PathBuf> {
    let release = current_release()?;
    let entry_name = format!(
        "chrome-headless-shell-{HEADLESS_SHELL_VERSION}-{}",
        release.platform
    );
    let dir = cache_base.join("browser").join(&entry_name);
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
    options: &BrowserOptions,
    cancel: &AtomicBool,
    on_status: &mut dyn FnMut(AssetStatus),
) -> Result<Option<PathBuf>, AssetError> {
    let Some(release) = current_release() else {
        return Ok(None);
    };
    let entry_name = format!(
        "chrome-headless-shell-{HEADLESS_SHELL_VERSION}-{}",
        release.platform
    );
    for bundled_root in &options.policy.bundled_roots {
        for candidate in [
            bundled_root
                .join("browser")
                .join(&entry_name)
                .join(release.binary),
            bundled_root.join("browser").join(release.binary),
        ] {
            if is_usable_executable(&candidate) {
                return Ok(Some(candidate));
            }
        }
    }
    let allow_download =
        options.allow_download && auto_download_enabled("MH_BROWSER_AUTO_DOWNLOAD");
    let base_urls = download_base_urls(
        "MH_BROWSER_DOWNLOAD_BASE_URL",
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
        Ok(path) => Ok(Some(path)),
        Err(AssetError::Disabled(_)) => Ok(None),
        Err(err) => Err(err),
    }
}

pub fn resolve(cache_base_override: Option<&Path>, allow_download: bool) -> Result<Option<PathBuf>> {
    let Some(_) = current_release() else {
        return Ok(None);
    };
    let cache_base = match cache_base_override {
        Some(path) => path.to_path_buf(),
        None => default_cache_base()?,
    };
    let options = BrowserOptions {
        policy: StoragePolicy::strict_cache(cache_base),
        allow_download,
        deadline: Some(Instant::now() + Duration::from_secs(360)),
    };
    let cancel = AtomicBool::new(false);
    resolve_with_options(&options, &cancel, &mut |_| {})
        .map_err(|err| anyhow::anyhow!("{err}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::archive::sha256_bytes;
    use std::io::{Cursor, Read, Write};

    #[test]
    fn provisions_and_reuses_pinned_headless_shell_from_local_server() -> Result<()> {
        let mut zip_buf = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut zip_buf);
            let exec_opts = zip::write::SimpleFileOptions::default().unix_permissions(0o755);
            let binary_name = if cfg!(windows) {
                "chrome-headless-shell.exe"
            } else {
                "chrome-headless-shell"
            };
            writer.start_file(
                format!("chrome-headless-shell-test-arch/{binary_name}"),
                exec_opts,
            )?;
            writer.write_all(b"#!/bin/sh\necho Google Chrome for Testing 159.0.8154.59\n")?;
            let data_opts = zip::write::SimpleFileOptions::default().unix_permissions(0o644);
            writer.start_file("chrome-headless-shell-test-arch/icudtl.dat", data_opts)?;
            writer.write_all(b"icu")?;
            writer.finish()?;
        }
        let archive = zip_buf.into_inner();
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
        let release = HeadlessShellRelease {
            platform: "test-arch",
            sha256: digest,
            binary: if cfg!(windows) {
                "chrome-headless-shell.exe"
            } else {
                "chrome-headless-shell"
            },
        };
        let base_url = format!("http://{addr}");
        let sources = vec!["http://127.0.0.1:1".to_owned(), base_url];
        let deadline = Some(Instant::now() + Duration::from_secs(30));
        let cancel = AtomicBool::new(false);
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
        assert!(path.parent().unwrap().join("icudtl.dat").is_file());

        let path2 = provision_with_release(
            &policy,
            release,
            &["http://127.0.0.1:1".to_owned()],
            false,
            deadline,
            &cancel,
            &mut |_| {},
        )?;
        assert_eq!(path, path2);
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn rejects_legacy_seed_with_wrong_browser_version() -> Result<()> {
        let seed_root = tempfile::tempdir()?;
        let legacy_dir = seed_root
            .path()
            .join("browser")
            .join("chrome-headless-shell-159.0.8154.59-test-arch");
        std::fs::create_dir_all(&legacy_dir)?;
        let exe = legacy_dir.join("chrome-headless-shell");
        std::fs::write(&exe, b"#!/bin/sh\necho Google Chrome for Testing 140.0.0.0\n")?;
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755))?;
        assert!(
            verify_legacy_seed(&legacy_dir, "chrome-headless-shell", HEADLESS_SHELL_VERSION)
                .is_err()
        );

        std::fs::write(
            &exe,
            b"#!/bin/sh\necho Google Chrome for Testing 159.0.8154.59\n",
        )?;
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755))?;
        verify_legacy_seed(&legacy_dir, "chrome-headless-shell", HEADLESS_SHELL_VERSION)?;
        Ok(())
    }
}
