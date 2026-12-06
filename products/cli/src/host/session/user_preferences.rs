//! Studio appearance belongs to the person, not to a project or a browser:
//! one file in the settings directory, shared by every project, Studio Home and
//! the software update page. Language and keyboard shortcuts follow the
//! person in the same file; an unset language means the browser's language.
use crate::{host::files, platform};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::path::PathBuf;

pub(crate) const RECORD: &str = "studio-preferences.json";
pub(crate) const FIELDS: [&str; 4] = ["theme", "previewPerformanceNoticeDismissed", "locale", "shortcuts"];
const MAX_SHORTCUTS: usize = 64;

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
        "locale": stored["locale"].as_str().filter(|value| matches!(*value, "zh-CN" | "en")),
        "shortcuts": if valid_shortcuts(&stored["shortcuts"]) { stored["shortcuts"].clone() } else { json!({}) },
    })
}

/// Action ids map to one chord each. Studio checks conflicts and reserved keys;
/// the host only keeps the record small and well formed.
fn valid_shortcuts(value: &Value) -> bool {
    let Some(map) = value.as_object() else { return false };
    let short = |text: &str| !text.is_empty() && text.len() <= 48 && text.bytes().all(|byte| byte.is_ascii_graphic());
    map.len() <= MAX_SHORTCUTS && map.iter().all(|(id, chord)| short(id) && chord.as_str().is_some_and(short))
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
    if let Some(locale) = input.get("locale") {
        if !(locale.is_null() || matches!(locale.as_str(), Some("zh-CN" | "en"))) { bail!("Language must be zh-CN, en or null"); }
    }
    if let Some(shortcuts) = input.get("shortcuts") {
        if !valid_shortcuts(shortcuts) { bail!("Keyboard shortcuts must map at most 64 action IDs to key chords"); }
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
