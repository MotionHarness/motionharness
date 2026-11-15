//! One local preference, shared by the user's Studio windows and Agent commands.
use crate::{host::files, platform};
use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::fs;

const FILE: &str = "marker-completion.json";

pub fn read() -> Result<bool> {
    let bytes = match fs::read(platform::settings_directory()?.join(FILE)) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    let value: Value = serde_json::from_slice(&bytes).context("Invalid local marker settings")?;
    value["agentDecides"]
        .as_bool()
        .context("Invalid local marker setting")
}

pub fn set(agent_decides: bool) -> Result<()> {
    let directory = platform::settings_directory()?;
    platform::private_directory(&directory)?;
    files::atomic_json(
        &directory.join(FILE),
        &json!({"agentDecides":agent_decides}),
    )
}

pub fn for_edit(route: &str, request: &Value) -> Result<bool> {
    if route == "markers" && request["operation"] == "complete"
        || route == "batch"
            && request["operations"].as_array().is_some_and(|items| {
                items
                    .iter()
                    .any(|item| item["type"] == "markers" && item["operation"] == "complete")
            })
    {
        read()
    } else {
        Ok(false)
    }
}
