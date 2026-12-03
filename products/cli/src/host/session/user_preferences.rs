//! Studio appearance belongs to the person, not to a project or a browser:
//! one file in the settings directory, shared by every project, Studio Home and
//! the software update page. Project files keep only project policy.
use crate::{host::files, platform};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::path::PathBuf;

pub(crate) const RECORD: &str = "studio-preferences.json";
pub(crate) const FIELDS: [&str; 2] = ["theme", "previewPerformanceNoticeDismissed"];

#[cfg(test)]
thread_local! {
    pub(crate) static TEST_DIRECTORY: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}

fn directory() -> Result<PathBuf> {
    #[cfg(test)]
    if let Some(path) = TEST_DIRECTORY.with(|cell| cell.borrow().clone()) {
        return Ok(path);
    }
    platform::settings_directory()
}

fn normalize(stored: &Value) -> Value {
    json!({
        "theme": stored["theme"].as_str().filter(|value| matches!(*value, "dark" | "light")).unwrap_or("dark"),
        "previewPerformanceNoticeDismissed": stored["previewPerformanceNoticeDismissed"].as_bool().unwrap_or(false),
    })
}

/// Read on every use, so a change made in one tab reaches every project.
pub(crate) fn read() -> Value {
    normalize(&directory().ok().and_then(|path| files::json(&path.join(RECORD)).ok()).unwrap_or(Value::Null))
}

pub(crate) fn touches(input: &Value) -> bool {
    FIELDS.into_iter().any(|key| input.get(key).is_some())
}

pub(crate) fn validate(input: &Value) -> Result<()> {
    if let Some(theme) = input.get("theme") {
        if !matches!(theme.as_str(), Some("dark" | "light")) { bail!("Theme must be dark or light"); }
    }
    if let Some(dismissed) = input.get("previewPerformanceNoticeDismissed") {
        dismissed.as_bool().context("Preview performance notice dismissal must be a boolean")?;
    }
    Ok(())
}

/// Validates first, then writes under the directory lock; returns the full record.
pub(crate) fn update(input: &Value) -> Result<Value> {
    validate(input)?;
    let directory = directory()?;
    files::private_directory(&directory)?;
    let lock = platform::lock_file_in_private_directory(&directory.join("studio-preferences.lock"))?;
    fs2::FileExt::lock_exclusive(&lock)?;
    let mut next = normalize(&files::json(&directory.join(RECORD)).unwrap_or(Value::Null));
    for key in FIELDS {
        if let Some(value) = input.get(key) { next[key] = value.clone(); }
    }
    let mut stored = next.clone();
    stored["version"] = json!(1);
    files::atomic_json(&directory.join(RECORD), &stored)?;
    Ok(next)
}
