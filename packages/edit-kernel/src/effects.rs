use super::{animation, commands, number, object, safe_integer, string, uuid, values};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};

fn get(effect: &Value, name: &str) -> Value {
    if matches!(name, "enabled" | "intensity") {
        effect[name].clone()
    } else {
        effect["params"][name].clone()
    }
}
fn assign(effect: &mut Value, name: &str, value: Value) {
    if matches!(name, "enabled" | "intensity") {
        effect[name] = value;
    } else {
        effect["params"][name] = value;
    }
}
pub fn evaluate(effect: &Value, time: f64) -> Result<Value> {
    let mut result = effect.clone();
    if let Some(tracks) = effect.get("tracks") {
        for (name, track) in object(tracks)? {
            let field = values::effect_parameter(string(&effect["type"])?, name)?;
            let value = animation::value(&get(effect, name), &field, track, time)?;
            assign(&mut result, name, value);
        }
    }
    Ok(result)
}
pub fn edit(document: &mut Value, schema: &Value, request: &Value) -> Result<()> {
    let id = string(&request["instanceId"])?;
    let parameter = string(&request["parameter"])?;
    if commands::field(document, schema, id, parameter)?["kind"] != "effects" {
        bail!("Unknown effects parameter");
    }
    let local_time = || -> Result<f64> {
        animation::local_time(
            document,
            schema,
            id,
            number(&request["time"]).context("Effect animation edit requires project time")?,
        )
    };
    let mut stack = document["instances"][id]["values"][parameter]
        .as_array()
        .context("Invalid effect stack")?
        .clone();
    let operation = string(&request["operation"])?;
    if operation == "add" {
        let spec = &request["effect"];
        for name in object(spec)?.keys() {
            if !["type", "params", "enabled", "intensity"].contains(&name.as_str()) {
                bail!("Unknown effect field: {name}");
            }
        }
        let kind = string(&spec["type"])?;
        let definitions = object(
            values::effect_definitions()
                .get(kind)
                .context("Unknown effect type")?,
        )?;
        let mut params = definitions
            .iter()
            .map(|(name, field)| (name.clone(), field["default"].clone()))
            .collect::<serde_json::Map<_, _>>();
        if let Some(input) = spec.get("params") {
            for (name, value) in object(input)? {
                if !params.contains_key(name) {
                    bail!("Unknown effect parameter: {name}");
                }
                params.insert(name.clone(), value.clone());
            }
        }
        let index = request.get("index").cloned().unwrap_or(json!(stack.len()));
        if !safe_integer(&index) || number(&index)? < 0.0 || number(&index)? > stack.len() as f64 {
            bail!("Invalid effect index");
        }
        let mut effect = json!({"id":uuid(),"type":kind,"enabled":spec.get("enabled").cloned().unwrap_or(json!(true)),"params":params});
        if kind == "blend-mode" {
            if spec.get("intensity").is_some() { bail!("Blend mode has no intensity; use enabled or explicit GPU result mixing"); }
        } else {
            effect["intensity"] = spec.get("intensity").cloned().unwrap_or(json!(1));
        }
        stack.insert(number(&index)? as usize, effect);
    } else {
        let index = stack
            .iter()
            .position(|effect| effect["id"] == request["effectId"])
            .context("Unknown effect identity")?;
        match operation {
            "remove" => {
                stack.remove(index);
            }
            "move" => {
                if !safe_integer(&request["index"])
                    || number(&request["index"])? < 0.0
                    || number(&request["index"])? >= stack.len() as f64
                {
                    bail!("Invalid effect index");
                }
                let effect = stack.remove(index);
                stack.insert(number(&request["index"])? as usize, effect);
            }
            "duplicate" => {
                let mut effect = stack[index].clone();
                effect["id"] = uuid();
                if let Some(tracks) = effect.get_mut("tracks").and_then(Value::as_object_mut) {
                    for track in tracks.values_mut() {
                        for key in track["keyframes"].as_array_mut().unwrap() {
                            key["id"] = uuid();
                        }
                    }
                }
                stack.insert(index + 1, effect);
            }
            _ => {
                let selected = &mut stack[index];
                let name = string(&request["name"])?;
                let field = values::effect_parameter(string(&selected["type"])?, name)?;
                let track = selected["tracks"].get(name).cloned();
                if operation == "set" && track.is_none() {
                    values::effect_value(&field, &request["value"])?;
                    assign(selected, name, request["value"].clone());
                } else if matches!(operation, "set" | "keyframe-set") {
                    if !matches!(
                        field["kind"].as_str(),
                        Some("number" | "color" | "boolean" | "select")
                    ) {
                        bail!("This effect parameter cannot be keyframed");
                    }
                    let time = animation::map_time(
                        local_time()?,
                        track.as_ref().and_then(|track| track.get("loop")),
                    )?;
                    let value = if let Some(value) = request.get("value") {
                        value.clone()
                    } else {
                        get(&evaluate(selected, time)?, name)
                    };
                    values::effect_value(&field, &value)?;
                    if selected.get("tracks").is_none() {
                        selected["tracks"] = json!({});
                    }
                    if selected["tracks"].get(name).is_none() {
                        selected["tracks"][name] = json!({"keyframes":[]});
                    }
                    let keys = selected["tracks"][name]["keyframes"]
                        .as_array_mut()
                        .unwrap();
                    if let Some(key) = keys
                        .iter_mut()
                        .find(|key| (key["time"].as_f64().unwrap() - time).abs() < 1e-9)
                    {
                        key["value"] = value;
                    } else {
                        keys.push(json!({"id":uuid(),"time":time,"value":value,"easing":request.get("easing").cloned().unwrap_or(json!("linear"))}));
                    }
                    keys.sort_by(|a, b| {
                        a["time"]
                            .as_f64()
                            .unwrap()
                            .total_cmp(&b["time"].as_f64().unwrap())
                    });
                } else if operation == "loop" {
                    if track.is_none() {
                        bail!("Effect loop requires an existing track");
                    }
                    let repeat = request
                        .get("loop")
                        .context("Effect loop or null required")?;
                    if repeat.is_null() {
                        selected["tracks"][name]
                            .as_object_mut()
                            .unwrap()
                            .shift_remove("loop");
                    } else {
                        selected["tracks"][name]["loop"] = repeat.clone();
                    }
                } else if matches!(operation, "keyframe-remove" | "keyframe-edit") {
                    let track = track.context("Unknown effect keyframe")?;
                    let original = track["keyframes"].as_array().unwrap();
                    let key_index = original
                        .iter()
                        .position(|key| key["id"] == request["keyframeId"])
                        .context("Unknown effect keyframe")?;
                    if operation == "keyframe-remove" {
                        let value = get(&evaluate(selected, local_time()?)?, name);
                        let keys = selected["tracks"][name]["keyframes"]
                            .as_array_mut()
                            .unwrap();
                        keys.remove(key_index);
                        if keys.is_empty() {
                            selected["tracks"]
                                .as_object_mut()
                                .unwrap()
                                .shift_remove(name);
                            assign(selected, name, value);
                        }
                    } else {
                        let keys = selected["tracks"][name]["keyframes"]
                            .as_array_mut()
                            .unwrap();
                        if request.get("time").is_some() {
                            keys[key_index]["time"] = json!(local_time()?);
                        }
                        if let Some(easing) = request.get("easing") {
                            keys[key_index]["easing"] = easing.clone();
                        }
                        if let Some(value) = request.get("value") {
                            values::effect_value(&field, value)?;
                            keys[key_index]["value"] = value.clone();
                        }
                        keys.sort_by(|a, b| {
                            a["time"]
                                .as_f64()
                                .unwrap()
                                .total_cmp(&b["time"].as_f64().unwrap())
                        });
                    }
                } else {
                    bail!("Unknown effect operation");
                }
            }
        }
    }
    values::effects(&json!(stack))?;
    document["instances"][id]["values"][parameter] = json!(stack);
    Ok(())
}
