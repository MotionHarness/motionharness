use super::{number, object};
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
    value.as_object().is_some_and(|value| {
        value.get("type").and_then(Value::as_str) == Some("cubic-bezier")
            && value
                .keys()
                .all(|key| ["type", "x1", "y1", "x2", "y2"].contains(&key.as_str()))
            && ["x1", "y1", "x2", "y2"]
                .iter()
                .all(|key| value.get(*key).is_some_and(|n| number(n).is_ok()))
            && ["x1", "x2"].iter().all(|key| {
                value
                    .get(*key)
                    .and_then(Value::as_f64)
                    .is_some_and(|n| (0.0..=1.0).contains(&n))
            })
    })
}

pub fn easing(curve: &Value, progress: f64) -> Result<f64> {
    if !is_easing(curve) || !progress.is_finite() {
        bail!("Invalid easing or progress");
    }
    let t = progress.clamp(0.0, 1.0);
    if let Some(name) = curve.as_str() {
        return Ok(match name {
            "linear" => progress,
            "ease" => easing(
                &json!({"type":"cubic-bezier","x1":0.25,"y1":0.1,"x2":0.25,"y2":1}),
                progress,
            )?,
            "ease-in" => easing(
                &json!({"type":"cubic-bezier","x1":0.42,"y1":0,"x2":1,"y2":1}),
                progress,
            )?,
            "ease-out" => easing(
                &json!({"type":"cubic-bezier","x1":0,"y1":0,"x2":0.58,"y2":1}),
                progress,
            )?,
            "ease-in-out" => easing(
                &json!({"type":"cubic-bezier","x1":0.42,"y1":0,"x2":0.58,"y2":1}),
                progress,
            )?,
            "quad-in" => t * t,
            "quad-out" => 1.0 - (1.0 - t) * (1.0 - t),
            "step-start" | "step-end" => {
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
            _ => t * t * (3.0 - 2.0 * t),
        });
    }

    let sample = |a: f64, b: f64, t: f64| {
        ((1.0 - 3.0 * b + 3.0 * a) * t + (3.0 * b - 6.0 * a)) * t * t + 3.0 * a * t
    };
    let slope = |a: f64, b: f64, t: f64| {
        3.0 * (1.0 - 3.0 * b + 3.0 * a) * t * t + 2.0 * (3.0 * b - 6.0 * a) * t + 3.0 * a
    };
    let (x1, y1, x2, y2) = (
        number(&curve["x1"])?,
        number(&curve["y1"])?,
        number(&curve["x2"])?,
        number(&curve["y2"])?,
    );
    if progress < 0.0 {
        let slope = if x1 > 0.0 {
            y1 / x1
        } else if x2 > 0.0 {
            y2 / x2
        } else {
            0.0
        };
        return Ok(progress * slope);
    }
    if progress > 1.0 {
        let slope = if x2 < 1.0 {
            (1.0 - y2) / (1.0 - x2)
        } else if x1 < 1.0 {
            (1.0 - y1) / (1.0 - x1)
        } else {
            0.0
        };
        return Ok(1.0 + (progress - 1.0) * slope);
    }
    let x = progress;
    if x == 0.0 || x == 1.0 {
        return Ok(x);
    }
    let mut t = x;
    for _ in 0..8 {
        let delta = sample(x1, x2, t) - x;
        let derivative = slope(x1, x2, t);
        if delta.abs() < 1e-7 {
            return Ok(sample(y1, y2, t));
        }
        if derivative.abs() < 1e-7 {
            break;
        }
        let next = t - delta / derivative;
        if !(0.0..=1.0).contains(&next) {
            break;
        }
        t = next;
    }
    let (mut lower, mut upper) = (0.0, 1.0);
    t = x;
    for _ in 0..24 {
        let current = sample(x1, x2, t);
        if (current - x).abs() < 1e-7 {
            break;
        }
        if current < x {
            lower = t;
        } else {
            upper = t;
        }
        t = (lower + upper) / 2.0;
    }
    Ok(sample(y1, y2, t))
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
    if !time.is_finite() || repeat.is_some_and(|value| !is_loop(value)) {
        bail!("Invalid animation time or loop range");
    }
    let Some(repeat) = repeat else {
        return Ok(time);
    };
    let start = number(&repeat["start"])?;
    let end = number(&repeat["end"])?;
    if time <= end {
        return Ok(time);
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
        end - offset
    } else {
        start + offset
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
        for child in crate::attached::references(instance){stack.push((super::string(&child["$instance"])?,time));}
        let component = super::string(&instance["componentId"])?;
        for (name, field) in object(&schema["components"][component]["parameters"])? {
            if field["kind"] == "component" {
                stack.push((super::string(&instance["values"][name]["$instance"])?, time));
            }
            if field["kind"] == "component-list" {
                for child in instance["values"][name]
                    .as_array()
                    .context("Invalid component list")?
                {
                    stack.push((super::string(&child["$instance"])?, time));
                }
            }
        }
    }
    bail!("Unknown instance: {instance_id}")
}
