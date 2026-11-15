//! Local navigation between independently saved projects. Authored packages do
//! not contain machine-specific paths; successful handoffs survive annotation cleanup.
use crate::host::files;
use anyhow::{Context, Result};
use serde_json::Value;
use std::path::Path;

pub fn read(root: &Path, document: &Value) -> Result<Option<Value>> {
    let path = root.join(".mh/pro-handoff.json");
    if !path.is_file() { return Ok(None); }
    let value = files::json(&path)?;
    if value["version"] != 1 || value["sourceProject"] != serde_json::json!(root) { return Ok(None); }
    let requests = value["requests"].as_array().context("Invalid Pro handoff requests")?;
    if requests.is_empty() { return Ok(None); }
    for request in requests {
        let id = request["id"].as_str().context("Invalid Pro handoff marker")?;
        if request["requestVersion"].as_u64().is_none_or(|version| version==0) { return Ok(None); }
        let marker = &document["timeMarkers"][id];
        if value["committed"] != true && (marker["intent"]["kind"] != "pro-edit" || marker["requestVersion"] != request["requestVersion"]
            || marker["completion"]["requestVersion"] != request["requestVersion"]) { return Ok(None); }
    }
    let directory = value["directory"].as_str().context("Invalid Pro handoff destination")?;
    if !Path::new(directory).is_absolute() { return Ok(None); }
    // A moved or deleted destination offers no entry and must not block a new handoff.
    if !Path::new(directory).join("mh.json").is_file() { return Ok(None); }
    Ok(Some(value))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn only_completed_current_request_versions_activate_a_local_result() {
        let root=Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/pro-handoff/host-tests").join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(root.join(".mh")).unwrap();
        std::fs::create_dir_all(root.join("pro")).unwrap();
        std::fs::write(root.join("pro/mh.json"),"{}").unwrap();
        let root=std::fs::canonicalize(root).unwrap();
        let record=json!({"version":1,"sourceProject":root,"directory":root.join("pro"),"requests":[{"id":"a","requestVersion":3}],"instanceIds":["title"],"time":1});
        files::atomic_json(&root.join(".mh/pro-handoff.json"),&record).unwrap();
        let mut document=json!({"timeMarkers":{"a":{"intent":{"kind":"pro-edit"},"requestVersion":3}}});
        assert!(read(&root,&document).unwrap().is_none());
        document["timeMarkers"]["a"]["completion"]=json!({"requestVersion":3});
        assert!(read(&root,&document).unwrap().is_some());
        document["timeMarkers"]["a"]["requestVersion"]=json!(4);
        assert!(read(&root,&document).unwrap().is_none());
        document["timeMarkers"]=json!({});
        assert!(read(&root,&document).unwrap().is_none());
        let mut committed=record.clone();committed["committed"]=json!(true);files::atomic_json(&root.join(".mh/pro-handoff.json"),&committed).unwrap();
        assert!(read(&root,&document).unwrap().is_some(),"completed handoff survives clearing its notes");
        std::fs::remove_file(root.join("pro/mh.json")).unwrap();
        assert!(read(&root,&document).unwrap().is_none(),"a moved destination no longer blocks marking or a new handoff");
        std::fs::write(root.join("pro/mh.json"),"{}").unwrap();
        let mut invalid=record;invalid["requests"][0]["requestVersion"]=Value::Null;
        files::atomic_json(&root.join(".mh/pro-handoff.json"),&invalid).unwrap();
        document=json!({"timeMarkers":{"a":{"intent":{"kind":"pro-edit"}}}});
        assert!(read(&root,&document).unwrap().is_none());
        std::fs::remove_dir_all(root).unwrap();
    }
}
