//! Standard owns project time and annotations, never a Pro instance tree.
use crate::{document, markers, number, object, project, safe_integer, values};
use anyhow::{bail, Result};
use serde_json::{json, Value};

// JSON has one number type. Persisted/browser documents may normalize 1.0 to 1.
// Only clone the compared field when its representation differs, never the document.
fn equal_normalized(left: &Value, right: &Value) -> bool {
    if left == right { return true; }
    let (mut left, mut right) = (left.clone(), right.clone());
    crate::normalize_numbers(&mut left);
    crate::normalize_numbers(&mut right);
    left == right
}

pub fn is_standard(value: &Value) -> bool { value["projectType"] == "standard" }
pub fn create(config: &Value) -> Result<Value> {
    project::validate(config)?;
    let mut result = json!({"version":2,"projectType":"standard","revision":0,"settings":{},"audio":[]});
    for key in ["width","height","duration","fps"] { result["settings"][key] = config[key].clone(); }
    if let Some(audio) = config.get("audio") { result["audio"] = audio.clone(); }
    validate(&result, config)?;
    Ok(result)
}
pub fn validate(value: &Value, config: &Value) -> Result<()> {
    if project::validate(config)? != "standard" || !is_standard(value) || value["version"] != 2
        || !safe_integer(&value["revision"]) || number(&value["revision"])? < 0.0 { bail!("Invalid Standard document"); }
    for key in ["instances", "rootInstanceId", "compositionId", "cameraInstanceId", "layerOrder"] {
        if value.get(key).is_some() { bail!("Standard does not contain Pro {key}"); }
    }
    if value.get("title").is_some_and(|title| !document::valid_title(title)) { bail!("Invalid project title"); }
    project::settings(&value["settings"])?;
    let empty_audio = json!([]);
    if !equal_normalized(&value["audio"], config.get("audio").unwrap_or(&empty_audio)) { bail!("Standard audio is declared in mh.json; edit audio there"); }
    for key in ["width","height","duration","fps"] { if !equal_normalized(&value["settings"][key], &config[key]) { bail!("Standard {key} is declared in mh.json; edit settings there"); } }
    if let Some(library) = value.get("assetLibrary") { values::library(library)?; }
    for marker in value["timeMarkers"].as_object().into_iter().flat_map(|items|items.values()) {
        if !matches!(marker["timeSpace"].as_str(), Some("project" | "none")) || ["target","context","source"].iter().any(|key|marker.get(*key).is_some()) { bail!("Standard markers can use project time and canvas coordinates, or have no position"); }
    }
    markers::validate(value, config)?;
    Ok(())
}
pub fn reconcile(value: &Value, previous: &Value, next: &Value, operations: &[Value]) -> Result<Value> {
    if !is_standard(previous) || !is_standard(next) || !operations.is_empty() { bail!("Project types cannot be switched; create a separate project"); }
    let defaults = create(next)?;
    let mut result = value.clone();
    result["settings"] = defaults["settings"].clone();
    result["audio"] = defaults["audio"].clone();
    validate(&result, next)?;
    Ok(result)
}
/// Derive the authoritative configuration for a trusted audio edit/history result.
/// Normal document validation still requires exact agreement with mh.json.
pub fn audio_config(config: &Value, document: &Value) -> Result<Value> {
    let mut next = config.clone();
    next["audio"] = document["audio"].clone();
    project::validate(&next)?;
    validate(document, &next)?;
    Ok(next)
}
pub fn apply(value: &Value, config: &Value, operation: &str, request: &Value) -> Result<Value> {
    apply_with_marker_policy(value, config, operation, request, false)
}
pub(crate) fn apply_with_marker_policy(value: &Value, config: &Value, operation: &str, request: &Value, agent_decides: bool) -> Result<Value> {
    validate(value, config)?;
    if request["expectedRevision"] != value["revision"] { bail!("Document changed; inspect the latest values before editing"); }
    let mut next = value.clone();
    match operation {
        "markers" => markers::edit(&mut next, config, request, agent_decides)?,
        "rename" => { next["title"] = request["title"].clone(); }
        "audio/config" if request["operation"]=="delete" => crate::standard_audio::request_deletion(&mut next, request)?,
        "audio/config" => {
            if request.get("operation").is_some_and(|value| value != "edit") { bail!("Unknown Standard audio operation"); }
            let index = request["index"].as_u64().and_then(|index| usize::try_from(index).ok())
                .ok_or_else(|| anyhow::anyhow!("Select an existing audio clip"))?;
            let tracks = next["audio"].as_array_mut().ok_or_else(|| anyhow::anyhow!("Invalid audio list"))?;
            let track = tracks.get_mut(index).ok_or_else(|| anyhow::anyhow!("Audio clip changed; inspect before editing"))?;
            let patch = object(&request["patch"])?;
            if patch.is_empty() { bail!("Audio edit is empty"); }
            for (field, value) in patch {
                if !["start", "offset", "duration", "volume", "fadeIn", "fadeOut"].contains(&field.as_str()) {
                    bail!("Audio editing does not change {field}");
                }
                number(value)?;
                track[field] = value.clone();
            }
        }
        _ => bail!("{operation} requires a Pro project; Standard scene and settings are edited in source"),
    }
    next["revision"] = json!(number(&value["revision"])? as u64 + 1);
    if next["audio"] != value["audio"] { audio_config(config, &next)?; } else { validate(&next, config)?; }
    Ok(next)
}
pub fn usages(value: &Value, sources: &[Value]) -> Result<Vec<Value>> {
    let mut result: Vec<Value> = sources.iter().map(|reference|json!({"kind":"source","reference":reference})).collect();
    for marker in value["timeMarkers"].as_object().into_iter().flat_map(|items|items.values()) {
        if let Some(reference) = marker.get("screenshot") { result.push(json!({"kind":"marker","markerId":marker["id"],"reference":reference})); }
        for reference in marker["attachments"].as_array().into_iter().flatten() { result.push(json!({"kind":"marker","markerId":marker["id"],"reference":reference})); }
    }
    // Source media are bundled and referenced without inventing layer owners.
    object(value)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn config()->Value { json!({"version":3,"projectType":"standard","runtimeVersion":1,"entry":"./src/scene.js","width":640,"height":360,"duration":4,"fps":30}) }
    fn decimal_config() -> Value {
        serde_json::from_str(r#"{
            "version":3,"projectType":"standard","runtimeVersion":1,"entry":"src/scene.js",
            "width":640.0,"height":360.0,"duration":4.0,"fps":30.0,
            "audio":[{"src":"assets/music.wav","start":0.0,"offset":0.0,"duration":4.0,
                "fadeOut":1.0,"volume":-0.0,"pan":0.0,"stream":0.0}]
        }"#).unwrap()
    }
    #[test]
    fn audio_edits_use_selected_reference_and_history_restores_config() -> Result<()> {
        let mut config=config();config["audio"]=json!([{"src":"assets/hit.wav","start":0,"offset":0.25,"duration":1},{"src":"assets/hit.wav","start":2}]);
        let document=create(&config)?;
        let edited=apply(&document,&config,"audio/config",&json!({"expectedRevision":0,"index":0,"patch":{"start":0.5,"offset":0.75,"duration":0.5,"volume":-6,"fadeIn":0.1,"fadeOut":0.2}}))?;
        assert_eq!(edited["audio"][1],document["audio"][1]);
        assert!(validate(&edited,&config).is_err());
        let next_config=audio_config(&config,&edited)?;validate(&edited,&next_config)?;
        let mut history=crate::undo::History::default();history.record(&document,&edited,&config,true)?;
        let prepared=history.prepare("undo",&edited,&next_config)?;
        assert_eq!(prepared.document["audio"],document["audio"]);let undone=prepared.document.clone();history.commit(prepared)?;
        let restored_config=audio_config(&next_config,&undone)?;
        assert_eq!(history.prepare("redo",&undone,&restored_config)?.document["audio"],edited["audio"]);
        for patch in [json!({"src":"other.wav"}),json!({"duration":-1}),json!({"volume":"loud"}),json!({"loop":true})] {
            assert!(apply(&document,&config,"audio/config",&json!({"expectedRevision":0,"index":0,"patch":patch})).is_err());
        }
        assert!(apply(&document,&config,"audio/config",&json!({"expectedRevision":1,"index":0,"patch":{"start":1}})).is_err());
        Ok(())
    }
    #[test]
    fn normalized_browser_document_accepts_equivalent_config_numbers() -> Result<()> {
        let config = decimal_config();
        // The shared JSON boundary normalizes response numbers, as the browser sees them.
        let response: Value = serde_json::from_slice(&crate::api::response(&serde_json::to_vec(
            &json!({"operation":"create","schema":config,"initial":{}})
        )?))?;
        let document = &response["result"];
        assert!(document["settings"]["width"].is_u64());
        assert_eq!(crate::api::execute(&json!({"operation":"validate","schema":config,"document":document}))?, Value::Null);
        Ok(())
    }
    #[test]
    fn decimal_config_reconciliation_preserves_marker_workflow() -> Result<()> {
        let config = decimal_config();
        let mut document = create(&config)?;
        crate::normalize_numbers(&mut document);
        let marked = crate::commands::apply(&document, &config, "markers", &json!({
            "expectedRevision":0,"operation":"upsert",
            "markers":[{"id":"note","timeSpace":"project","start":1,"label":"Landing","onResolve":"delete"}]
        }))?;
        let request_version = marked["timeMarkers"]["note"]["requestVersion"].clone();
        let mut changed = config.clone();
        changed["duration"] = json!(6.0);
        changed["audio"][0]["start"] = json!(1.0);
        changed["audio"][0]["duration"] = json!(5.0);
        let mut next = reconcile(&marked, &config, &changed, &[])?;
        crate::normalize_numbers(&mut next);
        validate(&next, &changed)?;
        assert_eq!(next["settings"]["duration"], 6);
        assert_eq!(next["audio"][0]["start"], 1);
        assert_eq!(next["timeMarkers"], marked["timeMarkers"]);
        let done = crate::commands::apply(&next, &changed, "markers", &json!({
            "expectedRevision":next["revision"],"operation":"complete",
            "completions":[{"id":"note","requestVersion":request_version}]
        }))?;
        assert!(markers::pending(&done)?.is_empty());
        Ok(())
    }
    #[test]
    fn number_normalization_does_not_allow_changed_audio_or_settings() -> Result<()> {
        let config = decimal_config();
        let mut document = create(&config)?;
        crate::normalize_numbers(&mut document);
        for (field, value) in [
            ("start", json!(0.25)), ("duration", json!(3.5)), ("volume", json!(-3)),
            ("fadeOut", json!(0.5)), ("src", json!("assets/other.wav")),
            ("muted", json!(true)), ("stream", json!("0")),
        ] {
            let mut changed = document.clone();
            changed["audio"][0][field] = value;
            assert!(validate(&changed, &config).unwrap_err().to_string().contains("Standard audio"), "{field}");
        }
        for (field, value) in [("width", 641), ("height", 361), ("duration", 5), ("fps", 24)] {
            let mut changed = document.clone();
            changed["settings"][field] = json!(value);
            assert!(validate(&changed, &config).unwrap_err().to_string().contains(&format!("Standard {field}")));
        }
        Ok(())
    }
    #[test]
    fn marker_requests_are_versioned_without_layers_and_can_be_completed() -> Result<()> {
        let config=config();let document=create(&config)?;
        assert!(document.get("instances").is_none());
        let first=crate::commands::apply(&document,&config,"markers",&json!({"expectedRevision":0,"operation":"upsert","markers":[{"id":"note","label":"Move title","start":1.2,"timeSpace":"project","anchor":{"x":20,"y":30},"onResolve":"delete"}]}))?;
        let changed=crate::commands::apply(&first,&config,"markers",&json!({"expectedRevision":1,"operation":"upsert","markers":[{"id":"note","notes":"Use orange"}]}))?;
        assert_eq!(markers::list(&changed,&config,&json!({}))?["markers"][0]["requestVersion"],2);
        assert!(crate::commands::apply(&changed,&config,"markers",&json!({"expectedRevision":2,"operation":"complete","completions":[{"id":"note","requestVersion":1}]})).is_err());
        let done=crate::commands::apply(&changed,&config,"markers",&json!({"expectedRevision":2,"operation":"complete","completions":[{"id":"note","requestVersion":2}]}))?;
        assert!(markers::pending(&done)?.is_empty());assert!(done.get("instances").is_none());
        let mut history=crate::undo::History::default();history.record(&document,&first,&config,true)?;
        assert_eq!(history.prepare("undo",&first,&config)?.document.get("timeMarkers"),None);
        Ok(())
    }
    #[test]
    fn marker_numbers_are_issued_once_and_never_reused() -> Result<()> {
        let config=config();let document=create(&config)?;
        let marker=|id:&str|json!({"id":id,"label":"Note","start":1,"timeSpace":"project"});
        let first=crate::commands::apply(&document,&config,"markers",&json!({"expectedRevision":0,"operation":"upsert","markers":[marker("a"),marker("b")]}))?;
        assert_eq!((&first["timeMarkers"]["a"]["number"],&first["timeMarkers"]["b"]["number"],&first["markerSequence"]),(&json!(1),&json!(2),&json!(2)));
        let removed=crate::commands::apply(&first,&config,"markers",&json!({"expectedRevision":1,"operation":"remove","ids":["b"]}))?;
        let next=crate::commands::apply(&removed,&config,"markers",&json!({"expectedRevision":2,"operation":"upsert","markers":[marker("c")]}))?;
        assert_eq!(next["timeMarkers"]["c"]["number"],3);
        // Editing keeps the number, and clients cannot choose one.
        let edited=crate::commands::apply(&next,&config,"markers",&json!({"expectedRevision":3,"operation":"upsert","markers":[{"id":"a","notes":"Bigger"}]}))?;
        assert_eq!(edited["timeMarkers"]["a"]["number"],1);
        assert!(crate::commands::apply(&edited,&config,"markers",&json!({"expectedRevision":4,"operation":"upsert","markers":[{"id":"a","number":9}]})).is_err());
        let mut duplicate=edited.clone();duplicate["timeMarkers"]["c"]["number"]=json!(1);
        assert!(validate(&duplicate,&config).is_err());
        // Records saved before numbering are listed with the number they will receive.
        let mut legacy=edited.clone();legacy.as_object_mut().unwrap().remove("markerSequence");
        for record in legacy["timeMarkers"].as_object_mut().unwrap().values_mut(){record.as_object_mut().unwrap().remove("number");}
        validate(&legacy,&config)?;
        let listed=markers::list(&legacy,&config,&json!({}))?;
        let numbers:Vec<_>=listed["markers"].as_array().unwrap().iter().map(|record|record["number"].clone()).collect();
        assert_eq!(numbers,vec![json!(1),json!(2)]);
        let migrated=crate::commands::apply(&legacy,&config,"markers",&json!({"expectedRevision":4,"operation":"upsert","markers":[marker("d")]}))?;
        assert_eq!((&migrated["timeMarkers"]["a"]["number"],&migrated["timeMarkers"]["c"]["number"],&migrated["timeMarkers"]["d"]["number"]),(&json!(1),&json!(2),&json!(3)));
        Ok(())
    }
    #[test]
    fn config_updates_preserve_markers_and_types_cannot_switch() -> Result<()> {
        let config=config();let mut document=create(&config)?;document["title"]=json!("My video");
        let mut changed=config.clone();changed["duration"]=json!(6);
        let next=reconcile(&document,&config,&changed,&[])?;
        assert_eq!(next["settings"]["duration"],6);assert_eq!(next["title"],"My video");
        assert!(reconcile(&document,&config,&json!({"projectType":"pro"}),&[]).is_err());
        document["instances"]=json!({});assert!(validate(&document,&config).is_err());
        for broken in [json!({"version":2,"projectType":"pro","runtimeVersion":999}),json!({"version":3,"projectType":"unknown","runtimeVersion":1}),json!({"version":2,"projectType":"standard"}),json!({"version":3,"projectType":"standard","runtimeVersion":2})] {assert!(project::validate(&broken).is_err());}
        Ok(())
    }
}
