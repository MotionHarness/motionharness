use serde_json::{json, Value};
use mh_edit_kernel::{animation, commands, document, selection};

fn fixture() -> (Value, Value, String) {
    let vectors: Value = serde_json::from_str(include_str!(
        "../../../products/cli/tests/fixtures/domain-contract.json"
    ))
    .unwrap();
    let mut schema = vectors["schema"].clone();
    schema["settings"]["duration"] = json!(8);
    schema["components"]["child"]["parameters"]["x"]["defaultAnimation"] = json!({"keyframes":[
        {"time":0,"value":0,"easing":"ease-in"},{"time":2.7,"value":30,"easing":"linear"},{"time":5.4,"value":100,"easing":"ease-out"}]});
    schema["components"]["root"]["parameters"]["child"]["timing"] = json!({"start":0.8});
    let document = document::create(&schema, &json!({})).unwrap();
    let root = document["rootInstanceId"].as_str().unwrap();
    let id = document["instances"][root]["values"]["child"]["$instance"]
        .as_str()
        .unwrap()
        .to_owned();
    (schema, document, id)
}
fn keys(doc: &Value, schema: &Value, id: &str) -> Value {
    json!(selection::list(doc,schema).unwrap()["keys"].as_array().unwrap().iter().filter(|key| key["instanceId"]==id).map(|key| json!({"instanceId":id,"parameter":key["parameter"],"keyframeId":key["keyframeId"]})).collect::<Vec<_>>())
}
fn scale(doc: &Value, schema: &Value, keys: Value, extra: Value) -> anyhow::Result<Value> {
    let mut request = json!({"operation":"scale","anchor":0.8,"factor":0.5,"keys":keys,"expectedRevision":doc["revision"]});
    request
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    commands::apply(doc, schema, "keyframes/selection", &request)
}
#[test]
fn simultaneous_scale_is_order_independent_and_preserves_values_curves_and_other_tracks() {
    let (schema, doc, id) = fixture();
    let selection = keys(&doc, &schema, &id);
    let next = scale(&doc, &schema, selection.clone(), json!({})).unwrap();
    let mut reversed = selection.clone();
    reversed.as_array_mut().unwrap().reverse();
    assert_eq!(next, scale(&doc, &schema, reversed, json!({})).unwrap());
    let before_keys = doc["instances"][&id]["tracks"]["x"]["keyframes"]
        .as_array()
        .unwrap();
    let after_keys = next["instances"][&id]["tracks"]["x"]["keyframes"]
        .as_array()
        .unwrap();
    for (before, after) in before_keys.iter().zip(after_keys) {
        for key in ["id", "value", "easing"] {
            assert_eq!(before[key], after[key]);
        }
        assert!(
            (after["time"].as_f64().unwrap() - before["time"].as_f64().unwrap() / 2.0).abs() < 1e-9
        );
    }
    for time in [0.0, 0.8, 1.0, 2.0, 3.0, 5.0, 6.2] {
        let mapped = 0.8 + (time - 0.8) / 2.0;
        let a = animation::keyframes(
            before_keys,
            animation::local_time(&doc, &schema, &id, time).unwrap(),
        )
        .unwrap()
        .as_f64()
        .unwrap();
        let b = animation::keyframes(
            after_keys,
            animation::local_time(&next, &schema, &id, mapped).unwrap(),
        )
        .unwrap()
        .as_f64()
        .unwrap();
        assert!((a - b).abs() < 1e-8);
    }
    for (other, instance) in doc["instances"].as_object().unwrap() {
        if *other != id {
            assert_eq!(instance, &next["instances"][other]);
        }
    }
    assert_eq!(doc["settings"], next["settings"]);
    assert_eq!(next["revision"], 1);
    let summary = selection::retiming_summary(&doc, &next, &schema).unwrap();
    assert_eq!(summary["changedKeyframeCount"], 2);
    assert_eq!(summary["changedTrackCount"], 1);
}
#[test]
fn loops_require_full_selection_only_when_their_ranges_are_scaled() {
    let (schema, mut doc, id) = fixture();
    doc["instances"][&id]["tracks"]["x"]["loop"] = json!({"start":0,"end":5.4,"mode":"ping-pong"});
    let all = keys(&doc, &schema, &id);
    let one = json!([all[1]]);
    let next = scale(&doc, &schema, all.clone(), json!({})).unwrap();
    assert_eq!(
        next["instances"][&id]["tracks"]["x"]["loop"],
        doc["instances"][&id]["tracks"]["x"]["loop"]
    );
    let next = scale(&doc, &schema, all, json!({"scaleLoopRanges":true})).unwrap();
    assert_eq!(
        next["instances"][&id]["tracks"]["x"]["loop"],
        json!({"start":0,"end":2.7,"mode":"ping-pong"})
    );
    assert!(scale(&doc, &schema, one, json!({"scaleLoopRanges":true}))
        .unwrap_err()
        .to_string()
        .contains("every key"));
    assert!(animation::is_loop(
        &next["instances"][&id]["tracks"]["x"]["loop"]
    ));
}
#[test]
fn invalid_transform_and_collisions_leave_input_untouched() {
    let (schema, doc, id) = fixture();
    let all = keys(&doc, &schema, &id);
    let before = doc.clone();
    for extra in [
        json!({"factor":0}),
        json!({"factor":-1}),
        json!({"factor":10}),
        json!({"anchor":-100}),
        json!({"scaleLoopRanges":"true"}),
        json!({"factor":1e-12}),
    ] {
        assert!(scale(&doc, &schema, all.clone(), extra).is_err());
        assert_eq!(doc, before);
    }
    let error = scale(&doc, &schema, json!([all[2]]), json!({}))
        .unwrap_err()
        .to_string();
    assert!(error.contains("collide"));
    assert!(error.contains(&id));
    assert!(error.contains(all[1]["keyframeId"].as_str().unwrap()));
    let batch = json!({"expectedRevision":0,"operations":[{"type":"edit","instanceId":doc["rootInstanceId"],"parameter":"title","value":"changed"},{"type":"keyframes/selection","operation":"scale","anchor":0.8,"factor":0.5,"keys":[all[2]]}]});
    assert!(commands::apply(&doc, &schema, "batch", &batch).is_err());
    assert_eq!(doc, before);
}
