use super::{animation, commands, effects, number, object, string, uuid, values};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::collections::HashSet;

pub fn identity(reference: &Value) -> String {
    let legacy = json!([
        reference["instanceId"],
        reference["parameter"],
        reference["effectId"],
        reference["name"],
        reference["keyframeId"]
    ])
    .to_string();
    if reference["channel"] == "time-remap" {
        format!("time-remap:{legacy}")
    } else {
        legacy
    }
}
fn sort_track(document: &mut Value, reference: &Value) -> Result<()> {
    let keys = track_mut(document, reference)?["keyframes"]
        .as_array_mut()
        .unwrap();
    keys.sort_by(|a, b| {
        a["time"]
            .as_f64()
            .unwrap()
            .total_cmp(&b["time"].as_f64().unwrap())
    });
    if let Some(pair) = keys.windows(2).find(|pair| {
        if reference["channel"] == "time-remap" {
            pair[1]["time"] == pair[0]["time"]
        } else {
            (pair[1]["time"].as_f64().unwrap() - pair[0]["time"].as_f64().unwrap()).abs() < 1e-9
        }
    }) {
        bail!("Selected keys collide: track {reference}, key {}, conflicting key {}, target local time {}; choose a different target or include the conflicting key in the time transform", pair[1]["id"], pair[0]["id"], pair[1]["time"]);
    }
    Ok(())
}

pub fn retiming_summary(before: &Value, after: &Value, schema: &Value) -> Result<Value> {
    let original = list(before, schema)?;
    let updated = list(after, schema)?;
    let original: std::collections::HashMap<_, _> = original["keys"]
        .as_array()
        .unwrap()
        .iter()
        .map(|key| (identity(key), key))
        .collect();
    let mut changed = 0;
    let mut affected = HashSet::new();
    let mut loops = HashSet::new();
    let (mut before_min, mut before_max, mut after_min, mut after_max) = (
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
    );
    for key in updated["keys"].as_array().unwrap() {
        if let Some(old) = original.get(&identity(key)) {
            let mut reference = key.clone();
            reference
                .as_object_mut()
                .unwrap()
                .shift_remove("keyframeId");
            if old["localTime"] != key["localTime"] {
                changed += 1;
                affected.insert(identity(&reference));
                if let (Some(a), Some(b)) = (old["time"].as_f64(), key["time"].as_f64()) {
                    before_min = before_min.min(a);
                    before_max = before_max.max(a);
                    after_min = after_min.min(b);
                    after_max = after_max.max(b);
                } else {
                    before_min = f64::NEG_INFINITY;
                }
            }
            if old["loop"] != key["loop"] {
                loops.insert(identity(&reference));
            }
        }
    }
    Ok(
        json!({"changedKeyframeCount":changed,"changedTrackCount":affected.len(),"changedLoopRangeCount":loops.len(),
        "timeSpace":"project","unit":"seconds","before":if changed>0&&before_min.is_finite() {json!({"start":before_min,"end":before_max})}else{Value::Null},
        "after":if changed>0&&before_min.is_finite() {json!({"start":after_min,"end":after_max})}else{Value::Null},"scope":"net changes to existing keys; unchanged anchor keys are excluded"}),
    )
}
pub fn tracks(document: &Value, schema: &Value) -> Result<Vec<Value>> {
    let mut refs = Vec::new();
    for (id, instance) in object(&document["instances"])? {
        if instance.get("timeRemap").is_some() {
            refs.push(json!({"instanceId":id,"channel":"time-remap"}));
        }
        for name in object(&instance["tracks"])?.keys() {
            refs.push(json!({"instanceId":id,"parameter":name}));
        }
        for (name, field) in
            object(&schema["components"][string(&instance["componentId"])?]["parameters"])?
        {
            if field["kind"] == "effects" {
                for effect in instance["values"][name].as_array().unwrap() {
                    if let Some(effect_tracks) = effect.get("tracks") {
                        for key in object(effect_tracks)?.keys() {
                            refs.push(json!({"instanceId":id,"parameter":name,"effectId":effect["id"],"name":key}));
                        }
                    }
                }
            }
        }
    }
    Ok(refs)
}
fn track<'a>(document: &'a Value, reference: &Value) -> Result<&'a Value> {
    let instance = &document["instances"][string(&reference["instanceId"])?];
    if reference["channel"] == "time-remap" {
        return instance
            .get("timeRemap")
            .context("Unknown time-remap track");
    }
    let name = string(&reference["parameter"])?;
    if let Some(effect_id) = reference.get("effectId").filter(|value| !value.is_null()) {
        let effect = instance["values"][name]
            .as_array()
            .context("Unknown effect parameter")?
            .iter()
            .find(|effect| effect["id"] == *effect_id)
            .context("Unknown effect identity")?;
        effect["tracks"]
            .get(string(&reference["name"])?)
            .context("Unknown effect track")
    } else {
        instance["tracks"]
            .get(name)
            .context("Unknown keyframe track")
    }
}
fn track_mut<'a>(document: &'a mut Value, reference: &Value) -> Result<&'a mut Value> {
    let instance = &mut document["instances"][string(&reference["instanceId"])?];
    if reference["channel"] == "time-remap" {
        return instance
            .get_mut("timeRemap")
            .context("Unknown time-remap track");
    }
    let name = string(&reference["parameter"])?;
    if let Some(effect_id) = reference.get("effectId").filter(|value| !value.is_null()) {
        let effect = instance["values"][name]
            .as_array_mut()
            .context("Unknown effect parameter")?
            .iter_mut()
            .find(|effect| effect["id"] == *effect_id)
            .context("Unknown effect identity")?;
        effect["tracks"]
            .get_mut(string(&reference["name"])?)
            .context("Unknown effect track")
    } else {
        instance["tracks"]
            .get_mut(name)
            .context("Unknown keyframe track")
    }
}
fn frame<'a>(document: &'a Value, reference: &Value) -> Result<&'a Value> {
    string(&reference["keyframeId"])?;
    track(document, reference)?["keyframes"]
        .as_array()
        .context("Invalid keyframe track")?
        .iter()
        .find(|frame| frame["id"] == reference["keyframeId"])
        .context("Unknown selected keyframe")
}
fn frame_mut<'a>(document: &'a mut Value, reference: &Value) -> Result<&'a mut Value> {
    track_mut(document, reference)?["keyframes"]
        .as_array_mut()
        .context("Invalid keyframe track")?
        .iter_mut()
        .find(|frame| frame["id"] == reference["keyframeId"])
        .context("Unknown selected keyframe")
}
pub fn resolve(document: &Value, _schema: &Value, selection: &Value) -> Result<Vec<Value>> {
    if selection.get("groupIds").is_some() {
        bail!("Unknown keyframe selection field: groupIds; select explicit keys instead");
    }
    let keys = selection["keys"].as_array().context("Selection keys must be an array")?;
    let mut selected = serde_json::Map::<String, Value>::new();
    for reference in keys {
        if let Some(channel) = reference.get("channel") {
            if !matches!(channel.as_str(), Some("parameter" | "time-remap")) {
                bail!("Unknown keyframe channel");
            }
        }
        if reference["channel"] == "time-remap"
            && ["parameter", "effectId", "name"].iter().any(|field| reference.get(*field).is_some())
        {
            bail!("Time-remap references have no parameter/effect identity");
        }
        frame(document, reference)?;
        let identity = identity(reference);
        let mut reference = reference.clone();
        if let Some(previous) = selected.get(&identity) {
            if previous["occurrenceTime"] != reference["occurrenceTime"]
                && previous.get("occurrenceTime").is_some()
                && reference.get("occurrenceTime").is_some()
            {
                bail!("Choose one occurrence of each source key, or edit the source in timeSpace=local");
            }
            if reference.get("occurrenceTime").is_none() {
                if let Some(at) = previous.get("occurrenceTime") { reference["occurrenceTime"] = at.clone(); }
            }
        }
        selected.insert(identity, reference);
    }
    if selected.is_empty() { bail!("Select at least one keyframe"); }
    Ok(selected.into_values().collect())
}
pub(crate) fn local_clock(
    document: &Value,
    schema: &Value,
    reference: &Value,
    time: f64,
) -> Result<f64> {
    let id = string(&reference["instanceId"])?;
    if reference["channel"] == "time-remap" {
        crate::time_remap::input_time(document, schema, id, time)
    } else {
        animation::local_time(document, schema, id, time)
    }
}
enum ListingClock<'a> {
    Linear(f64),
    Mapped { chain: Vec<&'a Value>, input: bool },
}
struct KeyPositions<'a> {
    document: &'a Value,
    owners: std::collections::HashMap<String, &'a str>,
    clocks: std::collections::HashMap<(String, bool), ListingClock<'a>>,
    projections: crate::time_remap::ProjectionCache,
}
impl<'a> KeyPositions<'a> {
    fn new(document: &'a Value, schema: &Value) -> Result<Self> {
        Ok(Self { document, owners: crate::time_remap::projection_owners(document, schema)?, clocks: std::collections::HashMap::new(), projections: crate::time_remap::ProjectionCache::default() })
    }
    fn selected_time(&mut self, reference: &Value, local: bool) -> Result<f64> {
        let value = number(&frame(self.document, reference)?["time"])?;
        if local {
            return Ok(value);
        }
        let projected = self.position(reference, value)?;
        if let Some(at) = reference.get("occurrenceTime") {
            let at = number(at)?;
            if let Some(ranges) = projected["occurrences"].as_array() {
                if !ranges.iter().any(|range| {
                    at >= range["start"].as_f64().unwrap() - 1e-9
                        && at <= range["end"].as_f64().unwrap() + 1e-9
                        && (range["startInclusive"] != false || at > range["start"].as_f64().unwrap())
                        && (range["endInclusive"] != false || at < range["end"].as_f64().unwrap())
                }) {
                    bail!("The selected occurrence is no longer present; refresh the timeline");
                }
                return Ok(at);
            }
        }
        projected["time"].as_f64().context("This key has multiple, held or hidden occurrences; specify occurrenceTime or edit in timeSpace=local")
    }
    fn position(&mut self, reference: &Value, local: f64) -> Result<Value> {
        let id = string(&reference["instanceId"])?;
        let input = reference["channel"] == "time-remap";
        let identity = (id.to_owned(), input);
        if !self.clocks.contains_key(&identity) {
            let chain = crate::time_remap::path_with_owners(self.document, id, &self.owners)?;
            let mapped = chain.iter().enumerate().any(|(index, instance)| (!input || index + 1 < chain.len()) && instance.get("timeRemap").is_some());
            let clock = if mapped {
                ListingClock::Mapped { chain, input }
            } else {
                let mut time = 0.0;
                if !input && self.document["cameraInstanceId"] == id {
                    time = crate::time_remap::evaluate(&self.document["instances"][id], time)?;
                } else {
                    for (index, instance) in chain.iter().enumerate() {
                        time = time - number(&instance["timing"]["start"])? + instance["timing"].get("offset").map(number).transpose()?.unwrap_or(0.0);
                        if !input || index + 1 < chain.len() { time = crate::time_remap::evaluate(instance, time)?; }
                    }
                }
                ListingClock::Linear(time)
            };
            self.clocks.insert(identity.clone(), clock);
        }
        match &self.clocks[&identity] {
            ListingClock::Linear(offset) => Ok(json!({"time":local-offset})),
            ListingClock::Mapped { chain, input } => {
                let ranges = crate::time_remap::project_projection_from_path(self.document, chain, crate::time_remap::Projection { start: local, end: local, start_open: false, end_open: false }, *input, false, &mut self.projections)?;
                let time = if ranges.len() == 1 && ranges[0].start == ranges[0].end { json!(ranges[0].start) } else { Value::Null };
                Ok(json!({"time":time,"occurrences":crate::time_remap::intervals_json(ranges)}))
            }
        }
    }
}
pub fn list(document: &Value, schema: &Value) -> Result<Value> {
    super::document::validate(document, schema)?;
    let mut positions = KeyPositions::new(document, schema)?;
    let mut keys = Vec::new();
    for reference in tracks(document, schema)? {
        let track = track(document, &reference)?;

        for frame in track["keyframes"].as_array().unwrap() {
            let mut key = reference.clone();
            key.as_object_mut().unwrap().extend(object(&json!({"keyframeId":frame["id"],"localTime":frame["time"],"value":frame["value"],"easing":frame["easing"]}))?.clone());
            if let Some(slice) = frame.get("curveSlice") {
                key["curveSlice"] = slice.clone();
            }
            key.as_object_mut().unwrap().extend(
                object(&positions.position(&reference, number(&frame["time"])?)?)?
                .clone(),
            );
            if let Some(repeat) = track.get("loop") {
                key["loop"] = repeat.clone();
            }
            keys.push(key);
        }
    }
    let mut result = json!({"keys":keys});
    super::normalize_numbers(&mut result);
    Ok(result)
}
fn keyframe_order(document: &Value, schema: &Value, items: &[Value]) -> Result<Vec<usize>> {
    let owners = commands::owners(document, schema)?;
    let depth = |id: &str| {
        let mut count = 0;
        let mut current = id;
        while let Some(parent) = owners.get(current) {
            count += 1;
            current = parent;
        }
        count
    };
    let mut order = (0..items.len()).collect::<Vec<_>>();
    order.sort_by_key(|&index| {
        let item = &items[index];
        let id = item["instanceId"].as_str().unwrap();
        (item["channel"] != "time-remap", depth(id), id)
    });
    Ok(order)
}

fn parse_local_space(request: &Value, items: &[Value]) -> Result<bool> {
    let local = match request["timeSpace"].as_str().unwrap_or("project") {
        "project" => false,
        "local" => true,
        _ => bail!("timeSpace must be project or local"),
    };
    if local
        && items.iter().any(|item| {
            item["instanceId"] != items[0]["instanceId"]
                || (item["channel"] == "time-remap") != (items[0]["channel"] == "time-remap")
        })
    {
        bail!("Local keyframe editing requires one instance and one clock domain");
    }
    Ok(local)
}

fn transform_keys(
    before: &Value,
    candidate: &mut Value,
    schema: &Value,
    selected: &[Value],
    targets: &[f64],
    local: bool,
    copy: bool,
    occurrences: &mut Vec<Value>,
) -> Result<()> {
    let order = keyframe_order(before, schema, selected)?;
    for (at, &index) in order.iter().enumerate() {
        let reference = &selected[index];
        let target = targets[index];
        let time = if local {
            target
        } else {
            local_clock(candidate, schema, reference, target)?
        };
        if !time.is_finite() {
            bail!("Keyframe time must be finite");
        }
        if copy {
            let mut key = frame(before, reference)?.clone();
            key["id"] = uuid();
            key["time"] = json!(time);
            track_mut(candidate, reference)?["keyframes"]
                .as_array_mut()
                .unwrap()
                .push(key);
        } else {
            frame_mut(candidate, reference)?["time"] = json!(time);
            if !local {
                let mut applied = reference.clone();
                applied["occurrenceTime"] = json!(target);
                occurrences.push(applied);
            }
        }
        if reference["channel"] == "time-remap"
            && order.get(at + 1).is_none_or(|&next| {
                selected[next]["instanceId"] != reference["instanceId"]
                    || selected[next]["channel"] != "time-remap"
            })
        {
            sort_track(candidate, reference)?;
        }
    }
    for reference in tracks(candidate, schema)? {
        sort_track(candidate, &reference)?;
    }
    Ok(())
}
pub fn paste_targets(request: &Value) -> Result<Vec<Value>> {
    if request.get("keys").is_some() || request.get("groupIds").is_some() {
        bail!("Paste takes keyframe snapshots, not a source selection");
    }
    let snapshots = request["keyframes"]
        .as_array()
        .filter(|keys| !keys.is_empty())
        .context("Paste requires at least one keyframe snapshot")?;
    let mut targets = Vec::new();
    for snapshot in snapshots {
        object(snapshot)?;
        for name in object(snapshot)?.keys() {
            if !["instanceId", "channel", "parameter", "effectId", "name", "offset", "value", "easing", "loop", "curveSlice"].contains(&name.as_str()) { bail!("Unknown keyframe snapshot field: {name}"); }
        }
        string(&snapshot["instanceId"])?;
        if snapshot
            .get("channel")
            .is_some_and(|channel| !matches!(channel.as_str(), Some("parameter" | "time-remap")))
        {
            bail!("Unknown keyframe channel");
        }
        let mut target = json!({"instanceId": snapshot["instanceId"]});
        if snapshot["channel"] == "time-remap" {
            if ["parameter", "effectId", "name", "loop"]
                .iter()
                .any(|name| snapshot.get(*name).is_some())
            {
                bail!("Time-remap snapshots have no parameter, effect or loop");
            }
            target["channel"] = json!("time-remap");
        } else {
            target["parameter"] = json!(string(&snapshot["parameter"])?);
            if let Some(id) = snapshot.get("effectId") {
                target["effectId"] = json!(string(id)?);
                target["name"] = json!(string(&snapshot["name"])?);
            } else if snapshot.get("name").is_some() {
                bail!("Effect snapshot names require an effectId");
            }
        }
        targets.push(target);
    }
    Ok(targets)
}

fn ensure_paste_track(document: &mut Value, schema: &Value, target: &Value) -> Result<bool> {
    let id = string(&target["instanceId"])?;
    let instance = document["instances"]
        .get(id)
        .context("Unknown paste instance")?;
    if target["channel"] == "time-remap" {
        crate::retime::require_timing_editable(document, schema, id)?;
        let created = instance.get("timeRemap").is_none();
        if created {
            document["instances"][id]["timeRemap"] = json!({"keyframes": []});
        }
        crate::time_remap::upgrade_version(document);
        return Ok(created);
    }
    let name = string(&target["parameter"])?;
    if instance["linkedVideo"] == true && crate::audio::LINKED_MEDIA_ROLES.contains(&name) {
        bail!(
            "Source timing follows the linked video; unlink the sound before pasting source keys"
        );
    }
    let field = commands::field(document, schema, id, name)?;
    if let Some(effect_id) = target.get("effectId") {
        if field["kind"] != "effects" {
            bail!("Paste targets an unknown effects parameter");
        }
        let property = string(&target["name"])?;
        let effect = document["instances"][id]["values"][name]
            .as_array_mut()
            .context("Invalid effect stack")?
            .iter_mut()
            .find(|effect| effect["id"] == *effect_id)
            .context("Unknown paste effect")?;
        let parameter = values::effect_parameter(string(&effect["type"])?, property)?;
        if !matches!(
            parameter["kind"].as_str(),
            Some("number" | "color" | "boolean" | "select")
        ) {
            bail!("This effect parameter cannot be keyframed");
        }
        if effect.get("tracks").is_none() {
            effect["tracks"] = json!({});
        }
        let created = effect["tracks"].get(property).is_none();
        if created {
            effect["tracks"][property] = json!({"keyframes": []});
        }
        return Ok(created);
    }
    if field["animatable"] != true
        || matches!(
            field["kind"].as_str(),
            Some("asset" | "effects" | "table" | "component" | "component-list")
        )
    {
        bail!("This parameter does not support keyframes");
    }
    if crate::document::computed(instance, schema, name) {
        bail!("Computed output is read-only; bake it before pasting keys");
    }
    let created = instance["tracks"].get(name).is_none();
    if created {
        document["instances"][id]["tracks"][name] = json!({"keyframes": []});
    }
    crate::document::unfollow_default(&mut document["instances"][id], name);
    if document["instances"][id]["drivers"].get(name).is_some() {
        document["instances"][id]["drivers"][name] = json!("keyframes");
    }
    Ok(created)
}

fn paste(document: &mut Value, schema: &Value, request: &Value) -> Result<()> {
    let targets = paste_targets(request)?;
    let snapshots = request["keyframes"].as_array().unwrap();
    let local = parse_local_space(request, &targets)?;
    let offsets = snapshots
        .iter()
        .map(|key| number(&key["offset"]))
        .collect::<Result<Vec<_>>>()?;
    if offsets.iter().any(|offset| *offset < 0.0) {
        bail!("Clipboard offsets must be nonnegative relative to the earliest copied key");
    }
    let mut anchor = crate::number_field(request, "time")?;
    if !local {
        let lower = -offsets.iter().copied().fold(f64::INFINITY, f64::min);
        let upper = number(&document["settings"]["duration"])?
            - offsets.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        if lower > upper {
            bail!("Pasted keys do not fit within the composition duration");
        }
        anchor = anchor.clamp(lower, upper);
    }
    let order = keyframe_order(document, schema, &targets)?;
    let mut candidate = document.clone();
    let mut created_tracks = HashSet::new();
    let mut affected = serde_json::Map::new();
    for (at, &index) in order.iter().enumerate() {
        let target = &targets[index];
        let snapshot = &snapshots[index];
        let time = anchor + offsets[index];
        if !time.is_finite() {
            bail!("Pasted keyframe time must be finite");
        }
        let time = if local {
            time
        } else {
            local_clock(&candidate, schema, target, time)?
        };
        if !time.is_finite() {
            bail!("Pasted local keyframe time must be finite");
        }
        if !animation::is_easing(&snapshot["easing"]) {
            bail!("Invalid pasted keyframe easing");
        }
        let value = snapshot
            .get("value")
            .context("Pasted keyframes require a value")?;
        let identity = identity(target);
        if ensure_paste_track(&mut candidate, schema, target)? {
            created_tracks.insert(identity.clone());
        }
        if let Some(repeat) = snapshot.get("loop") {
            if !animation::is_loop(repeat) {
                bail!("Invalid pasted keyframe loop");
            }
            if created_tracks.contains(&identity) {
                let track = track_mut(&mut candidate, target)?;
                if track.get("loop").is_some_and(|current| current != repeat) {
                    bail!("Snapshots for one track must agree on its loop");
                }
                track["loop"] = repeat.clone();
            }
        }
        let mut key =
            json!({"id": uuid(), "time": time, "value": value, "easing": snapshot["easing"]});
        if let Some(slice) = snapshot.get("curveSlice") {
            if target["channel"] != "time-remap" {
                bail!("Only native time keys carry exact curve slices");
            }
            crate::time_curve::validate_slice(slice)?;
            key["curveSlice"] = slice.clone();
        }
        track_mut(&mut candidate, target)?["keyframes"]
            .as_array_mut()
            .unwrap()
            .push(key);
        affected.insert(identity, target.clone());
        if target["channel"] == "time-remap"
            && order.get(at + 1).is_none_or(|&next| {
                targets[next]["channel"] != "time-remap"
                    || targets[next]["instanceId"] != target["instanceId"]
            })
        {
            sort_track(&mut candidate, target)?;
            crate::time_remap::validate(track(&candidate, target)?)?;
        }
    }
    for target in affected.values() {
        sort_track(&mut candidate, target)?;
    }
    crate::document::validate(&candidate, schema)?;
    *document = candidate;
    Ok(())
}

fn offset_values(document: &mut Value, selected: &[Value], delta: f64) -> Result<()> {
    let target = &selected[0];
    for key in selected {
        for field in ["instanceId", "channel", "parameter", "effectId", "name"] {
            if key[field] != target[field] {
                bail!("A value offset requires one numeric track");
            }
        }
    }
    let id = string(&target["instanceId"])?;
    if document["instances"][id]["linkedVideo"] == true
        && target["parameter"].as_str().is_some_and(|p| crate::audio::LINKED_MEDIA_ROLES.contains(&p))
    {
        bail!("Source timing follows the linked video");
    }
    let ids = selected.iter().map(|key| string(&key["keyframeId"])).collect::<Result<HashSet<_>>>()?;
    let frames = track_mut(document, target)?["keyframes"].as_array_mut().context("Expected keyframes")?;
    offset_numeric_keys(frames, &ids, delta, target["channel"] == "time-remap")
}

pub(crate) fn offset_numeric_keys(frames: &mut [Value], ids: &HashSet<&str>, delta: f64, remap: bool) -> Result<()> {
    if delta == 0.0 { return Ok(()); }
    for frame in frames.iter_mut() {
        if !ids.contains(string(&frame["id"])?) { continue; }
        let value = number(&frame["value"])? + delta;
        if !value.is_finite() { bail!("Invalid keyframe value after offset"); }
        frame["value"] = json!(value);
    }
    if remap {
        for i in 0..frames.len().saturating_sub(1) {
            let left = ids.contains(string(&frames[i]["id"])?);
            let right = ids.contains(string(&frames[i + 1]["id"])?);
            if left != right {
                frames[i].as_object_mut().unwrap().shift_remove("curveSlice");
            }
        }
    }
    Ok(())
}

pub fn edit(document: &mut Value, schema: &Value, request: &Value) -> Result<()> {
    edit_with_occurrences(document, schema, request, &mut Vec::new())
}

fn reverse(document: &mut Value, selected: &[Value]) -> Result<()> {
    let first = &selected[0];
    if selected.len() < 2 || selected.iter().any(|key| {
        ["instanceId", "parameter", "effectId", "name"].iter().any(|field| key[*field] != first[*field])
    }) {
        bail!("Select at least two consecutive keys on one curve");
    }
    let ids = selected.iter().map(|key| string(&key["keyframeId"])).collect::<Result<HashSet<_>>>()?;
    let keys = track_mut(document, first)?["keyframes"].as_array_mut().context("Invalid keyframe track")?;
    let start = keys.iter().position(|k| k["id"].as_str().is_some_and(|id| ids.contains(id))).context("Missing selected key")?;
    let part = keys.get_mut(start..start + ids.len()).context("Invalid selection range")?;
    if part.iter().any(|k| !k["id"].as_str().is_some_and(|id| ids.contains(id))) {
        bail!("Select consecutive keys without gaps");
    }
    let from = number(&part[0]["time"])?;
    let to = number(&part.last().unwrap()["time"])?;
    let last = part.len() - 1;
    part.reverse();
    let tail_easing = part[0]["easing"].take();
    let tail_slice = part[0].as_object_mut().unwrap().shift_remove("curveSlice");
    for i in 0..last {
        let time = if i == 0 { from } else { from + (to - number(&part[i]["time"])?) };
        part[i]["time"] = json!(time);
        part[i]["easing"] = animation::reverse_easing(&part[i + 1]["easing"])?;
        if let Some(slice) = part[i + 1].as_object_mut().unwrap().shift_remove("curveSlice") {
            part[i]["curveSlice"] = json!({
                "easing": animation::reverse_easing(&slice["easing"])?,
                "from": 1. - number(&slice["to"])?, "to": 1. - number(&slice["from"])?,
                "scale": -number(&slice["scale"])?
            });
        }
    }
    part[last]["time"] = json!(to);
    part[last]["easing"] = tail_easing;
    if let Some(slice) = tail_slice { part[last]["curveSlice"] = slice; }
    Ok(())
}

pub(crate) fn edit_with_occurrences(document: &mut Value, schema: &Value, request: &Value, occurrences: &mut Vec<Value>) -> Result<()> {
    if request.get("valueDelta").is_some() && request["operation"] != "move" {
        bail!("valueDelta is only valid for move");
    }
    if request["operation"] == "paste" {
        return paste(document, schema, request);
    }
    let selected = resolve(document, schema, request)?;
    for reference in &selected {
        if reference["channel"] == "time-remap" {
            crate::retime::require_timing_editable(
                document,
                schema,
                string(&reference["instanceId"])?,
            )?;
        }
    }
    let before = document.clone();
    let local = parse_local_space(request, &selected)?;
    match crate::string_field(request, "operation")? {
        "reverse" => reverse(document, &selected)?,
        "scale" => {
            let anchor = crate::number_field(request, "anchor")?;
            let factor = crate::number_field(request, "factor")?;
            if factor <= 0.0 {
                bail!("Time scale factor must be a finite positive number");
            }
            let scale_loops = match request.get("scaleLoopRanges") {
                None => false,
                Some(value) => value
                    .as_bool()
                    .context("scaleLoopRanges must be a boolean")?,
            };
            let duration = number(&document["settings"]["duration"])?;
            let selected_ids: HashSet<_> = selected.iter().map(identity).collect();
            let mut affected = serde_json::Map::new();
            let mut candidate = before.clone();
            let mut targets = Vec::new();
            let mut positions = KeyPositions::new(&before, schema)?;
            for reference in &selected {
                let time = positions.selected_time(reference, local)?;
                let target = anchor + (time - anchor) * factor;
                if !target.is_finite() || !local && (target < 0.0 || target > duration) {
                    bail!("Time scale leaves the project interval [0, {duration}]: key {reference}, target project time {target}; adjust anchor/factor or extend the composition explicitly");
                }
                targets.push(target);
                let mut track_ref = reference.clone();
                track_ref
                    .as_object_mut()
                    .unwrap()
                    .shift_remove("keyframeId");
                affected.insert(identity(&track_ref), track_ref);
            }
            transform_keys(
                &before,
                &mut candidate,
                schema,
                &selected,
                &targets,
                local,
                false,
                occurrences,
            )?;
            for reference in affected.values() {
                if scale_loops {
                    let original = track(document, reference)?;
                    if let Some(repeat) = original.get("loop") {
                        for key in original["keyframes"].as_array().unwrap() {
                            let mut member = reference.clone();
                            member["keyframeId"] = key["id"].clone();
                            if !selected_ids.contains(&identity(&member)) {
                                bail!("Scaling a loop range requires every key in its track: {reference}; include all keys or omit scaleLoopRanges");
                            }
                        }
                        if !local
                            && crate::time_remap::mapped_path(
                                document,
                                schema,
                                string(&reference["instanceId"])?,
                                false,
                            )?
                        {
                            bail!(
                                "Scale loop ranges in timeSpace=local when their clock is remapped"
                            );
                        }
                        let offset = if local {
                            0.0
                        } else {
                            local_clock(document, schema, reference, 0.0)?
                        };
                        let mut repeat = repeat.clone();
                        for endpoint in ["start", "end"] {
                            let target =
                                anchor + (number(&repeat[endpoint])? - offset - anchor) * factor;
                            if !target.is_finite()
                                || !local && (target < 0.0 || target > duration)
                                || !(target + offset).is_finite()
                            {
                                bail!("Scaled loop {endpoint} leaves the project interval [0, {duration}]: {reference}, target {target}");
                            }
                            repeat[endpoint] = json!(target + offset);
                        }
                        if !animation::is_loop(&repeat) {
                            bail!("Time scale produces an invalid loop range: {reference}");
                        }
                        track_mut(&mut candidate, reference)?["loop"] = repeat;
                    }
                }
                sort_track(&mut candidate, reference)?;
            }
            *document = candidate;
        }
        "easing" => {
            if !animation::is_easing(&request["easing"]) {
                bail!("Invalid selection easing");
            }
            for reference in &selected {
                let key = frame_mut(document, reference)?;
                key["easing"] = request["easing"].clone();
                if reference["channel"] == "time-remap" {
                    key.as_object_mut().unwrap().shift_remove("curveSlice");
                }
            }
        }
        "move" | "copy" => {
            let requested = crate::number_field(request, "delta")?;
            let mut positions = KeyPositions::new(&before, schema)?;
            if let Some(value) = request.get("valueDelta") {
                let delta = number(value)?;
                if requested == 0.0 && !local {
                    for reference in selected.iter().filter(|key| key.get("occurrenceTime").is_some()) {
                        positions.selected_time(reference, false)?;
                    }
                }
                if delta != 0.0 { offset_values(document, &selected, delta)?; }
                if requested == 0.0 { return Ok(()); }
            }
            let times = selected
                .iter()
                .map(|reference| positions.selected_time(reference, local))
                .collect::<Result<Vec<_>>>()?;
            let delta = if local {
                requested
            } else {
                let lower = -times.iter().copied().fold(f64::INFINITY, f64::min);
                let upper = number(&before["settings"]["duration"])?
                    - times.iter().copied().fold(f64::NEG_INFINITY, f64::max);
                if lower > upper {
                    bail!("Selection does not fit within the composition duration");
                }
                requested.clamp(lower, upper)
            };
            let targets = times
                .into_iter()
                .map(|time| time + delta)
                .collect::<Vec<_>>();
            transform_keys(
                &before,
                document,
                schema,
                &selected,
                &targets,
                local,
                request["operation"] == "copy",
                occurrences,
            )?;
        }
        "remove" => {
            let time = crate::number_field(request, "time")?;
            let removed = selected.iter().map(identity).collect::<HashSet<_>>();
            for reference in tracks(document, schema)? {
                if reference["channel"] == "time-remap" {
                    let keys = track_mut(document, &reference)?["keyframes"]
                        .as_array_mut()
                        .unwrap();
                    for index in (1..keys.len()).rev() {
                        let mut r = reference.clone();
                        r["keyframeId"] = keys[index]["id"].clone();
                        if removed.contains(&identity(&r)) {
                            keys[index - 1]
                                .as_object_mut()
                                .unwrap()
                                .shift_remove("curveSlice");
                        }
                    }
                    keys.retain(|key| {
                        let mut r = reference.clone();
                        r["keyframeId"] = key["id"].clone();
                        !removed.contains(&identity(&r))
                    });
                    if keys.is_empty() {
                        document["instances"][string(&reference["instanceId"])?]
                            .as_object_mut()
                            .unwrap()
                            .shift_remove("timeRemap");
                    }
                    continue;
                }
                let (id, name) = (
                    string(&reference["instanceId"])?,
                    string(&reference["parameter"])?,
                );
                let keys = track_mut(document, &reference)?["keyframes"]
                    .as_array_mut()
                    .unwrap();
                keys.retain(|key| {
                    let mut reference = reference.clone();
                    reference["keyframeId"] = key["id"].clone();
                    !removed.contains(&identity(&reference))
                });
                if keys.is_empty() {
                    if let Some(effect_id) = reference.get("effectId") {
                        let original = before["instances"][id]["values"][name]
                            .as_array()
                            .unwrap()
                            .iter()
                            .find(|effect| effect["id"] == *effect_id)
                            .unwrap();
                        let sampled = effects::evaluate(
                            original,
                            if local {
                                time
                            } else {
                                animation::local_time(&before, schema, id, time)?
                            },
                        )?;
                        let effect = document["instances"][id]["values"][name]
                            .as_array_mut()
                            .unwrap()
                            .iter_mut()
                            .find(|effect| effect["id"] == *effect_id)
                            .unwrap();
                        let property = string(&reference["name"])?;
                        effect["tracks"]
                            .as_object_mut()
                            .unwrap()
                            .shift_remove(property);
                        if matches!(property, "enabled" | "intensity") {
                            effect[property] = sampled[property].clone();
                        } else {
                            effect["params"][property] = sampled["params"][property].clone();
                        }
                    } else {
                        let value = commands::sample_local(
                            &before,
                            schema,
                            id,
                            name,
                            if local {
                                time
                            } else {
                                animation::local_time(&before, schema, id, time)?
                            },
                        )?;
                        let instance = &mut document["instances"][id];
                        instance["tracks"]
                            .as_object_mut()
                            .unwrap()
                            .shift_remove(name);
                        instance["values"][name] = value;
                        if instance["drivers"].get(name).is_some() {
                            instance["drivers"][name] = json!("static");
                        }
                    }
                }
            }
        }
        _ => bail!("Unknown keyframe selection operation"),
    }
    Ok(())
}
