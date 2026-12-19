mod common;
use serde_json::{json, Value};
use mh_edit_kernel::{commands, component, document, selection, undo};

fn fixture() -> (Value, Value, String) {
    common::fixture_with_duration(4)
}

fn paste(document: &Value, schema: &Value, keyframes: Value, time: f64) -> anyhow::Result<Value> {
    common::try_apply(document, schema, "keyframes/selection", json!({
        "operation": "paste", "keyframes": keyframes, "time": time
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

#[test]
fn numeric_selection_moves_in_both_axes_once_and_keeps_offsets() {
    let (schema, document, root) = fixture();
    let snapshots = json!([
        {"instanceId":root,"parameter":"x","offset":0,"value":10,"easing":"ease-in"},
        {"instanceId":root,"parameter":"x","offset":1,"value":17,"easing":"linear"},
        {"instanceId":root,"parameter":"x","offset":3,"value":31,"easing":"linear"},
        {"instanceId":root,"parameter":"progress","offset":2,"value":0.4,"easing":"linear"}
    ]);
    let doc = paste(&document,&schema,snapshots,0.).unwrap();
    let frames = &doc["instances"][&root]["tracks"]["x"]["keyframes"];
    let keys = [0usize,1].map(|i|json!({"instanceId":root,"parameter":"x","keyframeId":frames[i]["id"]}));
    let edit = |delta:f64| common::try_apply(&doc,&schema,"keyframes/selection",json!({"operation":"move","keys":keys,"delta":delta,"valueDelta":-2.5}));
    for delta in [0.,1.] {
        let moved = edit(delta).unwrap();
        let next = &moved["instances"][&root]["tracks"]["x"]["keyframes"];
        for i in [0usize,1] {
            assert_eq!(next[i]["time"].as_f64(),Some(i as f64+delta));
            assert_eq!(next[i]["value"].as_f64(),Some([7.5,14.5][i]));
            assert_eq!(next[i]["id"], frames[i]["id"]);
            assert_eq!(next[i]["easing"], frames[i]["easing"]);
        }
        assert_eq!(next[2],frames[2]);
    }
    assert!(edit(2.).unwrap_err().to_string().contains("collide"));
    let other = &doc["instances"][&root]["tracks"]["progress"]["keyframes"][0];
    let mixed=json!([keys[0],{"instanceId":root,"parameter":"progress","keyframeId":other["id"]}]);
    assert!(common::try_apply(&doc,&schema,"keyframes/selection",json!({"operation":"move","keys":mixed,"delta":0,"valueDelta":1})).is_err());
    assert_eq!(frames[0]["value"],10);
}

#[test]
fn move_two_occurrences_on_reverse_pass_and_preserve_the_forward_pass() {
    let (schema, doc, root) = fixture();
    let keys = json!([
        {"instanceId":root,"parameter":"x","offset":0,"value":20,"easing":"linear"},
        {"instanceId":root,"parameter":"x","offset":0.5,"value":30,"easing":"ease-out"}
    ]);
    let doc = paste(&doc, &schema, keys, 0.5).unwrap();
    let doc = common::remap(&doc, &schema, &root, json!([
        {"id":"a","time":0,"value":0}, {"id":"b","time":2,"value":2}, {"id":"c","time":4,"value":0}
    ]));
    let track = &doc["instances"][&root]["tracks"]["x"];
    let keys = [0usize,1].map(|i|json!({"instanceId":root,"parameter":"x","keyframeId":track["keyframes"][i]["id"],"occurrenceTime":3.5-i as f64*0.5}));
    let request=json!({"operation":"move","keys":keys,"delta":0.25,"valueDelta":4});
    let next=common::apply(&doc,&schema,"keyframes/selection",request.clone());
    let selected = keys.iter().map(|k| (
        k["keyframeId"].as_str().unwrap().to_owned(), k["occurrenceTime"].as_f64().unwrap()
    )).collect();
    let times: Vec<_> = (0..=480).map(|i| i as f64 / 120.).collect();
    for derivative in [false, true] {
        use mh_edit_kernel::time_curve::{preview_plot, project_plot, PlotMove};
        let preview = preview_plot(&doc, &schema, &root, Some("x"), &times, derivative,
            PlotMove { selected: &selected, delta: 0.25, value_delta: 4. }).unwrap();
        let (saved, _) = project_plot(&next, &schema, &root, Some("x"), &times, derivative).unwrap();
        assert_eq!(preview, saved);
    }
    let frames=&next["instances"][&root]["tracks"]["x"]["keyframes"];
    let hits=mh_edit_kernel::time_remap::project_key_times(&next,&schema,&root,&[0.25,0.75],false).unwrap();
    for i in 0..2 {
        let local=0.25+i as f64*0.5;
        assert_eq!(frames[i]["time"].as_f64(),Some(local));
        assert_eq!(frames[i]["value"].as_f64(),Some(24.+i as f64*10.));
        assert_eq!(hits[i].len(),2);
        assert!((hits[i][0].start-local).abs()<1e-8);
        assert!((hits[i][1].start-(4.-local)).abs()<1e-8);
    }
    let mut stale=request;
    stale["keys"][0]["occurrenceTime"]=json!(0.9);
    for delta in [0.25, 0.] {
        stale["delta"] = json!(delta);
        assert!(common::try_apply(&doc,&schema,"keyframes/selection",stale.clone()).is_err());
    }
}

#[test]
fn reverse_keeps_adjacent_curves_and_tracks_ids_through_uneven_spacing() {
    let (schema, document, root) = fixture();
    let snapshots = json!([
        {"instanceId":root,"parameter":"x","offset":0,"value":2,"easing":"ease"},
        {"instanceId":root,"parameter":"x","offset":1,"value":10,"easing":"quad-in"},
        {"instanceId":root,"parameter":"x","offset":1.25,"value":22,"easing":"power4-out"},
        {"instanceId":root,"parameter":"x","offset":3,"value":15,"easing":"smooth"},
        {"instanceId":root,"parameter":"x","offset":4,"value":5,"easing":"linear"}
    ]);
    let before = paste(&document,&schema,snapshots,0.).unwrap();
    let original = before["instances"][&root]["tracks"]["x"]["keyframes"].as_array().unwrap();
    let ids: Vec<_> = original[1..4].iter().rev().map(|k|json!({"instanceId":root,"parameter":"x","keyframeId":k["id"]})).collect();
    let reverse = |doc:&Value, keys:Value| common::try_apply(doc,&schema,"keyframes/selection",json!({"operation":"reverse","keys":keys,"timeSpace":"local"}));
    assert!(reverse(&before,json!([ids[0],ids[2]])).is_err());
    let next = reverse(&before,json!(ids)).unwrap();
    let keys = next["instances"][&root]["tracks"]["x"]["keyframes"].as_array().unwrap();
    assert_eq!(keys[0],original[0]);
    assert_eq!(keys[4],original[4]);
    assert_eq!(keys[1]["id"],original[3]["id"]);
    assert_eq!(keys[2]["time"],2.75);
    assert_eq!(keys[3]["easing"],"smooth");
    for i in 0..=200 {
        let t=1.+i as f64/100.;
        let sample=|frames:&[Value],t| mh_edit_kernel::animation::keyframes(frames,t).unwrap().as_f64().unwrap();
        assert!((sample(keys,t)-sample(original,4.-t)).abs()<1e-8);
    }
    let twice=reverse(&next,json!(ids)).unwrap();
    assert_eq!(twice["instances"],before["instances"]);
}

#[test]
fn reversed_time_slice_mirrors_source_without_rebuilding_its_handles() {
    let (schema, document, root) = fixture();
    let before = common::remap(&document,&schema,&root,json!([
        {"id":"a","time":0,"value":0,"easing":"linear","curveSlice":{"from":0.15,"to":0.65,"scale":0.7,"easing":"ease-in"}},
        {"id":"b","time":1,"value":2,"easing":"ease"},
        {"id":"c","time":4,"value":3,"easing":"smooth"}
    ]));
    let keys: Vec<_> = ["a","b","c"].iter().map(|id|json!({"instanceId":root,"channel":"time-remap","keyframeId":id})).collect();
    let next = common::apply(&before,&schema,"keyframes/selection",json!({"operation":"reverse","keys":keys}));
    for i in 0..=400 {
        let t=i as f64/100.;
        let read=|doc:&Value,t|mh_edit_kernel::time_remap::evaluate(&doc["instances"][&root],t).unwrap();
        assert!((read(&next,t)-read(&before,4.-t)).abs()<1e-6,"{t}");
    }
}
