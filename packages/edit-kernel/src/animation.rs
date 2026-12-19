use super::number;
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};

pub const NAMED_EASINGS: &[&str] = &[
    "linear",
    "ease",
    "quad-in",
    "quad-out",
    "ease-in",
    "ease-out",
    "ease-in-out",
    "smooth",
    "sine-in-out",
    "power2-in-out",
    "power4-in",
    "power4-out",
    "power4-in-out",
    "expo-in-out",
    "step-start",
    "step-end",
];

pub fn is_easing(value: &Value) -> bool {
    if let Some(name) = value.as_str() {
        return NAMED_EASINGS.contains(&name);
    }
    bezier(value).is_some()
}

pub(crate) fn bezier(ease: &Value) -> Option<[f64; 4]> {
    match ease.as_str() {
        Some("ease") => Some([0.25, 0.1, 0.25, 1.0]),
        Some("ease-in") => Some([0.42, 0.0, 1.0, 1.0]),
        Some("ease-out") => Some([0.0, 0.0, 0.58, 1.0]),
        Some("ease-in-out") => Some([0.42, 0.0, 0.58, 1.0]),
        None if ease.as_object()?.len() == 5 && ease["type"] == "cubic-bezier" => {
            let handles = [
                ease["x1"].as_f64()?,
                ease["y1"].as_f64()?,
                ease["x2"].as_f64()?,
                ease["y2"].as_f64()?,
            ];
            crate::curve::Curve::CubicBezier(handles)
                .is_valid()
                .then_some(handles)
        }
        _ => None,
    }
}

pub fn reverse_easing(ease: &Value) -> Result<Value> {
    Ok(match ease.as_str() {
        Some("ease-in") => json!("ease-out"),
        Some("ease-out") => json!("ease-in"),
        Some("quad-in") => json!("quad-out"),
        Some("quad-out") => json!("quad-in"),
        Some("power4-in") => json!("power4-out"),
        Some("power4-out") => json!("power4-in"),
        Some("step-start") => json!("step-end"),
        Some("step-end") => json!("step-start"),
        Some(name) if name != "ease" && NAMED_EASINGS.contains(&name) => ease.clone(),
        _ => {
            let handles = bezier(ease).context("Invalid easing")?;
            let [x1, y1, x2, y2] = crate::curve::Curve::CubicBezier(handles).reversed().controls().unwrap();
            json!({"type":"cubic-bezier","x1":x1,"y1":y1,"x2":x2,"y2":y2})
        }
    })
}

pub fn editable_curve(ease: &Value) -> Option<crate::curve::Curve> {
    use crate::curve::Curve;
    match ease.as_str() {
        Some("linear") => Some(Curve::Linear),
        Some("smooth") => Some(Curve::Smooth),
        Some("quad-in") => Some(Curve::CubicBezier([1. / 3., 0., 2. / 3., 1. / 3.])),
        Some("quad-out") => Some(Curve::CubicBezier([1. / 3., 2. / 3., 2. / 3., 1.])),
        _ => bezier(ease).map(Curve::CubicBezier),
    }
}

pub fn easing(curve: &Value, progress: f64) -> Result<f64> {
    if !progress.is_finite() {
        bail!("Invalid easing or progress");
    }
    if let Some(handles) = bezier(curve) {
        return Ok(crate::curve::bezier_sample::<true>(handles, progress));
    }
    let t = progress.clamp(0.0, 1.0);
    Ok(match curve.as_str().context("Invalid easing")? {
        "linear" => progress,
        "quad-in" => t * t,
        "quad-out" => 1.0 - (1.0 - t) * (1.0 - t),
        name @ ("step-start" | "step-end") => {
            let mut step = progress.floor() + if name == "step-start" { 1.0 } else { 0.0 };
            if progress >= 0.0 {
                step = step.max(0.0);
            }
            if progress <= 1.0 {
                step = step.min(1.0);
            }
            step
        }
        "sine-in-out" => -((std::f64::consts::PI * t).cos() - 1.0) / 2.0,
        "power2-in-out" => {
            if t < 0.5 {
                2.0 * t * t
            } else {
                1.0 - (-2.0 * t + 2.0).powi(2) / 2.0
            }
        }
        "power4-in" => t.powi(4),
        "power4-out" => 1.0 - (1.0 - t).powi(4),
        "power4-in-out" => {
            if t < 0.5 {
                8.0 * t.powi(4)
            } else {
                1.0 - (-2.0 * t + 2.0).powi(4) / 2.0
            }
        }
        "expo-in-out" => {
            if t == 0.0 || t == 1.0 {
                t
            } else if t < 0.5 {
                2.0_f64.powf(20.0 * t - 10.0) / 2.0
            } else {
                (2.0 - 2.0_f64.powf(-20.0 * t + 10.0)) / 2.0
            }
        }
        "smooth" => crate::curve::Curve::Smooth.sample(t),
        _ => bail!("Invalid easing"),
    })
}

pub(crate) fn derivative(name: &str, t: f64) -> f64 {
    match name {
        "linear" => 1.0,
        "quad-in" => 2.0 * t,
        "quad-out" => 2.0 * (1.0 - t),
        "smooth" => 6.0 * t * (1.0 - t),
        "sine-in-out" => std::f64::consts::PI / 2.0 * (std::f64::consts::PI * t).sin(),
        "power2-in-out" => {
            if t < 0.5 {
                4.0 * t
            } else {
                4.0 * (1.0 - t)
            }
        }
        "power4-in" => 4.0 * t.powi(3),
        "power4-out" => 4.0 * (1.0 - t).powi(3),
        "power4-in-out" => {
            if t < 0.5 {
                32.0 * t.powi(3)
            } else {
                32.0 * (1.0 - t).powi(3)
            }
        }
        "expo-in-out" => {
            10.0 * std::f64::consts::LN_2
                * 2.0_f64.powf(if t < 0.5 {
                    20.0 * t - 10.0
                } else {
                    -20.0 * t + 10.0
                })
        }
        _ => 0.0,
    }
}

pub fn easing_rate(ease: &Value, p: f64) -> Result<Option<f64>> {
    if !(0.0..=1.0).contains(&p) {
        bail!("Expected a valid easing and position in [0, 1]");
    }
    if let Some(handles) = bezier(ease) {
        return Ok(crate::curve::Curve::CubicBezier(handles).rate(p));
    }
    let name = ease
        .as_str()
        .filter(|n| NAMED_EASINGS.contains(n))
        .context("Invalid easing")?;
    if (name == "step-start" && p == 0.0)
        || (name == "step-end" && p == 1.0)
        || (name == "expo-in-out" && (p == 0.0 || p == 1.0))
    {
        return Ok(None);
    }
    Ok(Some(derivative(name, p)))
}

pub fn is_loop(value: &Value) -> bool {
    value.as_object().is_some_and(|map| {
        map.keys()
            .all(|key| ["start", "end", "mode"].contains(&key.as_str()))
    }) && number(&value["start"]).is_ok()
        && number(&value["end"]).is_ok()
        && number(&value["end"]).unwrap() - number(&value["start"]).unwrap() > 0.0
        && (number(&value["end"]).unwrap() - number(&value["start"]).unwrap()).is_finite()
        && matches!(value["mode"].as_str(), Some("repeat" | "ping-pong"))
}

pub fn map_time(time: f64, repeat: Option<&Value>) -> Result<f64> {
    Ok(loop_position(time, repeat)?.0)
}

pub(crate) fn loop_position(time: f64, repeat: Option<&Value>) -> Result<(f64, f64)> {
    if !time.is_finite() || repeat.is_some_and(|value| !is_loop(value)) {
        bail!("Invalid animation time or loop range");
    }
    let Some(repeat) = repeat else {
        return Ok((time, 1.0));
    };
    let start = number(&repeat["start"])?;
    let end = number(&repeat["end"])?;
    if time <= end {
        return Ok((time, 1.0));
    }
    let duration = end - start;
    let mut cycles = (time - start) / duration;
    if !cycles.is_finite() || cycles.floor().abs() > 9_007_199_254_740_991.0 {
        bail!("Loop time exceeds numerical precision");
    }
    let rounded = (cycles + 0.5).floor();
    if (cycles - rounded).abs() <= f64::EPSILON * 8.0 * cycles.abs().max(1.0) {
        cycles = rounded;
    }
    let cycle = cycles.floor();
    let offset = (cycles - cycle) * duration;
    Ok(if repeat["mode"] == "ping-pong" && cycle % 2.0 != 0.0 {
        (end - offset, -1.0)
    } else {
        (start + offset, 1.0)
    })
}

fn interpolate(left: &Value, right: &Value, amount: f64) -> Value {
    if let (Some(a), Some(b)) = (left.as_f64(), right.as_f64()) {
        return json!(a + (b - a) * amount);
    }
    if let (Some(a), Some(b)) = (left.as_str(), right.as_str()) {
        if let Ok(color) = super::color::interpolate(a, b, amount) {
            return json!(color);
        }
    }
    if let (Some(a), Some(b)) = (left.as_array(), right.as_array()) {
        if a.len() == b.len() && a.iter().chain(b).all(Value::is_number) {
            return Value::Array(
                a.iter()
                    .zip(b)
                    .map(|(a, b)| interpolate(a, b, amount))
                    .collect(),
            );
        }
    }
    if amount >= 1.0 {
        right.clone()
    } else {
        left.clone()
    }
}

pub fn keyframes(frames: &[Value], time: f64) -> Result<Value> {
    let first = frames
        .first()
        .context("Cannot evaluate an empty keyframe list")?;
    let last = frames.last().unwrap();
    if time < number(&first["time"])? {
        return Ok(first["value"].clone());
    }
    if time >= number(&last["time"])? {
        return Ok(last["value"].clone());
    }
    let index = frames
        .iter()
        .position(|frame| frame["time"].as_f64().is_some_and(|value| value > time))
        .context("Invalid keyframe time")?;
    let left = &frames[index - 1];
    let right = &frames[index];
    let t = (time - number(&left["time"])?)
        / (number(&right["time"])? - number(&left["time"])?).max(f64::EPSILON);
    Ok(interpolate(
        &left["value"],
        &right["value"],
        easing(left.get("easing").unwrap_or(&json!("linear")), t)?,
    ))
}

pub fn value(base: &Value, field: &Value, track: &Value, local_time: f64) -> Result<Value> {
    let time = map_time(local_time, track.get("loop"))?;
    let frames = track["keyframes"]
        .as_array()
        .context("Invalid keyframe track")?;
    match field["kind"].as_str() {
        Some("geometry" | "transform") => {
            let mut result = base.clone();
            let axes = if field["kind"] == "geometry" {
                super::values::GEOMETRY_AXES
            } else {
                super::values::TRANSFORM_AXES
            };
            for axis in axes {
                let frames = frames
                    .iter()
                    .map(|frame| {
                        let mut frame = frame.clone();
                        frame["value"] = frame["value"][*axis].clone();
                        frame
                    })
                    .collect::<Vec<_>>();
                result[*axis] = keyframes(&frames, time)?;
            }
            Ok(result)
        }
        Some("number" | "color") => keyframes(frames, time),
        _ => Ok(frames
            .iter()
            .rev()
            .find(|frame| frame["time"].as_f64().is_some_and(|n| n <= time))
            .or_else(|| frames.first())
            .context("Empty keyframes")?["value"]
            .clone()),
    }
}

pub fn local_time(document: &Value, schema: &Value, instance_id: &str, time: f64) -> Result<f64> {
    if !time.is_finite() {
        bail!("Project time must be finite");
    }
    if document["cameraInstanceId"] == instance_id {
        return crate::time_remap::evaluate(&document["instances"][instance_id], time);
    }
    let mut stack = vec![(super::string(&document["rootInstanceId"])?, time)];
    let mut visited = std::collections::HashSet::new();
    while let Some((id, parent_time)) = stack.pop() {
        if !visited.insert(id) {
            bail!("Instance ownership cycle");
        }
        let instance = &document["instances"][id];
        let time = parent_time - number(&instance["timing"]["start"])?
            + instance["timing"]
                .get("offset")
                .map(number)
                .transpose()?
                .unwrap_or(0.0);
        let time = crate::time_remap::evaluate(instance, time)?;
        if id == instance_id {
            return Ok(time);
        }
        for child in crate::commands::child_ids(document, schema, id)? {
            stack.push((child, time));
        }
    }
    bail!("Unknown instance: {instance_id}")
}
