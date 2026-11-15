use mh_edit_kernel::{commands, document, markers, undo};
use serde_json::{json, Value};

fn fixture() -> (Value, Value) {
    let fixture: Value = serde_json::from_str(include_str!("../../../products/cli/tests/fixtures/domain-contract.json")).unwrap();
    let mut schema = fixture["schema"].clone();
    schema["components"]["root"]["parameters"]["items"]["minItems"] = json!(1);
    schema["components"]["group"] = json!({"parameters":{"leaf":schema["components"]["root"]["parameters"]["child"]}});
    schema["components"]["root"]["parameters"]["group"] = json!({"kind":"component","componentId":"group","label":"Group"});
    let document = document::create(&schema,&json!({})).unwrap();
    (schema,document)
}
fn apply(doc:&Value,schema:&Value,command:&str,mut input:Value)->Value {
    input["expectedRevision"] = doc["revision"].clone();
    commands::apply(doc,schema,command,&input).unwrap()
}
fn fixed(doc:&Value)->String { doc["instances"][doc["rootInstanceId"].as_str().unwrap()]["values"]["child"]["$instance"].as_str().unwrap().into() }

#[test]
fn mixed_selection_removes_legal_items_and_hides_source_owned_and_minimum_items_atomically() {
    let (schema,doc) = fixture(); let root=doc["rootInstanceId"].as_str().unwrap(); let child=fixed(&doc);
    let ids:Vec<_>=doc["instances"][root]["values"]["items"].as_array().unwrap().iter().map(|r|r["$instance"].clone()).collect();
    let next=apply(&doc,&schema,"instances/delete",json!({"instanceIds":[ids[0],child,ids[1]]}));
    assert!(next["instances"].get(ids[0].as_str().unwrap()).is_none());
    assert_eq!(next["instances"][root]["values"]["items"],json!([{"$instance":ids[1]}]));
    assert_eq!(next["instances"][&child]["visible"],false);
    assert_eq!(next["instances"][ids[1].as_str().unwrap()]["visible"],false);
    assert_eq!(markers::pending(&next).unwrap().len(),2);
    assert_eq!(next["revision"],1);
    assert!(doc.get("timeMarkers").is_none());
    assert!(commands::apply(&doc,&schema,"instances/delete",&json!({"instanceIds":[ids[0],root],"expectedRevision":0})).is_err());
}

#[test]
fn ancestor_selection_and_repeated_deletion_do_not_duplicate_requests() {
    let (schema,doc)=fixture();let root=doc["rootInstanceId"].as_str().unwrap();
    let group=doc["instances"][root]["values"]["group"]["$instance"].as_str().unwrap();
    let leaf=doc["instances"][group]["values"]["leaf"]["$instance"].as_str().unwrap();
    let next=apply(&doc,&schema,"instances/delete",json!({"instanceIds":[leaf,group,group]}));
    assert_eq!(markers::pending(&next).unwrap().len(),1);
    assert_eq!(markers::pending(&next).unwrap()[0]["target"]["instanceId"],group);
    let again=apply(&next,&schema,"instances/delete",json!({"instanceIds":[group,leaf]}));
    assert_eq!(again["timeMarkers"],next["timeMarkers"]);
    assert_eq!(again["instances"][leaf],doc["instances"][leaf]);
}

#[test]
fn cancel_preserves_original_hidden_state_and_show_explicitly_cancels() {
    let (schema,doc)=fixture();let child=fixed(&doc);
    for visible in [true,false] {
        let initial=apply(&doc,&schema,"visibility",json!({"instanceId":child,"visible":visible}));
        let pending=apply(&initial,&schema,"instances/delete",json!({"instanceIds":[child]}));
        let marker=markers::pending(&pending).unwrap().remove(0);
        let restored=apply(&pending,&schema,"markers",json!({"operation":"remove","ids":[marker["id"]]}));
        assert_eq!(restored["instances"][&child],initial["instances"][&child]);
        let shown=apply(&pending,&schema,"visibility",json!({"instanceId":child,"visible":true}));
        assert_ne!(shown["instances"][&child]["visible"],false);
        assert!(markers::pending(&shown).unwrap().is_empty());
    }
}

#[test]
fn deletion_requires_actual_removal_and_current_request_version() {
    let (mut schema,doc)=fixture();let child=fixed(&doc);
    let pending=apply(&doc,&schema,"instances/delete",json!({"instanceIds":[child]}));
    let marker=markers::pending(&pending).unwrap().remove(0);
    let completion=json!({"operation":"complete","completions":[{"id":marker["id"],"requestVersion":marker["requestVersion"]}],"expectedRevision":pending["revision"]});
    assert!(commands::apply(&pending,&schema,"markers",&completion).unwrap_err().to_string().contains("Layer still exists"));
    for update in [json!({"intent":null}),json!({"onResolve":"keep"}),json!({"target":{"kind":"instance","instanceId":doc["rootInstanceId"]}})] {
        let mut update=update;update["id"]=marker["id"].clone();
        assert!(commands::apply(&pending,&schema,"markers",&json!({"operation":"upsert","markers":[update],"expectedRevision":pending["revision"]})).is_err());
    }
    let updated=apply(&pending,&schema,"markers",json!({"operation":"upsert","markers":[{"id":marker["id"],"notes":"Remove this instance only"}]}));
    let mut removed=updated.clone();let root=doc["rootInstanceId"].as_str().unwrap();
    schema["components"]["root"]["parameters"].as_object_mut().unwrap().shift_remove("child");
    removed["instances"][root]["values"].as_object_mut().unwrap().shift_remove("child");
    removed["instances"].as_object_mut().unwrap().shift_remove(&child);
    let mut stale=completion;stale["expectedRevision"]=removed["revision"].clone();
    assert!(commands::apply(&removed,&schema,"markers",&stale).unwrap_err().to_string().contains("instruction changed"));
    let completed=apply(&removed,&schema,"markers",json!({"operation":"complete","completions":[{"id":marker["id"],"requestVersion":updated["timeMarkers"][marker["id"].as_str().unwrap()]["requestVersion"]}]}));
    assert!(markers::pending(&completed).unwrap().is_empty());
}

#[test]
fn deletion_and_visibility_are_one_undoable_saved_edit() {
    let (schema,doc)=fixture();let child=fixed(&doc);
    let next=apply(&doc,&schema,"instances/delete",json!({"instanceIds":[child]}));
    let reopened:Value=serde_json::from_str(&next.to_string()).unwrap();
    document::validate(&reopened,&schema).unwrap();
    assert_eq!(markers::pending(&reopened).unwrap(),markers::pending(&next).unwrap());
    let mut history=undo::History::default();history.record(&doc,&next,&schema,true).unwrap();
    let prepared=history.prepare("undo",&next,&schema).unwrap();let restored=prepared.document.clone();history.commit(prepared).unwrap();
    assert_eq!(restored["instances"],doc["instances"]);assert!(restored.get("timeMarkers").is_none());
    let redone=history.prepare("redo",&restored,&schema).unwrap();
    assert_eq!(redone.document["timeMarkers"],next["timeMarkers"]);
    assert_eq!(redone.document["instances"],next["instances"]);
}
