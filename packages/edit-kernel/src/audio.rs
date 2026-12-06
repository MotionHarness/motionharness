//! Nonvisual native instances use ordinary parameters, timing and ownership.
use crate::{commands, number, object, string, uuid};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
pub const LINKED_MEDIA_ROLES: [&str; 6] = [
    "asset",
    "startFrom",
    "playbackRate",
    "loop",
    "hold",
    "holdAt",
];
pub fn binding_kind(role: &str) -> Option<&'static str> {
    match role {
        "asset" => Some("asset"),
        "volume" | "pan" | "startFrom" | "fadeIn" | "fadeOut" | "stream" | "playbackRate"
        | "holdAt" => Some("number"),
        "muted" | "loop" | "hold" => Some("boolean"),
        "pitchMode" => Some("select"),
        _ => None,
    }
}
pub const COMPONENT: &str = "mh.audio";
/// Track indices belong to an original. Replacing an independent sound's source
/// starts at its first track; choosing the same original preserves the selection.
pub fn reset_source_track(instance: &mut Value, schema: &Value, parameter: &str, previous: &Value) {
    let binding = &schema["components"][instance["componentId"].as_str().unwrap_or("")]["audio"];
    if instance["linkedVideo"] != true
        && binding["asset"] == parameter
        && previous["$asset"] != instance["values"][parameter]["$asset"]
    {
        if let Some(stream) = binding["stream"].as_str() {
            instance["values"][stream] = json!(0);
        }
    }
}
fn owner(document: &Value, id: &str) -> Result<String> {
    let (parent, field) = crate::attached::owner(document, id)?;
    if field != "sounds" { bail!("Expected an attached sound"); }
    Ok(parent)
}
fn attach(document: &mut Value, parent: &str, id: &str) -> Result<()> {
    crate::attached::attach(document, parent, id, "sounds")
}
fn detach(document: &mut Value, parent: &str, id: &str) {
    crate::attached::detach(document, parent, id, "sounds")
}
/// Shared immutable preflight for actual project-preserving moves and GUI capability reads.
fn project_reparent_start(document:&Value,id:&str,parent:&str,target:&str,owners:&std::collections::HashMap<String,String>)->Result<f64>{
    if document["cameraInstanceId"]==target || document["instances"].get(target).is_none(){bail!("Attach sounds to an existing content instance");}
    let affine=|parent:&str|->Result<f64>{
        let mut at=Some(parent);let mut shift=0.0;let mut chain=Vec::new();
        while let Some(key)=at{
            if key==id {bail!("A sound cannot be moved into its own subtree");}
            chain.push(key);at=owners.get(key).map(String::as_str);
        }
        for key in chain.into_iter().rev(){
            let instance=&document["instances"][key];
            if instance.get("timeRemap").is_some(){bail!("Preserving project time across remapped parents requires editing the explicit time curve; choose preserve=content to keep local times");}
            shift+=instance["timing"].get("offset").map(number).transpose()?.unwrap_or(0.0)-number(&instance["timing"]["start"])?;
        }
        Ok(shift)
    };
    let start=number(&document["instances"][id]["timing"]["start"])?+affine(target)?-affine(parent)?;
    if !start.is_finite(){bail!("Moved audio timing must be finite");}
    Ok(start)
}
/// Inspect all destination clocks once, without serializing/cloning the project per menu item.
pub fn reparent_capabilities(document:&Value,schema:&Value,id:&str)->Result<Value>{
    crate::document::validate(document,schema)?;
    let instance=document["instances"].get(id).context("Unknown sound instance")?;
    let parent=owner(document,id);
    let source_reason=if instance["linkedVideo"]==true {Some("video-binding")}
        else if parent.is_err(){Some("source-owned")}else{None};
    let owners=commands::owners(document,schema)?;
    let mut destinations=serde_json::Map::new();
    for (target,_) in object(&document["instances"])?{
        let reason=source_reason.or_else(|| if project_reparent_start(document,id,parent.as_ref().map(String::as_str).unwrap_or(""),target,&owners).is_err(){Some("time-relation")}else{None});
        destinations.insert(target.clone(),json!({"allowed":reason.is_none(),"reason":reason}));
    }
    Ok(json!({"reason":source_reason,"destinations":destinations}))
}
pub fn edit(document: &mut Value, schema: &Value, request: &Value) -> Result<()> {
    let time_space = request
        .get("timeSpace")
        .map(|_| crate::string_field(request, "timeSpace"))
        .transpose()?
        .unwrap_or("parent");
    if !matches!(time_space, "parent" | "project") {
        bail!("timeSpace must be project or parent");
    }
    let operation = crate::string_field(request, "operation")?;
    if operation == "link-video" {
        let id = crate::string_field(request, "instanceId")?;
        let video = &document["instances"][id];
        let binding = &schema["components"][string(&video["componentId"])?]["video"];
        let asset = &video["values"][string(&binding["asset"])
            .context("Declare the component's video media bindings before linking its sound")?];
        if asset["kind"] != "video" {
            bail!("Only video originals have linked video sound");
        }
        let stream = request.get("stream").cloned().unwrap_or(json!(0));
        if video["sounds"].as_array().is_some_and(|sounds| {
            sounds.iter().any(|reference| {
                let sound = &document["instances"][reference["$instance"].as_str().unwrap_or("")];
                sound["linkedVideo"] == true
                    && sound["values"]["stream"].as_f64() == stream.as_f64()
            })
        }) {
            return Ok(());
        }
        let before: std::collections::HashSet<_> =
            object(&document["instances"])?.keys().cloned().collect();
        edit(
            document,
            schema,
            &json!({"operation":"add","ownerId":id,"asset":asset,"stream":request.get("stream").cloned().unwrap_or(json!(0)),"name":format!("{} audio",asset["name"].as_str().unwrap_or("Video"))}),
        )?;
        let created = object(&document["instances"])?
            .keys()
            .find(|id| !before.contains(*id))
            .unwrap()
            .clone();
        document["instances"][&created]["linkedVideo"] = json!(true);
        return Ok(());
    }
    if operation == "add" {
        let parent = crate::string_field(request, "ownerId")?;
        let asset = crate::library::resolve_reference(document, schema, &request["asset"])
            .map_err(|error| anyhow::anyhow!("Field 'asset': {error}"))?;
        if document["cameraInstanceId"] == parent {
            bail!("Attach sounds to the content root or a content instance");
        }
        let contract = &schema["components"][COMPONENT];
        let mut values = serde_json::Map::new();
        for (name, field) in object(&contract["parameters"])? {
            values.insert(name.clone(), field["default"].clone());
        }
        values.insert("asset".into(), asset.clone());
        if let Some(stream) = request.get("stream") {
            values.insert("stream".into(), stream.clone());
        }
        let start = request
            .get("start")
            .map(|_| crate::number_field(request, "start"))
            .transpose()?
            .unwrap_or(0.0);
        let start = parent_time(document, schema, parent, start, time_space)?;
        let id = uuid();
        let mut timing = json!({"start":start});
        if let Some(duration) = request.get("duration") {
            timing["duration"] = duration.clone();
        }
        document["instances"][string(&id)?] = json!({"componentId":COMPONENT,"values":values,"tracks":{},"timing":timing,"name":request.get("name").cloned().unwrap_or(asset["name"].clone())});
        attach(document, parent, string(&id)?)?;
        crate::time_remap::upgrade_version(document);
        return Ok(());
    }
    let id = crate::string_field(request, "instanceId")?;
    let instance = &document["instances"][id];
    if schema["components"][string(&instance["componentId"])?]["audio"].is_null() {
        bail!("Expected a sound instance");
    }
    let parent = owner(document, id)?;
    if instance["linkedVideo"] == true
        && !matches!(operation, "remove" | "duplicate" | "unlink-video")
    {
        bail!("Unlink video sound before reparenting it");
    }
    match operation {
        "unlink-video" => {
            if instance["linkedVideo"] != true {
                bail!("This sound is already independent");
            }
            let video = document["instances"][&parent].clone();
            let binding = &schema["components"][string(&video["componentId"])?]["video"];
            let grandparent = commands::owners(document, schema)?.get(&parent).cloned();
            if grandparent.is_none() {
                bail!("The root is the shared content clock; place the video inside a component instance before detaching its sound");
            }
            for role in LINKED_MEDIA_ROLES {
                if let Some(name) = binding.get(role).and_then(Value::as_str) {
                    if crate::document::computed(&video, schema, name) {
                        bail!("Bake computed media timing before unlinking video sound");
                    }
                    document["instances"][id]["values"][role] = video["values"][name].clone();
                    if let Some(track) = video["tracks"].get(name) {
                        let mut track = track.clone();
                        for key in track["keyframes"].as_array_mut().unwrap() {
                            key["id"] = uuid();
                        }
                        document["instances"][id]["tracks"][role] = track;
                    }
                }
            }
            if grandparent.is_some() {
                document["instances"][id]["timing"] = video["timing"].clone();
                if let Some(remap) = video.get("timeRemap") {
                    let mut remap = remap.clone();
                    for key in remap["keyframes"].as_array_mut().unwrap() {
                        key["id"] = uuid();
                    }
                    document["instances"][id]["timeRemap"] = remap;
                }
            }
            document["instances"][id]
                .as_object_mut()
                .unwrap()
                .shift_remove("linkedVideo");
            if let Some(grandparent) = grandparent {
                detach(document, &parent, id);
                attach(document, &grandparent, id)?;
            }
        }
        "remove" => crate::attached::remove(document, schema, id)?,
        "duplicate" => crate::attached::duplicate(document, schema, id)?,
        "reparent" => {
            let target = crate::string_field(request, "ownerId")?;
            if document["cameraInstanceId"] == target {
                bail!("Attach sounds to the content root or a content instance");
            }
            let preserve = request["preserve"].as_str().unwrap_or("content");
            if preserve == "project" {
                let owners=commands::owners(document,schema)?;
                document["instances"][id]["timing"]["start"]=json!(project_reparent_start(document,id,&parent,target,&owners)?);
            } else if preserve != "content" {
                bail!("Unknown sound reparent time mode");
            }
            detach(document, &parent, id);
            attach(document, target, id)?;
        }
        _ => bail!("Unknown sound operation"),
    }
    Ok(())
}

/// Linked originals are derived from their owning video in the same edit.
pub fn synchronize(document: &mut Value, schema: &Value) -> Result<()> {
    let linked = object(&document["instances"])?
        .iter()
        .filter(|(_, instance)| instance["linkedVideo"] == true)
        .map(|(id, _)| id.clone())
        .collect::<Vec<_>>();
    if linked.is_empty() {
        return Ok(());
    }
    let owners = commands::owners(document, schema)?;
    for id in linked {
        let parent = owners
            .get(&id)
            .context("Linked audio requires a video owner")?;
        let video = &document["instances"][parent];
        let binding = &schema["components"][string(&video["componentId"])?]["video"];
        let asset = video["values"]
            [string(&binding["asset"]).context("Linked audio requires video media bindings")?]
        .clone();
        if asset["kind"] != "video" {
            bail!("Unlink the sound before replacing its video with another asset kind");
        }
        document["instances"][&id]["values"]["asset"] = asset;
    }
    Ok(())
}

/// A project position may not silently select one of a repeated parent's cuts.
fn parent_time(
    document: &Value,
    schema: &Value,
    owner: &str,
    time: f64,
    space: &str,
) -> Result<f64> {
    if space == "parent" {
        return Ok(time);
    }
    let local = crate::animation::local_time(document, schema, owner, time)?;
    let hits = crate::time_remap::project_intervals(
        document,
        schema,
        owner,
        crate::time_remap::Interval {
            start: local,
            end: local,
        },
        false,
    )?;
    if hits.len() != 1
        || (hits[0].end - hits[0].start).abs() > 1e-7
        || (hits[0].start - time).abs() > 1e-7
    {
        bail!("The parent clock maps this position to multiple or inactive project times; edit the parent time curve or use timeSpace=parent explicitly");
    }
    Ok(local)
}
