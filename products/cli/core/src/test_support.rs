use crate::host::{
    exports::{ExportInputs, Exports},
    workspace,
};
use anyhow::Result;
use serde_json::{json, Value};
use std::{
    fs,
    io::{Cursor, Write},
    path::{Path, PathBuf},
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

pub(crate) fn tmp_base(subdir: &str) -> Result<PathBuf> {
    let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../.tmp");
    let path = if subdir.is_empty() {
        base
    } else {
        base.join(subdir)
    };
    fs::create_dir_all(&path)?;
    Ok(path)
}

pub(crate) fn tmp_dir(subdir: &str) -> Result<tempfile::TempDir> {
    Ok(tempfile::tempdir_in(tmp_base(subdir)?)?)
}

pub(crate) fn private_tmp_dir(subdir: &str) -> tempfile::TempDir {
    let directory = tmp_dir(subdir).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700)).unwrap();
    }
    crate::platform::private_directory(directory.path()).unwrap();
    directory
}

pub(crate) fn export_snapshot(fps: u64) -> Value {
    json!({"document":{"settings":{"width":64,"height":48,"fps":fps,"duration":1}}})
}

pub(crate) fn export_upload(
    exports: &mut Exports,
    snapshot: Value,
    format: &str,
    kind: &str,
    bytes: &[u8],
) -> Result<(String, PathBuf)> {
    let state = exports.begin(
        snapshot,
        &json!({"format": format}),
        &Value::Null,
        &json!({"kind": kind}),
        ExportInputs::default(),
    )?;
    let id = state["id"].as_str().unwrap().to_owned();
    exports.claim(&id, "runner")?;
    let (path, _) = exports.begin_upload(&id, "runner")?;
    fs::write(&path, bytes)?;
    exports.end_upload(&id, Some(path.clone()))?;
    Ok((id, path))
}

pub(crate) fn export_completed(
    exports: &mut Exports,
    snapshot: Value,
    format: &str,
    kind: &str,
    bytes: &[u8],
) -> Result<(String, PathBuf)> {
    let (id, path) = export_upload(exports, snapshot, format, kind, bytes)?;
    exports.finish(&id, &json!({"status":"completed","cleaned":true}), Ok(()))?;
    Ok((id, path))
}

pub(crate) fn attachment(client: &str, epoch: u64) -> Value {
    json!({
        "clientId": client,
        "attachmentId": uuid::Uuid::new_v4().to_string(),
        "attachmentEpoch": epoch,
    })
}

pub(crate) fn init_project(root: &Path, kind: &str) -> Result<()> {
    if kind == "standard" {
        workspace::initialize_standard(root)
    } else {
        workspace::initialize(root, root.parent().unwrap_or(root), Some("0.0.23"))?;
        fs::write(root.join("pnpm-lock.yaml"), "lockfileVersion: '9.0'\n")?;
        Ok(())
    }
}

pub(crate) fn write_zip<'a>(
    entries: impl IntoIterator<Item = (&'a str, &'a [u8])>,
) -> Result<Vec<u8>> {
    let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
    for (path, bytes) in entries {
        archive.start_file(
            path,
            SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
        )?;
        archive.write_all(bytes)?;
    }
    Ok(archive.finish()?.into_inner())
}
