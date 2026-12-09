use crate::{
    files, platform,
    workspace::{Snapshot, SourceFile},
};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub struct Recovery {
    root: PathBuf,
    sources: std::sync::Mutex<Option<PreparedSources>>,
}

struct PreparedSources {
    source_hash: String,
    entries: Vec<Value>,
    verified: Vec<Option<files::ContentStamp>>,
}

pub struct Recovered {
    pub snapshot: Snapshot,
    pub schema: Value,
    pub document: Value,
}

pub fn document_hash(root: &Path) -> Result<Option<String>> {
    match fs::read(root.join("document.json")) {
        Ok(bytes) => Ok(Some(files::hash(&bytes))),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

pub fn verified_document_stamp(
    root: &Path,
    expected: &str,
    previous: Option<files::ContentStamp>,
) -> Result<Option<files::ContentStamp>> {
    let stamp = match files::ContentStamp::read(&root.join("document.json")) {
        Ok(stamp) => stamp,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if Some(stamp) == previous || document_hash(root)?.as_deref() == Some(expected) {
        Ok(Some(stamp))
    } else {
        Ok(None)
    }
}

impl Recovery {
    pub fn save_validated(
        &self,
        snapshot: &Snapshot,
        schema: &Value,
        document: &Value,
    ) -> Result<()> {
        self.recover()?;
        files::atomic_json(
            &self.path("preview.json"),
            &self.prepare(snapshot, schema, document)?,
        )
    }

    pub fn open(root: &Path) -> Result<Self> {
        fs::create_dir_all(root.join(".mh/objects"))?;
        let recovery = Self {
            root: root.to_owned(),
            sources: Default::default(),
        };
        recovery.recover()?;
        Ok(recovery)
    }

    pub fn path(&self, name: &str) -> PathBuf {
        self.root.join(".mh").join(name)
    }

    pub fn prepare(&self, snapshot: &Snapshot, schema: &Value, document: &Value) -> Result<Value> {
        let mut cached = self.sources.lock().unwrap();
        if cached
            .as_ref()
            .is_none_or(|previous| previous.source_hash != snapshot.hash)
        {
            *cached = Some(PreparedSources {
                source_hash: snapshot.hash.clone(),
                entries: snapshot
                    .files
                    .iter()
                    .map(|source| json!({"path":source.path,"hash":files::hash(&source.bytes)}))
                    .collect(),
                verified: vec![None; snapshot.files.len()],
            });
        }
        let cached = cached.as_mut().unwrap();
        for ((source, entry), verified) in snapshot
            .files
            .iter()
            .zip(&cached.entries)
            .zip(&mut cached.verified)
        {
            let hash = entry["hash"].as_str().unwrap();
            let path = self.path("objects").join(hash);
            let stamp = match files::ContentStamp::read(&path) {
                Ok(stamp) => Some(stamp),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
                Err(error) => return Err(error.into()),
            };
            if stamp.is_some() && stamp == *verified {
                continue;
            }
            if stamp.is_some() && files::hash(&fs::read(&path)?) == hash {
                *verified = stamp;
            } else {
                files::atomic_write(&path, &source.bytes)?;
                *verified = None;
            }
        }
        Ok(json!({
            "version": 1,
            "sourceHash": snapshot.hash,
            "files": cached.entries,
            "schema": schema,
            "document": document,
        }))
    }

    pub fn recover(&self) -> Result<()> {
        let pending = match fs::read(self.path("activation.json")) {
            Ok(bytes) => serde_json::from_slice::<Value>(&bytes)?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error.into()),
        };
        let bytes = pending["documentBytes"]
            .as_str()
            .context("Activation journal is corrupt")?;
        if pending["version"] != 1
            || json!(files::hash(bytes.as_bytes())) != pending["documentHash"]
        {
            bail!("Activation journal is corrupt");
        }
        let actual = json!(document_hash(&self.root)?);
        if actual != pending["expectedHash"] && actual != pending["documentHash"] {
            bail!("Unfinished activation conflicts with external data; original files and journal were retained");
        }
        if let Some(config) = pending.get("config") {
            let config_bytes = config["bytes"].as_str().context("Invalid config journal")?;
            if json!(files::hash(config_bytes.as_bytes())) != config["hash"] {
                bail!("Invalid config journal");
            }
            let actual = files::hash(&fs::read(self.root.join("mh.json"))?);
            if json!(actual) != config["expectedHash"] && json!(actual) != config["hash"] {
                bail!("Unfinished audio edit conflicts with external configuration; files and journal were retained");
            }
            if json!(actual) != config["hash"] {
                files::atomic_write_in(
                    &self.root.join("mh.json"),
                    config_bytes.as_bytes(),
                    &self.path(""),
                )?;
            }
        }
        if actual != pending["documentHash"] {
            files::atomic_write_in(
                &self.root.join("document.json"),
                bytes.as_bytes(),
                &self.path(""),
            )?;
        }
        self.finish_activation(&pending)
    }

    fn finish_activation(&self, pending: &Value) -> Result<()> {
        files::atomic_json(&self.path("recovery.json"), &pending["record"])?;
        if pending["validated"] == true {
            files::atomic_json(&self.path("preview.json"), &pending["record"])?;
        }
        if let Some(handoff) = pending.get("proHandoff") {
            files::atomic_json(&self.path("pro-handoff.json"), handoff)?;
        }
        fs::remove_file(self.path("activation.json"))?;
        platform::sync_directory(&self.path(""))?;
        Ok(())
    }

    pub fn commit(
        &self,
        snapshot: &Snapshot,
        schema: &Value,
        document: &Value,
        expected: Option<&str>,
        validated: bool,
    ) -> Result<String> {
        self.commit_with_handoff(snapshot, schema, document, expected, validated, None)
    }

    pub fn commit_with_handoff(
        &self,
        snapshot: &Snapshot,
        schema: &Value,
        document: &Value,
        expected: Option<&str>,
        validated: bool,
        handoff: Option<Value>,
    ) -> Result<String> {
        self.recover()?;
        let record = self.prepare(snapshot, schema, document)?;
        if document_hash(&self.root)?.as_deref() != expected {
            bail!("Document changed before activation");
        }
        let bytes = serde_json::to_string_pretty(document)? + "\n";
        let hash = files::hash(bytes.as_bytes());
        let mut pending = json!({
            "version": 1,
            "expectedHash": expected,
            "documentHash": hash,
            "documentBytes": bytes,
            "record": record,
            "validated": validated,
        });
        if let Some(mut handoff) = handoff {
            handoff["committed"] = json!(true);
            pending["proHandoff"] = handoff;
        }
        files::atomic_json(&self.path("activation.json"), &pending)?;
        files::atomic_write_in(
            &self.root.join("document.json"),
            bytes.as_bytes(),
            &self.path(""),
        )?;
        self.finish_activation(&pending)?;
        Ok(hash)
    }

    pub fn commit_standard_audio(
        &self,
        snapshot: &Snapshot,
        schema: &Value,
        document: &Value,
        expected: &str,
        expected_config: &str,
    ) -> Result<String> {
        self.recover()?;
        mh_edit_kernel::standard::validate(document, schema)?;
        let record = self.prepare(snapshot, schema, document)?;
        if document_hash(&self.root)?.as_deref() != Some(expected)
            || files::hash(&fs::read(self.root.join("mh.json"))?) != expected_config
        {
            bail!("Audio configuration changed before activation");
        }
        let config = snapshot
            .files
            .iter()
            .find(|source| source.path == "mh.json")
            .context("Missing mh.json")?;
        let config_bytes = std::str::from_utf8(&config.bytes)?;
        let bytes = serde_json::to_string_pretty(document)? + "\n";
        let hash = files::hash(bytes.as_bytes());
        let pending = json!({
            "version": 1,
            "expectedHash": expected,
            "documentHash": hash,
            "documentBytes": bytes,
            "record": record,
            "validated": false,
            "config": {
                "expectedHash": expected_config,
                "hash": files::hash(&config.bytes),
                "bytes": config_bytes,
            },
        });
        files::atomic_json(&self.path("activation.json"), &pending)?;
        self.recover()?;
        Ok(hash)
    }

    pub fn read(&self, validated: bool) -> Result<Option<Recovered>> {
        let path = self.path(if validated {
            "preview.json"
        } else {
            "recovery.json"
        });
        let record = match fs::read(path) {
            Ok(bytes) => serde_json::from_slice::<Value>(&bytes)?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        if record["version"] != 1 {
            bail!("Invalid recovery manifest");
        }
        let mut sources = Vec::new();
        for entry in record["files"]
            .as_array()
            .context("Invalid recovery manifest")?
        {
            let hash = entry["hash"]
                .as_str()
                .filter(|hash| {
                    hash.len() == 64
                        && hash
                            .bytes()
                            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
                })
                .context("Invalid recovery source reference")?;
            let path = entry["path"]
                .as_str()
                .context("Invalid recovery source path")?;
            let bytes = fs::read(self.path("objects").join(hash))?;
            if files::hash(&bytes) != hash {
                bail!("Recovery source is corrupt: {path}");
            }
            sources.push(SourceFile {
                path: path.to_owned(),
                bytes,
            });
        }
        let snapshot = Snapshot::from_files(sources)?;
        if record["sourceHash"] != snapshot.hash {
            bail!("Recovery source manifest identity differs");
        }
        Ok(Some(Recovered {
            snapshot,
            schema: record["schema"].clone(),
            document: record["document"].clone(),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn standard_audio_journal_recovers_config_and_document_together_and_preserves_conflicts(
    ) -> Result<()> {
        for conflict in [false, true] {
            let root = tempfile::tempdir()?;
            let config = json!({
                "version": 3,
                "projectType": "standard",
                "runtimeVersion": 1,
                "entry": "scene.js",
                "width": 100,
                "height": 100,
                "duration": 4,
                "fps": 30,
                "audio": [{"src": "hit.wav", "start": 0}],
            });
            files::atomic_json(&root.path().join("mh.json"), &config)?;
            fs::write(
                root.path().join("scene.js"),
                "export default () => ({prepareFrame(){},dispose(){}})",
            )?;
            let document = mh_edit_kernel::standard::create(&config)?;
            files::atomic_json(&root.path().join("document.json"), &document)?;
            let recovery = Recovery::open(root.path())?;
            let expected = document_hash(root.path())?.unwrap();
            let expected_config = files::hash(&fs::read(root.path().join("mh.json"))?);
            let next = mh_edit_kernel::standard::apply(
                &document,
                &config,
                "audio/config",
                &json!({"expectedRevision":0,"index":0,"patch":{"start":1,"volume":-6}}),
            )?;
            let next_config = mh_edit_kernel::standard::audio_config(&config, &next)?;
            let config_bytes = serde_json::to_string_pretty(&next_config)? + "\n";
            let mut sources = Snapshot::read(root.path())?.files.to_vec();
            sources
                .iter_mut()
                .find(|file| file.path == "mh.json")
                .unwrap()
                .bytes = config_bytes.as_bytes().to_vec();
            let snapshot = Snapshot::from_files(sources)?;
            let record = recovery.prepare(&snapshot, &next_config, &next)?;
            let document_bytes = serde_json::to_string_pretty(&next)? + "\n";
            files::atomic_json(
                &recovery.path("activation.json"),
                &json!({
                    "version": 1,
                    "expectedHash": expected,
                    "documentHash": files::hash(document_bytes.as_bytes()),
                    "documentBytes": document_bytes,
                    "record": record,
                    "validated": false,
                    "config": {
                        "expectedHash": expected_config,
                        "hash": files::hash(config_bytes.as_bytes()),
                        "bytes": config_bytes,
                    },
                }),
            )?;
            fs::write(
                root.path().join("mh.json"),
                if conflict {
                    b"external changes".as_slice()
                } else {
                    config_bytes.as_bytes()
                },
            )?;
            if conflict {
                assert!(recovery.recover().is_err());
                assert_eq!(files::json(&root.path().join("document.json"))?, document);
                assert_eq!(fs::read(root.path().join("mh.json"))?, b"external changes");
                assert!(recovery.path("activation.json").is_file());
            } else {
                recovery.recover()?;
                assert_eq!(files::json(&root.path().join("document.json"))?, next);
                assert_eq!(files::json(&root.path().join("mh.json"))?, next_config);
                assert_eq!(recovery.read(false)?.unwrap().snapshot.hash, snapshot.hash);
                assert!(!recovery.path("activation.json").exists());
            }
        }
        Ok(())
    }
}
