use super::{object, string, values};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};

pub fn validate_removal(before: &Value, after: &Value, sources: &[Value]) -> Result<()> {
    for hash in before["assetLibrary"]
        .as_object()
        .into_iter()
        .flat_map(|library| library.keys())
    {
        if after["assetLibrary"].get(hash).is_none()
            && sources.iter().any(|reference| reference["$asset"] == *hash)
        {
            bail!("Asset is still referenced by source imports");
        }
    }
    Ok(())
}

pub fn usages(document: &Value, schema: &Value, sources: &[Value]) -> Result<Vec<Value>> {
    if crate::standard::is_standard(document) { return crate::standard::usages(document, sources); }
    let mut result = Vec::new();
    for (id, instance) in object(&document["instances"])? {
        for (name, field) in
            object(&schema["components"][string(&instance["componentId"])?]["parameters"])?
        {
            if field["kind"] == "asset" && !instance["values"][name].is_null() {
                result.push(json!({"kind":"parameter","instanceId":id,"parameter":name,"reference":instance["values"][name]}));
            }
            if field["kind"] == "effects" {
                for effect in instance["values"][name]
                    .as_array()
                    .context("Invalid effects")?
                {
                    for (key, field) in
                        object(&values::effect_definitions()[string(&effect["type"])?])?
                    {
                        if field["kind"] == "asset" && !effect["params"][key].is_null() {
                            result.push(json!({"kind":"effect","instanceId":id,"parameter":name,"effectId":effect["id"],"name":key,"reference":effect["params"][key]}));
                        }
                    }
                }
            }
        }
    }
    fn defaults(
        result: &mut Vec<Value>,
        component: &str,
        name: &str,
        value: &Value,
        kind: &Value,
    ) -> Result<()> {
        if kind == "asset" && values::asset(value) {
            result.push(json!({"kind":"default","componentId":component,"parameter":name,"reference":value}));
        }
        if kind == "effects" {
            for effect in value.as_array().into_iter().flatten() {
                for (key, field) in object(&values::effect_definitions()[string(&effect["type"])?])?
                {
                    if field["kind"] == "asset" && !effect["params"][key].is_null() {
                        result.push(json!({"kind":"default","componentId":component,"parameter":name,"effectId":effect["id"],"name":key,"reference":effect["params"][key]}));
                    }
                }
            }
        }
        Ok(())
    }
    for (component, contract) in object(&schema["components"])? {
        for (name, field) in object(&contract["parameters"])? {
            defaults(
                &mut result,
                component,
                name,
                &field["default"],
                &field["kind"],
            )?;
            if matches!(field["kind"].as_str(), Some("component" | "component-list")) {
                let mut initial = Vec::new();
                if field["kind"] == "component" {
                    if let Some(props) = field.get("initialProps") {
                        initial.push(props);
                    }
                } else {
                    initial.extend(field["initialItems"].as_array().into_iter().flatten());
                    initial.extend(
                        field["presets"]
                            .as_object()
                            .into_iter()
                            .flat_map(|map| map.values())
                            .map(|preset| &preset["values"]),
                    );
                }
                for props in initial {
                    for (key, value) in object(props)? {
                        defaults(
                            &mut result,
                            component,
                            &format!("{name}.{key}"),
                            value,
                            &schema["components"][string(&field["componentId"])?]["parameters"]
                                [key]["kind"],
                        )?;
                    }
                }
            }
        }
    }
    for font in schema["fonts"].as_array().into_iter().flatten() {
        for face in font["faces"].as_array().into_iter().flatten() {
            result.push(json!({"kind":"font","family":font["family"],"reference":face["asset"]}));
        }
    }
    fn annotation_assets(value: &Value, marker: &Value, result: &mut Vec<Value>) {
        if values::asset(value) {
            let mut usage=json!({"kind":"marker","markerId":marker["id"],"reference":value});
            if let Some(id)=marker["target"].get("instanceId") { usage["instanceId"]=id.clone(); }
            if let Some(id)=marker["target"].get("componentId") { usage["componentId"]=id.clone(); }
            result.push(usage);
        } else if let Some(object)=value.as_object() {
            for child in object.values() { annotation_assets(child,marker,result); }
        } else if let Some(array)=value.as_array() {
            for child in array { annotation_assets(child,marker,result); }
        }
    }
    for marker in document["timeMarkers"].as_object().into_iter().flat_map(|markers|markers.values()){
        if let Some(reference) = marker.get("screenshot") {
            result.push(json!({"kind":"marker","markerId":marker["id"],"reference":reference}));
        }
        for reference in marker["attachments"].as_array().into_iter().flatten() {
            result.push(json!({"kind":"marker","markerId":marker["id"],"reference":reference}));
        }
        if marker["timeSpace"]=="source"{result.push(json!({"kind":"marker","markerId":marker["id"],"instanceId":marker["source"]["instanceId"],"reference":marker["source"]["asset"]}));}
        if let Some(context)=marker.get("context") { annotation_assets(context,marker,&mut result); }
    }
    for reference in sources {
        result.push(json!({"kind":"source","reference":reference}));
    }
    Ok(result)
}
pub fn runtime_references(
    document: &Value,
    schema: &Value,
    sources: &[Value],
) -> Result<Vec<Value>> {
    let mut references = serde_json::Map::new();
    for usage in usages(document, schema, sources)? {
        if !matches!(
            usage["kind"].as_str(),
            Some("parameter" | "effect" | "font" | "source")
        ) {
            continue;
        }
        let reference = usage["reference"].clone();
        if !values::asset(&reference) {
            bail!("Invalid asset reference");
        }
        references.insert(string(&reference["$asset"])?.to_owned(), reference);
    }
    Ok(references.into_values().collect())
}

pub fn retained(document: &Value, schema: &Value, sources: &[Value]) -> Result<Vec<Value>> {
    let mut references = serde_json::Map::new();
    let mut all = usages(document, schema, sources)?
        .into_iter()
        .map(|usage| usage["reference"].clone())
        .collect::<Vec<_>>();
    all.extend(
        document["assetLibrary"]
            .as_object()
            .into_iter()
            .flat_map(|map| map.values())
            .map(|entry| entry["reference"].clone()),
    );
    for reference in all {
        if !values::original(&reference) {
            bail!("Invalid asset reference");
        }
        let hash = string(&reference["$asset"])?.to_owned();
        if references
            .get(&hash)
            .is_some_and(|previous: &Value| previous["kind"] != reference["kind"])
        {
            bail!("Asset references disagree on original kind");
        }
        references.insert(hash, reference);
    }
    Ok(references.into_values().collect())
}
pub fn edit(document: &mut Value, schema: &Value, request: &Value) -> Result<()> {
    let current_usages = usages(document, schema, &[])?;
    let operation = string(&request["operation"])?;
    if document.get("assetLibrary").is_none() {
        document["assetLibrary"] = json!({});
    }
    match operation {
        "put" => {
            let reference = &request["reference"];
            if !values::asset(reference) {
                bail!("Managed asset reference required");
            }
            let hash = string(&reference["$asset"])?;
            let old = &document["assetLibrary"][hash];
            document["assetLibrary"][hash] = json!({"reference":reference,"label":request.get("label").filter(|value|!value.is_null()).or_else(||old.get("label")).unwrap_or(&reference["name"]),"tags":request.get("tags").filter(|value|!value.is_null()).or_else(||old.get("tags")).cloned().unwrap_or(json!([]))});
        }
        "replace" => {
            let hash = string(&request["assetId"])?;
            let replacement = &request["replacement"];
            if !values::asset(replacement) {
                bail!("Replacement source and managed target required");
            }
            let edits = current_usages
                .iter()
                .filter(|usage| {
                    usage["reference"]["$asset"] == hash
                        && matches!(usage["kind"].as_str(), Some("parameter" | "effect"))
                })
                .collect::<Vec<_>>();
            if edits.is_empty() {
                bail!(
                    "No editable data references; source/default references require source editing"
                );
            }
            for usage in edits {
                if usage["reference"]["kind"] != replacement["kind"] {
                    bail!("Replacement asset kind differs");
                }
                let value = &mut document["instances"][string(&usage["instanceId"])?]["values"]
                    [string(&usage["parameter"])?];
                if usage["kind"] == "parameter" {
                    *value = replacement.clone();
                    crate::audio::reset_source_track(
                        &mut document["instances"][string(&usage["instanceId"])?], schema,
                        string(&usage["parameter"])?, &usage["reference"],
                    );
                } else {
                    let effect = value
                        .as_array_mut()
                        .unwrap()
                        .iter_mut()
                        .find(|effect| effect["id"] == usage["effectId"])
                        .unwrap();
                    effect["params"][string(&usage["name"])?] = replacement.clone();
                }
            }
        }
        "rename" | "tags" | "remove" => {
            let hash = string(&request["assetId"])?;
            if document["assetLibrary"].get(hash).is_none() {
                bail!("Asset is not pinned in this library");
            }
            match operation {
                "rename" => document["assetLibrary"][hash]["label"] = request["label"].clone(),
                "tags" => document["assetLibrary"][hash]["tags"] = request["tags"].clone(),
                _ => {
                    if current_usages
                        .iter()
                        .any(|usage| usage["reference"]["$asset"] == hash)
                    {
                        bail!("Asset is still referenced by data or declarations");
                    }
                    document["assetLibrary"]
                        .as_object_mut()
                        .unwrap()
                        .shift_remove(hash);
                }
            }
        }
        _ => bail!("Unknown asset library operation"),
    }
    if document["assetLibrary"].as_object().unwrap().is_empty() {
        document
            .as_object_mut()
            .unwrap()
            .shift_remove("assetLibrary");
    }
    Ok(())
}

/// Resolve shorthand only from known originals; never guess asset kind or name.
pub fn resolve_reference(document: &Value, schema: &Value, input: &Value) -> Result<Value> {
    if let Some(hash) = input.as_str() {
        if let Some(reference) = document["assetLibrary"][hash].get("reference") {
            return Ok(reference.clone());
        }
        return retained(document, schema, &[])?.into_iter()
            .find(|reference| reference["$asset"] == hash)
            .with_context(|| format!("Unknown asset hash '{hash}'; import the original first or provide its full asset reference"));
    }
    if !values::asset(input) { bail!("Expected an asset hash or full asset reference"); }
    Ok(input.clone())
}
