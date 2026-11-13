//! The instance's remap is evaluated before ordinary parameter tracks.
use crate::{animation, number, object, string, uuid};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub fn validate(remap: &Value) -> Result<()> {
    let keys = remap["keyframes"]
        .as_array()
        .filter(|keys| !keys.is_empty())
        .context("Time remapping requires a nonempty keyframe track")?;
    let mut ids = HashSet::new();
    let mut previous = f64::NEG_INFINITY;
    for key in keys {
        for name in object(key)?.keys() {
            if !["id", "time", "value", "easing", "curveSlice"].contains(&name.as_str()) { bail!("Unknown time-remap keyframe field: {name}"); }
        }
        let time = number(&key["time"])?;
        number(&key["value"])?;
        if let Some(slice) = key.get("curveSlice") {
            crate::time_curve::validate_slice(slice)?;
        }
        if string(&key["id"])?.is_empty()
            || !ids.insert(string(&key["id"])?)
            || time <= previous
            || !animation::is_easing(&key["easing"])
        {
            bail!("Invalid time remapping keyframe");
        }
        previous = time;
    }
    Ok(())
}

pub fn evaluate(instance: &Value, input: f64) -> Result<f64> {
    if !input.is_finite() {
        bail!("Instance time must be finite");
    }
    match instance.get("timeRemap") {
        None => Ok(input),
        Some(remap) => {
            let keys = remap["keyframes"]
                .as_array()
                .filter(|keys| !keys.is_empty())
                .context("Invalid time remapping track")?;
            if input < number(&keys[0]["time"])? {
                return number(&keys[0]["value"]);
            }
            if input >= number(&keys.last().unwrap()["time"])? {
                return number(&keys.last().unwrap()["value"]);
            }
            let index = keys.partition_point(|key| key["time"].as_f64().unwrap() <= input);
            let (left, right) = (&keys[index - 1], &keys[index]);
            crate::time_curve::sample(
                left,
                right,
                (input - number(&left["time"])?)
                    / (number(&right["time"])? - number(&left["time"])?).max(f64::EPSILON),
                0,
            )
        }
    }
}

pub fn edit(document: &mut Value, schema: &Value, request: &Value) -> Result<()> {
    if request
        .get("timeSpace")
        .is_some_and(|space| space != "local")
    {
        bail!("time remap requires timeSpace=local (input seconds); use time-remap keyframe edits for project placement");
    }
    let id = crate::string_field(request, "instanceId")?;
    crate::retime::require_timing_editable(document, schema, id)?;
    let supplied = request
        .get("remap")
        .context("Specify remap explicitly; use null to reset")?;
    if supplied.is_null() {
        document["instances"][id]
            .as_object_mut()
            .unwrap()
            .shift_remove("timeRemap");
        return Ok(());
    }
    let mut remap = request["remap"].clone();
    for key in remap["keyframes"]
        .as_array_mut()
        .context("Expected time remapping keyframes")?
    {
        let fields = key
            .as_object_mut()
            .context("Expected time remapping keyframe")?;
        fields.entry("id").or_insert_with(uuid);
        fields.entry("easing").or_insert(json!("linear"));
    }
    validate(&remap)?;
    document["instances"][id]["timeRemap"] = remap;
    // Older readers reject v2, rather than silently dropping the remap.
    upgrade_version(document);
    Ok(())
}

pub fn contains(document: &Value) -> bool {
    object(&document["instances"])
        .is_ok_and(|instances| instances.values().any(|i| i.get("timeRemap").is_some()))
}
pub fn contains_slices(document: &Value) -> bool {
    document["instances"].as_object().is_some_and(|instances| {
        instances.values().any(|i| {
            i["timeRemap"]["keyframes"]
                .as_array()
                .is_some_and(|keys| keys.iter().any(|key| key.get("curveSlice").is_some()))
        })
    })
}
pub fn upgrade_version(document: &mut Value) {
    let required = if contains_slices(document) { 3 } else { 2 };
    if document["version"].as_u64().unwrap_or(1) < required {
        document["version"] = json!(required);
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Interval {
    pub start: f64,
    pub end: f64,
}

/// Split at every curve extremum, including overshooting Bezier handles.
fn knots(instance: &Value, low: f64, high: f64) -> Result<Vec<f64>> {
    let mut result = vec![low, high];
    if let Some(remap) = instance.get("timeRemap") {
        let keys = remap["keyframes"]
            .as_array()
            .context("Invalid time curve")?;
        for key in keys {
            result.push(number(&key["time"])?);
        }
        for pair in keys.windows(2) {
            for x in crate::time_curve::extrema(&pair[0], &pair[1])? {
                let start = number(&pair[0]["time"])?;
                result.push(start + (number(&pair[1]["time"])? - start) * x);
            }
        }
    }
    result.retain(|v| v.is_finite() && *v >= low && *v <= high);
    result.sort_by(f64::total_cmp);
    result.dedup();
    Ok(result)
}

fn bounds(instance: &Value, range: Interval) -> Result<Interval> {
    let points = knots(instance, range.start, range.end)?;
    let mut min = f64::INFINITY;
    let mut max = f64::NEG_INFINITY;
    for &point in &points {
        let value = evaluate(instance, point)?;
        min = min.min(value);
        max = max.max(value);
    }
    // A boundary can start a step which hides the preceding segment's limit.
    if let Some(remap) = instance.get("timeRemap") {
        for pair in remap["keyframes"].as_array().unwrap().windows(2) {
            let (a, b) = (number(&pair[0]["time"])?, number(&pair[1]["time"])?);
            if b <= range.start || a >= range.end {
                continue;
            }
            for time in points
                .iter()
                .copied()
                .filter(|time| *time >= a && *time <= b)
            {
                for side in [-1, 1] {
                    let value = crate::time_curve::sample(
                        &pair[0],
                        &pair[1],
                        (time - a) / (b - a).max(f64::EPSILON),
                        side,
                    )?;
                    min = min.min(value);
                    max = max.max(value);
                }
            }
        }
    }
    Ok(Interval {
        start: min,
        end: max,
    })
}

#[derive(Clone, Copy, Debug)]
pub struct Projection {
    pub start: f64,
    pub end: f64,
    pub start_open: bool,
    pub end_open: bool,
}
impl Projection {
    fn closed(start: f64, end: f64) -> Self {
        Self {
            start,
            end,
            start_open: false,
            end_open: false,
        }
    }
    fn contains(self, value: f64) -> bool {
        (value > self.start || value == self.start && !self.start_open)
            && (value < self.end || value == self.end && !self.end_open)
    }
    fn intersect(self, other: Self) -> Option<Self> {
        let start = self.start.max(other.start);
        let end = self.end.min(other.end);
        let start_open =
            (start == self.start && self.start_open) || (start == other.start && other.start_open);
        let end_open = (end == self.end && self.end_open) || (end == other.end && other.end_open);
        if start > end || start == end && (start_open || end_open) {
            None
        } else {
            Some(Self {
                start,
                end,
                start_open,
                end_open,
            })
        }
    }
}
fn merge(mut ranges: Vec<Projection>) -> Vec<Projection> {
    ranges.sort_by(|a, b| a.start.total_cmp(&b.start));
    let mut result: Vec<Projection> = Vec::new();
    for range in ranges {
        if let Some(last) = result.last_mut() {
            if range.start < last.end
                || range.start == last.end && (!range.start_open || !last.end_open)
            {
                if range.start == last.start {
                    last.start_open &= range.start_open;
                }
                if range.end > last.end {
                    last.end = range.end;
                    last.end_open = range.end_open;
                } else if range.end == last.end {
                    last.end_open &= range.end_open;
                }
                continue;
            }
        }
        result.push(range);
    }
    result
}
/// Evaluate the one-sided limit of the segment containing `middle`.
fn segment_value(instance: &Value, middle: f64, time: f64) -> Result<f64> {
    let keys = instance["timeRemap"]["keyframes"]
        .as_array()
        .context("Invalid time curve")?;
    if let Some(pair) = keys.windows(2).find(|pair| {
        middle >= pair[0]["time"].as_f64().unwrap() && middle < pair[1]["time"].as_f64().unwrap()
    }) {
        let amount = (time - number(&pair[0]["time"])?)
            / (number(&pair[1]["time"])? - number(&pair[0]["time"])?).max(f64::EPSILON);
        crate::time_curve::sample(
            &pair[0],
            &pair[1],
            amount,
            if time < middle { 1 } else { -1 },
        )
    } else {
        evaluate(instance, middle)
    }
}
fn inverse(instance: &Value, target: Projection, domain: Projection) -> Result<Vec<Projection>> {
    if instance.get("timeRemap").is_none() {
        return Ok(domain.intersect(target).into_iter().collect());
    }
    let points = knots(instance, domain.start, domain.end)?;
    let mut result = Vec::new();
    for &point in &points {
        if domain.contains(point) && target.contains(evaluate(instance, point)?) {
            result.push(Projection::closed(point, point));
        }
    }
    for pair in points.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        if b <= a {
            continue;
        }
        let middle = (a + b) / 2.0;
        let (va, vb) = (
            segment_value(instance, middle, a)?,
            segment_value(instance, middle, b)?,
        );
        if va == vb {
            if target.contains(va) {
                if let Some(range) = (Projection {
                    start: a,
                    end: b,
                    start_open: true,
                    end_open: true,
                })
                .intersect(domain)
                {
                    result.push(range);
                }
            }
            continue;
        }
        let values = Projection {
            start: va.min(vb),
            end: va.max(vb),
            start_open: true,
            end_open: true,
        };
        let Some(overlap) = values.intersect(target) else {
            continue;
        };
        let solve = |wanted: f64| -> Result<f64> {
            if wanted == va {
                return Ok(a);
            }
            if wanted == vb {
                return Ok(b);
            }
            let (mut left, mut right) = (a, b);
            for _ in 0..55 {
                let at = (left + right) / 2.0;
                let value = segment_value(instance, middle, at)?;
                if (value < wanted) == (vb > va) {
                    left = at;
                } else {
                    right = at;
                }
            }
            let mut best = left;
            let mut error = (segment_value(instance, middle, left)? - wanted).abs();
            for candidate in [right, (left + right) / 2.0] {
                let residual = (segment_value(instance, middle, candidate)? - wanted).abs();
                if residual < error {
                    best = candidate;
                    error = residual;
                }
            }
            Ok(best)
        };
        let (x, y) = (solve(overlap.start)?, solve(overlap.end)?);
        let range = if vb > va {
            Projection {
                start: x,
                end: y,
                start_open: overlap.start_open,
                end_open: overlap.end_open,
            }
        } else {
            Projection {
                start: y,
                end: x,
                start_open: overlap.end_open,
                end_open: overlap.start_open,
            }
        };
        if let Some(range) = range.intersect(domain) {
            result.push(range);
        }
    }
    Ok(merge(result))
}

type ProjectionKey = (u64, u64, bool, bool);
fn projection_key(range: Projection) -> ProjectionKey {
    (range.start.to_bits(), range.end.to_bits(), range.start_open, range.end_open)
}
/// A listing/batch owns this cache for one immutable document. Reuse common
/// ancestor calculations, including open boundaries, without retaining edits.
#[derive(Default)]
pub(crate) struct ProjectionCache {
    bounds: HashMap<(*const Value, u64, u64), Interval>,
    inverses: HashMap<(*const Value, ProjectionKey, ProjectionKey), Vec<Projection>>,
}
impl ProjectionCache {
    fn bounds(&mut self, instance: &Value, domain: Interval) -> Result<Interval> {
        let key = (instance as *const Value, domain.start.to_bits(), domain.end.to_bits());
        if let Some(result) = self.bounds.get(&key) { return Ok(*result); }
        let result = bounds(instance, domain)?;
        self.bounds.insert(key, result);
        Ok(result)
    }
    fn inverse(&mut self, instance: &Value, target: Projection, domain: Projection) -> Result<Vec<Projection>> {
        if instance.get("timeRemap").is_none() { return inverse(instance, target, domain); }
        let key = (instance as *const Value, projection_key(target), projection_key(domain));
        if let Some(result) = self.inverses.get(&key) { return Ok(result.clone()); }
        let result = inverse(instance, target, domain)?;
        self.inverses.insert(key, result.clone());
        Ok(result)
    }
}

fn path<'a>(document: &'a Value, schema: &Value, id: &str) -> Result<Vec<&'a Value>> {
    if document["cameraInstanceId"] == id {
        return Ok(vec![&document["instances"][id]]);
    }
    let owners = projection_owners(document, schema)?;
    path_with_owners(document, id, &owners)
}
pub(crate) fn projection_owners<'a>(document: &'a Value, schema: &Value) -> Result<std::collections::HashMap<String, &'a str>> {
    let mut owners = std::collections::HashMap::new();
    for parent in object(&document["instances"])?.keys() {
        for child in crate::commands::children(document, schema, parent)? {
            owners.insert(child, parent.as_str());
        }
    }
    Ok(owners)
}
pub(crate) fn path_with_owners<'a>(document: &'a Value, id: &str, owners: &std::collections::HashMap<String, &'a str>) -> Result<Vec<&'a Value>> {
    if document["cameraInstanceId"] == id {
        return Ok(vec![&document["instances"][id]]);
    }
    let root = string(&document["rootInstanceId"])?;
    let mut current = id;
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    loop {
        if !seen.insert(current) {
            bail!("Instance ownership cycle");
        }
        result.push(
            document["instances"]
                .get(current)
                .context("Unknown instance")?,
        );
        if current == root {
            break;
        }
        current = owners
            .get(current)
            .copied()
            .context("Unknown instance owner")?;
    }
    result.reverse();
    Ok(result)
}

/// All project intervals corresponding to a content interval. Point intervals
/// return every occurrence, and held content returns a duration, not one guess.
pub fn project_intervals(
    document: &Value,
    schema: &Value,
    id: &str,
    target: Interval,
    input_space: bool,
) -> Result<Vec<Projection>> {
    project_intervals_window(document, schema, id, target, input_space, true)
}
pub fn project_intervals_window(
    document: &Value,
    schema: &Value,
    id: &str,
    target: Interval,
    input_space: bool,
    clip: bool,
) -> Result<Vec<Projection>> {
    project_projection(
        document,
        schema,
        id,
        Projection::closed(target.start, target.end),
        input_space,
        clip,
    )
}
/// A single request owns this index; nothing is retained between kernel calls.
pub fn project_intervals_batch(document: &Value, schema: &Value, requests: &Value) -> Result<Value> {
    let requests = requests.as_array().context("Expected projection requests")?;
    if requests.is_empty() {
        return Ok(json!([]));
    }
    let owners = projection_owners(document, schema)?;
    let mut cache = ProjectionCache::default();
    requests.iter().map(|request| {
        let id = string(&request["instanceId"])?;
        let target = Projection::closed(number(&request["start"])?, number(&request["end"])?);
        let chain = path_with_owners(document, id, &owners)?;
        Ok(intervals_json(project_projection_from_path(document, &chain, target,
            request["inputSpace"].as_bool().unwrap_or(false), !request["includeInactive"].as_bool().unwrap_or(false), &mut cache)?))
    }).collect::<Result<Vec<_>>>().map(Value::Array)
}
/// Keep half-open source loop boundaries through every inverse mapping.
pub fn project_projection(
    document: &Value,
    schema: &Value,
    id: &str,
    target: Projection,
    input_space: bool,
    clip: bool,
) -> Result<Vec<Projection>> {
    let chain = path(document, schema, id)?;
    project_projection_from_path(document, &chain, target, input_space, clip, &mut ProjectionCache::default())
}
pub(crate) fn project_projection_from_path(
    document: &Value,
    chain: &[&Value],
    target: Projection,
    input_space: bool,
    clip: bool,
    cache: &mut ProjectionCache,
) -> Result<Vec<Projection>> {
    let mut domains = Vec::new();
    let mut parent = Interval {
        start: 0.0,
        end: number(&document["settings"]["duration"])?,
    };
    for (index, instance) in chain.iter().enumerate() {
        let start = number(&instance["timing"]["start"])?;
        let offset = instance["timing"]
            .get("offset")
            .map(number)
            .transpose()?
            .unwrap_or(0.0);
        let end = instance["timing"]
            .get("duration")
            .map(number)
            .transpose()?
            .map(|d| start + d)
            .unwrap_or(parent.end);
        let domain = if clip && instance["linkedVideo"] != true {
            Interval {
                start: parent.start.max(start) - start + offset,
                end: parent.end.min(end) - start + offset,
            }
        } else {
            Interval {
                start: parent.start - start + offset,
                end: parent.end - start + offset,
            }
        };
        if domain.end < domain.start {
            return Ok(vec![]);
        }
        let end_open = clip
            && instance["linkedVideo"] != true
            && instance["timing"].get("duration").is_some()
            && end <= parent.end;
        if domain.start == domain.end && end_open {
            return Ok(vec![]);
        }
        domains.push((
            Projection {
                start: domain.start,
                end: domain.end,
                start_open: false,
                end_open,
            },
            start - offset,
        ));
        parent = if input_space && index + 1 == chain.len() {
            domain
        } else {
            cache.bounds(instance, domain)?
        };
    }
    let mut ranges = vec![target];
    for index in (0..chain.len()).rev() {
        let (domain, shift) = domains[index];
        let mut next = Vec::new();
        for range in ranges {
            let source = if input_space && index + 1 == chain.len() {
                range.intersect(domain).into_iter().collect()
            } else {
                cache.inverse(chain[index], range, domain)?
            };
            next.extend(source.into_iter().map(|r| Projection {
                start: r.start + shift,
                end: r.end + shift,
                ..r
            }));
        }
        ranges = merge(next);
    }
    Ok(ranges)
}

pub fn intervals_json(ranges: Vec<Projection>) -> Value {
    json!(ranges.into_iter().map(|r|json!({"start":r.start,"end":r.end,"startInclusive":!r.start_open,"endInclusive":!r.end_open})).collect::<Vec<_>>())
}

pub fn input_domain(document: &Value, schema: &Value, id: &str) -> Result<Option<Interval>> {
    let chain = path(document, schema, id)?;
    let mut parent = Interval {
        start: 0.0,
        end: number(&document["settings"]["duration"])?,
    };
    for (index, instance) in chain.iter().enumerate() {
        let start = number(&instance["timing"]["start"])?;
        let offset = instance["timing"]
            .get("offset")
            .map(number)
            .transpose()?
            .unwrap_or(0.0);
        let end = instance["timing"]
            .get("duration")
            .map(number)
            .transpose()?
            .map(|d| start + d)
            .unwrap_or(parent.end);
        let domain = if instance["linkedVideo"] == true {
            Interval {
                start: parent.start - start + offset,
                end: parent.end - start + offset,
            }
        } else {
            Interval {
                start: parent.start.max(start) - start + offset,
                end: parent.end.min(end) - start + offset,
            }
        };
        if domain.end < domain.start
            || domain.end == domain.start
                && instance["timing"].get("duration").is_some()
                && end <= parent.end
        {
            return Ok(None);
        }
        if index + 1 == chain.len() {
            return Ok(Some(domain));
        }
        parent = bounds(instance, domain)?;
    }
    Ok(None)
}

/// The clock before this instance's remap, including every ancestor map.
pub fn input_time(document: &Value, schema: &Value, id: &str, project: f64) -> Result<f64> {
    let chain = path(document, schema, id)?;
    let mut time = project;
    for (index, instance) in chain.iter().enumerate() {
        time = time - number(&instance["timing"]["start"])?
            + instance["timing"]
                .get("offset")
                .map(number)
                .transpose()?
                .unwrap_or(0.0);
        if index + 1 < chain.len() {
            time = evaluate(instance, time)?;
        }
    }
    Ok(time)
}
pub fn mapped_path(document: &Value, schema: &Value, id: &str, input_space: bool) -> Result<bool> {
    let chain = path(document, schema, id)?;
    Ok(chain.iter().enumerate().any(|(index, instance)| {
        (!input_space || index + 1 < chain.len()) && instance.get("timeRemap").is_some()
    }))
}
pub fn request_time(
    document: &Value,
    schema: &Value,
    id: &str,
    time: f64,
    input_space: bool,
    request: &Value,
) -> Result<f64> {
    match request["timeSpace"].as_str().unwrap_or("project") {
        "local" => Ok(time),
        "project" => {
            if input_space {
                input_time(document, schema, id, time)
            } else {
                animation::local_time(document, schema, id, time)
            }
        }
        _ => bail!("timeSpace must be project or local"),
    }
}
/// Native channels never reserve or shadow an authored parameter name.
pub fn edit_key(
    document: &mut Value,
    schema: &Value,
    request: &Value,
    operation: &str,
) -> Result<()> {
    let id = crate::string_field(request, "instanceId")?;
    crate::retime::require_timing_editable(document, schema, id)?;
    if request.get("parameter").is_some() || request.get("effectId").is_some() {
        bail!("A time-remap channel has no parameter or effect identity");
    }
    let original = document["instances"]
        .get(id)
        .context("Unknown instance for time-remap keyframe")?;
    let time = request
        .get("time")
        .map(number)
        .transpose()?
        .map(|time| request_time(document, schema, id, time, true, request))
        .transpose()?;
    let value = request.get("value").map(number).transpose()?;
    let mut remap = if let Some(remap) = original.get("timeRemap") {
        remap.clone()
    } else {
        let domain = input_domain(document, schema, id)?.unwrap_or(Interval {
            start: original["timing"]["offset"].as_f64().unwrap_or(0.0),
            end: original["timing"]["offset"].as_f64().unwrap_or(0.0)
                + original["timing"]["duration"]
                    .as_f64()
                    .unwrap_or(number(&document["settings"]["duration"])?),
        });
        let mut keys =
            vec![json!({"id":uuid(),"time":domain.start,"value":domain.start,"easing":"linear"})];
        if domain.end > domain.start {
            keys.push(json!({"id":uuid(),"time":domain.end,"value":domain.end,"easing":"linear"}));
        }
        json!({"keyframes":keys})
    };
    let keys = remap["keyframes"]
        .as_array_mut()
        .context("Invalid remap track")?;
    if operation == "keyframe/set" {
        let time = time.context("Specify a keyframe time")?;
        let index = crate::retime::insert(keys, time)?;
        if let Some(value) = value.or_else(|| original.get("timeRemap").is_none().then_some(time)) {
            crate::time_curve::clear_at(keys, index, true);
            keys[index]["value"] = json!(value);
        }
    } else {
        let key_id = crate::string_field(request, "keyframeId")?;
        let index = keys
            .iter()
            .position(|key| key["id"] == key_id)
            .context("Unknown time-remap keyframe")?;
        if operation == "keyframe/remove" {
            if index > 0 {
                keys[index - 1]
                    .as_object_mut()
                    .unwrap()
                    .shift_remove("curveSlice");
            }
            keys.remove(index);
        } else if operation == "keyframe/edit" {
            if let Some(time) = time {
                keys[index]["time"] = json!(time);
            }
            if let Some(value) = value {
                crate::time_curve::clear_at(keys, index, true);
                keys[index]["value"] = json!(value);
            }
            if let Some(easing) = request.get("easing") {
                crate::time_curve::clear_at(keys, index, false);
                keys[index]["easing"] = easing.clone();
            }
        } else {
            bail!("Unsupported time-remap keyframe operation");
        }
    }
    keys.sort_by(|a, b| {
        a["time"]
            .as_f64()
            .unwrap()
            .total_cmp(&b["time"].as_f64().unwrap())
    });
    if keys.is_empty() {
        document["instances"][id]
            .as_object_mut()
            .context("Unknown instance")?
            .shift_remove("timeRemap");
    } else {
        validate(&remap)?;
        document["instances"][id]["timeRemap"] = remap;
        upgrade_version(document);
    }
    Ok(())
}

/// A derived child parameter cannot represent two different owner values at
/// one content time. Check the actual curve segments, not the sampling grid.
pub fn injective(instance: &Value, range: Interval) -> Result<bool> {
    if instance.get("timeRemap").is_none() {
        return Ok(true);
    }
    let points = knots(instance, range.start, range.end)?;
    let mut direction = 0.0_f64;
    let mut previous = None;
    for pair in points.windows(2) {
        let middle = (pair[0] + pair[1]) / 2.0;
        let a = segment_value(instance, middle, pair[0])?;
        let b = segment_value(instance, middle, pair[1])?;
        if a == b {
            return Ok(false);
        }
        let sign = (b - a).signum();
        if direction != 0.0 && direction != sign {
            return Ok(false);
        }
        direction = sign;
        if previous.is_some_and(|v: f64| (a - v) * direction < 0.0) {
            return Ok(false);
        }
        previous = Some(b);
    }
    Ok(true)
}

/// Project instants at every ancestor curve knot/extremum and active boundary.
/// Between these points the composed content clock is monotone.
pub fn project_breaks(document: &Value, schema: &Value, id: &str) -> Result<Vec<f64>> {
    let owners = crate::commands::owners(document, schema)?;
    let mut ids = vec![id.to_owned()];
    if document["cameraInstanceId"] != id {
        while let Some(parent) = owners.get(ids.last().unwrap()) {
            ids.push(parent.clone());
        }
    }
    ids.reverse();
    let duration = number(&document["settings"]["duration"])?;
    let mut result = vec![0.0, duration];
    let mut parent = Interval {
        start: 0.0,
        end: duration,
    };
    for id in ids {
        let instance = &document["instances"][&id];
        let shift = number(&instance["timing"]["start"])?
            - instance["timing"]
                .get("offset")
                .map(number)
                .transpose()?
                .unwrap_or(0.0);
        let domain = Interval {
            start: parent.start - shift,
            end: parent.end - shift,
        };
        for point in knots(instance, domain.start, domain.end)? {
            for hit in project_intervals_window(
                document,
                schema,
                &id,
                Interval {
                    start: point,
                    end: point,
                },
                true,
                false,
            )? {
                result.extend([hit.start, hit.end]);
            }
        }
        parent = bounds(instance, domain)?;
    }
    for range in project_intervals(
        document,
        schema,
        id,
        Interval {
            start: -f64::MAX,
            end: f64::MAX,
        },
        true,
    )? {
        result.extend([range.start, range.end]);
    }
    result.sort_by(f64::total_cmp);
    result.dedup();
    Ok(result)
}

pub fn input_domain_between(
    document: &Value,
    schema: &Value,
    id: &str,
    start: f64,
    end: f64,
) -> Result<Interval> {
    let mut points = vec![start, end];
    for point in project_breaks(document, schema, id)? {
        if point > start && point < end {
            points.extend([point.next_down(), point, point.next_up()]);
        }
    }
    // Include the one-sided limits at a request boundary as well.
    if start < end {
        points.extend([start.next_up(), end.next_down()]);
    }
    let mut range = Interval {
        start: f64::INFINITY,
        end: f64::NEG_INFINITY,
    };
    for point in points {
        let time = input_time(document, schema, id, point)?;
        range.start = range.start.min(time);
        range.end = range.end.max(time);
    }
    Ok(range)
}

pub fn content_bounds(instance: &Value, range: Interval) -> Result<Interval> {
    bounds(instance, range)
}

/// Stretch a containing window and its input clock together, leaving content
/// keys and child clocks untouched. Fades stay explicit clip-edge seconds.
pub fn stretch(document: &mut Value, schema: &Value, request: &Value) -> Result<()> {
    let id = crate::string_field(request, "instanceId")?;
    crate::retime::require_timing_editable(document, schema, id)?;
    let instance = document["instances"]
        .get(id)
        .context("Unknown instance")?
        .clone();
    let factor = crate::number_field(request, "factor")?;
    if factor <= 0.0 {
        bail!("Time stretch factor must be positive");
    }
    let offset = instance["timing"]
        .get("offset")
        .map(number)
        .transpose()?
        .unwrap_or(0.0);
    let root = document["rootInstanceId"] == id;
    let span = if let Some(duration) = instance["timing"].get("duration") {
        number(duration)?
    } else {
        input_domain(document, schema, id)?
            .context("Set an explicit duration before stretching an inactive clip")?
            .end
            - offset
    };
    if span <= 0.0 || !(span * factor).is_finite() {
        bail!("Time stretch requires a finite positive duration");
    }
    let mut remap = if let Some(remap) = instance.get("timeRemap") {
        remap.clone()
    } else {
        let context = input_domain_between(
            document,
            schema,
            id,
            0.0,
            number(&document["settings"]["duration"])?,
        )?;
        let start = offset.min(context.start);
        let end = (offset + span).max(context.end);
        json!({"keyframes":[{"id":uuid(),"time":start,"value":start,"easing":"linear"},{"id":uuid(),"time":end,"value":end,"easing":"linear"}]})
    };
    for key in remap["keyframes"]
        .as_array_mut()
        .context("Invalid time curve")?
    {
        key["time"] = json!(offset + (number(&key["time"])? - offset) * factor);
    }
    validate(&remap)?;
    if root {
        let duration = number(&document["settings"]["duration"])? * factor;
        crate::commands::edit_settings(document, &json!({"duration":duration}))?;
        // Root placement lives in project seconds, so it follows the same
        // dilation as the project window. Its content offset stays unchanged.
        document["instances"][id]["timing"]["start"] =
            json!(number(&instance["timing"]["start"])? * factor);
        if let Some(duration) = instance["timing"].get("duration") {
            document["instances"][id]["timing"]["duration"] = json!(number(duration)? * factor);
        }
    } else {
        let mut timing = instance["timing"].clone();
        timing["duration"] = json!(span * factor);
        crate::commands::edit_timing(document, schema, &json!({"instanceId":id,"timing":timing}))?;
    }
    edit(document, schema, &json!({"instanceId":id,"remap":remap}))
}

/// Move one clip's window to an explicit time; content keys and remap stay intact.
/// Project placement tests actual projected edges, including reversed parents.
pub fn place_clip(document: &Value, schema: &Value, request: &Value) -> Result<Value> {
    let id = crate::string_field(request, "instanceId")?;
    let instance = document["instances"].get(id).context("Unknown instance")?;
    if instance["linkedVideo"] == true {
        bail!("Move the linked video's timing, or unlink its sound first");
    }
    let owners = crate::commands::owners(document, schema)?;
    let parent = owners
        .get(id)
        .context("The root has no containing clip clock")?;
    let target = crate::number_field(request, "time")?;
    let edge = crate::string_field(request, "edge")?;
    if !matches!(edge, "start" | "end") {
        bail!("Clip edge must be start or end");
    }
    let space = crate::string_field(request, "timeSpace")?;
    if !matches!(space, "project" | "parent") {
        bail!("Clip timeSpace must be project or parent");
    }
    let duration = instance["timing"].get("duration").map(number).transpose()?;
    let mut timing = instance["timing"].clone();
    if space == "parent" {
        timing["start"] = json!(
            target
                - if edge == "end" {
                    duration.context(
                        "Set an explicit clip duration before positioning its end in parent time",
                    )?
                } else {
                    0.0
                }
        );
        return Ok(timing);
    }
    let parent_time = animation::local_time(document, schema, parent, target)?;
    for start in std::iter::once(parent_time).chain(duration.map(|length| parent_time - length)) {
        timing["start"] = json!(start);
        let mut candidate = document.clone();
        candidate["instances"][id]["timing"] = timing.clone();
        let ranges = project_intervals(
            &candidate,
            schema,
            id,
            Interval {
                start: -f64::MAX,
                end: f64::MAX,
            },
            true,
        )?;
        if ranges.iter().any(|range| {
            ((if edge == "end" {
                range.end
            } else {
                range.start
            }) - target)
                .abs()
                < 1e-8
        }) {
            return Ok(timing);
        }
    }
    bail!("The parent clock cannot place this clip edge at the requested project time; set an explicit duration, edit the parent time curve or use parent time")
}
