use mh_edit_kernel::{commands, markers, standard};
use serde_json::{json, Value};

fn marked() -> (Value, Value) {
    let schema=json!({"version":3,"projectType":"standard","runtimeVersion":1,"entry":"src/scene.js","width":640,"height":360,"duration":3,"fps":30});
    let doc=standard::create(&schema).unwrap();
    let doc=commands::apply(&doc,&schema,"markers",&json!({"expectedRevision":0,"operation":"upsert","markers":[
        {"id":"pro","label":"Pro","timeSpace":"project","start":1,"anchor":{"x":80,"y":140},"origin":"user","onResolve":"keep","intent":{"kind":"pro-edit","controls":["content"]}},
        {"id":"normal","label":"Change color","start":1,"notes":"Make it orange"}
    ]})).unwrap();
    (schema,doc)
}

#[test]
fn pro_requests_share_markers_and_version_their_intent() {
    let (schema,doc)=marked();
    assert!(doc.get("instances").is_none());
    assert_eq!(markers::pending(&doc).unwrap().len(),2);
    let next=commands::apply(&doc,&schema,"markers",&json!({"expectedRevision":1,"operation":"upsert","markers":[{"id":"pro","intent":{"kind":"pro-edit","controls":["content","animation"]}}]})).unwrap();
    assert_eq!(next["timeMarkers"]["pro"]["requestVersion"],2);
    assert_eq!(next["timeMarkers"]["normal"],doc["timeMarkers"]["normal"]);
    assert!(commands::apply(&next,&schema,"markers",&json!({"expectedRevision":2,"operation":"complete","completions":[{"id":"pro","requestVersion":1}]})).is_err());
    let done=commands::apply(&next,&schema,"markers",&json!({"expectedRevision":2,"operation":"complete","completions":[{"id":"pro","requestVersion":2}]})).unwrap();
    assert_eq!(markers::pending(&done).unwrap().len(),1);
    assert_eq!(done["timeMarkers"]["pro"]["completion"]["requestVersion"],2);
    let reopened=commands::apply(&done,&schema,"markers",&json!({"expectedRevision":3,"operation":"upsert","markers":[{"id":"pro","notes":"Also editable size"}]})).unwrap();
    assert!(reopened["timeMarkers"]["pro"].get("completion").is_none());
}

#[test]
fn intent_cannot_forge_deletion_or_accept_unknown_controls() {
    let (schema,doc)=marked();
    for intent in [json!({"kind":"delete-instance","restoreVisible":true}),json!({"kind":"pro-edit","controls":["unknown"]}),json!({"kind":"pro-edit","controls":["content","content"]}),json!({"kind":"pro-edit","extra":true})] {
        assert!(commands::apply(&doc,&schema,"markers",&json!({"expectedRevision":1,"operation":"upsert","markers":[{"id":"pro","intent":intent}]})).is_err());
    }
}
