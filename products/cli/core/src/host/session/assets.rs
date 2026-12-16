use super::*;
use crate::host::assets::{self as originals, Media, Original};
use axum::extract::{DefaultBodyLimit, FromRequest, Multipart};
use base64::Engine;
use sha2::{Digest, Sha256};
use std::{io::{BufReader, Read, Write}, ops::Range};
use axum::http::{HeaderMap, Method};
use tempfile::NamedTempFile;
use tokio::io::AsyncWriteExt;

pub(super) const UPLOAD_ROUTES: [&str; 3] = ["/api/assets/import", "/api/assets/replace", "/api/assets/library-replace"];
const ORIGINAL_METADATA_LIMIT: usize = 64 * 1024;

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

impl Upload {
    pub(super) fn into_original(mut self, identify: fn(&mut fs::File) -> Result<Media>) -> Result<(String, Original)> {
        let size = self.file.as_file().metadata()?.len();
        let media = identify(self.file.as_file_mut())?;
        Ok((self.hash, Original::staged(self.file, size, media)))
    }
}

async fn next_upload_chunk(part: &mut axum::extract::multipart::Field<'_>, cancel: &CancellationToken) -> Result<Option<Bytes>> {
    tokio::select! {
        result = part.chunk() => Ok(result?),
        _ = cancel.cancelled() => bail!("Session is closing"),
    }
}

pub(super) async fn read_upload(
    mut request: Request,
    scratch: &Path,
    cancel: &CancellationToken,
    max_files: usize,
    metadata_limit: usize,
) -> Result<(Value, Vec<Upload>)> {
    DefaultBodyLimit::disable().apply(&mut request);
    let mut parts = Multipart::from_request(request, &()).await.context("Invalid original upload")?;
    let mut metadata = None;
    let mut originals = Vec::new();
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
                    if chunk.len() > metadata_limit - bytes.len() {
                        bail!("Original upload metadata is too large");
                    }
                    bytes.extend_from_slice(&chunk);
                }
                metadata = Some(serde_json::from_slice(&bytes)?);
            }
            Some("file") if originals.len() < max_files => {
                let file = tempfile::Builder::new().prefix("original-upload-").tempfile_in(scratch)
                    .context("Create original upload file")?;
                let mut writer = tokio::fs::File::from_std(file.reopen()?);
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
                originals.push(Upload { file, hash: format!("{:x}", digest.finalize()) });
            }
            _ if max_files == 1 => bail!("Original upload requires one metadata field and one file field"),
            _ => bail!("Invalid original upload"),
        }
    }
    let metadata = metadata.context("Original upload metadata required")?;
    if originals.is_empty() { bail!("Original file required"); }
    Ok((metadata, originals))
}

pub(super) async fn read_original_upload(request: Request, scratch: &Path, cancel: &CancellationToken) -> Result<(Value, Upload)> {
    let (metadata, mut files) = read_upload(request, scratch, cancel, 1, ORIGINAL_METADATA_LIMIT).await?;
    Ok((metadata, files.remove(0)))
}

#[derive(Clone)]
pub(super) enum BrowserOriginal {
    Bytes(Bytes, Media),
    File(Arc<Original>),
}

impl BrowserOriginal {
    pub(super) fn file(original: Original) -> Self {
        Self::File(Arc::new(original))
    }

    fn media(&self) -> Media {
        match self {
            Self::Bytes(_, media) => *media,
            Self::File(original) => original.media,
        }
    }

    fn size(&self) -> u64 {
        match self {
            Self::Bytes(bytes, _) => bytes.len() as u64,
            Self::File(original) => original.size,
        }
    }

    fn gif_timing(&self) -> Result<Value> {
        match self {
            Self::Bytes(bytes, _) => originals::gif_timing(bytes.as_ref()),
            Self::File(original) => original.read_at(0, |file| originals::gif_timing(BufReader::new(file))),
        }
    }

    pub(super) fn response(self, method: &Method, headers: &HeaderMap) -> Response {
        let size = self.size();
        let mime = self.media().mime;
        let (status, range) = match byte_range(method, headers, size) {
            Ok(Some(range)) => (StatusCode::PARTIAL_CONTENT, range),
            Ok(None) => (StatusCode::OK, 0..size),
            Err(()) => (StatusCode::RANGE_NOT_SATISFIABLE, 0..0),
        };
        let length = range.end - range.start;
        let body = if method == Method::HEAD || length == 0 {
            Body::empty()
        } else {
            match self {
                Self::Bytes(bytes, _) => Body::from(bytes.slice(range.start as usize..range.end as usize)),
                Self::File(file) => file_body(file, range.clone()),
            }
        };
        let mut response = (status, [
            (header::CONTENT_TYPE, mime.to_owned()),
            (header::CONTENT_LENGTH, length.to_string()),
            (header::ACCEPT_RANGES, "bytes".into()),
            (header::CACHE_CONTROL, "no-store".into()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".into()),
            (header::CONTENT_SECURITY_POLICY, "sandbox".into()),
        ], body).into_response();
        let headers = response.headers_mut();
        match status {
            StatusCode::PARTIAL_CONTENT => {
                headers.insert(header::CONTENT_RANGE, format!("bytes {}-{}/{size}", range.start, range.end - 1).parse().unwrap());
            }
            StatusCode::RANGE_NOT_SATISFIABLE => {
                headers.insert(header::CONTENT_RANGE, format!("bytes */{size}").parse().unwrap());
            }
            _ => {}
        }
        if mime == "application/octet-stream" {
            headers.insert(header::CONTENT_DISPOSITION, header::HeaderValue::from_static("attachment"));
        }
        response
    }
}

pub(crate) fn byte_range(method: &Method, headers: &HeaderMap, size: u64) -> Result<Option<Range<u64>>, ()> {
    if method != Method::GET || headers.contains_key(header::IF_RANGE) {
        return Ok(None);
    }
    let Some(raw) = headers.get(header::RANGE).and_then(|value| value.to_str().ok()) else {
        return Ok(None);
    };
    let Some((unit, raw)) = raw.split_once('=') else { return Ok(None); };
    if !unit.eq_ignore_ascii_case("bytes") || raw.contains(',') {
        return Ok(None);
    }
    let (first, last) = raw.trim().split_once('-').ok_or(())?;
    let count = |value: &str| value.parse::<u64>().map_err(|_| ());
    if size == 0 {
        return Err(());
    }
    if first.is_empty() {
        let suffix = count(last)?;
        return if suffix == 0 { Err(()) } else { Ok(Some(size.saturating_sub(suffix)..size)) };
    }
    let start = count(first)?;
    let end = if last.is_empty() { size - 1 } else { count(last)?.min(size - 1) };
    if start > end {
        return Err(());
    }
    Ok(Some(start..end + 1))
}

fn file_body(file: Arc<Original>, range: Range<u64>) -> Body {
    let stream = futures::stream::try_unfold((file, range), |(file, mut range)| async move {
        if range.is_empty() {
            return Ok(None);
        }
        let (file, bytes) = tokio::task::spawn_blocking(move || {
            let mut bytes = vec![0; (range.end - range.start).min(128 * 1024) as usize];
            file.read_at(range.start, |file| {
                file.read_exact(&mut bytes)?;
                Ok(())
            })?;
            Ok::<_, anyhow::Error>((file, Bytes::from(bytes)))
        }).await??;
        range.start += bytes.len() as u64;
        Ok::<_, anyhow::Error>(Some((bytes, (file, range))))
    });
    Body::from_stream(stream)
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
        if media.mime == "video/mp4" && self.wants_h264_check()? {
            let candidate = original.clone();
            let h264 = self.jobs.spawn_blocking(move || match candidate {
                BrowserOriginal::Bytes(bytes, _) => Ok(originals::has_h264(&bytes)),
                BrowserOriginal::File(file) => file.read_at(0, |file| originals::file_has_h264(file)),
            }).await??;
            if h264 { self.ensure_h264_browser().await?; }
        }
        let size = original.size();
        let lease = BrowserOriginalLease { session: self, id: uuid::Uuid::new_v4() };
        self.browser_originals.lock().unwrap().insert(lease.id, original);
        let source = format!("{}/api/browser-original/{}", self.base, lease.id);
        let options = json!({"source":source,"kind":media.kind,"mime":media.mime,"bytes":size,"imageTools":format!("{}/api/image-tools",self.base),"audioTools":format!("{}/platform/audio-tools.js",self.base),"thumbnail":thumbnail,"thumbnailFit":if source_aspect {"source"} else {"contain"}});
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
            let gif = original.clone();
            self.jobs.spawn_blocking(move || gif.gif_timing()).await??;
        }
        self.temporary_browser_asset(original, "validateOriginal", false, false).await?;
        Ok(())
    }
    pub(super) async fn validate_original(&self, bytes: Bytes) -> Result<()> {
        let (kind, mime) = originals::identify(&bytes)?;
        let hash = files::hash(&bytes);
        self.validate_browser_original(BrowserOriginal::Bytes(bytes, Media { kind, mime }), &hash).await?;
        self.decoded.lock().await.insert(hash);
        Ok(())
    }
    pub(super) async fn inspect_original(
        &self,
        bytes: Bytes,
        thumbnail: bool,
        source_aspect: bool,
    ) -> Result<Value> {
        let (kind, mime) = originals::identify(&bytes)?;
        let original = BrowserOriginal::Bytes(bytes, Media { kind, mime });
        self.inspect_browser_original(original, thumbnail, source_aspect).await
    }
    pub(super) async fn inspect_stored_original(&self, hash: &str, thumbnail: bool, source_aspect: bool) -> Result<Value> {
        let original = BrowserOriginal::file(self.open_original(hash).await?);
        self.inspect_browser_original(original, thumbnail, source_aspect).await
    }
    async fn inspect_browser_original(&self, original: BrowserOriginal, thumbnail: bool, source_aspect: bool) -> Result<Value> {
        let timing = if original.media().mime == "image/gif" {
            let gif = original.clone();
            Some(self.jobs.spawn_blocking(move || gif.gif_timing()).await??)
        } else {
            None
        };
        let mut info = self.temporary_browser_asset(original, "inspectOriginal", thumbnail, source_aspect).await?;
        if let Some(timing) = timing { apply_gif_timing(&mut info, timing); }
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
        let upload = match upload {
            Some(upload) => upload,
            None => {
                let bytes = decode(input["base64"].as_str().context("Original bytes required")?)?;
                let mut file = NamedTempFile::new_in(self.scratch.path())?;
                file.write_all(&bytes)?;
                Upload { file, hash: files::hash(&bytes) }
            }
        };
        let name = input["name"].as_str().context("Original name required")?;
        let (hash, original) = self.jobs.spawn_blocking(move || upload.into_original(Media::from_file)).await??;
        let reference = originals::reference(name, original.media.kind, &hash);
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
                if !domain::values::asset_accepts(&field["accept"], &json!(original.media.kind)) {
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
        self.validate_and_store_original(&reference, original).await?;
        Ok((next, (operation != "assets/replace").then_some(reference)))
    }

    pub(super) async fn validate_and_store_original(&self, reference: &Value, original: Original) -> Result<()> {
        let hash = domain::string(&reference["$asset"])?;
        let original = Arc::new(original);
        self.validate_browser_original(BrowserOriginal::File(original.clone()), hash).await?;
        self.store_originals(vec![(reference.clone(), original)]).await?;
        self.decoded.lock().await.insert(hash.to_owned());
        Ok(())
    }

    pub(super) async fn store_originals(&self, originals: Vec<(Value, Arc<Original>)>) -> Result<()> {
        if originals.is_empty() { return Ok(()); }
        let mut assets = self.assets.clone().lock_owned().await;
        self.jobs.spawn_blocking(move || {
            for (reference, original) in originals {
                original.read_at(0, |file| {
                    assets.store_original(&reference, original.media.mime, original.size, file)
                })?;
            }
            Ok(())
        }).await?
    }
}

fn apply_gif_timing(info: &mut Value, timing: Value) {
    let frames = timing["ends"].as_array().unwrap().len();
    info["animated"] = json!(frames > 1);
    info["frameCount"] = json!(frames);
    info["duration"] = timing["duration"].clone();
}
