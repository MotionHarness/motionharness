use crate::{
    commands, number, object, string,
    time_remap::{self, Interval, Projection},
    uuid, values,
};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};

const DEFAULT_COLOR: &str = "#169cff";
pub const MAX_ATTACHMENTS: usize = 6;
const MAX_SKETCH_ITEMS: usize = 120;
const MAX_SKETCH_STROKE_POINTS: usize = 512;
const MAX_SKETCH_TOTAL_POINTS: usize = 4000;
const MAX_SKETCH_TEXT_CHARS: usize = 500;
const MAX_SKETCH_BYTES: usize = 65_536;
const MAX_SKETCH_COORD: f64 = 1_000_000.0;
pub fn is_deletion(marker: &Value) -> bool { marker["intent"]["kind"] == "delete-instance" || crate::standard_audio::is_deletion(marker) }
pub fn is_pro_edit(marker: &Value) -> bool { marker["intent"]["kind"] == "pro-edit" }

fn ordinary_request(marker: &Value) -> bool {
    marker.get("intent").is_none() && marker["origin"] != "agent"
}

pub fn can_delegate_resolution(marker: &Value) -> bool {
    ordinary_request(marker) && marker["onResolve"] == "delete"
}

fn remove_on_completion(marker: &Value, completion: &Value, agent_decides: bool) -> Result<bool> {
    if can_delegate_resolution(marker) {
        if agent_decides { return Ok(completion["decision"] == "delete"); }
        if completion.get("decision").is_some() {
            bail!("Agent marker decisions are off; read the marker again before completing");
        }
    }
    Ok(marker["onResolve"] == "delete")
}
fn validate_pro_intent(intent: &Value) -> Result<()> {
    if intent["kind"] != "pro-edit" || object(intent)?.keys().any(|key| !["kind","controls"].contains(&key.as_str())) { bail!("Invalid Pro editing request"); }
    if let Some(controls) = intent.get("controls") {
        let mut seen = std::collections::HashSet::new();
        for control in controls.as_array().context("Pro controls must be an array")? {
            let value = string(control)?;
            if !["content","transform","appearance","animation"].contains(&value) || !seen.insert(value) { bail!("Unknown or duplicate Pro editing shortcut"); }
        }
    }
    Ok(())
}

fn numbers(document: &Value) -> Result<(Vec<(String, u64)>, u64)> {
    let mut sequence = match document.get("markerSequence") { Some(value) => sequence_value(value)?, None => 0 };
    let markers = document.get("timeMarkers").map(object).transpose()?;
    for marker in markers.into_iter().flat_map(|items| items.values()) {
        if let Some(value) = marker.get("number") { sequence = sequence.max(marker_number(value)?); }
    }
    let mut assigned = Vec::new();
    for (id, marker) in markers.into_iter().flat_map(|items| items.iter()) {
        if marker.get("number").is_none() { sequence += 1; assigned.push((id.clone(), sequence)); }
    }
    Ok((assigned, sequence))
}
fn marker_number(value: &Value) -> Result<u64> {
    if !crate::safe_integer(value) || number(value)? < 1.0 { bail!("Marker number must be a positive integer"); }
    Ok(number(value)? as u64)
}
fn sequence_value(value: &Value) -> Result<u64> {
    if !crate::safe_integer(value) || number(value)? < 0.0 { bail!("Invalid marker sequence"); }
    Ok(number(value)? as u64)
}
pub(crate) fn assign_numbers(document: &mut Value) -> Result<()> {
    let (assigned, sequence) = numbers(document)?;
    for (id, value) in assigned { document["timeMarkers"][&id]["number"] = json!(value); }
    if sequence > 0 { document["markerSequence"] = json!(sequence); }
    Ok(())
}

pub fn pending(document: &Value) -> Result<Vec<Value>> {
    object(document)?;
    let mut items = Vec::new();
    if let Some(markers) = document.get("timeMarkers") {
        for (id,marker) in object(markers)? {
            object(marker)?;
            if !crate::identity(&marker["id"]) || marker["id"] != *id { bail!("Invalid user marker identity"); }
            string(&marker["label"])?;
            if marker["origin"] == "agent" && !is_deletion(marker) { continue; }
            if marker.get("completion").is_some_and(|completion| completion["requestVersion"] == request_version(marker)) { continue; }
            let mut marker = marker.clone();
            marker["requestVersion"] = request_version(&marker);
            items.push(marker);
        }
    }
    items.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    Ok(items)
}

pub(crate) fn request_deletion(document: &mut Value, schema: &Value, instance_id: &str) -> Result<()> {
    let target = json!({"kind":"instance","instanceId":instance_id});
    let context = target_context(document, schema, &target)?;
    let id = uuid();
    let marker = json!({"id":id,"timeSpace":"object","target":target,
        "label":format!("删除 {}",string(&context["name"])?),"origin":"user","onResolve":"delete",
        "intent":{"kind":"delete-instance","restoreVisible":document["instances"][instance_id]["visible"] != false},
        "requestVersion":number(&document["revision"])? as u64 + 1,"context":context});
    if document.get("timeMarkers").is_none() { document["timeMarkers"] = json!({}); }
    document["timeMarkers"][string(&id)?] = marker;
    assign_numbers(document)?;
    document["instances"][instance_id]["visible"] = json!(false);
    crate::time_remap::upgrade_version(document);
    Ok(())
}

fn restore_deletion_visibility(document: &mut Value, marker: &Value) {
    if !is_deletion(marker) { return; }
    if let Some(instance) = marker["target"]["instanceId"].as_str()
        .and_then(|id| document["instances"].get_mut(id)).and_then(Value::as_object_mut) {
        if marker["intent"]["restoreVisible"] == true { instance.shift_remove("visible"); }
        else { instance.insert("visible".into(),json!(false)); }
    }
}

pub(crate) fn cancel_instance_deletion(document: &mut Value, instance_id: &str) {
    if let Some(markers) = document.get_mut("timeMarkers").and_then(Value::as_object_mut) {
        markers.retain(|_,marker| !(is_deletion(marker) && marker["target"]["instanceId"] == instance_id));
        if markers.is_empty() { document.as_object_mut().unwrap().shift_remove("timeMarkers"); }
    }
}
fn target_shape(target: &Value) -> Result<()> {
    let fields = match string(&target["kind"])? {
        "instance" => { string(&target["instanceId"])?; vec!["kind", "instanceId"] }
        "component" => { string(&target["componentId"])?; vec!["kind", "componentId"] }
        "timing" => {
            string(&target["instanceId"])?;
            if !matches!(target["channel"].as_str(), Some("timing" | "time-remap")) { bail!("Timing targets require channel timing or time-remap"); }
            vec!["kind", "instanceId", "channel"]
        }
        "parameter" => {
            string(&target["instanceId"])?; string(&target["parameter"])?;
            for field in ["effectId", "name", "column"] { if let Some(value) = target.get(field) { string(value)?; } }
            if target.get("effectId").is_some() != target.get("name").is_some() { bail!("Effect targets require both effectId and name"); }
            if target.get("column").is_some() && target.get("rowId").is_none() { bail!("Table column targets require rowId"); }
            if let Some(row) = target.get("rowId") { string(row)?; }
            if target.get("rowId").is_some() && target.get("effectId").is_some() { bail!("A target cannot address an effect and a table row together"); }
            vec!["kind", "instanceId", "parameter", "effectId", "name", "rowId", "column"]
        }
        _ => bail!("Marker target kind must be instance, component, parameter or timing"),
    };
    if object(target)?.keys().any(|key| !fields.contains(&key.as_str())) { bail!("Unknown marker target field"); }
    Ok(())
}
fn target_context(document: &Value, schema: &Value, target: &Value) -> Result<Value> {
    target_shape(target)?;
    let component_id;
    let mut result = json!({"documentRevision":document["revision"]});
    if target["kind"] == "component" {
        component_id = string(&target["componentId"])?;
        let component = schema["components"].get(component_id).context("Marker component no longer exists")?;
        result["name"] = component.get("label").cloned().unwrap_or(json!(component_id));
        result["field"] = component.clone();
    } else {
        let id = string(&target["instanceId"])?;
        let instance = document["instances"].get(id).context("Marker object no longer exists")?;
        component_id = string(&instance["componentId"])?;
        result["name"] = instance.get("name").cloned().unwrap_or(json!(component_id));
        if target["kind"] == "timing" {
            result["value"] = if target["channel"] == "timing" { instance["timing"].clone() }
                else { json!({"timing":instance["timing"],"timeRemap":instance["timeRemap"]}) };
            result["field"] = json!({"channel":target["channel"]});
        } else if target["kind"] == "parameter" {
            let parameter = string(&target["parameter"])?;
            let mut field = commands::field(document, schema, id, parameter)?.clone();
            let mut value = instance["values"][parameter].clone();
            if let Some(effect_id) = target.get("effectId") {
                let effect = value.as_array().context("Marker effect stack no longer exists")?.iter()
                    .find(|effect| effect["id"] == *effect_id).context("Marker effect no longer exists")?;
                let name = string(&target["name"])?;
                field = values::effect_parameter(string(&effect["type"])?, name)?;
                value = if matches!(name, "enabled" | "intensity") { effect[name].clone() } else { effect["params"][name].clone() };
            } else if let Some(row_id) = target.get("rowId") {
                if field["kind"] != "table" { bail!("Marker row targets require a table parameter"); }
                let row = value.as_array().context("Marker table no longer exists")?.iter()
                    .find(|row| row["id"] == *row_id).context("Marker table row no longer exists")?;
                if let Some(column) = target.get("column") {
                    let column = string(column)?;
                    field = field["columns"].get(column).context("Marker table column no longer exists")?.clone();
                    value = row["values"][column].clone();
                } else { value = row["values"].clone(); }
            }
            result["value"] = value; result["field"] = field;
        } else { result["value"] = instance["values"].clone(); }
    }
    result["componentId"] = json!(component_id);
    Ok(result)
}
fn request_version(marker: &Value) -> Value { marker.get("requestVersion").cloned().unwrap_or(json!(0)) }
fn cloud_source(cloud: &Value) -> Result<()> {
    let fields = object(cloud).context("Marker cloud source must be an object")?;
    if fields.keys().any(|key| !["commentId", "buildNumber"].contains(&key.as_str())) { bail!("Marker cloud source has commentId and buildNumber only"); }
    let comment = string(&cloud["commentId"]).context("Marker cloud source requires commentId")?;
    if comment.is_empty() || comment.len() > 64 || !comment.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-') { bail!("Invalid marker cloud comment ID"); }
    if !crate::safe_integer(&cloud["buildNumber"]) || number(&cloud["buildNumber"])? < 1.0 { bail!("Marker cloud source requires a positive buildNumber"); }
    Ok(())
}
fn instruction_changed(before: &Value, after: &Value) -> bool {
    ["label", "notes", "attachments", "screenshot", "target", "anchor", "sketch", "timeSpace", "start", "end", "source", "intent"].iter().any(|name| before[*name] != after[*name])
}
fn bounded_coord(value: &Value) -> Result<f64> {
    let n = number(value)?;
    if n.abs() > MAX_SKETCH_COORD { bail!("Canvas coordinates exceed valid range"); }
    Ok(n)
}
pub fn validate_anchor(anchor: &Value) -> Result<()> {
    bounded_coord(&anchor["x"])?;
    bounded_coord(&anchor["y"])?;
    let fields = object(anchor)?;
    if fields.keys().any(|key| !["x","y","width","height"].contains(&key.as_str())) {
        bail!("Canvas anchors use x/y and optional width/height in composition pixels");
    }
    if fields.contains_key("width") || fields.contains_key("height") {
        let w = bounded_coord(&anchor["width"])?;
        let h = bounded_coord(&anchor["height"])?;
        if w <= 0.0 || h <= 0.0 { bail!("Canvas regions require positive width and height in composition pixels"); }
    }
    Ok(())
}
fn sketch_point(value: &Value) -> Result<()> {
    let pair = value.as_array().context("Sketch coordinates must be [x, y] pairs")?;
    if pair.len() != 2 { bail!("Sketch coordinates must be [x, y] pairs"); }
    bounded_coord(&pair[0])?;
    bounded_coord(&pair[1])?;
    Ok(())
}
pub fn validate_sketch(sketch: &Value) -> Result<()> {
    let fields = object(sketch).context("Marker sketch must be an object")?;
    if fields.len() != 1 || !fields.contains_key("items") {
        bail!("Marker sketch must contain only items");
    }
    if serde_json::to_vec(sketch)?.len() > MAX_SKETCH_BYTES {
        bail!("Marker sketch exceeds maximum size");
    }
    let items = sketch["items"].as_array().context("Marker sketch items must be an array")?;
    if items.is_empty() || items.len() > MAX_SKETCH_ITEMS {
        bail!("Marker sketch must contain between 1 and {MAX_SKETCH_ITEMS} items");
    }
    let mut total_points = 0usize;
    for item in items {
        let fields = object(item).context("Sketch item must be an object")?;
        color(string(&item["color"])?)?;
        let allowed: &[&str] = match string(&item["kind"])? {
            "pen" => {
                let width = number(&item["strokeWidth"])?;
                if width <= 0.0 || width > 128.0 { bail!("Sketch strokeWidth must be between 0 and 128"); }
                let points = item["points"].as_array().context("Pen sketch requires points")?;
                if points.is_empty() || points.len() > MAX_SKETCH_STROKE_POINTS {
                    bail!("Pen sketch must contain between 1 and {MAX_SKETCH_STROKE_POINTS} points");
                }
                total_points += points.len();
                if total_points > MAX_SKETCH_TOTAL_POINTS {
                    bail!("Marker sketch exceeds maximum point count");
                }
                for point in points { sketch_point(point)?; }
                &["kind", "color", "strokeWidth", "points"]
            }
            "line" | "arrow" => {
                let width = number(&item["strokeWidth"])?;
                if width <= 0.0 || width > 128.0 { bail!("Sketch strokeWidth must be between 0 and 128"); }
                sketch_point(&item["from"])?;
                sketch_point(&item["to"])?;
                &["kind", "color", "strokeWidth", "from", "to"]
            }
            "rect" | "ellipse" => {
                let width = number(&item["strokeWidth"])?;
                if width <= 0.0 || width > 128.0 { bail!("Sketch strokeWidth must be between 0 and 128"); }
                bounded_coord(&item["x"])?;
                bounded_coord(&item["y"])?;
                if bounded_coord(&item["width"])? <= 0.0 || bounded_coord(&item["height"])? <= 0.0 {
                    bail!("Sketch shapes require positive width and height");
                }
                &["kind", "color", "strokeWidth", "x", "y", "width", "height"]
            }
            "text" => {
                let size = number(&item["fontSize"])?;
                if !(8.0..=256.0).contains(&size) { bail!("Sketch text fontSize must be between 8 and 256"); }
                bounded_coord(&item["x"])?;
                bounded_coord(&item["y"])?;
                let content = string(&item["text"])?;
                if content.trim().is_empty() || content.chars().count() > MAX_SKETCH_TEXT_CHARS {
                    bail!("Sketch text must be non-empty and at most {MAX_SKETCH_TEXT_CHARS} characters");
                }
                &["kind", "color", "fontSize", "x", "y", "text"]
            }
            _ => bail!("Sketch item kind must be pen, line, arrow, rect, ellipse or text"),
        };
        if fields.keys().any(|key| !allowed.contains(&key.as_str())) {
            bail!("Unknown marker sketch item field");
        }
    }
    Ok(())
}
fn normalize_sketch(sketch: &mut Value) -> Result<()> {
    validate_sketch(sketch)?;
    if let Some(items) = sketch["items"].as_array_mut() {
        for item in items {
            let normalized = color(string(&item["color"])?)?;
            item["color"] = json!(normalized);
        }
    }
    Ok(())
}
fn color(value: &str) -> Result<String> {
    if value.len() != 7
        || !value.starts_with('#')
        || !value[1..].bytes().all(|c| c.is_ascii_hexdigit())
    {
        bail!("Marker color must be #RRGGBB");
    }
    Ok(value.to_ascii_lowercase())
}
fn annotations(
    document: &Value,
) -> Result<(
    serde_json::Map<String, Value>,
    serde_json::Map<String, Value>,
)> {
    let mut types = document
        .get("markerTypes")
        .map(object)
        .transpose()?
        .cloned()
        .unwrap_or_default();
    let mut markers = document
        .get("timeMarkers")
        .map(object)
        .transpose()?
        .cloned()
        .unwrap_or_default();
    for marker in markers.values_mut() {
        if marker.get("kind").is_some() {
            bail!("Marker kind is not stored; use color and the project types map");
        }
        let chosen = color(
            marker
                .get("color")
                .map(string)
                .transpose()?
                .unwrap_or(DEFAULT_COLOR),
        )?;
        types.entry(chosen.clone()).or_insert(json!(""));
        marker["color"] = json!(chosen);
    }
    Ok((markers, types))
}

fn validate_files(marker: &Value) -> Result<()> {
    if let Some(reference) = marker.get("screenshot") {
        if !values::asset(reference) || reference["kind"] != "image" { bail!("Marker screenshot requires a stored image reference"); }
    }
    if let Some(attachments) = marker.get("attachments") {
        let attachments = attachments.as_array().context("Marker attachments must be an array of file references")?;
        if attachments.len() > MAX_ATTACHMENTS { bail!("A marker supports at most {MAX_ATTACHMENTS} attachments"); }
        for reference in attachments {
            if !values::original(reference) { bail!("Marker attachments require stored file references"); }
        }
    }
    Ok(())
}

pub(crate) fn file_usages(document: &Value) -> impl Iterator<Item = Value> + '_ {
    let active = document["timeMarkers"].as_object().into_iter().flat_map(|markers| markers.values());
    let history = document["markerHistory"].as_object().into_iter().flat_map(|entries| entries.values());
    active.map(|marker| (&marker["id"], marker))
        .chain(history.map(|entry| (&entry["markerId"], entry)))
        .flat_map(|(id, entry)| entry.get("screenshot").into_iter()
            .chain(entry["attachments"].as_array().into_iter().flatten())
            .map(move |reference| json!({"kind":"marker","markerId":id,"reference":reference})))
}

fn validate_history(document: &Value) -> Result<()> {
    if document.get("recordMarkerHistory").is_some_and(|value| !value.is_boolean()) {
        bail!("Marker history setting must be a boolean");
    }
    if let Some(history) = document.get("markerHistory") {
        for (id, entry) in object(history)? {
            if !crate::identity(&json!(id)) || !crate::identity(&entry["markerId"]) {
                bail!("Invalid marker history identity");
            }
            sequence_value(&entry["requestVersion"])?;
            if sequence_value(&entry["completedAt"])? > 8_640_000_000_000_000 { bail!("Invalid marker completion time"); }
            marker_number(&entry["number"])?;
            color(string(&entry["color"])?)?;
            string(&entry["label"])?;
            for field in ["notes", "summary", "kind", "targetName", "instanceId"] {
                if let Some(value) = entry.get(field) { string(value)?; }
            }
            if let Some(position) = entry.get("position") {
                if number(&position["end"])? < number(&position["start"])?
                    || !position["startInclusive"].is_boolean() || !position["endInclusive"].is_boolean() {
                    bail!("Invalid marker history position");
                }
            }
            if let Some(anchor) = entry.get("anchor") { validate_anchor(anchor)?; }
            if let Some(sketch) = entry.get("sketch") { validate_sketch(sketch)?; }
            if (entry.get("anchor").is_some() || entry.get("sketch").is_some())
                && (number(&entry["canvasSize"]["width"])? <= 0.0 || number(&entry["canvasSize"]["height"])? <= 0.0) {
                bail!("Invalid marker history canvas size");
            }
            validate_files(entry)?;
        }
    }
    Ok(())
}

fn history_entry(document: &Value, schema: &Value, marker: &Value, types: &serde_json::Map<String, Value>, completion: &Value, completed_at: u64) -> Value {
    let mut entry = json!({"markerId":marker["id"],"number":marker["number"],"label":marker["label"],
        "color":marker["color"],"requestVersion":completion["requestVersion"],"completedAt":completed_at});
    for key in ["notes", "attachments", "screenshot", "anchor", "sketch"] {
        if let Some(value) = marker.get(key) { entry[key] = value.clone(); }
    }
    if let Some(summary) = completion.get("summary") { entry["summary"] = summary.clone(); }
    if let Some(kind) = marker["color"].as_str().and_then(|color| types.get(color)) { entry["kind"] = kind.clone(); }
    if let Some(position) = project(document, schema, marker).ok().and_then(|ranges| ranges.into_iter().next()) {
        entry["position"] = json!({"start":position.start,"end":position.end,
            "startInclusive":!position.start_open,"endInclusive":!position.end_open});
    }
    if let Some(name) = marker.get("target").and_then(|target| target_context(document, schema, target).ok())
        .and_then(|context| context.get("name").cloned()).or_else(|| marker["context"].get("name").cloned()) {
        entry["targetName"] = name;
    }
    if let Some(id) = marker["target"]["instanceId"].as_str().or_else(|| marker["source"]["instanceId"].as_str()) {
        entry["instanceId"] = json!(id);
    }
    if entry.get("anchor").is_some() || entry.get("sketch").is_some() {
        entry["canvasSize"] = json!({"width":document["settings"]["width"],"height":document["settings"]["height"]});
    }
    entry
}

pub fn validate(document: &Value, schema: &Value) -> Result<()> {
    validate_history(document)?;
    if let Some(types) = document.get("markerTypes") {
        if document["version"] == 1 {
            bail!("Marker types require document version 2");
        }
        for (key, value) in object(types)? {
            if color(key)? != *key {
                bail!("Marker type colors must be lowercase #rrggbb");
            }
            string(value)?;
        }
    }
    let Some(markers) = document.get("timeMarkers") else {
        return Ok(());
    };
    if document["version"] == 1 {
        bail!("Time markers require document version 2");
    }
    let mut deletions = std::collections::HashSet::new();
    let mut issued = std::collections::HashSet::new();
    let sequence = document.get("markerSequence").map(sequence_value).transpose()?;
    for (id, marker) in object(markers)? {
        if let Some(value) = marker.get("number") {
            let value = marker_number(value)?;
            if !issued.insert(value) { bail!("Marker numbers must be unique"); }
            if sequence.is_some_and(|sequence| value > sequence) { bail!("Marker number exceeds the marker sequence"); }
        }
        if id.is_empty()
            || ["__proto__", "constructor", "prototype"].contains(&id.as_str())
            || marker["id"] != *id
        {
            bail!("Invalid time marker identity");
        }
        let start = if matches!(marker["timeSpace"].as_str(), Some("object" | "none")) { 0.0 } else { number(&marker["start"])? };
        string(&marker["label"])?;
        if marker
            .get("end")
            .map(number)
            .transpose()?
            .is_some_and(|end| end < start)
        {
            bail!("Marker end must not precede its start");
        }
        if marker.get("kind").is_some() {
            bail!("Marker kind is not stored; use color and the project types map");
        }
        for field in ["origin", "lineageId", "notes", "agentComment"] {
            if let Some(value) = marker.get(field) {
                string(value)?;
            }
        }
        if marker.get("attachmentFiles").is_some() { bail!("Marker attachmentFiles is derived by the host; save references in attachments"); }
        if marker.get("screenshotFile").is_some() { bail!("Marker screenshotFile is derived by the host; save an image reference in screenshot"); }
        validate_files(marker)?;
        if let Some(target) = marker.get("target") { target_shape(target)?; }
        if let Some(intent) = marker.get("intent").filter(|_| is_pro_edit(marker)) { validate_pro_intent(intent)?; }
        if crate::standard_audio::is_deletion(marker) { crate::standard_audio::validate_deletion(document,marker)?;
            let reference_id=string(&marker["intent"]["reference"]["id"])?;
            if !deletions.insert(reference_id) { bail!("An audio reference already has a pending deletion"); }
        }
        if let Some(intent) = marker.get("intent").filter(|_| !is_pro_edit(marker)&&!crate::standard_audio::is_deletion(marker)) {
            if !is_deletion(marker) || object(intent)?.len() != 2 || !intent["restoreVisible"].is_boolean()
                || marker["timeSpace"] != "object" || marker["target"]["kind"] != "instance"
                || marker["onResolve"] != "delete" || marker.get("completion").is_some() {
                bail!("Invalid pending layer deletion; use instance delete or remove the marker to cancel");
            }
            let instance_id = string(&marker["target"]["instanceId"])?;
            if !deletions.insert(instance_id) { bail!("A layer already has a pending deletion"); }
            if document["rootInstanceId"] == instance_id || document["cameraInstanceId"] == instance_id { bail!("The project root and camera cannot be deleted"); }
            if document["instances"].get(instance_id).is_some_and(|instance| instance["visible"] != false) {
                bail!("Pending deletion must remain hidden; use visibility to show the layer and cancel deletion");
            }
        }
        if let Some(anchor) = marker.get("anchor") {
            if marker["timeSpace"] != "project" { bail!("Canvas anchors require project time"); }
            validate_anchor(anchor)?;
        }
        if let Some(sketch) = marker.get("sketch") {
            if marker["timeSpace"] != "project" { bail!("Canvas sketches require project time"); }
            validate_sketch(sketch)?;
        }
        if let Some(version) = marker.get("requestVersion") {
            if !crate::safe_integer(version) || number(version)? < 1.0 { bail!("Invalid marker request version"); }
        }
        if let Some(cloud) = marker.get("cloud") { cloud_source(cloud)?; }
        if let Some(context) = marker.get("context") {
            object(context)?; string(&context["name"])?;
            if !crate::safe_integer(&context["documentRevision"]) || number(&context["documentRevision"])? < 0.0 { bail!("Invalid marker context revision"); }
        }
        if let Some(policy) = marker.get("onResolve") { if !matches!(policy.as_str(), Some("keep" | "delete")) { bail!("Marker onResolve must be keep or delete"); } }
        if let Some(completion) = marker.get("completion") {
            if completion["requestVersion"] != request_version(marker) { bail!("Marker completion has an outdated request version"); }
            if let Some(summary) = completion.get("summary") { string(summary)?; }
        }
        if let Some(color) = marker.get("color") {
            let color = string(color)?;
            self::color(color)?;
        }
        match string(&marker["timeSpace"])? {
            "project" => {
                if marker.get("source").is_some() {
                    bail!("Project markers have no source binding");
                }
            }
            "source" => {
                if start < 0.0 {
                    bail!("Source marker time must be nonnegative");
                }
                let source = &marker["source"];
                let id = string(&source["instanceId"])?;
                let instance = document["instances"]
                    .get(id)
                    .context("Unknown marker sound instance")?;
                if schema["components"][string(&instance["componentId"])?]["audio"].is_null() {
                    bail!("Source markers belong to sound instances");
                }
                if !values::asset(&source["asset"])
                    || !matches!(source["asset"]["kind"].as_str(), Some("audio" | "video"))
                {
                    bail!("Source markers require an audio/video original reference");
                }
                if !crate::safe_integer(&source["stream"])
                    || number(&source["stream"])? < 0.0
                    || number(&source["duration"])? <= 0.0
                {
                    bail!("Source markers require a stream index and original media duration");
                }
            }
            "object" => {
                if marker.get("target").is_none() || ["start","end","source","anchor","sketch"].iter().any(|name|marker.get(*name).is_some()) { bail!("Object markers require a target and have no time or canvas anchor"); }
            }
            "none" => {
                if ["start","end","source","target","anchor","sketch","context","screenshot","intent"].iter().any(|name|marker.get(*name).is_some()) {
                    bail!("Unpositioned markers have no time, target, canvas anchor or captured frame");
                }
            }
            _ => bail!("Marker timeSpace must be project, source, object or none"),
        }
    }
    Ok(())
}
pub fn edit(document: &mut Value, schema: &Value, request: &Value, agent_decides: bool) -> Result<()> {
    let operation = crate::string_field(request, "operation")?;
    if operation == "history-settings" {
        let enabled = request["enabled"].as_bool().context("Marker history setting must be a boolean")?;
        document["recordMarkerHistory"] = json!(enabled);
        return Ok(());
    }
    let (markers, mut types) = annotations(document)?;
    document["timeMarkers"] = json!(markers);
    if operation == "progress" {
        let id = string(&request["id"])?;
        let marker = document["timeMarkers"].get_mut(id).context("Unknown marker progress ID")?;
        if !ordinary_request(marker) || marker.get("completion").is_some() { bail!("Progress is only available for pending user notes"); }
        if request["requestVersion"] != request_version(marker) { bail!("Marker instruction changed; read the marker again before reporting progress: {id}"); }
        let summary = string(&request["summary"])?.trim();
        if summary.is_empty() { marker.as_object_mut().unwrap().shift_remove("agentComment"); }
        else { marker["agentComment"] = json!(summary); }
    }
    if operation == "complete" {
        let completions = request["completions"].as_array().filter(|items| !items.is_empty()).context("Specify marker IDs and request versions to complete")?;
        let mut seen = std::collections::HashSet::new();
        let mut removals = Vec::with_capacity(completions.len());
        for completion in completions {
            let id = string(&completion["id"])?;
            if !seen.insert(id) { bail!("Duplicate completion ID: {id}"); }
            let marker = document["timeMarkers"].get(id).context("Unknown marker completion ID")?;
            if completion["requestVersion"] != request_version(marker) { bail!("Marker instruction changed; read the marker again before completing: {id}"); }
            if marker["intent"]["kind"] == "delete-instance" && document["instances"].get(string(&marker["target"]["instanceId"])?).is_some() {
                bail!("Layer still exists; remove its source ownership and verify the prepared project before completing: {id}");
            }
            crate::standard_audio::ensure_removed(document,marker)?;
            if !crate::safe_integer(&completion["requestVersion"]) || number(&completion["requestVersion"])? < 0.0 { bail!("Invalid completion request version"); }
            if let Some(summary) = completion.get("summary") { string(summary)?; }
            if object(completion)?.keys().any(|key| !["id","requestVersion","summary","decision"].contains(&key.as_str())) { bail!("Unknown completion field"); }
            removals.push(marker.get("completion").is_none() && remove_on_completion(marker, completion, agent_decides)?);
        }
        let record_history = document["recordMarkerHistory"] == true;
        if record_history { assign_numbers(document)?; }
        let completed_at = record_history.then(crate::now);
        for (completion, remove) in completions.iter().zip(removals) {
            let id = string(&completion["id"])?;
            let marker = &document["timeMarkers"][id];
            if marker.get("completion").is_some() { continue; }
            if let Some(completed_at) = completed_at {
                let entry = history_entry(document, schema, marker, &types, completion, completed_at);
                document["markerHistory"][string(&uuid())?] = entry;
            }
            let marker = &mut document["timeMarkers"][id];
            if remove {
                document["timeMarkers"].as_object_mut().unwrap().shift_remove(id);
            } else {
                let mut status = json!({"requestVersion":completion["requestVersion"]});
                if let Some(summary) = completion.get("summary") { status["summary"] = summary.clone(); }
                marker.as_object_mut().unwrap().shift_remove("agentComment");
                marker["completion"] = status;
            }
        }
    }
    if matches!(operation, "remove" | "replace") {
        for id in request["ids"]
            .as_array()
            .context("Specify marker IDs to remove or replace")?
        {
            let id = string(id)?;
            let removed = document["timeMarkers"]
                .as_object_mut()
                .unwrap()
                .shift_remove(id).with_context(|| format!("Unknown marker ID: {id}"))?;
            restore_deletion_visibility(document, &removed);
            crate::standard_audio::restore_deletion(document,&removed)?;
        }
    }
    if matches!(operation, "upsert" | "replace") {
        for update in request["markers"]
            .as_array()
            .context("Specify marker updates")?
        {
            for name in ["requestVersion", "context", "number", "agentComment"] { if update.get(name).is_some() { bail!("Marker {name} is managed by the editing kernel"); } }
            if let Some(intent) = update.get("intent").filter(|value| !value.is_null()) { validate_pro_intent(intent)?; }
            if update.get("completion").is_some_and(|value| !value.is_null()) { bail!("Use the complete operation to confirm a marker"); }
            if update.get("space").is_some() {
                bail!("Use timeSpace instead of space for markers");
            }
            if update.get("kind").is_some() {
                bail!("Marker kind is not an input; use color and the request types map");
            }
            object(update)?;
            let id = update.get("id").cloned().unwrap_or_else(uuid);
            let id = string(&id)?;
            let previous = document["timeMarkers"].get(id).cloned();
            if let Some(saved) = previous.as_ref().filter(|marker| is_deletion(marker)) {
                for name in ["target","timeSpace","onResolve","completion","intent"] {
                    if update.get(name).is_some_and(|value| value != &saved[name]) {
                        bail!("Deletion target and completion policy are fixed; remove the marker to cancel deletion");
                    }
                }
            }
            let mut marker = previous.clone().unwrap_or(json!({"id":id,"timeSpace":"project"}));
            marker
                .as_object_mut()
                .context("Invalid marker record")?
                .extend(object(update)?.clone());
            if let Some(asset) = marker["source"].get("asset") {
                marker["source"]["asset"] =
                    crate::library::resolve_reference(document, schema, asset)
                        .map_err(|error| anyhow::anyhow!("Marker source.asset: {error}"))?;
            }
            for name in ["end", "origin", "lineageId", "source", "notes", "attachments", "screenshot", "color", "target", "anchor", "sketch", "completion", "intent", "cloud"] {
                if marker.get(name).is_some_and(Value::is_null) {
                    marker.as_object_mut().unwrap().shift_remove(name);
                }
            }
            if marker["timeSpace"] == "object" {
                if ["start","end","source","anchor","sketch"].iter().any(|name|update.get(*name).is_some_and(|value| !value.is_null())) { bail!("Object markers have no time, source or canvas anchor"); }
                for name in ["start","end","source","anchor","sketch"] { marker.as_object_mut().unwrap().shift_remove(name); }
            }
            if let Some(sketch) = marker.get_mut("sketch") {
                normalize_sketch(sketch)?;
            }
            if marker.get("target").is_some() && previous.as_ref().is_none_or(|saved| saved["target"] != marker["target"]) {
                marker["context"] = target_context(document, schema, &marker["target"])?;
            } else if marker.get("target").is_none() { marker.as_object_mut().unwrap().shift_remove("context"); }
            if previous.as_ref().is_none_or(|saved| instruction_changed(saved, &marker))
                || update.get("completion").is_some_and(Value::is_null) && previous.as_ref().is_some_and(|saved| saved.get("completion").is_some()) {
                marker["requestVersion"] = json!(number(&document["revision"])? as u64 + 1);
                marker.as_object_mut().unwrap().shift_remove("completion");
                marker.as_object_mut().unwrap().shift_remove("agentComment");
            }
            let chosen = color(
                marker
                    .get("color")
                    .map(string)
                    .transpose()?
                    .unwrap_or(DEFAULT_COLOR),
            )?;
            marker["color"] = json!(chosen);
            if update.get("origin").is_none() {
                if previous.is_none() && request["origin"] == "agent" {
                    marker["origin"] = json!("agent");
                } else if request["origin"] == "studio"
                    && previous.as_ref().is_some_and(|saved| saved["origin"] == "agent" && saved != &marker)
                {
                    marker["origin"] = json!("user");
                }
            }
            types.entry(chosen).or_insert(json!(""));
            document["timeMarkers"][id] = marker;
        }
    } else if !matches!(operation, "remove" | "complete" | "progress") {
        bail!("Unknown marker operation");
    }
    assign_numbers(document)?;
    if document["timeMarkers"].as_object().unwrap().is_empty() {
        document
            .as_object_mut()
            .unwrap()
            .shift_remove("timeMarkers");
    }
    if let Some(changes) = request.get("types") {
        for (key, value) in object(changes)? {
            types.insert(
                color(key)?,
                if value.is_null() {
                    json!("")
                } else {
                    json!(string(value)?)
                },
            );
        }
    }
    if !types.is_empty() {
        document["markerTypes"] = json!(types);
    }
    crate::time_remap::upgrade_version(document);
    Ok(())
}
pub fn copy_attached(document: &mut Value, from: &str, to: &str) -> Result<()> {
    let originals = document["timeMarkers"]
        .as_object()
        .into_iter()
        .flat_map(|markers| markers.values())
        .filter(|marker| marker["source"]["instanceId"] == from)
        .cloned()
        .collect::<Vec<_>>();
    for mut marker in originals {
        let id = uuid();
        marker["lineageId"] = marker
            .get("lineageId")
            .cloned()
            .unwrap_or(marker["id"].clone());
        marker["id"] = id.clone();
        marker["source"]["instanceId"] = json!(to);
        if marker["target"]["instanceId"] == from { marker["target"]["instanceId"] = json!(to); }
        marker["requestVersion"] = json!(number(&document["revision"])? as u64 + 1);
        marker.as_object_mut().unwrap().shift_remove("completion");
        marker.as_object_mut().unwrap().shift_remove("agentComment");
        marker.as_object_mut().unwrap().shift_remove("number");
        document["timeMarkers"][string(&id)?] = marker;
    }
    assign_numbers(document)?;
    Ok(())
}
pub fn prune_removed(before: &Value, after: &mut Value) {
    let retained = after["instances"].as_object().unwrap();
    let remove = after["timeMarkers"]
        .as_object()
        .into_iter()
        .flat_map(|markers| markers.iter())
        .filter(|(_, marker)| {
            marker["source"]["instanceId"].as_str().is_some_and(|id| {
                before["instances"].get(id).is_some() && !retained.contains_key(id)
            })
        })
        .map(|(id, _)| id.clone())
        .collect::<Vec<_>>();
    if let Some(markers) = after.get_mut("timeMarkers").and_then(Value::as_object_mut) {
        for id in remove {
            markers.shift_remove(&id);
        }
    }
}
fn media<'a>(
    document: &'a Value,
    schema: &'a Value,
    id: &str,
) -> Result<(&'a Value, &'a Value, String)> {
    let sound = document["instances"].get(id).context("Unknown sound")?;
    let media_id = if sound["linkedVideo"] == true {
        commands::owners(document, schema)?
            .get(id)
            .cloned()
            .context("Missing video owner")?
    } else {
        id.to_owned()
    };
    let instance = &document["instances"][&media_id];
    let role = if sound["linkedVideo"] == true {
        "video"
    } else {
        "audio"
    };
    let binding = &schema["components"][string(&instance["componentId"])?][role];
    Ok((instance, binding, media_id))
}
pub fn stale(document: &Value, schema: &Value, marker: &Value) -> Result<bool> {
    if marker["timeSpace"] != "source" {
        return Ok(false);
    }
    let source = &marker["source"];
    let id = string(&source["instanceId"])?;
    let (instance, binding, _) = media(document, schema, id)?;
    let sound = &document["instances"][id];
    let sound_binding = &schema["components"][string(&sound["componentId"])?]["audio"];
    let stream = sound_binding["stream"]
        .as_str()
        .map(|name| sound["values"][name].clone())
        .unwrap_or(json!(0));
    Ok(
        instance["values"][string(&binding["asset"])?]["$asset"] != source["asset"]["$asset"]
            || stream != source["stream"],
    )
}
pub fn project(document: &Value, schema: &Value, marker: &Value) -> Result<Vec<Projection>> {
    if matches!(marker["timeSpace"].as_str(), Some("object" | "none")) { return Ok(vec![]); }
    let start = number(&marker["start"])?;
    let end = marker.get("end").map(number).transpose()?.unwrap_or(start);
    if marker["timeSpace"] == "project" {
        return Ok(vec![Projection {
            start,
            end,
            start_open: false,
            end_open: false,
        }]);
    }
    if stale(document, schema, marker)? {
        return Ok(vec![]);
    }
    let source = &marker["source"];
    let id = string(&source["instanceId"])?;
    let (instance, binding, media_id) = media(document, schema, id)?;
    for (role, name) in object(binding)? {
        if role == "asset"
            || !matches!(
                role.as_str(),
                "startFrom" | "playbackRate" | "loop" | "hold" | "holdAt"
            )
        {
            continue;
        }
        let name = string(name)?;
        if instance["tracks"].get(name).is_some()
            || crate::document::computed(instance, schema, name)
        {
            bail!("This media clock has animated/computed source parameters; use project markers or the shared time-remap curve for source alignment");
        }
    }
    let n = |role: &str, fallback: f64| -> Result<f64> {
        binding
            .get(role)
            .map(|name| number(&instance["values"][string(name)?]))
            .unwrap_or(Ok(fallback))
    };
    let flag = |role: &str| {
        binding[role]
            .as_str()
            .is_some_and(|name| instance["values"][name] == true)
    };
    let offset = n("startFrom", 0.0)?;
    let rate = n("playbackRate", 1.0)?;
    let duration = number(&source["duration"])?;
    let looping = flag("loop");
    let video = instance["values"][string(&binding["asset"])?]["kind"] == "video";
    let project_range = |a: f64, b: f64| {
        time_remap::project_intervals(document, schema, id, Interval { start: a, end: b }, false)
    };
    if flag("hold") || rate == 0.0 {
        let mut at = if flag("hold") {
            n("holdAt", 0.0)?
        } else {
            offset
        };
        if video {
            at = at.max(0.0);
        }
        if looping {
            at = at.rem_euclid(duration);
        }
        return if at >= start && at <= end {
            project_range(-f64::MAX, f64::MAX)
        } else {
            Ok(vec![])
        };
    }
    let mut targets = Vec::new();
    if looping {
        if start >= duration || end < 0.0 {
            return Ok(vec![]);
        }
        let input = time_remap::input_domain(document, schema, &media_id)?
            .context("Sound has no active range")?;
        let content = time_remap::content_bounds(&document["instances"][&media_id], input)?;
        let low = (offset + rate * content.start).min(offset + rate * content.end);
        let high = (offset + rate * content.start).max(offset + rate * content.end);
        let first = (if video { low.max(0.0) } else { low } / duration).floor();
        let last = (if video { high.max(0.0) } else { high } / duration).floor();
        if !first.is_finite()
            || !last.is_finite()
            || first.abs() > 9007199254740991.0
            || last.abs() > 9007199254740991.0
        {
            bail!("Source loop index exceeds exact integer precision");
        }
        if last - first > 100000.0 {
            bail!("Marker projection has too many loop occurrences; reduce the time range or playback rate");
        }
        for cycle in first as i64..=last as i64 {
            let base = cycle as f64 * duration;
            targets.push((
                base + start.max(0.0),
                base + end.min(duration),
                end >= duration,
            ));
        }
    } else {
        targets.push((start, end, false));
    }
    let mut result = Vec::new();
    for (a, b, end_open) in targets {
        if video && b < 0.0 {
            continue;
        }
        let a = if video && a <= 0.0 {
            f64::NEG_INFINITY
        } else {
            a
        };
        let (a, b) = ((a - offset) / rate, (b - offset) / rate);
        result.extend(time_remap::project_projection(
            document,
            schema,
            id,
            Projection {
                start: a.min(b).max(-f64::MAX),
                end: a.max(b).min(f64::MAX),
                start_open: rate < 0.0 && end_open,
                end_open: rate > 0.0 && end_open,
            },
            false,
            true,
        )?);
    }
    result.sort_by(|a, b| a.start.total_cmp(&b.start));
    Ok(result)
}
pub fn list(document: &Value, schema: &Value, request: &Value) -> Result<Value> {
    let mut items = Vec::new();
    let (markers, types) = annotations(document)?;
    let pending: std::collections::HashMap<String, u64> = numbers(document)?.0.into_iter().collect();
    for marker in markers.values() {
        if request.get("instanceId").is_some()
            && marker["source"]["instanceId"] != request["instanceId"] && marker["target"]["instanceId"] != request["instanceId"]
        {
            continue;
        }
        let mut entry = marker.clone();
        entry["requestVersion"] = request_version(marker);
        if let Some(value) = pending.get(string(&marker["id"])?) { entry["number"] = json!(value); }
        if let Some(target) = marker.get("target") {
            match target_context(document, schema, target) {
                Ok(context) => { entry["targetStatus"] = json!("valid"); entry["targetInfo"] = context; }
                Err(error) => { entry["targetStatus"] = json!("missing"); entry["targetError"] = json!(error.to_string()); }
            }
        }
        if let Some(kind) = types.get(string(&marker["color"])?) {
            entry["kind"] = kind.clone();
        }
        if request.get("kind").is_some() && entry["kind"] != request["kind"] {
            continue;
        }
        entry["stale"] = json!(stale(document, schema, marker)?);
        match project(document, schema, marker) {
            Ok(ranges) => entry["occurrences"] = time_remap::intervals_json(ranges),
            Err(error) => {
                entry["occurrences"] = json!([]);
                entry["projectionError"] = json!(error.to_string());
            }
        }
        items.push(entry);
    }
    Ok(json!({"markers":items,"types":types}))
}
