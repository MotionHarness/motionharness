use super::*;
use std::collections::BTreeMap;

const MAX_BYTES: usize = 10 * 1024 * 1024;

fn uploads(operation: &str, input: &Value, result: &mut BTreeMap<String, (Value, Vec<u8>)>) -> Result<()> {
    if operation == "batch" {
        for item in input["operations"].as_array().into_iter().flatten() {
            uploads(item["type"].as_str().unwrap_or(""), item, result)?;
        }
    } else if operation == "markers" {
        if let Some(items) = input.get("attachmentUploads") {
            for item in items.as_array().context("attachmentUploads must be an array")? {
                let reference = &item["reference"];
                if !domain::values::original(reference) { bail!("Marker uploads require a stored file reference"); }
                let bytes = assets::decode(domain::string(&item["base64"])?)?;
                if bytes.len() > MAX_BYTES { bail!("Marker attachments must not exceed 10 MiB each"); }
                if files::hash(&bytes) != reference["$asset"] { bail!("Marker attachment content differs from its reference"); }
                let (kind, _) = super::super::assets::identify(&bytes).unwrap_or(("file", "application/octet-stream"));
                if reference["kind"] != kind { bail!("Original kind differs"); }
                result.insert(domain::string(&reference["$asset"])?.into(), (reference.clone(), bytes));
            }
        }
    }
    Ok(())
}

impl Session {
    /// Originals stay outside document data, undo history and Hook text.
    /// Shared retention checks verify that the committed references exist.
    pub(super) async fn save_marker_attachments(&self, operation: &str, input: &Value) -> Result<()> {
        let mut originals = BTreeMap::new();
        uploads(operation, input, &mut originals)?;
        if originals.is_empty() { return Ok(()); }
        let mut assets = self.assets.lock().await;
        for (reference, bytes) in originals.values() { assets.import_attachment(bytes, domain::string(&reference["name"])?)?; }
        Ok(())
    }
}
