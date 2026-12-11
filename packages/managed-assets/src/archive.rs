use crate::engine::AssetError;
use anyhow::{bail, Context, Result};
use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Cursor, Read, Write},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};

const IO_CHUNK_BYTES: usize = 64 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArchiveFormat {
    TarGz,
    Zip,
}

impl ArchiveFormat {
    pub fn extension(self) -> &'static str {
        match self {
            Self::TarGz => "tar.gz",
            Self::Zip => "zip",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Checksum {
    Sha256(String),
    ChecksumsFile { url: String, filename: String },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExtractedFile {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

pub fn sha256_bytes(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub fn sha256_file(path: &Path) -> Result<String> {
    let mut file = File::open(path)?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; IO_CHUNK_BYTES];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(hex::encode(hash.finalize()))
}

pub fn sha256_file_cancellable(path: &Path, cancel: &AtomicBool) -> Result<String, AssetError> {
    let mut file = File::open(path)?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0u8; IO_CHUNK_BYTES];
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(AssetError::Cancelled);
        }
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(hex::encode(hash.finalize()))
}

pub fn parse_checksums(text: &str, filename: &str) -> Option<String> {
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some((digest, name)) = trimmed.split_once("  ") {
            if name == filename
                && digest.len() == 64
                && digest
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            {
                return Some(digest.to_owned());
            }
        }
    }
    None
}

pub fn validate_archive_relative(path: &str) -> Result<String> {
    let normalized = path.trim_start_matches("./");
    if normalized.is_empty()
        || normalized.starts_with('/')
        || normalized.contains(['\\', '\0', ':'])
        || normalized
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        bail!("Unsafe archive path: {path}");
    }
    Ok(normalized.to_owned())
}

pub fn strip_top_directory(path: &str, expected_prefix: &str) -> Result<Option<String>> {
    let normalized = validate_archive_relative(path)?;
    if !expected_prefix.is_empty() {
        if let Some(rest) = normalized.strip_prefix(expected_prefix) {
            if rest.is_empty() {
                return Ok(None);
            }
            return Ok(Some(validate_archive_relative(rest)?));
        }
    }
    Ok(Some(normalized))
}

fn check_allowed(relative: &str, allowed_files: Option<&[String]>) -> Result<()> {
    if let Some(allowed) = allowed_files {
        if !allowed.iter().any(|name| name == relative) {
            bail!("Unexpected file in archive: {relative}");
        }
    }
    Ok(())
}

fn check_expected_file_sha256(
    relative: &str,
    actual_sha256: &str,
    expected_file_sha256s: Option<&[(String, String)]>,
) -> Result<()> {
    if let Some(expected_map) = expected_file_sha256s {
        if let Some((_, expected_hash)) = expected_map.iter().find(|(name, _)| name == relative) {
            if !actual_sha256.eq_ignore_ascii_case(expected_hash) {
                bail!("Archive entry {relative} SHA-256 verification failed");
            }
        }
    }
    Ok(())
}

fn copy_and_hash(
    reader: &mut impl Read,
    writer: &mut File,
    cancel: &AtomicBool,
    buffer: &mut [u8],
) -> Result<(u64, String), AssetError> {
    let mut hasher = Sha256::new();
    let mut written = 0u64;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(AssetError::Cancelled);
        }
        let count = reader.read(buffer)?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
        writer.write_all(&buffer[..count])?;
        written = written.saturating_add(count as u64);
    }
    writer.flush()?;
    let _ = writer.sync_data();
    Ok((written, hex::encode(hasher.finalize())))
}

#[allow(clippy::too_many_arguments)]
pub fn extract_archive_file(
    archive_path: &Path,
    format: ArchiveFormat,
    destination: &Path,
    strip_prefix: &str,
    allowed_files: Option<&[String]>,
    expected_file_sha256s: Option<&[(String, String)]>,
    executable_matcher: impl Fn(&str, Option<u32>) -> bool,
    cancel: &AtomicBool,
) -> Result<Vec<ExtractedFile>, AssetError> {
    let mut extracted = Vec::new();
    let mut buffer = vec![0u8; IO_CHUNK_BYTES];
    match format {
        ArchiveFormat::Zip => {
            let file = File::open(archive_path)?;
            let mut archive = zip::ZipArchive::new(file)
                .context("Invalid ZIP archive")
                .map_err(AssetError::Other)?;
            for index in 0..archive.len() {
                if cancel.load(Ordering::Relaxed) {
                    return Err(AssetError::Cancelled);
                }
                let mut entry = archive
                    .by_index(index)
                    .map_err(|err| AssetError::Other(err.into()))?;
                let name = entry.name().to_owned();
                if entry.is_dir() || name.ends_with('/') {
                    continue;
                }
                if entry.is_symlink() {
                    return Err(AssetError::Other(anyhow::anyhow!(
                        "Unexpected symlink entry in archive: {name}"
                    )));
                }
                let unix_mode = entry.unix_mode();
                let Some(relative) = strip_top_directory(&name, strip_prefix)? else {
                    continue;
                };
                check_allowed(&relative, allowed_files)?;
                let target = destination.join(&relative);
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent)?;
                }
                let mut output = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&target)?;
                let (size, sha256) = copy_and_hash(&mut entry, &mut output, cancel, &mut buffer)?;
                check_expected_file_sha256(&relative, &sha256, expected_file_sha256s)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let mode = if executable_matcher(&relative, unix_mode) {
                        0o755
                    } else {
                        0o644
                    };
                    output.set_permissions(fs::Permissions::from_mode(mode))?;
                }
                #[cfg(not(unix))]
                let _ = (&executable_matcher, unix_mode);
                extracted.push(ExtractedFile {
                    path: relative,
                    size,
                    sha256,
                });
            }
        }
        ArchiveFormat::TarGz => {
            let file = File::open(archive_path)?;
            let mut archive = tar::Archive::new(GzDecoder::new(file));
            for entry in archive.entries()? {
                if cancel.load(Ordering::Relaxed) {
                    return Err(AssetError::Cancelled);
                }
                let mut entry = entry?;
                let entry_type = entry.header().entry_type();
                if entry_type.is_dir() {
                    continue;
                }
                if entry_type.is_hard_link() {
                    let raw_name = std::str::from_utf8(&entry.path_bytes())
                        .map_err(|err| AssetError::Other(err.into()))?
                        .to_owned();
                    let Some(relative) = strip_top_directory(&raw_name, strip_prefix)? else {
                        continue;
                    };
                    check_allowed(&relative, allowed_files)?;
                    let link_bytes = entry
                        .link_name_bytes()
                        .context("Missing target for tar hard link entry")?;
                    let raw_link = std::str::from_utf8(&link_bytes)
                        .map_err(|err| AssetError::Other(err.into()))?
                        .to_owned();
                    let Some(link_relative) = strip_top_directory(&raw_link, strip_prefix)? else {
                        return Err(AssetError::Other(anyhow::anyhow!(
                            "Invalid tar hard link target: {raw_link}"
                        )));
                    };
                    let source = destination.join(&link_relative);
                    let target = destination.join(&relative);
                    if !source.is_file() {
                        return Err(AssetError::Other(anyhow::anyhow!(
                            "Tar hard link target does not exist: {link_relative}"
                        )));
                    }
                    if let Some(parent) = target.parent() {
                        fs::create_dir_all(parent)?;
                    }
                    fs::copy(&source, &target)?;
                    let size = fs::metadata(&target)?.len();
                    let sha256 = sha256_file_cancellable(&target, cancel)?;
                    check_expected_file_sha256(&relative, &sha256, expected_file_sha256s)?;
                    extracted.push(ExtractedFile {
                        path: relative,
                        size,
                        sha256,
                    });
                    continue;
                }
                if !entry_type.is_file() {
                    return Err(AssetError::Other(anyhow::anyhow!(
                        "Unexpected non-regular entry in tar archive"
                    )));
                }
                let unix_mode = entry.header().mode().ok();
                let raw_name = std::str::from_utf8(&entry.path_bytes())
                    .map_err(|err| AssetError::Other(err.into()))?
                    .to_owned();
                let Some(relative) = strip_top_directory(&raw_name, strip_prefix)? else {
                    continue;
                };
                check_allowed(&relative, allowed_files)?;
                let target = destination.join(&relative);
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent)?;
                }
                let mut output = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&target)?;
                let (size, sha256) = copy_and_hash(&mut entry, &mut output, cancel, &mut buffer)?;
                check_expected_file_sha256(&relative, &sha256, expected_file_sha256s)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let mode = if executable_matcher(&relative, unix_mode) {
                        0o755
                    } else {
                        0o644
                    };
                    output.set_permissions(fs::Permissions::from_mode(mode))?;
                }
                #[cfg(not(unix))]
                let _ = (&executable_matcher, unix_mode);
                extracted.push(ExtractedFile {
                    path: relative,
                    size,
                    sha256,
                });
            }
        }
    }
    extracted.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(extracted)
}

pub fn extract_archive(
    archive_bytes: &[u8],
    format: ArchiveFormat,
    destination: &Path,
    strip_prefix: &str,
    executable_matcher: impl Fn(&str, Option<u32>) -> bool,
) -> Result<()> {
    match format {
        ArchiveFormat::Zip => {
            let mut archive =
                zip::ZipArchive::new(Cursor::new(archive_bytes)).context("Invalid ZIP archive")?;
            for index in 0..archive.len() {
                let mut entry = archive.by_index(index)?;
                let name = entry.name().to_owned();
                if entry.is_dir() || name.ends_with('/') {
                    continue;
                }
                if entry.is_symlink() {
                    bail!("Unexpected symlink entry in archive: {name}");
                }
                let unix_mode = entry.unix_mode();
                let Some(relative) = strip_top_directory(&name, strip_prefix)? else {
                    continue;
                };
                let target = destination.join(&relative);
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent)?;
                }
                let mut output = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&target)?;
                std::io::copy(&mut entry, &mut output)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let mode = if executable_matcher(&relative, unix_mode) {
                        0o755
                    } else {
                        0o644
                    };
                    output.set_permissions(fs::Permissions::from_mode(mode))?;
                }
                #[cfg(not(unix))]
                let _ = (&executable_matcher, unix_mode);
            }
        }
        ArchiveFormat::TarGz => {
            let mut archive = tar::Archive::new(GzDecoder::new(archive_bytes));
            for entry in archive.entries()? {
                let mut entry = entry?;
                let entry_type = entry.header().entry_type();
                if entry_type.is_dir() {
                    continue;
                }
                if entry_type.is_hard_link() {
                    let raw_name = std::str::from_utf8(&entry.path_bytes())?.to_owned();
                    let Some(relative) = strip_top_directory(&raw_name, strip_prefix)? else {
                        continue;
                    };
                    let link_bytes = entry
                        .link_name_bytes()
                        .context("Missing target for tar hard link entry")?;
                    let raw_link = std::str::from_utf8(&link_bytes)?.to_owned();
                    let Some(link_relative) = strip_top_directory(&raw_link, strip_prefix)? else {
                        bail!("Invalid tar hard link target: {raw_link}");
                    };
                    let source = destination.join(&link_relative);
                    let target = destination.join(&relative);
                    if !source.is_file() {
                        bail!("Tar hard link target does not exist: {link_relative}");
                    }
                    if let Some(parent) = target.parent() {
                        fs::create_dir_all(parent)?;
                    }
                    fs::copy(&source, &target)?;
                    continue;
                }
                if !entry_type.is_file() {
                    bail!("Unexpected non-regular entry in tar archive");
                }
                let unix_mode = entry.header().mode().ok();
                let raw_name = std::str::from_utf8(&entry.path_bytes())?.to_owned();
                let Some(relative) = strip_top_directory(&raw_name, strip_prefix)? else {
                    continue;
                };
                let target = destination.join(&relative);
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent)?;
                }
                let mut output = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&target)?;
                std::io::copy(&mut entry, &mut output)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let mode = if executable_matcher(&relative, unix_mode) {
                        0o755
                    } else {
                        0o644
                    };
                    output.set_permissions(fs::Permissions::from_mode(mode))?;
                }
                #[cfg(not(unix))]
                let _ = (&executable_matcher, unix_mode);
            }
        }
    }
    Ok(())
}
