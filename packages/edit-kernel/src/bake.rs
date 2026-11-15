use super::{animation, document, number, string, uuid, values};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::collections::HashSet;

pub fn plan(document: &Value, schema: &Value, request: &Value) -> Result<Vec<f64>> {
    document::validate(document, schema)?;
    if request["expectedRevision"] != document["revision"] {
        bail!("Document changed; inspect before baking");
    }
    let targets = request["targets"]
        .as_array()
        .filter(|targets| !targets.is_empty() && targets.len() <= 128)
        .context("Invalid bake targets or sampling range")?;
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
        bail!("Invalid bake targets or sampling range");
    }
    let mut identities = HashSet::new();
    for target in targets {
        let instance = &document["instances"][string(&target["instanceId"])?];
        let component = string(&instance["componentId"])?;
        let output = &schema["components"][component]["outputs"][string(&target["output"])?];
        if !document::computed(instance, schema, string(&output["parameter"])?)
            || !identities.insert(json!([target["instanceId"], target["output"]]).to_string())
        {
            bail!("Bake requires unique active named outputs; reset independent outputs before rebaking");
        }
    }
    let steps = ((end - start) * rate).ceil();
    if !steps.is_finite()
        || steps > 9_007_199_254_740_991.0
        || (steps + 1.0) * targets.len() as f64 > 100000.0
    {
        bail!("Bake exceeds 100000 candidate keys; reduce range or sample rate");
    }
    let mut times = vec![start];
    for index in 1..steps as usize {
        times.push(start + index as f64 / rate);
    }
    times.push(end);
    if times.iter().any(|time| !time.is_finite()) || times.windows(2).any(|pair| pair[1] <= pair[0])
    {
        bail!("Bake sampling exceeds time precision");
    }
    Ok(times)
}
pub fn apply(document: &Value, schema: &Value, request: &Value, samples: &Value) -> Result<Value> {
    let times = plan(document, schema, request)?;
    let targets = request["targets"].as_array().unwrap();
    let samples = samples
        .as_array()
        .filter(|samples| samples.len() == targets.len())
        .context("Incomplete bake sample results")?;
    let mut next = document.clone();
    for (target, samples) in targets.iter().zip(samples) {
        if samples["instanceId"] != target["instanceId"]
            || samples["output"] != target["output"]
            || !samples["values"]
                .as_array()
                .is_some_and(|values| values.len() == times.len())
        {
            bail!("Bake sample identity/count mismatch");
        }
        let id = string(&target["instanceId"])?;
        let instance = &document["instances"][id];
        let component = string(&instance["componentId"])?;
        let parameter = string(
            &schema["components"][component]["outputs"][string(&target["output"])?]["parameter"],
        )?;
        let field = &schema["components"][component]["parameters"][parameter];
        let first = &samples["values"][0];
        let mut keys = times
            .iter()
            .zip(samples["values"].as_array().unwrap())
            .map(|(time, sample)| {
                values::parameter(field, sample, &format!("bake {}", target["output"]))?;
                let mut value = sample.clone();
                if field["kind"] == "geometry" {
                    value = values::convert_geometry(
                        &value,
                        string(&first["unit"])?,
                        &document["settings"],
                    )?;
                    value["aspectLocked"] = first["aspectLocked"].clone();
                }
                Ok(json!({"id":uuid(),"time":animation::local_time(document,schema,id,*time)?,"value":value,"easing":"linear"}))
            })
            .collect::<Result<Vec<_>>>()?;
        keys.sort_by(|a,b|a["time"].as_f64().unwrap().total_cmp(&b["time"].as_f64().unwrap()));
        for pair in keys.windows(2){if pair[0]["time"]==pair[1]["time"]&&pair[0]["value"]!=pair[1]["value"]{bail!("Bake samples disagree at the same content time");}}
        keys.dedup_by(|a,b|a["time"]==b["time"]);
        let instance = &mut next["instances"][id];
        if field["kind"] == "geometry" {
            let mut value = values::convert_geometry(
                &instance["values"][parameter],
                string(&keys[0]["value"]["unit"])?,
                &document["settings"],
            )?;
            value["aspectLocked"] = keys[0]["value"]["aspectLocked"].clone();
            instance["values"][parameter] = value;
        }
        instance["tracks"][parameter] = json!({"keyframes":keys});
        if instance.get("drivers").is_none() {
            instance["drivers"] = json!({});
        }
        instance["drivers"][parameter] = json!("keyframes");
    }
    next["revision"] = json!((number(&document["revision"])? + 1.0) as u64);
    super::normalize_numbers(&mut next);
    document::validate(&next, schema)?;
    Ok(next)
}
