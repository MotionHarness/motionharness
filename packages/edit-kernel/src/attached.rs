//! Host-owned content shares instance identity, ownership and lifecycle with sounds.
//! Keep the existing sound storage readable; visual elements have an explicit mount.
use crate::{commands, object, string};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};

pub const FIELDS: [&str; 2] = ["sounds", "elements"];

pub fn references(instance: &Value) -> impl Iterator<Item = &Value> {
    FIELDS.into_iter().flat_map(|field| instance[field].as_array().into_iter().flatten())
}

pub fn owner(document: &Value, id: &str) -> Result<(String, &'static str)> {
    for (parent, instance) in object(&document["instances"])? {
        for field in FIELDS {
            if instance[field].as_array().is_some_and(|refs| refs.iter().any(|r| r["$instance"] == id)) {
                return Ok((parent.clone(), field));
            }
        }
    }
    bail!("This instance is owned by author props; use its component list to change ownership")
}

pub fn attach(document: &mut Value, parent: &str, id: &str, field: &str) -> Result<()> {
    let instance = document["instances"].get_mut(parent).context("Unknown content owner")?;
    if instance.get(field).is_none() { instance[field] = json!([]); }
    instance[field].as_array_mut().context("Invalid content ownership")?.push(json!({"$instance":id}));
    Ok(())
}

pub fn detach(document: &mut Value, parent: &str, id: &str, field: &str) {
    let refs = document["instances"][parent][field].as_array_mut().unwrap();
    refs.retain(|r| r["$instance"] != id);
    if refs.is_empty() { document["instances"][parent].as_object_mut().unwrap().shift_remove(field); }
}

pub fn remove(document: &mut Value, schema: &Value, id: &str) -> Result<()> {
    let (parent, field) = owner(document, id)?;
    detach(document, &parent, id, field);
    let mut pending = vec![id.to_owned()];
    while let Some(id) = pending.pop() {
        pending.extend(commands::children(document, schema, &id)?);
        document["instances"].as_object_mut().unwrap().shift_remove(&id);
    }
    let retained: std::collections::HashSet<_> = object(&document["instances"])?.keys().cloned().collect();
    if let Some(order) = document.get_mut("layerOrder").and_then(Value::as_array_mut) {
        order.retain(|entry| retained.contains(entry.as_str().unwrap()));
    }
    Ok(())
}

pub fn duplicate(document: &mut Value, schema: &Value, id: &str) -> Result<()> {
    let (parent, field) = owner(document, id)?;
    let copy = commands::copy_instance(document, schema, id)?;
    attach(document, &parent, string(&copy)?, field)?;
    if field == "elements" {
        if let Some(order) = document.get_mut("layerOrder").and_then(Value::as_array_mut) { order.insert(0, copy); }
    }
    Ok(())
}
