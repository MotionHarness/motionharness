//! Observers of committed work. Nothing here participates in editing or recovery decisions.
use super::*;

pub(super) struct RequestTelemetry { source: &'static str, operation: uuid::Uuid, parent: Option<String> }
impl RequestTelemetry {
    pub(super) fn new(request: &Request<Body>) -> Self {
        Self { source: if request.headers().get("x-mh-source").is_some_and(|value| value == "cli") {"cli"} else {"studio"},
            operation: uuid::Uuid::new_v4(), parent: request.headers().get("x-mh-operation").and_then(|value|value.to_str().ok()).filter(|value|uuid::Uuid::parse_str(value).is_ok()).map(str::to_owned) }
    }
    pub(super) fn fields(&self) -> Value { json!({"source":self.source,"operation_id":self.operation.to_string(),"parent_operation_id":self.parent}) }
}

fn edit_action(action: &str) -> bool {
    matches!(action,"rename"|"instance/rename"|"camera"|"audio"|"audio/config"|"time-remap"|"time-remap/stretch"|"time-remap/retime"|"markers"|"batch"|"edit"|"settings"|"timing"|"list"|"stagger"|"table"|"sequence"|"reset"|"effects"|"geometry"|"library"|"bake"|"undo"|"redo"|"history/seek"|"document/reload"|"migrate"|"assets/import"|"assets/replace"|"assets/library-replace"|"assets/device/use"|"component/action"|"component/control"|"keyframes/selection"|"keyframe/set"|"keyframe/edit"|"keyframe/remove"|"keyframe/loop")
}

impl Session {
    pub(super) fn record_request_failure(&self, path: &str, request: &RequestTelemetry, error: &anyhow::Error, duration_ms: u64) {
        let Some(action)=path.strip_prefix("/api/") else {return};
        let name=if action=="markers" {"marker.failed"} else if edit_action(action) {"edit.failed"}
            else if action.starts_with("checkpoints/") && ["create","restore","recover-work","collect"].contains(&action.trim_start_matches("checkpoints/")) {"checkpoint.failed"}
            else if action=="exports/start" {"export.rejected"} else {return};
        let mut fields=request.fields();fields["action"]=json!(action);fields["duration_ms"]=json!(duration_ms);
        fields["error_code"]=json!(crate::telemetry::error_code(error));
        crate::telemetry::record_project(&self.root,&self.id,name,fields);
    }
    pub(super) fn record_committed_edit(&self, action: &str, input: &Value, before: &Value, after: &Value, request: &RequestTelemetry, handoff: bool) {
        if !edit_action(action) {return;}
        let mut fields=request.fields();fields["action"]=json!(action);
        fields["item_count"]=json!(input["operations"].as_array().map_or(1,Vec::len));
        fields["attachment_count"]=json!(input["attachmentUploads"].as_array().map_or(0,Vec::len));
        crate::telemetry::record_project(&self.root,&self.id,"edit.completed",fields.clone());
        if action=="markers" || action=="batch" {
            for (name,count) in marker_results(input,before,after) {
                fields["item_count"]=json!(count);
                crate::telemetry::record_project(&self.root,&self.id,name,fields.clone());
            }
        }
        if handoff { crate::telemetry::record_project(&self.root,&self.id,"pro.handoff_completed",fields); }
    }
}

fn marker_results(input: &Value, before: &Value, after: &Value) -> Vec<(&'static str,usize)> {
    fn completions<'a>(input: &'a Value, ids: &mut HashSet<&'a str>) {
        if input["operation"]=="complete" {for item in input["completions"].as_array().into_iter().flatten(){if let Some(id)=item["id"].as_str(){ids.insert(id);}}}
        for operation in input["operations"].as_array().into_iter().flatten().filter(|item|item["type"]=="markers") {completions(operation,ids);}
    }
    let mut completed=HashSet::new();completions(input,&mut completed);
    let previous=before["timeMarkers"].as_object();let next=after["timeMarkers"].as_object();
    let old=|id:&str|previous.and_then(|items|items.get(id));let new=|id:&str|next.and_then(|items|items.get(id));
    let created=next.into_iter().flat_map(|items|items.keys()).filter(|id|old(id).is_none()).count();
    let removed=previous.into_iter().flat_map(|items|items.keys()).filter(|id|new(id).is_none()&&!completed.contains(id.as_str())).count();
    let updated=next.into_iter().flat_map(|items|items.iter()).filter(|(id,value)|old(id).is_some_and(|old|old!=*value)&&!completed.contains(id.as_str())).count();
    [("marker.created",created),("marker.updated",updated),("marker.removed",removed),("marker.completed",completed.len())].into_iter().filter(|(_,count)|*count>0).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn marker_counts_follow_the_committed_diff_and_do_not_count_auto_deletion_twice() {
        let before=json!({"timeMarkers":{"old":{"text":"one"},"done":{"text":"two"}}});
        let after=json!({"timeMarkers":{"old":{"text":"three"},"new":{"text":"four"}}});
        let input=json!({"operations":[{"type":"markers","operation":"complete","completions":[{"id":"done"}]}]});
        assert_eq!(marker_results(&input,&before,&after),vec![("marker.created",1),("marker.updated",1),("marker.completed",1)]);
    }
}
