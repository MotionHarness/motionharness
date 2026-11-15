use mh_edit_kernel::{api, bake, component, document, normalize_numbers, undo};
use serde_json::{json, Value};

fn vectors() -> Value {
    serde_json::from_str(include_str!(
        "../../../products/cli/tests/fixtures/domain-contract.json"
    ))
    .unwrap()
}
fn fixture() -> (Value, Value) {
    let vectors = vectors();
    let schema = vectors["schema"].clone();
    let document = document::create(&schema, &json!({})).unwrap();
    (schema, document)
}
fn call(input: Value) -> anyhow::Result<Value> {
    api::execute(&input).map(|mut value| {
        normalize_numbers(&mut value);
        value
    })
}
fn renamed(document: &Value, title: &str) -> Value {
    let mut next = document.clone();
    next["title"] = json!(title);
    next["revision"] = json!(document["revision"].as_u64().unwrap() + 1);
    next
}
fn record(handle: &Value, before: &Value, after: &Value, schema: &Value) {
    call(json!({"operation":"historyRecord","handle":handle,"before":before,"after":after,"schema":schema,"studio":true})).unwrap();
}

#[test]
fn history_handles_match_native_undo_redo_and_seek() {
    let (schema, original) = fixture();
    let handle = call(json!({"operation":"historyCreate"})).unwrap();
    let mut native = undo::History::default();
    let one = renamed(&original, "One");
    let two = renamed(&one, "Two");
    record(&handle, &original, &one, &schema);
    record(&handle, &one, &two, &schema);
    native.record(&original, &one, &schema, true).unwrap();
    native.record(&one, &two, &schema, true).unwrap();

    let read = call(json!({"operation":"historyRead","handle":handle})).unwrap();
    assert_eq!(read["undoHistory"], native.read());
    assert_eq!(read["editHistory"].as_array().unwrap().len(), 2);
    assert_eq!(read["editHistory"][1]["label"], "重命名工程");

    let undone = call(json!({"operation":"historyStep","handle":handle,"direction":"undo","document":two,"schema":schema})).unwrap();
    let prepared = native.prepare("undo", &two, &schema).unwrap();
    assert_eq!(undone, prepared.document);
    native.commit(prepared).unwrap();
    assert_eq!(undone["title"], "One");
    assert_eq!(undone["revision"], 3);
    assert_eq!(call(json!({"operation":"historyRead","handle":handle})).unwrap()["undoHistory"], json!({"undo":1,"redo":1}));

    let redone = call(json!({"operation":"historyStep","handle":handle,"direction":"redo","document":undone,"schema":schema})).unwrap();
    assert_eq!(redone["title"], "Two");
    assert_eq!(redone["revision"], 4);

    let first = call(json!({"operation":"historyRead","handle":handle})).unwrap()["editHistory"][0]["id"].clone();
    let sought = call(json!({"operation":"historySeek","handle":handle,"id":first,"document":redone,"schema":schema})).unwrap();
    assert_eq!(sought["title"], "One");
    assert_eq!(sought["revision"], 5);
    assert_eq!(call(json!({"operation":"historyRead","handle":handle})).unwrap()["undoHistory"], json!({"undo":1,"redo":1}));

    // A failed step leaves the history unchanged.
    let error = call(json!({"operation":"historyStep","handle":handle,"direction":"redo","document":original,"schema":schema})).unwrap_err();
    assert!(error.to_string().contains("Undo target changed"), "{error}");
    assert_eq!(call(json!({"operation":"historyRead","handle":handle})).unwrap()["undoHistory"], json!({"undo":1,"redo":1}));

    call(json!({"operation":"historyClear","handle":handle})).unwrap();
    assert_eq!(call(json!({"operation":"historyRead","handle":handle})).unwrap()["undoHistory"], json!({"undo":0,"redo":0}));
    call(json!({"operation":"historyDispose","handle":handle})).unwrap();
    assert!(call(json!({"operation":"historyRead","handle":handle})).is_err());
    assert!(call(json!({"operation":"historyStep","handle":handle,"direction":"undo","document":original,"schema":schema})).is_err());
}

#[test]
fn cloned_history_is_independent_and_agent_edits_drop_overlapping_entries() {
    let (schema, original) = fixture();
    let handle = call(json!({"operation":"historyCreate"})).unwrap();
    let one = renamed(&original, "One");
    record(&handle, &original, &one, &schema);
    let copy = call(json!({"operation":"historyClone","handle":handle})).unwrap();
    assert_ne!(copy, handle);
    let two = renamed(&one, "Agent");
    call(json!({"operation":"historyRecord","handle":copy,"before":one,"after":two,"schema":schema,"studio":false})).unwrap();
    assert_eq!(call(json!({"operation":"historyRead","handle":copy})).unwrap()["undoHistory"], json!({"undo":0,"redo":0}));
    assert_eq!(call(json!({"operation":"historyRead","handle":handle})).unwrap()["undoHistory"], json!({"undo":1,"redo":0}));
    assert_eq!(call(json!({"operation":"historyRetainedAssets","handle":handle})).unwrap(), json!(undo_assets(&original, &one, &schema)));
    assert!(call(json!({"operation":"historyEstimatedMemory","handle":handle})).unwrap().as_u64().unwrap() > 0);
    assert!(call(json!({"operation":"historyStep","handle":handle,"direction":"sideways","document":one,"schema":schema})).is_err());
    assert!(call(json!({"operation":"historySeek","handle":handle,"id":"","document":one,"schema":schema})).is_err());
    assert!(call(json!({"operation":"historyRead","handle":-1})).is_err());
    for handle in [handle, copy] {
        call(json!({"operation":"historyDispose","handle":handle})).unwrap();
    }
}
fn undo_assets(before: &Value, after: &Value, schema: &Value) -> Vec<Value> {
    let mut history = undo::History::default();
    history.record(before, after, schema, true).unwrap();
    history.retained_assets()
}

#[test]
fn marker_completion_history_is_exposed() {
    let (schema, original) = fixture();
    let handle = call(json!({"operation":"historyCreate"})).unwrap();
    // Not a marker-only change, so the native rule records nothing.
    let one = renamed(&original, "One");
    call(json!({"operation":"historyRecordMarkerCompletion","handle":handle,"before":original,"after":one,"schema":schema})).unwrap();
    assert_eq!(call(json!({"operation":"historyRead","handle":handle})).unwrap()["undoHistory"], json!({"undo":0,"redo":0}));
    call(json!({"operation":"historyDispose","handle":handle})).unwrap();
}

#[test]
fn component_apply_matches_native_cases() {
    let vectors = vectors();
    let (document, schema) = (&vectors["document"], &vectors["schema"]);
    for case in vectors["componentCases"].as_array().unwrap() {
        let native = component::apply(document, schema, &case["request"], &case["commands"], case["control"].as_str());
        let wasm = call(json!({"operation":"componentApply","document":document,"schema":schema,"request":case["request"],"operations":case["commands"],"control":case["control"]}));
        match native {
            Ok(mut native) => {
                normalize_numbers(&mut native);
                let wasm = wasm.unwrap();
                // Generated identities differ between calls; compare shape.
                assert_eq!(wasm["revision"], native["revision"], "{case}");
                assert_eq!(wasm["instances"].as_object().unwrap().len(), native["instances"].as_object().unwrap().len(), "{case}");
            }
            Err(_) => assert!(wasm.is_err(), "component rejection: {case}"),
        }
    }
    let control = vectors["componentCases"].as_array().unwrap().iter().find(|case| case["control"].is_string()).unwrap();
    assert!(call(json!({"operation":"componentApply","document":document,"schema":schema,"request":control["request"],"operations":control["commands"],"control":7})).is_err());
}

#[test]
fn bake_plan_and_apply_match_native_cases() {
    let vectors = vectors();
    let (document, schema) = (&vectors["document"], &vectors["schema"]);
    for case in vectors["bakeCases"].as_array().unwrap() {
        let applied = call(json!({"operation":"bakeApply","document":document,"schema":schema,"request":case["request"],"samples":case["samples"]}));
        if case.get("error").is_some() {
            assert!(applied.is_err(), "bake rejection: {case}");
            assert!(bake::apply(document, schema, &case["request"], &case["samples"]).is_err());
            continue;
        }
        let times = call(json!({"operation":"bakePlan","document":document,"schema":schema,"request":case["request"]})).unwrap();
        assert_eq!(times, case["times"]);
        let applied = applied.unwrap();
        assert_eq!(applied["revision"], case["result"]["revision"]);
        let target = &case["request"]["targets"][0];
        let id = target["instanceId"].as_str().unwrap();
        let parameter = schema["components"][document["instances"][id]["componentId"].as_str().unwrap()]["outputs"][target["output"].as_str().unwrap()]["parameter"].as_str().unwrap();
        let values = |document: &Value| document["instances"][id]["tracks"][parameter]["keyframes"].as_array().unwrap().iter().map(|key| (key["time"].clone(), key["value"].clone())).collect::<Vec<_>>();
        assert_eq!(values(&applied), values(&case["result"]), "{case}");
    }
}
