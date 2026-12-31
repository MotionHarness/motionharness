use crate::{
    assets::{Assets, Original},
    files::{self, ProjectWriter},
    platform,
    protocol::{EditOperation, EditReceipt, ProjectType, SubprojectId},
    recovery::{self, Recovery},
    workspace::Snapshot,
};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Clone, Debug)]
pub struct LoadedDocument {
    pub document: Value,
    pub revision: u64,
    pub document_hash: Option<String>,
    pub existed_on_disk: bool,
}

pub struct ProjectStore {
    root: PathBuf,
    subproject_id: SubprojectId,
    writer: ProjectWriter,
    recovery: Recovery,
    assets: Assets,
    snapshot: Snapshot,
    config: Value,
    project_type: ProjectType,
}

impl ProjectStore {
    pub fn open(root: impl AsRef<Path>, subproject_id: SubprojectId) -> Result<Self> {
        let root = platform::canonicalize(root.as_ref())
            .with_context(|| format!("Cannot resolve project root {}", root.as_ref().display()))?;
        let writer = ProjectWriter::acquire(&root)?;
        let recovery = Recovery::open(&root)?;
        let assets = Assets::open(&root)?;
        let snapshot = Snapshot::read(&root)?;
        let config = snapshot.config()?;
        let project_type = ProjectType::parse(mh_edit_kernel::project::validate(&config)?)?;
        Ok(Self {
            root,
            subproject_id,
            writer,
            recovery,
            assets,
            snapshot,
            config,
            project_type,
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn subproject_id(&self) -> &SubprojectId {
        &self.subproject_id
    }

    pub fn project_type(&self) -> ProjectType {
        self.project_type
    }

    pub fn config(&self) -> &Value {
        &self.config
    }

    pub fn snapshot(&self) -> &Snapshot {
        &self.snapshot
    }

    pub fn recovery(&self) -> &Recovery {
        &self.recovery
    }

    pub fn assets(&self) -> &Assets {
        &self.assets
    }

    pub fn assets_mut(&mut self) -> &mut Assets {
        &mut self.assets
    }

    pub fn assert_writable(&self) -> Result<()> {
        self.writer.assert()
    }

    pub fn refresh_snapshot(&mut self) -> Result<bool> {
        let next = Snapshot::read(&self.root)?;
        let config = next.config()?;
        let project_type = ProjectType::parse(mh_edit_kernel::project::validate(&config)?)?;
        ensure!(
            project_type == self.project_type,
            "Project types cannot be switched in place"
        );
        let changed = next.hash != self.snapshot.hash;
        self.snapshot = next;
        self.config = config;
        Ok(changed)
    }

    pub fn load_document(&self, schema: &Value) -> Result<LoadedDocument> {
        let path = self.root.join("document.json");
        let (document, document_hash, existed_on_disk) = match fs::read(&path) {
            Ok(bytes) => {
                let hash = files::hash(&bytes);
                let document: Value = serde_json::from_slice(&bytes)
                    .with_context(|| format!("Invalid JSON in {}", path.display()))?;
                (document, Some(hash), true)
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let document = match self.project_type {
                    ProjectType::Standard => mh_edit_kernel::standard::create(&self.config)?,
                    ProjectType::Pro => mh_edit_kernel::document::create(schema, &json!({}))?,
                };
                (document, None, false)
            }
            Err(error) => return Err(error.into()),
        };
        match self.project_type {
            ProjectType::Standard => mh_edit_kernel::standard::validate(&document, &self.config)?,
            ProjectType::Pro => mh_edit_kernel::document::validate(&document, schema)?,
        }
        let revision = document["revision"]
            .as_u64()
            .context("Document missing numeric revision")?;
        Ok(LoadedDocument {
            document,
            revision,
            document_hash,
            existed_on_disk,
        })
    }

    pub fn ensure_document(&mut self, schema: &Value) -> Result<LoadedDocument> {
        let loaded = self.load_document(schema)?;
        if loaded.existed_on_disk {
            return Ok(loaded);
        }
        self.writer.assert()?;
        let persisted_schema = match self.project_type {
            ProjectType::Standard => &self.config,
            ProjectType::Pro => schema,
        };
        let hash = self
            .recovery
            .commit(&self.snapshot, persisted_schema, &loaded.document, None, true)?;
        Ok(LoadedDocument {
            document: loaded.document,
            revision: loaded.revision,
            document_hash: Some(hash),
            existed_on_disk: true,
        })
    }

    pub fn apply_edit(
        &mut self,
        schema: &Value,
        operation: &EditOperation,
    ) -> Result<EditReceipt> {
        self.writer.assert()?;
        ensure!(
            operation.subproject_id == self.subproject_id,
            "Edit operation targets subproject {}, but store is open for {}",
            operation.subproject_id.as_str(),
            self.subproject_id.as_str()
        );
        let loaded = self.load_document(schema)?;
        if loaded.revision != operation.expected_revision {
            bail!(
                "Document changed; expected revision {}, current revision is {}",
                operation.expected_revision,
                loaded.revision
            );
        }
        let mut request = operation.request.clone();
        if let Some(object) = request.as_object_mut() {
            object
                .entry("expectedRevision".to_owned())
                .or_insert_with(|| json!(operation.expected_revision));
        }
        if self.project_type == ProjectType::Standard && operation.command == "audio/config" {
            return self.apply_standard_audio_edit(&loaded, &request);
        }
        let next = match self.project_type {
            ProjectType::Standard => mh_edit_kernel::standard::apply(
                &loaded.document,
                &self.config,
                &operation.command,
                &request,
            )?,
            ProjectType::Pro => mh_edit_kernel::commands::apply(
                &loaded.document,
                schema,
                &operation.command,
                &request,
            )?,
        };
        match self.project_type {
            ProjectType::Standard => mh_edit_kernel::standard::validate(&next, &self.config)?,
            ProjectType::Pro => mh_edit_kernel::document::validate(&next, schema)?,
        }
        let persisted_schema = match self.project_type {
            ProjectType::Standard => &self.config,
            ProjectType::Pro => schema,
        };
        let hash = self.recovery.commit(
            &self.snapshot,
            persisted_schema,
            &next,
            loaded.document_hash.as_deref(),
            true,
        )?;
        let revision = next["revision"]
            .as_u64()
            .context("Updated document missing numeric revision")?;
        Ok(EditReceipt {
            subproject_id: self.subproject_id.clone(),
            project_type: self.project_type,
            revision,
            document_hash: hash,
            document: next,
        })
    }

    fn apply_standard_audio_edit(
        &mut self,
        loaded: &LoadedDocument,
        request: &Value,
    ) -> Result<EditReceipt> {
        ensure!(
            self.snapshot.matches_workspace(&self.root)?,
            "Source changed; inspect before editing audio"
        );
        let baseline_hash = match &loaded.document_hash {
            Some(hash) => hash.clone(),
            None => self
                .recovery
                .commit(&self.snapshot, &self.config, &loaded.document, None, false)?,
        };
        let next = mh_edit_kernel::standard::apply(
            &loaded.document,
            &self.config,
            "audio/config",
            request,
        )?;
        let next_config = mh_edit_kernel::standard::audio_config(&self.config, &next)?;
        let mut sources = self.snapshot.files.to_vec();
        let config_file = sources
            .iter_mut()
            .find(|file| file.path == "mh.json")
            .context("Missing mh.json")?;
        let expected_config_hash = files::hash(&config_file.bytes);
        config_file.bytes = (serde_json::to_string_pretty(&next_config)? + "\n").into_bytes();
        let next_snapshot = Snapshot::from_files(sources)?;
        let hash = self.recovery.commit_standard_audio(
            &next_snapshot,
            &next_config,
            &next,
            &baseline_hash,
            &expected_config_hash,
        )?;
        self.snapshot = next_snapshot;
        self.config = next_config;
        let revision = next["revision"]
            .as_u64()
            .context("Updated document missing numeric revision")?;
        Ok(EditReceipt {
            subproject_id: self.subproject_id.clone(),
            project_type: self.project_type,
            revision,
            document_hash: hash,
            document: next,
        })
    }

    pub fn resolve_original(&self, hash: &str) -> Result<Original> {
        self.assets.open_hash(hash)
    }

    pub fn current_document_hash(&self) -> Result<Option<String>> {
        recovery::document_hash(&self.root)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn standard_fixture() -> Result<tempfile::TempDir> {
        let dir = tempfile::tempdir()?;
        let config = json!({
            "version": 3,
            "projectType": "standard",
            "runtimeVersion": 1,
            "entry": "scene.js",
            "width": 640,
            "height": 360,
            "duration": 4,
            "fps": 30,
            "audio": [{"src": "hit.wav", "start": 0}],
        });
        files::atomic_json(&dir.path().join("mh.json"), &config)?;
        fs::write(
            dir.path().join("scene.js"),
            "export default () => ({ prepareFrame() {}, dispose() {} });\n",
        )?;
        Ok(dir)
    }

    #[test]
    fn enforces_exclusive_lock_revision_conflict_and_atomic_standard_edits() -> Result<()> {
        let dir = standard_fixture()?;
        let subproject = SubprojectId::new("sub-standard")?;
        let mut store = ProjectStore::open(dir.path(), subproject.clone())?;
        assert!(ProjectStore::open(dir.path(), subproject.clone()).is_err());

        let loaded = store.load_document(store.config())?;
        assert_eq!(loaded.revision, 0);
        let schema = store.config().clone();
        let receipt = store.apply_edit(
            &schema,
            &EditOperation {
                subproject_id: subproject.clone(),
                expected_revision: 0,
                command: "markers".into(),
                request: json!({
                    "operation": "upsert",
                    "markers": [{"id": "m1", "start": 0.6, "label": "Beat", "onResolve": "keep"}],
                }),
            },
        )?;
        assert_eq!(receipt.revision, 1);
        assert_eq!(receipt.document["timeMarkers"]["m1"]["label"], "Beat");

        let stale = store.apply_edit(
            &schema,
            &EditOperation {
                subproject_id: subproject.clone(),
                expected_revision: 0,
                command: "markers".into(),
                request: json!({
                    "operation": "upsert",
                    "markers": [{"id": "m2", "start": 1.0, "label": "Stale", "onResolve": "keep"}],
                }),
            },
        );
        assert!(stale.unwrap_err().to_string().contains("revision"));

        let audio = store.apply_edit(
            &schema,
            &EditOperation {
                subproject_id: subproject.clone(),
                expected_revision: 1,
                command: "audio/config".into(),
                request: json!({"index": 0, "patch": {"start": 1.25, "volume": -6}}),
            },
        )?;
        assert_eq!(audio.revision, 2);
        assert_eq!(files::json(&dir.path().join("mh.json"))?["audio"][0]["start"], 1.25);
        assert_eq!(files::json(&dir.path().join("document.json"))?["audio"][0]["start"], 1.25);

        drop(store);
        let reopened = ProjectStore::open(dir.path(), subproject)?;
        let reloaded = reopened.load_document(reopened.config())?;
        assert_eq!(reloaded.revision, 2);
        assert_eq!(reloaded.document["timeMarkers"]["m1"]["label"], "Beat");
        assert_eq!(reloaded.document["audio"][0]["start"], 1.25);
        Ok(())
    }

    #[test]
    fn project_store_and_atomic_directory_work_on_configured_storage_root() -> Result<()> {
        let (dir_path, _temp, cleanup) = if let Ok(base) = std::env::var("MH_SMB_TEST_DIR") {
            let trimmed = base.trim();
            if !trimmed.is_empty() {
                let path = PathBuf::from(trimmed).join(format!("mh-store-{}", uuid::Uuid::new_v4()));
                fs::create_dir_all(&path)?;
                (path.clone(), None, Some(path))
            } else {
                let tmp = tempfile::tempdir()?;
                (tmp.path().to_path_buf(), Some(tmp), None)
            }
        } else {
            let tmp = tempfile::tempdir()?;
            (tmp.path().to_path_buf(), Some(tmp), None)
        };

        let result = (|| -> Result<()> {
            let stage_name = format!("stage-{}", uuid::Uuid::new_v4());
            let final_name = format!("final-{}", uuid::Uuid::new_v4());
            let stage_dir = dir_path.join(&stage_name);
            fs::create_dir_all(&stage_dir)?;
            let config = json!({
                "version": 3,
                "projectType": "standard",
                "runtimeVersion": 1,
                "entry": "scene.js",
                "width": 640,
                "height": 360,
                "duration": 4,
                "fps": 30,
            });
            files::atomic_json(&stage_dir.join("mh.json"), &config)?;
            fs::write(
                stage_dir.join("scene.js"),
                "export default () => ({ prepareFrame() {}, dispose() {} });\n",
            )?;
            let parent = cap_std::fs::Dir::open_ambient_dir(&dir_path, cap_std::ambient_authority())?;
            platform::rename_new(
                &parent,
                std::ffi::OsStr::new(&stage_name),
                std::ffi::OsStr::new(&final_name),
            )?;
            let project_dir = dir_path.join(&final_name);
            let subproject = SubprojectId::new("nas-sub")?;
            let mut store = ProjectStore::open(&project_dir, subproject.clone())?;
            let schema = store.config().clone();
            let receipt = store.apply_edit(
                &schema,
                &EditOperation {
                    subproject_id: subproject,
                    expected_revision: 0,
                    command: "markers".into(),
                    request: json!({
                        "operation": "upsert",
                        "markers": [{"id": "m1", "start": 0.5, "label": "NAS", "onResolve": "keep"}],
                    }),
                },
            )?;
            assert_eq!(receipt.revision, 1);
            drop(store);
            Ok(())
        })();

        if let Some(path) = cleanup {
            let _ = fs::remove_dir_all(path);
        }
        result
    }
}
