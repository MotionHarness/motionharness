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

pub fn declared_timing_editable(document: &Value, schema: &Value, id: &str) -> Result<bool> {
    for owner in object(&document["instances"])?.values() {
        if crate::attached::references(owner).any(|r| r["$instance"] == id) {
            return Ok(true);
        }
        for (name, field) in
            object(&schema["components"][string(&owner["componentId"])?]["parameters"])?
        {
            if commands::field_children(field, &owner["values"][name])?.contains(&id) {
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
    let end = number(&keys[at + 1]["time"])?;
    let start = number(&keys[at]["time"])?;
    if !length.is_finite() || length <= f64::EPSILON {
        bail!("The speed interval must retain a positive duration");
    }
    shift_tail(
        document,
        schema,
        id,
        &mut keys[at + 1..],
        range,
        start,
        end,
        length - (end - start),
    )
}

fn shift_tail(
    document: &mut Value,
    schema: &Value,
    id: &str,
    tail: &mut [Value],
    range: Interval,
    start: f64,
    end: f64,
    delta: f64,
) -> Result<()> {
    if !delta.is_finite() {
        bail!("Invalid time shift");
    }
    for key in tail {
        key["time"] = json!(number(&key["time"])? + delta);
    }
    let duration = range.end - range.start + delta;
    if document["rootInstanceId"] == id {
        let timing = &document["instances"][id]["timing"];
        let shift = number(&timing["start"])? - range.start;
        let input_end = number(&document["settings"]["duration"])? - shift;
        let mapped_end = if input_end < start || input_end == start && start != end {
            input_end
        } else if input_end < end {
            input_end + (input_end - start) * delta / (end - start)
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

fn inside(keys: &[Value], request: &Value, range: Interval) -> Result<usize> {
    let at = index(keys, request, range.start)?;
    let time = number(&keys[at]["time"])?;
    if time < range.start || time >= range.end || at + 1 >= keys.len() {
        bail!("Choose a segment inside the clip window");
    }
    Ok(at)
}

fn bounds(keys: &[Value], request: &Value, range: Interval) -> Result<usize> {
    crate::string_field(request, "keyframeId")?;
    let at = inside(keys, request, range)?;
    if number(&keys[at]["time"])? <= range.start {
        bail!("Choose an interior speed point");
    }
    Ok(at)
}

fn constant_rate(keys: &[Value], at: usize) -> Result<f64> {
    let key = &keys[at];
    if key["easing"] != "linear" || key.get("curveSlice").is_some() {
        bail!("Choose two adjacent constant-speed segments");
    }
    Ok((number(&keys[at + 1]["value"])? - number(&key["value"])?)
        / (number(&keys[at + 1]["time"])? - number(&key["time"])?))
}

fn ramp(left: f64, right: f64) -> [Value; 2] {
    crate::curve::speed_ramp(left, right).map(|curve| match curve {
        crate::curve::Curve::CubicBezier([x1, y1, x2, y2]) => {
            json!({"type":"cubic-bezier","x1":x1,"y1":y1,"x2":x2,"y2":y2})
        }
        _ => json!("linear"),
    })
}

fn transition_duration(keys: &[Value], at: usize, range: Interval) -> Option<f64> {
    if at < 2 || at + 2 >= keys.len() {
        return None;
    }
    let [a, b, c, d, e] = &keys[at - 2..=at + 2] else {
        return None;
    };
    if ![b, d]
        .iter()
        .all(|k| k["id"].as_str().is_some_and(|id| id.starts_with("ramp-")))
        || a["time"].as_f64()? < range.start
        || e["time"].as_f64()? > range.end
        || b.get("curveSlice").is_some()
        || c.get("curveSlice").is_some()
    {
        return None;
    }
    let left = constant_rate(keys, at - 2).ok()?;
    let right = constant_rate(keys, at + 1).ok()?;
    let half = c["time"].as_f64()? - b["time"].as_f64()?;
    let close = |x: f64| x.abs() < 1e-8;
    let [first, second] = ramp(left, right);
    let same = |current: &Value, expected: &Value| {
        current == expected
            || (current["type"] == "cubic-bezier"
                && ["x1", "y1", "x2", "y2"].iter().all(|field| {
                    current[*field]
                        .as_f64()
                        .zip(expected[*field].as_f64())
                        .is_some_and(|(x, y)| close(x - y))
                }))
    };
    (close(d["time"].as_f64()? - c["time"].as_f64()? - half)
        && close(c["value"].as_f64()? - b["value"].as_f64()? - left * half)
        && close(d["value"].as_f64()? - c["value"].as_f64()? - right * half)
        && same(&b["easing"], &first)
        && same(&c["easing"], &second))
    .then_some(2.0 * half)
}

fn detach_transition(
    keys: &mut Vec<Value>,
    at: usize,
    range: Interval,
) -> (usize, Option<(f64, [Value; 2])>) {
    let Some(duration) = transition_duration(keys, at, range) else {
        return (at, None);
    };
    let right = keys.remove(at + 1);
    let left = keys.remove(at - 1);
    keys[at - 1]["easing"] = json!("linear");
    (
        at - 1,
        Some((duration, [left["id"].clone(), right["id"].clone()])),
    )
}

fn add_transition(
    keys: &mut Vec<Value>,
    at: usize,
    duration: f64,
    ids: Option<[Value; 2]>,
) -> Result<()> {
    let left = constant_rate(keys, at - 1)?;
    let right = constant_rate(keys, at)?;
    let center = number(&keys[at]["time"])?;
    let before = center - number(&keys[at - 1]["time"])?;
    let after = number(&keys[at + 1]["time"])? - center;
    if duration <= 0.0 || duration >= 2.0 * before.min(after) || (left - right).abs() < 1e-10 {
        bail!("Choose different speeds and fit half the transition inside each segment");
    }
    let [first, second] = ramp(left, right);
    let value = number(&keys[at]["value"])?;
    let guard = |dt: f64, rate: f64, index: usize| {
        let mut key = point(center + dt, value + dt * rate);
        key["id"] = ids
            .as_ref()
            .map(|pair| pair[index].clone())
            .unwrap_or_else(|| json!(format!("ramp-{}", string(&key["id"]).unwrap())));
        key
    };
    keys.insert(at + 1, guard(duration / 2.0, right, 1));
    keys[at]["easing"] = second;
    let mut start = guard(-duration / 2.0, left, 0);
    start["easing"] = first;
    keys.insert(at, start);
    Ok(())
}

fn mirror(key: &mut Value, from: f64, to: f64) -> Result<()> {
    key["value"] = json!(from + to - number(&key["value"])?);
    if let Some(slice) = key.get_mut("curveSlice") {
        slice["scale"] = json!(-number(&slice["scale"])?);
    }
    Ok(())
}

fn reverse(keys: &mut Vec<Value>, at: usize, range: Interval, frame: f64) -> Result<()> {
    let start = number(&keys[at]["time"])?;
    let end = number(&keys[at + 1]["time"])?;
    let from = number(&keys[at]["value"])?;
    let to = number(&keys[at + 1]["value"])?;
    if start == range.start && end == range.end {
        for key in keys {
            mirror(key, from, to)?;
        }
        return Ok(());
    }
    if keys[at + 1]["easing"] == "step-end" && string(&keys[at + 1]["id"])?.starts_with("cut-") {
        mirror(&mut keys[at], from, to)?;
        keys[at + 1]["value"] = json!(from);
        return Ok(());
    }
    if end - start <= frame {
        bail!("Choose a segment longer than one frame");
    }
    let mut i = at;
    if start > range.start {
        let previous = number(&keys[at - 1]["time"])?;
        let cut = insert(keys, start - frame.min((start - previous) / 2.0))?;
        keys[cut]["easing"] = json!("step-end");
        time_curve::clear_at(keys, cut, false);
        i = cut + 1;
    }
    let last = insert(keys, end - frame)?;
    let last_value = number(&keys[last]["value"])?;
    mirror(&mut keys[i], from, last_value)?;
    keys[last]["id"] = json!(format!("cut-{}", string(&keys[last]["id"])?));
    keys[last]["value"] = json!(from);
    keys[last]["easing"] = json!("step-end");
    time_curve::clear_at(keys, last, false);
    Ok(())
}

pub fn edit(document: &mut Value, schema: &Value, request: &Value) -> Result<()> {
    let id = crate::string_field(request, "instanceId")?;
    require_timing_editable(document, schema, id)?;
    let range = ensure(document, schema, id)?;
    let action = crate::string_field(request, "operation")?;
    let input = if matches!(
        action,
        "add" | "move" | "freeze" | "align" | "roll" | "range-speed"
    ) {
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
        "freeze" => {
            let time = input.unwrap();
            let duration = crate::number_field(request, "duration")?;
            if time < range.start || time >= range.end || duration <= 0.0 {
                bail!("Choose a frame inside the clip and a positive hold duration");
            }
            let at = insert(&mut keys, time)?;
            let mut resume = keys[at].clone();
            resume["id"] = uuid();
            resume["time"] = json!(time + duration);
            keys[at]["easing"] = json!("linear");
            time_curve::clear_at(&mut keys, at, false);
            shift_tail(
                document,
                schema,
                id,
                &mut keys[at + 1..],
                range,
                time,
                time,
                duration,
            )?;
            keys.insert(at + 1, resume);
        }
        "reverse" => {
            let at = inside(&keys, request, range)?;
            reverse(
                &mut keys,
                at,
                range,
                1.0 / number(&document["settings"]["fps"])?,
            )?;
        }
        "replay" => {
            let at = inside(&keys, request, range)?;
            let start = number(&keys[at]["time"])?;
            let end = number(&keys[at + 1]["time"])?;
            let length = end - start;
            let mut back = keys[at].clone();
            let mut repeat = keys[at].clone();
            back["id"] = uuid();
            back["time"] = json!(end);
            mirror(
                &mut back,
                number(&keys[at]["value"])?,
                number(&keys[at + 1]["value"])?,
            )?;
            repeat["id"] = uuid();
            repeat["time"] = json!(end + length);
            shift_tail(
                document,
                schema,
                id,
                &mut keys[at + 1..],
                range,
                end,
                end,
                2.0 * length,
            )?;
            keys.splice(at + 1..at + 1, [back, repeat]);
        }
        "align" | "roll" => {
            let at = bounds(&keys, request, range)?;
            let target = input.unwrap();
            let before = number(&keys[at - 1]["time"])?;
            let after = number(&keys[at + 1]["time"])?;
            if target <= before || action == "align" && target >= after {
                bail!("Keep the point between its neighbors");
            }
            if action == "roll" {
                let left = constant_rate(&keys, at - 1)?;
                let right = constant_rate(&keys, at)?;
                if left == 0.0 || right == 0.0 || left.signum() != right.signum() {
                    bail!("Choose two constant speeds in the same direction");
                }
                let value = number(&keys[at - 1]["value"])? + (target - before) * left;
                let remaining = (number(&keys[at + 1]["value"])? - value) / right;
                if remaining <= 0.0 {
                    bail!("Keep the source frame between its neighbors");
                }
                keys[at]["value"] = json!(value);
                let delta = target + remaining - after;
                shift_tail(
                    document,
                    schema,
                    id,
                    &mut keys[at + 1..],
                    range,
                    before,
                    after,
                    delta,
                )?;
            }
            keys[at]["time"] = json!(target);
        }
        "transition" => {
            let at = bounds(&keys, request, range)?;
            let duration = crate::number_field(request, "duration")?;
            let (at, ramp) = detach_transition(&mut keys, at, range);
            if ramp.is_none() || duration != 0.0 {
                add_transition(&mut keys, at, duration, ramp.map(|(_, ids)| ids))?;
            }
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
                    let (at, ramp) = detach_transition(&mut keys, at, range);
                    let length = time - number(&keys[at - 1]["time"])?;
                    resize_segment(document, schema, id, &mut keys, range, at - 1, length)?;
                    if let Some((duration, ids)) = ramp {
                        if (constant_rate(&keys, at - 1)? - constant_rate(&keys, at)?).abs()
                            >= 1e-10
                        {
                            add_transition(&mut keys, at, duration, Some(ids))?;
                        }
                    }
                }
            } else {
                if old <= range.start || old >= range.end {
                    bail!("Clip boundary points cannot be removed");
                }
                let (at, _) = detach_transition(&mut keys, at, range);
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
            let at = inside(&keys, request, range)?;
            keys[at]["easing"] = request["easing"].clone();
            time_curve::clear_at(&mut keys, at, false);
        }
        "speed" | "range-speed" => {
            let at = if action == "range-speed" {
                let start = input.unwrap();
                let end = time_remap::request_time(
                    document,
                    schema,
                    id,
                    crate::number_field(request, "end")?,
                    true,
                    request,
                )?;
                let (start, end) = (start.min(end), start.max(end));
                if !(range.start <= start && start < end && end <= range.end) {
                    bail!("Select a range inside the clip");
                }
                let first = insert(&mut keys, start)?;
                if insert(&mut keys, end)? != first + 1 {
                    bail!("Select a range within one speed segment");
                }
                first
            } else {
                inside(&keys, request, range)?
            };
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
        if let Some(duration) = transition_duration(keys, at, range) {
            point["transitionDuration"] = json!(duration);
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
