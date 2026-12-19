use super::{animation, document, number, object, safe_integer, string, uuid, values};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub(super) fn field<'a>(
    document: &Value,
    schema: &'a Value,
    id: &str,
    name: &str,
) -> Result<&'a Value> {
    let component = string(&document["instances"][id]["componentId"])?;
    schema["components"][component]["parameters"]
        .get(name)
        .context("Unknown parameter")
}
pub(crate) fn field_children<'a>(field: &Value, value: &'a Value) -> Result<Vec<&'a str>> {
    match field["kind"].as_str() {
        Some("component") if !value.is_null() => Ok(vec![string(&value["$instance"])?]),
        Some("component-list") if !value.is_null() => value
            .as_array()
            .context("Invalid component list")?
            .iter()
            .map(|item| string(&item["$instance"]))
            .collect(),
        _ => Ok(Vec::new()),
    }
}
pub(crate) fn child_ids<'a>(document: &'a Value, schema: &Value, id: &str) -> Result<Vec<&'a str>> {
    let instance = &document["instances"][id];
    let mut ids = Vec::new();
    for (name, field) in
        object(&schema["components"][string(&instance["componentId"])?]["parameters"])?
    {
        if let Some(value) = instance["values"].get(name) {
            ids.extend(field_children(field, value)?);
        }
    }
    for reference in crate::attached::references(instance) {
        ids.push(string(&reference["$instance"])?);
    }
    Ok(ids)
}
pub(super) fn children(document: &Value, schema: &Value, id: &str) -> Result<Vec<String>> {
    Ok(child_ids(document, schema, id)?
        .into_iter()
        .map(str::to_owned)
        .collect())
}
pub(crate) fn remove_instances(document: &mut Value, removed: &HashSet<String>) {
    if removed.is_empty() {
        return;
    }
    let instances = document["instances"].as_object_mut().unwrap();
    for id in removed {
        instances.shift_remove(id);
    }
    if let Some(order) = document.get_mut("layerOrder").and_then(Value::as_array_mut) {
        order.retain(|item| !item.as_str().is_some_and(|id| removed.contains(id)));
    }
}
pub(crate) fn remove_subtrees(
    document: &mut Value,
    schema: &Value,
    mut pending: Vec<String>,
) -> Result<()> {
    let mut removed = HashSet::new();
    while let Some(id) = pending.pop() {
        if removed.insert(id.clone()) {
            pending.extend(children(document, schema, &id)?);
        }
    }
    remove_instances(document, &removed);
    Ok(())
}
pub(crate) fn instantiate_list_item(
    document: &mut Value,
    schema: &Value,
    field: &Value,
    initial: &Value,
    sibling_names: &[String],
) -> Result<(String, String)> {
    let component = string(&field["componentId"])?;
    let mut created =
        document::create_component(schema, Some(&document["settings"]), component, initial)?;
    document::preserve_legacy_defaults(document, &mut created)?;
    let root = string(&created["rootInstanceId"])?.to_owned();
    created["instances"][&root]["timing"] =
        field.get("timing").cloned().unwrap_or(json!({"start":0}));
    let child_name = document::available_name(string(&field["label"])?, sibling_names, true);
    created["instances"][&root]["name"] = json!(child_name);
    for (id, instance) in object(&created["instances"])? {
        if document["instances"].get(id).is_some() {
            bail!("Instance identity collision");
        }
        document["instances"][id] = instance.clone();
    }
    Ok((root, child_name))
}
pub(super) fn owners(document: &Value, schema: &Value) -> Result<HashMap<String, String>> {
    let mut owners = HashMap::new();
    for id in object(&document["instances"])?.keys() {
        for child in children(document, schema, id)? {
            owners.insert(child, id.clone());
        }
    }
    Ok(owners)
}
pub(super) fn sample(
    document: &Value,
    schema: &Value,
    id: &str,
    name: &str,
    time: f64,
) -> Result<Value> {
    sample_local(
        document,
        schema,
        id,
        name,
        animation::local_time(document, schema, id, time)?,
    )
}
pub(super) fn sample_local(
    document: &Value,
    schema: &Value,
    id: &str,
    name: &str,
    time: f64,
) -> Result<Value> {
    let instance = &document["instances"][id];
    let base = &instance["values"][name];
    match instance["tracks"].get(name) {
        Some(track) => animation::value(base, field(document, schema, id, name)?, track, time),
        None => Ok(base.clone()),
    }
}

fn frames_mut<'a>(document: &'a mut Value, id: &str, name: &str) -> Result<&'a mut Vec<Value>> {
    document["instances"][id]["tracks"][name]["keyframes"]
        .as_array_mut()
        .context("Unknown keyframe track")
}
fn set_frame(frames: &mut Vec<Value>, time: f64, value: Value) {
    if let Some(frame) = frames
        .iter_mut()
        .find(|frame| (frame["time"].as_f64().unwrap() - time).abs() < 1e-9)
    {
        frame["value"] = value;
    } else {
        frames.push(json!({"id":uuid(),"time":time,"value":value,"easing":"linear"}));
    }
    frames.sort_by(|a, b| {
        a["time"]
            .as_f64()
            .unwrap()
            .total_cmp(&b["time"].as_f64().unwrap())
    });
}

pub fn apply(document: &Value, schema: &Value, operation: &str, request: &Value) -> Result<Value> {
    apply_with_occurrences(document, schema, operation, request, &mut Vec::new())
}

pub fn apply_with_occurrences(document: &Value, schema: &Value, operation: &str, request: &Value, occurrences: &mut Vec<Value>) -> Result<Value> {
    apply_with_marker_policy(document, schema, operation, request, occurrences, false)
}

pub fn apply_with_marker_policy(document: &Value, schema: &Value, operation: &str, request: &Value, occurrences: &mut Vec<Value>, agent_decides: bool) -> Result<Value> {
    if crate::standard::is_standard(document) { return crate::standard::apply_with_marker_policy(document, schema, operation, request, agent_decides); }
    document::validate(document, schema)?;
    if crate::number_field(request, "expectedRevision")? != number(&document["revision"])? {
        bail!("Document changed; inspect the latest values before editing");
    }
    let mut next = document.clone();
    match operation {
        "time-remap" => crate::time_remap::edit(&mut next, schema, request)?,
        "time-remap/stretch" => crate::time_remap::stretch(&mut next, schema, request)?,
        "time-remap/retime" => crate::retime::edit(&mut next, schema, request)?,
        "instance/rename" => {
            let id = crate::string_field(request, "instanceId")?;
            if document["instances"].get(id).is_none() || document["rootInstanceId"] == id {
                bail!("Select a layer to rename; project names use the project rename operation");
            }
            let name = crate::string_field(request, "name")?.trim();
            if name.is_empty() {
                bail!("图层名称不能为空");
            }
            next["instances"][id]["name"] = json!(name);
        }
        "rename" => {
            if !document::valid_title(&request["title"]) {
                bail!("Project name must contain 1–200 characters without leading/trailing whitespace or control characters");
            }
            next["title"] = request["title"].clone();
        }
        "settings" => edit_settings(&mut next, &request["settings"])?,
        "visibility" => {
            let id = crate::string_field(request, "instanceId")?;
            if document["instances"].get(id).is_none() || document["cameraInstanceId"] == id {
                bail!("Unknown or non-visual instance");
            }
            let visible = request["visible"]
                .as_bool()
                .context("Visibility must be a boolean")?;
            if visible {
                crate::markers::cancel_instance_deletion(&mut next, id);
                next["instances"][id]
                    .as_object_mut()
                    .unwrap()
                    .shift_remove("visible");
            } else {
                next["instances"][id]["visible"] = json!(false);
            }
        }
        "layer-order" => {
            let id = crate::string_field(request, "instanceId")?;
            let target = crate::string_field(request, "targetId")?;
            let owners = owners(document, schema)?;
            if !owners.contains_key(id) || !owners.contains_key(target) {
                bail!("The composition root and camera cannot be reordered");
            }
            if owners[id] != owners[target] {
                bail!("跨组前后穿插需要拆开 React 渲染容器；当前可调整同一父级内的画面顺序。");
            }
            let canvas = |id: &str| document["instances"][id]["componentId"] == crate::elements::TEXT;
            if canvas(id) != canvas(target) {
                bail!("自由文本位于作品画面上方，当前只能调整自由文本之间的顺序。");
            }
            let mut order = document["layerOrder"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            for key in object(&document["instances"])?.keys().rev() {
                if owners.contains_key(key) && !order.iter().any(|value| value == key) {
                    order.push(json!(key));
                }
            }
            let from = order.iter().position(|value| value == id).unwrap();
            let to = order.iter().position(|value| value == target).unwrap();
            let moved = order.remove(from);
            order.insert(to, moved);
            next["layerOrder"] = json!(order);
        }
        "timing" => edit_timing(&mut next, schema, request)?,
        "keyframe/set" | "keyframe/remove" | "keyframe/edit"
            if request["channel"] == "time-remap" =>
        {
            crate::time_remap::edit_key(&mut next, schema, request, operation)?
        }
        "edit" | "keyframe/set" | "keyframe/remove" | "keyframe/edit" | "keyframe/loop" => {
            let id = crate::string_field(request, "instanceId")?;
            let name = crate::string_field(request, "parameter")?;
            let field = field(document, schema, id, name)?;
            let instance = &document["instances"][id];
            if instance["linkedVideo"] == true && crate::audio::LINKED_MEDIA_ROLES.contains(&name) {
                bail!("Source timing follows the linked video; unlink the sound before editing it independently");
            }
            if operation == "edit" {
                if matches!(
                    field["kind"].as_str(),
                    Some("effects" | "table" | "component" | "component-list")
                ) {
                    bail!("Edit targets an unknown or structural parameter");
                }
                if document::computed(instance, schema, name) {
                    bail!("Computed output is read-only; bake it before editing");
                }
                values::parameter(field, &request["value"], &format!("{id}.{name}"))?;
                if let Some(track) = instance["tracks"].get(name) {
                    let time = crate::number_field(request, "time").context(
                        "Editing an animated parameter requires an explicit project time",
                    )?;
                    let time = animation::map_time(
                        animation::local_time(document, schema, id, time)?,
                        track.get("loop"),
                    )?;
                    set_frame(
                        frames_mut(&mut next, id, name)?,
                        time,
                        request["value"].clone(),
                    );
                } else {
                    next["instances"][id]["values"][name] = request["value"].clone();
                    document::unfollow_default(&mut next["instances"][id], name);
                    if field["kind"] == "asset" {
                        crate::audio::reset_source_track(
                            &mut next["instances"][id], schema, name, &instance["values"][name],
                        );
                    }
                }
            } else if operation == "keyframe/set" {
                if field["animatable"] != true
                    || matches!(
                        field["kind"].as_str(),
                        Some("effects" | "table" | "component" | "component-list" | "asset")
                    )
                {
                    bail!("This parameter does not support keyframes");
                }
                if document::computed(instance, schema, name) {
                    bail!("Computed output is read-only; bake it before keyframing");
                }
                let project_time = crate::number_field(request, "time")?;
                let time = animation::map_time(
                    crate::time_remap::request_time(
                        document,
                        schema,
                        id,
                        project_time,
                        false,
                        request,
                    )?,
                    instance["tracks"][name].get("loop"),
                )?;
                let value = if let Some(value) = request.get("value") {
                    value.clone()
                } else {
                    if request["timeSpace"] == "local" {
                        match instance["tracks"].get(name) {
                            Some(track) => {
                                animation::value(&instance["values"][name], field, track, time)?
                            }
                            None => instance["values"][name].clone(),
                        }
                    } else {
                        sample(document, schema, id, name, project_time)?
                    }
                };
                values::parameter(field, &value, name)?;
                if next["instances"][id]["tracks"].get(name).is_none() {
                    next["instances"][id]["tracks"][name] = json!({"keyframes":[]});
                }
                document::unfollow_default(&mut next["instances"][id], name);
                if next["instances"][id]["drivers"].get(name).is_some() {
                    next["instances"][id]["drivers"][name] = json!("keyframes");
                }
                set_frame(frames_mut(&mut next, id, name)?, time, value);
            } else if operation == "keyframe/loop" {
                if instance["tracks"].get(name).is_none() {
                    bail!("A loop requires an existing keyframe track");
                }
                let repeat = request.get("loop").context("Loop range required")?;
                if !repeat.is_null() && !animation::is_loop(repeat) {
                    bail!("Invalid loop range or mode");
                }
                if repeat.is_null() {
                    next["instances"][id]["tracks"][name]
                        .as_object_mut()
                        .unwrap()
                        .shift_remove("loop");
                } else {
                    next["instances"][id]["tracks"][name]["loop"] = repeat.clone();
                }
            } else {
                let key_id = crate::string_field(request, "keyframeId")?;
                let frames = frames_mut(&mut next, id, name)?;
                let index = frames
                    .iter()
                    .position(|key| key["id"] == key_id)
                    .context("Unknown keyframe")?;
                if operation == "keyframe/remove" {
                    let value = sample_local(
                        document,
                        schema,
                        id,
                        name,
                        crate::time_remap::request_time(
                            document,
                            schema,
                            id,
                            crate::number_field(request, "time")?,
                            false,
                            request,
                        )?,
                    )?;
                    frames.remove(index);
                    if frames.is_empty() {
                        next["instances"][id]["tracks"]
                            .as_object_mut()
                            .unwrap()
                            .shift_remove(name);
                        next["instances"][id]["values"][name] = value;
                        if instance["drivers"].get(name).is_some() {
                            next["instances"][id]["drivers"][name] = json!("static");
                        }
                    }
                } else {
                    if let Some(time) = request.get("time") {
                        let time = crate::time_remap::request_time(
                            document,
                            schema,
                            id,
                            number(time)?,
                            false,
                            request,
                        )?;
                        if let Some(conflict) = frames.iter().find(|key| {
                            key["id"] != key_id
                                && (key["time"].as_f64().unwrap() - time).abs() < 1e-9
                        }) {
                            bail!("Another keyframe already exists at this time: instance {id}, parameter {name}, key {key_id}, conflicting key {}, target local time {time}; use keyframe apply scale for a simultaneous time transform", conflict["id"]);
                        }
                        frames[index]["time"] = json!(time);
                    }
                    for key in ["easing", "value"] {
                        if let Some(value) = request.get(key) {
                            frames[index][key] = value.clone();
                        }
                    }
                    frames.sort_by(|a, b| {
                        a["time"]
                            .as_f64()
                            .unwrap()
                            .total_cmp(&b["time"].as_f64().unwrap())
                    });
                }
            }
        }
        "markers" => crate::markers::edit(&mut next, schema, request, agent_decides)?,
        "instances/delete" => crate::deletion::edit(&mut next, schema, request)?,
        "audio" => crate::audio::edit(&mut next, schema, request)?,
        "elements" => crate::elements::edit(&mut next, schema, request)?,
        "list" => edit_list(&mut next, schema, request)?,
        "library" => super::library::edit(&mut next, schema, request)?,
        "geometry" => next = super::geometry::edit(document, schema, request)?,
        "camera" => next = super::geometry::camera(document, schema, request)?,
        "effects" => super::effects::edit(&mut next, schema, request)?,
        "reset" => super::collections::reset(&mut next, schema, request)?,
        "stagger" => super::collections::stagger(&mut next, schema, request)?,
        "sequence" => super::collections::sequence(&mut next, schema, request)?,
        "table" => super::table::import(&mut next, schema, request)?,
        "keyframes/selection" => super::selection::edit_with_occurrences(&mut next, schema, request, occurrences)?,
        "batch" => {
            let operations = request["operations"]
                .as_array()
                .filter(|items| !items.is_empty() && items.len() <= 128)
                .context("A batch requires 1–128 operations")?;
            for (index, operation) in operations.iter().enumerate() {
                let result = (|| -> Result<Value> {
                    if operation.get("expectedRevision").is_some()
                        || operation.get("expectedBuildId").is_some()
                    {
                        bail!("Version preconditions belong to the whole batch");
                    }
                    let kind = string(&operation["type"])?;
                    if kind == "batch" {
                        bail!("Unknown operation type");
                    }
                    let mut input = operation.clone();
                    object(&input)?;
                    if let Some(origin) = request.get("origin") {
                        input["origin"] = origin.clone();
                    }
                    input["expectedRevision"] = next["revision"].clone();
                    apply_with_marker_policy(&next, schema, kind, &input, occurrences, agent_decides)
                })();
                next = result.context(crate::errors::Detail::Batch(index + 1))?;
            }
        }
        _ => bail!("Unknown operation type: {operation}"),
    }
    let structural = matches!(operation, "list" | "reset" | "library" | "audio" | "elements" | "instances/delete");
    if structural
        && object(&next["instances"])?.values().any(|instance| {
            schema["components"][instance["componentId"].as_str().unwrap()]["audio"].is_object()
                || instance.get("timeRemap").is_some()
        })
    {
        crate::time_remap::upgrade_version(&mut next);
    }
    next["revision"] = json!((number(&document["revision"])? + 1.0) as u64);
    super::normalize_numbers(&mut next);
    if structural {
        crate::markers::prune_removed(document, &mut next);
    }
    if structural || operation == "edit" {
        crate::audio::synchronize(&mut next, schema)?;
    }
    document::validate(&next, schema)?;
    if request["timeSpace"] != "local"
        && (operation == "keyframe/edit"
            || operation == "effects" && request["operation"] == "keyframe-edit"
            || operation == "time-remap/retime" && matches!(request["operation"].as_str(), Some("move" | "align" | "roll")))
        && request.get("keyframeId").is_some()
        && request.get("time").is_some()
    {
        let mut reference = json!({"instanceId":request["instanceId"],"keyframeId":request["keyframeId"],"occurrenceTime":request["time"]});
        for field in ["parameter", "effectId", "name", "channel"] {
            if let Some(value) = request.get(field) { reference[field] = value.clone(); }
        }
        if operation == "time-remap/retime" { reference["channel"] = json!("time-remap"); }
        occurrences.push(reference);
    }
    Ok(next)
}

pub(crate) fn edit_list(document: &mut Value, schema: &Value, request: &Value) -> Result<()> {
    let owner = crate::string_field(request, "ownerId")?;
    let name = crate::string_field(request, "parameter")?;
    let field = field(document, schema, owner, name)?.clone();
    if field["kind"] != "component-list" {
        bail!("Unknown component list");
    }
    let operation = crate::string_field(request, "operation")?;
    if request.get("preset").is_some_and(|preset| {
        operation != "add"
            || !preset
                .as_str()
                .is_some_and(|preset| field["presets"].get(preset).is_some())
    }) {
        bail!("Unknown or inapplicable component preset");
    }
    if request
        .get("initialProps")
        .is_some_and(|props| operation != "add" || !props.is_object())
    {
        bail!("Initial properties require an add operation and a property object");
    }
    document::initialize_names(document, schema)?;
    let sibling_names = document["instances"][owner]["values"][name]
        .as_array()
        .unwrap()
        .iter()
        .map(|reference| {
            document["instances"][reference["$instance"].as_str().unwrap()]["name"]
                .as_str()
                .unwrap()
                .to_owned()
        })
        .collect::<Vec<_>>();
    let mut references = document["instances"][owner]["values"][name]
        .as_array()
        .context("Invalid component list")?
        .clone();
    if operation == "add" {
        let mut props = request["preset"]
            .as_str()
            .and_then(|preset| field["presets"][preset]["values"].as_object())
            .cloned()
            .unwrap_or_default();
        if let Some(initial) = request.get("initialProps") {
            props.extend(object(initial)?.clone());
        }
        let component = string(&field["componentId"])?;
        for (name, value) in &props {
            let field = schema["components"][component]["parameters"]
                .get(name)
                .context(
                    "Initial properties cannot replace component ownership or undeclared fields",
                )?;
            if matches!(field["kind"].as_str(), Some("component" | "component-list")) {
                bail!("Initial properties cannot replace component ownership or undeclared fields");
            }
            values::parameter(field, value, name)?;
        }
        let (root, _) = instantiate_list_item(
            document,
            schema,
            &field,
            &Value::Object(props),
            &sibling_names,
        )?;
        references.push(json!({"$instance":root}));
    } else {
        let id = crate::string_field(request, "instanceId")?;
        let selected = references
            .iter()
            .position(|item| item["$instance"] == id)
            .context("Instance is not owned by this list")?;
        match operation {
            "remove" => {
                references.remove(selected);
                remove_subtrees(document, schema, vec![id.to_owned()])?;
            }
            "move" => {
                if !safe_integer(&request["index"])
                    || crate::number_field(request, "index")? < 0.0
                    || crate::number_field(request, "index")? >= references.len() as f64
                {
                    bail!("Invalid list index");
                }
                let item = references.remove(selected);
                references.insert(crate::number_field(request, "index")? as usize, item);
            }
            "duplicate" => {
                let copied = copy_instance(document, schema, id)?;
                document["instances"][string(&copied)?]["name"] = json!(document::available_name(
                    &format!("{} 副本", string(&document["instances"][id]["name"])?),
                    &sibling_names,
                    false
                ));
                references.insert(selected + 1, json!({"$instance":copied}));
            }
            _ => bail!("Unknown list operation"),
        }
    }
    document["instances"][owner]["values"][name] = json!(references);
    if let Some(previous) = document["layerOrder"].as_array() {
        let siblings = references
            .iter()
            .rev()
            .map(|item| item["$instance"].clone())
            .collect::<Vec<_>>();
        let insertion = previous
            .iter()
            .position(|id| siblings.contains(id))
            .unwrap_or(0);
        let mut order = previous
            .iter()
            .filter(|id| !siblings.contains(id))
            .cloned()
            .collect::<Vec<_>>();
        order.splice(
            insertion.min(order.len())..insertion.min(order.len()),
            siblings,
        );
        document["layerOrder"] = json!(order);
    }
    Ok(())
}

pub(super) fn copy_instance(document: &mut Value, schema: &Value, id: &str) -> Result<Value> {
    let mut instance = document["instances"][id].clone();
    let new_id = uuid();
    document["instances"][string(&new_id)?] = instance.clone();
    let component = string(&instance["componentId"])?.to_owned();
    let copy_keys = |track: &mut Value| {
        for frame in track["keyframes"].as_array_mut().unwrap() {
            frame["id"] = uuid();
        }
    };
    for (name, field) in object(&schema["components"][&component]["parameters"])? {
        if field["kind"] == "component" {
            let child = string(&instance["values"][name]["$instance"])?.to_owned();
            instance["values"][name] = json!({"$instance":copy_instance(document,schema,&child)?});
        }
        if field["kind"] == "component-list" {
            for child in instance["values"][name].as_array_mut().unwrap() {
                let id = string(&child["$instance"])?.to_owned();
                *child = json!({"$instance":copy_instance(document,schema,&id)?});
            }
        }
        if field["kind"] == "effects" {
            for effect in instance["values"][name].as_array_mut().unwrap() {
                effect["id"] = uuid();
                if let Some(tracks) = effect.get_mut("tracks").and_then(Value::as_object_mut) {
                    for track in tracks.values_mut() {
                        copy_keys(track);
                    }
                }
            }
        }
    }
    for field in crate::attached::FIELDS {
        if let Some(children) = instance.get_mut(field).and_then(Value::as_array_mut) {
            for child in children {
                let id = string(&child["$instance"])?.to_owned();
                *child = json!({"$instance":copy_instance(document,schema,&id)?});
            }
        }
    }
    if let Some(remap) = instance.get_mut("timeRemap") {
        copy_keys(remap);
    }
    for track in instance["tracks"].as_object_mut().unwrap().values_mut() {
        copy_keys(track);
    }
    document["instances"][string(&new_id)?] = instance;
    crate::markers::copy_attached(document, id, string(&new_id)?)?;
    Ok(new_id)
}

pub fn owners_for_context(document: &Value, schema: &Value) -> Result<HashMap<String, String>> {
    owners(document, schema)
}

pub(crate) fn edit_settings(document: &mut Value, settings: &Value) -> Result<()> {
    for (key, value) in object(settings)? {
        if !["width", "height", "fps", "duration"].contains(&key.as_str()) {
            bail!("Unknown composition setting");
        }
        document["settings"][key] = value.clone();
    }
    Ok(())
}

pub(crate) fn edit_timing(document: &mut Value, schema: &Value, request: &Value) -> Result<()> {
    let id = crate::string_field(request, "instanceId")?;
    let permitted = crate::retime::declared_timing_editable(document, schema, id)?;
    if !permitted {
        bail!("Instance timing is not editable in this contract");
    }
    let timing = if request.get("timing").is_some() {
        if ["time", "edge", "timeSpace"]
            .iter()
            .any(|key| request.get(key).is_some())
        {
            bail!("Specify timing fields or a clip position, not both");
        }
        object(&request["timing"])?;
        request["timing"].clone()
    } else {
        crate::time_remap::place_clip(document, schema, request)?
    };
    if request.get("timing").is_some()
        && (document["instances"][id]["timing"].get("duration") != timing.get("duration")
            || document["instances"][id]["timing"].get("offset") != timing.get("offset"))
    {
        document["instances"][id]
            .as_object_mut()
            .unwrap()
            .shift_remove("fadeWindow");
    }
    document["instances"][id]["timing"] = timing;
    Ok(())
}
