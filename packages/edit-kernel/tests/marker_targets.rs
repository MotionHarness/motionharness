use mh_edit_kernel::{commands, document, markers};
use serde_json::{json, Value};

fn fixture() -> (Value, Value) {
    let fixture: Value = serde_json::from_str(include_str!("../../../products/cli/tests/fixtures/domain-contract.json")).unwrap();
    let schema = fixture["schema"].clone();
    let document = document::create(&schema, &json!({})).unwrap();
    (schema, document)
}
fn edit(document: &Value, schema: &Value, input: Value) -> Value {
    let mut input = input;
    input["expectedRevision"] = document["revision"].clone();
    commands::apply(document, schema, "markers", &input).unwrap()
}

#[test]
fn marker_history_tracks_completed_versions_and_undoes_with_confirmation() {
    let (schema, document) = fixture();
    let enabled = edit(&document, &schema, json!({"operation":"history-settings","enabled":true}));
    let request = edit(&enabled, &schema, json!({"operation":"upsert","markers":[
        {"id":"note","timeSpace":"none","label":"First draft","onResolve":"keep"},
        {"id":"discarded","timeSpace":"none","label":"Cancelled request","onResolve":"delete"}
    ]}));
    let cancelled = edit(&request, &schema, json!({"operation":"remove","ids":["discarded"]}));
    assert!(cancelled.get("markerHistory").is_none());

    let first = json!({"id":"note","requestVersion":request["timeMarkers"]["note"]["requestVersion"],"summary":"First result"});
    let confirm = |item: &Value| json!({"operation":"complete","completions":[item]});
    let completed = edit(&cancelled, &schema, confirm(&first));
    let entries = completed["markerHistory"].as_object().unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries.values().next().unwrap()["summary"], "First result");
    assert_eq!(edit(&completed, &schema, confirm(&first))["markerHistory"], completed["markerHistory"]);

    let mut undo = mh_edit_kernel::undo::History::default();
    undo.record_marker_completion(&cancelled, &completed, &schema).unwrap();
    let undone = undo.prepare("undo", &completed, &schema).unwrap();
    assert!(undone.document.get("markerHistory").is_none());
    assert_eq!(undone.document["timeMarkers"], cancelled["timeMarkers"]);
    let restored = undone.document.clone();
    undo.commit(undone).unwrap();
    assert_eq!(undo.prepare("redo", &restored, &schema).unwrap().document["markerHistory"], completed["markerHistory"]);

    let reopened = edit(&completed, &schema, json!({"operation":"upsert","markers":[{"id":"note","label":"Second draft"}]}));
    let mut stale = confirm(&first);
    stale["expectedRevision"] = reopened["revision"].clone();
    assert!(commands::apply(&reopened, &schema, "markers", &stale).is_err());
    let second = json!({"id":"note","requestVersion":reopened["timeMarkers"]["note"]["requestVersion"],"summary":"Second result"});
    let completed_again = edit(&reopened, &schema, confirm(&second));
    let entries = completed_again["markerHistory"].as_object().unwrap();
    let labels: Vec<_> = entries.values().map(|entry| entry["label"].as_str().unwrap()).collect();
    assert_eq!(labels, ["First draft", "Second draft"]);
    assert!(markers::pending(&completed_again).unwrap().is_empty());
}

#[test]
fn unpositioned_requests_keep_one_versioned_progress_note_without_completing() {
    let standard = json!({"version":3,"projectType":"standard","runtimeVersion":1,"entry":"src/scene.js","width":640,"height":360,"duration":4,"fps":30});
    for (schema, document) in [fixture(), (standard.clone(), mh_edit_kernel::standard::create(&standard).unwrap())] {
        let doc = edit(&document, &schema, json!({"operation":"upsert","markers":[
            {"id":"note","timeSpace":"none","label":"Whole project","notes":"Check titles and credits","onResolve":"delete"}
        ]}));
        let version = doc["timeMarkers"]["note"]["requestVersion"].clone();
        let listed = markers::list(&doc, &schema, &json!({})).unwrap();
        let marker = &listed["markers"][0];
        assert_eq!(marker["occurrences"], json!([]));
        assert!(["start","target","anchor","screenshot"].iter().all(|key| marker.get(key).is_none()));
        assert!(commands::apply(&doc, &schema,"markers",&json!({"operation":"upsert","expectedRevision":doc["revision"],"markers":[{"id":"note","start":0}]})).is_err());
        let first = edit(&doc, &schema, json!({"operation":"progress","id":"note","requestVersion":version,"summary":"Titles checked; credits remaining"}));
        let updated = edit(&first, &schema, json!({"operation":"progress","id":"note","requestVersion":version,"summary":"Reviewing credit placement"}));
        let [pending]: [_; 1] = markers::pending(&updated).unwrap().try_into().unwrap();
        assert_eq!(pending["notes"], "Check titles and credits");
        assert_eq!(pending["agentComment"], "Reviewing credit placement");
        assert_eq!(pending["requestVersion"], version);
        assert!(pending.get("completion").is_none());
        let changed = edit(&updated, &schema, json!({"operation":"upsert","markers":[{"id":"note","notes":"Use smaller labels"}]}));
        assert!(changed["timeMarkers"]["note"].get("agentComment").is_none());
        let stale = commands::apply(&changed, &schema,"markers",&json!({"operation":"progress","expectedRevision":changed["revision"],"id":"note","requestVersion":version,"summary":"Obsolete progress"})).unwrap_err();
        assert!(stale.to_string().contains("instruction changed"));
    }
}

#[test]
fn agent_decision_is_opt_in_and_progress_does_not_change_default_removal() {
    let (schema, document) = fixture();
    let doc = edit(&document, &schema, json!({"operation":"upsert","markers":[
        {"id":"keep","timeSpace":"none","label":"Leave a review note","onResolve":"delete"},
        {"id":"remove","timeSpace":"none","label":"A verified change","onResolve":"delete"},
        {"id":"always","timeSpace":"none","label":"Always keep","onResolve":"keep"}
    ]}));
    let version = &doc["timeMarkers"]["keep"]["requestVersion"];
    let doc = edit(&doc,&schema,json!({"operation":"progress","id":"keep","requestVersion":version,"summary":"Working on it"}));
    let apply = |doc: &Value, mut req: Value, agent_decides| {
        req["expectedRevision"] = doc["revision"].clone();
        commands::apply_with_marker_policy(doc,&schema,"markers",&req,&mut Vec::new(),agent_decides)
    };
    let ordinary = json!({"operation":"complete","completions":[{"id":"keep","requestVersion":version,"summary":"Updated and checked"}]});
    assert!(apply(&doc,ordinary.clone(),false).unwrap()["timeMarkers"].get("keep").is_none());
    let opted_in = json!({"operation":"complete","completions":[
        {"id":"keep","requestVersion":version,"summary":"Updated and checked"},
        {"id":"remove","requestVersion":version,"decision":"delete"},
        {"id":"always","requestVersion":version}
    ]});
    assert!(apply(&doc,opted_in.clone(),false).unwrap_err().to_string().contains("decisions are off"));
    let done = apply(&doc,opted_in,true).unwrap();
    assert_eq!(done["timeMarkers"]["keep"]["completion"]["summary"],"Updated and checked");
    assert!(done["timeMarkers"]["keep"].get("agentComment").is_none());
    assert!(done["timeMarkers"]["always"]["completion"].is_object());
    assert!(done["timeMarkers"].get("remove").is_none());
    assert_eq!(apply(&done,ordinary,false).unwrap()["timeMarkers"],done["timeMarkers"]);
}

#[test]
fn timing_annotations_read_native_clip_time_and_speed_curve_without_fake_parameters() {
    let (schema,document)=fixture();
    let id=document["rootInstanceId"].as_str().unwrap();
    let doc=edit(&document,&schema,json!({"operation":"upsert","markers":[{
        "id":"speed","timeSpace":"object","label":"Adjust speed",
        "target":{"kind":"timing","instanceId":id,"channel":"time-remap"}
    }]}));
    assert_eq!(doc["timeMarkers"]["speed"]["context"]["value"]["timing"],document["instances"][id]["timing"]);
    let changed=commands::apply(&doc,&schema,"time-remap/retime",&json!({"instanceId":id,"operation":"speed","percent":50,"expectedRevision":doc["revision"]})).unwrap();
    let listed=markers::list(&changed,&schema,&json!({})).unwrap();
    assert_eq!(listed["markers"][0]["targetInfo"]["value"]["timeRemap"],changed["instances"][id]["timeRemap"]);
    assert_eq!(listed["markers"][0]["context"],doc["timeMarkers"]["speed"]["context"]);
    assert_eq!(listed["markers"][0]["targetStatus"],"valid");
    assert!(commands::apply(&document,&schema,"markers",&json!({"operation":"upsert","markers":[{"start":0,"label":"Invalid","target":{"kind":"timing","instanceId":id,"channel":"speed"}}],"expectedRevision":document["revision"]})).is_err());
}

#[test]
fn object_notes_capture_original_parameter_without_inventing_a_timeline_time() {
    let (schema, document) = fixture();
    let id = document["rootInstanceId"].as_str().unwrap();
    let doc = edit(&document,&schema,json!({"operation":"upsert","markers":[{
        "id":"note","timeSpace":"object","label":"Change progress","notes":"Increase it",
        "target":{"kind":"parameter","instanceId":id,"parameter":"progress"}
    }]}));
    assert!(doc["timeMarkers"]["note"].get("start").is_none());
    assert_eq!(doc["timeMarkers"]["note"]["context"]["value"], document["instances"][id]["values"]["progress"]);
    let listed=markers::list(&doc,&schema,&json!({})).unwrap();
    assert_eq!(listed["markers"][0]["occurrences"],json!([]));
    assert_eq!(listed["markers"][0]["targetStatus"],"valid");
    let changed=commands::apply(&doc,&schema,"edit",&json!({"instanceId":id,"parameter":"progress","value":0.5,"expectedRevision":doc["revision"]})).unwrap();
    let listed=markers::list(&changed,&schema,&json!({})).unwrap();
    assert_eq!(listed["markers"][0]["targetInfo"]["value"],0.5);
    assert_eq!(listed["markers"][0]["context"],doc["timeMarkers"]["note"]["context"]);
    document::validate(&serde_json::from_str::<Value>(&changed.to_string()).unwrap(),&schema).unwrap();
}

#[test]
fn stable_targets_do_not_retarget_after_a_rename_or_disappearance() {
    let (schema, document) = fixture();
    let id=document["rootInstanceId"].as_str().unwrap();
    let doc=edit(&document,&schema,json!({"operation":"upsert","markers":[{"id":"note","timeSpace":"object","label":"Change","target":{"kind":"instance","instanceId":id}}]}));
    let original=doc["timeMarkers"]["note"]["context"].clone();
    let mut renamed=doc.clone();renamed["instances"][id]["name"]=json!("Renamed");
    let listed=markers::list(&renamed,&schema,&json!({})).unwrap();
    assert_eq!(listed["markers"][0]["targetInfo"]["name"],"Renamed");
    assert_eq!(listed["markers"][0]["context"],original);
    renamed["instances"].as_object_mut().unwrap().shift_remove(id);
    let listed=markers::list(&renamed,&schema,&json!({})).unwrap();
    assert_eq!(listed["markers"][0]["targetStatus"],"missing");
    assert_eq!(listed["markers"][0]["target"]["instanceId"],id);
}

#[test]
fn completion_survives_animation_edits_and_presentation_changes_but_not_new_instructions() {
    let (schema, document)=fixture();
    let id=document["rootInstanceId"].as_str().unwrap();
    let doc=edit(&document,&schema,json!({"operation":"upsert","markers":[{"id":"note","start":1,"label":"Change","notes":"Make progress larger","origin":"user"}]}));
    let version=doc["timeMarkers"]["note"]["requestVersion"].clone();
    let changed=commands::apply(&doc,&schema,"edit",&json!({"instanceId":id,"parameter":"progress","value":0.5,"expectedRevision":doc["revision"]})).unwrap();
    let completed=edit(&changed,&schema,json!({"operation":"complete","completions":[{"id":"note","requestVersion":version,"summary":"Adjusted and checked"}]}));
    assert_eq!(completed["timeMarkers"]["note"]["completion"]["requestVersion"],version);
    assert_eq!(completed["timeMarkers"]["note"]["origin"],"user");
    let recolored=edit(&completed,&schema,json!({"operation":"upsert","markers":[{"id":"note","color":"#ff0000"}],"types":{"#ff0000":"Review"}}));
    assert_eq!(recolored["timeMarkers"]["note"]["completion"],completed["timeMarkers"]["note"]["completion"]);
    let updated=edit(&recolored,&schema,json!({"operation":"upsert","markers":[{"id":"note","notes":"Actually make it smaller"}]}));
    assert!(updated["timeMarkers"]["note"].get("completion").is_none());
    assert_ne!(updated["timeMarkers"]["note"]["requestVersion"],version);
    assert!(commands::apply(&updated,&schema,"markers",&json!({"operation":"complete","completions":[{"id":"note","requestVersion":version}],"expectedRevision":updated["revision"]})).unwrap_err().to_string().contains("instruction changed"));
}

#[test]
fn automatic_deletion_is_explicit_and_batch_confirmation_is_atomic() {
    let (schema,document)=fixture();
    let doc=edit(&document,&schema,json!({"operation":"upsert","markers":[
        {"id":"a","start":1,"label":"Delete after solving","onResolve":"delete"},
        {"id":"b","start":2,"label":"Keep"}
    ]}));
    assert!(doc["timeMarkers"].get("a").is_some());
    let version=doc["timeMarkers"]["a"]["requestVersion"].clone();
    let bad=commands::apply(&doc,&schema,"markers",&json!({"operation":"complete","expectedRevision":doc["revision"],"completions":[
        {"id":"a","requestVersion":version},{"id":"b","requestVersion":9999}
    ]}));
    assert!(bad.is_err());assert!(doc["timeMarkers"].get("a").is_some());
    let done=edit(&doc,&schema,json!({"operation":"complete","completions":[
        {"id":"a","requestVersion":version},{"id":"b","requestVersion":doc["timeMarkers"]["b"]["requestVersion"]}
    ]}));
    assert!(done["timeMarkers"].get("a").is_none());
    assert!(done["timeMarkers"]["b"]["completion"].is_object());
    let reopened=edit(&done,&schema,json!({"operation":"upsert","markers":[{"id":"b","completion":null}]}));
    assert!(reopened["timeMarkers"]["b"].get("completion").is_none());
    assert_ne!(reopened["timeMarkers"]["b"]["requestVersion"],done["timeMarkers"]["b"]["requestVersion"]);
    assert!(commands::apply(&reopened,&schema,"markers",&json!({"operation":"complete","completions":[{"id":"b","requestVersion":done["timeMarkers"]["b"]["requestVersion"]}],"expectedRevision":reopened["revision"]})).is_err());
}

#[test]
fn targets_and_kernel_owned_metadata_cannot_be_forged() {
    let (schema,document)=fixture();
    for update in [
        json!({"id":"a","timeSpace":"object","label":"Missing","target":{"kind":"instance","instanceId":"missing"}}),
        json!({"id":"a","start":1,"label":"Fake","completion":{"requestVersion":1}}),
        json!({"id":"a","start":1,"label":"Fake","requestVersion":1}),
        json!({"id":"a","start":1,"label":"Fake","context":{"name":"Fake","documentRevision":0}}),
        json!({"id":"a","timeSpace":"object","start":1,"label":"Wrong","target":{"kind":"instance","instanceId":document["rootInstanceId"]}}),
    ] {
        assert!(commands::apply(&document,&schema,"markers",&json!({"operation":"upsert","markers":[update],"expectedRevision":document["revision"]})).is_err());
    }
}

#[test]
fn canvas_anchors_and_effect_parameter_context_are_persisted() {
    let (schema,document)=fixture();
    let root=document["rootInstanceId"].as_str().unwrap();
    let effect=document["instances"][root]["values"]["effects"][0]["id"].clone();
    let doc=edit(&document,&schema,json!({"operation":"upsert","markers":[{"id":"a","start":1,"label":"Radius","anchor":{"x":120,"y":80},"target":{"kind":"parameter","instanceId":root,"parameter":"effects","effectId":effect,"name":"radius"}}]}));
    assert_eq!(doc["timeMarkers"]["a"]["context"]["value"],4);
    assert_eq!(doc["timeMarkers"]["a"]["anchor"],json!({"x":120,"y":80}));
    let moved=edit(&doc,&schema,json!({"operation":"upsert","markers":[{"id":"a","anchor":{"x":150,"y":90}}]}));
    assert_ne!(moved["timeMarkers"]["a"]["requestVersion"],doc["timeMarkers"]["a"]["requestVersion"]);
}

#[test]
fn agent_confirmation_and_auto_deletion_are_undoable_without_undoing_animation_edits() {
    let (schema,document)=fixture();
    let created=edit(&document,&schema,json!({"operation":"upsert","markers":[
        {"id":"keep","start":1,"label":"Keep","notes":"Initial"},
        {"id":"delete","start":2,"label":"Delete","onResolve":"delete"}
    ]}));
    let mut history=mh_edit_kernel::undo::History::default();
    history.record(&document,&created,&schema,true).unwrap();
    let revised=edit(&created,&schema,json!({"operation":"upsert","markers":[{"id":"keep","notes":"New instruction"}]}));
    history.record(&created,&revised,&schema,true).unwrap();
    let done=edit(&revised,&schema,json!({"operation":"complete","completions":[
        {"id":"keep","requestVersion":revised["timeMarkers"]["keep"]["requestVersion"]},
        {"id":"delete","requestVersion":revised["timeMarkers"]["delete"]["requestVersion"]}
    ]}));
    history.record_marker_completion(&revised,&done,&schema).unwrap();
    assert_eq!(history.entries().as_array().unwrap().last().unwrap()["source"],"agent");
    let prepared=history.prepare("undo",&done,&schema).unwrap();
    let restored=prepared.document.clone();history.commit(prepared).unwrap();
    assert_eq!(restored["timeMarkers"],revised["timeMarkers"]);
    let redo=history.prepare("redo",&restored,&schema).unwrap().document;
    assert_eq!(redo["timeMarkers"],done["timeMarkers"]);
}

#[test]
fn later_agent_annotation_changes_invalidate_dependent_user_undo_entries() {
    let (schema,document)=fixture();
    let created=edit(&document,&schema,json!({"operation":"upsert","markers":[{"id":"keep","start":1,"label":"Keep","notes":"Initial"}]}));
    let revised=edit(&created,&schema,json!({"operation":"upsert","markers":[{"id":"keep","notes":"User draft"}]}));
    let mut history=mh_edit_kernel::undo::History::default();history.record(&created,&revised,&schema,true).unwrap();
    let changed=edit(&revised,&schema,json!({"operation":"upsert","markers":[{"id":"keep","color":"#ff0000"}]}));
    history.record(&revised,&changed,&schema,false).unwrap();
    assert!(history.prepare("undo",&changed,&schema).is_err());
}

#[test]
fn ordinary_agent_deletion_is_not_reported_as_confirmation() {
    let (schema, document) = fixture();
    let created = edit(&document, &schema, json!({"operation":"upsert","markers":[
        {"id":"delete","start":1,"label":"Pending instruction","onResolve":"delete"}
    ]}));
    let removed = edit(&created, &schema, json!({"operation":"remove","ids":["delete"]}));
    let mut history = mh_edit_kernel::undo::History::default();
    history.record(&created, &removed, &schema, false).unwrap();
    assert_eq!(history.entries(), json!([]));
}

#[test]
fn canvas_sketch_validates_normalizes_versions_and_clears_cleanly() {
    let (schema, document) = fixture();
    let sketch = json!({
        "items": [
            {"kind":"pen","color":"#FF3B30","strokeWidth":4,"points":[[10,20],[30,40],[55,42]]},
            {"kind":"line","color":"#FF9500","strokeWidth":4,"from":[15,25],"to":[110,25]},
            {"kind":"arrow","color":"#34C759","strokeWidth":4,"from":[55,42],"to":[120,90]},
            {"kind":"rect","color":"#FFD60A","strokeWidth":3,"x":10,"y":15,"width":80,"height":40},
            {"kind":"ellipse","color":"#32ADE6","strokeWidth":3,"x":20,"y":25,"width":60,"height":30},
            {"kind":"text","color":"#F8FAFC","fontSize":24,"x":120,"y":80,"text":"往右移一点"}
        ]
    });
    let doc = edit(&document, &schema, json!({"operation":"upsert","markers":[{
        "id":"sk","timeSpace":"project","start":1.0,"label":"AI 标记",
        "anchor":{"x":10,"y":15,"width":160,"height":90},"sketch":sketch
    }]}));
    assert_eq!(doc["timeMarkers"]["sk"]["sketch"]["items"][0]["color"], "#ff3b30");
    assert_eq!(doc["timeMarkers"]["sk"]["sketch"]["items"][1]["color"], "#ff9500");
    assert_eq!(doc["timeMarkers"]["sk"]["sketch"]["items"][5]["color"], "#f8fafc");
    let v1 = doc["timeMarkers"]["sk"]["requestVersion"].clone();
    let done = edit(&doc, &schema, json!({"operation":"complete","completions":[{"id":"sk","requestVersion":v1,"summary":"ok"}]}));
    assert!(done["timeMarkers"]["sk"]["completion"].is_object());
    let revised = edit(&done, &schema, json!({"operation":"upsert","markers":[{
        "id":"sk","sketch":{"items":[{"kind":"text","color":"#ffffff","fontSize":28,"x":50,"y":50,"text":"改大"}]}
    }]}));
    assert_ne!(revised["timeMarkers"]["sk"]["requestVersion"], v1);
    assert!(revised["timeMarkers"]["sk"].get("completion").is_none());
    let cleared = edit(&revised, &schema, json!({"operation":"upsert","markers":[{"id":"sk","sketch":null}]}));
    assert!(cleared["timeMarkers"]["sk"].get("sketch").is_none());
    for invalid in [
        json!({"id":"bad1","timeSpace":"project","start":0,"label":"x","sketch":{"items":[]}}),
        json!({"id":"bad2","timeSpace":"project","start":0,"label":"x","sketch":{"items":[{"kind":"text","color":"#ffffff","fontSize":20,"x":1,"y":1,"text":"   "}]}}),
        json!({"id":"bad3","timeSpace":"project","start":0,"label":"x","sketch":{"items":[{"kind":"rect","color":"#ffffff","strokeWidth":4,"x":1,"y":1,"width":0,"height":10}]}}),
        json!({"id":"bad4","timeSpace":"none","label":"x","sketch":{"items":[{"kind":"pen","color":"#ffffff","strokeWidth":4,"points":[[1,2]]}]}}),
    ] {
        assert!(commands::apply(&document, &schema, "markers", &json!({"operation":"upsert","expectedRevision":document["revision"],"markers":[invalid]})).is_err());
    }
}
