use super::domain;
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::collections::HashMap;

fn option<'a>(options: &'a Value, name: &str) -> Option<&'a str> {
    options[name].as_str()
}

fn page(key: &str, items: Vec<Value>, options: &Value) -> Result<Value> {
    let number = |name, default| -> Result<usize> {
        option(options, name)
            .map(str::parse)
            .transpose()
            .with_context(|| format!("--{name} must be a nonnegative integer"))
            .map(|value| value.unwrap_or(default))
    };
    let (offset, limit) = (number("offset", 0)?, number("limit", 100)?);
    if !(1..=500).contains(&limit) {
        bail!("--limit must be between 1 and 500");
    }
    let total = items.len();
    let items: Vec<_> = items.into_iter().skip(offset).take(limit).collect();
    let end = offset.saturating_add(items.len());
    Ok(
        json!({key:items,"total":total,"offset":offset,"limit":limit,
        "truncated":offset > 0 || end < total,"nextOffset":if end < total { Some(end) } else { None }}),
    )
}

fn version(state: &Value, mut result: Value) -> Value {
    result["revision"] = state["document"]["revision"].clone();
    result["buildId"] = state["buildId"].clone();
    result
}

fn target<'a>(state: &'a Value, options: &Value) -> Result<Option<(&'a Value, &'a Value)>> {
    let Some(id) = option(options, "instance") else {
        if option(options, "parameter").is_some() {
            bail!("--parameter requires --instance");
        }
        return Ok(None);
    };
    let instance = state["document"]["instances"]
        .get(id)
        .with_context(|| format!("Unknown instance {id}; use inspect --view instances"))?;
    let fields =
        &state["schema"]["components"][domain::string(&instance["componentId"])?]["parameters"];
    if let Some(name) = option(options, "parameter") {
        if fields.get(name).is_none() {
            bail!("Unknown parameter {name} on instance {id}; use inspect --view parameters --instance {id}");
        }
    }
    Ok(Some((instance, fields)))
}

fn time_range<'a>(keys: impl IntoIterator<Item = &'a Value>) -> Value {
    let (start, end) = keys
        .into_iter()
        .flat_map(|key| key["occurrences"].as_array().map(|ranges|ranges.iter().flat_map(|range|[range["start"].as_f64(),range["end"].as_f64()]).flatten().collect::<Vec<_>>()).unwrap_or_else(||key["time"].as_f64().into_iter().collect()))
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(start, end), time| {
            (start.min(time), end.max(time))
        });
    if !start.is_finite() {
        return Value::Null;
    }
    json!({"start":start,"end":end,"unit":"seconds","timeSpace":"project"})
}

pub fn keyframes(state: &Value, options: &Value) -> Result<Value> {
    target(state, options)?;
    let listed = domain::selection::list(&state["document"], &state["schema"])?;
    if domain::object(options)?.is_empty() {
        return Ok(version(state, listed));
    }
    let items = listed["keys"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|key| {
            option(options, "instance").is_none_or(|id| key["instanceId"] == id)
                && option(options, "parameter").is_none_or(|name| key["parameter"] == name)
        })
        .cloned()
        .collect();
    Ok(version(state, page("keys", items, options)?))
}

pub fn inspect(state: &Value, options: &Value) -> Result<Value> {
    let standard = state["projectType"] == "standard";
    let view = option(options, "view").unwrap_or("summary");
    let allowed: &[&str] = match view {
        "full" | "summary" => &["view"],
        "instances" => &["view", "instance", "query", "offset", "limit"],
        "parameters" => &["view", "instance", "parameter", "offset", "limit"],
        _ => bail!("--view must be full, summary, instances or parameters"),
    };
    for key in domain::object(options)?.keys() {
        if !allowed.contains(&key.as_str()) {
            bail!("--{key} is not supported by the {view} view; choose instances or parameters for filtered queries");
        }
    }
    if view == "full" {
        return Ok(state.clone());
    }
    if standard {
        if view == "summary" {
            let mut result = json!({"view":"summary","projectType":"standard","entry":state["schema"]["entry"],
                "settings":state["document"]["settings"],"sourceCurrent":state["sourceCurrent"],
                "error":state["error"],"displayed":state["displayed"],"saveError":state["lifecycle"]["saveError"]});
            if let Some(parameters) = state["schema"].get("parameters").and_then(Value::as_object).filter(|parameters| !parameters.is_empty()) {
                result["parameterCount"] = json!(parameters.len());
            }
            for key in ["preparing", "buildsInFlight", "buildPhase", "recovered", "documentConflict", "historyOperation"] {
                if let Some(value) = state.get(key) { result[key] = value.clone(); }
            }
            if let Some(export) = state.get("export").filter(|value| value.is_object()) {
                result["export"] = json!({"id":export["id"],"phase":export["phase"],"locked":export["locked"],"progress":export["progress"],"saved":export["saved"],"error":export["error"]});
            }
            return Ok(version(state, result));
        }
        if view != "parameters" {
            bail!("Standard has no editable layers; inspect its source or use --view parameters for declared parameters");
        }
        if option(options, "instance").is_some() {
            bail!("Standard parameters have no instance; omit --instance");
        }
        let parameters = state["schema"].get("parameters").and_then(Value::as_object);
        let values = state["document"].get("values").and_then(Value::as_object);
        let follow_defaults = state["document"].get("followDefaults").and_then(Value::as_array);
        if let Some(name) = option(options, "parameter") {
            if !parameters.is_some_and(|fields| fields.contains_key(name)) {
                bail!("Unknown parameter {name}; use inspect --view parameters");
            }
        }
        let rows = parameters
            .into_iter()
            .flat_map(|fields| fields.iter())
            .filter(|(name, _)| option(options, "parameter").is_none_or(|wanted| wanted == name.as_str()))
            .map(|(name, field)| {
                let mut contract = field.clone();
                if contract.get("label").is_none_or(Value::is_null) {
                    contract["label"] = json!(name);
                }
                let saved_value = values
                    .and_then(|map| map.get(name))
                    .cloned()
                    .unwrap_or_else(|| field["default"].clone());
                let follows_default = follow_defaults
                    .is_some_and(|keys| keys.iter().any(|key| key == name.as_str()));
                json!({
                    "parameter": name,
                    "contract": contract,
                    "savedValue": saved_value,
                    "sourceDefault": field["default"],
                    "followsDefault": follows_default,
                })
            })
            .collect();
        let mut result = page("items", rows, options)?;
        result["view"] = json!("parameters");
        result["projectType"] = json!("standard");
        result["valueSemantics"] = json!("savedValue is persisted data. Source defaults initialize/reset; keys with followsDefault follow mh.json default edits until changed.");
        return Ok(version(state, result));
    }
    let selected = target(state, options)?;
    let (document, schema) = (&state["document"], &state["schema"]);
    let mut result = match view {
        "summary" => {
            let listed = domain::selection::list(document, schema)?;
            let keys = listed["keys"].as_array().unwrap();
            let mut status = json!({});
            for key in [
                "sourceRevision",
                "sourceCurrent",
                "preparing",
                "buildsInFlight",
                "buildPhase",
                "error",
                "documentConflict",
                "displayed",
            ] {
                if let Some(value) = state.get(key) {
                    status[key] = value.clone();
                }
            }
            status["saveError"] = state["lifecycle"]["saveError"].clone();
            if let Some(export) = state.get("export").filter(|value| value.is_object()) {
                status["export"] = json!({"id":export["id"],"phase":export["phase"],"locked":export["locked"],"progress":export["progress"],"saved":export["saved"],"error":export["error"]});
            }
            status["migration"] = state
                .get("migration")
                .map(|m| json!({"pending":true,"sourceHash":m["sourceHash"]}))
                .unwrap_or(json!({"pending":false}));
            json!({"compositionId":document["compositionId"],"rootInstanceId":document["rootInstanceId"],"settings":document["settings"],
                "instanceCount":domain::object(&document["instances"] )?.len(),"animatedTrackCount":domain::selection::tracks(document, schema)?.len(),
                "keyframeCount":keys.len(),"timeRange":time_range(keys),"status":status,
                "next":["mh inspect --view instances --query <name>","mh inspect --view parameters --instance <id>","mh keyframe list --instance <id>"]})
        }
        "instances" => {
            domain::document::validate(document, schema)?;
            let mut locations = HashMap::new();
            locations.insert(
                domain::string(&document["rootInstanceId"])?,
                (Value::Null, vec![]),
            );
            if let Some(camera) = document["cameraInstanceId"].as_str() {
                locations.insert(camera, (Value::Null, vec![json!("$camera")]));
            }
            let query = option(options, "query").unwrap_or("").to_lowercase();
            let mut rows = Vec::new();
            for (id, name) in domain::document::instance_names(document, schema)? {
                let instance = &document["instances"][&id];
                let (parent, path) = locations
                    .remove(id.as_str())
                    .context("Missing instance ownership path")?;
                let mut child_count = 0;
                for (parameter, field) in domain::object(
                    &schema["components"][domain::string(&instance["componentId"])?]["parameters"],
                )? {
                    let value = &instance["values"][parameter];
                    let children = match field["kind"].as_str() {
                        Some("component") => std::slice::from_ref(value),
                        Some("component-list") => value.as_array().unwrap().as_slice(),
                        _ => continue,
                    };
                    for (index, child) in children.iter().enumerate() {
                        let mut path = path.clone();
                        path.push(json!(parameter));
                        if field["kind"] == "component-list" {
                            path.push(json!(index));
                        }
                        locations.insert(domain::string(&child["$instance"])?, (json!(id), path));
                        child_count += 1;
                    }
                }
                for field in domain::attached::FIELDS {
                  for (index,child) in instance[field].as_array().into_iter().flatten().enumerate(){
                    let mut child_path=path.clone();child_path.push(json!(format!("${field}")));child_path.push(json!(index));
                    locations.insert(domain::string(&child["$instance"] )?,(json!(id),child_path));child_count+=1;
                }
                }
                if option(options, "instance").is_some_and(|wanted| wanted != id) {
                    continue;
                }
                if ![
                    id.as_str(),
                    name.as_str().unwrap(),
                    instance["componentId"].as_str().unwrap(),
                ]
                .iter()
                .any(|text| text.to_lowercase().contains(&query))
                {
                    continue;
                }
                rows.push(json!({"id":id,"name":name,"componentId":instance["componentId"],"parentInstanceId":parent,"path":path,
                    "timing":instance["timing"],"childCount":child_count}));
            }
            page("items", rows, options)?
        }
        "parameters" => {
            let (instance, fields) =
                selected.context("--view parameters requires --instance <id>")?;
            let id = option(options, "instance").unwrap();
            let listed = domain::selection::list(document, schema)?;
            let mut by_parameter: HashMap<&str, Vec<&Value>> = HashMap::new();
            for key in listed["keys"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|key| key["instanceId"] == id && key["parameter"].is_string())
            {
                by_parameter
                    .entry(key["parameter"].as_str().unwrap())
                    .or_default()
                    .push(key);
            }
            let follow_defaults = instance.get("followDefaults").and_then(Value::as_array);
            let rows = domain::object(fields)?.iter().filter(|(name, _)| option(options, "parameter").is_none_or(|wanted| wanted == name.as_str())).map(|(name, field)| {
                let field_keys = by_parameter.get(name.as_str()).map(Vec::as_slice).unwrap_or(&[]);
                let driver = if domain::document::computed(instance, schema, name) { "computed" } else if instance["tracks"].get(name).is_some() { "keyframes" } else if !field_keys.is_empty() { "effect-keyframes" } else { "static" };
                let mut contract = field.clone();
                if option(options, "parameter").is_none() { contract.as_object_mut().unwrap().shift_remove("defaultAnimation"); }
                let mut row = json!({"instanceId":id,"parameter":name,"contract":contract,"savedValue":instance["values"][name],"sourceDefault":field["default"],"driver":driver,
                    "track":{"keyframeCount":field_keys.len(),"timeRange":time_range(field_keys.iter().copied()),"loop":instance["tracks"][name]["loop"]}});
                if let Some(keys) = follow_defaults {
                    row["followsDefault"] = json!(keys.iter().any(|key| key == name.as_str()));
                }
                row
            }).collect();
            let mut result = page("items", rows, options)?;
            result["valueSemantics"] = json!("savedValue is persisted data, not a sampled frame value. Untouched static fields marked followsDefault track source changes. Ordinary edits keep their saved values.");
            result
        }
        _ => unreachable!(),
    };
    result["view"] = json!(view);
    Ok(version(state, result))
}

pub fn text(value: &Value) -> Option<String> {
    let view = value["view"].as_str()?;
    let header = format!(
        "{} · revision {} · build {}",
        view,
        value["revision"],
        value["buildId"].as_str().unwrap_or("unavailable")
    );
    if view == "summary" {
        if value["projectType"] == "standard" {
            let mut status = value.clone();
            for key in ["view", "projectType", "entry", "settings", "revision", "buildId", "userMarkers"] {
                status.as_object_mut().unwrap().shift_remove(key);
            }
            return Some(format!("{header}\nStandard · {}\n{} × {} · {} fps · {} s\nStatus: {}",
                value["entry"].as_str().unwrap_or("scene"), value["settings"]["width"], value["settings"]["height"],
                value["settings"]["fps"], value["settings"]["duration"], status));
        }
        return Some(format!("{header}\n{} × {} · {} fps · {} s\n{} instances · {} animated tracks · {} keys\nProject time range: {}\nStatus: {}\nNext:\n{}",
            value["settings"]["width"],value["settings"]["height"],value["settings"]["fps"],value["settings"]["duration"],
            value["instanceCount"],value["animatedTrackCount"],value["keyframeCount"],value["timeRange"],value["status"],
            value["next"].as_array()?.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("\n")));
    }
    let columns: &[&str] = if view == "instances" {
        &["/id", "/name", "/componentId", "/path"]
    } else {
        &[
            "/parameter",
            "/contract/label",
            "/contract/kind",
            "/driver",
            "/savedValue",
            "/sourceDefault",
            "/followsDefault",
            "/track",
            "/contract/min",
            "/contract/max",
            "/contract/step",
            "/contract/unit",
            "/contract/options",
            "/contract/accept",
            "/contract/animatable",
            "/contract/group",
            "/contract/identity",
        ]
    };
    let mut lines = vec![header];
    lines.extend(value["items"].as_array()?.iter().map(|item| {
        columns
            .iter()
            .filter_map(|path| {
                let value = item.pointer(path).filter(|value| !value.is_null())?;
                Some(format!(
                    "{}={}",
                    path.rsplit('/').next()?,
                    value
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| value.to_string())
                ))
            })
            .collect::<Vec<_>>()
            .join("  ")
    }));
    lines.push(format!(
        "{} of {} results; offset {}; truncated {}; nextOffset {}",
        value["items"].as_array()?.len(),
        value["total"],
        value["offset"],
        value["truncated"],
        value["nextOffset"]
    ));
    Some(lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Value {
        let fixture: Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/domain-contract.json"))
                .unwrap();
        let schema = fixture["schema"].clone();
        let document = domain::document::create(&schema, &json!({})).unwrap();
        json!({"schema":schema,"document":document,"buildId":"test-build","sourceCurrent":false,"preparing":true,"lifecycle":{"saveError":"disk full"},"migration":{"sourceHash":"pending","schema":schema}})
    }
    #[test]
    fn full_state_is_unchanged_and_summary_has_no_schema() {
        let mut state = fixture();
        state["export"] =
            json!({"phase":"completed","locked":false,"preview":{"base64":"x".repeat(1_000_000)}});
        assert_eq!(inspect(&state, &json!({"view":"full"})).unwrap(), state);
        assert_eq!(inspect(&state, &json!({})).unwrap(), inspect(&state, &json!({"view":"summary"})).unwrap(), "Pro defaults to the summary");
        let summary = inspect(&state, &json!({"view":"summary"})).unwrap();
        assert_eq!(
            summary["instanceCount"],
            state["document"]["instances"].as_object().unwrap().len()
        );
        assert_eq!(summary["status"]["saveError"], "disk full");
        assert_eq!(summary["status"]["sourceCurrent"], false);
        assert!(summary["status"]["migration"].get("schema").is_none());
        assert!(summary["status"]["export"].get("preview").is_none());
        assert!(summary.to_string().len() < 5000);
        assert!(summary["keyframeCount"].as_u64().unwrap() > 0);
        assert!(text(&summary).unwrap().contains("Next:"));
    }
    #[test]
    fn standard_defaults_to_status_without_hiding_errors_or_the_explicit_full_view() {
        let state = json!({"projectType":"standard","schema":{"entry":"src/scene.js"},
            "document":{"revision":2,"settings":{"width":640,"height":360,"duration":4,"fps":30}},
            "buildId":"last-good-build","sourceCurrent":false,"preparing":false,"error":"Current source failed",
            "displayed":{"buildId":"last-good-build","time":1},"lifecycle":{"saveError":"disk full"},
            "documentConflict":{"actualHash":"new","expectedHash":"old"},
            "history":{"entries":[{"source":"large private snapshot"}]},
            "export":{"locked":false,"saved":true,"preview":{"base64":"x".repeat(10000)}}});
        let summary = inspect(&state, &json!({})).unwrap();
        assert_eq!(summary, inspect(&state, &json!({"view":"summary"})).unwrap());
        assert_eq!(summary["sourceCurrent"], false);
        assert_eq!(summary["error"], "Current source failed");
        assert_eq!(summary["saveError"], "disk full");
        assert_eq!(summary["documentConflict"], state["documentConflict"]);
        assert_eq!(summary["displayed"], state["displayed"]);
        assert_eq!(summary["revision"], 2);
        assert!(summary.get("schema").is_none());
        assert!(summary.get("history").is_none());
        assert!(summary["export"].get("preview").is_none());
        assert_eq!(inspect(&state, &json!({"view":"full"})).unwrap(), state);
        assert!(text(&summary).unwrap().contains("Current source failed"));
        let mut decorated = summary.clone();
        decorated["userMarkers"] = json!({"version":"reminder-only","pendingCount":1});
        assert!(!text(&decorated).unwrap().contains("reminder-only"), "the CLI output layer prints its marker reminder once");
    }
    #[test]
    fn instances_preserve_duplicate_names_and_paths_with_explicit_pagination() {
        let mut state = fixture();
        let root = state["document"]["rootInstanceId"]
            .as_str()
            .unwrap()
            .to_owned();
        let children: Vec<_> = state["document"]["instances"][&root]["values"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["$instance"].as_str().unwrap().to_owned())
            .collect();
        for id in &children {
            state["document"]["instances"][id]["name"] = json!("same name");
        }
        let result = inspect(
            &state,
            &json!({"view":"instances","query":"same name","limit":"1"}),
        )
        .unwrap();
        assert_eq!(result["total"], 2);
        assert_eq!(result["nextOffset"], 1);
        assert_eq!(result["truncated"], true);
        assert_eq!(result["items"][0]["path"], json!(["items", 0]));
        let next = inspect(
            &state,
            &json!({"view":"instances","query":"same name","limit":"1","offset":"1"}),
        )
        .unwrap();
        assert_eq!(next["items"][0]["id"], children[1]);
        assert!(next["nextOffset"].is_null());
        state["document"] = domain::commands::apply(&state["document"], &state["schema"], "camera", &json!({"operation":"set","parameter":"zoom","value":2,"expectedRevision":0})).unwrap();
        let camera = inspect(&state, &json!({"view":"instances","instance":state["document"]["cameraInstanceId"]})).unwrap();
        assert_eq!(camera["items"][0]["path"], json!(["$camera"]));
        assert!(camera["items"][0]["parentInstanceId"].is_null());
        assert!(inspect(&state, &json!({"view":"instances","limit":"0"})).is_err());
        assert!(inspect(&state, &json!({"view":"instances","offset":"-1"})).is_err());
    }
    #[test]
    fn filtered_keys_retain_project_local_times_and_parameter_drivers() {
        let state = fixture();
        let root = state["document"]["rootInstanceId"].as_str().unwrap();
        let id = state["document"]["instances"][root]["values"]["child"]["$instance"]
            .as_str()
            .unwrap();
        let keys = keyframes(&state, &json!({"instance":id,"parameter":"x"})).unwrap();
        assert_eq!(keys["keys"][0]["time"], 0.25);
        assert_eq!(keys["keys"][0]["localTime"], 0.0);
        assert_eq!(keys["buildId"], "test-build");
        assert_eq!(keys["total"], 2);
        let details = inspect(
            &state,
            &json!({"view":"parameters","instance":id,"parameter":"x"}),
        )
        .unwrap();
        assert_eq!(details["items"][0]["driver"], "keyframes");
        assert!(details["items"][0]["contract"]
            .get("defaultAnimation")
            .is_some());
        let computed = inspect(
            &state,
            &json!({"view":"parameters","instance":root,"parameter":"computedX"}),
        )
        .unwrap();
        assert_eq!(computed["items"][0]["driver"], "computed");
        assert!(keyframes(&state, &json!({"instance":"missing"})).is_err());
        assert!(inspect(&state, &json!({"view":"parameters"})).is_err());
        assert!(inspect(&state, &json!({"query":"no-view"})).is_err());
        assert_eq!(details["items"][0]["followsDefault"], false);
        let title = inspect(&state, &json!({"view":"parameters","instance":root,"parameter":"title"})).unwrap();
        assert_eq!(title["items"][0]["followsDefault"], true);
        let mut legacy = state.clone();
        legacy["document"]["instances"][id].as_object_mut().unwrap().shift_remove("followDefaults");
        let reported = inspect(&legacy, &json!({"view":"parameters","instance":id})).unwrap();
        assert!(reported["items"][0].get("followsDefault").is_none());
    }
    #[test]
    fn standard_parameters_view_reports_values_defaults_follow_links_and_pagination() {
        let plain = json!({"projectType":"standard","schema":{"entry":"src/scene.js"},
            "document":{"revision":0,"settings":{"width":640,"height":360,"duration":4,"fps":30}},
            "buildId":"plain-build","sourceCurrent":true,"lifecycle":{"saveError":null}});
        let plain_summary = inspect(&plain, &json!({})).unwrap();
        assert!(plain_summary.get("parameterCount").is_none());
        let plain_params = inspect(&plain, &json!({"view":"parameters"})).unwrap();
        assert_eq!(plain_params["view"], "parameters");
        assert_eq!(plain_params["projectType"], "standard");
        assert_eq!(plain_params["items"], json!([]));
        assert_eq!(plain_params["total"], 0);
        assert!(inspect(&plain, &json!({"view":"parameters","parameter":"missing"})).is_err());
        assert!(inspect(&plain, &json!({"view":"instances"})).is_err());

        let state = json!({
            "projectType": "standard",
            "buildId": "param-build",
            "sourceCurrent": true,
            "lifecycle": {"saveError": null},
            "schema": {
                "entry": "src/scene.js",
                "parameters": {
                    "title": {"kind": "text", "default": "Hello", "group": "Copy"},
                    "speed": {"kind": "number", "label": "Speed", "default": 1.0, "min": 0.1, "max": 4.0, "step": 0.1, "unit": "x"},
                    "data": {
                        "kind": "table",
                        "label": "Rows",
                        "identity": "id",
                        "columns": {"id": {"kind": "text", "default": ""}, "score": {"kind": "number", "default": 0}},
                        "default": [{"id": "a", "score": 1}]
                    }
                }
            },
            "document": {
                "revision": 4,
                "settings": {"width": 640, "height": 360, "duration": 4, "fps": 30},
                "values": {
                    "title": "Updated",
                    "speed": 1.0,
                    "data": [{"id": "a", "score": 2}]
                },
                "followDefaults": ["speed"]
            }
        });
        let summary = inspect(&state, &json!({})).unwrap();
        assert_eq!(summary["parameterCount"], 3);
        let first_page = inspect(&state, &json!({"view":"parameters","limit":"2","offset":"0"})).unwrap();
        assert_eq!(first_page["revision"], 4);
        assert_eq!(first_page["buildId"], "param-build");
        assert_eq!(first_page["total"], 3);
        assert_eq!(first_page["truncated"], true);
        assert_eq!(first_page["nextOffset"], 2);
        assert_eq!(first_page["items"].as_array().unwrap().len(), 2);
        assert_eq!(first_page["items"][0]["parameter"], "title");
        assert_eq!(first_page["items"][0]["contract"]["label"], "title");
        assert_eq!(first_page["items"][0]["savedValue"], "Updated");
        assert_eq!(first_page["items"][0]["sourceDefault"], "Hello");
        assert_eq!(first_page["items"][0]["followsDefault"], false);
        assert!(first_page["items"][0].get("instanceId").is_none());
        assert_eq!(first_page["items"][1]["parameter"], "speed");
        assert_eq!(first_page["items"][1]["followsDefault"], true);
        let second_page = inspect(&state, &json!({"view":"parameters","limit":"2","offset":"2"})).unwrap();
        assert_eq!(second_page["items"].as_array().unwrap().len(), 1);
        assert_eq!(second_page["items"][0]["parameter"], "data");
        assert_eq!(second_page["items"][0]["savedValue"], json!([{"id":"a","score":2}]));
        assert!(second_page["nextOffset"].is_null());
        let single = inspect(&state, &json!({"view":"parameters","parameter":"speed"})).unwrap();
        assert_eq!(single["total"], 1);
        assert_eq!(single["items"][0]["contract"]["unit"], "x");
        assert!(text(&single).unwrap().contains("followsDefault=true"));
        assert!(inspect(&state, &json!({"view":"parameters","instance":"root"})).is_err());
        assert!(inspect(&state, &json!({"view":"parameters","parameter":"unknown"})).is_err());
    }
}
