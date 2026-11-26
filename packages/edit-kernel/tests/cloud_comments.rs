use mh_edit_kernel::{commands, document};
use serde_json::{json, Value};

fn fixture() -> (Value, Value) {
    let vectors: Value = serde_json::from_str(include_str!("../../../products/cli/tests/fixtures/domain-contract.json")).unwrap();
    let schema = vectors["schema"].clone();
    let document = document::create(&schema, &json!({})).unwrap();
    (schema, document)
}
fn markers(document: &Value, schema: &Value, request: Value) -> anyhow::Result<Value> {
    let mut request = request;
    request["expectedRevision"] = document["revision"].clone();
    commands::apply(document, schema, "markers", &request)
}
fn comment() -> Value {
    json!({"id":"c1","label":"客户 A","notes":"标题太快","start":3,"end":5,
        "anchor":{"x":40,"y":60,"width":200,"height":80},"onResolve":"keep",
        "cloud":{"commentId":"Ab3dEf7h","buildNumber":4}})
}

#[test]
fn cloud_source_round_trips_and_survives_studio_edits() {
    let (schema, doc) = fixture();
    let pulled = markers(&doc, &schema, json!({"operation":"upsert","origin":"studio","markers":[comment()]})).unwrap();
    assert_eq!(pulled["timeMarkers"]["c1"]["cloud"], json!({"commentId":"Ab3dEf7h","buildNumber":4}));
    let edited = markers(&pulled, &schema, json!({"operation":"upsert","origin":"studio","markers":[{"id":"c1","notes":"标题再慢一点"}]})).unwrap();
    assert_eq!(edited["timeMarkers"]["c1"]["cloud"], pulled["timeMarkers"]["c1"]["cloud"]);
    let cleared = markers(&edited, &schema, json!({"operation":"upsert","markers":[{"id":"c1","cloud":null}]})).unwrap();
    assert!(cleared["timeMarkers"]["c1"].get("cloud").is_none());
}

#[test]
fn kept_completion_retains_the_cloud_source_and_summary() {
    let (schema, doc) = fixture();
    let pulled = markers(&doc, &schema, json!({"operation":"upsert","markers":[comment()]})).unwrap();
    let version = pulled["timeMarkers"]["c1"]["requestVersion"].clone();
    let done = markers(&pulled, &schema, json!({"operation":"complete","origin":"agent",
        "completions":[{"id":"c1","requestVersion":version,"summary":"标题入场放慢到 0.8 秒"}]})).unwrap();
    let marker = &done["timeMarkers"]["c1"];
    assert_eq!(marker["cloud"]["commentId"], "Ab3dEf7h");
    assert_eq!(marker["completion"]["summary"], "标题入场放慢到 0.8 秒");
}

#[test]
fn malformed_cloud_sources_are_rejected() {
    let (schema, doc) = fixture();
    for cloud in [
        json!("Ab3dEf7h"),
        json!({"commentId":"Ab3dEf7h"}),
        json!({"buildNumber":1}),
        json!({"commentId":"","buildNumber":1}),
        json!({"commentId":"bad id","buildNumber":1}),
        json!({"commentId":"a".repeat(65),"buildNumber":1}),
        json!({"commentId":"Ab3dEf7h","buildNumber":0}),
        json!({"commentId":"Ab3dEf7h","buildNumber":1.5}),
        json!({"commentId":"Ab3dEf7h","buildNumber":1,"author":"x"}),
    ] {
        let mut marker = comment();
        marker["cloud"] = cloud.clone();
        assert!(markers(&doc, &schema, json!({"operation":"upsert","markers":[marker]})).is_err(), "accepted {cloud}");
    }
}
