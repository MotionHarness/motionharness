use serde_json::{json, Value};
use mh_edit_kernel::{commands, component, document, selection, undo};

fn fixture() -> (Value, Value, String) {
    let vectors: Value = serde_json::from_str(include_str!(
        "../../../products/cli/tests/fixtures/domain-contract.json"
    )).unwrap();
    let mut schema = vectors["schema"].clone();
    schema["settings"]["duration"] = json!(4);
    let document = document::create(&schema, &json!({})).unwrap();
    let root = document["rootInstanceId"].as_str().unwrap().to_owned();
    (schema, document, root)
}

fn paste(document: &Value, schema: &Value, keyframes: Value, time: f64) -> anyhow::Result<Value> {
    commands::apply(document, schema, "keyframes/selection", &json!({
        "operation": "paste", "keyframes": keyframes, "time": time,
        "expectedRevision": document["revision"]
    }))
}

#[test]
fn snapshots_restore_independent_keys_and_loops_without_source_keys_and_roundtrip_undo() {
    let (schema, document, root) = fixture();
    let snapshots = json!([
        {"instanceId":root,"parameter":"x","offset":0,"value":17,"easing":"ease-in","loop":{"start":0,"end":2,"mode":"repeat"}},
        {"instanceId":root,"parameter":"progress","offset":0,"value":0.4,"easing":"step-end"}
    ]);
    let next = paste(&document, &schema, snapshots.clone(), 2.0).unwrap();
    let x = &next["instances"][&root]["tracks"]["x"]["keyframes"][0];
    let progress = &next["instances"][&root]["tracks"]["progress"]["keyframes"][0];
    assert_eq!(x["value"], 17);
    assert_eq!(x["time"], 2);
    assert_eq!(x["easing"], "ease-in");
    assert_ne!(x["id"], progress["id"]);
    assert_eq!(next["instances"][&root]["tracks"]["x"]["loop"], snapshots[0]["loop"]);
    let mut history = undo::History::default();
    history.record(&document, &next, &schema, true).unwrap();
    let restored = history.prepare("undo", &next, &schema).unwrap();
    assert_eq!(restored.document["instances"], document["instances"]);
    let undo_document = restored.document.clone();
    history.commit(restored).unwrap();
    assert_eq!(history.prepare("redo", &undo_document, &schema).unwrap().document["instances"], next["instances"]);
}

#[test]
fn native_time_keys_precede_parameter_placement_and_collisions_are_atomic() {
    let (schema, document, root) = fixture();
    let snapshots = json!([
        {"instanceId":root,"parameter":"x","offset":0.5,"value":17,"easing":"linear"},
        {"instanceId":root,"channel":"time-remap","offset":0,"value":0,"easing":"linear"},
        {"instanceId":root,"channel":"time-remap","offset":1,"value":2,"easing":"linear"}
    ]);
    let next = paste(&document, &schema, snapshots, 0.0).unwrap();
    assert_eq!(next["instances"][&root]["timeRemap"]["keyframes"].as_array().unwrap().len(), 2);
    assert_eq!(next["instances"][&root]["tracks"]["x"]["keyframes"][0]["time"], 1);
    let before = next.clone();
    let snapshot = json!({"instanceId":root,"parameter":"x","offset":0,"value":9,"easing":"linear"});
    assert!(paste(&next, &schema, json!([snapshot.clone()]), 0.5).unwrap_err().to_string().contains("collide"));
    assert_eq!(next, before);
    assert!(paste(&document, &schema, json!([snapshot.clone(),snapshot.clone()]), 0.5).is_err());
    let mut invalid = snapshot.clone(); invalid["offset"] = json!(-1);
    assert!(paste(&document, &schema, json!([invalid]), 1.0).is_err());
    let mut invalid = snapshot; invalid.as_object_mut().unwrap().remove("easing");
    assert!(paste(&document, &schema, json!([invalid]), 1.0).is_err());
}

#[test]
fn paste_checks_component_control_destinations_without_requiring_source_ids() {
    let (schema, document, root) = fixture();
    let child = document["instances"][&root]["values"]["child"]["$instance"].as_str().unwrap();
    let request = json!({"instanceId":root,"time":0,"expectedRevision":document["revision"]});
    let operation = json!({"type":"keyframes/selection","operation":"paste","time":2.25,
        "keyframes":[{"instanceId":child,"parameter":"x","offset":0,"value":4,"easing":"linear"}]});
    let next = component::apply(&document, &schema, &request, &json!([operation.clone()]), Some("children")).unwrap();
    assert!(selection::list(&next, &schema).unwrap()["keys"].as_array().unwrap().iter()
        .any(|key|key["instanceId"]==child && key["value"]==4 && key["time"]==2.25));
    let mut outside = operation.clone();
    outside["keyframes"][0]["instanceId"] = document["instances"][&root]["values"]["items"][0]["$instance"].clone();
    assert!(component::apply(&document,&schema,&request,&json!([outside]),Some("children")).unwrap_err().to_string().contains("scope"));
    let mut own_time = operation;
    own_time["keyframes"] = json!([{"instanceId":root,"channel":"time-remap","offset":0,"value":0,"easing":"linear"}]);
    assert!(component::apply(&document,&schema,&request,&json!([own_time]),Some("children")).unwrap_err().to_string().contains("own instance timing"));
}

#[test]
fn time_key_paste_and_selection_cannot_bypass_timing_contract() {
    let (mut schema, mut document, root) = fixture();
    let child=document["instances"][&root]["values"]["child"]["$instance"].as_str().unwrap().to_owned();
    schema["components"]["root"]["parameters"]["child"]["editableTiming"]=json!(false);
    let error=paste(&document,&schema,json!([{"instanceId":child,"channel":"time-remap","offset":0,"value":1,"easing":"linear"}]),0.5).unwrap_err().to_string();
    assert!(error.contains("editableTiming"),"{error}");
    document["version"]=json!(2);
    document["instances"][&child]["timeRemap"]=json!({"keyframes":[{"id":"locked-key","time":0,"value":0,"easing":"linear"}]});
    let error=commands::apply(&document,&schema,"keyframes/selection",&json!({"operation":"remove","keys":[{"instanceId":child,"channel":"time-remap","keyframeId":"locked-key"}],"expectedRevision":document["revision"]})).unwrap_err().to_string();
    assert!(error.contains("editableTiming"),"{error}");
}

#[test]
fn removed_grouping_requests_and_metadata_are_rejected() {
    let (schema, mut doc, root) = fixture();
    let snapshot = json!({"instanceId":root,"parameter":"x","offset":0,"value":1,"easing":"linear"});
    doc = paste(&doc, &schema, json!([snapshot.clone()]), 1.0).unwrap();
    let key = json!({"instanceId":root,"parameter":"x","keyframeId":doc["instances"][&root]["tracks"]["x"]["keyframes"][0]["id"]});
    let before = doc.clone();
    for operation in ["group", "ungroup"] {
        assert!(commands::apply(&doc, &schema, "keyframes/selection", &json!({"operation":operation,"keys":[key.clone()],"expectedRevision":doc["revision"]})).unwrap_err().to_string().contains("Unknown keyframe selection operation"));
    }
    assert!(selection::resolve(&doc, &schema, &json!({"groupIds":["old"]})).is_err());
    let mut legacy = snapshot; legacy["groupId"] = json!("old");
    assert!(paste(&doc, &schema, json!([legacy]), 2.0).unwrap_err().to_string().contains("Unknown keyframe snapshot field"));
    assert_eq!(doc, before);
    doc["instances"][&root]["tracks"]["x"]["keyframes"][0]["groupId"] = json!("old");
    assert!(document::validate(&doc, &schema).unwrap_err().to_string().contains("Unknown keyframe field"));
}
