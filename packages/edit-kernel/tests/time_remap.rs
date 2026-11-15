use serde_json::{json,Value};
use mh_edit_kernel::{animation,commands,document,time_remap::{self,Interval}};
fn fixture()->(Value,Value,String){
 let vectors:Value=serde_json::from_str(include_str!("../../../products/cli/tests/fixtures/domain-contract.json")).unwrap();
 let mut schema=vectors["schema"].clone();schema["settings"]["duration"]=json!(4);
 let doc=document::create(&schema,&json!({})).unwrap();let id=doc["rootInstanceId"].as_str().unwrap().to_string();
 (schema,doc,id)
}
fn remap(doc:&Value,schema:&Value,id:&str,points:Value)->Value{
 commands::apply(doc,schema,"time-remap",&json!({"expectedRevision":doc["revision"],"instanceId":id,"remap":{"keyframes":points}})).unwrap()
}
#[test]
fn batch_projections_match_single_queries_and_reject_invalid_requests() {
 let (schema,doc,id)=fixture();
 let mapped=remap(&doc,&schema,&id,json!([{"time":0,"value":0},{"time":1,"value":2},{"time":2,"value":2},{"time":4,"value":0}]));
 let child=mapped["instances"][&id]["values"]["child"]["$instance"].as_str().unwrap();
 let nested=remap(&mapped,&schema,child,json!([{"time":0,"value":3,"easing":"step-end"},{"time":3,"value":0}]));
 let mut queries=Vec::new();
 for instance in [id.as_str(),child] {
  for input in [false,true] {
   for inactive in [false,true] {
    for (start,end) in [(1.0,1.0),(-f64::MAX,f64::MAX),(1000.0,2000.0)] {
     queries.push(json!({"instanceId":instance,"start":start,"end":end,"inputSpace":input,"includeInactive":inactive}));
    }
   }
  }
 }
 let batch=time_remap::project_intervals_batch(&nested,&schema,&json!(queries)).unwrap();
 for (index,query) in queries.iter().enumerate() {
  let mut single=query.clone();single["operation"]=json!("projectTimeIntervals");single["document"]=nested.clone();single["schema"]=schema.clone();
  assert_eq!(batch[index],mh_edit_kernel::api::execute(&single).unwrap());
 }
 assert_eq!(time_remap::project_intervals_batch(&nested,&schema,&json!([])).unwrap(),json!([]));
 for requests in [json!(null),json!([{"instanceId":"missing","start":0,"end":1}]),json!([{"instanceId":id,"start":"invalid","end":1}])] {
  assert!(time_remap::project_intervals_batch(&nested,&schema,&requests).is_err());
 }
}
#[test]
fn shared_inverse_maps_keep_exclusive_clip_edges_and_refresh_after_timing_changes() {
 let (schema,doc,id)=fixture();
 let mut mapped=remap(&doc,&schema,&id,json!([{"time":0,"value":0},{"time":2,"value":2},{"time":4,"value":2}]));
 let child=mapped["instances"][&id]["values"]["child"]["$instance"].as_str().unwrap().to_owned();
 mapped["instances"][&child]["timing"]=json!({"start":0,"duration":2});
 let requests=json!([
  {"instanceId":child,"start":2,"end":2},
  {"instanceId":child,"start":2,"end":2,"includeInactive":true},
  {"instanceId":child,"start":2,"end":2},
  {"instanceId":id,"start":2,"end":2,"inputSpace":true},
  {"instanceId":child,"start":2,"end":2,"includeInactive":true}
 ]);
 let result=time_remap::project_intervals_batch(&mapped,&schema,&requests).unwrap();
 assert_eq!(result,json!([
  [],[{"start":2.0,"end":4.0,"startInclusive":true,"endInclusive":true}],[],
  [{"start":2.0,"end":2.0,"startInclusive":true,"endInclusive":true}],
  [{"start":2.0,"end":4.0,"startInclusive":true,"endInclusive":true}]
 ]));
 mapped["instances"][&child]["timing"]["start"]=json!(1);
 let next=time_remap::project_intervals_batch(&mapped,&schema,&requests).unwrap();
 assert_eq!(next[1],json!([]));assert_eq!(next[4],json!([]));
}
#[test]
fn mapping_uses_content_time_and_preserves_old_documents(){
 let (schema,doc,id)=fixture();
 let mapped=remap(&doc,&schema,&id,json!([{"time":0,"value":0},{"time":2,"value":4}]));
 assert_eq!(mapped["version"],2);assert_eq!(doc["version"],1);
 assert_eq!(animation::local_time(&mapped,&schema,&id,1.0).unwrap(),2.0);
 let reset=commands::apply(&mapped,&schema,"time-remap",&json!({"expectedRevision":1,"instanceId":id,"remap":null})).unwrap();
 assert_eq!(animation::local_time(&reset,&schema,&id,1.0).unwrap(),1.0);
 let mut invalid=mapped.clone();invalid["version"]=json!(1);assert!(document::validate(&invalid,&schema).is_err());
}
#[test]
fn inverse_keeps_multiple_occurrences_and_frozen_intervals(){
 let (schema,doc,id)=fixture();
 let mapped=remap(&doc,&schema,&id,json!([{"time":0,"value":0},{"time":1,"value":2},{"time":2,"value":2},{"time":4,"value":0}]));
 let points=time_remap::project_intervals(&mapped,&schema,&id,Interval{start:1.0,end:1.0},false).unwrap();
 assert_eq!(points.len(),2);assert!((points[0].start-0.5).abs()<1e-7);assert!((points[1].start-3.0).abs()<1e-7);
 let held=time_remap::project_intervals(&mapped,&schema,&id,Interval{start:2.0,end:2.0},false).unwrap();
 assert_eq!(held.len(),1);assert!((held[0].start-1.0).abs()<1e-7);assert!((held[0].end-2.0).abs()<1e-7);
}
#[test]
fn inverse_finds_bezier_internal_reversals(){
 let (schema,doc,id)=fixture();
 let mapped=remap(&doc,&schema,&id,json!([{"time":0,"value":0,"easing":{"type":"cubic-bezier","x1":0.3,"y1":2,"x2":0.7,"y2":2}},{"time":1,"value":1}]));
 let hits=time_remap::project_intervals(&mapped,&schema,&id,Interval{start:1.4,end:1.4},false).unwrap();
 assert_eq!(hits.len(),2);
 for hit in hits {assert!((animation::local_time(&mapped,&schema,&id,hit.start).unwrap()-1.4).abs()<1e-5);}
}

#[test]
fn step_boundary_limits_keep_descendant_input_ranges() {
 let (schema,doc,id)=fixture();
 let mapped=remap(&doc,&schema,&id,json!([{"time":0,"value":0},{"time":1,"value":5,"easing":"step-start"},{"time":4,"value":0}]));
 let child=mapped["instances"][&id]["values"]["child"]["$instance"].as_str().unwrap();
 let domain=time_remap::input_domain(&mapped,&schema,child).unwrap().unwrap();
 assert!((domain.end-4.75).abs()<1e-10);
 let hits=time_remap::project_intervals(&mapped,&schema,child,Interval{start:4.0,end:4.0},false).unwrap();
 assert_eq!(hits.len(),1);assert!((hits[0].start-0.85).abs()<1e-8);
}
#[test]
fn frozen_parent_at_child_exclusive_end_does_not_project_a_visible_interval(){
 let (schema,mut doc,id)=fixture();let child=doc["instances"][&id]["values"]["child"]["$instance"].as_str().unwrap().to_string();
 doc["instances"][&child]["timing"]=json!({"start":0,"duration":1});
 let mapped=remap(&doc,&schema,&id,json!([{"time":0,"value":0},{"time":1,"value":1},{"time":3,"value":1},{"time":4,"value":0}]));
 let hits=time_remap::project_intervals(&mapped,&schema,&child,Interval{start:1.0,end:1.0},false).unwrap();assert!(hits.is_empty());
 let all=time_remap::project_intervals(&mapped,&schema,&child,Interval{start:0.0,end:1.0},false).unwrap();
 assert_eq!(all.len(),2);assert!(all[0].end_open);assert!(all[1].start_open);
}
#[test]
fn reset_requires_explicit_null(){
 let (schema,doc,id)=fixture();assert!(commands::apply(&doc,&schema,"time-remap",&json!({"expectedRevision":0,"instanceId":id})).is_err());
}

#[test]
fn adding_first_audio_instance_upgrades_an_old_empty_list(){
 let (mut schema,_,_)=fixture();
 schema["components"]["sound"]=json!({"parameters":{"asset":{"kind":"asset","label":"sound","accept":"audio","default":{"$asset":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","kind":"audio","name":"voice.wav"}}},"audio":{"asset":"asset"}});
 schema["components"]["root"]["parameters"]["items"]["componentId"]=json!("sound");schema["components"]["root"]["parameters"]["items"]["initialItems"]=json!([]);schema["components"]["root"]["parameters"]["items"].as_object_mut().unwrap().shift_remove("presets");
 let doc=document::create(&schema,&json!({})).unwrap();assert_eq!(doc["version"],1);
 let result=commands::apply(&doc,&schema,"list",&json!({"expectedRevision":0,"ownerId":doc["rootInstanceId"],"parameter":"items","operation":"add"})).unwrap();assert_eq!(result["version"],2);
}

#[test]
fn inverse_rounding_does_not_lose_a_parent_hold(){
 let (schema,mut doc,id)=fixture();let child=doc["instances"][&id]["values"]["child"]["$instance"].as_str().unwrap().to_string();doc["instances"][&child]["timing"]=json!({"start":0});
 let parent=remap(&doc,&schema,&id,json!([{"time":0,"value":0},{"time":1,"value":0.1},{"time":3,"value":0.1},{"time":4,"value":1}]));
 let mapped=remap(&parent,&schema,&child,json!([{"time":0,"value":0},{"time":1,"value":10}]));
 let hits=time_remap::project_intervals(&mapped,&schema,&child,Interval{start:1.0,end:1.0},false).unwrap();
 assert_eq!(hits.len(),1);assert_eq!(hits[0].start,1.0);assert_eq!(hits[0].end,3.0);
 let mut clipped=mapped.clone();clipped["instances"][&child]["timing"]["duration"]=json!(0.1);
 assert!(time_remap::project_intervals(&clipped,&schema,&child,Interval{start:1.0,end:1.0},false).unwrap().is_empty());
}

#[test]
fn tiny_author_intervals_are_not_merged(){
 let (schema,mut doc,id)=fixture();let child=doc["instances"][&id]["values"]["child"]["$instance"].as_str().unwrap().to_string();doc["instances"][&child]["timing"]=json!({"start":0});
 let parent=remap(&doc,&schema,&id,json!([{"time":0,"value":0},{"time":1,"value":5e-14},{"time":3,"value":5e-14},{"time":4,"value":1}]));
 let mapped=remap(&parent,&schema,&child,json!([{"time":0,"value":0},{"time":1e-13,"value":1},{"time":1,"value":1}]));
 let hits=time_remap::project_intervals(&mapped,&schema,&child,Interval{start:0.5,end:0.5},false).unwrap();
 assert!(hits.iter().any(|hit|hit.start<=1.0&&hit.end>=3.0));
}

#[test]
fn dropping_an_authored_owner_removes_its_native_sound_subtree(){
 let (mut schema,_,_)=fixture();
 schema["components"]["mh.audio"]=json!({"audio":{"asset":"asset"},"parameters":{"asset":{"kind":"asset","label":"Audio","accept":["audio","video"]}}});
 let doc=document::create(&schema,&json!({})).unwrap();let root=doc["rootInstanceId"].as_str().unwrap();let child=doc["instances"][root]["values"]["child"]["$instance"].as_str().unwrap();
 let attached=commands::apply(&doc,&schema,"audio",&json!({"operation":"add","ownerId":child,"asset":{"$asset":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","kind":"audio","name":"voice.wav"},"expectedRevision":0})).unwrap();
 let sound=attached["instances"][child]["sounds"][0]["$instance"].as_str().unwrap();
 let mut next=schema.clone();next["components"]["root"]["parameters"].as_object_mut().unwrap().shift_remove("child");next["components"]["root"]["controls"].as_object_mut().unwrap().shift_remove("children");
 let migrated=mh_edit_kernel::migration::reconcile(&attached,&schema,&next,&[json!({"componentId":"root","parameter":"child","operation":"drop"})]).unwrap();
 assert!(migrated["instances"].get(child).is_none());assert!(migrated["instances"].get(sound).is_none());
}

#[test]
fn native_time_keys_use_input_clock_and_support_local_multi_edit(){
 let (schema,doc,id)=fixture();let mut doc=remap(&doc,&schema,&id,json!([{"id":"t0","time":0,"value":0},{"id":"t1","time":2,"value":4}]));
 let keys=mh_edit_kernel::selection::list(&doc,&schema).unwrap();let key=keys["keys"].as_array().unwrap().iter().find(|key|key["keyframeId"]=="t1").unwrap();assert_eq!(key["channel"],"time-remap");assert_eq!(key["time"],2);
 doc=commands::apply(&doc,&schema,"keyframe/edit",&json!({"expectedRevision":doc["revision"],"instanceId":id,"channel":"time-remap","keyframeId":"t1","time":3,"value":6})).unwrap();
 assert_eq!(doc["instances"][&id]["timeRemap"]["keyframes"][1]["time"],3);
 let reference=json!({"instanceId":id,"channel":"time-remap","keyframeId":"t1"});
 doc=commands::apply(&doc,&schema,"keyframes/selection",&json!({"expectedRevision":doc["revision"],"keys":[reference],"operation":"copy","delta":-1,"timeSpace":"local"})).unwrap();
 assert_eq!(doc["instances"][&id]["timeRemap"]["keyframes"].as_array().unwrap().len(),3);
 let key=&doc["instances"][&id]["timeRemap"]["keyframes"][1];assert_eq!(key["time"],2);assert_ne!(key["id"],"t1");
}
#[test]
fn remapped_parameter_moves_require_an_occurrence_or_local_clock(){
 let (schema,mut doc,id)=fixture();
 let field=schema["components"]["root"]["parameters"].as_object().unwrap().iter().find(|(_,field)|field["kind"]=="number"&&field["animatable"]==true).unwrap().0.clone();
 let value=doc["instances"][&id]["values"][&field].clone();
 doc=commands::apply(&doc,&schema,"keyframe/set",&json!({"expectedRevision":0,"instanceId":id,"parameter":field,"time":1,"value":value})).unwrap();
 doc=remap(&doc,&schema,&id,json!([{"time":0,"value":0},{"time":2,"value":2},{"time":4,"value":0}]));
 let key=&doc["instances"][&id]["tracks"][&field]["keyframes"][0];let mut reference=json!({"instanceId":id,"parameter":field,"keyframeId":key["id"]});
 let listing=mh_edit_kernel::selection::list(&doc,&schema).unwrap();let listed=listing["keys"].as_array().unwrap().iter().find(|k|k["keyframeId"]==key["id"]).unwrap();assert!(listed["time"].is_null());assert_eq!(listed["occurrences"].as_array().unwrap().len(),2);
 let request=json!({"expectedRevision":doc["revision"],"keys":[reference],"operation":"move","delta":0.25});assert!(commands::apply(&doc,&schema,"keyframes/selection",&request).is_err());
 reference["occurrenceTime"]=json!(3);
 let moved=commands::apply(&doc,&schema,"keyframes/selection",&json!({"expectedRevision":doc["revision"],"keys":[reference],"operation":"move","delta":0.25})).unwrap();
 assert_eq!(moved["instances"][&id]["tracks"][&field]["keyframes"][0]["time"],0.75);
 let mut local=request;local["timeSpace"]=json!("local");let moved=commands::apply(&doc,&schema,"keyframes/selection",&local).unwrap();assert_eq!(moved["instances"][&id]["tracks"][&field]["keyframes"][0]["time"],1.25);
}
#[test]
fn simultaneous_remap_and_parameter_moves_use_the_resulting_clock(){
 let (schema,mut doc,id)=fixture();
 let field=schema["components"]["root"]["parameters"].as_object().unwrap().iter().find(|(_,f)|f["kind"]=="number"&&f["animatable"]==true).unwrap().0.clone();
 doc=commands::apply(&doc,&schema,"keyframe/set",&json!({"expectedRevision":0,"instanceId":id,"parameter":field,"time":1})).unwrap();
 doc=remap(&doc,&schema,&id,json!([{"id":"t0","time":0,"value":0},{"id":"t1","time":2,"value":2}]));
 let key=doc["instances"][&id]["tracks"][&field]["keyframes"][0]["id"].clone();
 let result=commands::apply(&doc,&schema,"keyframes/selection",&json!({"expectedRevision":doc["revision"],"operation":"move","delta":0.5,"keys":[{"instanceId":id,"parameter":field,"keyframeId":key},{"instanceId":id,"channel":"time-remap","keyframeId":"t1"}]})).unwrap();
 let listing=mh_edit_kernel::selection::list(&result,&schema).unwrap();let key=listing["keys"].as_array().unwrap().iter().find(|k|k["keyframeId"]==key).unwrap();assert!((key["time"].as_f64().unwrap()-1.5).abs()<1e-10);
}
#[test]
fn initializes_a_child_time_channel_inside_a_frozen_parent(){
 let(schema,doc,id)=fixture();let child=doc["instances"][&id]["values"]["child"]["$instance"].as_str().unwrap().to_owned();
 let doc=remap(&doc,&schema,&id,json!([{"time":0,"value":1},{"time":4,"value":1}]));
 let result=commands::apply(&doc,&schema,"keyframe/set",&json!({"expectedRevision":doc["revision"],"instanceId":child,"channel":"time-remap","time":1})).unwrap();
 assert_eq!(animation::local_time(&result,&schema,&child,1.0).unwrap(),0.75);
}

fn assert_root_stretch_roundtrip(start:i64){
 for authored_curve in [false,true]{
  let (schema,mut doc,id)=fixture();
  doc["instances"][&id]["timing"]=json!({"start":start,"offset":3});
  let span=4.0-start as f64;
  if authored_curve{
   doc=remap(&doc,&schema,&id,json!([
    {"id":"begin","time":3,"value":10,"easing":"ease-in"},
    {"id":"middle","time":3.0+span/2.0,"value":7},
    {"id":"end","time":3.0+span,"value":15}
   ]));
  }
  let child=doc["instances"][&id]["values"]["child"]["$instance"].as_str().unwrap().to_owned();
  let slow=commands::apply(&doc,&schema,"time-remap/stretch",&json!({"expectedRevision":doc["revision"],"instanceId":id,"factor":2})).unwrap();
  assert_eq!(slow["settings"]["duration"],8);
  assert_eq!(slow["instances"][&id]["timing"],json!({"start":start*2,"offset":3}));
  assert_eq!(slow["instances"][&child],doc["instances"][&child]);
  for index in 0..=16{
   let visible_start=(start as f64).max(0.0);
   let time=visible_start+(4.0-visible_start)*index as f64/16.0;
   for target in [&id,&child]{
    assert!((animation::local_time(&slow,&schema,target,time*2.0).unwrap()-animation::local_time(&doc,&schema,target,time).unwrap()).abs()<1e-10);
   }
  }
  let restored=commands::apply(&slow,&schema,"time-remap/stretch",&json!({"expectedRevision":slow["revision"],"instanceId":id,"factor":0.5})).unwrap();
  assert_eq!(restored["settings"],doc["settings"]);
  assert_eq!(restored["instances"][&id]["timing"],doc["instances"][&id]["timing"]);
  if authored_curve{
   assert_eq!(restored["instances"][&id]["timeRemap"],doc["instances"][&id]["timeRemap"]);
  }else{
   let keys=restored["instances"][&id]["timeRemap"]["keyframes"].as_array().unwrap();
   let first=3.0_f64.min(3.0-start as f64);assert_eq!(keys[0]["time"].as_f64().unwrap(),first);assert_eq!(keys[0]["value"].as_f64().unwrap(),first);
   assert_eq!(keys[1]["time"].as_f64().unwrap(),3.0+span);assert_eq!(keys[1]["value"].as_f64().unwrap(),3.0+span);
   assert_eq!(keys[0]["id"],slow["instances"][&id]["timeRemap"]["keyframes"][0]["id"]);
  }
 }
}

#[test]
fn root_stretch_scales_positive_placement_with_the_project(){
 assert_root_stretch_roundtrip(1);
}

#[test]
fn root_stretch_scales_negative_placement_with_the_project(){
 assert_root_stretch_roundtrip(-2);
}

#[test]
fn root_stretch_initializes_the_entire_declared_window(){
 let (schema,mut doc,id)=fixture();
 doc["instances"][&id]["timing"]=json!({"start":1,"duration":8,"offset":3});
 let slow=commands::apply(&doc,&schema,"time-remap/stretch",&json!({"expectedRevision":0,"instanceId":id,"factor":2})).unwrap();
 assert_eq!(slow["settings"]["duration"],8);
 assert_eq!(slow["instances"][&id]["timing"],json!({"start":2,"duration":16,"offset":3}));
 let keys=slow["instances"][&id]["timeRemap"]["keyframes"].as_array().unwrap();
 assert_eq!(keys[0]["time"],1);assert_eq!(keys[0]["value"],2);
 assert_eq!(keys[1]["time"],19);assert_eq!(keys[1]["value"],11);
 for index in 0..=16{
  let time=1.0+8.0*index as f64/16.0;
  assert_eq!(animation::local_time(&slow,&schema,&id,time*2.0).unwrap(),animation::local_time(&doc,&schema,&id,time).unwrap());
 }
 let restored=commands::apply(&slow,&schema,"time-remap/stretch",&json!({"expectedRevision":slow["revision"],"instanceId":id,"factor":0.5})).unwrap();
 assert_eq!(restored["settings"],doc["settings"]);
 assert_eq!(restored["instances"][&id]["timing"],doc["instances"][&id]["timing"]);
 assert_eq!(restored["instances"][&id]["timeRemap"]["keyframes"][1]["time"],11);
}
#[test]
fn initializing_stretch_retains_the_clock_outside_a_trimmed_window(){
 let(schema,mut doc,root)=fixture();let id=doc["instances"][&root]["values"]["child"]["$instance"].as_str().unwrap().to_owned();doc["instances"][&id]["timing"]=json!({"start":0,"duration":1});
 let slow=commands::apply(&doc,&schema,"time-remap/stretch",&json!({"instanceId":id,"factor":2,"expectedRevision":0})).unwrap();
 assert_eq!(animation::local_time(&slow,&schema,&id,4.0).unwrap(),2.0);
 let occurrences=time_remap::project_intervals_window(&slow,&schema,&id,Interval{start:2.0,end:2.0},false,false).unwrap();
 assert_eq!(occurrences.len(),1);assert_eq!(occurrences[0].start,4.0);
}

#[test]
fn all_time_curve_mutations_respect_locked_instances_and_camera() {
    let (mut schema, mut doc, root) = fixture();
    let child = doc["instances"][&root]["values"]["child"]["$instance"].as_str().unwrap().to_owned();
    schema["components"]["root"]["parameters"]["child"]["editableTiming"] = json!(false);
    doc["instances"]["test-camera"] = json!({"componentId":"camera","values":{"zoom":1,"x":0,"y":0,"rotation":0},"tracks":{},"timing":{"start":0}});
    doc["cameraInstanceId"] = json!("test-camera");
    document::validate(&doc, &schema).unwrap();
    let mut invalid=doc.clone();
    invalid["version"]=json!(2);
    invalid["instances"]["test-camera"]["timeRemap"]=json!({"keyframes":[{"id":"camera-key","time":0,"value":1,"easing":"linear"}]});
    assert!(document::validate(&invalid,&schema).is_err(),"Loaded camera data must preserve the independent project clock");
    for id in [child.as_str(), "test-camera"] {
        for (operation, payload) in [
            ("time-remap", json!({"remap":{"keyframes":[{"time":0,"value":0},{"time":1,"value":2}]}})),
            ("time-remap", json!({"remap":null})),
            ("time-remap/stretch", json!({"factor":2})),
            ("time-remap/retime", json!({"operation":"add","time":0.5,"timeSpace":"local"})),
            ("keyframe/set", json!({"channel":"time-remap","time":0.5,"value":1})),
            ("keyframe/edit", json!({"channel":"time-remap","keyframeId":"missing","value":1})),
            ("keyframe/remove", json!({"channel":"time-remap","keyframeId":"missing"})),
        ] {
            let mut request = payload;
            request["instanceId"] = json!(id);
            request["expectedRevision"] = doc["revision"].clone();
            let error = commands::apply(&doc, &schema, operation, &request).unwrap_err().to_string();
            assert!(error.contains(if id == "test-camera" { "project clock" } else { "editableTiming" }), "{operation}: {error}");
        }
    }
}

#[test]
fn audio_project_placement_converts_parent_clock_and_rejects_repeated_cuts() {
 let (mut schema,doc,root)=fixture();
 schema["components"]["mh.audio"]=json!({"audio":{"asset":"asset"},"parameters":{"asset":{"kind":"asset","label":"Audio","accept":["audio","video"]}}});
 let asset=json!({"$asset":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","kind":"audio","name":"voice.wav"});
 let mapped=remap(&doc,&schema,&root,json!([{"time":0,"value":0},{"time":4,"value":8}]));
 let added=commands::apply(&mapped,&schema,"audio",&json!({"operation":"add","ownerId":root,"asset":asset,"start":0.5,"duration":5,"timeSpace":"project","expectedRevision":mapped["revision"]})).unwrap();
 let sound=added["instances"][&root]["sounds"][0]["$instance"].as_str().unwrap();
 assert_eq!(added["instances"][sound]["timing"]["start"],1);
 let repeated=remap(&added,&schema,&root,json!([{"time":0,"value":0},{"time":2,"value":4},{"time":4,"value":0}]));
 let error=commands::apply(&repeated,&schema,"audio",&json!({"operation":"add","ownerId":root,"asset":asset,"start":1.5,"timeSpace":"project","expectedRevision":repeated["revision"]})).unwrap_err().to_string();
 assert!(error.contains("timeSpace=parent"),"{error}");
 for (request,field) in [(json!({"operation":"add"}),"ownerId"),(json!({"operation":"duplicate"}),"instanceId"),(json!({"operation":"reparent","instanceId":sound}),"ownerId")] {
  let mut request=request;request["expectedRevision"]=added["revision"].clone();
  assert!(commands::apply(&added,&schema,"audio",&request).unwrap_err().to_string().contains(field));
 }
}

#[test]
fn shared_golden_curves_match_sdk_and_project_back_to_the_sample() {
 let vectors:Value=serde_json::from_str(include_str!("fixtures/time-remap-golden.json")).unwrap();
 let tolerance=vectors["tolerance"].as_f64().unwrap();
 let (schema,mut doc,root)=fixture();doc["version"]=json!(3);
 for case in vectors["cases"].as_array().unwrap() {
  doc["instances"][&root]["timeRemap"]=case["remap"].clone();
  document::validate(&doc,&schema).unwrap();
  for sample in case["samples"].as_array().unwrap().iter().rev() {
   let time=sample["time"].as_f64().unwrap();let expected=sample["value"].as_f64().unwrap();
   let actual=animation::local_time(&doc,&schema,&root,time).unwrap();
   assert!((actual-expected).abs()<tolerance,"{} at {time}: {actual} != {expected}",case["name"]);
   if time>0.0&&time<4.0 {
    let hits=time_remap::project_intervals(&doc,&schema,&root,Interval{start:expected,end:expected},false).unwrap();
    assert!(hits.iter().any(|hit|hit.start<=time+tolerance&&hit.end>=time-tolerance),"{} at {time} is absent from projection",case["name"]);
   }
  }
 }
}
