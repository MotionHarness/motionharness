use super::*;
use crate::host::assets::{self as originals, Media, Original};
use axum::extract::{DefaultBodyLimit, FromRequest, Multipart};
use base64::Engine;
use sha2::{Digest, Sha256};
use std::io::{BufReader, Read, Write};
use tempfile::NamedTempFile;
use tokio::io::AsyncWriteExt;

pub(super) const UPLOAD_ROUTES: [&str; 3] = ["/api/assets/import", "/api/assets/replace", "/api/assets/library-replace"];

pub(super) fn is_multipart(request: &Request) -> bool {
    request.headers().get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("multipart/form-data"))
}

pub(super) struct Upload {
    file: NamedTempFile,
    hash: String,
}

async fn next_upload_chunk(part: &mut axum::extract::multipart::Field<'_>, cancel: &CancellationToken) -> Result<Option<Bytes>> {
    tokio::select! {
        result = part.chunk() => Ok(result?),
        _ = cancel.cancelled() => bail!("Session is closing"),
    }
}

pub(super) async fn read_upload(mut request: Request, scratch: &Path, cancel: &CancellationToken) -> Result<(Value, Upload)> {
    // The bound is on the edit parameters. The original goes straight to disk.
    const METADATA_LIMIT: usize = 64 * 1024;
    DefaultBodyLimit::disable().apply(&mut request);
    let mut parts = Multipart::from_request(request, &()).await.context("Invalid original upload")?;
    let mut metadata = None;
    let mut original = None;
    loop {
        let part = tokio::select! {
            result = parts.next_field() => result?,
            _ = cancel.cancelled() => bail!("Session is closing"),
        };
        let Some(mut part) = part else { break };
        match part.name() {
            Some("metadata") if metadata.is_none() => {
                let mut bytes = Vec::new();
                while let Some(chunk) = next_upload_chunk(&mut part, cancel).await? {
                    if chunk.len() > METADATA_LIMIT - bytes.len() {
                        bail!("Original upload metadata is too large");
                    }
                    bytes.extend_from_slice(&chunk);
                }
                metadata = Some(serde_json::from_slice(&bytes)?);
            }
            Some("file") if original.is_none() => {
                let file = tempfile::Builder::new().prefix("original-upload-").tempfile_in(scratch)
                    .context("Create original upload file")?;
                let mut writer = tokio::fs::File::from_std(file.reopen()?);
                // Drain buffered disk writes before removing staging on every exit.
                let received = async {
                    let mut digest = Sha256::new();
                    while let Some(chunk) = next_upload_chunk(&mut part, cancel).await? {
                        writer.write_all(&chunk).await.context("Write original upload")?;
                        digest.update(&chunk);
                    }
                    Ok::<_, anyhow::Error>(digest)
                }.await;
                let flushed = writer.flush().await.context("Write original upload");
                drop(writer);
                let digest = received?;
                flushed?;
                original = Some(Upload { file, hash: format!("{:x}", digest.finalize()) });
            }
            _ => bail!("Original upload requires one metadata field and one file field"),
        }
    }
    Ok((metadata.context("Original upload metadata required")?, original.context("Original file required")?))
}

#[derive(Clone)]
pub(super) enum BrowserOriginal {
    Bytes(Bytes, Media),
    File(PathBuf, Media),
}

impl BrowserOriginal {
    fn media(&self) -> Media {
        match self {
            Self::Bytes(_, media) | Self::File(_, media) => *media,
        }
    }

    fn gif_timing(&self) -> Result<Value> {
        match self {
            Self::Bytes(bytes, _) => originals::gif_timing(bytes.as_ref()),
            Self::File(path, _) => originals::gif_timing(BufReader::new(fs::File::open(path)?)),
        }
    }

    pub(super) async fn response(self) -> Result<Response> {
        match self {
            Self::Bytes(bytes, media) => {
                let size = bytes.len() as u64;
                Ok(original_response(Body::from(bytes), media.mime, size))
            }
            Self::File(path, media) => {
                let file = tokio::fs::File::open(path).await?;
                let size = file.metadata().await?.len();
                Ok(original_response(Body::from_stream(tokio_util::io::ReaderStream::new(file)), media.mime, size))
            }
        }
    }
}

pub(super) fn file_response(original: Original) -> Response {
    let body = Body::from_stream(tokio_util::io::ReaderStream::new(tokio::fs::File::from_std(original.file)));
    original_response(body, original.media.mime, original.size)
}

fn original_response(body: Body, mime: &'static str, size: u64) -> Response {
    let mut response = ([
        (header::CONTENT_TYPE, mime.to_owned()),
        (header::CONTENT_LENGTH, size.to_string()),
        (header::CACHE_CONTROL, "no-store".into()),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff".into()),
        (header::CONTENT_SECURITY_POLICY, "sandbox".into()),
    ], body).into_response();
    if mime == "application/octet-stream" {
        response.headers_mut().insert(header::CONTENT_DISPOSITION, header::HeaderValue::from_static("attachment"));
    }
    response
}

struct BrowserOriginalLease<'a> {
    session: &'a Session,
    id: uuid::Uuid,
}

impl Drop for BrowserOriginalLease<'_> {
    fn drop(&mut self) {
        self.session.browser_originals.lock().unwrap().remove(&self.id);
    }
}

pub(super) fn decode(text: &str) -> Result<Vec<u8>> {
    let text = text
        .chars()
        .filter_map(|c| match c {
            '-' => Some('+'),
            '_' => Some('/'),
            c if c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '=') => Some(c),
            _ => None,
        })
        .collect::<String>();
    let config = base64::engine::general_purpose::GeneralPurposeConfig::new()
        .with_decode_allow_trailing_bits(true)
        .with_decode_padding_mode(base64::engine::DecodePaddingMode::Indifferent);
    Ok(base64::engine::GeneralPurpose::new(&base64::alphabet::STANDARD, config).decode(text)?)
}

impl Session {
    async fn temporary_browser_asset(
        &self,
        original: BrowserOriginal,
        method: &str,
        thumbnail: bool,
        source_aspect: bool,
    ) -> Result<Value> {
        let media = original.media();
        let lease = BrowserOriginalLease { session: self, id: uuid::Uuid::new_v4() };
        self.browser_originals.lock().unwrap().insert(lease.id, original);
        let source = format!("{}/api/browser-original/{}", self.base, lease.id);
        self.browser_asset(&source, media, method, thumbnail, source_aspect).await
    }

    async fn browser_asset(&self, source: &str, media: Media, method: &str, thumbnail: bool, source_aspect: bool) -> Result<Value> {
        let options = json!({"source":source,"kind":media.kind,"mime":media.mime,"imageTools":format!("{}/api/image-tools",self.base),"audioTools":format!("{}/platform/audio-tools.js",self.base),"thumbnail":thumbnail,"thumbnailFit":if source_aspect {"source"} else {"contain"}});
        let page = self.page(Some((256, 192))).await?;
        let result = async {
            page.goto(format!("{}/discover", self.url)).await?;
            let expression = format!(
                "(async () => {{const tools=await import({});return tools.{}({});}})()",
                serde_json::to_string(&format!("{}/api/browser-assets", self.base))?,
                method,
                serde_json::to_string(&options)?
            );
            browser::evaluate(&page, expression, &self.cancel, Duration::from_secs(20)).await
        }
        .await;
        let _ = page.close().await;
        result
    }
    async fn validate_browser_original(&self, original: BrowserOriginal, hash: &str) -> Result<()> {
        if self.decoded.lock().await.contains(hash) {
            return Ok(());
        }
        if original.media().mime == "image/gif" {
            original.gif_timing()?;
        }
        self.temporary_browser_asset(original, "validateOriginal", false, false).await?;
        self.decoded.lock().await.insert(hash.to_owned());
        Ok(())
    }
    pub(super) async fn validate_original(&self, bytes: Bytes) -> Result<()> {
        let (kind, mime) = originals::identify(&bytes)?;
        let hash = files::hash(&bytes);
        self.validate_browser_original(BrowserOriginal::Bytes(bytes, Media { kind, mime }), &hash).await
    }
    pub(super) async fn validate_original_file(&self, path: &Path, media: Media, hash: &str) -> Result<()> {
        self.validate_browser_original(BrowserOriginal::File(path.to_owned(), media), hash).await
    }
    pub(super) async fn inspect_original(
        &self,
        bytes: Bytes,
        thumbnail: bool,
        source_aspect: bool,
    ) -> Result<Value> {
        let (kind, mime) = originals::identify(&bytes)?;
        let original = BrowserOriginal::Bytes(bytes, Media { kind, mime });
        let timing = (mime == "image/gif").then(|| original.gif_timing()).transpose()?;
        let mut info = self.temporary_browser_asset(original, "inspectOriginal", thumbnail, source_aspect).await?;
        if let Some(timing) = timing { apply_gif_timing(&mut info, timing); }
        Ok(info)
    }
    pub(super) async fn inspect_stored_original(&self, hash: &str, thumbnail: bool, source_aspect: bool) -> Result<Value> {
        let Original { file, media, .. } = self.open_original(hash).await?;
        let source = format!("{}/api/assets/{hash}", self.base);
        let mut info = self.browser_asset(&source, media, "inspectOriginal", thumbnail, source_aspect).await?;
        if media.mime == "image/gif" {
            apply_gif_timing(&mut info, originals::gif_timing(BufReader::new(file))?);
        }
        Ok(info)
    }

    pub(super) async fn open_original(&self, hash: &str) -> Result<Original> {
        let assets = self.assets.clone().lock_owned().await;
        let hash = hash.to_owned();
        self.jobs.spawn_blocking(move || assets.open_hash(&hash)).await?
    }
    pub(super) async fn asset_edit(
        &self,
        active: &Active,
        operation: &str,
        input: &Value,
        upload: Option<Upload>,
    ) -> Result<(Value, Option<Value>)> {
        if operation == "assets/device/use" {
            let (entry, bytes) =
                super::super::device_assets::original(domain::string(&input["assetId"])?.into())
                    .await?;
            let bytes = Bytes::from(bytes);
            self.validate_original(bytes.clone()).await?;
            let reference = entry["reference"].clone();
            let next = domain::commands::apply(
                &active.state["document"],
                &active.state["schema"],
                "library",
                &json!({"operation":"put","reference":reference,"label":entry["label"],"tags":entry["tags"],"expectedRevision":input["expectedRevision"]}),
            )?;
            self.assets
                .lock()
                .await
                .import(&bytes, domain::string(&reference["name"])?)?;
            return Ok((next, Some(reference)));
        }
        // Keep the bounded JSON form accepted by earlier Studio hosts and clients.
        let Upload { file, hash } = match upload {
            Some(upload) => upload,
            None => {
                let bytes = decode(input["base64"].as_str().context("Original bytes required")?)?;
                let mut file = NamedTempFile::new_in(self.scratch.path())?;
                file.write_all(&bytes)?;
                Upload { file, hash: files::hash(&bytes) }
            }
        };
        let name = input["name"].as_str().context("Original name required")?;
        let mut source = file.reopen()?;
        let size = source.metadata()?.len();
        let media = Media::from_file(&mut source)?;
        let reference = originals::reference(name, media.kind, &hash);
        let mut request = json!({"expectedRevision":input["expectedRevision"]});
        let route = match operation {
            "assets/import" => {
                request["operation"] = json!("put");
                request["reference"] = reference.clone();
                for name in ["label", "tags"] {
                    if let Some(value) = input.get(name) {
                        request[name] = value.clone();
                    }
                }
                "library"
            }
            "assets/replace" => {
                let id = domain::string(&input["instanceId"])?;
                let parameter = domain::string(&input["parameter"])?;
                let field = &active.state["schema"]["components"]
                    [domain::string(&active.state["document"]["instances"][id]["componentId"])?]
                    ["parameters"][parameter];
                if field["kind"] != "asset" {
                    bail!("Asset target changed or is not editable");
                }
                if !domain::values::asset_accepts(&field["accept"], &json!(media.kind)) {
                    bail!("This parameter requires {}", field["accept"]);
                }
                request["instanceId"] = input["instanceId"].clone();
                request["parameter"] = input["parameter"].clone();
                request["value"] = reference.clone();
                "edit"
            }
            "assets/library-replace" => {
                let hash = domain::string(&input["assetId"])?;
                let label = active.state["document"]["assetLibrary"][hash]
                    .get("label")
                    .unwrap_or(&reference["name"]);
                request["operations"] = json!([{ "type":"library","operation":"put","reference":reference,"label":label },{ "type":"library","operation":"replace","assetId":hash,"replacement":reference }]);
                "batch"
            }
            _ => bail!("Unknown asset edit"),
        };
        let next = domain::commands::apply(
            &active.state["document"],
            &active.state["schema"],
            route,
            &request,
        )?;
        self.validate_original_file(file.path(), media, &hash).await?;
        self.store_original(&reference, media, size, StagedOriginal { source, _temporary: file }).await?;
        Ok((next, (operation != "assets/replace").then_some(reference)))
    }

    pub(super) async fn store_original(&self, reference: &Value, media: Media, size: u64, source: impl Read + Send + 'static) -> Result<()> {
        let mut assets = self.assets.clone().lock_owned().await;
        let reference = reference.clone();
        self.jobs.spawn_blocking(move || assets.store_original(&reference, media.mime, size, source)).await?
    }
}

// Drop the reading handle before tempfile unlinks the staged original on Windows.
struct StagedOriginal {
    source: fs::File,
    _temporary: NamedTempFile,
}

impl Read for StagedOriginal {
    fn read(&mut self, bytes: &mut [u8]) -> std::io::Result<usize> {
        self.source.read(bytes)
    }
}

fn apply_gif_timing(info: &mut Value, timing: Value) {
    let frames = timing["ends"].as_array().unwrap().len();
    info["animated"] = json!(frames > 1);
    info["frameCount"] = json!(frames);
    info["duration"] = timing["duration"].clone();
}
