//! Persistent, project-scoped browser entry points. Session credentials remain ephemeral.
use super::files;
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use base64::Engine;
use std::{collections::{BTreeMap, BTreeSet, HashSet}, fs, path::{Path, PathBuf}, time::Instant};

#[derive(Default)]
pub struct ProjectEntries {
    file: Option<PathBuf>,
    projects: BTreeMap<String, PathBuf>,
    recent: BTreeMap<String, u64>,
    pinned: BTreeSet<String>,
    pages: BTreeMap<(String, String), Instant>,
    released_pages: BTreeMap<(String, String), Instant>,
}
#[derive(Serialize, Deserialize)]
struct StoredEntries {
    version: u32,
    projects: BTreeMap<String, PathBuf>,
    #[serde(default)]
    recent: BTreeMap<String, u64>,
    #[serde(default)]
    pinned: BTreeSet<String>,
}
/// Where a project came from in the template community. mh.json carries it; projects
/// imported before it moved there keep it in the machine-local .mh/ folder.
fn template_origin(directory: &Path) -> serde_json::Value {
    let config = files::json(&directory.join("mh.json")).or_else(|_| files::json(&directory.join("vmg.json"))).unwrap_or_default();
    let origin = match config.get("template") {
        Some(origin) => origin.clone(),
        None => files::json(&directory.join(".mh/template-origin.json")).unwrap_or_default(),
    };
    if mh_edit_kernel::project::template_origin(&origin).is_ok() { origin } else { serde_json::Value::Null }
}

impl ProjectEntries {
    pub fn load(file: PathBuf) -> Result<Self> {
        let (projects, recent, pinned) = match fs::read(&file) {
            Ok(bytes) => {
                let stored: StoredEntries = serde_json::from_slice(&bytes).context("Invalid project entry registry")?;
                ensure!(stored.version == 1, "Unsupported project entry registry version");
                ensure!(stored.projects.iter().all(|(token, path)| valid_token(token) && path.is_absolute()), "Invalid project entry registry");
                let recent = if stored.recent.is_empty() && !stored.projects.is_empty() {
                    stored.projects.keys().map(|token| (token.clone(), 0)).collect()
                } else {
                    stored.recent
                };
                let pinned = stored.pinned.into_iter().filter(|token| stored.projects.contains_key(token) && recent.contains_key(token)).collect();
                (stored.projects, recent, pinned)
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (BTreeMap::new(), BTreeMap::new(), BTreeSet::new()),
            Err(error) => return Err(error.into()),
        };
        Ok(Self { file: Some(file), projects, recent, pinned, pages: BTreeMap::new(), released_pages: BTreeMap::new() })
    }
    fn persist(&self, projects: &BTreeMap<String, PathBuf>, recent: &BTreeMap<String, u64>, pinned: &BTreeSet<String>) -> Result<()> {
        if let Some(file) = &self.file {
            files::atomic_json(file, &StoredEntries { version: 1, projects: projects.clone(), recent: recent.clone(), pinned: pinned.clone() })?;
        }
        Ok(())
    }
    fn match_token(&self, directory: &Path) -> Option<String> {
        if let Some((token, _)) = self.projects.iter().find(|(_, path)| path.as_path() == directory) {
            return Some(token.clone());
        }
        let canonical = fs::canonicalize(directory).ok()?;
        self.projects.iter().find(|(_, path)| {
            path.as_path() == canonical || fs::canonicalize(path).ok().as_deref() == Some(canonical.as_path())
        }).map(|(token, _)| token.clone())
    }
    pub fn register(&mut self, directory: &Path) -> Result<String> {
        let title = files::json(&directory.join("document.json")).ok().and_then(|value| value["title"].as_str().map(str::to_owned));
        let token = self.match_token(directory)
            .unwrap_or_else(|| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(uuid::Uuid::new_v4().as_bytes()));
        let mut projects = self.projects.clone();
        let mut recent = self.recent.clone();
        projects.insert(token.clone(), directory.to_owned());
        recent.insert(token.clone(), super::studio::now());
        self.persist(&projects, &recent, &self.pinned)?;
        self.projects = projects;
        self.recent = recent;
        Ok(entry_path(directory, &token, title.as_deref()))
    }
    pub fn recent(&self, origin: &str, open_sessions: &HashSet<PathBuf>) -> Vec<serde_json::Value> {
        let mut projects = self.projects.iter()
            .filter(|(token, path)| self.recent.contains_key(*token) && (path.join("mh.json").is_file() || path.join("vmg.json").is_file()))
            .collect::<Vec<_>>();
        projects.sort_by_key(|(token, _)| (
            !self.pinned.contains(*token),
            std::cmp::Reverse(self.recent.get(*token).copied().unwrap_or(0)),
        ));
        projects.into_iter().take(100).map(|(token, directory)| {
            let title = files::json(&directory.join("document.json")).ok().and_then(|v| v["title"].as_str().map(str::to_owned))
                .unwrap_or_else(|| directory.file_name().unwrap_or_default().to_string_lossy().into_owned());
            let project_type = super::capabilities::project_type(directory).ok();
            let template = template_origin(directory);
            let entry = entry_path(directory, token, Some(&title));
            let last_opened_at = self.recent.get(token).copied().unwrap_or(0);
            let pinned = self.pinned.contains(token);
            let is_open = open_sessions.contains(directory)
                || fs::canonicalize(directory).ok().is_some_and(|canonical| open_sessions.contains(&canonical));
            let has_git = directory.join(".git").exists();
            serde_json::json!({
                "title": title,
                "directory": directory,
                "url": format!("{origin}{entry}"),
                "projectType": project_type,
                "previewUrl": format!("{entry}/thumbnail"),
                "lastOpenedAt": last_opened_at,
                "pinned": pinned,
                "isOpen": is_open,
                "hasGit": has_git,
                "template": if template.is_object() {
                    serde_json::json!({"templateId": template["templateId"], "versionId": template["versionId"], "link": template["link"]})
                } else {
                    serde_json::Value::Null
                }
            })
        }).collect()
    }
    pub fn registered_directory(&self, directory: &Path) -> Option<(String, PathBuf)> {
        let token = self.match_token(directory)?;
        let stored = self.projects.get(&token)?.clone();
        Some((token, stored))
    }
    pub fn is_recent(&self, directory: &Path) -> bool {
        self.match_token(directory).is_some_and(|token| self.recent.contains_key(&token))
    }
    pub fn set_pinned(&mut self, directory: &Path, pinned: bool) -> Result<bool> {
        let token = self.match_token(directory).filter(|token| self.recent.contains_key(token))
            .context("Project is not in recent projects")?;
        let mut next_pinned = self.pinned.clone();
        if pinned {
            next_pinned.insert(token);
        } else {
            next_pinned.remove(&token);
        }
        self.persist(&self.projects, &self.recent, &next_pinned)?;
        self.pinned = next_pinned;
        Ok(pinned)
    }
    pub fn remove_recent(&mut self, directories: &[PathBuf]) -> Result<Vec<String>> {
        let mut recent = self.recent.clone();
        let mut pinned = self.pinned.clone();
        let mut removed = Vec::new();
        for directory in directories {
            if let Some(token) = self.match_token(directory) {
                if recent.remove(&token).is_some() {
                    pinned.remove(&token);
                    removed.push(token);
                }
            }
        }
        if !removed.is_empty() {
            self.persist(&self.projects, &recent, &pinned)?;
            self.recent = recent;
            self.pinned = pinned;
        }
        Ok(removed)
    }
    pub fn forget(&mut self, directories: &[PathBuf]) -> Result<Vec<String>> {
        let mut projects = self.projects.clone();
        let mut recent = self.recent.clone();
        let mut pinned = self.pinned.clone();
        let mut removed = Vec::new();
        for directory in directories {
            if let Some(token) = self.match_token(directory) {
                let existed = projects.remove(&token).is_some()
                    | recent.remove(&token).is_some()
                    | pinned.remove(&token);
                if existed {
                    removed.push(token);
                }
            }
        }
        if !removed.is_empty() {
            self.persist(&projects, &recent, &pinned)?;
            self.projects = projects;
            self.recent = recent;
            self.pinned = pinned;
        }
        Ok(removed)
    }
    pub fn directory(&self, token: &str) -> Option<PathBuf> {
        self.projects.get(token).cloned()
    }
    pub fn retain_page(&mut self, token: &str, client: &str) -> Result<bool> {
        let page = (token.to_owned(), client.to_owned());
        self.has_pages();
        self.released_pages.retain(|_, released| released.elapsed() < super::studio::SESSION_RETENTION);
        if self.released_pages.contains_key(&page) { return Ok(false); }
        ensure!(self.pages.len() < 4096 || self.pages.contains_key(&page), "Too many open project pages");
        self.pages.insert(page, Instant::now());
        Ok(true)
    }
    pub fn release_page(&mut self, token: &str, client: &str) -> bool {
        let page = (token.to_owned(), client.to_owned());
        let observed = self.pages.remove(&page).is_some();
        // A heartbeat already in flight must not resurrect a closed page.
        self.released_pages.insert(page, Instant::now());
        observed
    }
    pub fn has_pages(&mut self) -> bool {
        self.pages.retain(|_, seen| seen.elapsed() < super::studio::SESSION_RETENTION);
        !self.pages.is_empty()
    }
}
pub(super) fn valid_token(token: &str) -> bool {
    token.len() == 64 && token.bytes().all(|byte| byte.is_ascii_hexdigit())
        || token.len() == 22 && token.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// The readable label is cosmetic. The capability remains the identity, so
/// duplicate names and bookmarks made before a rename keep working.
pub(super) fn entry_path(directory: &Path, token: &str, title: Option<&str>) -> String {
    let name = title.filter(|name| !name.trim().is_empty())
        .map(str::to_owned).unwrap_or_else(|| directory.file_name().unwrap_or_default().to_string_lossy().into_owned());
    let mut label = String::new();
    for character in name.trim().chars().take(64) {
        if character.is_alphanumeric() || character == '_' { label.push(character.to_ascii_lowercase()); }
        else if !label.is_empty() && !label.ends_with('-') { label.push('-'); }
    }
    let label = label.trim_end_matches('-');
    format!("/projects/{}/{token}", if label.is_empty() { "project" } else { label })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn template_origin_travels_in_mh_json_and_falls_back_to_the_local_record() -> Result<()> {
        let root = tempfile::tempdir()?;
        let hash = "a".repeat(64);
        let origin = serde_json::json!({"templateId":"tpl1","versionId":"ver1","link":"https://example.test/templates/tpl1/versions/ver1","sha256":hash});
        fs::write(root.path().join("mh.json"), "{}")?;
        assert_eq!(template_origin(root.path()), serde_json::Value::Null);
        fs::create_dir(root.path().join(".mh"))?;
        files::atomic_json(&root.path().join(".mh/template-origin.json"), &origin)?;
        assert_eq!(template_origin(root.path()), origin, "projects imported earlier keep their local record");
        let moved = serde_json::json!({"templateId":"tpl2","versionId":"ver2","link":"https://example.test/templates/tpl2/versions/ver2"});
        files::atomic_json(&root.path().join("mh.json"), &serde_json::json!({"version":3,"template":moved}))?;
        assert_eq!(template_origin(root.path()), moved, "mh.json wins over the local record");
        files::atomic_json(&root.path().join("mh.json"), &serde_json::json!({"template":{"templateId":"tpl2"}}))?;
        assert_eq!(template_origin(root.path()), serde_json::Value::Null, "an incomplete origin is not shown");
        Ok(())
    }
    #[test]
    fn entries_survive_restart_and_only_resolve_the_registered_project() -> Result<()> {
        let root = tempfile::tempdir()?;
        let file = root.path().join("projects.json");
        let mut entries = ProjectEntries::load(file.clone())?;
        let first = entries.register(root.path())?;
        assert_eq!(entries.register(root.path())?, first);
        let second = entries.register(&root.path().join("other"))?;
        assert_ne!(first, second);
        let restored = ProjectEntries::load(file)?;
        assert_eq!(restored.directory(first.rsplit('/').next().unwrap()), Some(root.path().to_owned()));
        assert_eq!(restored.directory("unknown"), None);
        Ok(())
    }
    #[test]
    fn names_are_readable_and_can_change_without_changing_identity() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut entries = ProjectEntries::default();
        files::atomic_json(&root.path().join("document.json"), &serde_json::json!({"title":"新品发布 / 第一版"}))?;
        let first = entries.register(root.path())?;
        assert!(first.starts_with("/projects/新品发布-第一版/"));
        let token = first.rsplit('/').next().unwrap();
        assert_eq!(token.len(), 22);
        files::atomic_json(&root.path().join("document.json"), &serde_json::json!({"title":"另一个名称"}))?;
        let renamed = entries.register(root.path())?;
        assert!(renamed.starts_with("/projects/另一个名称/"));
        assert_eq!(renamed.rsplit('/').next().unwrap(), token);
        assert_eq!(entries.directory(token), Some(root.path().to_owned()));
        Ok(())
    }
    #[test]
    fn releasing_a_page_wins_over_its_late_heartbeat_and_preserves_other_tabs() -> Result<()> {
        let mut entries = ProjectEntries::default();
        entries.retain_page("project", "first")?;
        entries.retain_page("project", "second")?;
        entries.release_page("project", "first");
        assert!(entries.has_pages());
        entries.release_page("project", "second");
        entries.retain_page("project", "first")?;
        assert!(!entries.has_pages());
        entries.retain_page("other-project", "first")?;
        assert!(entries.has_pages());
        Ok(())
    }
    #[test]
    fn crashed_page_leases_expire_without_pinning_an_empty_daemon() -> Result<()> {
        let mut entries = ProjectEntries::default();
        entries.retain_page("project", "crashed-tab")?;
        *entries.pages.values_mut().next().unwrap() = Instant::now() - super::super::studio::SESSION_RETENTION;
        assert!(!entries.has_pages());
        assert!(entries.retain_page("project", "returned-tab")?);
        assert!(entries.release_page("project", "returned-tab"));
        assert!(!entries.retain_page("project", "returned-tab")?);
        Ok(())
    }
    #[test]
    fn recent_supports_pinning_removal_and_forgetting_with_persistence() -> Result<()> {
        let root = tempfile::tempdir()?;
        let file = root.path().join("projects.json");
        let first = root.path().join("alpha");
        let second = root.path().join("beta");
        for (dir, title) in [(&first, "Alpha"), (&second, "Beta")] {
            fs::create_dir(dir)?;
            fs::write(dir.join("mh.json"), "{}")?;
            files::atomic_json(&dir.join("document.json"), &serde_json::json!({"title": title}))?;
        }
        fs::create_dir(first.join(".git"))?;

        let mut entries = ProjectEntries::load(file.clone())?;
        entries.register(&first)?;
        std::thread::sleep(std::time::Duration::from_millis(5));
        entries.register(&second)?;

        let open = HashSet::from([second.clone()]);
        let list = entries.recent("http://127.0.0.1:1", &open);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0]["title"], "Beta");
        assert_eq!(list[0]["isOpen"], true);
        assert_eq!(list[0]["hasGit"], false);
        assert_eq!(list[1]["title"], "Alpha");
        assert_eq!(list[1]["hasGit"], true);
        assert!(list[0]["lastOpenedAt"].as_u64().unwrap_or(0) > 0);

        assert!(entries.set_pinned(&first, true)?);
        let reloaded = ProjectEntries::load(file.clone())?;
        let pinned_list = reloaded.recent("http://127.0.0.1:1", &open);
        assert_eq!(pinned_list[0]["title"], "Alpha");
        assert_eq!(pinned_list[0]["pinned"], true);
        assert_eq!(pinned_list[1]["title"], "Beta");

        let removed = entries.remove_recent(std::slice::from_ref(&first))?;
        assert_eq!(removed.len(), 1);
        assert!(!entries.is_recent(&first));
        assert!(entries.registered_directory(&first).is_some(), "removing from recent preserves capability");
        assert_eq!(entries.recent("http://127.0.0.1:1", &open).len(), 1);

        let forgotten = entries.forget(std::slice::from_ref(&second))?;
        assert_eq!(forgotten.len(), 1);
        assert!(entries.registered_directory(&second).is_none());
        assert!(entries.recent("http://127.0.0.1:1", &open).is_empty());
        Ok(())
    }
}
