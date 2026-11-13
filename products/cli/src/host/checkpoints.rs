use super::{
    assets::Assets,
    domain, files,
    workspace::{Snapshot, SourceFile},
};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

pub struct Checkpoints {
    root: PathBuf,
    index: Value,
    index_hash: Option<String>,
}
pub struct Checkpoint {
    pub record: Value,
    pub snapshot: Snapshot,
    pub schema: Value,
    pub document: Value,
}

/// The CLI save receipt stays bounded; Studio and explicit history queries keep
/// the complete history response. Preserve the server's current-work verdict.
pub fn create_receipt(response: &Value) -> Value {
    json!({
        "checkpoint": response["checkpoint"],
        "includesCurrentWorkspace": response["includesCurrentWorkspace"],
        "history": {
            "version": response["history"]["version"],
            "revision": response["history"]["revision"],
            "cursor": response["history"]["cursor"],
        },
    })
}

#[cfg(test)]
mod receipt_tests {
    use super::*;

    #[test]
    fn receipt_preserves_saved_version_and_current_work_verdict_without_history_growth() {
        let mut response = json!({"checkpoint":{"id":"saved","revision":7,"sourceHash":"source"},"includesCurrentWorkspace":false,"history":{"version":1,"revision":20,"cursor":"saved","entries":[]}});
        let receipt = create_receipt(&response);
        response["history"]["entries"] = json!(vec![json!({"id":"old"}); 100]);
        assert_eq!(create_receipt(&response), receipt);
        assert_eq!(receipt["checkpoint"], response["checkpoint"]);
        assert_eq!(receipt["includesCurrentWorkspace"], false);
        assert_eq!(receipt["history"]["revision"], 20);
        assert!(receipt["history"].get("entries").is_none());
        assert_eq!(response["history"]["entries"].as_array().unwrap().len(), 100);
    }

    #[test]
    fn interrupted_restore_replays_files_and_index_without_advancing_revision_twice() -> Result<()> {
        let temporary = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/tla-review/recovery-tests");
        fs::create_dir_all(&temporary)?;
        let id = "00000000-0000-0000-0000-000000000001";
        let paths = ["scene.js", "mh.json", "document.json"];
        for prefix in 0..=paths.len() + 1 {
            for index_conflict in [false, true] {
                let root = tempfile::tempdir_in(&temporary)?;
                let before = json!({"version":1,"revision":1,"entries":[{"id":id}],"cursor":null});
                files::atomic_json(&root.path().join(".mh/history.json"), &before)?;
                for path in paths { files::atomic_write(&root.path().join(path), b"before")?; }
                let mut store = Checkpoints::open(root.path())?;
                let after_hash = store.put(b"after")?;
                let changes = paths.map(|path| json!({"path":path,"before":files::hash(b"before"),"after":after_hash}));
                let next = json!({"version":1,"revision":2,"entries":[{"id":id}],"cursor":id});
                let journal = json!({"version":1,"target":id,"changes":changes,"indexHash":store.index_hash,"nextIndex":next});
                files::atomic_json(&root.path().join(".mh/restore.json"), &journal)?;
                for path in paths.iter().take(prefix) { files::atomic_write(&root.path().join(path), b"after")?; }
                if prefix > paths.len() { store.write_index(next.clone())?; }
                drop(store);
                if index_conflict {
                    // Keep the external index structurally valid, but distinct
                    // from both the expected and already-applied index hashes.
                    let mut external = before.clone();
                    external["revision"] = json!(99);
                    files::atomic_json(&root.path().join(".mh/history.json"), &external)?;
                    let original_files = paths.map(|path| fs::read(root.path().join(path)).unwrap());
                    assert!(Checkpoints::open(root.path()).is_err());
                    assert_eq!(paths.map(|path| fs::read(root.path().join(path)).unwrap()), original_files);
                    assert_eq!(files::json(&root.path().join(".mh/history.json"))?, external);
                    assert_eq!(files::json(&root.path().join(".mh/restore.json"))?, journal);
                } else {
                    let mut recovered = Checkpoints::open(root.path())?;
                    for path in paths { assert_eq!(fs::read(root.path().join(path))?, b"after"); }
                    assert_eq!(recovered.list(), next);
                    assert!(!recovered.pending());
                    assert!(!recovered.recover()?);
                    assert_eq!(Checkpoints::open(root.path())?.list(), next);
                }
            }
        }
        Ok(())
    }
}
fn digest(root: &Path) -> Result<Option<String>> {
    match fs::symlink_metadata(root) {
        Ok(metadata) if !metadata.is_file() => {
            bail!("Refusing to replace a non-file: {}", root.display())
        }
        Ok(_) => Ok(Some(files::hash(&fs::read(root)?))),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}
fn valid_hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn valid_id(value: &str) -> bool {
    value.len() == 36
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b) || b == b'-')
}
fn timestamp() -> String {
    crate::platform::utc_timestamp()
}
impl Checkpoints {
    pub fn open(root: &Path) -> Result<Self> {
        fs::create_dir_all(root.join(".mh/checkpoints"))?;
        fs::create_dir_all(root.join(".mh/objects"))?;
        let path = root.join(".mh/history.json");
        let index_hash = digest(&path)?;
        let index = if index_hash.is_some() {
            files::json(&path)?
        } else {
            json!({"version":1,"revision":0,"entries":[],"cursor":null})
        };
        let entries = index["entries"]
            .as_array()
            .context("Invalid Checkpoint index")?;
        if index["version"] != 1
            || !index["cursor"].is_null()
                && !entries.iter().any(|entry| entry["id"] == index["cursor"])
        {
            bail!("Invalid Checkpoint index");
        }
        if entries
            .iter()
            .any(|entry| !entry["id"].as_str().is_some_and(valid_id))
        {
            bail!("Invalid Checkpoint identity");
        }
        let mut store = Self {
            root: root.into(),
            index,
            index_hash,
        };
        store.recover()?;
        Ok(store)
    }
    fn path(&self, name: &str) -> PathBuf {
        self.root.join(".mh").join(name)
    }
    fn source_path(&self, name: &str) -> Result<PathBuf> {
        super::workspace::relative_path(name)?;
        if name
            .split('/')
            .any(|part| [".git", ".mh", "node_modules"].contains(&part))
        {
            bail!("Unsafe Checkpoint path: {name}");
        }
        let mut parent = self.root.clone();
        let parts = name.split('/').collect::<Vec<_>>();
        for part in &parts[..parts.len() - 1] {
            parent.push(part);
            if fs::symlink_metadata(&parent).is_ok_and(|metadata| crate::platform::is_link(&metadata)) {
                bail!("Checkpoint parent is a symlink: {name}");
            }
        }
        Ok(self.root.join(name))
    }
    fn put(&self, bytes: &[u8]) -> Result<String> {
        let hash = files::hash(bytes);
        let path = self.path("objects").join(&hash);
        match fs::read(&path) {
            Ok(existing) if files::hash(&existing) == hash => {}
            Ok(_) => files::atomic_write(&path, bytes)?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                files::atomic_write(&path, bytes)?
            }
            Err(error) => return Err(error.into()),
        }
        Ok(hash)
    }
    fn get(&self, hash: &str) -> Result<Vec<u8>> {
        if !valid_hash(hash) {
            bail!("Invalid content identity");
        }
        let bytes = fs::read(self.path("objects").join(hash))?;
        if files::hash(&bytes) != hash {
            bail!("Checkpoint content is corrupt: {hash}");
        }
        Ok(bytes)
    }
    fn store_sources(&self, snapshot: &Snapshot) -> Result<Value> {
        let mut files = Vec::new();
        for file in snapshot.files.iter() {
            self.source_path(&file.path)?;
            files.push(json!({"path":file.path,"hash":self.put(&file.bytes)?}));
        }
        Ok(json!(files))
    }
    pub fn list(&self) -> Value {
        self.index.clone()
    }
    pub fn pending(&self) -> bool {
        self.path("restore.json").exists()
    }
    fn record(&self, id: &str) -> Result<Value> {
        if !valid_id(id) {
            bail!("Checkpoint is not in the current history");
        }
        let entry = self.index["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["id"] == id)
            .context("Checkpoint is not in the current history")?;
        let bytes = fs::read(self.path("checkpoints").join(format!("{id}.json")))?;
        if entry
            .get("manifestHash")
            .is_some_and(|hash| *hash != files::hash(&bytes))
        {
            bail!("Checkpoint manifest integrity failure");
        }
        let record: Value = serde_json::from_slice(&bytes)?;
        if record["version"] != 1
            || record["id"] != id
            || !record["files"].is_array()
            || !record["assets"].is_array()
        {
            bail!("Invalid Checkpoint record");
        }
        for file in record["files"].as_array().unwrap() {
            self.source_path(domain::string(&file["path"])?)?;
        }
        Ok(record)
    }
    pub fn load(&self, id: &str, assets: &mut Assets) -> Result<Checkpoint> {
        let record = self.record(id)?;
        let mut sources = Vec::new();
        for file in record["files"].as_array().unwrap() {
            sources.push(SourceFile {
                path: domain::string(&file["path"])?.into(),
                bytes: self.get(domain::string(&file["hash"])?)?,
            });
        }
        let snapshot = Snapshot::from_files(sources)?;
        if record["sourceHash"] != snapshot.hash {
            bail!("Checkpoint source identity differs");
        }
        for asset in record["assets"].as_array().unwrap() {
            let reference = assets.import_attachment(
                &self.get(domain::string(&asset["object"])?)?,
                domain::string(&asset["reference"]["name"])?,
            )?;
            if reference["$asset"] != asset["reference"]["$asset"]
                || reference["kind"] != asset["reference"]["kind"]
            {
                bail!("Checkpoint asset identity differs");
            }
        }
        Ok(Checkpoint {
            schema: record["schema"].clone(),
            document: record["document"].clone(),
            snapshot,
            record,
        })
    }
    pub fn create(
        &mut self,
        label: &str,
        snapshot: &Snapshot,
        schema: &Value,
        document: &Value,
        references: &[Value],
        validation: &Value,
        assets: &Assets,
    ) -> Result<Value> {
        if label.trim().is_empty() || label.encode_utf16().count() > 200 {
            bail!("Checkpoint needs a label of at most 200 characters");
        }
        if validation["revision"] != document["revision"]
            || validation["times"].as_array().is_none_or(Vec::is_empty)
        {
            bail!("Checkpoint requires a matching runnable preview");
        }
        let id = uuid::Uuid::new_v4().to_string();
        let created = timestamp();
        let files = self.store_sources(snapshot)?;
        let mut originals = Vec::new();
        for reference in references {
            originals.push(
                json!({"reference":reference,"object":self.put(&assets.read(reference)?.0)?}),
            );
        }
        let record = json!({"version":1,"id":id,"label":label.trim(),"created":created,"sourceHash":snapshot.hash,"files":files,"schema":schema,"document":document,"assets":originals,"validation":validation});
        let bytes = serde_json::to_vec(&record)?;
        files::atomic_write(&self.path("checkpoints").join(format!("{id}.json")), &bytes)?;
        let entries = self.index["entries"].as_array().unwrap();
        let end = if self.index["cursor"].is_null() {
            0
        } else {
            entries
                .iter()
                .position(|entry| entry["id"] == self.index["cursor"])
                .context("Invalid history cursor")?
                + 1
        };
        let mut entries = entries[..end].to_vec();
        entries.push(json!({"id":id,"label":record["label"],"created":created,"manifestHash":files::hash(&bytes)}));
        let next = json!({"version":1,"revision":self.index["revision"].as_u64().unwrap_or(0)+1,"entries":entries,"cursor":id});
        if digest(&self.path("history.json"))? != self.index_hash {
            bail!("History index changed outside this session");
        }
        self.write_index(next)?;
        Ok(
            json!({"id":id,"label":record["label"],"created":created,"sourceHash":snapshot.hash,"revision":document["revision"]}),
        )
    }
    fn write_index(&mut self, index: Value) -> Result<()> {
        let bytes = serde_json::to_vec_pretty(&index)?;
        files::atomic_write(&self.path("history.json"), &bytes)?;
        self.index_hash = Some(files::hash(&bytes));
        self.index = index;
        Ok(())
    }
    fn apply_journal(&mut self, pending: &Value) -> Result<()> {
        let target = domain::string(&pending["target"])?;
        if pending["version"] != 1 || !pending["changes"].is_array() || !valid_id(target) {
            bail!("Invalid restore journal");
        }
        if !self.index["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["id"] == target)
        {
            bail!("Checkpoint history changed during restore");
        }
        let next = pending.get("nextIndex").cloned().unwrap_or_else(|| {
            let mut next = self.index.clone();
            next["revision"] = json!(self.index["revision"].as_u64().unwrap_or(0) + 1);
            next["cursor"] = json!(target);
            next
        });
        let next_bytes = serde_json::to_vec_pretty(&next)?;
        let actual = json!(digest(&self.path("history.json"))?);
        if pending.get("indexHash").is_some_and(|hash| *hash != actual)
            && actual != files::hash(&next_bytes)
        {
            bail!("History index changed outside the restore transaction");
        }
        for change in pending["changes"].as_array().unwrap() {
            let name = domain::string(&change["path"])?;
            let path = self.source_path(name)?;
            let actual = json!(digest(&path)?);
            if actual != change["before"] && actual != change["after"] {
                bail!("Restore conflicts with an external edit: {name}. Both saved versions are retained.");
            }
            if let Some(hash) = change["after"].as_str() {
                self.get(hash)?;
            }
        }
        for change in pending["changes"].as_array().unwrap() {
            let name = domain::string(&change["path"])?;
            let path = self.source_path(name)?;
            let actual = json!(digest(&path)?);
            if actual == change["after"] {
                continue;
            }
            if actual != change["before"] {
                bail!("File changed during restore: {name}");
            }
            if change["after"].is_null() {
                fs::remove_file(&path)?;
            } else {
                files::atomic_write_in(
                    &path,
                    &self.get(domain::string(&change["after"])?)?,
                    &self.path(""),
                )?;
            }
        }
        self.write_index(next)?;
        fs::remove_file(self.path("restore.json"))?;
        crate::platform::sync_directory(&self.path(""))?;
        Ok(())
    }
    pub fn recover(&mut self) -> Result<bool> {
        match fs::read(self.path("restore.json")) {
            Ok(bytes) => {
                self.apply_journal(&serde_json::from_slice(&bytes)?)?;
                Ok(true)
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error.into()),
        }
    }
    pub fn restore(
        &mut self,
        id: &str,
        document: &Value,
        assets: &Assets,
        backup_references: Option<&[Value]>,
    ) -> Result<Value> {
        if self.pending() {
            bail!("An unfinished restore must be recovered before starting another");
        }
        let record = self.record(id)?;
        let current = Snapshot::read(&self.root)?;
        let before = self.store_sources(&current)?;
        let raw = match fs::read(self.root.join("document.json")) {
            Ok(bytes) => Some(bytes),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        let saved_document = raw.as_ref().map(|bytes| self.put(bytes)).transpose()?;
        let mut already = false;
        if let (Some(cursor), Some(bytes)) = (self.index["cursor"].as_str(), raw.as_ref()) {
            let prior = self.record(cursor)?;
            if let Ok(mut actual) = serde_json::from_slice::<Value>(bytes) {
                let mut saved = prior["document"].clone();
                if let (Some(actual), Some(saved)) = (actual.as_object_mut(), saved.as_object_mut())
                {
                    actual.shift_remove("revision");
                    saved.shift_remove("revision");
                    already = prior["sourceHash"] == current.hash && actual == saved;
                }
            }
        }
        if !already {
            let refs = backup_references
                .map(|references| references.to_vec())
                .unwrap_or_else(|| {
                    assets
                        .list()
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|entry| entry["reference"].clone())
                        .collect()
                });
            files::atomic_json(
                &self.path("restore-backup.json"),
                &json!({"version":1,"created":timestamp(),"sourceHash":current.hash,"files":before,"document":saved_document,"cursor":self.index["cursor"],"assets":refs}),
            )?;
        }
        let mut previous = before
            .as_array()
            .unwrap()
            .iter()
            .map(|file| {
                Ok((
                    domain::string(&file["path"])?.to_owned(),
                    file["hash"].clone(),
                ))
            })
            .collect::<Result<serde_json::Map<_, _>>>()?;
        let mut target = record["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|file| {
                Ok((
                    domain::string(&file["path"])?.to_owned(),
                    file["hash"].clone(),
                ))
            })
            .collect::<Result<serde_json::Map<_, _>>>()?;
        previous.insert("document.json".into(), json!(saved_document));
        target.insert(
            "document.json".into(),
            json!(self.put((serde_json::to_string_pretty(document)? + "\n").as_bytes())?),
        );
        let mut paths = previous.keys().cloned().collect::<Vec<_>>();
        paths.extend(
            target
                .keys()
                .filter(|name| !previous.contains_key(*name))
                .cloned(),
        );
        let changes = paths
            .iter()
            .map(|path| json!({"path":path,"before":previous.get(path),"after":target.get(path)}))
            .collect::<Vec<_>>();
        let mut next = self.index.clone();
        next["revision"] = json!(self.index["revision"].as_u64().unwrap_or(0) + 1);
        next["cursor"] = json!(id);
        let pending = json!({"version":1,"target":id,"changes":changes,"indexHash":self.index_hash,"nextIndex":next});
        files::atomic_json(&self.path("restore.json"), &pending)?;
        self.apply_journal(&pending)?;
        Ok(json!({"id":id,"backup":true}))
    }
    pub fn export_backup(&self, destination: &Path, assets: &Assets) -> Result<Value> {
        if !destination.is_absolute()
            || destination == self.root
            || destination.starts_with(&self.root)
        {
            bail!("Export recovery work outside the current project");
        }
        let record = files::json(&self.path("restore-backup.json"))
            .context("No uncheckpointed pre-restore work is retained")?;
        let files = record["files"]
            .as_array()
            .context("Invalid recovery work")?;
        let originals = record["assets"]
            .as_array()
            .context("Invalid recovery originals")?
            .iter()
            .map(|reference| Ok((reference.clone(), assets.read(reference)?.0)))
            .collect::<Result<Vec<_>>>()?;
        fs::create_dir(destination)?;
        for file in files {
            let path = domain::string(&file["path"])?;
            self.source_path(path)?;
            files::atomic_write(
                &destination.join(path),
                &self.get(domain::string(&file["hash"])?)?,
            )?;
        }
        if let Some(hash) = record["document"].as_str() {
            files::atomic_write(&destination.join("document.json"), &self.get(hash)?)?;
        }
        let mut target = Assets::open(destination)?;
        for (reference, bytes) in originals {
            target.import_attachment(&bytes, domain::string(&reference["name"])?)?;
        }
        Ok(
            json!({"directory":destination,"sourceFiles":files.len(),"historyIncluded":false,"runtimeValidated":false}),
        )
    }
    pub fn collect(
        &self,
        snapshot: &Snapshot,
        document: &Value,
        schema: &Value,
        sources: &[Value],
        pinned: &[Value],
        assets: &mut Assets,
    ) -> Result<Value> {
        let mut keep = HashSet::new();
        let mut retained = pinned
            .iter()
            .map(|reference| reference["$asset"].as_str().unwrap().to_owned())
            .collect::<HashSet<_>>();
        fn hold(
            record: &Value,
            keep: &mut HashSet<String>,
            retained: &mut HashSet<String>,
        ) -> Result<()> {
            for file in record["files"].as_array().into_iter().flatten() {
                let hash = domain::string(&file["hash"])?;
                keep.insert(hash.into());
                retained.insert(hash.into());
            }
            for asset in record["assets"].as_array().into_iter().flatten() {
                if let Some(hash) = asset["object"].as_str() {
                    keep.insert(hash.into());
                }
                let reference = asset.get("reference").unwrap_or(asset);
                retained.insert(domain::string(&reference["$asset"])?.into());
            }
            if let Some(hash) = record["document"].as_str() {
                keep.insert(hash.into());
            }
            Ok(())
        }
        for entry in self.index["entries"].as_array().unwrap() {
            hold(
                &self.record(domain::string(&entry["id"])?)?,
                &mut keep,
                &mut retained,
            )?;
        }
        for name in ["recovery.json", "preview.json", "restore-backup.json"] {
            match fs::read(self.path(name)) {
                Ok(bytes) => {
                    let record: Value = serde_json::from_slice(&bytes)?;
                    hold(&record, &mut keep, &mut retained)?;
                    if record.get("schema").is_some() && record["document"].is_object() {
                        for reference in
                            domain::library::retained(&record["document"], &record["schema"], &[])?
                        {
                            retained.insert(domain::string(&reference["$asset"])?.into());
                        }
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
        }
        if self.pending() || self.path("activation.json").exists() {
            bail!("Cannot collect during an unfinished transaction");
        }
        for file in snapshot.files.iter() {
            keep.insert(files::hash(&file.bytes));
        }
        for reference in domain::library::retained(document, schema, sources)? {
            retained.insert(domain::string(&reference["$asset"])?.into());
        }
        keep.extend(retained.iter().cloned());
        if Snapshot::read(&self.root)?.hash != snapshot.hash {
            bail!("Source changed during collection; no sweep was performed");
        }
        let mut removed = 0;
        for entry in fs::read_dir(self.path("objects"))? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if valid_hash(&name) && !keep.contains(&name) {
                fs::remove_file(entry.path())?;
                removed += 1;
            }
        }
        for entry in fs::read_dir(self.path("checkpoints"))? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.ends_with(".json")
                && !self.index["entries"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|entry| name == format!("{}.json", entry["id"].as_str().unwrap()))
            {
                fs::remove_file(entry.path())?;
            }
        }
        let removed_assets = assets.collect(&retained)?;
        Ok(json!({"removedObjects":removed,"removedAssets":removed_assets}))
    }
}
