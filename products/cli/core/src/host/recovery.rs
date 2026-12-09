pub use mh_project_store::recovery::{document_hash, verified_document_stamp, Recovery};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::{
        files,
        workspace::{Snapshot, SourceFile},
    };
    use anyhow::{Context, Result};
    use serde_json::json;
    use std::{fs, path::PathBuf};

    #[test]
    fn export_document_check_rejects_replaced_changed_and_missing_bytes() -> Result<()> {
        let root = tempfile::tempdir()?;
        let file = root.path().join("document.json");
        let expected = files::hash(b"abc");
        fs::write(&file, b"abc")?;
        let first = verified_document_stamp(root.path(), &expected, None)?;
        assert!(first.is_some());
        let modified = fs::metadata(&file)?.modified()?;
        fs::write(&file, b"xyz")?;
        fs::File::options()
            .write(true)
            .open(&file)?
            .set_times(fs::FileTimes::new().set_modified(modified))?;
        assert!(verified_document_stamp(root.path(), &expected, first)?.is_none());
        fs::remove_file(&file)?;
        assert!(verified_document_stamp(root.path(), &expected, first)?.is_none());
        fs::write(&file, b"abc")?;
        assert!(verified_document_stamp(root.path(), &expected, first)?.is_some());
        Ok(())
    }

    #[test]
    fn replays_pro_navigation_after_an_auto_removed_marker_has_already_been_saved() -> Result<()> {
        let root = tempfile::tempdir()?;
        let destination = tempfile::tempdir()?;
        fs::write(destination.path().join("mh.json"), "{}")?;
        let recovery = Recovery::open(root.path())?;
        let snapshot = Snapshot::from_files(Vec::new())?;
        let before = json!({"revision":1,"timeMarkers":{"note":{"requestVersion":1}}});
        let after = json!({"revision":2,"timeMarkers":{}});
        let baseline = recovery.commit(&snapshot, &json!({}), &before, None, false)?;
        let link = json!({"version":1,"sourceProject":root.path(),"directory":destination.path(),
            "requests":[{"id":"note","requestVersion":1}]});
        fs::create_dir(recovery.path("pro-handoff.json"))?;
        assert!(recovery
            .commit_with_handoff(
                &snapshot,
                &json!({}),
                &after,
                Some(&baseline),
                false,
                Some(link)
            )
            .is_err());
        assert_eq!(files::json(&root.path().join("document.json"))?, after);
        assert!(recovery.path("activation.json").is_file());
        fs::remove_dir(recovery.path("pro-handoff.json"))?;
        Recovery::open(root.path())?;
        let receipt =
            crate::pro_handoff::read(root.path(), &after)?.context("Lost Pro continuation")?;
        assert_eq!(receipt["directory"], json!(destination.path()));
        assert!(!recovery.path("activation.json").exists());
        Ok(())
    }

    #[test]
    fn activation_replays_each_durable_prefix_without_overwriting_offline_edits() -> Result<()> {
        let temporary =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../.tmp/recovery-tests");
        fs::create_dir_all(&temporary)?;
        let paths = [
            "mh.json",
            "document.json",
            ".mh/recovery.json",
            ".mh/preview.json",
            ".mh/pro-handoff.json",
        ];
        for prefix in 0..=paths.len() {
            for conflict in [None, Some("mh.json"), Some("document.json")] {
                let root = tempfile::tempdir_in(&temporary)?;
                let before_config = json!({"audio": [{"start": 0}]});
                let after_config = json!({"audio": [{"start": 1}]});
                let before_document = json!({"revision": 1});
                let after_document = json!({"revision": 2});
                files::atomic_json(&root.path().join("mh.json"), &before_config)?;
                files::atomic_json(&root.path().join("document.json"), &before_document)?;
                let recovery = Recovery::open(root.path())?;
                let config_bytes = serde_json::to_string_pretty(&after_config)? + "\n";
                let document_bytes = serde_json::to_string_pretty(&after_document)? + "\n";
                let snapshot = Snapshot::from_files(vec![SourceFile {
                    path: "mh.json".into(),
                    bytes: config_bytes.as_bytes().to_vec(),
                }])?;
                let record = recovery.prepare(&snapshot, &after_config, &after_document)?;
                let handoff = json!({"version": 1, "committed": true, "requests": [{"id": "note", "requestVersion": 1}]});
                let pending = json!({"version": 1, "expectedHash": document_hash(root.path())?,
                    "documentHash": files::hash(document_bytes.as_bytes()), "documentBytes": document_bytes,
                    "record": record, "validated": true, "proHandoff": handoff,
                    "config": {"expectedHash": files::hash(&fs::read(root.path().join("mh.json"))?),
                        "hash": files::hash(config_bytes.as_bytes()), "bytes": config_bytes}});
                files::atomic_json(&recovery.path("activation.json"), &pending)?;
                let values = [&after_config, &after_document, &record, &record, &handoff];
                for index in 0..prefix {
                    files::atomic_json(&root.path().join(paths[index]), values[index])?;
                }
                drop(recovery);
                if let Some(path) = conflict {
                    fs::write(root.path().join(path), b"unrelated offline edit")?;
                    let before = paths.map(|path| fs::read(root.path().join(path)).ok());
                    assert!(
                        Recovery::open(root.path()).is_err(),
                        "prefix {prefix}, conflict {path}"
                    );
                    assert_eq!(
                        paths.map(|path| fs::read(root.path().join(path)).ok()),
                        before,
                        "a conflict must not apply other files or receipts"
                    );
                    assert_eq!(
                        files::json(&root.path().join(".mh/activation.json"))?,
                        pending
                    );
                } else {
                    let recovered = Recovery::open(root.path())?;
                    recovered.recover()?;
                    for (path, value) in paths.iter().zip(values) {
                        assert_eq!(
                            files::json(&root.path().join(path))?,
                            *value,
                            "prefix {prefix}, {path}"
                        );
                    }
                    assert_eq!(recovered.read(true)?.unwrap().snapshot.hash, snapshot.hash);
                    assert!(!root.path().join(".mh/activation.json").exists());
                }
            }
        }
        Ok(())
    }
}
