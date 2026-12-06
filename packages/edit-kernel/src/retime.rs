//! Segment editing is an atomic transformation of the authoritative time curve.
use crate::{
    animation, commands, number, object, string, time_curve,
    time_remap::{self, Interval},
    uuid,
};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};

pub fn window(document: &Value, schema: &Value, id: &str) -> Result<Interval> {
    let instance = document["instances"].get(id).context("Unknown instance")?;
    let start = instance["timing"]
        .get("offset")
        .map(number)
        .transpose()?
        .unwrap_or(0.0);
    let end = if let Some(duration) = instance["timing"].get("duration") {
        start + number(duration)?
    } else {
        time_remap::input_domain(document, schema, id)?
            .context("This clip has no active time window")?
            .end
    };
    if !end.is_finite() || end <= start {
        bail!("This clip has no positive editable time window");
    }
    Ok(Interval { start, end })
}

pub fn timing_editable(document: &Value, schema: &Value, id: &str) -> Result<bool> {
    if document["cameraInstanceId"] == id {
        return Ok(false);
    }
    if document["instances"][id]["linkedVideo"] == true {
        return Ok(false);
    }
    if document["rootInstanceId"] == id {
        return Ok(true);
    }
    declared_timing_editable(document, schema, id)
}

/// Permission on the containing declaration, before operation-specific clock rules.
pub(crate) fn declared_timing_editable(document: &Value, schema: &Value, id: &str) -> Result<bool> {
    for owner in object(&document["instances"])?.values() {
        if crate::attached::references(owner).any(|r| r["$instance"] == id)
        {
            return Ok(true);
        }
        for (name, field) in
            object(&schema["components"][string(&owner["componentId"])?]["parameters"])?
        {
            if field["kind"] == "component" && owner["values"][name]["$instance"] == id
                || field["kind"] == "component-list"
                    && owner["values"][name]
                        .as_array()
                        .is_some_and(|refs| refs.iter().any(|r| r["$instance"] == id))
            {
                return Ok(field["editableTiming"] != false);
            }
        }
    }
    Ok(false)
}

pub fn require_timing_editable(document: &Value, schema: &Value, id: &str) -> Result<()> {
    let instance = document["instances"].get(id).context("Unknown instance")?;
    if document["cameraInstanceId"] == id {
        bail!("The camera uses the project clock and cannot be time-remapped");
    }
    if instance["linkedVideo"] == true {
        bail!("Source timing follows the linked video clock; unlink its sound before editing it independently");
    }
    if !timing_editable(document, schema, id)? {
        bail!("This component fixes its timing (editableTiming: false)");
    }
    Ok(())
}

fn point(time: f64, value: f64) -> Value {
    json!({"id":uuid(),"time":time,"value":value,"easing":"linear"})
}

/// Split the exact source function, including zero-chord overshoots and steps.
pub fn insert(keys: &mut Vec<Value>, time: f64) -> Result<usize> {
    if let Some(index) = keys
        .iter()
        .position(|key| key["time"].as_f64() == Some(time))
    {
        return Ok(index);
    }
    let index = keys.partition_point(|key| key["time"].as_f64().unwrap() < time);
    if index == 0 {
        keys.insert(0, point(time, number(&keys[0]["value"])?));
        return Ok(0);
    }
    if index == keys.len() {
        let last = keys.last_mut().unwrap();
        let value = number(&last["value"])?;
        last["easing"] = json!("linear");
        last.as_object_mut().unwrap().shift_remove("curveSlice");
        keys.push(point(time, value));
        return Ok(index);
    }
    let (left, right) = (keys[index - 1].clone(), keys[index].clone());
    if time - number(&left["time"])? < f64::EPSILON || number(&right["time"])? - time < f64::EPSILON
    {
        bail!("These speed points are closer than the time evaluator's numerical resolution; move the new point farther from its neighbor");
    }
    let p = (time - number(&left["time"])?) / (number(&right["time"])? - number(&left["time"])?);
    let mut added = point(time, time_curve::sample(&left, &right, p, 0)?);
    if left.get("curveSlice").is_none() && left["easing"] == "linear" {
    } else if left.get("curveSlice").is_none() && left["easing"] == "step-start" {
    } else if left.get("curveSlice").is_none() && left["easing"] == "step-end" {
        keys[index - 1]["easing"] = json!("linear");
        added["easing"] = json!("step-end");
    } else {
        let mut first = time_curve::slice(&left, &right)?;
        let mut second = first.clone();
        let cut = number(&first["from"])? + (number(&first["to"])? - number(&first["from"])?) * p;
        first["to"] = json!(cut);
        second["from"] = json!(cut);
        time_curve::validate_slice(&first)?;
        time_curve::validate_slice(&second)?;
        keys[index - 1]["curveSlice"] = first;
        added["curveSlice"] = second;
        added["easing"] = left["easing"].clone();
    }
    keys.insert(index, added);
    Ok(index)
}

fn ensure(document: &mut Value, schema: &Value, id: &str) -> Result<Interval> {
    let range = window(document, schema, id)?;
    if document["instances"][id].get("timeRemap").is_none() {
        // A clipped source can still have editable keys outside its visible
        // window. Preserve the identity clock over all current project input.
        let context = time_remap::input_domain_between(
            document,
            schema,
            id,
            0.0,
            number(&document["settings"]["duration"])?,
        )?;
        let (start, end) = (range.start.min(context.start), range.end.max(context.end));
        document["instances"][id]["timeRemap"] =
            json!({"keyframes":[point(start,start),point(end,end)]});
    }
    let keys = document["instances"][id]["timeRemap"]["keyframes"]
        .as_array_mut()
        .context("Invalid time curve")?;
    insert(keys, range.start)?;
    insert(keys, range.end)?;
    time_remap::upgrade_version(document);
    Ok(range)
}

fn index(keys: &[Value], request: &Value, start: f64) -> Result<usize> {
    if let Some(id) = request.get("keyframeId") {
        let id = string(id)?;
        keys.iter()
            .position(|key| key["id"] == id)
            .context("Unknown speed point")
    } else {
        keys.iter()
            .position(|key| key["time"].as_f64() == Some(start))
            .context("Missing clip boundary")
    }
}

fn resize_segment(
    document: &mut Value,
    schema: &Value,
    id: &str,
    keys: &mut [Value],
    range: Interval,
    at: usize,
    length: f64,
) -> Result<()> {
    let (start, end) = (number(&keys[at]["time"])?, number(&keys[at + 1]["time"])?);
    let delta = length - (end - start);
    if !length.is_finite() || length <= f64::EPSILON || !delta.is_finite() {
        bail!("The speed interval must retain a positive duration");
    }
    for key in &mut keys[at + 1..] {
        key["time"] = json!(number(&key["time"])? + delta);
    }
    let duration = range.end - range.start + delta;
    if document["rootInstanceId"] == id {
        let timing = &document["instances"][id]["timing"];
        let shift = number(&timing["start"])? - range.start;
        let input_end = number(&document["settings"]["duration"])? - shift;
        let mapped_end = if input_end <= start {
            input_end
        } else if input_end < end {
            start + (input_end - start) * length / (end - start)
        } else {
            input_end + delta
        };
        let settings = json!({"duration":mapped_end+shift});
        crate::commands::edit_settings(document, &json!(settings))?;
        if document["instances"][id]["timing"]
            .get("duration")
            .is_some()
        {
            document["instances"][id]["timing"]["duration"] = json!(duration);
        }
    } else {
        let mut timing = document["instances"][id]["timing"].clone();
        timing["duration"] = json!(duration);
        commands::edit_timing(document, schema, &json!({"instanceId":id,"timing":timing}))?;
    }
    Ok(())
}

pub fn edit(document: &mut Value, schema: &Value, request: &Value) -> Result<()> {
    let id = crate::string_field(request, "instanceId")?;
    require_timing_editable(document, schema, id)?;
    let range = ensure(document, schema, id)?;
    let action = crate::string_field(request, "operation")?;
    let input = if matches!(action, "add" | "move") {
        Some(time_remap::request_time(
            document,
            schema,
            id,
            crate::number_field(request, "time")?,
            true,
            request,
        )?)
    } else {
        None
    };
    let mut keys = document["instances"][id]["timeRemap"]["keyframes"]
        .as_array()
        .unwrap()
        .clone();
    match action {
        "ensure" => {}
        "add" => {
            let time = input.unwrap();
            if time < range.start || time > range.end {
                bail!("Add a speed point inside this clip's time window");
            }
            insert(&mut keys, time)?;
        }
        "move" | "remove" => {
            let at = if action == "move" && request.get("boundary").is_some() {
                if request.get("keyframeId").is_some() {
                    bail!("Choose a boundary or keyframeId, not both");
                }
                let boundary = match crate::string_field(request, "boundary")? {
                    "start" => range.start,
                    "end" => range.end,
                    _ => bail!("Unknown clip boundary"),
                };
                keys.iter()
                    .position(|key| key["time"].as_f64() == Some(boundary))
                    .context("Missing boundary")?
            } else {
                crate::string_field(request, "keyframeId")?;
                index(&keys, request, range.start)?
            };
            let old = number(&keys[at]["time"])?;
            if action == "move" {
                let time = input.unwrap();
                if old < range.start || old > range.end {
                    bail!("Choose a speed point inside the clip window");
                }
                if old == range.start {
                    let delta = time - old;
                    if at + 1 >= keys.len() || time >= number(&keys[at + 1]["time"])? - f64::EPSILON
                    {
                        bail!("Keep a positive first speed interval");
                    }
                    for key in &mut keys[at + 1..] {
                        key["time"] = json!(number(&key["time"])? - delta);
                    }
                    let mut timing = document["instances"][id]["timing"].clone();
                    timing["start"] = json!(number(&timing["start"])? + delta);
                    timing["duration"] = json!(range.end - range.start - delta);
                    if document["rootInstanceId"] == id {
                        document["instances"][id]["timing"] = timing;
                    } else {
                        commands::edit_timing(
                            document,
                            schema,
                            &json!({"instanceId":id,"timing":timing}),
                        )?;
                    }
                } else {
                    let length = time - number(&keys[at - 1]["time"])?;
                    resize_segment(document, schema, id, &mut keys, range, at - 1, length)?;
                }
            } else {
                if old <= range.start || old >= range.end {
                    bail!("Clip boundary points cannot be removed");
                }
                let (a, b) = (&keys[at - 1]["curveSlice"], &keys[at]["curveSlice"]);
                if a.is_object()
                    && b.is_object()
                    && a["easing"] == b["easing"]
                    && a["scale"] == b["scale"]
                    && a["to"] == b["from"]
                {
                    let end = b["to"].clone();
                    keys[at - 1]["curveSlice"]["to"] = end;
                } else {
                    keys[at - 1]
                        .as_object_mut()
                        .unwrap()
                        .shift_remove("curveSlice");
                }
                keys.remove(at);
            }
        }
        "reset" => {
            let first = keys
                .iter()
                .position(|key| key["time"].as_f64() == Some(range.start))
                .unwrap();
            let last = keys
                .iter()
                .position(|key| key["time"].as_f64() == Some(range.end))
                .unwrap();
            let a = number(&keys[first]["value"])?;
            let b = number(&keys[last]["value"])?;
            let length = if a == b {
                range.end - range.start
            } else {
                (b - a).abs()
            };
            let start = a.min(b);
            let mut reset = vec![point(range.start, start), point(range.end, start + length)];
            resize_segment(document, schema, id, &mut reset, range, 0, length)?;
            let context = time_remap::input_domain_between(
                document,
                schema,
                id,
                0.0,
                number(&document["settings"]["duration"])?,
            )?;
            let end = range.start + length;
            if context.start < range.start {
                reset.insert(0, point(context.start, start + context.start - range.start));
            }
            if context.end > end {
                reset.push(point(context.end, start + context.end - range.start));
            }
            keys = reset;
        }
        "easing" => {
            if !animation::is_easing(&request["easing"]) {
                bail!("Invalid speed-point easing");
            }
            let at = index(&keys, request, range.start)?;
            if number(&keys[at]["time"])? < range.start || number(&keys[at]["time"])? >= range.end {
                bail!("Choose a segment inside the clip window");
            }
            keys[at]["easing"] = request["easing"].clone();
            time_curve::clear_at(&mut keys, at, false);
        }
        "speed" => {
            let at = index(&keys, request, range.start)?;
            if number(&keys[at]["time"])? < range.start
                || number(&keys[at]["time"])? >= range.end
                || at + 1 >= keys.len()
            {
                bail!("Choose a segment inside the clip window");
            }
            let (start, end) = (number(&keys[at]["time"])?, number(&keys[at + 1]["time"])?);
            let value = number(&keys[at + 1]["value"])? - number(&keys[at]["value"])?;
            let percent = crate::number_field(request, "percent")?;
            if value == 0.0 {
                bail!("This segment has zero average speed; move its points or edit its curve instead");
            }
            if percent == 0.0 || percent.signum() != value.signum() {
                bail!("Use a nonzero percentage with this segment's existing playback direction");
            }
            let length = value / (percent / 100.0);
            let delta = length - (end - start);
            if !length.is_finite() || length <= 0.0 || !delta.is_finite() {
                bail!("Segment speed requires a finite positive duration");
            }
            resize_segment(document, schema, id, &mut keys, range, at, length)?;
        }
        _ => bail!("Unknown time-remap retime operation"),
    }
    let remap = json!({"keyframes":keys});
    time_remap::validate(&remap)?;
    document["instances"][id]["timeRemap"] = remap;
    time_remap::upgrade_version(document);
    Ok(())
}

pub fn model(document: &Value, schema: &Value, id: &str) -> Result<Value> {
    let instance = document["instances"].get(id).context("Unknown instance")?;
    let linked = instance["linkedVideo"] == true;
    let mut view = document.clone();
    let range = match ensure(&mut view, schema, id) {
        Ok(range) => range,
        Err(error) => {
            return Ok(
                json!({"points":[],"segments":[],"ranges":[],"readOnlyReason":error.to_string()}),
            )
        }
    };
    let keys = view["instances"][id]["timeRemap"]["keyframes"]
        .as_array()
        .unwrap();
    let existing = instance["timeRemap"]["keyframes"].as_array();
    let key_id = |key: &Value| {
        if existing.is_some_and(|keys| keys.iter().any(|original| original["id"] == key["id"])) {
            key["id"].clone()
        } else {
            Value::Null
        }
    };
    let editable = timing_editable(document, schema, id)?;
    let occurrences = |start: f64, end: f64, clip: bool| -> Result<Value> {
        Ok(time_remap::intervals_json(
            time_remap::project_intervals_window(
                &view,
                schema,
                id,
                Interval { start, end },
                true,
                clip,
            )?,
        ))
    };
    let mut points = Vec::new();
    let mut segments = Vec::new();
    for (at, key) in keys.iter().enumerate() {
        let time = number(&key["time"])?;
        if time < range.start || time > range.end {
            continue;
        }
        let boundary = time == range.start || time == range.end;
        let mut point = json!({"inputTime":time,"contentTime":key["value"],"occurrences":occurrences(time,time,false)?,"boundary":boundary,"movable":!linked&&editable,"removable":!linked&&editable&&!boundary});
        if !key_id(key).is_null() {
            point["keyId"] = key_id(key);
        }
        points.push(point);
        if time == range.end || at + 1 >= keys.len() {
            continue;
        }
        let right = &keys[at + 1];
        let end = number(&right["time"])?;
        let delta = number(&right["value"])? - number(&key["value"])?;
        let percent = delta / (end - time) * 100.0;
        let reason = if linked {
            Some("Source timing follows the linked video")
        } else if !editable {
            Some("This component fixes its timing (editableTiming: false)")
        } else if delta == 0.0 {
            Some("Zero average speed: move the speed points or edit the curve")
        } else {
            None
        };
        let constant = key["easing"] == "linear" && key.get("curveSlice").is_none();
        let projected = occurrences(time, end, true)?;
        let project_duration: f64 = projected
            .as_array()
            .unwrap()
            .iter()
            .map(|hit| hit["end"].as_f64().unwrap() - hit["start"].as_f64().unwrap())
            .sum();
        let mut segment = json!({"inputStart":time,"inputEnd":end,"contentStart":key["value"],"contentEnd":right["value"],"percent":percent,"constant":constant,"easing":key["easing"],"occurrences":projected,"projectDuration":project_duration,"editable":reason.is_none()});
        if !key_id(key).is_null() {
            segment["startKeyId"] = key_id(key);
        }
        if !key_id(right).is_null() {
            segment["endKeyId"] = key_id(right);
        }
        if let Some(reason) = reason {
            segment["readOnlyReason"] = json!(reason);
        }
        if let Some(slice) = key.get("curveSlice") {
            segment["curveSlice"] = slice.clone();
        }
        segments.push(segment);
    }
    let mut result = json!({"points":points,"segments":segments,"ranges":occurrences(range.start,range.end,true)?});
    if let Err(error) = require_timing_editable(document, schema, id) {
        result["readOnlyReason"] = json!(error.to_string());
    }
    Ok(result)
}
