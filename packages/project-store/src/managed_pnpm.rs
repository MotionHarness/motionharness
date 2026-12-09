use crate::managed_tools::{
    auto_download_enabled, default_cache_base, download_base_urls, env_override, provision_archive,
    ArchiveFormat, ArchiveSpec, Checksum,
};
use anyhow::{bail, Context, Result};
use std::{
    ffi::OsString,
    path::{Path, PathBuf},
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
        bail!("Managed pnpm binary missing or not executable at {}", exe.display());
    }
    Ok(())
}

fn provision_with_release(
    cache_base: &Path,
    release: PnpmRelease,
    base_url: &str,
    deadline: Instant,
) -> Result<PathBuf> {
    let entry_name = format!("pnpm-{PNPM_VERSION}-{}", release.platform);
    let url = format!("{}/{}", base_url.trim_end_matches('/'), release.filename);
    let spec = ArchiveSpec {
        category: "tools",
        entry_name: &entry_name,
        url: &url,
        format: release.format,
        checksum: Checksum::Sha256(release.sha256),
        strip_prefix: "",
        max_bytes: 128 * 1024 * 1024,
        timeout: Duration::from_secs(180),
    };
    let dir = provision_archive(
        cache_base,
        &spec,
        deadline,
        |d| is_usable_binary(&d.join(release.binary)),
        |d| verify_directory(d, release.binary),
        |relative, mode| relative == release.binary || mode.is_some_and(|m| m & 0o111 != 0),
        || Ok(()),
    )?;
    Ok(dir.join(release.binary))
}

fn provision_from_sources(
    cache_base: &Path,
    release: PnpmRelease,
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
    Err(last_error.unwrap_or_else(|| anyhow::anyhow!("No pnpm download sources configured")))
}

pub fn resolve_cached(cache_base: &Path) -> Option<PathBuf> {
    let release = current_release()?;
    let entry_name = format!("pnpm-{PNPM_VERSION}-{}", release.platform);
    let exe = cache_base.join("tools").join(entry_name).join(release.binary);
    is_usable_binary(&exe).then_some(exe)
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
            if let Some(cached) = resolve_cached(&cache_base) {
                return Ok(ResolvedPnpm {
                    path: cached.into_os_string(),
                    source: "managed",
                });
            }
            if allow_download && auto_download_enabled("MH_PNPM_AUTO_DOWNLOAD") {
                let base_urls = download_base_urls(
                    "MH_PNPM_DOWNLOAD_BASE_URL",
                    &[DEFAULT_CDN_BASE_URL, UPSTREAM_BASE_URL],
                );
                let deadline = Instant::now() + Duration::from_secs(240);
                if let Ok(path) = provision_from_sources(&cache_base, release, &base_urls, deadline)
                {
                    return Ok(ResolvedPnpm {
                        path: path.into_os_string(),
                        source: "managed",
                    });
                }
            }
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
    use crate::managed_tools::sha256_bytes;
    use flate2::{write::GzEncoder, Compression};
    use std::io::{Read, Write};

    #[test]
    fn provisions_and_reuses_pinned_pnpm_from_local_server() -> Result<()> {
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
        let deadline = Instant::now() + Duration::from_secs(30);
        #[cfg(unix)]
        {
            let sources = vec!["http://127.0.0.1:1".to_owned(), base_url];
            let path = provision_from_sources(cache.path(), release, &sources, deadline)?;
            let _ = server.join();
            assert!(is_usable_binary(&path));
            let path2 =
                provision_with_release(cache.path(), release, "http://127.0.0.1:1", deadline)?;
            assert_eq!(path, path2);
        }
        #[cfg(windows)]
        let _ = (server, cache, release, base_url, deadline);
        Ok(())
    }
}
