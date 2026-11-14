use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    #[serde(default)]
    pub policy_epoch: super::policy::Epoch,
    pub installation_id: String,
    pub environment: Value,
    pub context_id: String,
    pub event: Value,
}

pub fn clear(base: &Path) -> io::Result<()> {
    for name in ["outbox", "operation-scopes", "recent"] {
        clear_directory(&base.join(name))?;
    }
    Ok(())
}

fn clear_directory(directory: &Path) -> io::Result<()> {
    let entries = match fs::read_dir(&directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    for entry in entries {
        let path = entry?.path();
        if matches!(path.extension().and_then(|value| value.to_str()), Some("json" | "tmp" | "stamp")) {
            fs::remove_file(path)?;
        }
    }
    crate::platform::sync_directory(directory).map_err(io::Error::other)
}

pub struct Entry {
    pub path: PathBuf,
    pub size: u64,
    pub modified: SystemTime,
}

pub fn base() -> Option<PathBuf> {
    std::env::var_os("MH_TELEMETRY_DATA_DIR")
        .map(PathBuf::from)
        .or_else(|| crate::platform::user_directory("telemetry", ".mh/telemetry").ok())
}

pub fn entries(base: &Path) -> io::Result<Vec<Entry>> {
    let mut entries = fs::read_dir(base.join("outbox"))?
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension()?.to_str()? != "json" {
                return None;
            }
            let metadata = entry.metadata().ok()?;
            if !metadata.is_file() {
                return None;
            }
            Some(Entry {
                path,
                size: metadata.len(),
                modified: metadata.modified().ok()?,
            })
        })
        .collect::<Vec<_>>();
    entries.sort_by_key(|entry| entry.modified);
    Ok(entries)
}

pub fn trim(base: &Path) -> io::Result<()> {
    let entries = entries(base)?;
    let mut size: u64 = entries.iter().map(|entry| entry.size).sum();
    let mut count = entries.len();
    for entry in entries {
        if size > 10 * 1024 * 1024
            || count > 10_000
            || entry
                .modified
                .elapsed()
                .is_ok_and(|age| age > Duration::from_secs(7 * 86_400))
        {
            if fs::remove_file(entry.path).is_ok() {
                size = size.saturating_sub(entry.size);
                count -= 1;
            }
        }
    }
    Ok(())
}

pub fn read(entry: &Entry) -> Option<Record> {
    let mut bytes = Vec::new();
    fs::File::open(&entry.path)
        .ok()?
        .take(16 * 1024 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > 16 * 1024 {
        return None;
    }
    let record: Record = serde_json::from_slice(&bytes).ok()?;
    if uuid::Uuid::parse_str(&record.installation_id).is_err()
        || record.context_id.len() != 64
        || !record.context_id.bytes().all(|b| b.is_ascii_hexdigit())
        || record.event.get("context_id")?.as_str()? != record.context_id
        || uuid::Uuid::parse_str(record.event.get("event_id")?.as_str()?).is_err()
        || !record.environment.is_object()
        || serde_json::to_vec(&record.event).ok()?.len() > 2048
    {
        return None;
    }
    Some(record)
}

/// Publish complete files only. Both producers and the uploader use this rule.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let temporary = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        #[cfg(windows)]
        crate::platform::windows::replace_file(&temporary, path).map_err(io::Error::other)?;
        #[cfg(unix)]
        fs::rename(&temporary, path)?;
        crate::platform::sync_directory(path.parent().ok_or_else(|| io::Error::other("Missing telemetry directory"))?).map_err(io::Error::other)
    })();
    let _ = fs::remove_file(temporary);
    result
}
