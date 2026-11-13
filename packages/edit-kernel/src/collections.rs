use super::{animation, commands, migration, number, object, string, uuid};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

fn timings(document: &Value, schema: &Value) -> Result<HashMap<String, Value>> {
    let mut targets = HashMap::new();
    for instance in object(&document["instances"])?.values() {
        for (name, field) in
            object(&schema["components"][string(&instance["componentId"])?]["parameters"])?
        {
            if field["editableTiming"] == false {
                continue;
            }
            let value = &instance["values"][name];
            let timing = field.get("timing").cloned().unwrap_or(json!({"start":0}));
            if field["kind"] == "component" {
                targets.insert(string(&value["$instance"])?.to_owned(), timing);
            } else if field["kind"] == "component-list" {
                for reference in value.as_array().unwrap() {
                    targets.insert(string(&reference["$instance"])?.to_owned(), timing.clone());
                }
            }
        }
    }
    for instance in object(&document["instances"])?.values(){for reference in crate::attached::references(instance){targets.insert(string(&reference["$instance"])?.to_owned(),json!({"start":0}));}}
    Ok(targets)
}
pub fn stagger(document: &mut Value, schema: &Value, request: &Value) -> Result<()> {
    let ids = request["instanceIds"]
        .as_array()
        .filter(|ids| !ids.is_empty())
        .context("Stagger requires unique ordered instance IDs")?;
    let mut seen = HashSet::new();
    let (start, step) = (number(&request["start"])?, number(&request["step"])?);
    let editable = timings(document, schema)?;
    for (index, id) in ids.iter().enumerate() {
        let id = string(id)?;
        if !seen.insert(id) {
            bail!("Stagger requires unique ordered instance IDs");
        }
        if !editable.contains_key(id) {
            bail!("Instance timing is not editable in this contract: {id}");
        }
        document["instances"][id]["timing"]["start"] = json!(start + index as f64 * step);
    }
    Ok(())
}
fn targets<'a>(request: &'a Value, name: &str) -> Result<&'a [Value]> {
    match request.get(name).filter(|value| !value.is_null()) {
        Some(value) => value
            .as_array()
            .map(Vec::as_slice)
            .context("Reset targets must be arrays"),
        None => Ok(&[]),
    }
}
pub fn reset(document: &mut Value, schema: &Value, request: &Value) -> Result<()> {
    let parameters = targets(request, "parameters")?;
    let settings = targets(request, "settings")?;
    let timing_targets = targets(request, "timings")?;
    if parameters.len() + settings.len() + timing_targets.len() == 0 {
        bail!("Reset requires explicit parameter, setting or timing targets");
    }
    for (kind, items) in [
        ("parameters", parameters),
        ("settings", settings),
        ("timings", timing_targets),
    ] {
        let mut seen = HashSet::new();
        for item in items {
            let key = if kind == "parameters" {
                json!([item["instanceId"], item["parameter"]]).to_string()
            } else {
                item.to_string()
            };
            if !seen.insert(key) {
                bail!("Duplicate reset target");
            }
        }
    }
    let mut removed = HashSet::new();
    for target in parameters {
        let (id, name) = (
            string(&target["instanceId"])?,
            string(&target["parameter"])?,
        );
        let field = commands::field(document, schema, id, name)?;
        let value = &document["instances"][id]["values"][name];
        let mut pending = Vec::new();
        if field["kind"] == "component" {
            pending.push(string(&value["$instance"])?.to_owned());
        }
        if field["kind"] == "component-list" {
            for child in value.as_array().unwrap() {
                pending.push(string(&child["$instance"])?.to_owned());
            }
        }
        while let Some(id) = pending.pop() {
            if removed.insert(id.clone()) {
                pending.extend(commands::children(document, schema, &id)?);
            }
        }
    }
    if parameters.iter().any(|target| {
        target["instanceId"]
            .as_str()
            .is_some_and(|id| removed.contains(id))
    }) || timing_targets
        .iter()
        .any(|id| id.as_str().is_some_and(|id| removed.contains(id)))
    {
        bail!("Reset targets overlap a replaced component subtree");
    }
    let editable = timings(document, schema)?;
    for setting in settings {
        let name = string(setting)?;
        if !["width", "height", "fps", "duration"].contains(&name) {
            bail!("Unknown reset setting");
        }
        document["settings"][name] = schema["settings"][name].clone();
    }
    for id in &removed {
        document["instances"]
            .as_object_mut()
            .unwrap()
            .shift_remove(id);
    }
    if let Some(order) = document.get_mut("layerOrder").and_then(Value::as_array_mut) {
        order.retain(|id| !id.as_str().is_some_and(|id| removed.contains(id)));
    }
    for target in parameters {
        let (id, name) = (
            string(&target["instanceId"])?,
            string(&target["parameter"])?,
        );
        let field = commands::field(document, schema, id, name)?.clone();
        document["instances"][id]["tracks"]
            .as_object_mut()
            .unwrap()
            .shift_remove(name);
        migration::initialize_field(document, schema, id, name)?;
        if matches!(field["kind"].as_str(), Some("table" | "effects")) {
            for row in document["instances"][id]["values"][name]
                .as_array_mut()
                .unwrap()
            {
                row["id"] = uuid();
            }
        }
    }
    for target in timing_targets {
        let id = string(target)?;
        document["instances"][id]["timing"] = editable
            .get(id)
            .with_context(|| format!("Instance timing is not editable in this contract: {id}"))?
            .clone();
        document["instances"][id].as_object_mut().unwrap().shift_remove("fadeWindow");
    }
    Ok(())
}

pub fn sequence(document: &mut Value, schema: &Value, request: &Value) -> Result<()> {
    let timing = &request["timing"];
    let duration = number(&timing["duration"])?;
    let stagger = timing
        .get("stagger")
        .filter(|value| !value.is_null())
        .map(number)
        .transpose()?
        .unwrap_or(0.0);
    let easing = timing
        .get("easing")
        .filter(|value| !value.is_null())
        .cloned()
        .unwrap_or(json!("linear"));
    if duration <= 0.0 || stagger < 0.0 || !animation::is_easing(&easing) {
        bail!("Invalid sequence timing");
    }
    let (start, end) = (number(&request["start"])?, number(&request["end"])?);
    let rate = request
        .get("sampleRate")
        .filter(|value| !value.is_null())
        .map(number)
        .transpose()?
        .unwrap_or(60.0);
    if start < 0.0
        || end <= start
        || end > number(&document["settings"]["duration"])?
        || rate <= 0.0
    {
        bail!("Invalid sequence sampling range or rate");
    }
    let id = string(&request["instanceId"])?;
    let list_name = string(&request["parameter"])?;
    let progress = string(&request["progress"])?;
    let item_progress = string(&request["itemProgress"])?;
    let list = commands::field(document, schema, id, list_name)?;
    if list["kind"] != "component-list"
        || commands::field(document, schema, id, progress)?["kind"] != "number"
    {
        bail!("Sequence generation requires a component list and numeric owner progress");
    }
    let item_field =
        &schema["components"][string(&list["componentId"])?]["parameters"][item_progress];
    if item_field["kind"] != "number" || item_field["animatable"] != true {
        bail!("Sequence item progress must be an animatable number");
    }
    let references = document["instances"][id]["values"][list_name]
        .as_array()
        .unwrap();
    let count = references.len();
    let spacing = timing
        .get("spacing")
        .and_then(Value::as_str)
        .unwrap_or("fixed");
    if !["fixed", "fit"].contains(&spacing) {
        bail!("Invalid sequence spacing");
    }
    let spread = stagger * count.saturating_sub(1) as f64;
    let total = if spacing == "fit" {
        duration
    } else {
        duration + spread
    };
    let item_duration = if spacing == "fit" {
        duration - spread
    } else {
        duration
    };
    if !total.is_finite() || item_duration <= 0.0 {
        bail!("Sequence fit spacing leaves no item duration; reduce stagger or increase duration");
    }
    let mode_parameter = request
        .get("modeParameter")
        .map(string)
        .transpose()?
        .map(str::to_owned);
    if let Some(mode) = &mode_parameter {
        let field = &schema["components"][string(&list["componentId"])?]["parameters"][mode];
        if field["kind"] != "select"
            || !field["options"]
                .as_array()
                .is_some_and(|options| options.iter().any(|option| option["value"] == "override"))
        {
            bail!("Sequence mode parameter must accept override");
        }
    }
    let pending = references
        .iter()
        .enumerate()
        .filter_map(|(index, reference)| {
            let id = reference["$instance"].as_str().unwrap();
            document["instances"][id]["tracks"]
                .get(item_progress)
                .is_none()
                .then(|| (index, id.to_owned()))
        })
        .collect::<Vec<_>>();
    let steps = ((end - start) * rate).ceil();
    if !steps.is_finite()
        || steps > 9_007_199_254_740_991.0
        || (steps + 2.0) * pending.len() as f64 > 100000.0
    {
        bail!("Sequence generation exceeds 100000 candidate keys; reduce range or sample rate");
    }
    let mut times = vec![start, end];
    if !pending.is_empty() {
        for index in 1..steps as usize {
            times.push(start + index as f64 / rate);
        }
    }
    for frame in document["instances"][id]["tracks"][progress]["keyframes"]
        .as_array()
        .into_iter()
        .flatten()
    {
        let local=number(&frame["time"])?;
        for range in crate::time_remap::project_intervals(document,schema,id,crate::time_remap::Interval{start:local,end:local},false)?{for time in [range.start,range.end]{if time>start&&time<end{times.push(time);}}}
    }
    times.sort_by(f64::total_cmp);
    times.dedup();
    if times.len() * pending.len() > 100000 {
        bail!("Sequence generation exceeds 100000 candidate keys");
    }
    let samples = times
        .into_iter()
        .map(|time| {
            Ok((
                time,
                number(&commands::sample(document, schema, id, progress, time)?)?,
            ))
        })
        .collect::<Result<Vec<_>>>()?;
    for (index, id) in pending {
        {let range=crate::time_remap::input_domain_between(document,schema,&id,start,end)?;
            if !crate::time_remap::injective(&document["instances"][&id],range)?{bail!("Sequence cannot represent a folded or frozen child time map; reset that child's remap or edit its source keys explicitly");}
        }
        if let Some(mode) = &mode_parameter {
            document["instances"][&id]["values"][mode] = json!("override");
        }
        let scale = number(&document["instances"][&id]["values"][item_progress])?;
        let mut keys = samples
            .iter()
            .map(|(time, progress)| {
                let local = (progress * total - stagger * index as f64) / item_duration;
                let progress = if local < 0.0 {
                    0.0
                } else if local >= 1.0 {
                    1.0
                } else {
                    animation::easing(&easing, local)?
                };
                let value = (progress * scale).clamp(0.0, 1.0);
                Ok(json!({"id":uuid(),"time":animation::local_time(document,schema,&id,*time)?,"value":value,"easing":"linear"}))
            })
            .collect::<Result<Vec<_>>>()?;
        keys.sort_by(|a,b|a["time"].as_f64().unwrap().total_cmp(&b["time"].as_f64().unwrap()));
        for pair in keys.windows(2){if pair[0]["time"]==pair[1]["time"]&&pair[0]["value"]!=pair[1]["value"]{bail!("Sequence has different values at the same child content time; reset its time remap or sample a single occurrence");}}
        keys.dedup_by(|a,b|a["time"]==b["time"]);
        document["instances"][&id]["tracks"][item_progress] = json!({"keyframes":keys});
    }
    Ok(())
}
