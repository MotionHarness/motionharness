use crate::{document, markers, number, object, project, safe_integer, string, table, values};
use anyhow::{bail, Context, Result};
use serde_json::{json, Map, Value};
use std::collections::HashSet;

fn equal_normalized(left: &Value, right: &Value) -> bool {
    if left == right { return true; }
    let (mut left, mut right) = (left.clone(), right.clone());
    crate::normalize_numbers(&mut left);
    crate::normalize_numbers(&mut right);
    left == right
}

fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && key.trim() == key
        && !["__proto__", "constructor", "prototype"].contains(&key)
}

fn non_empty_string<'a>(value: &'a Value, label: &str) -> Result<&'a str> {
    let text = string(value).with_context(|| format!("{label} must be a non-empty string"))?;
    if text.trim().is_empty() {
        bail!("{label} must be a non-empty string");
    }
    Ok(text)
}

fn validate_scalar_declaration(field: &Value, path: &str, allow_group: bool) -> Result<()> {
    let map = object(field).with_context(|| format!("Invalid parameter declaration: {path}"))?;
    let kind = string(
        map.get("kind")
            .with_context(|| format!("Parameter '{path}' requires an explicit kind"))?,
    )?;
    for key in map.keys() {
        let allowed = match kind {
            "text" | "color" | "boolean" => {
                matches!(key.as_str(), "kind" | "label" | "default")
                    || allow_group && key == "group"
            }
            "number" => {
                matches!(
                    key.as_str(),
                    "kind" | "label" | "default" | "min" | "max" | "step" | "unit"
                ) || allow_group && key == "group"
            }
            "select" => {
                matches!(key.as_str(), "kind" | "label" | "default" | "options")
                    || allow_group && key == "group"
            }
            _ => bail!("Unsupported Standard parameter kind '{kind}': {path}"),
        };
        if !allowed {
            bail!("Unknown field '{key}' in Standard parameter '{path}'");
        }
    }
    if let Some(label) = map.get("label") {
        non_empty_string(label, &format!("Label for '{path}'"))?;
    }
    if let Some(group) = map.get("group") {
        non_empty_string(group, &format!("Group for '{path}'"))?;
    }
    match kind {
        "number" => {
            let min = map
                .get("min")
                .map(number)
                .transpose()
                .with_context(|| format!("Invalid min for '{path}'"))?;
            let max = map
                .get("max")
                .map(number)
                .transpose()
                .with_context(|| format!("Invalid max for '{path}'"))?;
            if let (Some(min), Some(max)) = (min, max) {
                if min > max {
                    bail!("Invalid numeric range for '{path}': min exceeds max");
                }
            }
            if let Some(step) = map.get("step") {
                if number(step).with_context(|| format!("Invalid step for '{path}'"))? <= 0.0 {
                    bail!("Invalid numeric step for '{path}'");
                }
            }
            if let Some(unit) = map.get("unit") {
                non_empty_string(unit, &format!("Unit for '{path}'"))?;
            }
        }
        "select" => {
            let options = map
                .get("options")
                .and_then(Value::as_array)
                .filter(|items| !items.is_empty())
                .with_context(|| format!("Select parameter '{path}' requires non-empty options"))?;
            let mut seen = HashSet::new();
            for option in options {
                let option_map = object(option)
                    .with_context(|| format!("Invalid select option in '{path}'"))?;
                for key in option_map.keys() {
                    if !matches!(key.as_str(), "label" | "value") {
                        bail!("Unknown field '{key}' in select option for '{path}'");
                    }
                }
                non_empty_string(
                    option_map
                        .get("label")
                        .with_context(|| format!("Select option label required for '{path}'"))?,
                    &format!("Select option label for '{path}'"),
                )?;
                let option_value = string(
                    option_map
                        .get("value")
                        .with_context(|| format!("Select option value required for '{path}'"))?,
                )?;
                if option_value.is_empty() { bail!("Empty select option value in '{path}'"); }
                if !seen.insert(option_value) {
                    bail!("Duplicate select option value '{option_value}' in '{path}'");
                }
            }
        }
        "text" | "color" | "boolean" => {}
        _ => bail!("Unsupported Standard parameter kind '{kind}': {path}"),
    }
    let default = map
        .get("default")
        .with_context(|| format!("Parameter '{path}' requires a default value"))?;
    values::parameter(field, default, path)?;
    Ok(())
}

fn validate_table_value(field: &Value, value: &Value, path: &str) -> Result<()> {
    let rows = value
        .as_array()
        .with_context(|| format!("Table parameter '{path}' must be an array of row objects"))?;
    if (rows.len() as f64) < field["minItems"].as_f64().unwrap_or(0.0)
        || (rows.len() as f64) > field["maxItems"].as_f64().unwrap_or(f64::INFINITY)
    {
        bail!("Invalid table bounds: {path}");
    }
    let columns = object(&field["columns"])?;
    let identity_name = string(&field["identity"])?;
    let mut identities = HashSet::new();
    for (index, row) in rows.iter().enumerate() {
        let row_map =
            object(row).with_context(|| format!("Invalid table row {}: {path}", index + 1))?;
        if row_map.len() != columns.len()
            || !row_map.keys().all(|key| columns.contains_key(key))
        {
            bail!("Invalid table row {}: {path}", index + 1);
        }
        for (column_name, column_field) in columns {
            values::parameter(
                column_field,
                &row_map[column_name],
                &format!("{path}[{}].{column_name}", index + 1),
            )?;
        }
        let id_value = &row_map[identity_name];
        if id_value
            .as_str()
            .is_some_and(|text| text.trim().is_empty())
            || !identities.insert(table::identity_key(id_value)?)
        {
            bail!(
                "Missing or duplicate table identity at row {}: {path}",
                index + 1
            );
        }
    }
    Ok(())
}

pub fn validate_parameter_value(field: &Value, value: &Value, path: &str) -> Result<()> {
    if field["kind"] == "table" {
        validate_table_value(field, value, path)
    } else {
        values::parameter(field, value, path)
    }
}

pub fn validate_parameters(parameters: &Value) -> Result<()> {
    let params = object(parameters).context("Standard parameters must be an object")?;
    for (key, field) in params {
        if !valid_key(key) {
            bail!("Invalid Standard parameter key: {key}");
        }
        let map =
            object(field).with_context(|| format!("Invalid parameter declaration: {key}"))?;
        let kind = string(
            map.get("kind")
                .with_context(|| format!("Parameter '{key}' requires an explicit kind"))?,
        )?;
        if kind == "table" {
            for field_key in map.keys() {
                if !matches!(
                    field_key.as_str(),
                    "kind"
                        | "label"
                        | "default"
                        | "group"
                        | "columns"
                        | "identity"
                        | "minItems"
                        | "maxItems"
                ) {
                    bail!("Unknown field '{field_key}' in Standard parameter '{key}'");
                }
            }
            if let Some(label) = map.get("label") {
                non_empty_string(label, &format!("Label for '{key}'"))?;
            }
            if let Some(group) = map.get("group") {
                non_empty_string(group, &format!("Group for '{key}'"))?;
            }
            let min_items = map
                .get("minItems")
                .map(|value| -> Result<f64> {
                    if !safe_integer(value) || number(value)? < 0.0 {
                        bail!("Invalid minItems for '{key}'");
                    }
                    number(value)
                })
                .transpose()?;
            let max_items = map
                .get("maxItems")
                .map(|value| -> Result<f64> {
                    if !safe_integer(value) || number(value)? < 0.0 {
                        bail!("Invalid maxItems for '{key}'");
                    }
                    number(value)
                })
                .transpose()?;
            if let (Some(min), Some(max)) = (min_items, max_items) {
                if min > max {
                    bail!("Invalid table bounds for '{key}': minItems exceeds maxItems");
                }
            }
            let columns = object(
                map.get("columns")
                    .with_context(|| format!("Table parameter '{key}' requires columns"))?,
            )?;
            if columns.is_empty() {
                bail!("Table parameter '{key}' requires at least one column");
            }
            for (column_key, column_field) in columns {
                if !valid_key(column_key) {
                    bail!("Invalid table column key '{column_key}' in '{key}'");
                }
                validate_scalar_declaration(
                    column_field,
                    &format!("{key}.{column_key}"),
                    false,
                )?;
            }
            let identity_name = string(
                map.get("identity").with_context(|| {
                    format!("Table parameter '{key}' requires an identity column")
                })?,
            )?;
            let identity_column = columns.get(identity_name).with_context(|| {
                format!("Table identity '{identity_name}' must name a declared column in '{key}'")
            })?;
            if !matches!(identity_column["kind"].as_str(), Some("text" | "number")) {
                bail!(
                    "Table identity '{identity_name}' in '{key}' must be a text or number column"
                );
            }
            let default = map
                .get("default")
                .with_context(|| format!("Parameter '{key}' requires a default value"))?;
            validate_table_value(field, default, key)?;
        } else {
            validate_scalar_declaration(field, key, true)?;
        }
    }
    Ok(())
}

fn declared_parameters(config: &Value) -> Result<Option<&Map<String, Value>>> {
    match config.get("parameters") {
        None => Ok(None),
        Some(value) => {
            let params = object(value)?;
            Ok((!params.is_empty()).then_some(params))
        }
    }
}

pub fn is_standard(value: &Value) -> bool { value["projectType"] == "standard" }
pub fn create(config: &Value) -> Result<Value> {
    project::validate(config)?;
    let mut result = json!({"version":2,"projectType":"standard","revision":0,"settings":{},"audio":[]});
    for key in ["width","height","duration","fps"] { result["settings"][key] = config[key].clone(); }
    if let Some(audio) = config.get("audio") { result["audio"] = audio.clone(); }
    if let Some(params) = declared_parameters(config)? {
        let mut vals = Map::new();
        let mut follow = Vec::with_capacity(params.len());
        for (key, field) in params {
            vals.insert(key.clone(), field["default"].clone());
            follow.push(Value::String(key.clone()));
        }
        let mut vals_value = Value::Object(vals);
        crate::normalize_numbers(&mut vals_value);
        result["values"] = vals_value;
        result["followDefaults"] = Value::Array(follow);
    }
    validate(&result, config)?;
    Ok(result)
}
pub fn validate(value: &Value, config: &Value) -> Result<()> {
    if project::validate(config)? != "standard" || !is_standard(value) || value["version"] != 2
        || !safe_integer(&value["revision"]) || number(&value["revision"])? < 0.0 { bail!("Invalid Standard document"); }
    for key in ["instances", "rootInstanceId", "compositionId", "cameraInstanceId", "layerOrder"] {
        if value.get(key).is_some() { bail!("Standard does not contain Pro {key}"); }
    }
    if value.get("title").is_some_and(|title| !document::valid_title(title)) { bail!("Invalid project title"); }
    project::settings(&value["settings"])?;
    let empty_audio = json!([]);
    if !equal_normalized(&value["audio"], config.get("audio").unwrap_or(&empty_audio)) { bail!("Standard audio is declared in mh.json; edit audio there"); }
    for key in ["width","height","duration","fps"] { if !equal_normalized(&value["settings"][key], &config[key]) { bail!("Standard {key} is declared in mh.json; edit settings there"); } }
    if config.get("parameters").is_none() {
        if value.get("values").is_some() || value.get("followDefaults").is_some() {
            bail!("Standard project without declared parameters cannot store parameter values");
        }
    } else if let Some(params) = declared_parameters(config)? {
        let doc_values = object(
            value
                .get("values")
                .context("Missing Standard document values")?,
        )?;
        if doc_values.len() != params.len()
            || !params.keys().all(|key| doc_values.contains_key(key))
        {
            bail!("Standard document values do not match declared parameters");
        }
        for (key, field) in params {
            validate_parameter_value(field, &doc_values[key], key)?;
        }
        if let Some(follow) = value.get("followDefaults") {
            let items = follow
                .as_array()
                .context("Standard followDefaults must be an array")?;
            let mut seen = HashSet::new();
            for item in items {
                let name =
                    string(item).context("Standard followDefaults entries must be strings")?;
                if !params.contains_key(name) || !seen.insert(name) {
                    bail!("Invalid Standard followDefaults entry: {name}");
                }
            }
        }
    } else {
        if let Some(vals) = value.get("values") {
            if !object(vals)?.is_empty() {
                bail!("Standard document values do not match declared parameters");
            }
        }
        if let Some(follow) = value.get("followDefaults") {
            if !follow.as_array().is_some_and(|items| items.is_empty()) {
                bail!("Invalid Standard followDefaults");
            }
        }
    }
    if let Some(library) = value.get("assetLibrary") { values::library(library)?; }
    for marker in value["timeMarkers"].as_object().into_iter().flat_map(|items|items.values()) {
        if !matches!(marker["timeSpace"].as_str(), Some("project" | "none")) || ["target","context","source"].iter().any(|key|marker.get(*key).is_some()) { bail!("Standard markers can use project time and canvas coordinates, or have no position"); }
    }
    markers::validate(value, config)?;
    Ok(())
}
pub fn reconcile(value: &Value, previous: &Value, next: &Value, operations: &[Value]) -> Result<Value> {
    if !is_standard(value) || !is_standard(previous) || !is_standard(next) || !operations.is_empty() { bail!("Project types cannot be switched; create a separate project"); }
    project::validate(previous)?;
    let defaults = create(next)?;
    let mut result = value.clone();
    result["settings"] = defaults["settings"].clone();
    result["audio"] = defaults["audio"].clone();
    let prev_params = declared_parameters(previous)?;
    let next_params = declared_parameters(next)?;
    let doc_values = match value.get("values") {
        None => None,
        Some(vals) => Some(object(vals)?),
    };
    let mut doc_follow = HashSet::new();
    if let Some(follow) = value.get("followDefaults") {
        for item in follow
            .as_array()
            .context("Standard followDefaults must be an array")?
        {
            doc_follow.insert(string(item)?);
        }
    }
    if let Some(next_params) = next_params {
        let mut next_values = Map::new();
        let mut next_follow = Vec::new();
        for (key, next_field) in next_params {
            if let Some(existing) = doc_values.and_then(|vals| vals.get(key)) {
                if doc_follow.contains(key.as_str()) {
                    next_values.insert(key.clone(), next_field["default"].clone());
                    next_follow.push(Value::String(key.clone()));
                } else {
                    if let Some(prev_field) = prev_params.and_then(|params| params.get(key)) {
                        if prev_field["kind"] != next_field["kind"] {
                            bail!("Parameter '{key}' changed kind; update or reset its saved value before reconciling");
                        }
                        if prev_field["kind"] == "table" {
                            if prev_field["identity"] != next_field["identity"] {
                                bail!("Table parameter '{key}' changed identity column; update or reset its saved value before reconciling");
                            }
                            if let (Some(prev_cols), Some(next_cols)) = (
                                prev_field["columns"].as_object(),
                                next_field["columns"].as_object(),
                            ) {
                                for (col_name, prev_col) in prev_cols {
                                    if let Some(next_col) = next_cols.get(col_name) {
                                        if prev_col["kind"] != next_col["kind"] {
                                            bail!("Table parameter '{key}' column '{col_name}' changed kind; update or reset its saved value before reconciling");
                                        }
                                    }
                                }
                            }
                        }
                    }
                    validate_parameter_value(next_field, existing, key).with_context(|| {
                        format!(
                            "Saved value for Standard parameter '{key}' is incompatible with the updated declaration"
                        )
                    })?;
                    next_values.insert(key.clone(), existing.clone());
                }
            } else {
                next_values.insert(key.clone(), next_field["default"].clone());
                next_follow.push(Value::String(key.clone()));
            }
        }
        let mut vals_value = Value::Object(next_values);
        crate::normalize_numbers(&mut vals_value);
        result["values"] = vals_value;
        if !next_follow.is_empty() || value.get("followDefaults").is_some() {
            result["followDefaults"] = Value::Array(next_follow);
        } else {
            result.as_object_mut().unwrap().shift_remove("followDefaults");
        }
    } else {
        let map = result.as_object_mut().unwrap();
        map.shift_remove("values");
        map.shift_remove("followDefaults");
    }
    if result.get("values") != value.get("values") || result.get("followDefaults") != value.get("followDefaults") {
        result["revision"] = json!(number(&value["revision"])? as u64 + 1);
    }
    validate(&result, next)?;
    Ok(result)
}
pub fn audio_config(config: &Value, document: &Value) -> Result<Value> {
    let mut next = config.clone();
    next["audio"] = document["audio"].clone();
    project::validate(&next)?;
    validate(document, &next)?;
    Ok(next)
}
pub fn apply(value: &Value, config: &Value, operation: &str, request: &Value) -> Result<Value> {
    apply_with_marker_policy(value, config, operation, request, false)
}
pub(crate) fn apply_with_marker_policy(value: &Value, config: &Value, operation: &str, request: &Value, agent_decides: bool) -> Result<Value> {
    validate(value, config)?;
    if crate::number_field(request, "expectedRevision")? != number(&value["revision"])? {
        bail!("Document changed; inspect the latest values before editing");
    }
    let mut next = value.clone();
    match operation {
        "markers" => markers::edit(&mut next, config, request, agent_decides)?,
        "rename" => { next["title"] = request["title"].clone(); }
        "audio/config" if request["operation"]=="delete" => crate::standard_audio::request_deletion(&mut next, request)?,
        "audio/config" => {
            if request.get("operation").is_some_and(|value| value != "edit") { bail!("Unknown Standard audio operation"); }
            let index = request["index"].as_u64().and_then(|index| usize::try_from(index).ok())
                .ok_or_else(|| anyhow::anyhow!("Select an existing audio clip"))?;
            let tracks = next["audio"].as_array_mut().ok_or_else(|| anyhow::anyhow!("Invalid audio list"))?;
            let track = tracks.get_mut(index).ok_or_else(|| anyhow::anyhow!("Audio clip changed; inspect before editing"))?;
            let patch = object(&request["patch"])?;
            if patch.is_empty() { bail!("Audio edit is empty"); }
            for (field, value) in patch {
                if !["start", "offset", "duration", "volume", "fadeIn", "fadeOut"].contains(&field.as_str()) {
                    bail!("Audio editing does not change {field}");
                }
                number(value)?;
                track[field] = value.clone();
            }
        }
        "edit" => {
            if request.get("instanceId").is_some() || request.get("time").is_some() {
                bail!("Standard parameter operations do not take instanceId or time");
            }
            let params = declared_parameters(config)?
                .context("Standard project has no declared parameters")?;
            let name = crate::string_field(request, "parameter")?;
            let field = params
                .get(name)
                .with_context(|| format!("Unknown Standard parameter: {name}"))?;
            if field["kind"] == "table" {
                bail!("Use the table operation to edit table parameter: {name}");
            }
            let new_value = request.get("value").context("Field 'value' is required")?;
            validate_parameter_value(field, new_value, name)?;
            next["values"][name] = new_value.clone();
            document::unfollow_default(&mut next, name);
            crate::normalize_numbers(&mut next["values"]);
        }
        "table" => {
            if request.get("instanceId").is_some() || request.get("time").is_some() {
                bail!("Standard parameter operations do not take instanceId or time");
            }
            let params = declared_parameters(config)?
                .context("Standard project has no declared parameters")?;
            let name = crate::string_field(request, "parameter")?;
            let field = params
                .get(name)
                .with_context(|| format!("Unknown Standard parameter: {name}"))?;
            table::import_standard(&mut next, field, name, request)?;
            document::unfollow_default(&mut next, name);
            crate::normalize_numbers(&mut next["values"]);
        }
        "reset" => {
            if request.get("instanceId").is_some() || request.get("time").is_some() {
                bail!("Standard parameter operations do not take instanceId or time");
            }
            if request.get("settings").is_some() || request.get("timings").is_some() {
                bail!("Standard reset only supports declared parameters");
            }
            let params = declared_parameters(config)?
                .context("Standard project has no declared parameters")?;
            let targets = request
                .get("parameters")
                .and_then(Value::as_array)
                .filter(|items| !items.is_empty())
                .context("Reset requires explicit parameter targets")?;
            let mut seen = HashSet::new();
            for target in targets {
                let target_map = object(target)?;
                if target_map.keys().any(|key| key != "parameter") {
                    bail!("Standard reset targets only accept parameter");
                }
                let name = crate::string_field(target, "parameter")?;
                if !seen.insert(name) {
                    bail!("Duplicate reset target");
                }
                let field = params
                    .get(name)
                    .with_context(|| format!("Unknown Standard parameter: {name}"))?;
                next["values"][name] = field["default"].clone();
                document::link_default(&mut next, params, name);
            }
            crate::normalize_numbers(&mut next["values"]);
        }
        _ => bail!("{operation} requires a Pro project; Standard scene and settings are edited in source"),
    }
    next["revision"] = json!(number(&value["revision"])? as u64 + 1);
    if next["audio"] != value["audio"] { audio_config(config, &next)?; } else { validate(&next, config)?; }
    Ok(next)
}
pub fn usages(value: &Value, sources: &[Value]) -> Result<Vec<Value>> {
    let mut result: Vec<Value> = sources.iter().map(|reference|json!({"kind":"source","reference":reference})).collect();
    for marker in value["timeMarkers"].as_object().into_iter().flat_map(|items|items.values()) {
        if let Some(reference) = marker.get("screenshot") { result.push(json!({"kind":"marker","markerId":marker["id"],"reference":reference})); }
        for reference in marker["attachments"].as_array().into_iter().flatten() { result.push(json!({"kind":"marker","markerId":marker["id"],"reference":reference})); }
    }
    object(value)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn config()->Value { json!({"version":3,"projectType":"standard","runtimeVersion":1,"entry":"./src/scene.js","width":640,"height":360,"duration":4,"fps":30}) }
    fn decimal_config() -> Value {
        serde_json::from_str(r#"{
            "version":3,"projectType":"standard","runtimeVersion":1,"entry":"src/scene.js",
            "width":640.0,"height":360.0,"duration":4.0,"fps":30.0,
            "audio":[{"src":"assets/music.wav","start":0.0,"offset":0.0,"duration":4.0,
                "fadeOut":1.0,"volume":-0.0,"pan":0.0,"stream":0.0}]
        }"#).unwrap()
    }
    #[test]
    fn audio_edits_use_selected_reference_and_history_restores_config() -> Result<()> {
        let mut config=config();config["audio"]=json!([{"src":"assets/hit.wav","start":0,"offset":0.25,"duration":1},{"src":"assets/hit.wav","start":2}]);
        let document=create(&config)?;
        let edited=apply(&document,&config,"audio/config",&json!({"expectedRevision":0,"index":0,"patch":{"start":0.5,"offset":0.75,"duration":0.5,"volume":-6,"fadeIn":0.1,"fadeOut":0.2}}))?;
        assert_eq!(edited["audio"][1],document["audio"][1]);
        assert!(validate(&edited,&config).is_err());
        let next_config=audio_config(&config,&edited)?;validate(&edited,&next_config)?;
        let mut history=crate::undo::History::default();history.record(&document,&edited,&config,true)?;
        let prepared=history.prepare("undo",&edited,&next_config)?;
        assert_eq!(prepared.document["audio"],document["audio"]);let undone=prepared.document.clone();history.commit(prepared)?;
        let restored_config=audio_config(&next_config,&undone)?;
        assert_eq!(history.prepare("redo",&undone,&restored_config)?.document["audio"],edited["audio"]);
        for patch in [json!({"src":"other.wav"}),json!({"duration":-1}),json!({"volume":"loud"}),json!({"loop":true})] {
            assert!(apply(&document,&config,"audio/config",&json!({"expectedRevision":0,"index":0,"patch":patch})).is_err());
        }
        assert!(apply(&document,&config,"audio/config",&json!({"expectedRevision":1,"index":0,"patch":{"start":1}})).is_err());
        Ok(())
    }
    #[test]
    fn normalized_browser_document_accepts_equivalent_config_numbers() -> Result<()> {
        let config = decimal_config();
        let response: Value = serde_json::from_slice(&crate::api::response(&serde_json::to_vec(
            &json!({"operation":"create","schema":config,"initial":{}})
        )?))?;
        let document = &response["result"];
        assert!(document["settings"]["width"].is_u64());
        assert_eq!(crate::api::execute(&json!({"operation":"validate","schema":config,"document":document}))?, Value::Null);
        Ok(())
    }
    #[test]
    fn decimal_config_reconciliation_preserves_marker_workflow() -> Result<()> {
        let config = decimal_config();
        let mut document = create(&config)?;
        crate::normalize_numbers(&mut document);
        let marked = crate::commands::apply(&document, &config, "markers", &json!({
            "expectedRevision":0,"operation":"upsert",
            "markers":[{"id":"note","timeSpace":"project","start":1,"label":"Landing","onResolve":"delete"}]
        }))?;
        let request_version = marked["timeMarkers"]["note"]["requestVersion"].clone();
        let mut changed = config.clone();
        changed["duration"] = json!(6.0);
        changed["audio"][0]["start"] = json!(1.0);
        changed["audio"][0]["duration"] = json!(5.0);
        let mut next = reconcile(&marked, &config, &changed, &[])?;
        crate::normalize_numbers(&mut next);
        validate(&next, &changed)?;
        assert_eq!(next["settings"]["duration"], 6);
        assert_eq!(next["audio"][0]["start"], 1);
        assert_eq!(next["timeMarkers"], marked["timeMarkers"]);
        let done = crate::commands::apply(&next, &changed, "markers", &json!({
            "expectedRevision":next["revision"],"operation":"complete",
            "completions":[{"id":"note","requestVersion":request_version}]
        }))?;
        assert!(markers::pending(&done)?.is_empty());
        Ok(())
    }
    #[test]
    fn number_normalization_does_not_allow_changed_audio_or_settings() -> Result<()> {
        let config = decimal_config();
        let mut document = create(&config)?;
        crate::normalize_numbers(&mut document);
        for (field, value) in [
            ("start", json!(0.25)), ("duration", json!(3.5)), ("volume", json!(-3)),
            ("fadeOut", json!(0.5)), ("src", json!("assets/other.wav")),
            ("muted", json!(true)), ("stream", json!("0")),
        ] {
            let mut changed = document.clone();
            changed["audio"][0][field] = value;
            assert!(validate(&changed, &config).unwrap_err().to_string().contains("Standard audio"), "{field}");
        }
        for (field, value) in [("width", 641), ("height", 361), ("duration", 5), ("fps", 24)] {
            let mut changed = document.clone();
            changed["settings"][field] = json!(value);
            assert!(validate(&changed, &config).unwrap_err().to_string().contains(&format!("Standard {field}")));
        }
        Ok(())
    }
    #[test]
    fn marker_requests_are_versioned_without_layers_and_can_be_completed() -> Result<()> {
        let config=config();let document=create(&config)?;
        assert!(document.get("instances").is_none());
        let first=crate::commands::apply(&document,&config,"markers",&json!({"expectedRevision":0,"operation":"upsert","markers":[{"id":"note","label":"Move title","start":1.2,"timeSpace":"project","anchor":{"x":20,"y":30},"onResolve":"delete"}]}))?;
        let changed=crate::commands::apply(&first,&config,"markers",&json!({"expectedRevision":1,"operation":"upsert","markers":[{"id":"note","notes":"Use orange"}]}))?;
        assert_eq!(markers::list(&changed,&config,&json!({}))?["markers"][0]["requestVersion"],2);
        assert!(crate::commands::apply(&changed,&config,"markers",&json!({"expectedRevision":2,"operation":"complete","completions":[{"id":"note","requestVersion":1}]})).is_err());
        let done=crate::commands::apply(&changed,&config,"markers",&json!({"expectedRevision":2,"operation":"complete","completions":[{"id":"note","requestVersion":2}]}))?;
        assert!(markers::pending(&done)?.is_empty());assert!(done.get("instances").is_none());
        let mut history=crate::undo::History::default();history.record(&document,&first,&config,true)?;
        assert_eq!(history.prepare("undo",&first,&config)?.document.get("timeMarkers"),None);
        Ok(())
    }
    #[test]
    fn marker_numbers_are_issued_once_and_never_reused() -> Result<()> {
        let config=config();let document=create(&config)?;
        let marker=|id:&str|json!({"id":id,"label":"Note","start":1,"timeSpace":"project"});
        let first=crate::commands::apply(&document,&config,"markers",&json!({"expectedRevision":0,"operation":"upsert","markers":[marker("a"),marker("b")]}))?;
        assert_eq!((&first["timeMarkers"]["a"]["number"],&first["timeMarkers"]["b"]["number"],&first["markerSequence"]),(&json!(1),&json!(2),&json!(2)));
        let removed=crate::commands::apply(&first,&config,"markers",&json!({"expectedRevision":1,"operation":"remove","ids":["b"]}))?;
        let next=crate::commands::apply(&removed,&config,"markers",&json!({"expectedRevision":2,"operation":"upsert","markers":[marker("c")]}))?;
        assert_eq!(next["timeMarkers"]["c"]["number"],3);
        let edited=crate::commands::apply(&next,&config,"markers",&json!({"expectedRevision":3,"operation":"upsert","markers":[{"id":"a","notes":"Bigger"}]}))?;
        assert_eq!(edited["timeMarkers"]["a"]["number"],1);
        assert!(crate::commands::apply(&edited,&config,"markers",&json!({"expectedRevision":4,"operation":"upsert","markers":[{"id":"a","number":9}]})).is_err());
        let mut duplicate=edited.clone();duplicate["timeMarkers"]["c"]["number"]=json!(1);
        assert!(validate(&duplicate,&config).is_err());
        let mut legacy=edited.clone();legacy.as_object_mut().unwrap().remove("markerSequence");
        for record in legacy["timeMarkers"].as_object_mut().unwrap().values_mut(){record.as_object_mut().unwrap().remove("number");}
        validate(&legacy,&config)?;
        let listed=markers::list(&legacy,&config,&json!({}))?;
        let numbers:Vec<_>=listed["markers"].as_array().unwrap().iter().map(|record|record["number"].clone()).collect();
        assert_eq!(numbers,vec![json!(1),json!(2)]);
        let migrated=crate::commands::apply(&legacy,&config,"markers",&json!({"expectedRevision":4,"operation":"upsert","markers":[marker("d")]}))?;
        assert_eq!((&migrated["timeMarkers"]["a"]["number"],&migrated["timeMarkers"]["c"]["number"],&migrated["timeMarkers"]["d"]["number"]),(&json!(1),&json!(2),&json!(3)));
        Ok(())
    }
    #[test]
    fn config_updates_preserve_markers_and_types_cannot_switch() -> Result<()> {
        let config=config();let mut document=create(&config)?;document["title"]=json!("My video");
        let mut changed=config.clone();changed["duration"]=json!(6);
        let next=reconcile(&document,&config,&changed,&[])?;
        assert_eq!(next["settings"]["duration"],6);assert_eq!(next["title"],"My video");
        assert!(reconcile(&document,&config,&json!({"projectType":"pro"}),&[]).is_err());
        document["instances"]=json!({});assert!(validate(&document,&config).is_err());
        for broken in [json!({"version":2,"projectType":"pro","runtimeVersion":999}),json!({"version":3,"projectType":"unknown","runtimeVersion":1}),json!({"version":2,"projectType":"standard"}),json!({"version":3,"projectType":"standard","runtimeVersion":2})] {assert!(project::validate(&broken).is_err());}
        Ok(())
    }
    fn parameterized_config() -> Value {
        let mut base = config();
        base["audio"] = json!([{"src":"assets/bgm.wav","start":0,"duration":4}]);
        base["parameters"] = json!({
            "headline": {"kind":"text","default":"Hello","group":"Copy"},
            "speed": {"kind":"number","label":"Speed","default":1.5,"min":0,"max":10,"step":0.5,"unit":"x","group":"Motion"},
            "accent": {"kind":"color","label":"Accent","default":"#ff5500"},
            "showBadge": {"kind":"boolean","default":true},
            "theme": {"kind":"select","label":"Theme","default":"dark","options":[{"label":"Dark","value":"dark"},{"label":"Light","value":"light"}]},
            "rows": {
                "kind":"table",
                "label":"Data Rows",
                "identity":"id",
                "columns":{
                    "id":{"kind":"text","default":"r1"},
                    "value":{"kind":"number","default":10,"min":0,"max":100},
                    "active":{"kind":"boolean","default":true}
                },
                "default":[{"id":"a","value":20,"active":true}]
            }
        });
        base
    }
    #[test]
    fn plain_standard_projects_remain_unchanged_and_reject_parameter_data() -> Result<()> {
        let config = config();
        let document = create(&config)?;
        assert!(document.get("values").is_none());
        assert!(document.get("followDefaults").is_none());
        let mut with_values = document.clone();
        with_values["values"] = json!({});
        assert!(validate(&with_values, &config).is_err());
        let mut with_follow = document.clone();
        with_follow["followDefaults"] = json!([]);
        assert!(validate(&with_follow, &config).is_err());
        assert!(apply(&document, &config, "edit", &json!({"expectedRevision":0,"parameter":"x","value":"a"})).is_err());
        assert!(apply(&document, &config, "reset", &json!({"expectedRevision":0,"parameters":[{"parameter":"x"}]})).is_err());
        assert!(apply(&document, &config, "table", &json!({"expectedRevision":0,"parameter":"x","rows":[]})).is_err());
        Ok(())
    }
    #[test]
    fn parameter_declarations_validate_kinds_ranges_labels_options_keys_and_tables() -> Result<()> {
        let valid = parameterized_config();
        let document = create(&valid)?;
        assert_eq!(document["values"]["headline"], "Hello");
        assert_eq!(document["values"]["rows"], json!([{"id":"a","value":20,"active":true}]));
        assert_eq!(document["followDefaults"], json!(["headline","speed","accent","showBadge","theme","rows"]));

        let invalid_params = [
            json!({"a":{"default":"x"}}),
            json!({"a":{"kind":"geometry","default":{}}}),
            json!({"a":{"kind":"text"}}),
            json!({"a":{"kind":"text","default":"x","label":"   "}}),
            json!({"a":{"kind":"text","default":"x","group":""}}),
            json!({"a":{"kind":"text","default":"x","unknown":1}}),
            json!({"a":{"kind":"number","default":5,"min":10,"max":2}}),
            json!({"a":{"kind":"number","default":20,"min":0,"max":10}}),
            json!({"a":{"kind":"number","default":1,"step":0}}),
            json!({"a":{"kind":"number","default":1,"unit":"  "}}),
            json!({"a":{"kind":"color","default":"not-a-color"}}),
            json!({"a":{"kind":"boolean","default":"true"}}),
            json!({"a":{"kind":"select","default":"x","options":[]}}),
            json!({"a":{"kind":"select","default":"","options":[{"label":"None","value":""}]}}),
            json!({"a":{"kind":"select","default":"x","options":[{"label":"A","value":"x"},{"label":"B","value":"x"}]}}),
            json!({"a":{"kind":"select","default":"x","options":[{"label":"","value":"x"}]}}),
            json!({"a":{"kind":"select","default":"x","options":[{"label":"A","value":"x","extra":1}]}}),
            json!({"a":{"kind":"select","default":"missing","options":[{"label":"A","value":"x"}]}}),
            json!({"__proto__":{"kind":"text","default":"x"}}),
            json!({"constructor":{"kind":"text","default":"x"}}),
            json!({"prototype":{"kind":"text","default":"x"}}),
            json!({" bad":{"kind":"text","default":"x"}}),
            json!({"t":{"kind":"table","identity":"id","columns":{},"default":[]}}),
            json!({"t":{"kind":"table","identity":"missing","columns":{"id":{"kind":"text","default":"a"}},"default":[]}}),
            json!({"t":{"kind":"table","identity":"flag","columns":{"flag":{"kind":"boolean","default":true}},"default":[]}}),
            json!({"t":{"kind":"table","identity":"id","columns":{"id":{"kind":"text","default":"a"},"nested":{"kind":"table","identity":"k","columns":{"k":{"kind":"text","default":"a"}},"default":[]}},"default":[]}}),
            json!({"t":{"kind":"table","identity":"id","columns":{"id":{"kind":"text","default":"a"}},"default":[{"id":"  "}]}}),
            json!({"t":{"kind":"table","identity":"id","columns":{"id":{"kind":"text","default":"a"}},"default":[{"id":"a"},{"id":"a"}]}}),
            json!({"t":{"kind":"table","identity":"id","columns":{"id":{"kind":"number","default":1}},"default":[{"id":1},{"id":1.0}]}}),
            json!({"t":{"kind":"table","identity":"id","columns":{"id":{"kind":"text","default":"a"}},"default":[{"id":"r1","values":{"id":"a"}}]}}),
            json!({"t":{"kind":"table","identity":"id","columns":{"__proto__":{"kind":"text","default":"a"}},"default":[]}}),
            json!({"t":{"kind":"table","identity":"id","columns":{"id":{"kind":"text","default":"a"}},"default":[],"minItems":3,"maxItems":1}}),
            json!({"t":{"kind":"table","identity":"id","columns":{"id":{"kind":"text","default":"a"}},"default":[],"extra":true}}),
        ];
        for params in invalid_params {
            let mut broken = config();
            broken["parameters"] = params.clone();
            assert!(project::validate(&broken).is_err(), "expected invalid parameters: {params}");
        }
        Ok(())
    }
    #[test]
    fn standard_edit_table_reset_and_history_track_follow_defaults() -> Result<()> {
        let config = parameterized_config();
        let doc = create(&config)?;
        let marked = crate::commands::apply(&doc, &config, "markers", &json!({
            "expectedRevision":0,"operation":"upsert",
            "markers":[{"id":"m1","timeSpace":"project","start":1,"label":"Check"}]
        }))?;
        let edited = crate::commands::apply(&marked, &config, "edit", &json!({
            "expectedRevision":1,"parameter":"headline","value":"World"
        }))?;
        assert_eq!(edited["values"]["headline"], "World");
        assert_eq!(edited["followDefaults"], json!(["speed","accent","showBadge","theme","rows"]));
        assert_eq!(edited["timeMarkers"], marked["timeMarkers"]);
        assert_eq!(edited["audio"], marked["audio"]);

        let same_value_edit = crate::commands::apply(&edited, &config, "edit", &json!({
            "expectedRevision":2,"parameter":"speed","value":1.5
        }))?;
        assert_eq!(same_value_edit["values"]["speed"], 1.5);
        assert_eq!(same_value_edit["followDefaults"], json!(["accent","showBadge","theme","rows"]));

        assert!(apply(&same_value_edit, &config, "edit", &json!({
            "expectedRevision":3,"instanceId":"root","parameter":"headline","value":"Nope"
        })).is_err());
        assert!(apply(&same_value_edit, &config, "edit", &json!({
            "expectedRevision":3,"parameter":"rows","value":[]
        })).is_err());

        let tabled = crate::commands::apply(&same_value_edit, &config, "table", &json!({
            "expectedRevision":3,"parameter":"rows",
            "rows":[{"id":"a","value":45},{"id":"b"}]
        }))?;
        assert_eq!(tabled["values"]["rows"], json!([
            {"id":"a","value":45,"active":true},
            {"id":"b","value":10,"active":true}
        ]));
        assert_eq!(tabled["followDefaults"], json!(["accent","showBadge","theme"]));

        let tsv_tabled = crate::commands::apply(&tabled, &config, "table", &json!({
            "expectedRevision":4,"parameter":"rows",
            "text":"id\tvalue\tactive\na\t80\tfalse\nc\t5\ttrue","delimiter":"\t"
        }))?;
        assert_eq!(tsv_tabled["values"]["rows"], json!([
            {"id":"a","value":80,"active":false},
            {"id":"c","value":5,"active":true}
        ]));
        assert!(apply(&tsv_tabled, &config, "table", &json!({
            "expectedRevision":5,"instanceId":"root","parameter":"rows","rows":[]
        })).is_err());

        let reset = crate::commands::apply(&tsv_tabled, &config, "reset", &json!({
            "expectedRevision":5,"parameters":[{"parameter":"headline"},{"parameter":"rows"}]
        }))?;
        assert_eq!(reset["values"]["headline"], "Hello");
        assert_eq!(reset["values"]["rows"], json!([{"id":"a","value":20,"active":true}]));
        assert_eq!(reset["followDefaults"], json!(["headline","accent","showBadge","theme","rows"]));
        assert!(apply(&reset, &config, "reset", &json!({
            "expectedRevision":6,"parameters":[{"instanceId":"root","parameter":"headline"}]
        })).is_err());
        assert!(apply(&reset, &config, "reset", &json!({
            "expectedRevision":6,"settings":["duration"],"parameters":[{"parameter":"headline"}]
        })).is_err());

        let mut independent = crate::undo::History::default();
        independent.record(&marked, &edited, &config, true)?;
        independent.record(&edited, &same_value_edit, &config, false)?;
        let undone = independent.prepare("undo", &same_value_edit, &config)?;
        assert_eq!(undone.document["values"]["headline"], "Hello");
        assert_eq!(undone.document["followDefaults"], json!(["headline","accent","showBadge","theme","rows"]));
        let mut history = crate::undo::History::default();
        history.record(&marked, &edited, &config, true)?;
        history.record(&edited, &same_value_edit, &config, true)?;
        history.record(&same_value_edit, &tabled, &config, true)?;
        history.record(&tabled, &tsv_tabled, &config, true)?;
        history.record(&tsv_tabled, &reset, &config, true)?;
        assert_eq!(history.entries()[0]["parameters"], json!(["headline"]));
        assert_eq!(history.entries()[1]["parameters"], json!(["Speed"]));

        let undo_reset = history.prepare("undo", &reset, &config)?;
        assert_eq!(undo_reset.document["values"]["headline"], "World");
        assert_eq!(undo_reset.document["followDefaults"], json!(["accent","showBadge","theme"]));
        let after_undo_reset = undo_reset.document.clone();
        history.commit(undo_reset)?;
        let redo_reset = history.prepare("redo", &after_undo_reset, &config)?;
        assert_eq!(redo_reset.document["values"]["headline"], "Hello");
        assert_eq!(redo_reset.document["followDefaults"], json!(["headline","accent","showBadge","theme","rows"]));
        Ok(())
    }
    #[test]
    fn standard_reconcile_updates_followed_retains_edited_adds_new_and_rejects_incompatible() -> Result<()> {
        let base = parameterized_config();
        let doc = create(&base)?;
        let edited = apply(&doc, &base, "edit", &json!({"expectedRevision":0,"parameter":"headline","value":"Custom"}))?;
        let edited = apply(&edited, &base, "edit", &json!({"expectedRevision":1,"parameter":"speed","value":8}))?;
        let edited = apply(&edited, &base, "edit", &json!({"expectedRevision":2,"parameter":"theme","value":"light"}))?;

        let mut next = base.clone();
        next["parameters"]["headline"]["default"] = json!("Updated Headline");
        next["parameters"]["accent"]["default"] = json!("#00ff88");
        next["parameters"]["speed"]["default"] = json!(2);
        next["parameters"]["rows"]["default"] = json!([{"id":"z","value":99,"active":false}]);
        next["parameters"]["subtitle"] = json!({"kind":"text","default":"Sub"});
        next["parameters"].as_object_mut().unwrap().shift_remove("showBadge");

        let reconciled = reconcile(&edited, &base, &next, &[])?;
        assert_eq!(reconciled["revision"], 4);
        assert_eq!(reconcile(&reconciled, &next, &next, &[])?, reconciled);
        assert!(apply(&reconciled, &next, "edit", &json!({"expectedRevision":3,"parameter":"speed","value":6})).is_err());
        assert_eq!(reconciled["values"]["headline"], "Custom");
        assert_eq!(reconciled["values"]["speed"], 8);
        assert_eq!(reconciled["values"]["theme"], "light");
        assert_eq!(reconciled["values"]["accent"], "#00ff88");
        assert_eq!(reconciled["values"]["rows"], json!([{"id":"z","value":99,"active":false}]));
        assert_eq!(reconciled["values"]["subtitle"], "Sub");
        assert!(reconciled["values"].get("showBadge").is_none());
        assert_eq!(reconciled["followDefaults"], json!(["accent","rows","subtitle"]));

        let mut narrow_max = next.clone();
        narrow_max["parameters"]["speed"]["max"] = json!(5);
        assert!(reconcile(&reconciled, &next, &narrow_max, &[]).is_err());

        let mut drop_option = next.clone();
        drop_option["parameters"]["theme"]["options"] = json!([{"label":"Dark","value":"dark"}]);
        assert!(reconcile(&reconciled, &next, &drop_option, &[]).is_err());

        let mut change_kind = next.clone();
        change_kind["parameters"]["headline"] = json!({"kind":"color","default":"#ffffff"});
        assert!(reconcile(&reconciled, &next, &change_kind, &[]).is_err());

        let edited_table = apply(&reconciled, &next, "table", &json!({
            "expectedRevision":reconciled["revision"],"parameter":"rows",
            "rows":[{"id":"k1","value":12,"active":true}]
        }))?;
        let mut add_col = next.clone();
        add_col["parameters"]["rows"]["columns"]["note"] = json!({"kind":"text","default":""});
        add_col["parameters"]["rows"]["default"] = json!([{"id":"z","value":99,"active":false,"note":""}]);
        assert!(reconcile(&edited_table, &next, &add_col, &[]).is_err());

        let plain = config();
        let plain_doc = create(&plain)?;
        let upgraded = reconcile(&plain_doc, &plain, &base, &[])?;
        assert_eq!(upgraded["values"]["headline"], "Hello");
        assert_eq!(upgraded["followDefaults"], json!(["headline","speed","accent","showBadge","theme","rows"]));
        let stripped = reconcile(&upgraded, &base, &plain, &[])?;
        assert!(stripped.get("values").is_none());
        assert!(stripped.get("followDefaults").is_none());
        Ok(())
    }
}
