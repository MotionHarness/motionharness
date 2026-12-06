//! Delete saved list items/sounds immediately; retain source-owned instances as
//! hidden, versioned user requests until their source structure is removed.
use crate::{commands, markers, object, string};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::collections::HashSet;

pub fn edit(document: &mut Value, schema: &Value, request: &Value) -> Result<()> {
    let ids = request["instanceIds"].as_array().filter(|ids| !ids.is_empty())
        .context("Specify the instanceIds to delete")?;
    let mut selected = HashSet::new();
    let mut ordered = Vec::new();
    for id in ids {
        let id = string(id)?;
        if document["instances"].get(id).is_none() { bail!("Unknown deletion target: {id}"); }
        if document["rootInstanceId"] == id || document["cameraInstanceId"] == id {
            bail!("The project root and camera cannot be deleted");
        }
        if selected.insert(id.to_owned()) { ordered.push(id.to_owned()); }
    }
    let owners = commands::owners(document, schema)?;
    let already_pending: HashSet<_> = document["timeMarkers"].as_object().into_iter()
        .flat_map(|items| items.values()).filter(|marker| markers::is_deletion(marker))
        .filter_map(|marker| marker["target"]["instanceId"].as_str().map(str::to_owned)).collect();
    for id in ordered {
        let mut at = owners.get(&id);
        let mut covered = already_pending.contains(&id);
        while let Some(parent) = at {
            covered |= selected.contains(parent) || already_pending.contains(parent);
            at = owners.get(parent);
        }
        if covered { continue; }
        let owner = owners.get(&id).context("Deletion target has no owner")?;
        if crate::attached::references(&document["instances"][owner]).any(|reference| reference["$instance"] == id) {
            crate::attached::remove(document, schema, &id)?;
            continue;
        }
        let component = string(&document["instances"][owner]["componentId"])?;
        let list = object(&schema["components"][component]["parameters"])?.iter().find_map(|(name, field)| {
            let refs = document["instances"][owner]["values"][name].as_array()?;
            (field["kind"] == "component-list" && refs.iter().any(|reference| reference["$instance"] == id)
                && refs.len() > field["minItems"].as_u64().unwrap_or(0) as usize).then(|| name.clone())
        });
        if let Some(parameter) = list {
            commands::edit_list(document, schema, &json!({"operation":"remove","ownerId":owner,"parameter":parameter,"instanceId":id}))?;
        } else {
            markers::request_deletion(document, schema, &id)?;
        }
    }
    Ok(())
}
