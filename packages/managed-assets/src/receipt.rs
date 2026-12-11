use crate::{
    archive::{sha256_file_cancellable, validate_archive_relative, ExtractedFile},
    engine::AssetError,
    fs_util,
};
use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use std::{
    ffi::OsStr,
    fs,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};

pub const RECEIPT_FILENAME: &str = ".mh-asset-receipt.json";
const RECEIPT_VERSION: u32 = 1;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiptFile {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetReceipt {
    pub version: u32,
    pub entry_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archive_sha256: Option<String>,
    pub files: Vec<ReceiptFile>,
}

impl AssetReceipt {
    pub fn from_extracted(
        entry_name: impl Into<String>,
        archive_sha256: Option<String>,
        extracted: Vec<ExtractedFile>,
    ) -> Self {
        let mut files: Vec<ReceiptFile> = extracted
            .into_iter()
            .map(|entry| ReceiptFile {
                path: entry.path,
                size: entry.size,
                sha256: entry.sha256,
            })
            .collect();
        files.sort_by(|a, b| a.path.cmp(&b.path));
        Self {
            version: RECEIPT_VERSION,
            entry_name: entry_name.into(),
            archive_sha256,
            files,
        }
    }
}

pub fn receipt_path(dir: &Path) -> std::path::PathBuf {
    dir.join(RECEIPT_FILENAME)
}

pub fn read_receipt(dir: &Path) -> Option<AssetReceipt> {
    let bytes = fs::read(receipt_path(dir)).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub fn write_receipt(dir: &Path, receipt: &AssetReceipt) -> Result<()> {
    let bytes = serde_json::to_vec_pretty(receipt)?;
    fs::write(receipt_path(dir), bytes)?;
    Ok(())
}

pub fn build_receipt_from_dir(
    dir: &Path,
    entry_name: &str,
    archive_sha256: Option<String>,
    cancel: &AtomicBool,
) -> Result<AssetReceipt, AssetError> {
    let mut files = Vec::new();
    collect_receipt_files(dir, dir, cancel, &mut files)?;
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(AssetReceipt {
        version: RECEIPT_VERSION,
        entry_name: entry_name.to_owned(),
        archive_sha256,
        files,
    })
}

fn collect_receipt_files(
    root: &Path,
    current: &Path,
    cancel: &AtomicBool,
    out: &mut Vec<ReceiptFile>,
) -> Result<(), AssetError> {
    for entry in fs::read_dir(current)? {
        if cancel.load(Ordering::Relaxed) {
            return Err(AssetError::Cancelled);
        }
        let entry = entry?;
        let path = entry.path();
        let relative = path
            .strip_prefix(root)
            .map_err(|err| AssetError::Other(err.into()))?;
        if relative.as_os_str() == OsStr::new(RECEIPT_FILENAME) {
            continue;
        }
        let stat = fs::symlink_metadata(&path)?;
        if fs_util::is_link(&stat) {
            return Err(AssetError::Other(anyhow!(
                "Managed asset contains unexpected symlink: {}",
                path.display()
            )));
        }
        if stat.is_dir() {
            collect_receipt_files(root, &path, cancel, out)?;
        } else if stat.is_file() {
            let portable = relative
                .to_str()
                .ok_or_else(|| {
                    AssetError::Other(anyhow!(
                        "Managed asset path is not valid UTF-8: {}",
                        relative.display()
                    ))
                })?
                .replace(std::path::MAIN_SEPARATOR, "/");
            let normalized = validate_archive_relative(&portable)?;
            let sha256 = sha256_file_cancellable(&path, cancel)?;
            out.push(ReceiptFile {
                path: normalized,
                size: stat.len(),
                sha256,
            });
        }
    }
    Ok(())
}

pub fn verify_receipt(
    dir: &Path,
    expected_entry: &str,
    expected_archive_sha256: Option<&str>,
    verify_digests: bool,
    cancel: &AtomicBool,
) -> Result<AssetReceipt, AssetError> {
    let path = receipt_path(dir);
    let bytes = fs::read(&path).map_err(|err| {
        AssetError::Other(anyhow!(
            "Managed asset receipt missing at {}: {err}",
            path.display()
        ))
    })?;
    let receipt: AssetReceipt = serde_json::from_slice(&bytes).map_err(|err| {
        AssetError::Other(anyhow!(
            "Managed asset receipt invalid at {}: {err}",
            path.display()
        ))
    })?;
    if receipt.version != RECEIPT_VERSION {
        return Err(AssetError::Other(anyhow!(
            "Unsupported managed asset receipt version {}",
            receipt.version
        )));
    }
    if receipt.entry_name != expected_entry {
        return Err(AssetError::Other(anyhow!(
            "Managed asset receipt entry mismatch: expected {expected_entry}, found {}",
            receipt.entry_name
        )));
    }
    if let (Some(expected), Some(actual)) = (expected_archive_sha256, receipt.archive_sha256.as_deref()) {
        if !expected.eq_ignore_ascii_case(actual) {
            return Err(AssetError::Other(anyhow!(
                "Managed asset receipt archive digest mismatch for {expected_entry}"
            )));
        }
    }
    if receipt.files.is_empty() {
        return Err(AssetError::Other(anyhow!(
            "Managed asset receipt has no files for {expected_entry}"
        )));
    }
    for file in &receipt.files {
        if cancel.load(Ordering::Relaxed) {
            return Err(AssetError::Cancelled);
        }
        let normalized = validate_archive_relative(&file.path)?;
        let full = dir.join(&normalized);
        let stat = fs::symlink_metadata(&full).map_err(|err| {
            AssetError::Other(anyhow!(
                "Managed asset file missing at {}: {err}",
                full.display()
            ))
        })?;
        if !stat.is_file() || fs_util::is_link(&stat) {
            return Err(AssetError::Other(anyhow!(
                "Managed asset file is invalid at {}",
                full.display()
            )));
        }
        if stat.len() != file.size {
            return Err(AssetError::Other(anyhow!(
                "Managed asset file size mismatch at {}",
                full.display()
            )));
        }
        if verify_digests {
            let actual = sha256_file_cancellable(&full, cancel)?;
            if !actual.eq_ignore_ascii_case(&file.sha256) {
                return Err(AssetError::Other(anyhow!(
                    "Managed asset file digest mismatch at {}",
                    full.display()
                )));
            }
        }
    }
    Ok(receipt)
}
