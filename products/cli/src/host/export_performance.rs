//! Optional metrics attached to one ordinary export. No additional renderer/process.
use super::files;
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path, time::Instant};

pub struct ExportPerformance {
    pub report: Value,
    pub started: Instant,
    frames: BTreeMap<u64, Value>,
}
impl ExportPerformance {
    pub fn new(id: &str, snapshot: &Value, plan: &Value, environment: Value, started: Instant) -> Self {
        // Discovery is parallel: its array order is not part of asset identity.
        // Store the canonical manifest as well, so fingerprints are auditable.
        let mut assets: Vec<Value> = snapshot["sourceAssets"].as_array().into_iter().flatten()
            .map(|asset| json!([asset["$asset"], asset["kind"], asset["name"]])).collect();
        assets.sort_by_cached_key(Value::to_string);
        let assets_hash = files::hash(serde_json::to_string(&assets).unwrap().as_bytes());
        Self { started, frames: BTreeMap::new(), report: json!({
            "format":"MH_EXPORT_PERFORMANCE_V1", "id":id,
            "createdAt":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs().to_string(),
            "status":"running", "context":{"project":snapshot["document"]["title"].as_str().or(snapshot["schema"]["id"].as_str()), "sourceHash":snapshot["sourceHash"], "documentHash":snapshot["documentHash"], "buildId":snapshot["buildId"], "assetsHash":assets_hash,"assetsHashScheme":"sorted-source-assets-v1","sourceAssets":assets},
            "environment":environment,"request":plan["request"],"expectedFrames":plan["frameCount"],"stages":{},"frames":[],
            "clock":"totalMs and host stages use host monotonic time; per-frame timestamps use page recorder origin. Nested stages and encode latency overlap. File-picker and download time excluded."
        }) }
    }
    pub fn stage(&mut self, name: &str, start: Instant) {
        self.report["stages"][name] = json!(start.elapsed().as_secs_f64()*1000.0);
    }
    pub fn capture(&mut self, index:u64, ms:f64) {
        let time=self.report["request"]["start"].as_f64().unwrap()+index as f64/self.report["request"]["fps"].as_f64().unwrap();
        let row=self.frames.entry(index).or_insert_with(||json!({"index":index,"time":time}));
        row["hostCaptureMs"]=json!(ms);
        if index==0 && self.report["stages"]["firstCaptureMs"].is_null() { self.report["stages"]["firstCaptureMs"]=json!(self.started.elapsed().as_secs_f64()*1000.0); }
    }
    pub fn merge(&mut self, batch:&Value) -> Result<()> {
        let rows=batch["frames"].as_array().context("Expected frame metrics")?;
        if rows.len()>128 {bail!("Performance batch too large");}
        let stages=batch["stages"].as_object().context("Expected stage metrics")?;
        let limit=self.report["expectedFrames"].as_u64().context("Invalid frame count")?;
        let allowed=["index","time","startMs","totalMs","prepareMs","reactMs","readyMs","captureMs","decodeMs","drawMs","submitMs","audioMs","audioMixMs","audioSubmitMs","imageReadyMs","encodeStartMs","encodedAtMs","encodeLatencyMs","encodedBytes","pngBytes","workerIndex","queueWaitMs","sampleCount","blendMs"];
        // Validate the entire batch before mutating stored metrics.
        for row in rows {
            let index=row["index"].as_u64().filter(|i|*i<limit).context("Performance frame outside export")?;
            for (key,value) in row.as_object().context("Invalid frame metrics")? {
                if key=="keyFrame" { if !value.is_boolean(){bail!("Invalid keyframe flag");} }
                else if !allowed.contains(&key.as_str()) || !value.as_f64().is_some_and(|v|v.is_finite()&&v>=0.0) {bail!("Invalid frame metric");}
            }
            let expected=self.report["request"]["start"].as_f64().unwrap()+index as f64/self.report["request"]["fps"].as_f64().unwrap();
            if !row["time"].as_f64().is_some_and(|v|(v-expected).abs()<0.00001){bail!("Invalid frame time");}
        }
        for (key,value) in stages { if key.len()>64 || key.starts_with("host") || key=="firstCaptureMs" || !value.as_f64().is_some_and(|v|v.is_finite()&&v>=0.0) {bail!("Invalid stage metric");} }
        for row in rows {
            let stored=self.frames.entry(row["index"].as_u64().unwrap()).or_insert_with(||json!({}));
            stored.as_object_mut().unwrap().extend(row.as_object().unwrap().clone());
        }
        self.report["stages"].as_object_mut().unwrap().extend(stages.clone());
        if batch["encoder"].is_object() {self.report["encoder"]=batch["encoder"].clone();}
        if batch["diagnosticError"].is_string() {self.report["diagnosticError"]=batch["diagnosticError"].clone();}
        Ok(())
    }
    pub fn read(&self) -> Value {
        let mut report=self.report.clone();
        report["frames"]=json!(self.frames.values().collect::<Vec<_>>());
        report
    }
    pub fn finish(&mut self, state:&Value, artifact:Option<&Path>) {
        self.report["status"]=state["phase"].clone();
        self.report["totalMs"]=json!(self.started.elapsed().as_secs_f64()*1000.0);
        if state["error"].is_string(){self.report["error"]=state["error"].clone();}
        if let Some(size)=artifact.and_then(|p|p.metadata().ok()).map(|m|m.len()){self.report["outputBytes"]=json!(size);}
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_batches_and_preserves_host_clock() -> Result<()> {
        let mut perf=ExportPerformance::new("id",&json!({}),&json!({"frameCount":2,"request":{"start":1.0,"fps":10.0}}),json!({}),Instant::now());
        perf.capture(0,2.0);
        perf.merge(&json!({"frames":[{"index":0,"time":1.0,"totalMs":9.0}],"stages":{"prepareMs":3.0}}))?;
        assert_eq!(perf.read()["frames"][0]["hostCaptureMs"],2.0);
        assert!(perf.merge(&json!({"frames":[{"index":2,"time":1.2}],"stages":{}})).is_err());
        assert!(perf.merge(&json!({"frames":[{"index":1,"time":1.1,"totalMs":-1}],"stages":{}})).is_err());
        assert!(perf.merge(&json!({"frames":[],"stages":{"firstCaptureMs":0}})).is_err());
        assert_eq!(perf.read()["frames"].as_array().unwrap().len(),1);
        Ok(())
    }
    #[test]
    fn asset_fingerprint_ignores_discovery_order_but_detects_changed_assets() {
        let a = json!({"$asset":"a","kind":"audio","name":"voice.wav"});
        let b = json!({"$asset":"b","kind":"font","name":"font.ttf"});
        let make = |assets: Value| ExportPerformance::new("id", &json!({"sourceAssets":assets}), &json!({"frameCount":1,"request":{"start":0,"fps":30}}), json!({}), Instant::now()).report["context"].clone();
        assert_eq!(make(json!([a,b])), make(json!([b,a])));
        assert_ne!(make(json!([a,b]))["assetsHash"], make(json!([a]))["assetsHash"]);
        let mut changed = b.clone(); changed["$asset"] = json!("new-content");
        assert_ne!(make(json!([a,b]))["assetsHash"], make(json!([a,changed]))["assetsHash"]);
    }

}

/// Fingerprint the JavaScript actually served, including development builds whose
/// native executable stays unchanged when only renderer code is edited.
pub fn code_hash(directories: &[&Path]) -> Result<String> {
    fn visit(root:&Path,path:&Path,rows:&mut Vec<(String,String)>) -> Result<()> {
        for entry in std::fs::read_dir(path)? {
            let entry=entry?;let path=entry.path();
            if entry.file_type()?.is_dir(){visit(root,&path,rows)?;}
            else if path.extension().is_some_and(|extension|extension=="js"){
                rows.push((path.strip_prefix(root)?.to_string_lossy().into_owned(),files::hash(&std::fs::read(path)?)));
            }
        }
        Ok(())
    }
    let mut fingerprints=Vec::new();
    for root in directories {let mut rows=Vec::new();visit(root,root,&mut rows)?;rows.sort();fingerprints.push(rows);}
    Ok(files::hash(serde_json::to_string(&fingerprints)?.as_bytes()))
}
