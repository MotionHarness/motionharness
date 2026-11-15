use serde_json::{json,Value};
use mh_edit_kernel::{animation,commands,document,retime,selection,time_remap,undo};
fn fixture()->(Value,Value,String){
 let vectors:Value=serde_json::from_str(include_str!("../../../products/cli/tests/fixtures/domain-contract.json")).unwrap();
 let mut schema=vectors["schema"].clone();schema["settings"]["duration"]=json!(4);
 let doc=document::create(&schema,&json!({})).unwrap();let id=doc["rootInstanceId"].as_str().unwrap().to_owned();(schema,doc,id)
}
fn edit(doc:&Value,schema:&Value,id:&str,action:Value)->Value{
 let mut request=action;request["instanceId"]=json!(id);request["expectedRevision"]=doc["revision"].clone();commands::apply(doc,schema,"time-remap/retime",&request).unwrap()
}
fn curve(doc:&Value,schema:&Value,id:&str,easing:Value)->Value{
 commands::apply(doc,schema,"time-remap",&json!({"instanceId":id,"expectedRevision":doc["revision"],"remap":{"keyframes":[{"id":"a","time":0,"value":0,"easing":easing},{"id":"z","time":4,"value":4,"easing":"linear"}]}})).unwrap()
}
fn assert_samples(a:&Value,b:&Value,schema:&Value,id:&str){
 for index in 0..=512{let t=4.0*index as f64/512.0;let av=animation::local_time(a,schema,id,t).unwrap();let bv=animation::local_time(b,schema,id,t).unwrap();assert!((av-bv).abs()<2e-6,"t={t}, before={av}, after={bv}");}
}
#[test]
fn insertion_preserves_every_named_curve_and_repeated_subdivision(){
 for easing in animation::NAMED_EASINGS{
  let(schema,doc,id)=fixture();let original=curve(&doc,&schema,&id,json!(easing));let mut edited=original.clone();
  for time in [1.3,0.37,2.75]{edited=edit(&edited,&schema,&id,json!({"operation":"add","time":time}));assert_samples(&original,&edited,&schema,&id);}
  let ensured=edit(&edited,&schema,&id,json!({"operation":"ensure"}));assert_eq!(ensured["instances"],edited["instances"]);
  assert_eq!(edited["version"],if ["linear","step-start","step-end"].contains(easing){2}else{3});
 }
}
#[test]
fn equal_endpoint_slice_retains_overshoot_and_all_inverse_occurrences(){
 let(schema,doc,id)=fixture();let original=curve(&doc,&schema,&id,json!({"type":"cubic-bezier","x1":1.0/3.0,"y1":1,"x2":2.0/3.0,"y2":-4.0/3.0}));
 let added=edit(&original,&schema,&id,json!({"operation":"add","time":2}));assert_samples(&original,&added,&schema,&id);
 assert!(animation::local_time(&added,&schema,&id,0.5).unwrap()>0.5);
 for value in [-0.25,0.5,1.0]{
  let range=time_remap::Interval{start:value,end:value};let before=time_remap::project_intervals(&original,&schema,&id,range,false).unwrap();let after=time_remap::project_intervals(&added,&schema,&id,range,false).unwrap();
  assert_eq!(before.len(),after.len());for (a,b) in before.iter().zip(after.iter()){assert!((a.start-b.start).abs()<1e-5);}
 }
 let point=added["instances"][&id]["timeRemap"]["keyframes"][1]["id"].clone();let removed=edit(&added,&schema,&id,json!({"operation":"remove","keyframeId":point}));assert_samples(&original,&removed,&schema,&id);
}
#[test]
fn segment_speed_shifts_only_later_input_anchors_and_keeps_source_keys_editable(){
 let(schema,mut doc,id)=fixture();let parameter=schema["components"]["root"]["parameters"].as_object().unwrap().iter().find(|(_,field)|field["kind"]=="number"&&field["animatable"]==true).unwrap().0.clone();
 doc=commands::apply(&doc,&schema,"keyframe/set",&json!({"instanceId":id,"parameter":parameter,"time":2,"expectedRevision":0})).unwrap();
 let source=doc["instances"][&id]["tracks"][&parameter].clone();
 for time in [1,3]{doc=edit(&doc,&schema,&id,json!({"operation":"add","time":time}));}
 doc=edit(&doc,&schema,&id,json!({"operation":"speed","percent":50}));assert_eq!(doc["settings"]["duration"],5);
 let middle=doc["instances"][&id]["timeRemap"]["keyframes"][1]["id"].clone();doc=edit(&doc,&schema,&id,json!({"operation":"speed","keyframeId":middle,"percent":200}));
 assert_eq!(doc["settings"]["duration"],4);assert_eq!(doc["instances"][&id]["tracks"][&parameter],source);
 let key=source["keyframes"][0]["id"].clone();let list=selection::list(&doc,&schema).unwrap();let projected=list["keys"].as_array().unwrap().iter().find(|k|k["keyframeId"]==key).unwrap();assert_eq!(projected["time"],2.5);
 let moved=commands::apply(&doc,&schema,"keyframe/edit",&json!({"instanceId":id,"parameter":parameter,"keyframeId":key,"time":2.75,"expectedRevision":doc["revision"]})).unwrap();assert_eq!(moved["instances"][&id]["tracks"][&parameter]["keyframes"][0]["time"],2.5);
}
#[test]
fn nested_reverse_and_hold_clicks_use_the_parent_clock_without_moving_siblings(){
 let(schema,mut doc,root)=fixture();let id=doc["instances"][&root]["values"]["child"]["$instance"].as_str().unwrap().to_owned();doc["instances"][&id]["timing"]=json!({"start":0,"duration":4});
 doc=commands::apply(&doc,&schema,"time-remap",&json!({"instanceId":root,"expectedRevision":0,"remap":{"keyframes":[{"time":0,"value":4},{"time":4,"value":0}]}})).unwrap();
 let before=doc.clone();doc=edit(&doc,&schema,&id,json!({"operation":"add","time":1}));assert_eq!(doc["instances"][&id]["timeRemap"]["keyframes"][1]["time"],3);
 doc=edit(&doc,&schema,&id,json!({"operation":"speed","percent":50}));assert_eq!(doc["instances"][&id]["timing"]["duration"],7);assert_eq!(doc["settings"],before["settings"]);
 for (other,value) in before["instances"].as_object().unwrap(){if other!=&id{assert_eq!(&doc["instances"][other],value);}}
 let mut held=before.clone();held["instances"][&root]["timeRemap"]["keyframes"][0]["value"]=json!(2);held["instances"][&root]["timeRemap"]["keyframes"][1]["value"]=json!(2);
 let added=edit(&held,&schema,&id,json!({"operation":"add","time":1}));let model=retime::model(&added,&schema,&id).unwrap();assert_eq!(model["points"][1]["inputTime"].as_f64().unwrap(),2.0);assert_eq!(model["points"][1]["occurrences"][0]["end"].as_f64().unwrap(),4.0);
}
#[test]
fn model_explains_locked_zero_speed_and_reverse_segments(){
 let(mut schema,mut doc,root)=fixture();let id=doc["instances"][&root]["values"]["child"]["$instance"].as_str().unwrap().to_owned();schema["components"]["root"]["parameters"]["child"]["editableTiming"]=json!(false);
 assert_eq!(retime::model(&doc,&schema,&id).unwrap()["segments"][0]["editable"],false);
 assert!(retime::model(&doc,&schema,&id).unwrap()["readOnlyReason"].as_str().unwrap().contains("editableTiming"));
 doc=curve(&doc,&schema,&root,json!("linear"));doc["instances"][&root]["timeRemap"]["keyframes"][0]["value"]=json!(4);doc["instances"][&root]["timeRemap"]["keyframes"][1]["value"]=json!(0);
 assert_eq!(retime::model(&doc,&schema,&root).unwrap()["segments"][0]["percent"],-100.0);
 let slower=edit(&doc,&schema,&root,json!({"operation":"speed","percent":-50}));assert_eq!(slower["settings"]["duration"],8);
 let mut hold=doc.clone();hold["instances"][&root]["timeRemap"]["keyframes"][0]["value"]=json!(0);
 let model=retime::model(&hold,&schema,&root).unwrap();assert_eq!(model["segments"][0]["editable"],false);assert!(model["segments"][0]["readOnlyReason"].is_string());
 assert!(commands::apply(&doc,&schema,"time-remap/retime",&json!({"instanceId":root,"operation":"speed","percent":50,"expectedRevision":doc["revision"]})).is_err());
}
#[test]
fn batch_undo_restores_identity_and_rejected_speed_does_not_publish_partial_points(){
 let(schema,doc,id)=fixture();let changed=commands::apply(&doc,&schema,"batch",&json!({"expectedRevision":0,"operations":[{"type":"time-remap/retime","instanceId":id,"operation":"add","time":2},{"type":"time-remap/retime","instanceId":id,"operation":"speed","percent":50}]})).unwrap();
 let mut history=undo::History::default();history.record(&doc,&changed,&schema,true).unwrap();let undone=history.prepare("undo",&changed,&schema).unwrap().document;assert_eq!(undone["instances"],doc["instances"]);assert_eq!(undone["settings"],doc["settings"]);assert_eq!(undone["version"],doc["version"]);
 assert!(commands::apply(&doc,&schema,"batch",&json!({"expectedRevision":0,"operations":[{"type":"time-remap/retime","instanceId":id,"operation":"add","time":2},{"type":"time-remap/retime","instanceId":id,"operation":"speed","percent":0}]})).is_err());assert!(doc["instances"][&id].get("timeRemap").is_none());
}
#[test]
fn root_longer_than_project_retimes_the_project_end_inside_the_segment(){
 let(schema,mut doc,id)=fixture();doc["instances"][&id]["timing"]=json!({"start":0,"duration":8,"offset":3});
 let faster=edit(&doc,&schema,&id,json!({"operation":"speed","percent":200}));assert_eq!(faster["settings"]["duration"],2);assert_eq!(faster["instances"][&id]["timing"]["duration"],4);assert_eq!(animation::local_time(&faster,&schema,&id,2.0).unwrap(),7.0);
}
#[test]
fn explicit_value_and_easing_edits_clear_slices_and_versions_never_downgrade(){
 let(schema,doc,id)=fixture();let doc=curve(&doc,&schema,&id,json!("sine-in-out"));let added=edit(&doc,&schema,&id,json!({"operation":"add","time":2}));let key=added["instances"][&id]["timeRemap"]["keyframes"][1]["id"].clone();
 let changed=commands::apply(&added,&schema,"keyframe/edit",&json!({"instanceId":id,"channel":"time-remap","keyframeId":key,"value":3,"expectedRevision":added["revision"]})).unwrap();
 for key in changed["instances"][&id]["timeRemap"]["keyframes"].as_array().unwrap(){assert!(key.get("curveSlice").is_none());}assert_eq!(changed["version"],3);
 let mut obsolete=added.clone();obsolete["version"]=json!(2);assert!(document::validate(&obsolete,&schema).is_err());
 let marked=commands::apply(&added,&schema,"markers",&json!({"operation":"upsert","markers":[{"id":"m","timeSpace":"project","start":1,"label":"cue"}],"expectedRevision":added["revision"]})).unwrap();assert_eq!(marked["version"],3);
 let migrated=mh_edit_kernel::migration::reconcile(&marked,&schema,&schema,&[]).unwrap();assert_eq!(migrated["version"],3);assert_samples(&added,&migrated,&schema,&id);
}
#[test]
fn dragging_speed_points_ripples_the_tail_and_preserves_later_speed(){
 let(schema,doc,id)=fixture();let added=edit(&doc,&schema,&id,json!({"operation":"add","time":2}));let mid=added["instances"][&id]["timeRemap"]["keyframes"][1]["id"].clone();
 let moved=edit(&added,&schema,&id,json!({"operation":"move","keyframeId":mid,"time":1}));
 assert_eq!(moved["settings"]["duration"],3);assert_eq!(moved["instances"][&id]["timeRemap"]["keyframes"][2]["time"],3);
 let model=retime::model(&moved,&schema,&id).unwrap();assert_eq!(model["segments"][0]["percent"],200.0);assert_eq!(model["segments"][1]["percent"],100.0);
 let longer=edit(&moved,&schema,&id,json!({"operation":"move","boundary":"end","time":5}));assert_eq!(longer["settings"]["duration"],5);
 let reset=edit(&longer,&schema,&id,json!({"operation":"reset"}));assert_eq!(reset["settings"]["duration"],4);assert_eq!(retime::model(&reset,&schema,&id).unwrap()["segments"][0]["percent"],100.0);
}
#[test]
fn boundary_drag_on_implicit_child_changes_length_without_touching_siblings(){
 let(schema,mut doc,root)=fixture();let id=doc["instances"][&root]["values"]["child"]["$instance"].as_str().unwrap().to_owned();doc["instances"][&id]["timing"]=json!({"start":0,"duration":4});
 let left=edit(&doc,&schema,&id,json!({"operation":"move","boundary":"start","time":1}));
 assert_eq!(left["instances"][&id]["timing"]["start"],1);assert_eq!(left["instances"][&id]["timing"]["duration"],3);assert_eq!(animation::local_time(&left,&schema,&id,1.0).unwrap(),0.0);assert_eq!(animation::local_time(&left,&schema,&id,4.0).unwrap(),4.0);
 for(other,value)in doc["instances"].as_object().unwrap(){if other!=&id{assert_eq!(&left["instances"][other],value);}}
 assert_eq!(left["settings"],doc["settings"]);
 let right=edit(&doc,&schema,&id,json!({"operation":"move","boundary":"end","time":6}));assert_eq!(right["instances"][&id]["timing"]["duration"],6);assert_eq!(right["settings"],doc["settings"]);
}
#[test]
fn resetting_trimmed_clip_keeps_outside_source_keys_projectable(){
 let(schema,mut doc,root)=fixture();let id=doc["instances"][&root]["values"]["child"]["$instance"].as_str().unwrap().to_owned();doc["instances"][&id]["timing"]=json!({"start":0,"duration":1});
 let reset=edit(&doc,&schema,&id,json!({"operation":"reset"}));
 assert_eq!(animation::local_time(&reset,&schema,&id,2.0).unwrap(),2.0);
 assert_eq!(reset["instances"][&id]["timing"]["duration"],1);
}

#[test]
fn segment_project_duration_accounts_for_ancestor_speed() {
 let(schema,mut doc,root)=fixture();
 let child=doc["instances"][&root]["values"]["child"]["$instance"].as_str().unwrap().to_owned();
 doc["instances"][&child]["timing"]=json!({"start":0,"duration":4});
 doc=commands::apply(&doc,&schema,"time-remap",&json!({"instanceId":root,"expectedRevision":0,"remap":{"keyframes":[{"time":0,"value":0},{"time":4,"value":8}]}})).unwrap();
 let model=retime::model(&doc,&schema,&child).unwrap();
 assert_eq!(model["segments"][0]["percent"],100.0);
 assert_eq!(model["segments"][0]["projectDuration"],2.0);
}
