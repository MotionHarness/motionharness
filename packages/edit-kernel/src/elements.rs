//! Visual instances inserted on the composition canvas without author source edits.
use crate::{attached, number, object, string, uuid};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};

pub const TEXT: &str = "mh.text";

pub fn edit(document: &mut Value, schema: &Value, request: &Value) -> Result<()> {
    match crate::string_field(request, "operation")? {
        "add" => {
            let root = string(&document["rootInstanceId"])?.to_owned();
            if request.get("ownerId").is_some_and(|owner| owner != &root) {
                bail!("文本暂时只能放在画布顶层，不能移入组件或组。");
            }
            let component = request.get("componentId").map(string).transpose()?.unwrap_or(TEXT);
            if component != TEXT { bail!("Unsupported canvas element component"); }
            let fields = object(&schema["components"][component]["parameters"])
                .context("Text is unavailable in this project runtime; rebuild with the current SDK")?;
            let mut values = serde_json::Map::new();
            for (name, field) in fields { values.insert(name.clone(), field["default"].clone()); }
            let width = number(&document["settings"]["width"])?;
            let height = number(&document["settings"]["height"])?;
            values.insert("x".into(), json!(width * 0.2));
            values.insert("y".into(), json!(height * 0.4));
            values.insert("width".into(), json!(width * 0.6));
            if let Some(initial) = request.get("initialProps") {
                values.extend(object(initial)?.clone());
            }
            let start = request.get("start").map(number).transpose()?.unwrap_or(0.0);
            let time_space = request.get("timeSpace").map(string).transpose()?.unwrap_or("project");
            let start = match time_space {
                "project" => crate::animation::local_time(document, schema, &root, start)?,
                "parent" => start,
                _ => bail!("timeSpace must be project or parent"),
            };
            let mut timing = json!({"start":start});
            if let Some(duration) = request.get("duration") { timing["duration"] = duration.clone(); }
            let id = uuid();
            document["instances"][string(&id)?] = json!({"componentId":component,"name":request.get("name").cloned().unwrap_or(json!("文本")),"values":values,"tracks":{},"timing":timing});
            attached::attach(document, &root, string(&id)?, "elements")?;
            if let Some(order) = document.get_mut("layerOrder").and_then(Value::as_array_mut) { order.insert(0, id); }
            document["version"] = json!(4);
        }
        "duplicate" | "remove" => {
            let id = crate::string_field(request, "instanceId")?;
            let (_, field) = attached::owner(document, id)?;
            if field != "elements" { bail!("Expected a canvas element"); }
            if request["operation"] == "duplicate" { attached::duplicate(document, schema, id)?; }
            else { attached::remove(document, schema, id)?; }
        }
        "reparent" => bail!("文本暂时只能放在画布顶层，不能移入组件或组。"),
        _ => bail!("Unknown canvas element operation"),
    }
    Ok(())
}
