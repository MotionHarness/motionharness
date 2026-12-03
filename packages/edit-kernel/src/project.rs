//! Project identity and the small browser-scene contract. No editable layer model.
use crate::{number, safe_integer, string};
use anyhow::{bail, Result};
use serde_json::Value;

pub fn project_type(config: &Value) -> Result<&str> {
    if config["version"] == 2 && (config.get("projectType").is_none() || config["projectType"] == "pro") {
        if config.get("runtimeVersion").is_some_and(|version| *version != 1) { bail!("Unsupported runtimeVersion"); }
        return Ok("pro");
    }
    if config["version"] != 3 { bail!("Unsupported mh.json version"); }
    let kind = config["projectType"].as_str().ok_or_else(||anyhow::anyhow!("projectType must be standard or pro"))?;
    if !matches!(kind, "standard" | "pro") { bail!("Unsupported projectType: {kind}"); }
    if config["runtimeVersion"] != 1 { bail!("Unsupported runtimeVersion"); }
    Ok(kind)
}
/// Written by `mh hub import`; travels with the project so Studio Home can offer
/// newer versions of the template it came from. Nothing at runtime reads it.
pub fn template_origin(value: &Value) -> Result<()> {
    let valid = value.as_object().is_some_and(|origin| {
        origin.keys().all(|key| matches!(key.as_str(), "templateId" | "versionId" | "link" | "sha256"))
            && ["templateId", "versionId", "link"].iter().all(|key| origin.get(*key).and_then(Value::as_str).is_some_and(|text| !text.is_empty()))
            && origin.get("sha256").is_none_or(|hash| hash.as_str().is_some_and(|hash| hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit())))
    });
    if !valid { bail!("template must record templateId, versionId and link"); }
    Ok(())
}
pub fn validate(config: &Value) -> Result<&str> {
    let kind = project_type(config)?;
    if let Some(origin) = config.get("template") { template_origin(origin)?; }
    let entry = string(&config["entry"])?;
    if entry.contains(['\\', '\0', ':']) || entry.trim_start_matches("./").split('/').any(|part| matches!(part, "" | "." | "..")) { bail!("entry must be a project-relative file path"); }
    if kind == "standard" {
        settings(config)?;
        if let Some(audio)=config.get("audio") {
            let mut identities=std::collections::HashSet::new();
            for track in audio.as_array().ok_or_else(||anyhow::anyhow!("audio must be an array"))? {
                if let Some(id)=track.get("referenceId"){if !crate::identity(id)||!identities.insert(string(id)?.to_owned()){bail!("Audio reference identities must be unique");}}
                let src=string(&track["src"])?;
                if src.contains(['\\','\0',':']) || src.trim_start_matches("./").split('/').any(|part|matches!(part,""|"."|"..")){bail!("audio src must be a project-relative file path");}
                for key in ["start","offset","duration","fadeIn","fadeOut","stream"] { if let Some(value)=track.get(key) { if number(value)?<0.0 || key=="stream"&&!safe_integer(value) {bail!("Invalid audio {key}");} } }
                for key in ["volume","pan"] { if let Some(value)=track.get(key) { number(value)?; } }
                if track.get("pan").is_some_and(|v|v.as_f64().is_some_and(|n|n.abs()>1.0)){bail!("Audio pan must be between -1 and 1");}
                for key in ["muted","loop"] { if track.get(key).is_some_and(|value|!value.is_boolean()){bail!("Audio {key} must be a boolean");} }
            }
        }
    }
    Ok(kind)
}
pub fn settings(value: &Value) -> Result<()> {
    for key in ["width", "height", "duration", "fps"] {
        if number(&value[key])? <= 0.0 || matches!(key, "width" | "height") && !safe_integer(&value[key]) { bail!("Invalid Standard {key}"); }
    }
    Ok(())
}
