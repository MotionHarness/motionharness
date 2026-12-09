use super::*;
use crate::host::assets::{self as originals, Media, Original};
use std::collections::BTreeMap;

type MarkerOriginals = Vec<(Value, Arc<Original>)>;

pub(super) fn resolve(mut input: Value, uploads: Vec<assets::Upload>) -> Result<(Value, MarkerOriginals)> {
    if input["operation"] != "upsert" || input.get("attachmentUploads").is_some() {
        bail!("Invalid original upload");
    }
    let markers = input["markers"].as_array_mut().filter(|markers| markers.len() == 1)
        .context("Invalid original upload")?;
    let marker = markers[0].as_object_mut().context("Invalid original upload")?;
    let mut staged = uploads.into_iter().map(Some).collect::<Vec<_>>();
    let mut originals = Vec::new();
    let mut resolve = |value: &mut Value| -> Result<()> {
        if let Some(index) = value.get("upload") {
            let index = index.as_u64().and_then(|index| usize::try_from(index).ok())
                .context("Invalid original upload")?;
            let name = domain::string(&value["name"])?;
            let upload = staged.get_mut(index).and_then(Option::take).context("Invalid original upload")?;
            let (hash, original) = upload.into_original(Media::from_attachment)?;
            let reference = originals::reference(name, original.media.kind, &hash);
            *value = reference.clone();
            originals.push((reference, Arc::new(original)));
        }
        Ok(())
    };
    if let Some(attachments) = marker.get_mut("attachments").and_then(Value::as_array_mut) {
        for attachment in attachments { resolve(attachment)?; }
    }
    if let Some(screenshot) = marker.get_mut("screenshot") { resolve(screenshot)?; }
    if staged.iter().any(Option::is_some) { bail!("Invalid original upload"); }
    Ok((input, originals))
}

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
    pub(super) async fn save_marker_attachments(&self, operation: &str, input: &Value) -> Result<()> {
        let mut originals = BTreeMap::new();
        uploads(operation, input, &mut originals)?;
        if originals.is_empty() { return Ok(()); }
        let mut assets = self.assets.lock().await;
        for (reference, bytes) in originals.values() { assets.import_attachment(bytes, domain::string(&reference["name"])?)?; }
        Ok(())
    }
}
