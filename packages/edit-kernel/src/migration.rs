use super::{commands, document, number, object, string, uuid};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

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
    let remove = commands::field_children(field, &instance["values"][name])?
        .into_iter()
        .map(str::to_owned)
        .collect();
    commands::remove_subtrees(result, previous, remove)?;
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
    document::unfollow_default(instance, name);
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
    let mut defaults =
        document::create_component(schema, Some(&result["settings"]), &component, &json!({}))?;
    if matches!(field["kind"].as_str(), Some("component" | "component-list")) {
        document::preserve_legacy_defaults(result, &mut defaults)?;
    }
    let root = string(&defaults["rootInstanceId"])?;
    let source = &defaults["instances"][root];
    let mut retain: Vec<String> = commands::field_children(field, &source["values"][name])?
        .into_iter()
        .map(str::to_owned)
        .collect();
    retain.reverse();
    while let Some(child) = retain.pop() {
        if result["instances"].get(&child).is_some() {
            bail!("Instance identity collision during migration");
        }
        retain.extend(commands::children(&defaults, schema, &child)?.into_iter().rev());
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

fn refresh_followed_values(instance: &mut Value, schema: &Value) -> Result<bool> {
    let Some(followed) = instance.get("followDefaults") else { return Ok(false) };
    let names = followed.as_array().context("Invalid followDefaults")?.clone();
    let component = string(&instance["componentId"])?.to_owned();
    let mut changed = false;
    for item in names {
        let name = string(&item)?;
        if !document::is_follow_eligible_field(schema, &component, name)
            || instance["tracks"].get(name).is_some() || instance["drivers"].get(name).is_some()
        {
            document::unfollow_default(instance, name);
            changed = true;
            continue;
        }
        let mut value = schema["components"][&component]["parameters"][name]["default"].clone();
        super::normalize_numbers(&mut value);
        if instance["values"][name] != value {
            let saved = instance["values"].get_mut(name).context("Missing saved parameter")?;
            *saved = value;
            changed = true;
        }
    }
    Ok(changed)
}

pub fn open_saved(mut document: Value, schema: &Value) -> Result<Value> {
    if crate::standard::is_standard(schema) {
        return crate::standard::reconcile(&document, schema, schema, &[]);
    }
    let mut changed = false;
    for instance in document["instances"].as_object_mut().context("Missing instances")?.values_mut() {
        changed |= refresh_followed_values(instance, schema)?;
    }
    if changed { document["revision"] = json!((number(&document["revision"])? + 1.0) as u64); }
    document::validate(&document, schema)?;
    Ok(document)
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
                    document::unfollow_default(instance, target);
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
                if let Some(follow) = instance
                    .get_mut("followDefaults")
                    .and_then(Value::as_array_mut)
                {
                    for entry in follow.iter_mut() {
                        if entry.as_str() == Some(from) {
                            *entry = json!(to);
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
                    document::follow_default(&mut result["instances"][id], next, component, name, false);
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
                    document::unfollow_default(instance, name);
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
        refresh_followed_values(&mut result["instances"][&id], next)?;
        for name in missing {
            initialize_field(&mut result, next, &id, &name)?;
            if document::is_follow_eligible_field(next, &component, &name) {
                document::follow_default(&mut result["instances"][&id], next, &component, &name, true);
            }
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

#[cfg(test)]
mod tests {
    use super::*;

    fn video_asset() -> Value {
        json!({"$asset":"a".repeat(64),"kind":"video","name":"clip.mp4"})
    }

    fn geometry_default() -> Value {
        json!({
            "x":0,"y":0,"width":200,"height":100,"anchorX":0,"anchorY":0,
            "scaleX":1,"scaleY":1,"rotation":0,"unit":"px","aspectLocked":false
        })
    }

    fn pro_schema() -> Value {
        json!({
            "version": 1,
            "id": "demo",
            "rootComponentId": "root",
            "settings": {"width": 1280, "height": 720, "fps": 30, "duration": 5},
            "components": {
                "card": {
                    "parameters": {
                        "slug": {"kind":"text","label":"Slug","default":"item-0"},
                        "title": {"kind":"text","label":"Title","default":"Card"},
                        "color": {"kind":"color","label":"Color","default":"#3366ff","animatable":true},
                        "amount": {"kind":"number","label":"Amount","default":1,"min":0,"max":1,"animatable":true},
                        "mode": {"kind":"select","label":"Mode","default":"auto","options":[{"label":"Auto","value":"auto"},{"label":"Override","value":"override"}]}
                    }
                },
                "root": {
                    "video": {"asset": "media", "startFrom": "startFrom"},
                    "outputs": {"derivedOut": {"parameter": "derived"}},
                    "controls": {
                        "copy": {"label":"Copy","placement":"inspector","parameters":["title","note","speed"]}
                    },
                    "parameters": {
                        "title": {"kind":"text","label":"Title","default":"Hello"},
                        "note": {"kind":"text","label":"Note","default":"Initial"},
                        "speed": {"kind":"number","label":"Speed","default":2,"min":0,"max":10,"animatable":true},
                        "accent": {"kind":"color","label":"Accent","default":"#ff0000"},
                        "enabled": {"kind":"boolean","label":"Enabled","default":true},
                        "theme": {"kind":"select","label":"Theme","default":"dark","options":[{"label":"Dark","value":"dark"},{"label":"Light","value":"light"}]},
                        "progress": {"kind":"number","label":"Progress","default":1,"min":0,"max":1,"animatable":true},
                        "x": {"kind":"number","label":"X","default":0,"basicProperty":"x","animatable":true},
                        "tech": {"kind":"number","label":"Tech","default":4,"technical":true},
                        "geo": {"kind":"geometry","label":"Geo","default":geometry_default()},
                        "animated": {
                            "kind":"number","label":"Animated","default":0,"animatable":true,
                            "defaultAnimation":{"keyframes":[{"time":0,"value":0},{"time":1,"value":1}]}
                        },
                        "derived": {"kind":"number","label":"Derived","default":0},
                        "media": {"kind":"asset","label":"Media","accept":"video","default":video_asset()},
                        "startFrom": {"kind":"number","label":"Start","default":0,"min":0},
                        "card": {"kind":"component","label":"Card","componentId":"card","initialProps":{"title":"Pinned"}},
                        "items": {
                            "kind":"component-list","label":"Items","componentId":"card",
                            "initialItems":[{"slug":"first","title":"First"}],
                            "presets":{"bright":{"label":"Bright","values":{"color":"#ffffff"}}}
                        }
                    }
                }
            }
        })
    }

    #[test]
    fn first_item_in_an_empty_pro_list_follows_defaults() -> Result<()> {
        let mut schema = pro_schema();
        schema["components"]["root"] = json!({"parameters": {
            "items": {"kind":"component-list","label":"Items","componentId":"card","initialItems":[]}
        }});
        let doc = document::create(&schema, &json!({}))?;
        let root = string(&doc["rootInstanceId"])?;
        let added = commands::apply(&doc, &schema, "list", &json!({
            "expectedRevision":0,"ownerId":root,"parameter":"items","operation":"add"
        }))?;
        let child = string(&added["instances"][root]["values"]["items"][0]["$instance"])?;
        let mut next = schema.clone();
        next["components"]["card"]["parameters"]["title"]["default"] = json!("Updated");
        let updated = reconcile(&added, &schema, &next, &[])?;
        assert_eq!(updated["instances"][child]["values"]["title"], "Updated");
        Ok(())
    }

    #[test]
    fn pro_follow_defaults_eligibility_and_initial_overrides() -> Result<()> {
        let schema = pro_schema();
        let doc = document::create(&schema, &json!({}))?;
        let root = string(&doc["rootInstanceId"])?;
        assert_eq!(
            doc["instances"][root]["followDefaults"],
            json!(["title","note","speed","accent","enabled","theme","progress"])
        );
        let card_id = string(&doc["instances"][root]["values"]["card"]["$instance"])?;
        assert_eq!(
            doc["instances"][card_id]["followDefaults"],
            json!(["slug","color","amount","mode"])
        );
        let item_id = string(&doc["instances"][root]["values"]["items"][0]["$instance"])?;
        assert_eq!(
            doc["instances"][item_id]["followDefaults"],
            json!(["color","amount","mode"])
        );

        let with_preset = commands::apply(&doc, &schema, "list", &json!({
            "expectedRevision":0,"ownerId":root,"parameter":"items","operation":"add","preset":"bright"
        }))?;
        let preset_id = string(&with_preset["instances"][root]["values"]["items"][1]["$instance"])?;
        assert_eq!(
            with_preset["instances"][preset_id]["followDefaults"],
            json!(["slug","title","amount","mode"])
        );

        let with_initial = commands::apply(&with_preset, &schema, "list", &json!({
            "expectedRevision":1,"ownerId":root,"parameter":"items","operation":"add",
            "initialProps":{"title":"Custom","mode":"override"}
        }))?;
        let initial_id = string(&with_initial["instances"][root]["values"]["items"][2]["$instance"])?;
        assert_eq!(
            with_initial["instances"][initial_id]["followDefaults"],
            json!(["slug","color","amount"])
        );

        for invalid in [
            json!(["title","title"]),
            json!(["unknown"]),
            json!(["x"]),
            json!(["tech"]),
            json!(["geo"]),
            json!(["animated"]),
            json!(["derived"]),
            json!(["startFrom"]),
            json!(["card"]),
            json!("title"),
        ] {
            let mut broken = doc.clone();
            broken["instances"][root]["followDefaults"] = invalid.clone();
            assert!(document::validate(&broken, &schema).is_err(), "expected invalid followDefaults: {invalid}");
        }
        Ok(())
    }

    #[test]
    fn pro_follow_defaults_edits_same_value_reset_controls_batch_keyframes_table_and_history() -> Result<()> {
        let schema = pro_schema();
        let doc = document::create(&schema, &json!({}))?;
        let root = string(&doc["rootInstanceId"])?.to_owned();

        let same_edit = commands::apply(&doc, &schema, "edit", &json!({
            "expectedRevision":0,"instanceId":root,"parameter":"title","value":"Hello"
        }))?;
        assert_eq!(same_edit["instances"][&root]["values"], doc["instances"][&root]["values"]);
        assert_eq!(
            same_edit["instances"][&root]["followDefaults"],
            json!(["note","speed","accent","enabled","theme","progress"])
        );

        let mut offline_schema = schema.clone();
        offline_schema["components"]["root"]["parameters"]["title"]["default"] = json!("New");
        offline_schema["components"]["root"]["parameters"]["note"]["default"] = json!("Note");
        let offline = open_saved(same_edit.clone(), &offline_schema)?;
        assert_eq!(offline["revision"], 2);
        assert_eq!(offline["instances"][&root]["values"]["title"], "Hello");
        assert_eq!(offline["instances"][&root]["values"]["note"], "Note");
        assert_eq!(open_saved(offline.clone(), &offline_schema)?, offline);
        let control_edit = crate::component::apply(
            &same_edit,
            &schema,
            &json!({"expectedRevision":1,"instanceId":root,"time":0}),
            &json!([{"type":"edit","parameter":"note","value":"Initial"}]),
            Some("copy"),
        )?;
        assert_eq!(
            control_edit["instances"][&root]["followDefaults"],
            json!(["speed","accent","enabled","theme","progress"])
        );

        let mut history = crate::undo::History::default();
        history.record(&doc, &same_edit, &schema, true)?;
        history.record(&same_edit, &control_edit, &schema, false)?;
        let undone = history.prepare("undo", &control_edit, &schema)?;
        assert_eq!(undone.document["instances"][&root]["followDefaults"], json!(["title","speed","accent","enabled","theme","progress"]));
        let changed = commands::apply(&same_edit, &schema, "edit", &json!({
            "expectedRevision":1,"instanceId":root,"parameter":"title","value":"Pinned by agent"
        }))?;
        history.record(&same_edit, &changed, &schema, false)?;
        assert_eq!(history.read()["undo"], 0);

        let action_reset = crate::component::apply(
            &control_edit,
            &schema,
            &json!({"expectedRevision":2,"instanceId":root,"time":0}),
            &json!([{"type":"reset","parameters":[{"parameter":"title"}]}]),
            None,
        )?;
        assert_eq!(
            action_reset["instances"][&root]["followDefaults"],
            json!(["title","speed","accent","enabled","theme","progress"])
        );

        let batched = commands::apply(&action_reset, &schema, "batch", &json!({
            "expectedRevision":3,
            "operations":[
                {"type":"edit","instanceId":root,"parameter":"accent","value":"#00ff00"},
                {"type":"reset","parameters":[{"instanceId":root,"parameter":"note"}]}
            ]
        }))?;
        assert_eq!(
            batched["instances"][&root]["followDefaults"],
            json!(["title","note","speed","enabled","theme","progress"])
        );

        let keyed = commands::apply(&batched, &schema, "keyframe/set", &json!({
            "expectedRevision":4,"instanceId":root,"parameter":"speed","time":0,"value":3
        }))?;
        assert_eq!(
            keyed["instances"][&root]["followDefaults"],
            json!(["title","note","enabled","theme","progress"])
        );
        let key_id = string(&keyed["instances"][&root]["tracks"]["speed"]["keyframes"][0]["id"])?.to_owned();
        let unkeyed = commands::apply(&keyed, &schema, "keyframe/remove", &json!({
            "expectedRevision":5,"instanceId":root,"parameter":"speed","keyframeId":key_id,"time":0
        }))?;
        assert_eq!(
            unkeyed["instances"][&root]["followDefaults"],
            json!(["title","note","enabled","theme","progress"])
        );

        let reset_speed = commands::apply(&unkeyed, &schema, "reset", &json!({
            "expectedRevision":6,"parameters":[{"instanceId":root,"parameter":"speed"}]
        }))?;
        assert_eq!(
            reset_speed["instances"][&root]["followDefaults"],
            json!(["title","note","speed","enabled","theme","progress"])
        );

        let pasted = commands::apply(&reset_speed, &schema, "keyframes/selection", &json!({
            "expectedRevision":7,"operation":"paste","time":0,
            "keyframes":[{"instanceId":root,"parameter":"speed","offset":0,"value":4,"easing":"linear"}]
        }))?;
        assert_eq!(
            pasted["instances"][&root]["followDefaults"],
            json!(["title","note","enabled","theme","progress"])
        );

        let sequenced = commands::apply(&pasted, &schema, "sequence", &json!({
            "expectedRevision":8,"instanceId":root,"parameter":"items",
            "progress":"progress","itemProgress":"amount","modeParameter":"mode",
            "timing":{"duration":1},"start":0,"end":1
        }))?;
        let first_item = string(&sequenced["instances"][&root]["values"]["items"][0]["$instance"])?.to_owned();
        assert_eq!(sequenced["instances"][&first_item]["followDefaults"], json!(["color"]));

        let imported = commands::apply(&sequenced, &schema, "table", &json!({
            "expectedRevision":9,"instanceId":root,"parameter":"items","identity":"slug",
            "rows":[{"slug":"first","color":"#112233"},{"slug":"second","title":"Second"}]
        }))?;
        let first_after = string(&imported["instances"][&root]["values"]["items"][0]["$instance"])?;
        let second_after = string(&imported["instances"][&root]["values"]["items"][1]["$instance"])?;
        assert_eq!(imported["instances"][first_after]["followDefaults"], json!([]));
        assert_eq!(imported["instances"][second_after]["followDefaults"], json!(["color","amount","mode"]));

        let mut history = crate::undo::History::default();
        history.record(&doc, &same_edit, &schema, true)?;
        let undone = history.prepare("undo", &same_edit, &schema)?;
        assert_eq!(
            undone.document["instances"][&root]["followDefaults"],
            doc["instances"][&root]["followDefaults"]
        );
        let undone_doc = undone.document.clone();
        history.commit(undone)?;
        let redone = history.prepare("redo", &undone_doc, &schema)?;
        assert_eq!(
            redone.document["instances"][&root]["followDefaults"],
            same_edit["instances"][&root]["followDefaults"]
        );
        Ok(())
    }

    #[test]
    fn pro_old_documents_missing_follow_defaults_never_auto_update_or_gain_follow_on_reset_but_follow_new_fields() -> Result<()> {
        let schema = pro_schema();
        let mut old_doc = document::create(&schema, &json!({}))?;
        let root = string(&old_doc["rootInstanceId"])?.to_owned();
        for instance in old_doc["instances"].as_object_mut().unwrap().values_mut() {
            instance.as_object_mut().unwrap().shift_remove("followDefaults");
        }
        document::validate(&old_doc, &schema)?;

        let mut updated = schema.clone();
        updated["components"]["root"]["parameters"]["title"]["default"] = json!("Updated Title");
        assert_eq!(open_saved(old_doc.clone(), &updated)?, old_doc);
        let after_default_change = reconcile(&old_doc, &schema, &updated, &[])?;
        assert_eq!(after_default_change["instances"][&root]["values"]["title"], "Hello");
        assert!(after_default_change["instances"][&root].get("followDefaults").is_none());

        let reset_old = commands::apply(&after_default_change, &updated, "reset", &json!({
            "expectedRevision":after_default_change["revision"],
            "parameters":[{"instanceId":root,"parameter":"title"}]
        }))?;
        assert_eq!(reset_old["instances"][&root]["values"]["title"], "Updated Title");
        assert!(reset_old["instances"][&root].get("followDefaults").is_none());

        let mut updated_again = updated.clone();
        updated_again["components"]["root"]["parameters"]["title"]["default"] = json!("Third Title");
        let after_second_change = reconcile(&reset_old, &updated, &updated_again, &[])?;
        assert_eq!(after_second_change["instances"][&root]["values"]["title"], "Updated Title");
        assert!(after_second_change["instances"][&root].get("followDefaults").is_none());

        let mut with_new_field = updated_again.clone();
        with_new_field["components"]["root"]["parameters"]["badge"] = json!({"kind":"text","label":"Badge","default":"New"});
        with_new_field["components"]["root"]["parameters"]["y"] = json!({"kind":"number","label":"Y","default":0,"basicProperty":"y","animatable":true});
        let added = reconcile(&after_second_change, &updated_again, &with_new_field, &[])?;
        assert_eq!(added["instances"][&root]["values"]["badge"], "New");
        assert_eq!(added["instances"][&root]["followDefaults"], json!(["badge"]));

        let mut changed_both = with_new_field.clone();
        changed_both["components"]["root"]["parameters"]["title"]["default"] = json!("Fourth Title");
        changed_both["components"]["root"]["parameters"]["badge"]["default"] = json!("Fresh");
        let final_doc = reconcile(&added, &with_new_field, &changed_both, &[])?;
        assert_eq!(final_doc["instances"][&root]["values"]["title"], "Updated Title");
        assert_eq!(final_doc["instances"][&root]["values"]["badge"], "Fresh");
        assert_eq!(final_doc["instances"][&root]["followDefaults"], json!(["badge"]));
        Ok(())
    }

    #[test]
    fn pro_migration_rename_drop_reset_convert_split_and_eligibility_changes() -> Result<()> {
        let schema = pro_schema();
        let doc = document::create(&schema, &json!({}))?;
        let root = string(&doc["rootInstanceId"])?.to_owned();
        let edited = commands::apply(&doc, &schema, "edit", &json!({
            "expectedRevision":0,"instanceId":root,"parameter":"note","value":"Edited Note"
        }))?;

        let mut next = schema.clone();
        let params = next["components"]["root"]["parameters"].as_object_mut().unwrap();
        params.shift_remove("title");
        params.insert("heading".into(), json!({"kind":"text","label":"Heading","default":"Renamed Default"}));
        params.shift_remove("note");
        params.insert("caption".into(), json!({"kind":"text","label":"Caption","default":"Ignored Default"}));
        params.shift_remove("enabled");
        params["speed"] = json!({"kind":"text","label":"Speed Text","default":"fallback"});
        params["accent"]["technical"] = json!(true);
        params.shift_remove("progress");
        params.insert("partA".into(), json!({"kind":"number","label":"Part A","default":0}));

        let migrated = reconcile(&edited, &schema, &next, &[
            json!({"componentId":"root","operation":"rename","from":"title","to":"heading"}),
            json!({"componentId":"root","operation":"rename","from":"note","to":"caption"}),
            json!({"componentId":"root","operation":"drop","parameter":"enabled"}),
            json!({"componentId":"root","operation":"convert","parameter":"speed","to":"text"}),
            json!({"componentId":"root","operation":"split","parameter":"progress","targets":{"partA":{"scale":2}}}),
        ])?;
        assert_eq!(migrated["instances"][&root]["values"]["heading"], "Renamed Default");
        assert_eq!(migrated["instances"][&root]["values"]["caption"], "Edited Note");
        assert_eq!(migrated["instances"][&root]["values"]["speed"], "2");
        assert_eq!(migrated["instances"][&root]["values"]["partA"], 2);
        assert_eq!(migrated["instances"][&root]["followDefaults"], json!(["heading","theme"]));

        let mut after_reset_schema = next.clone();
        after_reset_schema["components"]["root"]["parameters"]["caption"]["default"] = json!("Reset Caption");
        let reset_migrated = reconcile(&migrated, &next, &after_reset_schema, &[
            json!({"componentId":"root","operation":"reset","parameter":"caption"}),
        ])?;
        assert_eq!(reset_migrated["instances"][&root]["values"]["caption"], "Reset Caption");
        let followed = reset_migrated["instances"][&root]["followDefaults"].as_array().unwrap();
        assert!(followed.iter().any(|item| item == "caption"));
        Ok(())
    }
}
