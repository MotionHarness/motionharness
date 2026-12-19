#![allow(dead_code)]

use mh_edit_kernel::{commands, document};
use serde_json::{json, Value};

pub fn vectors() -> Value {
    serde_json::from_str(include_str!(
        "../../../../products/cli/tests/fixtures/domain-contract.json"
    ))
    .unwrap()
}

pub fn schema() -> Value {
    vectors()["schema"].clone()
}

pub fn fixture() -> (Value, Value) {
    let schema = schema();
    let document = document::create(&schema, &json!({})).unwrap();
    (schema, document)
}

pub fn fixture_with_duration(duration: u64) -> (Value, Value, String) {
    let mut schema = schema();
    schema["settings"]["duration"] = json!(duration);
    let document = document::create(&schema, &json!({})).unwrap();
    let root = document["rootInstanceId"].as_str().unwrap().to_owned();
    (schema, document, root)
}

pub fn try_apply(
    doc: &Value,
    schema: &Value,
    command: &str,
    mut input: Value,
) -> anyhow::Result<Value> {
    input["expectedRevision"] = doc["revision"].clone();
    commands::apply(doc, schema, command, &input)
}

pub fn apply(doc: &Value, schema: &Value, command: &str, input: Value) -> Value {
    try_apply(doc, schema, command, input).unwrap()
}

pub fn remap(doc: &Value, schema: &Value, id: &str, points: Value) -> Value {
    apply(
        doc,
        schema,
        "time-remap",
        json!({"instanceId":id,"remap":{"keyframes":points}}),
    )
}
