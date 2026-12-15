use super::{animation, number, object, safe_integer, string, uuid, values};
use anyhow::{bail, Context, Result};
use serde_json::{json, Map, Value};
use std::collections::HashSet;

pub(crate) fn preserve_legacy_defaults(document: &Value, subtree: &mut Value) -> Result<()> {
    let root = string(&document["rootInstanceId"])?;
    if document["instances"][root].get("followDefaults").is_none() {
        for child in subtree["instances"].as_object_mut().unwrap().values_mut() {
            child.as_object_mut().unwrap().shift_remove("followDefaults");
        }
    }
    Ok(())
}

pub(crate) fn is_follow_eligible_field(schema: &Value, component: &str, name: &str) -> bool {
    if schema["cameraComponentId"].as_str() == Some(component)
        || component == crate::audio::COMPONENT
        || component == crate::elements::TEXT
    {
        return false;
    }
    let Some(contract) = schema["components"].get(component) else {
        return false;
    };
    let Some(field) = contract["parameters"].get(name) else {
        return false;
    };
    if !matches!(
        field["kind"].as_str(),
        Some("text" | "number" | "color" | "boolean" | "select")
    ) {
        return false;
    }
    if field.get("default").is_none_or(Value::is_null) {
        return false;
    }
    if field.get("defaultAnimation").is_some_and(|value| !value.is_null()) {
        return false;
    }
    if field.get("basicProperty").is_some_and(|value| !value.is_null()) {
        return false;
    }
    if field["technical"] == true {
        return false;
    }
    if contract["outputs"]
        .as_object()
        .is_some_and(|outputs| outputs.values().any(|output| output["parameter"] == name))
    {
        return false;
    }
    if ["audio", "video"].iter().any(|section| {
        contract
            .get(*section)
            .and_then(Value::as_object)
            .is_some_and(|binding| binding.values().any(|target| target == name))
    }) {
        return false;
    }
    true
}

pub(crate) fn unfollow_default(instance: &mut Value, name: &str) {
    if let Some(follow) = instance
        .get_mut("followDefaults")
        .and_then(Value::as_array_mut)
    {
        follow.retain(|item| item.as_str() != Some(name));
    }
}

pub(crate) fn follow_default(
    instance: &mut Value,
    schema: &Value,
    component: &str,
    name: &str,
    create_if_missing: bool,
) {
    if !create_if_missing && instance.get("followDefaults").is_none() {
        return;
    }
    if !is_follow_eligible_field(schema, component, name)
        || instance["tracks"].get(name).is_some()
        || instance["drivers"].get(name).is_some()
    {
        unfollow_default(instance, name);
        return;
    }
    if let Some(fields) = schema["components"][component]["parameters"].as_object() {
        link_default(instance, fields, name);
    }
}

pub(crate) fn link_default(item: &mut Value, fields: &Map<String, Value>, name: &str) {
    let mut linked: HashSet<_> = item["followDefaults"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    linked.insert(name);
    item["followDefaults"] = Value::Array(fields.keys().filter(|key| linked.contains(key.as_str())).map(|key| json!(key)).collect());
}

pub fn computed(instance: &Value, schema: &Value, parameter: &str) -> bool {
    instance["componentId"]
        .as_str()
        .and_then(|id| schema["components"][id]["outputs"].as_object())
        .is_some_and(|outputs| {
            outputs
                .values()
                .any(|output| output["parameter"] == parameter)
        })
        && !instance["drivers"]
            .as_object()
            .is_some_and(|drivers| drivers.contains_key(parameter))
}
pub fn valid_title(value: &Value) -> bool {
    value.as_str().is_some_and(|title| {
        !title.is_empty()
            && title.trim() == title
            && title.encode_utf16().count() <= 200
            && !title.chars().any(|c| c <= '\u{1f}' || c == '\u{7f}')
    })
}
pub fn instance_names(document: &Value, schema: &Value) -> Result<Map<String, Value>> {
    if crate::standard::is_standard(document) { return Ok(Map::new()); }
    fn visit(
        document: &Value,
        schema: &Value,
        id: &str,
        fallback: String,
        names: &mut Map<String, Value>,
    ) -> Result<()> {
        let instance = &document["instances"][id];
        names.insert(
            id.into(),
            if document["rootInstanceId"] == id {
                json!(fallback)
            } else {
                instance.get("name").cloned().unwrap_or(json!(fallback))
            },
        );
        for (parameter, field) in
            object(&schema["components"][string(&instance["componentId"])?]["parameters"])?
        {
            if field["kind"] == "component" {
                visit(
                    document,
                    schema,
                    string(&instance["values"][parameter]["$instance"])?,
                    string(&field["label"])?.into(),
                    names,
                )?;
            } else if field["kind"] == "component-list" {
                for (index, reference) in instance["values"][parameter]
                    .as_array()
                    .context("Invalid component list")?
                    .iter()
                    .enumerate()
                {
                    visit(
                        document,
                        schema,
                        string(&reference["$instance"])?,
                        format!("{} {}", string(&field["label"])?, index + 1),
                        names,
                    )?;
                }
            }
        }
        for reference in crate::attached::references(instance){let child=string(&reference["$instance"])?;let label=if document["instances"][child]["componentId"]==crate::elements::TEXT{"文本"}else{"声音"};visit(document,schema,child,label.into(),names)?;}
        Ok(())
    }
    let mut names = Map::new();
    visit(
        document,
        schema,
        string(&document["rootInstanceId"])?,
        string(document.get("title").unwrap_or(&schema["id"]))?.into(),
        &mut names,
    )?;
    if let Some(camera) = document.get("cameraInstanceId") {
        visit(
            document,
            schema,
            string(camera)?,
            "摄影机".into(),
            &mut names,
        )?;
    }
    Ok(names)
}
pub fn initialize_names(document: &mut Value, schema: &Value) -> Result<()> {
    for (id, name) in instance_names(document, schema)? {
        if document["rootInstanceId"] != id && document["instances"][&id].get("name").is_none() {
            document["instances"][&id]["name"] = name;
        }
    }
    Ok(())
}
pub fn available_name(base: &str, used: &[String], numbered: bool) -> String {
    if !numbered && !used.iter().any(|name| name == base) {
        return base.into();
    }
    let mut index = if numbered { 1 } else { 2 };
    loop {
        let name = format!("{base} {index}");
        if !used.contains(&name) {
            return name;
        }
        index += 1;
    }
}
pub(crate) fn create_component(
    schema: &Value,
    settings: Option<&Value>,
    component: &str,
    initial: &Value,
) -> Result<Value> {
    let mut sub = schema.clone();
    sub["rootComponentId"] = json!(component);
    if let Some(settings) = settings {
        sub["settings"] = settings.clone();
    }
    create_pro(&sub, initial, false)
}

pub fn create(schema: &Value, initial: &Value) -> Result<Value> {
    if crate::standard::is_standard(schema) { return crate::standard::create(schema); }
    create_pro(schema, initial, true)
}

fn create_pro(schema: &Value, initial: &Value, project_root: bool) -> Result<Value> {
    fn instantiate(
        schema: &Value,
        component: &str,
        initial: &Value,
        timing: &Value,
        instances: &mut Map<String, Value>,
        ancestors: &mut HashSet<String>,
    ) -> Result<Value> {
        if !ancestors.insert(component.into()) {
            bail!("Recursive component ownership: {component}");
        }
        let contract = schema["components"]
            .get(component)
            .with_context(|| format!("Unknown component: {component}"))?;
        let id = crate::instance_id();
        let id_text = string(&id)?.to_owned();
        instances.insert(
            id_text.clone(),
            json!({"componentId":component,"values":{},"tracks":{},"timing":timing}),
        );
        let mut fields = Map::new();
        let mut tracks = Map::new();
        let mut has_eligible_follow = false;
        let mut followed = Vec::new();
        for (name, field) in object(&contract["parameters"])? {
            let value = match field["kind"].as_str() {
                Some("component") => {
                    json!({"$instance":instantiate(schema,string(&field["componentId"] )?,field.get("initialProps").unwrap_or(&json!({})),field.get("timing").unwrap_or(&json!({"start":0})),instances,ancestors)?})
                }
                Some("component-list") => {
                    let mut children = Vec::new();
                    for initial in field["initialItems"].as_array().into_iter().flatten() {
                        children.push(json!({"$instance":instantiate(schema,string(&field["componentId"] )?,initial,field.get("timing").unwrap_or(&json!({"start":0})),instances,ancestors)?}));
                    }
                    Value::Array(children)
                }
                _ => initial
                    .get(name)
                    .or_else(|| field.get("default"))
                    .with_context(|| format!("Missing default: {component}.{name}"))?
                    .clone(),
            };
            if let Some(default) = field.get("defaultAnimation") {
                let mut track = json!({"keyframes":[]});
                if let Some(repeat) = default.get("loop") {
                    track["loop"] = repeat.clone();
                }
                let mut frames = Vec::new();
                for frame in default["keyframes"]
                    .as_array()
                    .context("Invalid default animation")?
                {
                    let mut frame = frame.clone();
                    frame["id"] = uuid();
                    if frame.get("easing").is_none() {
                        frame["easing"] = json!("linear");
                    }
                    if field["kind"] == "geometry" {
                        frame["value"] = values::convert_geometry(
                            &frame["value"],
                            string(&value["unit"])?,
                            &schema["settings"],
                        )?;
                        frame["value"]["aspectLocked"] = value["aspectLocked"].clone();
                    }
                    frames.push(frame);
                }
                track["keyframes"] = json!(frames);
                tracks.insert(name.clone(), track);
            }
            if is_follow_eligible_field(schema, component, name) {
                has_eligible_follow = true;
                if initial.get(name).is_none() && tracks.get(name).is_none() {
                    followed.push(Value::String(name.clone()));
                }
            }
            fields.insert(name.clone(), value);
        }
        let instance = instances.get_mut(&id_text).unwrap();
        instance["values"] = Value::Object(fields);
        instance["tracks"] = Value::Object(tracks);
        if has_eligible_follow {
            instance["followDefaults"] = Value::Array(followed);
        }
        ancestors.remove(component);
        Ok(id)
    }
    let mut instances = Map::new();
    let root = instantiate(
        schema,
        string(&schema["rootComponentId"])?,
        initial,
        &json!({"start":0}),
        &mut instances,
        &mut HashSet::new(),
    )?;
    if project_root {
        instances.get_mut(string(&root)?).unwrap().as_object_mut().unwrap()
            .entry("followDefaults").or_insert_with(|| json!([]));
    }
    let version=if instances.values().any(|instance|schema["components"][instance["componentId"].as_str().unwrap()]["audio"].is_object()){2}else{1};
    let mut document = json!({"version":version,"compositionId":schema["id"],"revision":0,"rootInstanceId":root,"settings":schema["settings"],"instances":instances});
    validate(&document, schema)?;
    initialize_names(&mut document, schema)?;
    Ok(document)
}

pub fn validate(document: &Value, schema: &Value) -> Result<()> {
    if crate::standard::is_standard(schema) || crate::standard::is_standard(document) { return crate::standard::validate(document, schema); }
    if (document["version"] != 1 && document["version"] != 2 && document["version"] != 3 && document["version"] != 4)
        || document["compositionId"] != schema["id"]
        || !safe_integer(&document["revision"])
        || number(&document["revision"])? < 0.0
    {
        bail!("Document does not match this composition");
    }
    if document
        .get("title")
        .is_some_and(|title| !valid_title(title))
    {
        bail!("Invalid project title");
    }
    let settings = &document["settings"];
    if !["width", "height"].iter().all(|key| {
        safe_integer(&settings[*key]) && settings[*key].as_f64().is_some_and(|n| n > 0.0)
    }) || !["fps", "duration"]
        .iter()
        .all(|key| number(&settings[*key]).is_ok_and(|n| n > 0.0))
    {
        bail!("Invalid document settings");
    }
    let instances = object(&document["instances"])?;
    if document["version"] == 1 && crate::time_remap::contains(document) {
        bail!("Time remapping requires document version 2");
    }
    if document["version"].as_u64().unwrap_or(0)<3&&crate::time_remap::contains_slices(document){bail!("Exact time-curve slices require document version 3");}
    if let Some(library) = document.get("assetLibrary") {
        values::library(library)?;
    }
    if let Some(order) = document.get("layerOrder") {
        let mut seen = HashSet::new();
        if !order.as_array().is_some_and(|order| {
            order.iter().all(|id| {
                id.as_str()
                    .is_some_and(|id| instances.contains_key(id) && seen.insert(id))
            })
        }) {
            bail!("Invalid layer order");
        }
    }
    let mut visited = HashSet::new();
    let mut stack = vec![(
        string(&document["rootInstanceId"])?,
        string(&schema["rootComponentId"])?,
    )];
    if let Some(camera) = document.get("cameraInstanceId") {
        let id = string(camera)?;
        let component = schema["cameraComponentId"]
            .as_str()
            .context("Camera contract is unavailable")?;
        let instance = instances.get(id).context("Missing camera instance")?;
        if instance.get("timeRemap").is_some()
            || number(&instance["timing"]["start"])? != 0.0
            || instance["timing"].get("duration").is_some()
            || instance["timing"]
                .get("offset")
                .map(number)
                .transpose()?
                .unwrap_or(0.0)
                != 0.0
        {
            bail!("Output camera uses composition time");
        }
        stack.push((id, component));
    }
    while let Some((id, expected)) = stack.pop() {
        if !visited.insert(id) {
            bail!("Instance has multiple owners or a cycle: {id}");
        }
        let instance = instances
            .get(id)
            .with_context(|| format!("Missing or incompatible instance: {id}"))?;
        if instance["componentId"] != expected {
            bail!("Missing or incompatible instance: {id}");
        }
        if instance
            .get("name")
            .is_some_and(|name| name.as_str().is_none_or(|name| name.trim().is_empty()))
        {
            bail!("Invalid instance name: {id}");
        }
        if let Some(sounds)=instance.get("sounds"){
            if document["version"]==1{bail!("Attached sounds require document version 2 or later");}
            for reference in sounds.as_array().context("Invalid sound children")?{stack.push((string(&reference["$instance"])?,crate::audio::COMPONENT));}
        }
        if let Some(elements) = instance.get("elements") {
            if document["version"] != 4 { bail!("Canvas elements require document version 4"); }
            if document["rootInstanceId"] != id { bail!("文本暂时只能放在画布顶层，不能移入组件或组。"); }
            for reference in elements.as_array().context("Invalid canvas elements")? {
                stack.push((string(&reference["$instance"])?, crate::elements::TEXT));
            }
        }
        if let Some(fade)=instance.get("fadeWindow") {let start=number(&fade["start"])?;if fade.get("end").map(number).transpose()?.is_some_and(|end|end<start){bail!("Invalid split fade window");}}
        let contract = &schema["components"][expected];
        let parameters = object(&contract["parameters"])?;
        if let Some(binding)=contract.get("audio") {
            if document["version"]==1 {bail!("Audio instances require document version 2 or later");}
            let asset=string(&binding["asset"])?;
            if parameters.get(asset).is_none_or(|field|field["kind"]!="asset") {bail!("Audio must bind an asset parameter");}
            if !matches!(instance["values"][asset]["kind"].as_str(),Some("audio"|"video")){bail!("Audio requires an audio or video original");}
            for (role,name) in object(binding)? {
                let expected=crate::audio::binding_kind(role).with_context(||format!("Unknown audio binding: {role}"))?;
                let name=string(name)?;
                if parameters.get(name).is_none_or(|field|field["kind"]!=expected){bail!("Invalid audio binding: {role}");}
                if role=="stream"&&(!safe_integer(&instance["values"][name])||number(&instance["values"][name])?<0.0){bail!("Audio stream index must be a nonnegative integer");}
                if (role=="pitchMode"||role=="stream")&&(instance["tracks"].get(name).is_some()||contract["outputs"].as_object().is_some_and(|outputs|outputs.values().any(|output|output["parameter"]==name))){bail!("Audio processing mode and stream must be static");}
                if role=="pitchMode" {
                    if !matches!(instance["values"][name].as_str(),Some("resample"|"preserve")){bail!("Unknown audio pitch mode");}
                }
            }
        }
        if let Some(linked)=instance.get("linkedVideo"){
            if linked!=true||expected!=crate::audio::COMPONENT{bail!("Invalid linked video sound");}
            let parent=crate::commands::owners(document,schema)?.get(id).cloned().context("Linked sound requires an owner")?;
            let video=&document["instances"][&parent];let video_binding=&schema["components"][string(&video["componentId"])?]["video"];
            let asset=string(&video_binding["asset"]).context("Linked sound requires video media bindings")?;
            if instance["values"]["asset"]!=video["values"][asset]||number(&instance["timing"]["start"])?!=0.0||instance["timing"].get("offset").map(number).transpose()?.unwrap_or(0.0)!=0.0||instance["timing"].get("duration").is_some()||instance.get("timeRemap").is_some(){bail!("Linked sound follows the video clock; unlink it before editing its own timing");}
        }
        if let Some(binding)=contract.get("video"){
            string(&binding["asset"])?;
            for(role,name)in object(binding)?{if !crate::audio::LINKED_MEDIA_ROLES.contains(&role.as_str()){bail!("Unknown video binding");}let kind=crate::audio::binding_kind(role).unwrap();if parameters.get(string(name)?).is_none_or(|field|field["kind"]!=kind){bail!("Invalid video media binding");}}
        }
        if object(&instance["values"])?.len() != parameters.len() {
            bail!("Instance contract mismatch: {id}");
        }
        for (name, field) in parameters {
            let value = instance["values"]
                .get(name)
                .with_context(|| format!("Missing parameter: {id}.{name}"))?;
            values::parameter(field, value, &format!("{id}.{name}"))?;
            for child in crate::commands::field_children(field, value)? {
                stack.push((child, string(&field["componentId"])?));
            }
        }
        if instance
            .get("visible")
            .is_some_and(|value| !value.is_boolean())
        {
            bail!("Invalid instance visibility: {id}");
        }
        if let Some(drivers) = instance.get("drivers") {
            for (name, driver) in object(drivers)? {
                let declared = contract["outputs"].as_object().is_some_and(|outputs| {
                    outputs.values().any(|output| output["parameter"] == *name)
                });
                if !declared
                    || !matches!(driver.as_str(), Some("keyframes" | "static"))
                    || (driver == "keyframes") != instance["tracks"].get(name).is_some()
                {
                    bail!("Invalid output driver: {id}.{name}");
                }
            }
        }
        if number(&instance["timing"]["start"]).is_err()
            || instance["timing"]
                .get("offset")
                .is_some_and(|offset| number(offset).is_err())
            || instance["timing"]
                .get("duration")
                .is_some_and(|duration| !number(duration).is_ok_and(|n| n > 0.0))
        {
            bail!("Invalid instance timing: {id}");
        }
        if let Some(remap) = instance.get("timeRemap") {
            crate::time_remap::validate(remap)?;
        }
        for (name, track) in object(&instance["tracks"])? {
            let field = parameters
                .get(name)
                .with_context(|| format!("Invalid track: {id}.{name}"))?;
            if computed(instance, schema, name) {
                bail!("Computed output cannot have an active keyframe track: {id}.{name}");
            }
            if field["animatable"] != true
                || matches!(
                    field["kind"].as_str(),
                    Some("effects" | "table" | "component" | "component-list" | "asset")
                )
            {
                bail!("Invalid track: {id}.{name}");
            }
            let keys = track["keyframes"]
                .as_array()
                .filter(|keys| !keys.is_empty())
                .context("Invalid keyframe track")?;
            if track
                .get("loop")
                .is_some_and(|repeat| !animation::is_loop(repeat))
            {
                bail!("Invalid loop: {id}.{name}");
            }
            let mut identities = HashSet::new();
            let mut previous = f64::NEG_INFINITY;
            for key in keys {
                for name in object(key)?.keys() {
                    if !["id", "time", "value", "easing"].contains(&name.as_str()) { bail!("Unknown keyframe field: {name}; migrate this project before editing"); }
                }
                let time = number(&key["time"])?;
                if !key["id"]
                    .as_str()
                    .is_some_and(|id| !id.is_empty() && identities.insert(id))
                    || time <= previous
                    || !animation::is_easing(&key["easing"])
                {
                    bail!("Invalid keyframe: {id}.{name}");
                }
                previous = time;
                values::parameter(field, &key["value"], &format!("{id}.{name}"))?;
                if field["kind"] == "geometry"
                    && (key["value"]["unit"] != instance["values"][name]["unit"]
                        || key["value"]["aspectLocked"] != instance["values"][name]["aspectLocked"])
                {
                    bail!("Geometry tracks must share base units and aspect lock; use the geometry operation to convert all keys");
                }
            }
        }
        if let Some(follow) = instance.get("followDefaults") {
            let items = follow
                .as_array()
                .with_context(|| format!("Invalid followDefaults: {id}"))?;
            let mut seen = HashSet::new();
            for item in items {
                let name = string(item)
                    .with_context(|| format!("Invalid followDefaults entry: {id}"))?;
                if !seen.insert(name)
                    || !is_follow_eligible_field(schema, expected, name)
                    || instance["tracks"].get(name).is_some()
                    || instance["drivers"].get(name).is_some()
                {
                    bail!("Invalid followDefaults parameter: {id}.{name}");
                }
            }
        }
    }
    if visited.len() != instances.len() {
        bail!("Document contains unowned instances");
    }
    crate::markers::validate(document,schema)?;
    Ok(())
}
