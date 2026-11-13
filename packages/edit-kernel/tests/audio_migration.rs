use serde_json::{json,Value};
use mh_edit_kernel::{migration,markers,library};
#[test]
fn video_asset_migration_synchronizes_sound_but_retains_stale_marker_original(){
 let mut fixture:Value=serde_json::from_str(include_str!("fixtures/linked-video-migration.json")).unwrap();
 let root=fixture["document"]["rootInstanceId"].as_str().unwrap().to_owned();
 let video=fixture["document"]["instances"][&root]["values"]["video"]["$instance"].as_str().unwrap().to_owned();
 let sound=fixture["document"]["instances"][&video]["sounds"][0]["$instance"].as_str().unwrap().to_owned();
 let original=fixture["document"]["instances"][&video]["values"]["asset"].clone();
 fixture["document"]["timeMarkers"]=json!({"phrase":{"id":"phrase","timeSpace":"source","source":{"instanceId":sound,"asset":original,"stream":0,"duration":3},"start":0.25,"end":0.5,"label":"Speech"}});
 let before=fixture["document"].clone();
 let next=migration::reconcile(&before,&fixture["schema"],&fixture["next"],fixture["operations"].as_array().unwrap()).unwrap();
 assert_eq!(fixture["document"],before);
 assert_eq!(next["instances"][&video]["values"]["asset"],next["instances"][&sound]["values"]["asset"]);
 assert_ne!(next["instances"][&sound]["values"]["asset"],original);
 assert_eq!(next["timeMarkers"]["phrase"]["source"]["asset"],original);
 assert_eq!(markers::list(&next,&fixture["next"],&json!({})).unwrap()["markers"][0]["stale"],true);
 assert!(library::retained(&next,&fixture["next"],&[]).unwrap().contains(&original));
 assert_eq!(next["revision"].as_u64().unwrap(),before["revision"].as_u64().unwrap()+1);
}
