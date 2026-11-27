//! Optional editor metadata. It never changes authored audio or source identity.
//!
//! Studio remembers a display row per sound in [`LAYOUT_FILE`] for both project
//! types and matches rows to clips itself, so an outside edit to one sound leaves
//! the others in place. [`FILE`] holds the earlier Standard row vector, which is
//! only read to migrate projects and packages saved before the per-clip layout.
use super::{domain, files};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::Path;

pub const LAYOUT_FILE: &str = ".mh/audio-layout.json";
/// Legacy Standard rows, valid only for the exact audio they were saved with.
pub const FILE: &str = ".mh/standard-audio-layout.json";
const MAX_CLIPS: usize = 10_000;
const MAX_ROWS: u64 = 10_000;
const MAX_TEXT: usize = 256;

/// The structural rules shared with `readAudioLayout` in the project format:
/// version 2, unique non-empty keys, bounded rows and optional source names.
/// Anything else is discarded rather than blocking the project.
pub fn portable(value: &Value) -> Option<Value> {
    let text = |value: &Value| value.as_str().filter(|text| !text.is_empty() && text.encode_utf16().count() <= MAX_TEXT).map(str::to_owned);
    if value["version"] != 2 { return None; }
    let clips = value["clips"].as_array().filter(|clips| clips.len() <= MAX_CLIPS)?;
    let mut keys = HashSet::new();
    let clips = clips.iter().map(|clip| {
        let key = text(&clip["key"]).filter(|key| keys.insert(key.clone()))?;
        let row = clip["row"].as_u64().filter(|row| *row < MAX_ROWS)?;
        let mut item = json!({"key":key,"row":row});
        if let Some(source) = clip.get("source") { item["source"] = json!(text(source)?); }
        Some(item)
    }).collect::<Option<Vec<_>>>()?;
    Some(json!({"version":2,"clips":clips}))
}

pub fn read_layout(root: &Path) -> Option<Value> {
    files::json(&root.join(LAYOUT_FILE)).ok().and_then(|value| portable(&value))
}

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
    fn accepts_only_structurally_valid_per_clip_layouts() {
        let layout = json!({"version":2,"clips":[{"key":"root/a","row":3},{"key":"0f#0","row":0,"source":"1e"}]});
        assert_eq!(portable(&layout), Some(layout.clone()));
        assert_eq!(portable(&json!({"version":2,"clips":[{"key":"a","row":1,"extra":true}]})), Some(json!({"version":2,"clips":[{"key":"a","row":1}]})));
        for clips in [json!([{"key":"a","row":0},{"key":"a","row":1}]),json!([{"key":"","row":0}]),json!([{"key":"a","row":-1}]),
            json!([{"key":"a","row":0.5}]),json!([{"key":"a","row":MAX_ROWS}]),json!([{"key":"a","row":0,"source":null}]),json!([{"key":"x".repeat(MAX_TEXT+1),"row":0}])] {
            assert!(portable(&json!({"version":2,"clips":clips})).is_none());
        }
        assert!(portable(&json!({"version":1,"clips":[]})).is_none());
    }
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
