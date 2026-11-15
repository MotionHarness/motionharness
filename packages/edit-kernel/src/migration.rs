use super::{document, number, object, string, uuid};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

fn children(document: &Value, schema: &Value, id: &str) -> Result<Vec<String>> {
    let instance = &document["instances"][id];
    let mut ids = Vec::new();
    for (name, field) in
        object(&schema["components"][string(&instance["componentId"])?]["parameters"])?
    {
        if let Some(value) = instance["values"].get(name) {
            if field["kind"] == "component" {
                ids.push(string(&value["$instance"])?.into());
            }
            if field["kind"] == "component-list" {
                for child in value.as_array().context("Invalid component list")? {
                    ids.push(string(&child["$instance"])?.into());
                }
            }
        }
    }
    for child in crate::attached::references(instance){ids.push(string(&child["$instance"])?.into());}
    Ok(ids)
}
fn remove_field(
    result: &mut Value,
    previous: &Value,
    id: &str,
    name: &str,
    renames: &HashMap<String, String>,
) -> Result<()> {
    let instance = &result["instances"][id];
    let component = string(&instance["componentId"])?;
    let old = renames
        .get(&format!("{component}:{name}"))
        .map(String::as_str)
        .unwrap_or(name);
    let field = &previous["components"][component]["parameters"][old];
    let value = &instance["values"][name];
    let mut remove = Vec::new();
    if field["kind"] == "component" && !value.is_null() {
        remove.push(string(&value["$instance"])?.to_owned());
    }
    if field["kind"] == "component-list" {
        for child in value.as_array().into_iter().flatten() {
            remove.push(string(&child["$instance"])?.to_owned());
        }
    }
    while let Some(child) = remove.pop() {
        remove.extend(children(result, previous, &child)?);
        result["instances"]
            .as_object_mut()
            .unwrap()
            .shift_remove(&child);
        if let Some(order) = result.get_mut("layerOrder").and_then(Value::as_array_mut) {
            order.retain(|item| item != &child);
        }
    }
    let instance = &mut result["instances"][id];
    instance["values"]
        .as_object_mut()
        .unwrap()
        .shift_remove(name);
    instance["tracks"]
        .as_object_mut()
        .unwrap()
        .shift_remove(name);
    clear_driver(instance, name);
    Ok(())
}
fn clear_driver(instance: &mut Value, name: &str) {
    if let Some(drivers) = instance.get_mut("drivers").and_then(Value::as_object_mut) {
        drivers.shift_remove(name);
        if drivers.is_empty() {
            instance.as_object_mut().unwrap().shift_remove("drivers");
        }
    }
}
pub fn initialize_field(result: &mut Value, schema: &Value, id: &str, name: &str) -> Result<()> {
    let component = string(&result["instances"][id]["componentId"])?.to_owned();
    let field = &schema["components"][&component]["parameters"][name];
    if field.is_null() {
        bail!("New parameter missing: {component}.{name}");
    }
    if component==crate::audio::COMPONENT {
        if let Some(default)=field.get("default"){result["instances"][id]["values"][name]=default.clone();}
        clear_driver(&mut result["instances"][id],name);return Ok(());
    }
    let mut local_schema = schema.clone();
    local_schema["rootComponentId"] = json!(component);
    local_schema["settings"] = result["settings"].clone();
    let defaults = document::create(&local_schema, &json!({}))?;
    let root = string(&defaults["rootInstanceId"])?;
    let source = &defaults["instances"][root];
    let mut retain = Vec::new();
    if field["kind"] == "component" {
        retain.push(string(&source["values"][name]["$instance"])?.to_owned());
    }
    if field["kind"] == "component-list" {
        for child in source["values"][name].as_array().unwrap() {
            retain.push(string(&child["$instance"])?.to_owned());
        }
    }
    retain.reverse();
    while let Some(child) = retain.pop() {
        if result["instances"].get(&child).is_some() {
            bail!("Instance identity collision during migration");
        }
        retain.extend(children(&defaults, schema, &child)?.into_iter().rev());
        result["instances"][&child] = defaults["instances"][&child].clone();
    }
    let instance = &mut result["instances"][id];
    clear_driver(instance, name);
    instance["values"][name] = source["values"][name].clone();
    if let Some(track) = source["tracks"].get(name) {
        instance["tracks"][name] = track.clone();
    }
    Ok(())
}
fn has_output(schema: &Value, component: &str, name: &str) -> bool {
    schema["components"][component]["outputs"]
        .as_object()
        .is_some_and(|outputs| outputs.values().any(|output| output["parameter"] == name))
}
fn convert(value: &Value, target: &str) -> Result<Value> {
    if value.is_object() || value.is_array() {
        bail!("Object conversion requires an explicit reset or structural migration");
    }
    if target == "text" {
        if let Some(text) = value.as_str() {
            return Ok(json!(text));
        }
        let mut value = value.clone();
        super::normalize_numbers(&mut value);
        return Ok(json!(serde_json::to_string(&value)?));
    }
    if target == "number" {
        let converted = match value {
            Value::Bool(_) => bail!("Cannot convert this value to a number"),
            Value::Null => 0.0,
            Value::String(text) => {
                let text = text.trim();
                if text.is_empty() {
                    bail!("Cannot convert this value to a number");
                }
                if let Some(digits) = text.strip_prefix("0x").or_else(|| text.strip_prefix("0X")) {
                    u64::from_str_radix(digits, 16)? as f64
                } else if let Some(digits) =
                    text.strip_prefix("0b").or_else(|| text.strip_prefix("0B"))
                {
                    u64::from_str_radix(digits, 2)? as f64
                } else if let Some(digits) =
                    text.strip_prefix("0o").or_else(|| text.strip_prefix("0O"))
                {
                    u64::from_str_radix(digits, 8)? as f64
                } else {
                    text.parse::<f64>()?
                }
            }
            _ => number(value)?,
        };
        if !converted.is_finite() {
            bail!("Cannot convert this value to a number");
        }
        return Ok(json!(converted));
    }
    if value.is_boolean() {
        return Ok(value.clone());
    }
    if value == "true" || value == "false" {
        return Ok(json!(value == "true"));
    }
    bail!("Cannot convert this value to a boolean")
}

pub fn reconcile(
    document: &Value,
    previous: &Value,
    next: &Value,
    operations: &[Value],
) -> Result<Value> {
    if crate::standard::is_standard(document) || crate::standard::is_standard(next) { return crate::standard::reconcile(document, previous, next, operations); }
    document::validate(document, previous)?;
    if previous["id"] != next["id"] || previous["rootComponentId"] != next["rootComponentId"] {
        bail!("Changing composition/root identity requires an explicit structural migration");
    }
    let mut result = document.clone();
    super::document::initialize_names(&mut result, previous)?;
    let mut acknowledged = HashSet::new();
    let mut renames: HashMap<String, String> = HashMap::new();
    for operation in operations {
        let component = string(&operation["componentId"])?;
        if previous["components"].get(component).is_none()
            || next["components"].get(component).is_none()
        {
            bail!("Unknown migration component: {component}");
        }
        let ids = object(&result["instances"])?
            .iter()
            .filter(|(_, instance)| instance["componentId"] == component)
            .map(|(id, _)| id.clone())
            .collect::<Vec<_>>();
        let mode = string(&operation["operation"])?;
        if mode == "split" {
            let name = string(&operation["parameter"])?;
            let source = &previous["components"][component]["parameters"][name];
            let targets = object(&operation["targets"])?;
            if !matches!(
                source["kind"].as_str(),
                Some("number" | "transform" | "geometry")
            ) || next["components"][component]["parameters"]
                .get(name)
                .is_some()
                || targets.is_empty()
            {
                bail!(
                    "Split requires a removed numeric or geometry parameter and explicit targets"
                );
            }
            for (target, projection) in targets {
                let field = &next["components"][component]["parameters"][target];
                let scale = projection
                    .get("scale")
                    .map(number)
                    .transpose()?
                    .unwrap_or(1.0);
                let offset = projection
                    .get("offset")
                    .map(number)
                    .transpose()?
                    .unwrap_or(0.0);
                if field["kind"] != "number" {
                    bail!("Invalid numeric split target: {target}");
                }
                for id in &ids {
                    let instance = &mut result["instances"][id];
                    if has_output(previous, component, name)
                        && instance["drivers"][name] != "keyframes"
                    {
                        bail!("Bake computed output before splitting it");
                    }
                    if instance["tracks"].get(target).is_some()
                        || instance["values"].get(target).is_some()
                            && projection["addToValue"] != true
                    {
                        bail!("Split would overwrite an existing parameter: {target}");
                    }
                    let base = if projection["addToValue"] == true {
                        instance["values"]
                            .get(target)
                            .map(number)
                            .transpose()?
                            .unwrap_or(0.0)
                    } else {
                        0.0
                    };
                    let project = |value: &Value| -> Result<Value> {
                        let value = if let Some(axis) = projection["axis"].as_str() {
                            &value[axis]
                        } else {
                            value
                        };
                        Ok(json!(base + number(value)? * scale + offset))
                    };
                    instance["values"][target] = project(&instance["values"][name])?;
                    if let Some(track) = instance["tracks"].get(name).cloned() {
                        let mut track = track;
                        for key in track["keyframes"].as_array_mut().unwrap() {
                            key["id"] = uuid();
                            key["value"] = project(&key["value"])?;
                        }
                        instance["tracks"][target] = track;
                    }
                }
                acknowledged.insert(format!("{component}:{target}"));
            }
            for id in ids {
                remove_field(&mut result, previous, &id, name, &renames)?;
            }
            continue;
        }
        if mode == "rename" {
            let from = string(&operation["from"])?;
            let to = string(&operation["to"])?;
            if previous["components"][component]["parameters"]
                .get(from)
                .is_none()
                || next["components"][component]["parameters"]
                    .get(to)
                    .is_none()
                || from == to
            {
                bail!("Invalid parameter rename");
            }
            for id in ids {
                let instance = &mut result["instances"][&id];
                if instance["values"].get(from).is_none() || instance["values"].get(to).is_some() {
                    bail!("Rename would overwrite a value: {component}.{to}");
                }
                for section in ["values", "tracks", "drivers"] {
                    if let Some(values) = instance.get_mut(section).and_then(Value::as_object_mut) {
                        if let Some(value) = values.shift_remove(from) {
                            values.insert(to.into(), value);
                        }
                    }
                }
            }
            renames.insert(format!("{component}:{to}"), from.into());
            continue;
        }
        let name = string(&operation["parameter"])?;
        let old = renames
            .get(&format!("{component}:{name}"))
            .map(String::as_str)
            .unwrap_or(name);
        if previous["components"][component]["parameters"]
            .get(old)
            .is_none()
        {
            bail!("Unknown previous parameter: {name}");
        }
        match mode {
            "drop" => {
                if next["components"][component]["parameters"]
                    .get(name)
                    .is_some()
                {
                    bail!("A dropped parameter must also be removed from the source contract");
                }
                for id in &ids {
                    remove_field(&mut result, previous, id, name, &renames)?;
                }
            }
            "reset" => {
                for id in &ids {
                    remove_field(&mut result, previous, id, name, &renames)?;
                    initialize_field(&mut result, next, id, name)?;
                }
            }
            "convert" => {
                let target = string(&operation["to"])?;
                if next["components"][component]["parameters"][name]["kind"] != target {
                    bail!("Conversion must match the new parameter type");
                }
                for id in &ids {
                    let instance = &mut result["instances"][id];
                    instance["values"][name] = convert(&instance["values"][name], target)?;
                    if let Some(track) = instance["tracks"].get_mut(name) {
                        for frame in track["keyframes"].as_array_mut().unwrap() {
                            frame["value"] = convert(&frame["value"], target)?;
                        }
                    }
                }
            }
            "accept" => {
                for id in &ids {
                    let instance = &mut result["instances"][id];
                    if !has_output(next, component, name) {
                        clear_driver(instance, name);
                    } else if instance["tracks"].get(name).is_some() {
                        if instance.get("drivers").is_none() {
                            instance["drivers"] = json!({});
                        }
                        instance["drivers"][name] = json!("keyframes");
                    }
                }
            }
            _ => bail!("Unknown migration operation"),
        }
        acknowledged.insert(format!("{component}:{name}"));
    }
    let ids = object(&result["instances"])?
        .keys()
        .cloned()
        .collect::<Vec<_>>();
    for id in ids {
        let instance = &result["instances"][&id];
        let component = string(&instance["componentId"])?.to_owned();
        let contract = next["components"]
            .get(&component)
            .with_context(|| format!("Migration required: component {component} was removed"))?;
        for name in object(&instance["values"])?.keys() {
            let current = contract["parameters"].get(name).with_context(|| {
                format!("Migration required: removed or renamed parameter {component}.{name}")
            })?;
            let old_name = renames
                .get(&format!("{component}:{name}"))
                .map(String::as_str)
                .unwrap_or(name);
            if let Some(old) = previous["components"][&component]["parameters"].get(old_name) {
                let changed = ["kind", "componentId", "identity"]
                    .iter()
                    .any(|key| old.get(*key) != current.get(*key))
                    || super::values::asset_accept_key(&old["accept"])
                        != super::values::asset_accept_key(&current["accept"])
                    || has_output(previous, &component, old_name)
                        != has_output(next, &component, name)
                    || old["kind"] == "table"
                        && old["columns"].as_object().is_some_and(|columns| {
                            columns.iter().any(|(key, column)| {
                                column["kind"] != current["columns"][key]["kind"]
                            })
                        });
                if changed && !acknowledged.contains(&format!("{component}:{name}")) {
                    bail!("Migration required: meaning or type changed for {component}.{name}");
                }
            }
        }
        let missing = object(&contract["parameters"])?
            .keys()
            .filter(|name| instance["values"].get(*name).is_none())
            .cloned()
            .collect::<Vec<_>>();
        for name in missing {
            initialize_field(&mut result, next, &id, &name)?;
        }
    }
    if object(&result["instances"])?.values().any(|instance|next["components"][instance["componentId"].as_str().unwrap()]["audio"].is_object()||instance.get("timeRemap").is_some()) {crate::time_remap::upgrade_version(&mut result);}
    crate::markers::prune_removed(document,&mut result);
    crate::audio::synchronize(&mut result,next)?;
    super::normalize_numbers(&mut result);
    if result != *document {
        result["revision"] = json!((number(&document["revision"])? + 1.0) as u64);
    }
    document::validate(&result, next)?;
    Ok(result)
}
