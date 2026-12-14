mod registry;
use super::domain::{self, document, object, string};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::{path::Path, sync::OnceLock};

pub fn project_type(directory: &Path) -> Result<&'static str> {
    for name in ["mh.json", "vmg.json"] {
        let path = directory.join(name);
        match std::fs::read(&path) {
            Ok(bytes) => {
                let config: Value = serde_json::from_slice(&bytes).with_context(|| format!("Cannot read {}", path.display()))?;
                return Ok(if domain::project::project_type(&config)? == "pro" { "pro" } else { "standard" });
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
            Err(error) => return Err(error).with_context(|| format!("Cannot read {}", path.display())),
        }
    }
    Ok("standard")
}

pub fn discovery_project_type(directory: &Path) -> (&'static str, Option<String>) {
    match project_type(directory) {
        Ok(kind) => (kind, None),
        Err(error) => ("standard", Some(format!("{error:#}. Showing common and Standard guidance; repair the project configuration before running project commands."))),
    }
}

fn offline_command(id: &str) -> Option<&'static Value> {
    let id = crate::cli::operation_id(id);
    definitions()["catalog"]["offlineCommands"].as_array()?.iter()
        .find(|command| command["id"].as_str().is_some_and(|name| crate::cli::operation_id(name) == id))
}

fn definitions() -> &'static Value {
    static DATA: OnceLock<Value> = OnceLock::new();
    DATA.get_or_init(registry::build)
}
pub fn command_help(path: &str, standard: bool) -> Option<String> {
    if path == "describe" {
        return Some("Examples:\n  mh describe render\n  mh describe preview\n  mh describe \"marker complete\"\nCLI supplies build and document versions. Marker completion uses the requestVersion returned by marker list.".into());
    }
    let id = crate::cli::operation_id(path);
    let mut definition = definitions()["definitions"].get(id).or_else(|| offline_command(id))?.clone();
    if standard && standard_action(id) { standard_description(&mut definition, id); }
    let description = definition["description"].as_str()?;
    let examples = definition["cliExamples"]
        .as_array()
        .map(|items| items.iter().filter_map(Value::as_str).map(|example| format!("  {example}")).collect::<Vec<_>>())
        .unwrap_or_default();
    if examples.is_empty() {
        return Some(description.to_owned());
    }
    let label = match id {
        "render" => "Examples (output path is positional; options use --json):",
        "studio.control" => "Examples (clientId is optional for one page; otherwise use mh studio sessions to choose it):",
        "studio.seek" | "studio.play" | "studio.pause" => "Examples (--client is optional for one page; otherwise choose an ID from mh studio sessions):",
        "inspect" if !standard => "Examples (optional instance IDs come from mh inspect --view instances):",
        "keyframes.list" => "Examples (optional instance IDs come from mh inspect --view instances):",
        "keyframe.edit" | "keyframes.selection" => "Examples (use instanceId, parameter and keyframeId from mh keyframe list):",
        "time-remap" | "time-stretch" => "Examples (instanceId comes from mh inspect --view instances):",
        _ => "Examples:",
    };
    Some(format!("{description}\n\n{label}\n{}", examples.join("\n")))
}
fn unavailable(reason: &str) -> Value {
    json!({"available":false,"reason":reason})
}
const CHECKPOINT_PREPARING: &str = "Current source is preparing; direct requests require a current runnable version.";
fn cli_checkpoint_preparation(result: &mut Value) {
    if result["id"] == "checkpoint.create" && result["reason"] == CHECKPOINT_PREPARING {
        result["available"] = json!(true);
        result.as_object_mut().unwrap().shift_remove("reason");
        result["warning"] = json!("Checkpoint creation waits for current source preparation; source or migration errors still fail.");
    }
}
fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Number(value) => value.as_f64() != Some(0.0),
        Value::String(value) => !value.is_empty(),
        _ => true,
    }
}
pub fn standard_action(id:&str)->bool {
    offline_command(id).is_some() || matches!(id,"audio.config"|"inspect"|"preview"|"rename"|"edit"|"reset"|"table"|"undo"|"redo"|"reload"|"studio.list"|"studio.control"|"studio.seek"|"studio.play"|"studio.pause"|"markers")
        || id.starts_with("markers.") || id.starts_with("checkpoint.") || id == "render" || id.starts_with("render.")
}
pub fn availability(id: &str, state: Option<&Value>) -> Value {
    if definitions()["definitions"].get(id).is_none() && offline_command(id).is_some() { return json!({"available":true}); }
    let Some(state) = state else {
        if offline_command(id).is_some() { return json!({"available":true}); }
        return unavailable("No active project session. Project commands start it on demand; use mh open for a Studio URL.");
    };
    if id == "audio.config" && state["projectType"] != "standard" { return unavailable("Pro audio uses sound instances and their existing parameter/timing commands"); }
    if state["projectType"] == "standard" {
        if !standard_action(id) {
            return unavailable("This operation requires Pro; Standard edits its scene source directly");
        }
        if matches!(id, "edit" | "reset" | "table") {
            let parameters = state["schema"]
                .get("parameters")
                .and_then(Value::as_object)
                .filter(|parameters| !parameters.is_empty());
            let Some(parameters) = parameters else {
                return unavailable("No parameters are declared in mh.json.");
            };
            if id == "edit" && !parameters.values().any(|field| field["kind"] != "table") {
                return unavailable("No scalar parameters are declared in mh.json; use table import for table parameters.");
            }
            if id == "table" && !parameters.values().any(|field| field["kind"] == "table") {
                return unavailable("No table parameters are declared in mh.json.");
            }
        }
    }
    if matches!(id, "undo" | "redo") && !truthy(&state["undoHistory"][id]) {
        return unavailable(&format!("Nothing to {id} in this session."));
    }
    let locked = truthy(&state["export"]["locked"]);
    if id == "render.cancel" {
        return if locked {
            json!({"available":true})
        } else {
            unavailable("No export is running.")
        };
    }
    if [
        "studio.list",
        "assets.list",
        "assets.usage",
        "render.plan",
        "inspect",
        "checkpoint.list",
        "keyframes.list",
        "audio.context",
        "markers.list",
        "render.status",
    ]
    .contains(&id)
    {
        return json!({"available":true});
    }
    if locked && id == "render" {
        return unavailable("An export is already running; wait for it to finish or cancel it.");
    }
    if state["historyOperation"]["kind"] == "restore" {
        return unavailable("Checkpoint restore is in progress.");
    }
    if matches!(id, "studio.control" | "studio.seek" | "studio.play" | "studio.pause") && !state["studioSessions"].as_array().is_some_and(|views| views.iter().any(|view| view["connected"] == true && view["purpose"] != "capture")) {
        return unavailable(
            "No connected Studio has reported its view. Run mh open --browser; it waits for a connection and a single page returns browser.clientId. Then control the page directly. If multiple pages are connected, use mh studio sessions to choose a clientId.",
        );
    }
    if id == "preview" {
        return if truthy(&state["sourceCurrent"]) {
            json!({"available":true})
        } else {
            json!({"available":true,"warning":"Preview waits for current source preparation and returns its frame, or the source/migration error; it does not capture old source."})
        };
    }
    if id == "checkpoint.recover-work" && state["hasRecoveryWork"] == false {
        return unavailable("No protected pre-restore work is retained.");
    }
    if id == "checkpoint.restore"
        && state["history"]["entries"]
            .as_array()
            .is_none_or(Vec::is_empty)
    {
        return unavailable("No Checkpoint exists.");
    }
    if id == "reload" && !truthy(&state["documentConflict"]["actualHash"]) {
        return unavailable("No reloadable external document change.");
    }
    if id == "migrate" && !truthy(&state["migration"]) {
        return unavailable("No contract migration is pending.");
    }
    if [
        "checkpoint.create",
        "checkpoint.restore",
        "checkpoint.collect",
        "render",
    ]
    .contains(&id)
        && truthy(&state["historyOperation"])
    {
        return unavailable("Another history operation is in progress.");
    }
    if id == "checkpoint.create" && !truthy(&state["sourceCurrent"])
        && !truthy(&state["recovered"]) && !truthy(&state["error"]) && !truthy(&state["documentConflict"]) {
        return unavailable(CHECKPOINT_PREPARING);
    }
    if [
        "component.action",
        "component.control",
        "bake",
        "checkpoint.create",
        "checkpoint.collect",
        "render",
    ]
    .contains(&id)
        && (!truthy(&state["sourceCurrent"])
            || truthy(&state["recovered"])
            || truthy(&state["error"])
            || truthy(&state["documentConflict"]))
    {
        return unavailable("Current work is not a validated runnable version.");
    }
    if id == "checkpoint.collect"
        && (truthy(&state["buildsInFlight"]) || truthy(&state["migration"]))
    {
        return unavailable("Collection requires a stable workspace.");
    }
    if truthy(&state["documentConflict"])
        && ![
            "reload",
            "project.pack",
            "checkpoint.restore",
            "checkpoint.recover-work",
        ]
        .contains(&id)
    {
        return unavailable(
            "External data conflicts with the active document; repair or reload explicitly.",
        );
    }
    json!({"available":true})
}
fn merge(value: &mut Value, change: Value) {
    value
        .as_object_mut()
        .unwrap()
        .extend(change.as_object().unwrap().clone());
}
fn value_schema(field: &Value) -> Value {
    match field["kind"].as_str() {
        Some("select") => {
            json!({"type":"string","enum":field["options"].as_array().into_iter().flatten().filter_map(|option| option.get("value").or_else(|| option.is_string().then_some(option))).collect::<Vec<_>>()})
        }
        Some("number") => {
            let mut value = json!({"type":"number"});
            if matches!(field["basicProperty"].as_str(), Some("anchorX" | "anchorY")) { value["description"] = json!("Local pixels from the layer top-left corner."); }
            for (key, target) in [("min", "minimum"), ("max", "maximum")] {
                if let Some(n) = field.get(key) {
                    value[target] = n.clone();
                }
            }
            value
        }
        Some("boolean") => json!({"type":"boolean"}),
        Some("asset") => {
            json!({"type":"object","properties":{"$asset":{"type":"string","pattern":"^[a-f0-9]{64}$"},"kind":if field["accept"].is_array(){json!({"enum":field["accept"]})}else{json!({"const":field["accept"]})},"name":{"type":"string"}},"required":["$asset","kind","name"],"additionalProperties":false})
        }
        Some("geometry" | "transform") => {
            let geometry = field["kind"] == "geometry";
            let keys = if geometry {
                vec![
                    "x", "y", "width", "height", "anchorX", "anchorY", "rotation", "scaleX",
                    "scaleY",
                ]
            } else {
                vec!["x", "y", "scaleX", "scaleY", "rotation"]
            };
            let mut properties = keys
                .iter()
                .map(|key| (key.to_string(), json!({"type":"number"})))
                .collect::<serde_json::Map<_, _>>();
            let mut required = keys.into_iter().map(str::to_owned).collect::<Vec<_>>();
            if geometry {
                properties.insert(
                    "unit".into(),
                    json!({"type":"string","enum":["px","composition-percent"]}),
                );
                properties.insert("aspectLocked".into(), json!({"type":"boolean"}));
                required.extend(["unit".into(), "aspectLocked".into()]);
            }
            json!({"type":"object","properties":properties,"required":required,"additionalProperties":false})
        }
        _ => json!({"type":"string"}),
    }
}
pub fn describe(id: &str, state: Option<&Value>, target: &Value) -> Result<Value> {
    let mut result = definitions()["definitions"]
        .get(id)
        .or_else(|| offline_command(id))
        .with_context(|| format!("Unknown capability: {id}"))?
        .clone();
    result["id"] = json!(crate::cli::operation_id(id));
    if offline_command(id).is_some() { result["cli"] = json!(crate::cli::syntax_for(id)); }
    if matches!(id, "markers" | "markers.list") {
        let description = result["description"].as_str().unwrap_or("");
        result["description"] = json!(format!("{description} Reuse a complete snapshot for the same project and unchanged userMarkers version, already-read attachments and relevant current frames; read or capture only what is missing. A completion receipt with userMarkers.pendingCount=0 needs no confirming list."));
    }
    if let Some(state) = state { result["projectType"] = state["projectType"].clone(); }
    if state.is_some_and(|state| state["projectType"] == "standard") {
        standard_description(&mut result, id);
    }
    if let Some(kind) = target.get("batchType") {
        if id != "batch" { bail!("--type is only supported by describe batch"); }
        let variant = result["requestSchema"]["properties"]["operations"]["items"]["oneOf"].as_array().unwrap().iter()
            .find(|variant| variant["properties"]["type"]["const"] == *kind)
            .with_context(|| format!("Unknown batch operation type {kind}; use mh describe batch"))?.clone();
        result["requestSchema"]["properties"]["operations"]["items"] = variant.clone();
        result["operationSchema"] = variant;
        result["batchType"] = kind.clone();
    }
    if id == "batch" {
        result["cliInput"] = json!("Provide an array of operations, without version fields. Operations evaluate in order; all save together or none save. Use keyframes/selection scale for simultaneous retiming.");
    }
    merge(&mut result, availability(id, state));
    if id == "preview" {
        let mut time = json!({"type":"number","minimum":0});
        if let Some(state) = state {
            time["maximum"] = state["document"]["settings"]["duration"].clone();
        }
        result["requestSchema"]["properties"]["time"] = time.clone();
        result["requestSchema"]["properties"]["times"]["items"] = time;
    }
    if let Some(state) = state {
        result["expected"] = json!({"expectedRevision":state["document"]["revision"],"expectedBuildId":state["buildId"]});
    }
    if state.is_some_and(|state| state["projectType"] == "standard") && matches!(id, "edit" | "reset" | "table") {
        let state = state.unwrap();
        if target.get("instanceId").is_some() && target.get("parameter").is_some() {
            merge(&mut result, unavailable("Standard parameters have no instance; omit the instance argument."));
            return Ok(result);
        }
        if let Some(name) = target
            .get("parameter")
            .and_then(Value::as_str)
            .or_else(|| target.get("instanceId").and_then(Value::as_str))
        {
            let field = state["schema"]
                .get("parameters")
                .and_then(|parameters| parameters.get(name));
            let Some(field) = field else {
                merge(&mut result, unavailable("Target parameter does not exist."));
                return Ok(result);
            };
            let mut contract = field.clone();
            if contract.get("label").is_none_or(Value::is_null) {
                contract["label"] = json!(name);
            }
            result["target"] = json!({"parameter": name, "contract": contract});
            if id == "edit" {
                if field["kind"] == "table" {
                    merge(&mut result, unavailable("This operation is not supported by the selected parameter contract."));
                    return Ok(result);
                }
                if result["requestSchema"]["properties"].get("value").is_some() {
                    result["requestSchema"]["properties"]["value"] = value_schema(field);
                }
            }
            if id == "table" {
                if field["kind"] != "table" {
                    merge(&mut result, unavailable("Requires a table parameter."));
                    return Ok(result);
                }
                result["target"]["table"] = json!({"identity": field["identity"], "columns": field["columns"]});
            }
        }
        return Ok(result);
    }
    if let Some(instance_id) = target.get("instanceId") {
        let empty = Value::Null;
        let state = state.unwrap_or(&empty);
        let instance = instance_id
            .as_str()
            .and_then(|id| state["document"]["instances"].get(id));
        let Some(instance) = instance else {
            merge(
                &mut result,
                unavailable("Target instance or parameter does not exist."),
            );
            return Ok(result);
        };
        let component = string(&instance["componentId"])?;
        let contract = &state["schema"]["components"][component];
        let field = target["parameter"]
            .as_str()
            .and_then(|name| contract["parameters"].get(name));
        if target.get("parameter").is_some() && field.is_none() {
            merge(
                &mut result,
                unavailable("Target instance or parameter does not exist."),
            );
            return Ok(result);
        }
        result["target"] = json!({"instanceId":instance_id,"componentId":component});
        if let Some(field) = field {
            let name = string(&target["parameter"])?;
            merge(
                &mut result["target"],
                json!({"parameter":name,"contract":field,"animated":instance["tracks"].get(name).is_some()}),
            );
        }
        if matches!(id, "timing" | "stagger")
            && !domain::retime::declared_timing_editable(
                &state["document"],
                &state["schema"],
                string(instance_id)?,
            )?
        {
            merge(
                &mut result,
                unavailable("Instance timing is not editable in this contract."),
            );
            return Ok(result);
        }
        if matches!(id, "component.action" | "component.control") {
            for key in ["actions", "controls"] {
                result["target"][key] = contract.get(key).cloned().unwrap_or(json!({}));
            }
            let key = if id == "component.action" {
                "actions"
            } else {
                "controls"
            };
            let names = object(&result["target"][key])?
                .keys()
                .cloned()
                .collect::<Vec<_>>();
            result["requestSchema"]["properties"][if id == "component.action" {
                "action"
            } else {
                "control"
            }] = json!({"type":"string","enum":names});
            result["requestSchema"]["properties"]["time"] = json!({"type":"number","minimum":0,"maximum":state["document"]["settings"]["duration"]});
            if names.is_empty() {
                merge(
                    &mut result,
                    unavailable("No matching component extension is declared."),
                );
                return Ok(result);
            }
        }
        if id == "bake" {
            result["target"]["outputs"] = contract.get("outputs").cloned().unwrap_or(json!({}));
        }
        if let Some(field) = field {
            let name = string(&target["parameter"])?;
            if id == "geometry" {
                if field["kind"] != "geometry" {
                    merge(&mut result, unavailable("Requires a geometry parameter."));
                    return Ok(result);
                }
                result["target"]["reference"] = json!({"width":state["document"]["settings"]["width"],"height":state["document"]["settings"]["height"]});
            }
            if id == "effects" {
                if field["kind"] != "effects" {
                    merge(&mut result, unavailable("Requires an effects parameter."));
                    return Ok(result);
                }
                result["target"]["effectTypes"] = domain::values::effect_definitions().clone();
                result["target"]["effects"] = instance["values"][name].clone();
            }
            let computed = document::computed(instance, &state["schema"], name);
            result["target"]["computed"] = json!(computed);
            if computed && (matches!(id, "geometry" | "edit") || id.starts_with("keyframe.")) {
                merge(
                    &mut result,
                    unavailable("Computed output is read-only; bake before editing."),
                );
                return Ok(result);
            }
            if id == "sequence" && field["kind"] != "component-list" {
                merge(
                    &mut result,
                    unavailable("Independent sequence tracks require a component list."),
                );
                return Ok(result);
            }
            if id == "table" {
                if !matches!(field["kind"].as_str(), Some("table" | "component-list")) {
                    merge(
                        &mut result,
                        unavailable("Requires a table or component-list parameter."),
                    );
                    return Ok(result);
                }
                result["target"]["table"] = json!({"identity":field["identity"],"columns":if field["kind"]=="table"{field["columns"].clone()}else{state["schema"]["components"][string(&field["componentId"] )?]["parameters"].clone()}});
                if field["kind"] == "component-list" {
                    result["requestSchema"]["required"]
                        .as_array_mut()
                        .unwrap()
                        .push(json!("identity"));
                }
            }
            if id == "keyframe.loop" && instance["tracks"].get(name).is_none() {
                merge(
                    &mut result,
                    unavailable("Create keyframes before assigning a loop."),
                );
                return Ok(result);
            }
            result["target"]["loop"] = instance["tracks"][name]["loop"].clone();
            if field["kind"] == "component-list" {
                let mut bounds = json!({"length":instance["values"][name].as_array().unwrap().len(),"minItems":field.get("minItems").cloned().unwrap_or(json!(0))});
                if let Some(max) = field.get("maxItems") {
                    bounds["maxItems"] = max.clone();
                }
                result["target"]["listBounds"] = bounds;
            }
            let structural = matches!(
                field["kind"].as_str(),
                Some("effects" | "table" | "component" | "component-list")
            );
            if id == "edit" && structural
                || id.starts_with("keyframe.")
                    && (field["animatable"] != true || structural || field["kind"] == "asset")
                || id == "asset.replace" && field["kind"] != "asset"
                || id == "list" && field["kind"] != "component-list"
            {
                merge(
                    &mut result,
                    unavailable(
                        "This operation is not supported by the selected parameter contract.",
                    ),
                );
                return Ok(result);
            }
            if result["requestSchema"]["properties"].get("value").is_some() {
                result["requestSchema"]["properties"]["value"] = value_schema(field);
            }
            if id == "edit" && instance["tracks"].get(name).is_some() {
                let required = result["requestSchema"]["required"].as_array_mut().unwrap();
                if !required.iter().any(|value| value == "time") {
                    required.push(json!("time"));
                }
            }
        }
    }
    Ok(result)
}
pub fn catalog(state: Option<&Value>) -> Result<Value> {
    let mut catalog = definitions()["catalog"].clone();
    if let Some(state) = state { catalog["projectType"] = state["projectType"].clone(); }
    if state.is_some_and(|state|state["projectType"]=="standard") {
        catalog["projectType"] = json!("standard");
        catalog["actions"].as_array_mut().unwrap().retain(|action|action["id"].as_str().is_some_and(standard_action));
        for action in catalog["actions"].as_array_mut().unwrap() {
            let id = action["id"].as_str().unwrap().to_owned();
            standard_description(action, &id);
            action.as_object_mut().unwrap().shift_remove("projectType");
        }
    }
    if let Some(state) = state {
        catalog["expected"] = json!({"expectedRevision":state["document"]["revision"],"expectedBuildId":state["buildId"]});
    }
    for action in catalog["actions"]
        .as_array_mut()
        .context("Invalid capability catalog")?
    {
        let id = string(&action["id"])?.to_owned();
        for key in ["available", "reason", "warning"] {
            action.as_object_mut().unwrap().shift_remove(key);
        }
        merge(action, availability(&id, state));
    }
    Ok(catalog)
}

fn standard_description(result: &mut Value, id: &str) {
    result["projectType"] = json!("standard");
    if id == "new" {
        result["description"] = json!("Create a Standard browser scene with no required dependencies. Use --type pro to create a Pro project explicitly.");
    } else if id == "studio.control" {
        for key in ["requestSchema", "cliRequestSchema"] {
            if let Some(operations) = result.pointer_mut(&format!("/{key}/properties/operation/oneOf")).and_then(Value::as_array_mut) {
                operations.retain(|operation| matches!(operation["properties"]["type"]["const"].as_str(), Some("playback" | "timeline")));
                for operation in operations {
                    if let Some(actions) = operation.pointer_mut("/properties/operation/oneOf").and_then(Value::as_array_mut) {
                        actions.retain(|action| action["properties"]["type"]["const"] == "seek"
                            || action["properties"]["type"]["enum"].as_array().is_some_and(|values| values.iter().all(|value| matches!(value.as_str(), Some("play" | "pause")))));
                    }
                    if operation["properties"]["type"]["const"] == "timeline" {
                        if let Some(actions) = operation.pointer_mut("/properties/operation/properties/type/enum").and_then(Value::as_array_mut) {
                            actions.retain(|action| matches!(action.as_str(), Some("seek" | "step")));
                        }
                        if let Some(properties) = operation.pointer_mut("/properties/operation/properties").and_then(Value::as_object_mut) {
                            properties.retain(|key, _| matches!(key.as_str(), "type" | "time" | "snap" | "direction"));
                        }
                    }
                }
            }
        }
    } else if id == "markers.list" {
        result["description"] = json!("Read timed and unpositioned notes, progress, canvas positions, hidden screenshotFile, user-added attachmentFiles, and the local markerAgentDecides setting. Reuse a complete snapshot while userMarkers.version is unchanged. Complete only verified requests using their listed requestVersion.");
        result["cli"] = json!("marker list [--kind <name>] [--project <directory>]");
        if let Some(properties) = result.pointer_mut("/requestSchema/properties").and_then(Value::as_object_mut) { properties.shift_remove("instance"); }
    } else if id == "markers" {
        result["description"] = json!("Edit timed and unpositioned notes, canvas positions and attachments. Read missing screenshotFile and attachmentFiles before acting. Use operation=progress only if you must stop before completing a request and have a useful update. Use marker complete after verifying every requirement. Both use the listed requestVersion.");
        if let Some(properties) = result.pointer_mut("/requestSchema/properties/markers/items/properties").and_then(Value::as_object_mut) {
            for key in ["source", "target", "context", "intent"] { properties.shift_remove(key); }
            properties.insert("timeSpace".into(), json!({"enum":["project","none"],"default":"project"}));
        }
    } else if id == "inspect" {
        result["description"] = json!("Read Standard project status, declared parameter values/defaults, or full state.");
        result["cli"] = json!("inspect [--view <value>] [--parameter <value>] [--offset <value>] [--limit <value>] [--project <directory>]");
        if result.get("requestSchema").is_some() {
            if let Some(properties) = result.pointer_mut("/requestSchema/properties").and_then(Value::as_object_mut) {
                if let Some(view) = properties.get_mut("view").and_then(Value::as_object_mut) {
                    view.insert("enum".into(), json!(["full", "summary", "parameters"]));
                }
                properties.shift_remove("instance");
                properties.shift_remove("query");
            }
            result["cliExamples"] = json!([
                "mh inspect --view summary",
                "mh inspect --view parameters",
                "mh inspect --view parameters --parameter <key>"
            ]);
        }
    } else if id == "edit" {
        result["description"] = json!("Set a saved Standard parameter value declared in mh.json. Scalar kinds only (text, number, color, boolean, select); use table import for table parameters.");
        result["cli"] = json!("param set <parameter> --value <value> [--project <directory>]");
        if result.get("requestSchema").is_some() {
            let has_target = result.get("target").is_some();
            if let Some(schema) = result.get_mut("requestSchema").and_then(Value::as_object_mut) {
                if let Some(properties) = schema.get_mut("properties").and_then(Value::as_object_mut) {
                    properties.shift_remove("instanceId");
                    properties.shift_remove("time");
                    if !has_target {
                        properties.insert("value".into(), json!({"oneOf":[{"type":"string"},{"type":"number"},{"type":"boolean"}]}));
                    }
                }
                if let Some(required) = schema.get_mut("required").and_then(Value::as_array_mut) {
                    required.retain(|key| key != "instanceId");
                }
            }
            result["cliExamples"] = json!([
                "mh param set title --value '\"Hello\"'",
                "mh param set speed --value '1.5'"
            ]);
        }
    } else if id == "reset" {
        result["description"] = json!("Restore selected Standard parameters to their mh.json defaults and relink followDefaults.");
        result["cli"] = json!("param reset --json <JSON> | --file <PATH> | --stdin [--project <directory>]");
        if result.get("requestSchema").is_some() {
            if let Some(schema) = result.get_mut("requestSchema").and_then(Value::as_object_mut) {
                if let Some(properties) = schema.get_mut("properties").and_then(Value::as_object_mut) {
                    properties.shift_remove("settings");
                    properties.shift_remove("timings");
                    properties.insert(
                        "parameters".into(),
                        json!({
                            "type": "array",
                            "minItems": 1,
                            "uniqueItems": true,
                            "items": {
                                "type": "object",
                                "properties": {
                                    "parameter": {"type": "string"}
                                },
                                "required": ["parameter"],
                                "additionalProperties": false
                            }
                        }),
                    );
                }
                schema.shift_remove("anyOf");
                if let Some(required) = schema.get_mut("required").and_then(Value::as_array_mut) {
                    if !required.iter().any(|key| key == "parameters") {
                        required.push(json!("parameters"));
                    }
                }
            }
            result["cliExamples"] = json!([
                "mh param reset --json '{\"parameters\":[{\"parameter\":\"title\"}]}'"
            ]);
        }
    } else if id == "table" {
        result["description"] = json!("Replace a Standard table parameter declared in mh.json with plain row objects or CSV/TSV text using the table's declared identity column.");
        result["cli"] = json!("table import --json <JSON> | --file <PATH> | --stdin [--project <directory>]");
        if result.get("requestSchema").is_some() {
            if let Some(schema) = result.get_mut("requestSchema").and_then(Value::as_object_mut) {
                if let Some(properties) = schema.get_mut("properties").and_then(Value::as_object_mut) {
                    properties.shift_remove("instanceId");
                    properties.shift_remove("identity");
                    properties.shift_remove("columns");
                }
                if let Some(required) = schema.get_mut("required").and_then(Value::as_array_mut) {
                    required.retain(|key| key != "instanceId");
                }
            }
            result["cliExamples"] = json!([
                "mh table import --json '{\"parameter\":\"data\",\"rows\":[{\"id\":\"a\",\"value\":1}]}'",
                "mh table import --json '{\"parameter\":\"data\",\"text\":\"id,value\\na,1\",\"delimiter\":\",\"}'"
            ]);
        }
    }
}

pub fn cli_view(mut result: Value, standard: bool, command: Option<&str>) -> Value {
    let standard = result["projectType"].as_str().map_or(standard, |kind| kind == "standard");
    result["projectType"] = json!(if standard { "standard" } else { "pro" });
    if let Some(actions) = result.get_mut("actions").and_then(Value::as_array_mut) {
        actions.retain(|action| action["id"].as_str().is_some_and(standard_action));
        for action in actions {
            let id = action["id"].as_str().unwrap().to_owned();
            cli_checkpoint_preparation(action);
            if standard || !matches!(id.as_str(), "edit" | "reset" | "table" | "inspect") {
                standard_description(action, &id);
            }
            action.as_object_mut().unwrap().shift_remove("projectType");
        }
        result["scope"] = json!("Common and Standard commands. Use describe <command> for focused arguments; mh skill --reference pro opens Pro authoring and editing guidance. Availability reports current preconditions, not a reservation.");
        if let Some(commands) = result.get_mut("offlineCommands").and_then(Value::as_array_mut) {
            commands.retain(|command| matches!(command["id"].as_str(), Some("new"|"open"|"pack"|"unpack")));
            for command in commands {
                if command["id"] == "new" {
                    command["cli"] = json!("new <directory>");
                    command["description"] = json!("Create a Standard browser scene with no required dependencies.");
                }
            }
        }
        return result;
    }
    let id = result["id"].as_str().unwrap_or("").to_owned();
    cli_checkpoint_preparation(&mut result);
    if standard && !standard_action(&id) {
        if !id.starts_with("bridge.") {
            result["available"] = json!(false);
            result["requiresProjectType"] = json!("pro");
            result["reason"] = json!("This operation requires Pro; edit the Standard scene and mh.json directly. Read mh skill --reference pro to explore Pro without changing this project.");
        }
    }
    if standard { standard_description(&mut result, &id); }
    let mut schema = result.get("cliRequestSchema").cloned().unwrap_or_else(|| result["requestSchema"].clone());
    if let Some(properties) = schema.get_mut("properties").and_then(Value::as_object_mut) {
        for key in ["expectedRevision", "expectedBuildId", "expectedDocumentRevision"] { properties.shift_remove(key); }
    }
    if let Some(required) = schema.get_mut("required").and_then(Value::as_array_mut) {
        required.retain(|key| !matches!(key.as_str(), Some("expectedRevision"|"expectedBuildId"|"expectedDocumentRevision")));
    }
    if id == "reload" { schema = json!({"type":"object","properties":{},"required":[],"additionalProperties":false}); }
    if id == "preview" {
        schema["properties"]["file"] = json!({"type":"string","description":"Existing audio/video path relative to the terminal working directory. Inspect without a project session."});
        schema["properties"]["checkPlayback"] = json!({"type":"boolean","default":false,"description":"CLI --check-playback requires --file. Play to completion in a silent isolated browser and report technical playback facts; does not verify listening or visual quality."});
        schema["dependentRequired"] = json!({"checkPlayback":["file"]});
        schema["properties"]["time"].as_object_mut().unwrap().shift_remove("maximum");
        schema["properties"]["times"]["items"].as_object_mut().unwrap().shift_remove("maximum");
        schema["oneOf"].as_array_mut().unwrap().push(json!({"required":["file"],"not":{"anyOf":[{"required":["time"]},{"required":["times"]},{"required":["output"]},{"required":["outputDir"]},{"required":["contactSheet"]},{"required":["columns"]}]}}));
    }
    if id == "markers" && command.is_some_and(|command| command.trim() == "marker complete") {
        schema = json!({"type":"object","properties":{
            "operation":{"const":"complete","description":"Optional; supplied by marker complete."},
            "completions":schema["properties"]["completions"]
        },"required":["completions"],"additionalProperties":false});
        if !standard { schema["properties"]["handoff"] = result["requestSchema"]["properties"]["handoff"].clone(); }
        result["cli"] = json!(crate::cli::syntax_for("marker complete"));
        result["description"] = json!("Complete verified marker requests with id and requestVersion. Follow the saved keep/delete rule. Omit summary when the marker will be removed. When markerAgentDecides is true, keep ordinary onResolve=delete markers unless all requirements are verified and no review note is needed; then use decision=delete.");
    }
    if id == "batch" { schema = schema["properties"]["operations"].clone(); }
    if id == "settings" { schema = schema["properties"]["settings"].clone(); }
    if !schema.is_null() { result["cliRequestSchema"] = schema; }
    result["cliInput"] = json!(if id == "preview" { "Use named CLI flags. --file reads saved audio/video even when project capture is unavailable; add --check-playback for optional silent browser playback-to-end facts (not quality/listening); paths are relative to terminal cwd even with --project; omit times for media information, or use the same time/output or times/contact-sheet options. File times start at the video's beginning, within [0,duration)." } else if result.get("requestSchema").is_none() && offline_command(&id).is_some() { "Use the command syntax above." } else if id == "batch" { "Pass an array of operations. All save together or none save. CLI supplies build and document versions." } else { "Use the command syntax above. CLI supplies build and document versions; marker completion still requires the observed requestVersion." });
    for key in ["requestSchema", "method", "route", "versioned"] { result.as_object_mut().unwrap().shift_remove(key); }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    fn standard() -> Value {
        json!({"projectType":"standard","buildId":"current-build","sourceCurrent":true,
            "document":{"revision":3,"settings":{"duration":4}},"export":{"locked":false}})
    }
    #[test]
    fn checkpoint_cli_prepares_transient_source_without_weakening_http_or_real_errors() -> Result<()> {
        for kind in ["standard", "pro"] {
            let mut state = standard(); state["projectType"] = json!(kind); state["sourceCurrent"] = json!(false);
            let direct = describe("checkpoint.create", Some(&state), &json!({}))?;
            assert_eq!(direct["available"], false);
            let cli = cli_view(direct, kind == "standard", Some("checkpoint create"));
            assert_eq!(cli["available"], true);
            assert!(cli["warning"].as_str().unwrap().contains("waits for current source"));
            let listed = cli_view(catalog(Some(&state))?, kind == "standard", None);
            assert_eq!(listed["actions"].as_array().unwrap().iter().find(|action| action["id"] == "checkpoint.create").unwrap()["available"], true);
            for (key, value) in [("error", json!("syntax error")), ("documentConflict", json!({"message":"conflict"})), ("recovered", json!(true))] {
                let mut blocked = state.clone(); blocked[key] = value;
                let direct = describe("checkpoint.create", Some(&blocked), &json!({}))?;
                assert_eq!(direct["available"], false);
                assert_eq!(cli_view(direct, kind == "standard", Some("checkpoint create"))["available"], false);
            }
        }
        Ok(())
    }

    #[test]
    fn help_only_names_id_sources_when_the_command_uses_them() {
        for command in ["preview", "batch", "render plan"] {
            let help = command_help(command, false).unwrap();
            assert!(help.contains("Examples:"), "{command}: {help}");
            assert!(!help.contains("replace IDs"));
            assert!(!help.contains("Examples ("));
        }
        assert!(command_help("keyframe edit", false).unwrap().contains("keyframeId from mh keyframe list"));
        assert!(command_help("time stretch", false).unwrap().contains("instanceId comes from mh inspect --view instances"));
        assert!(command_help("studio seek", true).unwrap().contains("mh studio sessions"));
    }
    #[test]
    fn studio_shortcut_discovery_is_separate_from_the_json_control_contract() -> Result<()> {
        let mut state = standard();
        for views in [
            json!([{"clientId":"old","connected":false,"purpose":"interactive"}]),
            json!([{"clientId":"capture","connected":true,"purpose":"capture"}]),
        ] {
            state["studioSessions"] = views;
            for id in ["studio.control", "studio.seek", "studio.play", "studio.pause"] {
                assert_eq!(availability(id, Some(&state))["available"], false);
            }
        }
        for id in ["studio.seek", "studio.play", "studio.pause"] {
            assert_eq!(availability(id, Some(&state)), availability("studio.control", Some(&state)));
        }
        state["studioSessions"] = json!([{"clientId":"page-1","connected":true,"purpose":"interactive"}]);
        for kind in ["standard", "pro"] {
            state["projectType"] = json!(kind);
            for action in ["seek", "play", "pause"] {
                let id = format!("studio.{action}");
                let command = format!("studio {action}");
                let described = cli_view(describe(&id, Some(&state), &json!({}))?, kind == "standard", Some(&command));
                assert_eq!(described["available"], true);
                assert_eq!(described["cli"], crate::cli::syntax_for(&id));
                assert_eq!(described["cliRequestSchema"]["properties"]["client"]["type"], "string");
                assert_eq!(described["cliRequestSchema"]["required"], if action == "seek" { json!(["seconds"]) } else { json!([]) });
                assert!(described["cliRequestSchema"]["properties"].get("operation").is_none());
                assert!(catalog(Some(&state))?["actions"].as_array().unwrap().iter().any(|item| item["id"] == id));
            }
        }
        let control = describe("studio.control", Some(&state), &json!({}))?;
        assert_eq!(control["cli"], "studio control --json <JSON> | --file <PATH> | --stdin [--project <directory>]");
        assert!(control["requestSchema"]["properties"].get("operation").is_some());
        assert!(control["requestSchema"]["properties"].get("seconds").is_none());
        let playback = control["requestSchema"]["properties"]["operation"]["oneOf"].as_array().unwrap().iter()
            .find(|operation| operation["properties"]["type"]["const"] == "playback").unwrap();
        let actions = playback["properties"]["operation"]["oneOf"].as_array().unwrap();
        assert_eq!(actions.len(), 2);
        assert!(actions.iter().all(|action| action["properties"]["type"]["const"] == "seek"
            || action["properties"]["type"]["enum"] == json!(["play", "pause"])));
        state["export"]["locked"] = json!(true);
        for id in ["studio.seek", "studio.play", "studio.pause"] {
            assert_eq!(availability(id, Some(&state)), availability("studio.control", Some(&state)));
        }
        Ok(())
    }
    #[test]
    fn shared_commands_are_described_from_existing_registry_with_session_preconditions() -> Result<()> {
        let state = standard();
        for state in [None, Some(&state)] {
            for command in ["new", "open", "unpack", "pack"] {
                let id = crate::cli::operation_id(command);
                let description = cli_view(describe(id, state, &json!({}))?, true, Some(command));
                assert_eq!(description["available"], true, "{command}: {description}");
                assert!(description.get("requiresProjectType").is_none());
                assert_eq!(description["cli"], crate::cli::syntax_for(id));
            }
        }
        let locked = json!({"projectType":"standard","export":{"locked":true}});
        assert_eq!(describe("project.pack", Some(&locked), &json!({}))?["available"], true);
        assert_eq!(describe("open", Some(&locked), &json!({}))?["available"], true);
        assert!(describe("does-not-exist", None, &json!({})).is_err());
        Ok(())
    }
    #[test]
    fn discovery_preserves_identity_and_reports_invalid_config_without_weakening_execution() -> Result<()> {
        let root = tempfile::tempdir()?;
        let config = root.path().join("mh.json");
        std::fs::write(&config, "{")?;
        let (kind, diagnostic) = discovery_project_type(root.path());
        assert_eq!(kind, "standard");
        assert!(diagnostic.unwrap().contains("Cannot read"));
        assert!(project_type(root.path()).is_err());
        std::fs::write(&config, r#"{"version":3,"runtimeVersion":1,"projectType":"pro"}"#)?;
        assert_eq!(discovery_project_type(root.path()), ("pro", None));
        std::fs::write(&config, r#"{"version":3,"runtimeVersion":1,"projectType":"standard"}"#)?;
        assert_eq!(discovery_project_type(root.path()), ("standard", None));
        Ok(())
    }
    #[test]
    fn standard_descriptions_match_supported_marker_operations_and_keep_http_versions() -> Result<()> {
        let state = standard();
        let description = describe("markers", Some(&state), &json!({}))?;
        assert_eq!(description["available"], true);
        assert!(description["requestSchema"]["required"].as_array().unwrap().contains(&json!("expectedRevision")));
        let marker = &description["requestSchema"]["properties"]["markers"]["items"]["properties"];
        assert_eq!(marker["timeSpace"]["enum"], json!(["project","none"]));
        assert!(marker.get("target").is_none());
        assert!(marker.get("source").is_none());
        let cli = cli_view(description.clone(), true, Some("marker complete"));
        assert_eq!(cli["cliRequestSchema"]["required"], json!(["completions"]));
        assert_eq!(cli["cliRequestSchema"]["properties"]["operation"]["const"], "complete");
        assert!(cli["cliRequestSchema"]["properties"]["completions"]["items"]["required"].as_array().unwrap().contains(&json!("requestVersion")));
        assert!(cli.get("requestSchema").is_none());
        assert!(cli.get("route").is_none());
        assert_eq!(cli["expected"], description["expected"]);
        assert!(catalog(Some(&state))?["actions"].as_array().unwrap().iter().any(|action| action["id"] == "markers" && action["available"] == true));
        Ok(())
    }
    #[test]
    fn unopened_standard_project_does_not_require_a_session_to_show_relevant_commands() -> Result<()> {
        let catalog = cli_view(catalog(None)?, true, None);
        assert!(catalog["actions"].as_array().unwrap().iter().all(|action|
            standard_action(action["id"].as_str().unwrap()) && (action["available"] == false || action["id"] == "project.pack")));
        assert!(catalog["actions"].as_array().unwrap().iter().all(|action| action.get("requestSchema").is_none()));
        assert_eq!(catalog["offlineCommands"].as_array().unwrap().len(), 4);
        let render = cli_view(describe("render", None, &json!({}))?, true, Some("render"));
        assert_eq!(render["cliRequestSchema"]["required"], json!([]));
        assert!(render["cliRequestSchema"]["properties"].get("expectedBuildId").is_none());
        assert!(render["cliRequestSchema"]["properties"].get("request").is_none());
        let pro = describe("render", None, &json!({}))?;
        let pro_cli = cli_view(pro.clone(), false, Some("render"));
        assert_eq!(pro_cli["cliRequestSchema"], pro["cliRequestSchema"]);
        assert!(pro_cli.get("requestSchema").is_none());
        Ok(())
    }
    #[test]
    fn standard_control_descriptions_keep_the_existing_schema_online_and_offline() -> Result<()> {
        let state = standard();
        let offline = describe("studio.control", None, &json!({}))?;
        let online = describe("studio.control", Some(&state), &json!({}))?;
        assert!(online.get("cliRequestSchema").is_none());
        assert!(online["requestSchema"]["properties"].get("expectedBuildId").is_some());
        let mut schemas = Vec::new();
        for description in [offline.clone(), online] {
            for command in ["studio.control", "studio control"] {
                let cli = cli_view(description.clone(), true, Some(command));
                assert!(cli.get("actions").is_none());
                assert!(cli.get("requestSchema").is_none());
                let schema = &cli["cliRequestSchema"];
                assert_eq!(schema["type"], "object");
                assert_eq!(schema["required"], json!(["operation"]));
                assert_eq!(schema["additionalProperties"], false);
                assert_eq!(schema["properties"]["clientId"]["type"], "string");
                assert!(schema["properties"].get("expectedBuildId").is_none());
                let operations = schema["properties"]["operation"]["oneOf"].as_array().unwrap();
                assert_eq!(operations.iter().map(|op| &op["properties"]["type"]["const"]).collect::<Vec<_>>(), vec![&json!("playback"), &json!("timeline")]);
                for operation in operations {
                    assert_eq!(operation["required"], json!(["type", "operation"]));
                    assert_eq!(operation["additionalProperties"], false);
                }
                let playback = &operations[0]["properties"]["operation"]["oneOf"];
                assert_eq!(playback.as_array().unwrap().len(), 2);
                assert_eq!(playback[0]["properties"]["type"]["enum"], json!(["play", "pause"]));
                assert_eq!(playback[1]["properties"]["type"]["const"], "seek");
                assert_eq!(playback[1]["required"], json!(["type", "time"]));
                let timeline = &operations[1]["properties"]["operation"];
                assert!(timeline.get("oneOf").is_none());
                assert_eq!(timeline["properties"]["type"]["enum"], json!(["seek", "step"]));
                assert_eq!(timeline["properties"].as_object().unwrap().keys().map(String::as_str).collect::<Vec<_>>(), vec!["type", "time", "snap", "direction"]);
                schemas.push(schema.clone());
            }
        }
        assert!(schemas.iter().all(|schema| schema == &schemas[0]));
        let pro = cli_view(offline.clone(), false, Some("studio control"));
        assert_eq!(pro["cliRequestSchema"]["properties"]["operation"], offline["requestSchema"]["properties"]["operation"]);
        assert!(pro["cliRequestSchema"]["properties"]["operation"]["oneOf"].as_array().unwrap().len() > 2);
        assert!(pro.get("requestSchema").is_none());
        let catalog = cli_view(catalog(Some(&state))?, true, None);
        assert!(catalog["actions"].as_array().unwrap().iter().all(|action| action.get("requestSchema").is_none() && action.get("cliRequestSchema").is_none()));
        Ok(())
    }
    #[test]
    fn standard_parameters_capabilities_and_descriptions_stay_scoped_without_leaking_pro() -> Result<()> {
        let plain = standard();
        let plain_catalog = catalog(Some(&plain))?;
        for id in ["edit", "reset", "table"] {
            let action = plain_catalog["actions"].as_array().unwrap().iter().find(|action| action["id"] == id).unwrap();
            assert_eq!(action["available"], false, "{id}");
            assert!(action["reason"].as_str().unwrap().contains("mh.json"), "{id}: {action}");
        }
        assert!(plain_catalog["actions"].as_array().unwrap().iter().all(|action| action.get("requestSchema").is_none() && action.get("cliExamples").is_none()));

        let mut with_params = standard();
        with_params["schema"] = json!({
            "parameters": {
                "title": {"kind": "text", "default": "Hello"},
                "speed": {"kind": "number", "default": 1.0, "min": 0.5, "max": 4.0, "step": 0.5, "unit": "x"},
                "mode": {"kind": "select", "default": "fast", "options": [{"label": "Fast", "value": "fast"}, {"label": "Slow", "value": "slow"}]},
                "data": {
                    "kind": "table",
                    "identity": "id",
                    "columns": {"id": {"kind": "text", "default": ""}, "score": {"kind": "number", "default": 0}},
                    "default": [{"id": "a", "score": 1}]
                }
            }
        });
        for id in ["edit", "reset", "table"] {
            assert_eq!(availability(id, Some(&with_params))["available"], true, "{id}");
        }

        let edit_http = describe("edit", Some(&with_params), &json!({}))?;
        assert_eq!(edit_http["available"], true);
        assert_eq!(edit_http["cli"], "param set <parameter> --value <value> [--project <directory>]");
        assert!(edit_http["requestSchema"]["properties"].get("instanceId").is_none());
        assert!(edit_http["requestSchema"]["properties"].get("time").is_none());
        assert_eq!(edit_http["requestSchema"]["required"], json!(["expectedRevision", "expectedBuildId", "parameter", "value"]));
        let edit_cli = cli_view(edit_http.clone(), true, Some("param set"));
        assert!(edit_cli.get("requiresProjectType").is_none());
        assert_eq!(edit_cli["cliRequestSchema"]["required"], json!(["parameter", "value"]));

        let speed_http = describe("edit", Some(&with_params), &json!({"instanceId": "speed"}))?;
        assert_eq!(speed_http["available"], true);
        assert_eq!(speed_http["target"]["parameter"], "speed");
        assert_eq!(speed_http["requestSchema"]["properties"]["value"], json!({"type": "number", "minimum": 0.5, "maximum": 4.0}));
        let speed_cli = cli_view(speed_http, true, Some("param set"));
        assert_eq!(speed_cli["cliRequestSchema"]["properties"]["value"], json!({"type": "number", "minimum": 0.5, "maximum": 4.0}));

        let mode_http = describe("edit", Some(&with_params), &json!({"parameter": "mode"}))?;
        assert_eq!(mode_http["requestSchema"]["properties"]["value"], json!({"type": "string", "enum": ["fast", "slow"]}));

        let table_edit = describe("edit", Some(&with_params), &json!({"parameter": "data"}))?;
        assert_eq!(table_edit["available"], false);
        let two_arg = describe("edit", Some(&with_params), &json!({"instanceId": "root", "parameter": "title"}))?;
        assert_eq!(two_arg["available"], false);

        let reset_http = describe("reset", Some(&with_params), &json!({}))?;
        assert!(reset_http["requestSchema"]["properties"].get("settings").is_none());
        assert!(reset_http["requestSchema"]["properties"].get("timings").is_none());
        assert!(reset_http["requestSchema"].get("anyOf").is_none());
        assert_eq!(reset_http["requestSchema"]["properties"]["parameters"]["items"]["required"], json!(["parameter"]));
        assert!(reset_http["requestSchema"]["properties"]["parameters"]["items"]["properties"].get("instanceId").is_none());
        let reset_cli = cli_view(reset_http, true, Some("param reset"));
        assert_eq!(reset_cli["cliRequestSchema"]["required"], json!(["parameters"]));

        let table_http = describe("table", Some(&with_params), &json!({"parameter": "data"}))?;
        assert_eq!(table_http["available"], true);
        assert!(table_http["requestSchema"]["properties"].get("instanceId").is_none());
        assert!(table_http["requestSchema"]["properties"].get("identity").is_none());
        assert_eq!(table_http["target"]["table"]["identity"], "id");
        assert_eq!(describe("table", Some(&with_params), &json!({"parameter": "title"}))?["available"], false);

        let inspect_http = describe("inspect", Some(&with_params), &json!({}))?;
        assert_eq!(inspect_http["requestSchema"]["properties"]["view"]["enum"], json!(["full", "summary", "parameters"]));
        assert!(inspect_http["requestSchema"]["properties"].get("instance").is_none());
        assert!(inspect_http["requestSchema"]["properties"].get("query").is_none());
        assert!(!command_help("inspect", true).unwrap().contains("--view instances"));
        assert!(command_help("inspect", true).unwrap().contains("--view parameters"));
        assert!(command_help("inspect", false).unwrap().contains("--view instances"));
        assert!(!command_help("param set", true).unwrap().contains("--time"));

        let pro_catalog = cli_view(catalog(None)?, false, None);
        let pro_edit = pro_catalog["actions"].as_array().unwrap().iter().find(|row| row["id"] == "edit").unwrap();
        assert!(pro_edit["cli"].as_str().unwrap().contains("<instance>"));
        let pro_offline = cli_view(describe("edit", None, &json!({}))?, false, Some("param set"));
        assert!(pro_offline["cliRequestSchema"]["properties"].get("instanceId").is_some());
        assert!(pro_offline["cliRequestSchema"]["properties"].get("time").is_some());
        assert!(pro_offline["cli"].as_str().unwrap().contains("<instance>"));

        let keyframe_std = cli_view(describe("keyframe.set", None, &json!({}))?, true, Some("keyframe set"));
        assert_eq!(keyframe_std["available"], false);
        assert_eq!(keyframe_std["requiresProjectType"], "pro");
        Ok(())
    }
}
