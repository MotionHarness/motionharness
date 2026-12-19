use crate::{animation, number};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};

pub fn validate_slice(slice: &Value) -> Result<()> {
    let from = number(&slice["from"])?;
    let to = number(&slice["to"])?;
    number(&slice["scale"])?;
    if !animation::is_easing(&slice["easing"]) || from < 0.0 || to > 1.0 || from >= to {
        bail!("Invalid exact time-curve slice");
    }
    Ok(())
}

pub fn slice(left: &Value, right: &Value) -> Result<Value> {
    Ok(left.get("curveSlice").cloned().unwrap_or(json!({"easing":left["easing"],"from":0,"to":1,"scale":number(&right["value"])?-number(&left["value"])?})))
}

fn source_value(ease: &Value, q: f64, side: i8) -> Result<f64> {
    if ease == "step-start" && q == 0.0 && side > 0 {
        return Ok(1.0);
    }
    if ease == "step-end" && q == 1.0 && side < 0 {
        return Ok(0.0);
    }
    if ease == "expo-in-out" {
        if q == 0.0 && side > 0 {
            return Ok(1.0 / 2048.0);
        }
        if q == 1.0 && side < 0 {
            return Ok(1.0 - 1.0 / 2048.0);
        }
    }
    animation::easing(ease, q)
}

struct Slice<'a> {
    ease: &'a Value,
    from: f64,
    width: f64,
    scale: f64,
    a: f64,
    chord: f64,
}

impl<'a> Slice<'a> {
    fn read(slice: &'a Value) -> Result<Self> {
        let from = number(&slice["from"])?;
        let to = number(&slice["to"])?;
        let ease = &slice["easing"];
        let a = if from == 0.0 {
            0.0
        } else {
            animation::easing(ease, from)?
        };
        let b = if to == 1.0 {
            1.0
        } else {
            animation::easing(ease, to)?
        };
        Ok(Self {
            ease,
            from,
            width: to - from,
            scale: number(&slice["scale"])?,
            a,
            chord: b - a,
        })
    }
}

pub fn sample(left: &Value, right: &Value, p: f64, side: i8) -> Result<f64> {
    let start = number(&left["value"])?;
    let delta = number(&right["value"])? - start;
    let value = if let Some(slice) = left.get("curveSlice") {
        let s = Slice::read(slice)?;
        start
            + delta * p
            + s.scale * (source_value(s.ease, s.from + s.width * p, side)? - s.a - s.chord * p)
    } else {
        start + delta * source_value(&left["easing"], p, side)?
    };
    if !value.is_finite() {
        bail!("Remapped time exceeds numerical range");
    }
    Ok(value)
}

pub fn rate(left: &Value, right: &Value, p: f64) -> Result<Option<f64>> {
    if !(0.0..=1.0).contains(&p) {
        bail!("Expected segment position in [0, 1]");
    }
    let delta = number(&right["value"])? - number(&left["value"])?;
    let rate = if let Some(slice) = left.get("curveSlice") {
        let s = Slice::read(slice)?;
        if s.scale == 0.0 {
            Some(delta)
        } else {
            animation::easing_rate(s.ease, s.from + s.width * p)?
                .map(|slope| delta + s.scale * (s.width * slope - s.chord))
        }
    } else if delta == 0.0 {
        Some(0.0)
    } else {
        animation::easing_rate(&left["easing"], p)?.map(|slope| delta * slope)
    };
    Ok(rate.filter(|r| r.is_finite()))
}

pub fn extrema(left: &Value, right: &Value) -> Result<Vec<f64>> {
    let slice = slice(left, right)?;
    let Slice {
        from,
        width,
        scale,
        chord,
        ease,
        ..
    } = Slice::read(&slice)?;
    let to = number(&slice["to"])?;
    let linear = number(&right["value"])? - number(&left["value"])? - scale * chord;
    let mut result = Vec::new();
    if let Some([x1, y1, x2, y2]) = animation::bezier(ease) {
        let xscale = linear / width;
        let (a, b, c) = (
            scale * (3.0 * y1 - 3.0 * y2 + 1.0) + xscale * (3.0 * x1 - 3.0 * x2 + 1.0),
            scale * (2.0 * y2 - 4.0 * y1) + xscale * (2.0 * x2 - 4.0 * x1),
            scale * y1 + xscale * x1,
        );
        let mut roots = Vec::new();
        if a == 0.0 {
            if b != 0.0 {
                roots.push(-c / b);
            }
        } else {
            let d = b * b - 4.0 * a * c;
            if d >= 0.0 {
                roots.extend([(-b - d.sqrt()) / (2.0 * a), (-b + d.sqrt()) / (2.0 * a)]);
            }
        }
        for root in roots.into_iter().filter(|t| *t > 0.0 && *t < 1.0) {
            let q = crate::curve::cubic(x1, x2, root);
            if q > from && q < to {
                result.push((q - from) / width);
            }
        }
    } else {
        let name = ease.as_str().unwrap();
        let slope = |q: f64| linear + scale * width * animation::derivative(name, q);
        let mut stops = vec![from, to];
        if from < 0.5 && to > 0.5 {
            stops.push(0.5);
        }
        stops.sort_by(f64::total_cmp);
        for pair in stops.windows(2) {
            let (mut lo, mut hi) = (pair[0], pair[1]);
            let (a, b) = (slope(lo), slope(hi));
            if a == 0.0 && lo > from {
                result.push((lo - from) / width);
            }
            if b == 0.0 && hi < to {
                result.push((hi - from) / width);
            }
            if a * b >= 0.0 {
                continue;
            }
            for _ in 0..55 {
                let mid = (lo + hi) / 2.0;
                if (slope(mid) > 0.0) == (a > 0.0) {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            result.push(((lo + hi) / 2.0 - from) / width);
        }
    }
    result.retain(|t| t.is_finite() && *t > 0.0 && *t < 1.0);
    result.sort_by(f64::total_cmp);
    result.dedup();
    Ok(result)
}

pub fn clear_at(keys: &mut [Value], index: usize, value_changed: bool) {
    if value_changed && index > 0 {
        keys[index - 1]
            .as_object_mut()
            .unwrap()
            .shift_remove("curveSlice");
    }
    keys[index]
        .as_object_mut()
        .unwrap()
        .shift_remove("curveSlice");
}

fn segment_position(keys: &[Value], time: f64) -> Result<Option<(usize, f64, f64)>> {
    if keys.len() < 2
        || time < number(&keys[0]["time"])?
        || time > number(&keys[keys.len() - 1]["time"])?
    {
        return Ok(None);
    }
    let index = keys
        .partition_point(|key| key["time"].as_f64().is_some_and(|t| t <= time))
        .min(keys.len() - 1);
    let (left, right) = (&keys[index - 1], &keys[index]);
    let from = number(&left["time"])?;
    let width = number(&right["time"])? - from;
    Ok(Some((index - 1, (time - from) / width, width)))
}

fn track_rate(keys: &[Value], time: f64) -> Result<Option<f64>> {
    let Some((i, p, width)) = segment_position(keys, time)? else {
        return Ok(Some(0.));
    };
    Ok(rate(&keys[i], &keys[i + 1], p)?.map(|v| v / width))
}

pub fn rates(input: &Value) -> Result<Value> {
    let clocks = input["clocks"]
        .as_array()
        .context("Expected curve clocks")?;
    let keys = input["keys"].as_array().context("Expected numeric keys")?;
    let repeat = input.get("loop");
    let times = input["times"].as_array().context("Expected sample times")?;
    for clock in clocks {
        if let Some(remap) = clock.get("timeRemap") {
            crate::time_remap::validate(remap)?;
        }
    }
    let mut previous = f64::NEG_INFINITY;
    for key in keys {
        let time = number(&key["time"])?;
        if time <= previous {
            bail!("Expected increasing keyframe times");
        }
        previous = time;
        number(&key["value"])?;
    }
    let clocks = clocks
        .iter()
        .map(|clock| Ok((clock, number(&clock["offset"])?, true)))
        .collect::<Result<Vec<_>>>()?;
    let mut samples = Vec::with_capacity(times.len());
    for value in times {
        let (local, factor) = local_clock(&clocks, number(value)?, repeat, true)?;
        samples.push(json!(scaled_rate(keys, local, factor)?));
    }
    Ok(Value::Array(samples))
}

type Clock<'a> = (&'a Value, f64, bool);
fn track_context<'a>(
    document: &'a Value,
    schema: &Value,
    id: &str,
    parameter: Option<&str>,
) -> Result<(&'a Value, Vec<Clock<'a>>)> {
    let owners = crate::time_remap::projection_owners(document, schema)?;
    let chain = crate::time_remap::path_with_owners(document, id, &owners)?;
    let instance = *chain.last().context("Missing instance")?;
    let track = match parameter {
        Some(name) => &instance["tracks"][name],
        None => &instance["timeRemap"],
    };
    let mut clocks = vec![];
    let depth = chain.len();
    for (i, node) in chain.into_iter().enumerate() {
        let timing = &node["timing"];
        let offset = number(&timing["start"])?
            - timing
                .get("offset")
                .map(number)
                .transpose()?
                .unwrap_or_default();
        clocks.push((node, offset, parameter.is_some() || i + 1 < depth));
    }
    Ok((track, clocks))
}

pub fn project_clock_rates(
    document: &Value,
    schema: &Value,
    id: &str,
    parameter: Option<&str>,
    times: &[f64],
) -> Result<Vec<f64>> {
    let (track, clocks) = track_context(document, schema, id, parameter)?;
    times
        .iter()
        .map(|&t| local_clock(&clocks, t, track.get("loop"), true).map(|(_, rate)| rate))
        .collect()
}

#[derive(Clone, Copy)]
pub struct PlotSample {
    pub segment: usize,
    pub progress: f64,
    pub average: f64,
}

pub fn project_plot(
    document: &Value,
    schema: &Value,
    id: &str,
    parameter: Option<&str>,
    times: &[f64],
    derivative: bool,
) -> Result<(Vec<Option<f64>>, Vec<Option<PlotSample>>)> {
    let (track, clocks) = track_context(document, schema, id, parameter)?;
    let keys = track["keyframes"].as_array().context("Expected keyframes")?;
    plot(keys, &clocks, track.get("loop"), times, derivative)
}

pub struct PlotMove<'a> {
    pub selected: &'a std::collections::HashMap<String, f64>,
    pub delta: f64,
    pub value_delta: f64,
}

pub fn preview_plot(
    document: &Value, schema: &Value, id: &str, parameter: Option<&str>,
    times: &[f64], derivative: bool, edit: PlotMove<'_>,
) -> Result<Vec<Option<f64>>> {
    let (track, clocks) = track_context(document, schema, id, parameter)?;
    let mut keys = track["keyframes"].as_array().context("Expected keyframes")?.clone();
    if keys.is_empty() { bail!("Expected keyframes"); }
    let ids = edit.selected.keys().map(String::as_str).collect();
    crate::selection::offset_numeric_keys(&mut keys, &ids, edit.value_delta, parameter.is_none())?;
    if edit.delta != 0.0 {
        for key in &mut keys {
            if let Some(at) = edit.selected.get(crate::string(&key["id"])?) {
                let (time, _) = local_clock(&clocks, at + edit.delta, None, false)?;
                key["time"] = json!(time);
            }
        }
        if parameter.is_some() {
            keys.sort_by(|a,b| a["time"].as_f64().partial_cmp(&b["time"].as_f64()).unwrap_or(std::cmp::Ordering::Equal));
        }
        for pair in keys.windows(2) {
            if number(&pair[0]["time"])? >= number(&pair[1]["time"])? { bail!("Keep keyframes in order"); }
        }
    }
    Ok(plot(&keys, &clocks, track.get("loop"), times, derivative)?.0)
}

fn plot(keys: &[Value], clocks: &[Clock<'_>], repeat: Option<&Value>, times: &[f64], derivative: bool)
    -> Result<(Vec<Option<f64>>, Vec<Option<PlotSample>>)> {
    let mut values = Vec::with_capacity(times.len());
    let mut positions = Vec::with_capacity(times.len());
    for &time in times {
        let (local, factor) = local_clock(clocks, time, repeat, derivative)?;
        let position = segment_position(keys, local)?;
        let sample = if let Some((i, progress, width)) = position {
            let (a, b) = (&keys[i], &keys[i + 1]);
            let delta = number(&b["value"])? - number(&a["value"])?;
            positions.push(Some(PlotSample {
                segment: i,
                progress,
                average: factor * delta / width,
            }));
            if !derivative {
                if local >= number(&keys.last().unwrap()["time"])? {
                    Some(number(&b["value"])?)
                } else if a.get("easing").is_none() {
                    Some(number(&a["value"])? + progress * delta)
                } else {
                    Some(sample(a, b, progress, 0)?)
                }
            } else if factor == 0. {
                Some(0.)
            } else {
                rate(a, b, progress)?.map(|v| v / width * factor)
            }
        } else {
            positions.push(None);
            if derivative {
                factor.is_finite().then_some(0.)
            } else {
                animation::keyframes(keys, local)?.as_f64()
            }
        };
        values.push(sample.filter(|v| v.is_finite()));
    }
    Ok((values, positions))
}

fn local_clock(
    clocks: &[(&Value, f64, bool)],
    mut t: f64,
    repeat: Option<&Value>,
    derivative: bool,
) -> Result<(f64, f64)> {
    let mut factor = 1.;
    for &(node, offset, mapped) in clocks {
        t -= offset;
        if let Some(map) = node.get("timeRemap").filter(|_| mapped) {
            if derivative {
                factor *= track_rate(map["keyframes"].as_array().context("Missing time keys")?, t)?
                    .unwrap_or(f64::NAN);
            }
            t = crate::time_remap::evaluate(node, t)?;
        }
    }
    let (local, direction) = animation::loop_position(t, repeat)?;
    Ok((local, factor * direction))
}
fn scaled_rate(keys: &[Value], time: f64, factor: f64) -> Result<Option<f64>> {
    if factor == 0. {
        return Ok(Some(0.));
    }
    Ok(track_rate(keys, time)?
        .map(|v| v * factor)
        .filter(|v| v.is_finite()))
}
