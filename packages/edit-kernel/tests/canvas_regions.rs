use mh_edit_kernel::{commands,document};
use serde_json::{json,Value};

fn fixture()->(Value,Value){
 let vectors:Value=serde_json::from_str(include_str!("../../../products/cli/tests/fixtures/domain-contract.json")).unwrap();
 let schema=vectors["schema"].clone();let document=document::create(&schema,&json!({})).unwrap();(schema,document)
}
#[test]
fn pixel_regions_round_trip_and_change_the_instruction_version(){
 let (schema,doc)=fixture();
 let point=commands::apply(&doc,&schema,"markers",&json!({"operation":"upsert","expectedRevision":doc["revision"],"markers":[{"id":"area","label":"Change these pixels","start":1,"anchor":{"x":20,"y":30}}]})).unwrap();
 let region=commands::apply(&point,&schema,"markers",&json!({"operation":"upsert","expectedRevision":point["revision"],"markers":[{"id":"area","anchor":{"x":20,"y":30,"width":100,"height":60}}]})).unwrap();
 assert_eq!(region["timeMarkers"]["area"]["anchor"],json!({"x":20,"y":30,"width":100,"height":60}));
 assert_eq!(region["timeMarkers"]["area"]["number"],point["timeMarkers"]["area"]["number"]);
 assert_ne!(region["timeMarkers"]["area"]["requestVersion"],point["timeMarkers"]["area"]["requestVersion"]);
}
#[test]
fn incomplete_empty_negative_and_unknown_region_fields_are_rejected(){
 let (schema,doc)=fixture();
 for anchor in [json!({"x":0,"y":0,"width":20}),json!({"x":0,"y":0,"height":20}),json!({"x":0,"y":0,"width":0,"height":20}),json!({"x":0,"y":0,"width":20,"height":-1}),json!({"x":0,"y":0,"width":20,"height":20,"units":"screen"})]{
  assert!(commands::apply(&doc,&schema,"markers",&json!({"operation":"upsert","expectedRevision":doc["revision"],"markers":[{"id":"area","label":"Invalid","start":1,"anchor":anchor}]})).is_err());
 }
}
