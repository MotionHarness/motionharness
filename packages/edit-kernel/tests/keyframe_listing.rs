use mh_edit_kernel::{animation, commands, document, selection, time_remap};
use serde_json::{json, Value};

fn fixture() -> (Value, Value, String, String) {
    let vectors: Value = serde_json::from_str(include_str!(
        "../../../products/cli/tests/fixtures/domain-contract.json"
    ))
    .unwrap();
    let schema = vectors["schema"].clone();
    let doc = document::create(&schema, &json!({})).unwrap();
    let root = doc["rootInstanceId"].as_str().unwrap().to_owned();
    let child = doc["instances"][&root]["values"]["child"]["$instance"]
        .as_str()
        .unwrap()
        .to_owned();
    (schema, doc, root, child)
}
fn keyframe_root(mut doc: Value, schema: &Value, root: &str) -> Value {
    for (parameter, value) in [("x", 10.0), ("progress", 0.5)] {
        doc = commands::apply(&doc, schema, "keyframe/set", &json!({"expectedRevision":doc["revision"],"instanceId":root,"parameter":parameter,"time":1,"timeSpace":"local","value":value})).unwrap();
    }
    doc
}

// Independent public clock/projection calls keep the uncached semantics used
// by edit commands. Check all rows after the listing reuses its query context.
fn assert_positions(doc: &Value, schema: &Value) {
    let listed = selection::list(doc, schema).unwrap();
    for row in listed["keys"]
        .as_array()
        .unwrap()
        .iter()
    {
        let reference = row;
        let id = reference["instanceId"].as_str().unwrap();
        let input = reference["channel"] == "time-remap";
        let local = row["localTime"].as_f64().unwrap();
        if time_remap::mapped_path(doc, schema, id, input).unwrap() {
            let ranges = time_remap::project_intervals_window(
                doc,
                schema,
                id,
                time_remap::Interval {
                    start: local,
                    end: local,
                },
                input,
                false,
            )
            .unwrap();
            let expected = if ranges.len() == 1 && ranges[0].start == ranges[0].end {
                json!(ranges[0].start)
            } else {
                Value::Null
            };
            assert_eq!(row["time"].as_f64(), expected.as_f64());
            let actual = row["occurrences"].as_array().unwrap();
            assert_eq!(actual.len(), ranges.len());
            for (actual, expected) in actual.iter().zip(ranges) {
                assert_eq!(actual["start"].as_f64(), Some(expected.start));
                assert_eq!(actual["end"].as_f64(), Some(expected.end));
                assert_eq!(actual["startInclusive"], !expected.start_open);
                assert_eq!(actual["endInclusive"], !expected.end_open);
            }
        } else {
            let zero = if input {
                time_remap::input_time(doc, schema, id, 0.0).unwrap()
            } else {
                animation::local_time(doc, schema, id, 0.0).unwrap()
            };
            assert_eq!(row["time"].as_f64(), Some(local - zero));
            assert!(row.get("occurrences").is_none());
        }
    }
}

#[test]
fn listing_preserves_linear_offsets_and_does_not_retain_an_old_query() {
    let (schema, mut doc, root, child) = fixture();
    doc = keyframe_root(doc, &schema, &root);
    doc["instances"][&root]["timing"] = json!({"start":1.25,"offset":-0.3});
    doc["instances"][&child]["timing"] = json!({"start":0.25,"offset":1.75});
    assert_positions(&doc, &schema);
    let before = selection::list(&doc, &schema).unwrap();
    doc["instances"][&child]["timing"]["offset"] = json!(2.125);
    assert_positions(&doc, &schema);
    assert_ne!(selection::list(&doc, &schema).unwrap(), before);
}

#[test]
fn listing_preserves_nested_holds_reversals_time_channels() {
    let (schema, mut doc, root, child) = fixture();
    doc = keyframe_root(doc, &schema, &root);
    let track = doc["instances"][&child]["tracks"]
        .as_object()
        .unwrap()
        .keys()
        .next()
        .unwrap()
        .clone();
    let keys = doc["instances"][&child]["tracks"][&track]["keyframes"]
        .as_array()
        .unwrap();
    let references = keys
        .iter()
        .map(|key| json!({"instanceId":child,"parameter":track,"keyframeId":key["id"]}))
        .collect::<Vec<_>>();
    if references.len() > 1 {
        doc["instances"][&child]["tracks"][&track]["loop"] =
            json!({"start":0,"end":1,"mode":"repeat"});
    }
    for (id, points) in [
        (
            root.as_str(),
            json!([{"time":0,"value":0},{"time":1,"value":2},{"time":2,"value":2},{"time":3,"value":0}]),
        ),
        (
            child.as_str(),
            json!([{"time":0,"value":0},{"time":1,"value":1,"easing":"step-end"},{"time":2,"value":0}]),
        ),
    ] {
        doc = commands::apply(&doc, &schema, "time-remap", &json!({"expectedRevision":doc["revision"],"instanceId":id,"remap":{"keyframes":points}})).unwrap();
    }
    assert_positions(&doc, &schema);
    assert!(selection::list(&doc, &schema).unwrap().get("groups").is_none());
}
