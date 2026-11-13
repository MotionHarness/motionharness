use super::{commands, document, number, object, string, values};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};

fn boolean(value: Option<&Value>, fallback: bool) -> Result<bool> {
    value
        .filter(|value| !value.is_null())
        .map(|value| value.as_bool().context("Expected a boolean"))
        .unwrap_or(Ok(fallback))
}
fn vector(value: &Value, x: f64, y: f64) -> Result<(f64, f64)> {
    let angle = (number(&value["rotation"])? % 360.0) * std::f64::consts::PI / 180.0;
    let (sx, sy) = (number(&value["scaleX"])?, number(&value["scaleY"])?);
    Ok((
        x * sx * angle.cos() - y * sy * angle.sin(),
        x * sx * angle.sin() + y * sy * angle.cos(),
    ))
}
pub fn edit(document: &Value, schema: &Value, request: &Value) -> Result<Value> {
    let id = string(&request["instanceId"])?;
    let name = string(&request["parameter"])?;
    if commands::field(document, schema, id, name)?["kind"] != "geometry" {
        bail!("Unknown geometry parameter");
    }
    let instance = &document["instances"][id];
    if document::computed(instance, schema, name) {
        bail!("Computed geometry is read-only; bake before editing");
    }
    let operation = string(&request["operation"])?;
    let settings = &document["settings"];
    if matches!(operation, "unit" | "aspect-lock") {
        let convert = |value: &Value| -> Result<Value> {
            if operation == "unit" {
                values::convert_geometry(value, string(&request["unit"])?, settings)
            } else {
                let mut value = value.clone();
                value["aspectLocked"] = json!(request["enabled"]
                    .as_bool()
                    .context("Aspect lock requires a boolean")?);
                Ok(value)
            }
        };
        let mut next = document.clone();
        next["instances"][id]["values"][name] = convert(&instance["values"][name])?;
        if let Some(track) = next["instances"][id]["tracks"].get_mut(name) {
            for key in track["keyframes"].as_array_mut().unwrap() {
                key["value"] = convert(&key["value"])?;
            }
        }
        return Ok(next);
    }
    if instance["tracks"].get(name).is_some() && request.get("time").is_none() {
        bail!("Animated geometry edit requires project time");
    }
    let current = commands::sample(
        document,
        schema,
        id,
        name,
        request.get("time").map(number).transpose()?.unwrap_or(0.0),
    )?;
    let mut value = current.clone();
    if operation == "set" {
        let change = object(&request["value"])?;
        if change.is_empty()
            || change
                .keys()
                .any(|key| !["x", "y", "rotation", "scaleX", "scaleY"].contains(&key.as_str()))
        {
            bail!("Geometry set accepts position, rotation and scale only");
        }
        value.as_object_mut().unwrap().extend(change.clone());
    } else if operation == "anchor" {
        let anchor = &request["anchor"];
        let (x, y) = (number(&anchor["x"])?, number(&anchor["y"])?);
        let mut px = values::convert_geometry(&current, "px", settings)?;
        let (dx, dy) = if boolean(request.get("preserveAppearance"), true)? {
            vector(
                &px,
                x - number(&px["anchorX"])?,
                y - number(&px["anchorY"])?,
            )?
        } else {
            (0.0, 0.0)
        };
        px["x"] = json!(
            number(&px["x"])? + dx
                - if boolean(request.get("preserveAppearance"), true)? {
                    x - number(&px["anchorX"])?
                } else {
                    0.0
                }
        );
        px["y"] = json!(
            number(&px["y"])? + dy
                - if boolean(request.get("preserveAppearance"), true)? {
                    y - number(&px["anchorY"])?
                } else {
                    0.0
                }
        );
        px["anchorX"] = json!(x);
        px["anchorY"] = json!(y);
        value = values::convert_geometry(&px, string(&current["unit"])?, settings)?;
    } else if operation == "resize" {
        let mut px = values::convert_geometry(&current, "px", settings)?;
        let locked = boolean(
            request.get("lockAspect"),
            current["aspectLocked"].as_bool().unwrap(),
        )?;
        let fixed = request
            .get("fixedFraction")
            .filter(|value| !value.is_null())
            .cloned()
            .unwrap_or(json!({"x":0,"y":0}));
        let (ax, ay) = (number(&fixed["x"])?, number(&fixed["y"])?);
        if request.get("width").is_none() && request.get("height").is_none() {
            bail!("Resize requires a dimension and valid anchor/lock");
        }
        let mut requested = current.clone();
        for key in ["width", "height"] {
            if let Some(value) = request.get(key) {
                requested[key] = value.clone();
            }
        }
        let requested = values::convert_geometry(&requested, "px", settings)?;
        let (mut width, mut height) = (number(&requested["width"])?, number(&requested["height"])?);
        if locked {
            let ratio = number(&px["width"])? / number(&px["height"])?;
            if request.get("width").is_some()
                && request.get("height").is_some()
                && (width / height - ratio).abs() > ratio.max(1.0) * 1e-9
            {
                bail!("Resize dimensions violate the locked aspect ratio");
            }
            if request.get("width").is_some() {
                height = width / ratio;
            } else {
                width = height * ratio;
            }
        }
        let (dx, dy) = vector(
            &px,
            ax * (number(&px["width"])? - width),
            ay * (number(&px["height"])? - height),
        )?;
        px["x"] = json!(number(&px["x"])? + dx);
        px["y"] = json!(number(&px["y"])? + dy);
        px["width"] = json!(width);
        px["height"] = json!(height);
        value = values::convert_geometry(&px, string(&current["unit"])?, settings)?;
    } else {
        bail!("Unknown geometry operation");
    }
    if !values::geometry(&value) {
        bail!("Invalid geometry value");
    }
    let mut edit = json!({"instanceId":id,"parameter":name,"value":value,"expectedRevision":document["revision"]});
    if let Some(time) = request.get("time") {
        edit["time"] = time.clone();
    }
    commands::apply(document, schema, "edit", &edit)
}

pub fn camera(document: &Value, schema: &Value, request: &Value) -> Result<Value> {
    let camera = string(&schema["cameraComponentId"])
        .context("This SDK contract does not provide an output camera")?;
    let mut next = document.clone();
    let operation = string(&request["operation"])?;
    if operation == "remove" {
        if let Some(id) = next["cameraInstanceId"].as_str().map(str::to_owned) {
            next["instances"].as_object_mut().unwrap().shift_remove(&id);
            if let Some(order) = next.get_mut("layerOrder").and_then(Value::as_array_mut) {
                order.retain(|value| value != &id);
            }
        }
        next.as_object_mut()
            .unwrap()
            .shift_remove("cameraInstanceId");
        return Ok(next);
    }
    if next.get("cameraInstanceId").is_none() {
        let mut camera_schema = schema.clone();
        camera_schema["rootComponentId"] = json!(camera);
        let created = document::create(&camera_schema, &json!({}))?;
        let id = string(&created["rootInstanceId"])?;
        if next["instances"].get(id).is_some() {
            bail!("Camera identity collision");
        }
        next["cameraInstanceId"] = json!(id);
        next["instances"][id] = created["instances"][id].clone();
    }
    let id = string(&next["cameraInstanceId"])?.to_owned();
    match operation {
        "set" | "keyframe" => {
            let parameter = string(&request["parameter"])?;
            if schema["components"][camera]["parameters"]
                .get(parameter)
                .is_none()
            {
                bail!("Unknown camera parameter");
            }
            let mut change =
                json!({"instanceId":id,"parameter":parameter,"expectedRevision":next["revision"]});
            if operation == "set" {
                change["value"] = request["value"].clone();
                if let Some(time) = request.get("time") {
                    change["time"] = time.clone();
                }
            } else {
                change["time"] = request.get("time").cloned().unwrap_or(json!(0));
            }
            next = commands::apply(
                &next,
                schema,
                if operation == "set" {
                    "edit"
                } else {
                    "keyframe/set"
                },
                &change,
            )?;
        }
        "reset" => {
            next["instances"][&id]["values"] = Value::Object(
                object(&schema["components"][camera]["parameters"])?
                    .iter()
                    .map(|(name, field)| (name.clone(), field["default"].clone()))
                    .collect(),
            );
            next["instances"][&id]["tracks"] = json!({});
        }
        "add" => {}
        _ => bail!("Unknown camera operation"),
    }
    Ok(next)
}
