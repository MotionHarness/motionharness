pub use mh_project_store::files::{
    atomic_json, atomic_write, atomic_write_in, display_path, hash, hash_reader, json, lock_file,
    private_directory, HashingReader, ProjectWriter,
};
#[cfg(feature = "auth")]
pub use mh_project_store::files::ContentStamp;

use anyhow::Result;
use std::{fs, path::Path};

pub fn cleanup_previous_scratch(root: &Path) -> Result<()> {
    let Ok(previous) = json(&root.join(".mh/session.json")) else {
        return Ok(());
    };
    let Some(path) = previous["scratch"].as_str().map(std::path::PathBuf::from) else {
        return Ok(());
    };
    let Some(pid) = previous["pid"]
        .as_i64()
        .filter(|pid| *pid > 0 && *pid <= i32::MAX as i64)
    else {
        return Ok(());
    };
    if !path.is_absolute()
        || !path
            .file_name()
            .and_then(|name| name.to_str())
            .and_then(|name| name.strip_prefix("mh-composition-"))
            .is_some_and(|suffix| {
                suffix.len() == 6 && suffix.bytes().all(|byte| byte.is_ascii_alphanumeric())
            })
    {
        return Ok(());
    }
    let temporary = fs::canonicalize(std::env::temp_dir())?;
    if path
        .parent()
        .and_then(|parent| fs::canonicalize(parent).ok())
        .as_ref()
        != Some(&temporary)
    {
        return Ok(());
    }
    let Ok(metadata) = fs::symlink_metadata(&path) else {
        return Ok(());
    };
    if !metadata.is_dir() || crate::platform::is_link(&metadata) {
        return Ok(());
    }
    if crate::platform::process_alive(pid as u32) {
        return Ok(());
    }
    let Ok(owner) = json(&path.join("owner.json")) else {
        return Ok(());
    };
    let Some(token) = owner["token"].as_str().filter(|token| !token.is_empty()) else {
        return Ok(());
    };
    let native_token = previous
        .get("sessionUrl")
        .unwrap_or(&previous["url"])
        .as_str()
        .and_then(|value| url::Url::parse(value).ok())
        .and_then(|url| url.path().strip_prefix("/s/").map(str::to_owned));
    let matching_root = owner["root"]
        .as_str()
        .and_then(|value| fs::canonicalize(value).ok())
        .as_deref()
        == Some(root);
    if matching_root
        && owner["pid"] == previous["pid"]
        && (previous["api"].as_str() == Some(token) || native_token.as_deref() == Some(token))
    {
        fs::remove_dir_all(path)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_scratch_cleanup_requires_matching_dead_owner() -> Result<()> {
        let project = tempfile::tempdir()?;
        let root = fs::canonicalize(project.path())?;
        let _writer = ProjectWriter::acquire(&root)?;
        let scratch = tempfile::Builder::new()
            .prefix("mh-composition-")
            .tempdir()?;
        let token = "scratch-token";
        let record = serde_json::json!({"pid":i32::MAX,"scratch":scratch.path(),"url":format!("http://127.0.0.1:1/s/{token}"),"api":"/api"});
        atomic_json(&root.join(".mh/session.json"), &record)?;
        atomic_json(
            &scratch.path().join("owner.json"),
            &serde_json::json!({"root":root,"pid":i32::MAX,"token":"wrong"}),
        )?;
        cleanup_previous_scratch(&root)?;
        assert!(scratch.path().exists());
        let alive = serde_json::json!({"pid":std::process::id(),"scratch":scratch.path(),"url":format!("http://127.0.0.1:1/s/{token}"),"api":"/api"});
        atomic_json(&root.join(".mh/session.json"), &alive)?;
        atomic_json(
            &scratch.path().join("owner.json"),
            &serde_json::json!({"root":root,"pid":std::process::id(),"token":token}),
        )?;
        cleanup_previous_scratch(&root)?;
        assert!(scratch.path().exists());
        atomic_json(&root.join(".mh/session.json"), &record)?;
        let other = tempfile::tempdir()?;
        atomic_json(
            &scratch.path().join("owner.json"),
            &serde_json::json!({"root":other.path(),"pid":i32::MAX,"token":token}),
        )?;
        cleanup_previous_scratch(&root)?;
        assert!(scratch.path().exists());
        atomic_json(
            &scratch.path().join("owner.json"),
            &serde_json::json!({"root":root,"pid":i32::MAX,"token":token}),
        )?;
        cleanup_previous_scratch(&root)?;
        assert!(!scratch.path().exists());
        Ok(())
    }
}
