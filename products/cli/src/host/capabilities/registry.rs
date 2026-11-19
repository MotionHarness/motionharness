//! One authored operation registry; public descriptions and batch schemas are derived.
use serde::Deserialize;
use serde_json::{json, Map, Value};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Registry {
    version: u32,
    scope: String,
    offline_commands: Value,
    schemas: Map<String, Value>,
    operations: Vec<Operation>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Operation {
    id: String,
    description: String,
    route: Option<String>,
    versioned: bool,
    #[serde(default)]
    target: bool,
    batch_order: Option<usize>,
    request: Value,
    #[serde(default)]
    cli_examples: Vec<String>,
}

fn expand(value: &Value, schemas: &Map<String, Value>) -> Value {
    match value {
        Value::Object(object) => {
            if let Some(name) = object.get("$ref") {
                return expand(
                    &schemas[name.as_str().expect("schema reference name")],
                    schemas,
                );
            }
            Value::Object(
                object
                    .iter()
                    .map(|(key, value)| (key.clone(), expand(value, schemas)))
                    .collect(),
            )
        }
        Value::Array(values) => {
            Value::Array(values.iter().map(|value| expand(value, schemas)).collect())
        }
        _ => value.clone(),
    }
}

pub(super) fn build() -> Value {
    let registry: Registry = serde_json::from_str(include_str!("registry.json"))
        .expect("valid embedded capability registry");
    let mut definitions = Map::new();
    let mut actions = Vec::new();
    let mut variants = Vec::new();
    for operation in registry.operations {
        let cli = crate::cli::syntax_for(&operation.id);
        let mut request = expand(&operation.request, &registry.schemas);
        request["type"] = json!("object");
        request["additionalProperties"] = json!(false);
        if operation.id == "render.plan" {
            request["required"] = json!([]);
        }
        if operation.target {
            let mut properties =
                json!({"instanceId":{"type":"string"},"parameter":{"type":"string"}})
                    .as_object()
                    .unwrap()
                    .clone();
            properties.extend(request["properties"].as_object().unwrap().clone());
            request["properties"] = Value::Object(properties);
        }
        if let Some(order) = operation.batch_order {
            let route = operation.route.as_ref().expect("batch operation route");
            let mut variant = request.clone();
            let mut properties = Map::new();
            properties.insert("type".into(), json!({"const":route}));
            properties.extend(variant["properties"].as_object().unwrap().clone());
            if route == "markers" { properties.remove("handoff"); }
            variant["properties"] = Value::Object(properties);
            variant["required"]
                .as_array_mut()
                .unwrap()
                .insert(0, json!("type"));
            variants.push((order, variant));
        }
        if operation.versioned {
            let mut properties = Map::new();
            properties.insert(
                "expectedRevision".into(),
                json!({"type":"integer","minimum":0}),
            );
            properties.insert("expectedBuildId".into(), json!({"type":"string"}));
            properties.extend(request["properties"].as_object().unwrap().clone());
            request["properties"] = Value::Object(properties);
            request["required"]
                .as_array_mut()
                .unwrap()
                .splice(0..0, [json!("expectedRevision"), json!("expectedBuildId")]);
        }
        actions.push(json!({"id":operation.id,"description":operation.description,"cli":cli,"details":format!("describe {} [--project <directory>]",operation.id)}));
        let mut definition = json!({"id":operation.id,"description":operation.description,"cli":cli,"versioned":operation.versioned,"requestSchema":request});
        if !operation.cli_examples.is_empty() {
            definition["cliExamples"] = json!(operation.cli_examples);
        }
        if operation.versioned {
            definition["cliInput"] = json!("CLI supplies expectedRevision/expectedBuildId. Omit them from CLI payloads; requestSchema describes the HTTP request.");
        }
        if matches!(operation.id.as_str(), "render" | "render.plan") {
            let mut payload = expand(&registry.schemas["exportRequest"], &registry.schemas);
            // Both CLI commands accept export options directly. Render infers the
            // format from its output path; plan defaults to MP4.
            payload["required"] = json!([]);
            if operation.id == "render.plan" {
                payload["properties"]["format"]["default"] = json!("mp4");
            }
            definition["cliRequestSchema"] = payload;
            definition["cliInput"] = json!(if operation.id == "render" {
                "Pass export options directly using cliRequestSchema; do not wrap them in request. CLI infers an omitted format from the output extension, supplies version preconditions and a default owner, and wraps the options for HTTP. Use --owner for a persistent caller task identifier, separately from export options. requestSchema describes that HTTP request."
            } else {
                "Pass export options directly using cliRequestSchema; do not wrap them in request. An omitted format defaults to mp4."
            });
        }
        if let Some(route) = operation.route {
            definition["method"] = json!("POST");
            definition["route"] = json!(route);
        }
        assert!(
            definitions.insert(operation.id, definition).is_none(),
            "duplicate operation"
        );
    }
    for (name, description, required, properties) in [
        ("status", "Read optional DaVinci installation, connection and source bindings", json!([]), json!({})),
        ("sidebar-guide", "Read optional sidebar setup instructions and the illustrated guide without modifying Resolve", json!([]), json!({"inline":{"type":"boolean"}})),
        ("action-prepare", "Read and freeze a send or update destination for confirmation; does not render or write Resolve", json!(["operation","idempotencyKey"]), json!({"operation":{"enum":["send","update"]},"bindingId":{"type":"string"},"idempotencyKey":{"type":"string"},"export":{"type":"object"},"scope":{"type":"object"},"timelineId":{"type":"string"},"track":{"type":"integer","minimum":1},"recordFrame":{"type":"integer","minimum":0}})),
        ("inspect", "Read current source and binding state; mode status reads identity without scanning timelines or changing pages", json!([]), json!({"bindingId":{"type":"string"},"sourceId":{"type":"string"},"mode":{"enum":["full","status"]}})),
        ("send", "Render ordinary media and insert it into Resolve; acknowledge a durable task immediately", json!(["idempotencyKey"]), json!({"idempotencyKey":{"type":"string"},"export":{"type":"object"},"scope":{"type":"object"},"timelineId":{"type":"string"},"track":{"type":"integer","minimum":1},"recordFrame":{"type":"integer","minimum":0},"outputSpec":{"type":"object"},"expectedContentVersion":{"type":"string"},"expectedTimelineFingerprint":{"type":"string"}})),
        ("update", "Update one media binding and all its instances in the current Resolve project", json!(["bindingId","idempotencyKey"]), json!({"bindingId":{"type":"string"},"idempotencyKey":{"type":"string"},"expectedRevision":{"type":"integer"},"expectedContentVersion":{"type":"string"},"expectedMediaFingerprint":{"type":"string"},"export":{"type":"object"}})),
        ("task", "Read a task by taskId or recover its ID after a lost response using idempotencyKey", json!([]), json!({"taskId":{"type":"string"},"idempotencyKey":{"type":"string"}})),
        ("cancel", "Cancel only the requested bridge task", json!(["taskId"]), json!({"taskId":{"type":"string"}})),
        ("edit", "Open the linked editable MotionHarness source", json!([]), json!({"bindingId":{"type":"string"},"sourceId":{"type":"string"}})),
    ] {
        let command = if name == "sidebar-guide" { name.to_owned() } else { name.replace('-', " ") };
        let id = format!("bridge.davinci.{}", name.replace('-', "."));
        let cli = format!("bridge davinci {command} --json <JSON> [--project <directory>]");
        actions.push(json!({"id":id,"description":description,"cli":cli,"details":format!("describe {id}"),"optionalComponent":"davinci"}));
        definitions.insert(id.clone(),json!({"id":id,"description":description,"cli":cli,"versioned":false,"optionalComponent":"davinci","method":"POST","route":format!("bridge/davinci/{name}"),"requestSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false},"availability":"Install explicitly with mh bridge davinci install; discover actual host support with bridge davinci doctor"}));
    }
    variants.sort_by_key(|(order, _)| *order);
    definitions.get_mut("batch").expect("batch capability")["requestSchema"]["properties"]
        ["operations"] = json!({"type":"array","minItems":1,"maxItems":128,"items":{"oneOf":variants.into_iter().map(|(_, value)|value).collect::<Vec<_>>()}});
    json!({"definitions":definitions,"catalog":{"version":registry.version,"scope":registry.scope,"actions":actions,"offlineCommands":registry.offline_commands}})
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    fn canonical(value: Value) -> Value {
        match value {
            Value::Object(object) => {
                let mut entries = object.into_iter().collect::<Vec<_>>();
                entries.sort_by(|a, b| a.0.cmp(&b.0));
                Value::Object(
                    entries
                        .into_iter()
                        .map(|(key, value)| (key, canonical(value)))
                        .collect(),
                )
            }
            Value::Array(values) => Value::Array(values.into_iter().map(canonical).collect()),
            _ => value,
        }
    }

    #[test]
    fn export_cli_payloads_share_http_options_without_the_envelope() {
        let generated = build();
        let render = &generated["definitions"]["render"];
        let plan = &generated["definitions"]["render.plan"];
        assert_eq!(render["cliRequestSchema"]["properties"], render["requestSchema"]["properties"]["request"]["properties"]);
        assert_eq!(render["cliRequestSchema"]["additionalProperties"], false);
        assert_eq!(render["requestSchema"]["properties"]["expectedSourceHash"]["type"], "string");
        assert!(render["cliRequestSchema"]["properties"].get("expectedSourceHash").is_none());
        assert_eq!(render["cliRequestSchema"]["required"], json!([]));
        assert!(render["cli"].as_str().unwrap_or("").contains("--owner") || crate::cli::syntax_for("render").contains("--owner"));
        assert_eq!(plan["cliRequestSchema"]["properties"]["format"]["default"], "mp4");
        assert_eq!(plan["requestSchema"]["required"], json!([]));
        assert_eq!(render["requestSchema"]["required"], json!(["expectedRevision", "expectedBuildId", "request"]));
        for definition in [render, plan] {
            let mut options = json!({});
            let example = definition["cliExamples"][0].as_str().unwrap();
            let payload: Value = serde_json::from_str(example.split("--json '").nth(1).unwrap().trim_end_matches('\'')).unwrap();
            options.as_object_mut().unwrap().extend(payload.as_object().unwrap().clone());
            if options.get("format").is_none() { options["format"] = json!("mp4"); }
            let settings = json!({"width":160,"height":90,"fps":30,"duration":1});
            assert_eq!(crate::host::domain::export_plan::plan(&settings, &options).unwrap()["frameCount"], 30);
        }
    }

    #[test]
    fn preserves_public_descriptions() {
        let generated = build();
        assert_eq!(generated["definitions"].as_object().unwrap().len(), 78);
        assert_eq!(generated["definitions"]["bridge.davinci.sidebar.guide"]["route"], "bridge/davinci/sidebar-guide");
        assert_eq!(generated["definitions"]["bridge.davinci.sidebar.guide"]["requestSchema"]["properties"]["inline"]["type"], "boolean");
        assert_eq!(generated["definitions"]["instances.delete"]["route"], "instances/delete");
        assert_eq!(generated["definitions"]["instances.delete"]["requestSchema"]["properties"]["instanceIds"]["minItems"], 1);
        let retime=&generated["definitions"]["time-retime"];
        assert_eq!(retime["route"],"time-remap/retime");
        assert_eq!(retime["requestSchema"]["properties"]["operation"]["enum"],json!(["ensure","add","move","remove","speed","easing","reset"]));
        assert_eq!(generated["definitions"]["elements"]["route"], "elements");
        assert_eq!(generated["definitions"]["elements"]["requestSchema"]["properties"]["operation"]["enum"],json!(["add","duplicate","remove"]));
        let standard_audio=&generated["definitions"]["audio.config"];
        assert_eq!(standard_audio["route"],"audio/config");
        assert_eq!(standard_audio["requestSchema"]["properties"]["operation"]["enum"],json!(["edit","delete"]));
        assert_eq!(standard_audio["requestSchema"]["properties"]["patch"]["additionalProperties"],false);
        let audio=&generated["definitions"]["audio"]["requestSchema"];
        assert_eq!(audio["properties"]["timeSpace"]["default"],"parent");
        assert_eq!(audio["properties"]["operation"]["enum"],json!(["add","remove","duplicate","reparent","link-video","unlink-video"]));
        let existing_sound=audio["allOf"].as_array().unwrap().iter().find(|condition| condition["if"]["properties"]["operation"]["enum"]==json!(["remove","duplicate","link-video","unlink-video"])).unwrap();
        assert_eq!(existing_sound["then"]["required"],json!(["instanceId"]));
        assert_eq!(audio["properties"]["asset"]["oneOf"][0]["type"],"string");
        assert!(generated["definitions"]["audio.context"]["requestSchema"]["properties"].get("instance").is_some());
        assert!(generated["definitions"]["markers"]["requestSchema"]["properties"]["markers"]["items"]["properties"].get("kind").is_none());
        let markers = &generated["definitions"]["markers"]["requestSchema"]["properties"];
        assert_eq!(markers["handoff"]["required"],json!(["project","instanceIds"]));
        assert_eq!(markers["markers"]["items"]["properties"]["intent"]["properties"]["kind"]["const"],"pro-edit");
        assert!(generated["definitions"]["markers"]["cli"].as_str().unwrap().contains("marker complete"));
        assert_eq!(markers["operation"]["enum"], json!(["upsert", "remove", "replace", "complete", "progress"]));
        assert_eq!(markers["completions"]["items"]["required"], json!(["id", "requestVersion"]));
        assert_eq!(markers["markers"]["items"]["properties"]["timeSpace"]["enum"], json!(["project", "source", "object", "none"]));
        let attachments = &markers["markers"]["items"]["properties"]["attachments"];
        let anchor = &markers["markers"]["items"]["properties"]["anchor"];
        assert_eq!(anchor["properties"]["width"]["exclusiveMinimum"], 0);
        assert_eq!(anchor["properties"]["height"]["exclusiveMinimum"], 0);
        assert_eq!(anchor["dependentRequired"]["width"], json!(["height"]));
        assert_eq!(anchor["dependentRequired"]["height"], json!(["width"]));
        assert_eq!(attachments["maxItems"], 6);
        assert_eq!(attachments["items"]["properties"]["kind"]["enum"], json!(["image", "font", "video", "audio", "file"]));
        assert_eq!(markers["attachmentUploads"]["items"]["properties"]["reference"], attachments["items"]);
        assert_eq!(markers["attachmentUploads"]["maxItems"], 7);
        assert_eq!(markers["markers"]["items"]["properties"]["screenshot"]["oneOf"][0]["allOf"][1]["properties"]["kind"]["const"], "image");
        let marker_batch = generated["definitions"]["batch"]["requestSchema"]["properties"]["operations"]["items"]["oneOf"].as_array().unwrap().iter().find(|variant| variant["properties"]["type"]["const"] == "markers").unwrap();
        assert!(marker_batch["properties"].get("handoff").is_none(),"handoff is a standalone host operation");
        assert_eq!(marker_batch["properties"]["attachmentUploads"], markers["attachmentUploads"]);
        let geometry=&generated["definitions"]["geometry"]["requestSchema"]["properties"];
        assert!(geometry.get("fixedFraction").is_some());
        assert!(geometry.get("fixedAnchor").is_none());
        assert_eq!(geometry["unit"]["enum"],json!(["px","composition-percent"]));
        let sequence=&generated["definitions"]["sequence"]["requestSchema"]["properties"];
        assert!(sequence.get("modeParameter").is_some());
        assert_eq!(sequence["timing"]["properties"]["spacing"]["enum"],json!(["fixed","fit"]));
        for axis in ["scaleX", "scaleY"] {
            assert!(geometry["value"]["properties"][axis].get("exclusiveMinimum").is_none());
        }
        let effect = &generated["definitions"]["effects"]["requestSchema"]["properties"]["effect"];
        assert_eq!(effect["allOf"][0]["then"]["not"]["required"], json!(["intensity"]));
        let keys = &generated["definitions"]["keyframes.selection"]["requestSchema"]["properties"];
        assert_eq!(keys["operation"]["enum"], json!(["move", "scale", "easing", "remove", "copy", "paste"]));
        assert!(keys.get("groupIds").is_none());
        assert!(keys["keyframes"]["items"]["properties"].get("groupId").is_none());
        assert_eq!(keys["keyframes"]["items"]["additionalProperties"], false);
        let select = generated["definitions"]["studio.control"]["requestSchema"]["properties"]["operation"]["oneOf"].as_array().unwrap().iter().find(|variant| variant["properties"]["type"]["const"] == "select").unwrap();
        assert_eq!(select["properties"]["keyframes"]["required"], json!(["keys"]));
        assert!(select["properties"]["keyframes"]["properties"].get("groupIds").is_none());
        let outputs=&generated["definitions"]["render"]["requestSchema"]["properties"]["request"]["properties"];
        assert_eq!(outputs["format"]["enum"],json!(["png","mp4","mov","gif","webp","apng","png-sequence","wav"]));
        assert_eq!(outputs["codec"]["enum"],json!(["h264","hevc","prores-422","prores-422-hq","prores-4444","prores-4444-xq"]));
        // Digest of the unified authoring contract, including all 28 batch variants.
        // This avoids keeping a second expanded definition tree in test fixtures.
        let bytes = serde_json::to_vec(&canonical(generated["definitions"].clone())).unwrap();
        assert_eq!(
            format!("{:x}", Sha256::digest(bytes)),
            "7b75f644040896427de3e0242e7dffa9debbc5f8ef46b555470f36921ddde37a"
        );
    }
}
