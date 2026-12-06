use super::{commands, document, number, object, selection, string};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::collections::HashSet;

pub fn apply(
    document: &Value,
    schema: &Value,
    request: &Value,
    operations: &Value,
    control: Option<&str>,
) -> Result<Value> {
    document::validate(document, schema)?;
    if request["expectedRevision"] != document["revision"] {
        bail!("Component edit version changed");
    }
    let root = string(&request["instanceId"])?;
    let time = number(&request["time"])?;
    if time < 0.0
        || time > number(&document["settings"]["duration"])?
        || document["instances"].get(root).is_none()
    {
        bail!("Invalid component edit target/time");
    }
    let component = string(&document["instances"][root]["componentId"])?;
    let bindings = control
        .map(|control| {
            schema["components"][component]["controls"]
                .get(control)
                .context("Unknown component control")
                .and_then(|metadata| {
                    metadata["parameters"]
                        .as_array()
                        .context("Invalid control bindings")
                })
        })
        .transpose()?;
    let mut allowed = HashSet::new();
    let mut pending = vec![root.to_owned()];
    while let Some(id) = pending.pop() {
        if !allowed.insert(id.clone()) {
            continue;
        }
        let instance = &document["instances"][&id];
        if id!=root||bindings.is_none(){for child in crate::attached::references(instance){pending.push(string(&child["$instance"])?.into());}}
        for (name, field) in
            object(&schema["components"][string(&instance["componentId"])?]["parameters"])?
        {
            if id == root
                && bindings.is_some_and(|bindings| !bindings.iter().any(|binding| binding == name))
            {
                continue;
            }
            if field["kind"] == "component" {
                pending.push(string(&instance["values"][name]["$instance"])?.into());
            }
            if field["kind"] == "component-list" {
                for reference in instance["values"][name].as_array().unwrap() {
                    pending.push(string(&reference["$instance"])?.into());
                }
            }
        }
    }
    let check = |id: &Value, parameter: Option<&Value>| -> Result<()> {
        let id = string(id)?;
        if !allowed.contains(id) {
            bail!("Component operation escapes its owned scope");
        }
        if let Some(parameter) = parameter {
            let name = string(parameter)?;
            if id == root
                && bindings.is_some_and(|bindings| !bindings.iter().any(|binding| binding == name))
            {
                bail!("Control operation targets an unbound parameter");
            }
        }
        Ok(())
    };
    let operations = operations
        .as_array()
        .filter(|operations| operations.len() <= 128)
        .context("Component must return at most 128 semantic operations")?;
    let mut normalized = Vec::new();
    for operation in operations {
        object(operation)?;
        if ["expectedRevision", "expectedBuildId", "origin"]
            .iter()
            .any(|key| operation.get(*key).is_some())
        {
            bail!("Invalid component operation/version override");
        }
        let mut operation = operation.clone();
        let kind = string(&operation["type"])?.to_owned();
        match kind.as_str() {
            "edit" | "keyframe/set" | "keyframe/remove" | "keyframe/edit" | "keyframe/loop"
            | "geometry" | "effects" | "table" | "sequence" => {
                if operation["instanceId"].is_null() {
                    operation["instanceId"] = json!(root);
                }
                if operation["channel"]=="time-remap"&&bindings.is_some()&&operation["instanceId"]==root{bail!("A parameter control cannot change its own instance timing");}
                check(&operation["instanceId"], operation.get("parameter"))?;
                if operation.get("time").is_none()
                    && [
                        "edit",
                        "keyframe/set",
                        "keyframe/remove",
                        "geometry",
                        "effects",
                    ]
                    .contains(&kind.as_str())
                {
                    operation["time"] = json!(time);
                }
            }
            "keyframes/selection" => {
                let targets = if operation["operation"] == "paste" { selection::paste_targets(&operation)? } else { selection::resolve(document, schema, &operation)? };
                for key in targets {
                    if key["channel"]=="time-remap"&&bindings.is_some()&&key["instanceId"]==root{bail!("A parameter control cannot change its own instance timing");}
                    check(&key["instanceId"], key.get("parameter"))?;
                }
                if operation.get("time").is_none() && operation["operation"] != "paste" {
                    operation["time"] = json!(time);
                }
            }
            "list" => {
                if operation["ownerId"].is_null() {
                    operation["ownerId"] = json!(root);
                }
                check(&operation["ownerId"], operation.get("parameter"))?;
            }
            "timing" | "time-remap" | "time-remap/stretch" | "time-remap/retime" => {
                check(&operation["instanceId"], None)?;
                if bindings.is_some() && operation["instanceId"] == root {
                    bail!("A parameter control cannot change its own instance timing");
                }
            }
            "stagger" => {
                for id in operation["instanceIds"]
                    .as_array()
                    .context("Stagger requires instance IDs")?
                {
                    check(id, None)?;
                    if bindings.is_some() && *id == root {
                        bail!("Control timing scope violation");
                    }
                }
            }
            "reset" => {
                if operation.get("settings").is_some() {
                    bail!("Component edits cannot reset project settings");
                }
                if let Some(parameters) = operation.get_mut("parameters") {
                    for target in parameters.as_array_mut().context("Invalid reset targets")? {
                        object(target)?;
                        if target["instanceId"].is_null() {
                            target["instanceId"] = json!(root);
                        }
                        check(&target["instanceId"], target.get("parameter"))?;
                    }
                }
                if let Some(timings) = operation.get("timings") {
                    for id in timings.as_array().context("Invalid reset timing targets")? {
                        check(id, None)?;
                        if bindings.is_some() && *id == root {
                            bail!("Control timing scope violation");
                        }
                    }
                }
            }
            _ => bail!("Unsupported component operation: {kind}"),
        }
        normalized.push(operation);
    }
    if normalized.is_empty() {
        return Ok(document.clone());
    }
    commands::apply(
        document,
        schema,
        "batch",
        &json!({"expectedRevision":request["expectedRevision"],"operations":normalized}),
    )
}
