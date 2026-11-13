use mh_edit_kernel::{document, undo};
use serde_json::{json, Value};

fn fixture() -> (Value, Value) {
    let vectors: Value = serde_json::from_str(include_str!(
        "../../../products/cli/tests/fixtures/domain-contract.json"
    ))
    .unwrap();
    let schema = vectors["schema"].clone();
    let document = document::create(&schema, &json!({})).unwrap();
    (schema, document)
}

#[test]
fn seek_undoes_and_redoes_multiple_edits_as_one_revision() {
    let (schema, mut current) = fixture();
    let mut history = undo::History::default();
    let mut states = Vec::new();
    let mut ids = Vec::new();
    for title in ["One", "Two", "Three"] {
        let mut next = current.clone();
        next["title"] = json!(title);
        next["revision"] = json!(current["revision"].as_u64().unwrap() + 1);
        document::validate(&next, &schema).unwrap();
        history.record(&current, &next, &schema, true).unwrap();
        ids.push(
            history.entries().as_array().unwrap().last().unwrap()["id"]
                .as_str()
                .unwrap()
                .to_owned(),
        );
        current = next;
        states.push(current.clone());
    }
    let revision = current["revision"].as_u64().unwrap();
    let first = history.seek(&ids[0], &current, &schema).unwrap();
    assert_eq!(first["title"], states[0]["title"]);
    assert_eq!(first["revision"], revision + 1);
    assert_eq!(history.read(), json!({"undo":1,"redo":2}));
    let last = history.seek(&ids[2], &first, &schema).unwrap();
    assert_eq!(last["title"], states[2]["title"]);
    assert_eq!(last["revision"], revision + 2);
    assert_eq!(history.read(), json!({"undo":3,"redo":0}));
    assert_eq!(history.seek(&ids[2], &last, &schema).unwrap(), last);
}

#[test]
fn seek_rejects_missing_or_changed_history_without_committing() {
    let (schema, original) = fixture();
    let mut changed = original.clone();
    changed["title"] = json!("One");
    changed["revision"] = json!(1);
    let mut history = undo::History::default();
    history.record(&original, &changed, &schema, true).unwrap();
    let id = history.entries()[0]["id"].as_str().unwrap().to_owned();
    assert!(history.seek("unknown", &changed, &schema).is_err());
    let mut second = changed.clone();
    second["title"] = json!("Two");
    second["revision"] = json!(2);
    history.record(&changed, &second, &schema, true).unwrap();
    let mut third = second.clone();
    third["settings"]["width"] = json!(640);
    third["revision"] = json!(3);
    document::validate(&third, &schema).unwrap();
    history.record(&second, &third, &schema, true).unwrap();
    let mut conflict = third.clone();
    conflict["title"] = json!("External change");
    let snapshot = history.entries();
    // The newest width edit can be undone, but the older title patch conflicts.
    assert!(history.seek(&id, &conflict, &schema).is_err());
    assert_eq!(history.entries(), snapshot);
    assert_eq!(history.read(), json!({"undo":3,"redo":0}));
}
