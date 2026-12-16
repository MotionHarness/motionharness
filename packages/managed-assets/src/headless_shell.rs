use crate::{
    auto_download_enabled, download_base_urls, fs_util::is_usable_executable, provision_asset,
    ArchiveFormat, AssetError, AssetSpec, Checksum, DownloadSource, StoragePolicy,
};
use anyhow::{ensure, Result};
use std::{
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

pub const VERSION: &str = "159.0.8154.59";

fn release() -> Option<(&'static str, &'static str)> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some((
            "mac-arm64",
            "ecc6d4de24a3b0319fd1c6b7c284d05c6798ce4649c4b74a7d657fd6ad1b4c3b",
        )),
        ("macos", "x86_64") => Some((
            "mac-x64",
            "a4d6ed656087e7465f2a72a59878680497b3b1771c38fa10292b576bd0bc6566",
        )),
        ("linux", "x86_64") => Some((
            "linux64",
            "175781202ddace36fc99c5f7ea3d610bb43a6e0bebe318ac61fd4480b0d3f693",
        )),
        ("linux", "aarch64") => Some((
            "linux-arm64",
            "d5ab64c278bdc6902aa45101a5b35901436e6f1334c4792a5272a1f1976f1359",
        )),
        ("windows", "x86_64") => Some((
            "win64",
            "634e2d077112b1e86f8cdea50aaecd6c47e53c247009fe9c200c54aa281f2ea2",
        )),
        _ => None,
    }
}

pub fn resolve(
    cache: &Path,
    download: bool,
    cancelled: impl Fn() -> bool,
) -> Result<Option<PathBuf>> {
    let Some((platform, sha256)) = release() else {
        return Ok(None);
    };
    let binary = if cfg!(windows) {
        "chrome-headless-shell.exe"
    } else {
        "chrome-headless-shell"
    };
    let bases = download_base_urls(
        "MH_BROWSER_DOWNLOAD_BASE_URL",
        &[
            "https://downloads.motionharness.top/motionharness/browser/chrome-headless-shell",
            "https://storage.googleapis.com/chrome-for-testing-public",
        ],
    );
    let spec = AssetSpec {
        category: "browser".into(),
        entry_name: format!("chrome-headless-shell-{VERSION}-{platform}"),
        sources: bases
            .iter()
            .map(|base| DownloadSource {
                url: format!(
                    "{}/{VERSION}/{platform}/chrome-headless-shell-{platform}.zip",
                    base.trim_end_matches('/')
                ),
                checksum: Checksum::Sha256(sha256.into()),
            })
            .collect(),
        format: ArchiveFormat::Zip,
        strip_prefix: format!("chrome-headless-shell-{platform}/"),
        expected_size: None,
        max_bytes: 512 * 1024 * 1024,
        timeout: Duration::from_secs(120),
        allowed_files: None,
        expected_file_sha256s: None,
        user_agent: "MotionHarness/0.1".into(),
    };
    let verify = |dir: &Path| {
        ensure!(
            is_usable_executable(&dir.join(binary)),
            "Missing Chrome Headless Shell executable"
        );
        Ok(())
    };
    let result = provision_asset(
        &StoragePolicy::strict_cache(cache.to_owned()),
        &spec,
        download && auto_download_enabled("MH_BROWSER_AUTO_DOWNLOAD"),
        Some(Instant::now() + Duration::from_secs(180)),
        &AtomicBool::new(false),
        |dir| is_usable_executable(&dir.join(binary)),
        verify,
        verify,
        |path, mode| {
            path == binary
                || path.ends_with(".dylib")
                || path.ends_with(".so")
                || mode.is_some_and(|mode| mode & 0o111 != 0)
        },
        || {
            ensure!(!cancelled(), "Browser launch cancelled");
            Ok(())
        },
        &mut |_| {},
    );
    match result {
        Ok(dir) => Ok(Some(dir.join(binary))),
        Err(AssetError::Disabled(_)) => Ok(None),
        Err(error) => Err(error.into()),
    }
}
