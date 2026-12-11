use anyhow::{bail, Context, Result};
use std::{
    ffi::OsString,
    path::{Path, PathBuf},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CorruptPolicy {
    FailClosed,
    QuarantineAndRedownload,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoragePolicy {
    pub root: PathBuf,
    pub seed_roots: Vec<PathBuf>,
    pub bundled_roots: Vec<PathBuf>,
    pub on_corrupt: CorruptPolicy,
    pub strict_private: bool,
}

impl StoragePolicy {
    pub fn strict_cache(root: PathBuf) -> Self {
        Self {
            root,
            seed_roots: Vec::new(),
            bundled_roots: Vec::new(),
            on_corrupt: CorruptPolicy::FailClosed,
            strict_private: true,
        }
    }

    pub fn app_managed(
        root: PathBuf,
        seed_roots: Vec<PathBuf>,
        bundled_roots: Vec<PathBuf>,
    ) -> Self {
        Self {
            root,
            seed_roots,
            bundled_roots,
            on_corrupt: CorruptPolicy::QuarantineAndRedownload,
            strict_private: false,
        }
    }
}

pub fn default_cache_base() -> Result<PathBuf> {
    if let Some(path) = std::env::var_os("MH_CACHE_DIR") {
        let path = PathBuf::from(path);
        if !path.is_absolute() {
            bail!("MH_CACHE_DIR must be an absolute path");
        }
        return Ok(path);
    }
    #[cfg(windows)]
    {
        let home = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .context("LOCALAPPDATA is unavailable; set MH_CACHE_DIR to an absolute writable directory")?;
        if !home.is_absolute() {
            bail!("LOCALAPPDATA must be absolute; set MH_CACHE_DIR");
        }
        Ok(home.join("mh").join("cache-v2"))
    }
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .context("HOME is unavailable; set MH_CACHE_DIR to an absolute writable directory")?;
        if !home.is_absolute() {
            bail!("HOME must be absolute; set MH_CACHE_DIR");
        }
        Ok(home.join("Library").join("Caches").join("mh"))
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(xdg) = std::env::var_os("XDG_CACHE_HOME") {
            let xdg = PathBuf::from(xdg);
            if xdg.is_absolute() {
                return Ok(xdg.join("mh"));
            }
        }
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .context("HOME is unavailable; set MH_CACHE_DIR to an absolute writable directory")?;
        if !home.is_absolute() {
            bail!("HOME must be absolute; set MH_CACHE_DIR");
        }
        Ok(home.join(".cache").join("mh"))
    }
}

pub fn legacy_mh_cache_seeds() -> Vec<PathBuf> {
    let mut seeds = Vec::new();
    if let Ok(base) = default_cache_base() {
        seeds.push(base);
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        if home.is_absolute() {
            let legacy = home.join("Library").join("Caches").join("mh");
            if !seeds.contains(&legacy) {
                seeds.push(legacy);
            }
        }
    }
    seeds
}

pub fn auto_download_enabled(env_var: &str) -> bool {
    match std::env::var(env_var) {
        Ok(value) => !matches!(
            value.trim().to_ascii_lowercase().as_str(),
            "0" | "false" | "off" | "no"
        ),
        Err(_) => true,
    }
}

pub fn seed_reuse_enabled() -> bool {
    auto_download_enabled("MH_ASSET_SEED_REUSE")
}

pub fn download_base_urls(override_env: &str, defaults: &[&str]) -> Vec<String> {
    if let Ok(url) = std::env::var(override_env) {
        let trimmed = url.trim();
        if !trimmed.is_empty() {
            return vec![trimmed.to_owned()];
        }
    }
    defaults.iter().map(|url| (*url).to_owned()).collect()
}

pub fn env_override(env_var: &str, label: &str) -> Result<Option<OsString>> {
    match std::env::var_os(env_var) {
        Some(value) if value.is_empty() => {
            bail!("The {label} override ({env_var}) must not be empty")
        }
        Some(value) => Ok(Some(value)),
        None => Ok(None),
    }
}

pub fn same_path(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => false,
    }
}
