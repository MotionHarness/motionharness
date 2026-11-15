//! First use is a local user preference, independent of projects and browsers.
use crate::{host::files, platform};
use anyhow::Result;
use serde_json::{json, Value};
use std::{fs, io::ErrorKind};

const RECORD: &str = "studio-welcome.json";

pub(crate) fn pending() -> bool {
    platform::settings_directory().is_ok_and(|directory| match fs::read(directory.join(RECORD)) {
        Ok(bytes) => !serde_json::from_slice::<Value>(&bytes)
            .is_ok_and(|value| value["acknowledged"] == true),
        Err(error) => error.kind() == ErrorKind::NotFound,
    })
}

pub(in crate::host) fn acknowledge() -> Result<()> {
    let directory = platform::settings_directory()?;
    files::private_directory(&directory)?;
    files::atomic_json(&directory.join(RECORD), &json!({"acknowledged":true}))
}

pub(crate) fn claim_install_launch() -> Result<bool> {
    let directory = platform::settings_directory()?;
    files::private_directory(&directory)?;
    let lock = platform::lock_file_in_private_directory(&directory.join("studio-install.lock"))?;
    fs2::FileExt::lock_exclusive(&lock)?;
    let attempt = directory.join("studio-install.json");
    if !pending() || attempt.exists() {
        return Ok(false);
    }
    files::atomic_json(&attempt, &json!({"launchAttempted":true}))?;
    Ok(true)
}
