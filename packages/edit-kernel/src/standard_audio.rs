use anyhow::{bail,Context,Result};
use serde_json::{json,Value};
use crate::{number,object,string};
pub fn is_deletion(marker:&Value)->bool { marker["intent"]["kind"]=="delete-standard-audio" }
fn indices(request:&Value)->Result<Vec<usize>>{
 if let Some(list)=request.get("indices"){
  let array=list.as_array().context("Select at least one existing audio reference")?;
  if array.is_empty(){bail!("Select at least one existing audio reference");}
  let mut result=Vec::with_capacity(array.len());
  for value in array{
   let index=value.as_u64().and_then(|index|usize::try_from(index).ok()).context("Select an existing audio reference")?;
   if !result.contains(&index){result.push(index);}
  }
  return Ok(result);
 }
 Ok(vec![request["index"].as_u64().and_then(|index|usize::try_from(index).ok()).context("Select an existing audio reference")?])
}
pub fn request_deletion(document:&mut Value,request:&Value)->Result<()> {
 let targets=indices(request)?;
 let revision=number(&document["revision"])? as u64+1;
 let pending:std::collections::HashSet<String>=document["timeMarkers"].as_object().into_iter().flat_map(|markers|markers.values())
  .filter(|marker|is_deletion(marker))
  .filter_map(|marker|marker["intent"]["reference"]["id"].as_str().map(str::to_owned))
  .collect();
 let mut added=0usize;
 for index in targets{
  let track=document["audio"].as_array_mut().and_then(|audio|audio.get_mut(index)).context("Audio reference changed; inspect before deleting")?;
  if track.get("referenceId").is_none(){track["referenceId"]=crate::uuid();}
  let reference=track["referenceId"].clone();
  if reference.as_str().is_some_and(|id|pending.contains(id)){continue;}
  let original=track.clone();track["muted"]=json!(true);
  let start=original.get("start").cloned().unwrap_or(json!(0));
  let name=string(&original["src"])?.rsplit('/').next().unwrap_or("Audio");
  let id=crate::uuid();
  let mut marker=json!({"id":id,"timeSpace":"project","start":start,"origin":"user","onResolve":"delete",
   "label":format!("删除音频引用 {} · #{}",name,index+1),
   "notes":"请检查这次音频引用及代码依赖，清理对应配置并验证预览与导出后，再确认此标记完成。保留素材原文件。",
   "intent":{"kind":"delete-standard-audio","reference":{"id":reference,"index":index,"clip":original},"restoreMuted":original.get("muted").cloned().unwrap_or(Value::Null)},
   "requestVersion":revision});
  if let Some(duration)=original.get("duration"){if number(duration)?>0.0{marker["end"]=json!(number(&start)?+number(duration)?);}}
  if document.get("timeMarkers").is_none(){document["timeMarkers"]=json!({});}
  document["timeMarkers"][string(&id)?]=marker;
  added+=1;
 }
 if added==0{bail!("This audio reference is already pending deletion");}
 crate::markers::assign_numbers(document)?;
 Ok(())
}
pub fn validate_deletion(document:&Value,marker:&Value)->Result<()> {
 let intent=&marker["intent"];let reference=&intent["reference"];
 if !crate::standard::is_standard(document)||marker["timeSpace"]!="project"||marker.get("target").is_some()
  ||marker["onResolve"]!="delete"||marker.get("completion").is_some()
  ||object(intent)?.keys().any(|key|!["kind","reference","restoreMuted"].contains(&key.as_str()))
  ||object(reference)?.keys().any(|key|!["id","index","clip"].contains(&key.as_str()))
  ||!crate::identity(&reference["id"])||reference["clip"]["referenceId"]!=reference["id"]
  ||!reference["clip"].is_object()||reference["index"].as_u64().is_none()
  ||(!intent["restoreMuted"].is_null()&&!intent["restoreMuted"].is_boolean()) {
  bail!("Invalid pending Standard audio deletion");
 }
 if let Some(track)=document["audio"].as_array().into_iter().flatten().find(|track|track["referenceId"]==reference["id"]){
  if track["muted"]!=true{bail!("Pending audio deletion must remain muted; cancel its deletion request to restore playback");}
 }
 Ok(())
}
pub fn restore_deletion(document:&mut Value,marker:&Value)->Result<()> {
 if !is_deletion(marker){return Ok(());}
 if let Some(track)=document["audio"].as_array_mut().into_iter().flatten().find(|track|track["referenceId"]==marker["intent"]["reference"]["id"]){
  if marker["intent"]["restoreMuted"].is_null(){track.as_object_mut().context("Invalid audio reference")?.shift_remove("muted");}
  else{track["muted"]=marker["intent"]["restoreMuted"].clone();}
 }
 Ok(())
}
pub fn ensure_removed(document:&Value,marker:&Value)->Result<()> {
 if is_deletion(marker)&&document["audio"].as_array().into_iter().flatten().any(|track|track["referenceId"]==marker["intent"]["reference"]["id"]){
  bail!("The selected audio reference still exists; check its configuration and scene dependencies, remove that reference and verify before completing the deletion request");
 }
 Ok(())
}

#[cfg(test)]
mod tests {
 use super::*;
 fn fixture(muted:Option<bool>)->Result<(Value,Value)>{
  let mut track=json!({"src":"hit.wav","start":1,"offset":0.25,"duration":1});if let Some(muted)=muted{track["muted"]=json!(muted);}
  let config=json!({"version":3,"projectType":"standard","runtimeVersion":1,"entry":"scene.js","width":100,"height":100,"duration":8,"fps":30,"audio":[track,track]});
  Ok((crate::standard::create(&config)?,config))
 }
 #[test]
 fn identifies_one_use_and_cancel_restores_its_original_mute_even_after_reordering()->Result<()> {
  for muted in [None,Some(false),Some(true)]{
   let (document,config)=fixture(muted)?;
   let deleted=crate::standard::apply(&document,&config,"audio/config",&json!({"operation":"delete","index":0,"expectedRevision":0}))?;
   assert_eq!(deleted["audio"][1],document["audio"][1]);assert_eq!(deleted["audio"][0]["muted"],true);
   let marker=crate::markers::pending(&deleted)?.remove(0);assert_eq!(marker["intent"]["reference"]["index"],0);assert!(marker.get("target").is_none());
   let mut next_config=crate::standard::audio_config(&config,&deleted)?;
   let request=json!({"operation":"complete","expectedRevision":deleted["revision"],"completions":[{"id":marker["id"],"requestVersion":marker["requestVersion"]}]});
   assert!(crate::standard::apply(&deleted,&next_config,"markers",&request).is_err());
   next_config["audio"].as_array_mut().unwrap().swap(0,1);
   let reordered=crate::standard::reconcile(&deleted,&config,&next_config,&[])?;
   let cancelled=crate::standard::apply(&reordered,&next_config,"markers",&json!({"operation":"remove","expectedRevision":reordered["revision"],"ids":[marker["id"]]}))?;
   assert_eq!(cancelled["audio"][1].get("muted"),document["audio"][0].get("muted"));assert_eq!(cancelled["audio"][0],document["audio"][1]);
   assert!(crate::markers::pending(&cancelled)?.is_empty());
  }
  Ok(())
 }
 #[test]
 fn only_confirms_after_the_exact_reference_is_removed_and_rejects_duplicate_identities()->Result<()> {
  let (document,config)=fixture(None)?;
  let deleted=crate::standard::apply(&document,&config,"audio/config",&json!({"operation":"delete","index":0,"expectedRevision":0}))?;
  let marker=crate::markers::pending(&deleted)?.remove(0);let mut changed=crate::standard::audio_config(&config,&deleted)?;
  changed["audio"][1]["referenceId"]=changed["audio"][0]["referenceId"].clone();assert!(crate::project::validate(&changed).is_err());
  changed["audio"].as_array_mut().unwrap().remove(1);
  let wrong=crate::standard::reconcile(&deleted,&config,&changed,&[])?;assert!(ensure_removed(&wrong,&marker).is_err());
  changed["audio"]=json!([document["audio"][1]]);
  let cleaned=crate::standard::reconcile(&deleted,&config,&changed,&[])?;
  let completed=crate::standard::apply(&cleaned,&changed,"markers",&json!({"operation":"complete","expectedRevision":cleaned["revision"],"completions":[{"id":marker["id"],"requestVersion":marker["requestVersion"]}]}))?;
  assert_eq!(completed["audio"][0],document["audio"][1]);assert!(crate::markers::pending(&completed)?.is_empty());
  Ok(())
 }
 #[test]
 fn deletion_and_cancellation_share_audio_and_marker_undo_history()->Result<()> {
  let (document,config)=fixture(None)?;let deleted=crate::standard::apply(&document,&config,"audio/config",&json!({"operation":"delete","index":0,"expectedRevision":0}))?;
  let next_config=crate::standard::audio_config(&config,&deleted)?;let mut history=crate::undo::History::default();history.record(&document,&deleted,&config,true)?;
  let undo=history.prepare("undo",&deleted,&next_config)?;assert_eq!(undo.document["audio"],document["audio"]);assert!(crate::markers::pending(&undo.document)?.is_empty());
  let undone=undo.document.clone();history.commit(undo)?;assert_eq!(history.prepare("redo",&undone,&config)?.document["audio"],deleted["audio"]);
  Ok(())
 }
 #[test]
 fn batch_deletes_multiple_references_in_one_step_and_skips_already_pending()->Result<()> {
  let (document,config)=fixture(None)?;
  let first=crate::standard::apply(&document,&config,"audio/config",&json!({"operation":"delete","index":0,"expectedRevision":0}))?;
  let first_config=crate::standard::audio_config(&config,&first)?;
  let both=crate::standard::apply(&first,&first_config,"audio/config",&json!({"operation":"delete","indices":[0,1,1],"expectedRevision":first["revision"]}))?;
  assert_eq!(both["audio"][0]["muted"],true);assert_eq!(both["audio"][1]["muted"],true);
  let markers=crate::markers::pending(&both)?;assert_eq!(markers.len(),2);
  let ids:Vec<Value>=markers.iter().map(|marker|marker["id"].clone()).collect();
  let both_config=crate::standard::audio_config(&first_config,&both)?;
  let cancelled=crate::standard::apply(&both,&both_config,"markers",&json!({"operation":"remove","ids":ids,"expectedRevision":both["revision"]}))?;
  assert!(cancelled["audio"][0].get("muted").is_none());assert!(cancelled["audio"][1].get("muted").is_none());
  assert!(crate::markers::pending(&cancelled)?.is_empty());
  Ok(())
 }
}
