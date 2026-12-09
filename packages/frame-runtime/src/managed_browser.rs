use anyhow::{bail, Result};
use mh_project_store::managed_tools::{
    auto_download_enabled, default_cache_base, download_base_urls, provision_archive,
    ArchiveFormat, ArchiveSpec, Checksum,
};
use std::{
    path::{Path, PathBuf},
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

fn is_usable_binary(path: &Path) -> bool {
    std::fs::metadata(path).is_ok_and(|metadata| {
        #[cfg(unix)]
        let executable = {
            use std::os::unix::fs::PermissionsExt;
            metadata.permissions().mode() & 0o111 != 0
        };
        #[cfg(windows)]
        let executable = path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"));
        metadata.is_file() && executable
    })
}

fn verify_directory(dir: &Path, binary: &str) -> Result<()> {
    let exe = dir.join(binary);
    if !is_usable_binary(&exe) {
        bail!(
            "Managed Chrome Headless Shell binary missing or not executable at {}",
            exe.display()
        );
    }
    Ok(())
}

fn provision_with_release(
    cache_base: &Path,
    release: HeadlessShellRelease,
    base_url: &str,
    deadline: Instant,
) -> Result<PathBuf> {
    let entry_name = format!(
        "chrome-headless-shell-{HEADLESS_SHELL_VERSION}-{}",
        release.platform
    );
    let strip_prefix = format!("chrome-headless-shell-{}/", release.platform);
    let url = format!(
        "{}/{HEADLESS_SHELL_VERSION}/{}/chrome-headless-shell-{}.zip",
        base_url.trim_end_matches('/'),
        release.platform,
        release.platform
    );
    let spec = ArchiveSpec {
        category: "browser",
        entry_name: &entry_name,
        url: &url,
        format: ArchiveFormat::Zip,
        checksum: Checksum::Sha256(release.sha256),
        strip_prefix: &strip_prefix,
        max_bytes: 512 * 1024 * 1024,
        timeout: Duration::from_secs(300),
    };
    let dir = provision_archive(
        cache_base,
        &spec,
        deadline,
        |d| is_usable_binary(&d.join(release.binary)),
        |d| verify_directory(d, release.binary),
        |relative, mode| {
            relative == release.binary
                || relative.ends_with(".dylib")
                || relative.ends_with(".so")
                || mode.is_some_and(|m| m & 0o111 != 0)
        },
        || Ok(()),
    )?;
    Ok(dir.join(release.binary))
}

fn provision_from_sources(
    cache_base: &Path,
    release: HeadlessShellRelease,
    base_urls: &[String],
    deadline: Instant,
) -> Result<PathBuf> {
    let mut last_error = None;
    for base_url in base_urls {
        match provision_with_release(cache_base, release, base_url, deadline) {
            Ok(path) => return Ok(path),
            Err(error) => last_error = Some(error),
        }
    }
    Err(last_error
        .unwrap_or_else(|| anyhow::anyhow!("No Chrome Headless Shell download sources configured")))
}

pub fn resolve_cached(cache_base: &Path) -> Option<PathBuf> {
    let release = current_release()?;
    let entry_name = format!(
        "chrome-headless-shell-{HEADLESS_SHELL_VERSION}-{}",
        release.platform
    );
    let exe = cache_base
        .join("browser")
        .join(entry_name)
        .join(release.binary);
    is_usable_binary(&exe).then_some(exe)
}

pub fn resolve(cache_base_override: Option<&Path>, allow_download: bool) -> Result<Option<PathBuf>> {
    let Some(release) = current_release() else {
        return Ok(None);
    };
    let cache_base = match cache_base_override {
        Some(path) => path.to_path_buf(),
        None => default_cache_base()?,
    };
    if let Some(cached) = resolve_cached(&cache_base) {
        return Ok(Some(cached));
    }
    if !allow_download || !auto_download_enabled("MH_BROWSER_AUTO_DOWNLOAD") {
        return Ok(None);
    }
    let base_urls = download_base_urls(
        "MH_BROWSER_DOWNLOAD_BASE_URL",
        &[DEFAULT_CDN_BASE_URL, UPSTREAM_BASE_URL],
    );
    let deadline = Instant::now() + Duration::from_secs(360);
    let path = provision_from_sources(&cache_base, release, &base_urls, deadline)?;
    Ok(Some(path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use mh_project_store::managed_tools::sha256_bytes;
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
            writer.write_all(b"#!/bin/sh\necho HeadlessChrome\n")?;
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
        let deadline = Instant::now() + Duration::from_secs(30);
        let path = provision_from_sources(cache.path(), release, &sources, deadline)?;
        let _ = server.join();
        assert!(is_usable_binary(&path));
        assert!(path.parent().unwrap().join("icudtl.dat").is_file());
        let path2 =
            provision_with_release(cache.path(), release, "http://127.0.0.1:1", deadline)?;
        assert_eq!(path, path2);
        Ok(())
    }
}
