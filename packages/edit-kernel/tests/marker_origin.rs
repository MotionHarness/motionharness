use mh_edit_kernel::{commands, document};
use serde_json::{json, Value};

fn fixture() -> (Value, Value) {
    let vectors: Value = serde_json::from_str(include_str!("../../../products/cli/tests/fixtures/domain-contract.json")).unwrap();
    let schema = vectors["schema"].clone();
    let document = document::create(&schema, &json!({})).unwrap();
    (schema, document)
}
fn edit(document: &Value, schema: &Value, actor: &str, update: Value) -> Value {
    commands::apply(document, schema, "markers", &json!({
        "operation":"upsert", "markers":[update], "origin":actor,
        "expectedRevision":document["revision"]
    })).unwrap()
}

#[test]
fn new_cli_annotations_inherit_agent_origin_and_keep_explicit_source_labels() {
    let (schema, document) = fixture();
    let created = edit(&document, &schema, "agent", json!({"id":"a","start":1,"label":"Cue"}));
    assert_eq!(created["timeMarkers"]["a"]["origin"], "agent");
    let named = edit(&created, &schema, "agent", json!({"id":"b","start":2,"label":"Cue","origin":"beat-analysis"}));
    assert_eq!(named["timeMarkers"]["b"]["origin"], "beat-analysis");
}

#[test]
fn studio_adopts_only_changed_agent_annotations_and_agent_edits_keep_human_ownership() {
    let (schema, document) = fixture();
    let created = edit(&document, &schema, "agent", json!({"id":"a","start":1,"label":"Cue"}));
    let unchanged = edit(&created, &schema, "studio", json!({"id":"a","label":"Cue"}));
    assert_eq!(unchanged["timeMarkers"]["a"]["origin"], "agent");
    let human = edit(&unchanged, &schema, "studio", json!({"id":"a","notes":"Make the title bigger"}));
    assert_eq!(human["timeMarkers"]["a"]["origin"], "user");
    let agent = edit(&human, &schema, "agent", json!({"id":"a","start":2}));
    assert_eq!(agent["timeMarkers"]["a"]["origin"], "user");
    assert_eq!(agent["timeMarkers"]["a"]["notes"], "Make the title bigger");
}

#[test]
fn shared_type_rename_keeps_agent_annotations_unadopted() {
    let (schema, document) = fixture();
    let created = edit(&document, &schema, "agent", json!({"id":"a","start":1,"label":"Cue","color":"#169cff"}));
    let renamed = commands::apply(&created, &schema, "markers", &json!({
        "operation":"upsert","markers":[],"types":{"#169cff":"Cut"},
        "origin":"studio","expectedRevision":created["revision"]
    })).unwrap();
    assert_eq!(renamed["timeMarkers"]["a"]["origin"], "agent");
}

#[test]
fn marker_batches_inherit_the_host_actor_for_creation_and_human_adoption() {
    let (schema, document) = fixture();
    let created = commands::apply(&document, &schema, "batch", &json!({
        "origin":"agent", "expectedRevision":document["revision"], "operations":[
            {"type":"markers","operation":"upsert","markers":[{"id":"a","start":1,"label":"Cue"}]}
        ]
    })).unwrap();
    assert_eq!(created["timeMarkers"]["a"]["origin"], "agent");
    let human = commands::apply(&created, &schema, "batch", &json!({
        "origin":"studio", "expectedRevision":created["revision"], "operations":[
            {"type":"markers","operation":"upsert","markers":[{"id":"a","start":2}]}
        ]
    })).unwrap();
    assert_eq!(human["timeMarkers"]["a"]["origin"], "user");
}
