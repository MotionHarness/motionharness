//! Optional editor metadata. It never changes authored audio or source identity.
use super::{domain, files};
use serde_json::{json, Value};
use std::path::Path;

pub const FILE: &str = ".mh/standard-audio-layout.json";

/// Opaque host fingerprint: canonical object order and normalized JSON numbers.
/// Browsers carry this token from the accepted host snapshot, never recreate it.
pub fn fingerprint(audio: &Value) -> String {
    fn sorted(value: &Value) -> Value {
        match value {
            Value::Object(object) => {
                let mut keys: Vec<_> = object.keys().collect(); keys.sort();
                Value::Object(keys.into_iter().map(|key| (key.clone(), sorted(&object[key]))).collect())
            }
            Value::Array(array) => Value::Array(array.iter().map(sorted).collect()),
            _ => value.clone(),
        }
    }
    let mut normalized = if audio.is_array() { audio.clone() } else { json!([]) };
    domain::normalize_numbers(&mut normalized);
    files::hash(&serde_json::to_vec(&sorted(&normalized)).expect("JSON audio"))
}

pub fn matching(value: &Value, audio: &Value) -> Option<Value> {
    let count = audio.as_array().map_or(0, Vec::len);
    let rows = value["rows"].as_array()?;
    if value["version"] != 1 || value["audioFingerprint"] != fingerprint(audio)
        || rows.len() != count || rows.iter().any(|row| !row.is_null() && !row.as_u64().is_some_and(|row| row < count as u64)) {
        return None;
    }
    Some(json!({"version":1,"audioFingerprint":value["audioFingerprint"],"rows":rows}))
}

pub fn for_config(value: &Value, config: &Value) -> Option<Value> {
    if domain::project::project_type(config).ok()? != "standard" { return None; }
    matching(value, &config["audio"])
}

pub fn read(root: &Path) -> Option<Value> { files::json(&root.join(FILE)).ok() }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fingerprints_ordered_references_and_accepts_only_bounded_matching_rows() {
        let audio = json!([{"src":"same.wav","start":0},{"src":"same.wav","start":1}]);
        let layout = json!({"version":1,"audioFingerprint":fingerprint(&audio),"rows":[1,0]});
        assert!(matching(&layout, &audio).is_some());
        assert_eq!(fingerprint(&audio),fingerprint(&json!([{"start":0.0,"src":"same.wav"},{"start":1.0,"src":"same.wav"}])));
        assert!(matching(&layout,&json!([audio[1],audio[0]])).is_none());
        for rows in [json!([0]),json!([0,2]),json!([-1,0]),json!([0.5,0]),json!(["0",0])] {
            let mut invalid=layout.clone();invalid["rows"]=rows;assert!(matching(&invalid,&audio).is_none());
        }
        let mut unknown=layout.clone();unknown["version"]=json!(2);assert!(matching(&unknown,&audio).is_none());
    }
}
