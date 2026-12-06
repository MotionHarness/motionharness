use super::{animation, identity, number, object, string};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::{collections::HashSet, sync::OnceLock};

pub const TRANSFORM_AXES: &[&str] = &["x", "y", "scaleX", "scaleY", "rotation"];
pub const GEOMETRY_AXES: &[&str] = &[
    "x", "y", "width", "height", "anchorX", "anchorY", "scaleX", "scaleY", "rotation",
];
pub fn asset(value: &Value) -> bool {
    original(value) && value["kind"] != "file"
}
/// Stored originals also include annotation files, which are not authoring assets.
pub fn original(value: &Value) -> bool {
    value.as_object().is_some_and(|o| o.len() == 3)
        && value["$asset"].as_str().is_some_and(|hash| {
            hash.len() == 64
                && hash
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
        && matches!(value["kind"].as_str(), Some("image" | "font" | "video" | "audio" | "file"))
        && value["name"].as_str().is_some_and(|name| !name.is_empty())
}
pub fn asset_accepts(accept: &Value, kind: &Value) -> bool {
    accept == kind || accept.as_array().is_some_and(|kinds| kinds.contains(kind))
}
pub fn asset_accept_key(accept: &Value) -> Vec<String> {
    let mut kinds = if let Some(kinds) = accept.as_array() {
        kinds
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect()
    } else {
        accept
            .as_str()
            .map(|kind| vec![kind.to_owned()])
            .unwrap_or_default()
    };
    kinds.sort();
    kinds.dedup();
    kinds
}
pub fn geometry(value: &Value) -> bool {
    value.as_object().is_some_and(|o| o.len() == 11)
        && GEOMETRY_AXES.iter().all(|key| number(&value[*key]).is_ok())
        && ["width", "height"]
            .iter()
            .all(|key| value[*key].as_f64().is_some_and(|n| n > 0.0))
        && matches!(value["unit"].as_str(), Some("px" | "composition-percent"))
        && value["aspectLocked"].is_boolean()
}
pub fn convert_geometry(value: &Value, unit: &str, settings: &Value) -> Result<Value> {
    if !geometry(value) || !["px", "composition-percent"].contains(&unit) {
        bail!("Invalid geometry or unit");
    }
    for dimension in ["width", "height"] {
        if number(&settings[dimension])? <= 0.0 {
            bail!("Geometry reference size must be positive");
        }
    }
    let mut result = value.clone();
    if result["unit"] != unit {
        for (key, dimension) in [
            ("x", "width"),
            ("y", "height"),
            ("width", "width"),
            ("height", "height"),
        ] {
            let reference = number(&settings[dimension])?;
            result[key] = json!(
                number(&value[key])?
                    * (if unit == "px" { 1.0 / 100.0 } else { 100.0 })
                    * (if unit == "px" {
                        reference
                    } else {
                        1.0 / reference
                    })
            );
        }
        result["unit"] = json!(unit);
    }
    if !geometry(&result) {
        bail!("Invalid geometry value");
    }
    Ok(result)
}

pub fn parameter(field: &Value, value: &Value, path: &str) -> Result<()> {
    match field["kind"].as_str() {
        Some("geometry") => {
            if !geometry(value) {
                bail!("Invalid geometry: {path}");
            }
        }
        Some("color") => {
            super::color::channels(string(value)?)?;
        }
        Some("effects") => effects(value)?,
        Some("table") => table(field, value, path)?,
        Some("asset") => {
            if value.is_null() && field["optional"] == true { return Ok(()); }
            if !asset(value) || !asset_accepts(&field["accept"], &value["kind"]) {
                bail!("Invalid asset: {path}");
            }
        }
        Some("transform") => {
            if !value.as_object().is_some_and(|o| o.len() == 5)
                || !TRANSFORM_AXES
                    .iter()
                    .all(|key| number(&value[*key]).is_ok())
            {
                bail!("Invalid transform: {path}");
            }
        }
        Some("component") => {
            if !value.as_object().is_some_and(|o| o.len() == 1) || !value["$instance"].is_string() {
                bail!("Expected instance reference: {path}");
            }
        }
        Some("component-list") => {
            let items = value
                .as_array()
                .with_context(|| format!("Invalid component list: {path}"))?;
            if (items.len() as f64) < field["minItems"].as_f64().unwrap_or(0.0)
                || (items.len() as f64) > field["maxItems"].as_f64().unwrap_or(f64::INFINITY)
            {
                bail!("Invalid component list: {path}");
            }
            for item in items {
                parameter(&json!({"kind":"component"}), item, path)?;
            }
        }
        Some("select") => {
            if !value.is_string()
                || !field["options"]
                    .as_array()
                    .is_some_and(|options| options.iter().any(|option| option["value"] == *value))
            {
                bail!("Invalid option value: {path}");
            }
        }
        Some("number") => {
            let n = number(value).with_context(|| format!("Invalid parameter value: {path}"))?;
            if field["min"].as_f64().is_some_and(|min| n < min)
                || field["max"].as_f64().is_some_and(|max| n > max)
            {
                bail!("Invalid parameter value: {path}");
            }
        }
        Some("boolean") => {
            if !value.is_boolean() {
                bail!("Invalid parameter value: {path}");
            }
        }
        _ => {
            if !value.is_string() {
                bail!("Invalid parameter value: {path}");
            }
        }
    }
    Ok(())
}

pub fn table(field: &Value, value: &Value, path: &str) -> Result<()> {
    let rows = value
        .as_array()
        .with_context(|| format!("Invalid table bounds: {path}"))?;
    if (rows.len() as f64) < field["minItems"].as_f64().unwrap_or(0.0)
        || (rows.len() as f64) > field["maxItems"].as_f64().unwrap_or(f64::INFINITY)
    {
        bail!("Invalid table bounds: {path}");
    }
    let columns = object(&field["columns"])?;
    let mut ids = HashSet::new();
    let mut identities = HashSet::new();
    for (index, row) in rows.iter().enumerate() {
        if !identity(&row["id"])
            || !ids.insert(string(&row["id"])?)
            || !row
                .as_object()
                .is_some_and(|o| o.keys().all(|key| ["id", "values"].contains(&key.as_str())))
            || !row["values"]
                .as_object()
                .is_some_and(|o| o.len() == columns.len())
        {
            bail!("Invalid table row {}: {path}", index + 1);
        }
        for (name, column) in columns {
            parameter(
                column,
                &row["values"][name],
                &format!("{}.{}: {path}", index + 1, name),
            )?;
        }
        let identity = &row["values"][string(&field["identity"])?];
        if identity.as_str().is_some_and(|s| s.trim().is_empty())
            || !identities.insert(serde_json::to_string(identity)?)
        {
            bail!(
                "Missing or duplicate table identity at row {}: {path}",
                index + 1
            );
        }
    }
    Ok(())
}

pub fn effect_definitions() -> &'static Value {
    static DEFINITIONS: OnceLock<Value> = OnceLock::new();
    DEFINITIONS.get_or_init(|| {
        serde_json::from_str(include_str!("effect-definitions.json"))
            .expect("embedded effect definitions")
    })
}
pub fn effect_parameter(kind: &str, name: &str) -> Result<Value> {
    let definition = effect_definitions()
        .get(kind)
        .context("Unknown effect type")?;
    Ok(match name {
        "enabled" => json!({"kind":"boolean","default":true}),
        "intensity" if kind != "blend-mode" => json!({"kind":"number","default":1,"min":0,"max":1}),
        _ => definition
            .get(name)
            .with_context(|| format!("Unknown effect parameter: {name}"))?
            .clone(),
    })
}
pub fn effect_value(field: &Value, value: &Value) -> Result<()> {
    if field["kind"] == "asset" {
        if !value.is_null() && (!asset(value) || value["kind"] != "image") {
            bail!("Effect requires a managed image original");
        }
        return Ok(());
    }
    if field["kind"] == "select" {
        if !value.is_string()
            || !field["options"]
                .as_array()
                .is_some_and(|options| options.contains(value))
        {
            bail!("Invalid effect text/option");
        }
        return Ok(());
    }
    parameter(field, value, "effect")
}
pub fn effects(value: &Value) -> Result<()> {
    let effects = value
        .as_array()
        .context("Effects must be an array of at most 128 entries")?;
    if effects.len() > 128 {
        bail!("Effects must be an array of at most 128 entries");
    }
    let mut ids = HashSet::new();
    for effect in effects {
        for name in object(effect)?.keys() {
            if !["id", "type", "enabled", "intensity", "params", "tracks"].contains(&name.as_str()) {
                bail!("Unknown effect field: {name}");
            }
        }
        if !identity(&effect["id"]) || !ids.insert(string(&effect["id"])?) {
            bail!("Invalid effect identity/type");
        }
        let kind = string(&effect["type"])?;
        let definition = object(
            effect_definitions()
                .get(kind)
                .context("Unknown effect type")?,
        )?;
        if object(&effect["params"])?.len() != definition.len() {
            bail!("Effect parameters do not match its type");
        }
        effect_value(&effect_parameter(kind, "enabled")?, &effect["enabled"])?;
        if kind == "blend-mode" {
            if effect.get("intensity").is_some() {
                bail!("Blend mode has no intensity; use enabled or explicit GPU result mixing");
            }
        } else {
            effect_value(&effect_parameter(kind, "intensity")?, &effect["intensity"])?;
        }
        for (name, field) in definition {
            effect_value(field, &effect["params"][name])?;
        }
        if let Some(tracks) = effect.get("tracks") {
            for (name, track) in object(tracks)? {
                let field = effect_parameter(kind, name)?;
                if !matches!(
                    field["kind"].as_str(),
                    Some("number" | "color" | "boolean" | "select")
                ) {
                    bail!("Invalid effect animation");
                }
                let keys = track["keyframes"]
                    .as_array()
                    .filter(|keys| !keys.is_empty())
                    .context("Invalid effect animation")?;
                if track
                    .get("loop")
                    .is_some_and(|value| !animation::is_loop(value))
                {
                    bail!("Invalid effect animation");
                }
                let mut ids = HashSet::new();
                let mut previous = f64::NEG_INFINITY;
                for key in keys {
                    for name in object(key)?.keys() {
                        if !["id", "time", "value", "easing"].contains(&name.as_str()) { bail!("Unknown effect keyframe field: {name}; migrate this project before editing"); }
                    }
                    let time = number(&key["time"])?;
                    if !key["id"]
                        .as_str()
                        .is_some_and(|id| !id.is_empty() && ids.insert(id))
                        || time <= previous
                        || !animation::is_easing(&key["easing"])
                    {
                        bail!("Invalid effect keyframe");
                    }
                    effect_value(&field, &key["value"])?;
                    previous = time;
                }
            }
        }
    }
    Ok(())
}

pub fn library(value: &Value) -> Result<()> {
    for (hash, entry) in object(value)? {
        let tags = entry["tags"].as_array().context("Invalid library tags")?;
        let mut seen = HashSet::new();
        if !asset(&entry["reference"])
            || entry["reference"]["$asset"] != *hash
            || !entry["label"]
                .as_str()
                .is_some_and(|s| !s.trim().is_empty() && s.encode_utf16().count() <= 256)
            || tags.len() > 32
            || !tags.iter().all(|tag| {
                tag.as_str().is_some_and(|tag| {
                    !tag.trim().is_empty() && tag.encode_utf16().count() <= 64 && seen.insert(tag)
                })
            })
        {
            bail!("Invalid library name, tags or reference");
        }
    }
    Ok(())
}
