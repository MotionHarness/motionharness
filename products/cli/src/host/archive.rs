//! MotionHarness's bounded ZIP32 profile, using zip for compression/CRC and preserving
//! the existing portable-path and manifest checks before filesystem writes.
use super::{assets::Assets, domain, files, workspace::Snapshot};
use anyhow::{bail, Context, Result};
use icu_normalizer::ComposingNormalizer;
use icu_properties::{props::GeneralCategory, CodePointMapData};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::{Read, Seek, SeekFrom, Write},
    path::Path,
};
#[cfg(test)]
use std::io::Cursor;
use sha2::{Digest, Sha256};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

const MAX_ENTRIES: usize = 4096;
fn path_key(value: &str) -> Result<String> {
    // Match project-format's NFKC/uppercase/lowercase equivalence without a
    // platform ICU library. Keep the original spelling for extraction.
    Ok(ComposingNormalizer::new_nfkc()
        .normalize(value)
        .to_uppercase()
        .to_lowercase())
}
fn safe_path(path: &str) -> Result<()> {
    if path.is_empty() || path.len() > 1024 || path.ends_with('/') || path.split('/').count() > 64 {
        bail!("Unsafe or oversized archive path: {path}");
    }
    for segment in path.split('/') {
        for value in [segment.to_owned(), path_key(segment)?] {
            let lower = value.to_lowercase();
            let stem = lower.split('.').next().unwrap_or("");
            let reserved = ["con", "prn", "aux", "nul", "conin$", "conout$", "clock$"]
                .contains(&stem)
                || stem.len() == 4
                    && (stem.starts_with("com") || stem.starts_with("lpt"))
                    && stem.as_bytes()[3].is_ascii_digit();
            if value.is_empty()
                || value == "."
                || value == ".."
                || value.ends_with(['.', ' '])
                || reserved
                || value.chars().any(|c| {
                    "/<>:\"\\|?*".contains(c)
                        || c.is_control()
                        || CodePointMapData::<GeneralCategory>::new().get(c)
                            == GeneralCategory::Format
                })
                || ["%2e", "%2f", "%5c", "%00"]
                    .iter()
                    .any(|encoded| lower.contains(encoded))
            {
                bail!("Unsafe archive path: {path}");
            }
        }
    }
    Ok(())
}
fn payload_paths<'a>(paths: impl IntoIterator<Item = &'a str>) -> Result<()> {
    let mut nodes: HashMap<String, (String, bool)> = HashMap::new();
    let mut files = HashSet::new();
    for path in paths {
        safe_path(path)?;
        let segments = path.split('/').collect::<Vec<_>>();
        for length in 1..=segments.len() {
            let spelling = segments[..length].join("/");
            let key = path_key(&spelling)?;
            let is_file = length == segments.len();
            if let Some((previous, previous_file)) = nodes.get(&key) {
                if previous != &spelling {
                    bail!("Equivalent archive paths: {previous} and {spelling}");
                }
                if *previous_file != is_file || is_file {
                    bail!("Duplicate or conflicting archive path: {spelling}");
                }
            } else {
                nodes.insert(key, (spelling, is_file));
            }
        }
        if path == "manifest.json" {
            files.insert(path.to_owned());
            continue;
        }
        if let Some(source) = path.strip_prefix("work/") {
            for part in source.split('/') {
                if [".git", ".mh", ".tmp", "node_modules"].contains(&path_key(part)?.as_str()) {
                    bail!("Only current work and original assets belong in a project package");
                }
            }
        } else if !path.strip_prefix("originals/").is_some_and(|hash| {
            hash.len() == 64
                && hash
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        }) {
            bail!("Invalid project payload path: {path}");
        }
        files.insert(path.to_owned());
    }
    for required in ["manifest.json"] {
        if !files.contains(required) {
            bail!("Project package is missing {required}");
        }
    }
    // Packages exported before the rename carry the config as work/vmg.json.
    if !files.contains("work/mh.json") && !files.contains("work/vmg.json") {
        bail!("Project package is missing work/mh.json");
    }
    Ok(())
}
fn u16(bytes: &[u8], at: usize) -> Result<usize> {
    Ok(usize::from(u16::from_le_bytes(
        bytes.get(at..at + 2).context("Truncated ZIP")?.try_into()?,
    )))
}
fn u32(bytes: &[u8], at: usize) -> Result<usize> {
    Ok(u32::from_le_bytes(bytes.get(at..at + 4).context("Truncated ZIP")?.try_into()?) as usize)
}

fn delivery_info(config_path: &str, config: &Value, dependencies: Option<&[u8]>, lock: Option<&[u8]>, created_with: Option<&str>) -> Result<Value> {
    domain::project::project_type(config)?;
    let dependencies = match super::workspace::dependency_requirement(config, dependencies) {
        Ok(required) => json!({"required":required}),
        Err(error) => json!({"required":null,"diagnostic":format!("{error:#}")}),
    };
    let mut result = json!({
        "config":config_path,
        "entry":config.get("entry").and_then(Value::as_str),
        "runtimeVersion":config.get("runtimeVersion").cloned().unwrap_or(json!(1)),
        "dependencies":dependencies,
        "reopen":["mh unpack <package.vmg> <new-directory>","mh open <new-directory>"],
        "reopenPurpose":"Continue interactive editing; add --browser to open Studio.",
        "render":"mh render <output.mp4> --project <new-directory>",
        "renderPurpose":"After unpack, run render directly to re-export; no open command or interactive Studio connection is required.",
        "workStateNote":"unverified means saved source without a compile/render check; it is not an archive integrity failure."
    });
    if let Some(version) = created_with { result["createdWithMh"] = json!(version); }
    if let Some(bytes) = lock {
        result["dependencies"]["lockfile"] = json!("pnpm-lock.yaml");
        result["dependencies"]["sha256"] = json!(files::hash(bytes));
    }
    if result["dependencies"]["required"] == true {
        result["dependencies"]["preparation"] = json!("MotionHarness installs the locked dependencies during unpack/open; node_modules is not included.");
    }
    Ok(result)
}

fn delivery_receipt(package: &Package) -> Result<Value> {
    let config_path = if package.files.contains_key("work/mh.json") { "mh.json" } else { "vmg.json" };
    let config: Value = serde_json::from_slice(package.files.get(&format!("work/{config_path}")).context("Missing project config")?)?;
    delivery_info(config_path, &config,
        package.files.get("work/package.json").map(Vec::as_slice),
        package.files.get("work/pnpm-lock.yaml").map(Vec::as_slice),
        package.manifest["delivery"]["createdWithMh"].as_str())
}

/// The manifest and the small work files that validation and receipts read.
/// Every other payload file streams through the caller's sink and is never held whole.
pub struct Package {
    pub manifest: Value,
    pub files: BTreeMap<String, Vec<u8>>,
}
const METADATA: [&str; 5] = ["manifest.json", "work/mh.json", "work/vmg.json", "work/package.json", "work/pnpm-lock.yaml"];
// Bounds the in-memory central directory only; payload size stays unbounded.
const MAX_DIRECTORY: usize = 64 * 1024 * 1024;

struct Hashing<R> {
    inner: R,
    digest: Sha256,
    len: u64,
}
impl<R> Hashing<R> {
    fn new(inner: R) -> Self {
        Self { inner, digest: Sha256::new(), len: 0 }
    }
    fn finish(self) -> (u64, String) {
        (self.len, format!("{:x}", self.digest.finalize()))
    }
}
impl<R: Read> Read for Hashing<R> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let count = self.inner.read(buffer)?;
        self.digest.update(&buffer[..count]);
        self.len += count as u64;
        Ok(count)
    }
}
fn read_at<R: Read + Seek>(reader: &mut R, len: u64, at: usize, size: usize) -> Result<Vec<u8>> {
    if (at as u64).checked_add(size as u64).is_none_or(|end| end > len) {
        bail!("Truncated ZIP");
    }
    reader.seek(SeekFrom::Start(at as u64))?;
    let mut bytes = vec![0; size];
    reader.read_exact(&mut bytes)?;
    Ok(bytes)
}
struct Record {
    central: usize,
    offset: usize,
    data: usize,
    name: String,
    name_bytes: Vec<u8>,
    size: usize,
    compressed: usize,
}

/// Validates a VMG, streaming each payload file once. Files outside METADATA go
/// to `sink` (which may stop early; the rest is drained for CRC and SHA-256).
/// Paths are validated before any sink call; contents only after all calls, so
/// a sink must write to disposable staging.
pub fn inspect_with<R: Read + Seek>(
    mut reader: R,
    sink: &mut dyn FnMut(&str, &mut dyn Read) -> Result<()>,
) -> Result<Package> {
    let len = reader.seek(SeekFrom::End(0))?;
    if len < 22 {
        bail!("ZIP is truncated");
    }
    let total = usize::try_from(len).context("ZIP exceeds the address space")?;
    let tail_start = total.saturating_sub(22 + 65535);
    let tail = read_at(&mut reader, len, tail_start, total - tail_start)?;
    let candidates = (0..=tail.len() - 22)
        .rev()
        .filter(|offset| {
            u32(&tail, *offset).ok() == Some(0x06054b50)
                && u16(&tail, *offset + 20)
                    .is_ok_and(|comment| offset + 22 + comment == tail.len())
        })
        .collect::<Vec<_>>();
    if candidates.len() != 1 {
        bail!("Missing or ambiguous ZIP end record / trailing data");
    }
    let record = candidates[0];
    let end = tail_start + record;
    let count = u16(&tail, record + 10)?;
    let directory_size = u32(&tail, record + 12)?;
    let directory = u32(&tail, record + 16)?;
    if u16(&tail, record + 4)? != 0 || u16(&tail, record + 6)? != 0 || u16(&tail, record + 8)? != count {
        bail!("Multi-volume ZIP is not supported");
    }
    if count == 0xffff || directory_size == 0xffffffff || directory == 0xffffffff {
        bail!("ZIP64 is not supported");
    }
    if count > MAX_ENTRIES || directory.checked_add(directory_size) != Some(end) {
        bail!("Invalid ZIP directory or entry count");
    }
    if directory_size > MAX_DIRECTORY {
        bail!("ZIP central directory is too large");
    }
    let central_bytes = read_at(&mut reader, len, directory, directory_size)?;
    let mut cursor = directory;
    let mut records = Vec::new();
    let mut layout = Vec::new();
    for _ in 0..count {
        let central = cursor;
        let at = central - directory;
        let bytes = central_bytes.as_slice();
        if u32(bytes, at)? != 0x02014b50 {
            bail!("Unindexed ZIP central records");
        }
        let version = u16(bytes, at + 6)?;
        let flags = u16(bytes, at + 8)?;
        let method = u16(bytes, at + 10)?;
        let made_by = u16(bytes, at + 4)? >> 8;
        if ![10, 20, 45].contains(&version)
            || ![0, 8].contains(&method)
            || flags & !(0x808 | if method == 8 { 6 } else { 0 }) != 0
        {
            bail!("Unsupported ZIP version, compression or flags");
        }
        let size = u32(bytes, at + 24)?;
        let compressed = u32(bytes, at + 20)?;
        let offset = u32(bytes, at + 42)?;
        if [size, compressed, offset].contains(&0xffffffff) || u16(bytes, at + 34)? != 0 {
            bail!("ZIP64 or multi-volume entry is unsupported");
        }
        let name_len = u16(bytes, at + 28)?;
        let extra = u16(bytes, at + 30)?;
        let comment = u16(bytes, at + 32)?;
        cursor = central
            .checked_add(46 + name_len + extra + comment)
            .context("ZIP size overflow")?;
        if cursor > end || extra != 0 {
            bail!("Unsupported/truncated ZIP extra data");
        }
        let name_bytes = bytes
            .get(at + 46..at + 46 + name_len)
            .context("Truncated ZIP name")?
            .to_vec();
        if flags & 0x800 == 0 && !name_bytes.is_ascii() {
            bail!("Non-ASCII ZIP names require the UTF-8 flag");
        }
        let name = std::str::from_utf8(&name_bytes)?.to_owned();
        let attributes = u32(bytes, at + 38)?;
        let mode = attributes >> 16;
        let dos = attributes & 0xffff;
        let kind = mode & 0xf000;
        if ![0, 3, 19].contains(&made_by)
            || dos & !0x37 != 0
            || dos & 0x10 != 0
            || made_by == 0 && mode != 0
            || ![0, 0x8000].contains(&kind)
        {
            bail!("ZIP links/directories/special files are not allowed");
        }
        if method == 0 && compressed != size {
            bail!("Stored ZIP sizes disagree");
        }
        let local = read_at(&mut reader, len, offset, 30 + name_len)?;
        if u32(&local, 0)? != 0x04034b50
            || u16(&local, 4)? != version
            || u16(&local, 6)? != flags
            || u16(&local, 8)? != method
            || u16(&local, 10)? != u16(bytes, at + 12)?
            || u16(&local, 12)? != u16(bytes, at + 14)?
        {
            bail!("ZIP local and central metadata disagree");
        }
        if u16(&local, 26)? != name_len || u16(&local, 28)? != 0 || local[30..] != name_bytes[..] {
            bail!("ZIP local and central names/extra differ");
        }
        let data = offset + 30 + name_len;
        let data_end = data.checked_add(compressed).context("ZIP size overflow")?;
        if data_end > directory {
            bail!("ZIP data overlaps its directory");
        }
        let values = [u32(bytes, at + 16)?, compressed, size];
        for (i, value) in values.iter().enumerate() {
            let local = u32(&local, 14 + i * 4)?;
            if local != *value && !(flags & 8 != 0 && local == 0) {
                bail!("ZIP local size/CRC differs");
            }
        }
        if name == "manifest.json" && size > 4 * 1024 * 1024 {
            bail!("Oversized project manifest");
        }
        layout.push((offset, data_end, flags, values));
        records.push(Record { central, offset, data, name, name_bytes, size, compressed });
    }
    if cursor != end {
        bail!("Unindexed ZIP directory bytes");
    }
    layout.sort_by_key(|record| record.0);
    let mut next = 0usize;
    for (index, (offset, data_end, flags, values)) in layout.iter().enumerate() {
        if *offset != next {
            bail!("ZIP prefix, gap, overlap or orphan record");
        }
        next = layout
            .get(index + 1)
            .map(|record| record.0)
            .unwrap_or(directory);
        if flags & 8 != 0 {
            let length = next
                .checked_sub(*data_end)
                .context("Overlapping ZIP records")?;
            if ![12, 16].contains(&length) {
                bail!("Invalid ZIP data descriptor");
            }
            let descriptor = read_at(&mut reader, len, *data_end, length)?;
            if length == 16 && u32(&descriptor, 0)? != 0x08074b50 {
                bail!("Invalid ZIP data descriptor");
            }
            for (i, value) in values.iter().enumerate() {
                if u32(&descriptor, length - 12 + i * 4)? != *value {
                    bail!("ZIP descriptor size/CRC differs");
                }
            }
        } else if *data_end != next {
            bail!("Unindexed ZIP data between records");
        }
    }
    if next != directory {
        bail!("ZIP contains unindexed local data");
    }
    payload_paths(records.iter().map(|record| record.name.as_str()))?;
    let mut archive = ZipArchive::new(&mut reader)?;
    if archive.len() != count {
        bail!("ZIP entry count differs");
    }
    let mut output = BTreeMap::new();
    let mut digests = BTreeMap::new();
    for (index, record) in records.iter().enumerate() {
        let mut file = archive.by_index(index)?;
        if file.central_header_start() as usize != record.central {
            bail!("Unindexed ZIP central records");
        }
        if file.name_raw() != record.name_bytes
            || file.header_start() as usize != record.offset
            || file.size() != record.size as u64
            || file.compressed_size() != record.compressed as u64
        {
            bail!("ZIP metadata differs");
        }
        if !file.is_file() {
            bail!("ZIP links/directories/special files are not allowed");
        }
        if file.data_start() as usize != record.data {
            bail!("ZIP data overlaps its directory");
        }
        // Reading to EOF lets zip check the CRC; the extra byte detects overruns.
        let mut contents = Hashing::new(Read::by_ref(&mut file).take(record.size as u64 + 1));
        if METADATA.contains(&record.name.as_str()) {
            let mut bytes = Vec::with_capacity(record.size.min(1024 * 1024));
            contents.read_to_end(&mut bytes)?;
            output.insert(record.name.clone(), bytes);
        } else {
            sink(&record.name, &mut contents)?;
            std::io::copy(&mut contents, &mut std::io::sink())?;
        }
        let (size, sha256) = contents.finish();
        if size != record.size as u64 {
            bail!("ZIP inflated size differs");
        }
        if record.name.strip_prefix("originals/").is_some_and(|hash| hash != sha256) {
            bail!("Original asset identity differs from its content");
        }
        digests.insert(record.name.clone(), (size, sha256));
    }
    let mut manifest: Value =
        serde_json::from_slice(output.get("manifest.json").context("Missing manifest")?)?;
    domain::normalize_numbers(&mut manifest);
    let legacy = ["mh-react-project", "vmg-react-project"].contains(&manifest["format"].as_str().unwrap_or("")) && manifest["version"] == 1;
    let current = manifest["format"] == "mh-project" && manifest["version"] == 2 && matches!(manifest["projectType"].as_str(), Some("standard" | "pro"));
    if !(legacy || current)
        || !matches!(
            manifest["workState"].as_str(),
            Some("previewable" | "unverified")
        )
    {
        bail!("Unsupported React project manifest");
    }
    let config: Value = serde_json::from_slice(output.get("work/mh.json").or_else(||output.get("work/vmg.json")).context("Missing mh.json")?)?;
    let kind = domain::project::project_type(&config)?;
    if legacy && (kind != "pro" || config["version"] != 2 || manifest.get("projectType").is_some_and(|value| *value != "pro")) || current && (manifest["projectType"] != kind || config["projectType"] != kind) { bail!("manifest projectType and mh.json projectType differ"); }
    if manifest["workState"] == "previewable" {
        domain::project::validate(&config)?;
        if !digests.contains_key(&format!("work/{}", domain::string(&config["entry"])?.trim_start_matches("./"))) { bail!("Project entry is missing"); }
    }
    let dependency_manifest: Value = output.get("work/package.json").map(|bytes|serde_json::from_slice(bytes)).transpose()?.unwrap_or(json!({}));
    if kind == "pro" || ["dependencies","devDependencies","optionalDependencies"].iter().any(|key|dependency_manifest[*key].as_object().is_some_and(|values|!values.is_empty())) {
        for name in ["work/package.json", "work/pnpm-lock.yaml"] { if !digests.contains_key(name) { bail!("Project package is missing {name}"); } }
    }
    let declarations = manifest["files"].as_array().context("Invalid file index")?;
    if declarations.len() + 1 != digests.len() {
        bail!("File index does not cover exactly the archive payload");
    }
    let mut declared = HashSet::new();
    for declaration in declarations {
        let name = domain::string(&declaration["path"])?;
        if name == "manifest.json" || !declared.insert(name) {
            bail!("Duplicate file declaration");
        }
        let (size, sha256) = digests.get(name).context("Indexed file is missing")?;
        if declaration["size"].as_u64() != Some(*size) || declaration["sha256"] != *sha256 {
            bail!("Indexed file size or SHA-256 differs: {name}");
        }
        if let Some(hash) = name.strip_prefix("originals/") {
            if declaration["sha256"] != hash {
                bail!("Original asset identity differs from its content");
            }
        }
    }
    Ok(Package {
        manifest,
        files: output,
    })
}

/// The shared payload for an editable copy and the archive written from it.
pub(crate) struct ProjectFiles {
    root: std::path::PathBuf,
    snapshot: Snapshot,
    saved_document: Option<Vec<u8>>,
    saved_layout: [Vec<u8>; 2],
    inputs: Vec<(String, Vec<u8>)>,
    config_path: &'static str,
    config: Value,
    project_type: String,
    /// Optional display rows and the manifest `editor` field that carries them.
    layout: Option<(&'static str, Value)>,
    assets: Assets,
    references: serde_json::Map<String, Value>,
    original_paths: Vec<String>,
}

impl ProjectFiles {
    fn read(root: &Path, publication: bool) -> Result<Self> {
        let snapshot = Snapshot::read(root)?;
        let saved_document = match fs::read(root.join("document.json")) {
            Ok(bytes) => Some(bytes),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        let document = if publication {
            saved_document.as_deref().map(|bytes| -> Result<_> {
                let mut document: Value = serde_json::from_slice(bytes)?;
                let fields = document.as_object_mut().context("Invalid publication document")?;
                fields.remove("markerTypes");
                fields.remove("markerSequence");
                if fields.get("version").and_then(Value::as_u64) == Some(1) {
                    fields.remove("timeMarkers");
                } else {
                    fields.insert("timeMarkers".into(), json!({}));
                }
                fields.insert("revision".into(), json!(0));
                Ok(serde_json::to_vec(&document)?)
            }).transpose()?
        } else {
            saved_document.clone()
        };
        let mut inputs = snapshot
            .files
            .iter()
            .map(|file| (format!("work/{}", file.path), file.bytes.clone()))
            .collect::<Vec<_>>();
        let config_path = if snapshot.file("mh.json").is_ok() { "mh.json" } else { "vmg.json" };
        let config_bytes = snapshot.file(config_path)?;
        let mut config: Value = serde_json::from_slice(config_bytes)?;
        let project_type = domain::project::project_type(&config)?.to_owned();
        let saved_layout = saved_layouts(root);
        let layout = serde_json::from_slice(&saved_layout[0]).ok().and_then(|layout| super::audio_layout::portable(&layout))
            .map(|layout| ("audioLayout", layout))
            .or_else(|| serde_json::from_slice(&saved_layout[1]).ok()
                .and_then(|layout| super::audio_layout::for_config(&layout, &config)).map(|layout| ("standardAudioLayout", layout)));
        let needs_type = config.get("projectType").is_none();
        config["projectType"] = json!(project_type);
        for (path, bytes) in &mut inputs {
            if needs_type && (path == "work/mh.json" || path == "work/vmg.json") { *bytes = serde_json::to_vec_pretty(&config)?; }
        }
        if let Some(document) = &document {
            inputs.push(("work/document.json".into(), document.clone()));
        }
        let assets = Assets::open(root)?;
        let mut references = serde_json::Map::new();
        fn visit(value: &Value, refs: &mut serde_json::Map<String, Value>) {
            if domain::values::original(value) {
                refs.insert(value["$asset"].as_str().unwrap().into(), value.clone());
            } else {
                match value {
                    Value::Object(map) => {
                        for value in map.values() {
                            visit(value, refs)
                        }
                    }
                    Value::Array(values) => {
                        for value in values {
                            visit(value, refs)
                        }
                    }
                    _ => {}
                }
            }
        }
        if let Some(bytes) = &document {
            if let Ok(value) = serde_json::from_slice(bytes) {
                visit(&value, &mut references);
            }
        }
        for entry in assets.list().as_array().unwrap() {
            let hash = domain::string(&entry["reference"]["$asset"])?;
            let contains = |bytes: &[u8]| {
                bytes
                    .windows(hash.len())
                    .any(|window| window == hash.as_bytes())
            };
            if snapshot.files.iter().any(|file| contains(&file.bytes))
                || document.as_ref().is_some_and(|bytes| contains(bytes))
            {
                references.insert(hash.into(), entry["reference"].clone());
            }
        }
        let original_paths = references
            .keys()
            .map(|hash| format!("originals/{hash}"))
            .collect::<Vec<_>>();
        payload_paths(
            std::iter::once("manifest.json")
                .chain(inputs.iter().map(|(path, _)| path.as_str()))
                .chain(original_paths.iter().map(String::as_str)),
        )?;
        if inputs.len() + references.len() + 1 > MAX_ENTRIES {
            bail!("Too many project files");
        }
        Ok(Self { root: root.into(), snapshot, saved_document, saved_layout, inputs, config_path,
            config, project_type, layout, assets, references, original_paths })
    }

    #[cfg(feature = "auth")]
    pub(crate) fn publication(root: &Path) -> Result<Self> {
        Self::read(root, true)
    }

    pub(crate) fn ensure_current(&self) -> Result<()> {
        let document = match fs::read(self.root.join("document.json")) {
            Ok(bytes) => Some(bytes),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        anyhow::ensure!(
            self.snapshot.matches_workspace(&self.root)? && document == self.saved_document
                && saved_layouts(&self.root) == self.saved_layout,
            "Current work changed while preparing the project; retry"
        );
        Ok(())
    }

    #[cfg(feature = "auth")]
    pub(crate) fn key(&self) -> Result<String> {
        // Work files, sanitized document, portable audio layout and original
        // hashes all contribute to the identity. Editor marker changes do not.
        let document = self.inputs.iter().find(|(name, _)| name == "work/document.json")
            .map(|(_, bytes)| files::hash(bytes));
        Ok(files::hash(&serde_json::to_vec(&json!([
            self.snapshot.hash, document, self.layout.as_ref().map(|(_, layout)| layout), self.original_paths,
        ]))?))
    }

    #[cfg(feature = "auth")]
    pub(crate) fn original_stamps(
        &self,
        verified: Option<&BTreeMap<String, files::ContentStamp>>,
    ) -> Result<BTreeMap<String, files::ContentStamp>> {
        self.references.iter().map(|(hash, reference)| {
            let stamp = files::ContentStamp::read(&self.root.join(".mh/objects").join(hash))?;
            if verified.is_some_and(|verified| verified.get(hash) != Some(&stamp)) {
                self.assets.verify(reference)?;
            }
            Ok((hash.clone(), stamp))
        }).collect()
    }

    fn write_original(reference: &Value, file: fs::File, size: u64, output: &mut impl Write) -> Result<String> {
        let mut contents = Hashing::new(file.take(size));
        std::io::copy(&mut contents, output)?;
        let (written, sha256) = contents.finish();
        anyhow::ensure!(written == size && reference["$asset"] == sha256,
            "Original integrity failure: {}", reference["name"]);
        Ok(sha256)
    }

    pub(crate) fn write_archive<W: Write + Seek>(&self, writer: W) -> Result<W> {
        let mut zip = ZipWriter::new(writer);
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Stored)
            .last_modified_time(
                zip::DateTime::from_date_and_time(2000, 1, 1, 0, 0, 0)
                    .map_err(|error| anyhow::anyhow!("{error:?}"))?,
            )
            .unix_permissions(0o644);
        let deflated = options.compression_method(CompressionMethod::Deflated).compression_level(Some(6));
        let mut total = 0u64;
        // ZIP32 without ZIP64 cannot address more than 4 GiB.
        let mut count = |size: u64| -> Result<()> {
            total += size;
            if total > u64::from(u32::MAX) {
                bail!("Project files exceed the 4 GiB ZIP32 format limit");
            }
            Ok(())
        };
        let mut declarations = Vec::new();
        for (path, bytes) in &self.inputs {
            count(bytes.len() as u64)?;
            declarations.push(json!({"path":path,"size":bytes.len(),"sha256":files::hash(bytes)}));
            zip.start_file(path.as_str(), if bytes.len() >= 256 && super::assets::identify(bytes).is_err() { deflated } else { options })?;
            zip.write_all(bytes)?;
        }
        for (reference, path) in self.references.values().zip(&self.original_paths) {
            let (file, size) = self.assets.open_original(reference)?;
            count(size)?;
            zip.start_file(path.as_str(), options)?;
            let sha256 = Self::write_original(reference, file, size, &mut zip)?;
            declarations.push(json!({"path":path,"size":size,"sha256":sha256}));
        }
        let delivery = delivery_info(self.config_path, &self.config, self.snapshot.file("package.json").ok(), self.snapshot.file("pnpm-lock.yaml").ok(), Some(env!("CARGO_PKG_VERSION")))?;
        // Delivery notes are archive metadata, not extra authored source files.
        // Readers of older packages can derive the same reopen/dependency guidance.
        let mut manifest = json!({"format":"mh-project","version":2,"projectType":self.project_type,"workState":"unverified","files":declarations,"delivery":delivery});
        if let Some((field, layout)) = &self.layout { manifest["editor"]=json!({*field:layout}); }
        zip.start_file("manifest.json", deflated)?;
        zip.write_all(&serde_json::to_vec(&manifest)?)?;
        let writer = zip.finish()?;
        self.ensure_current()?;
        Ok(writer)
    }
}

/// Both layout files as saved, so packing can detect a change while it runs.
fn saved_layouts(root: &Path) -> [Vec<u8>; 2] {
    [super::audio_layout::LAYOUT_FILE, super::audio_layout::FILE].map(|file| fs::read(root.join(file)).unwrap_or_default())
}

pub fn collect_to<W: Write + Seek>(root: &Path, writer: W) -> Result<W> {
    ProjectFiles::read(root, false)?.write_archive(writer)
}

/// Packs into an unlinked temporary file under .tmp/, verified and rewound.
pub fn collect_file(root: &Path) -> Result<fs::File> {
    let directory = root.join(".tmp");
    fs::create_dir_all(&directory)?;
    let mut file = collect_to(root, tempfile::tempfile_in(&directory)?)?;
    file.rewind()?;
    inspect_with(&mut file, &mut |_, _| Ok(()))?;
    file.rewind()?;
    Ok(file)
}
pub fn save(root: &Path, output: &Path) -> Result<Value> {
    if !output.is_absolute() {
        bail!("Invalid save path: enter an absolute file path without surrounding quotes, for example /Users/your-name/Downloads/project.vmg");
    }
    if output.starts_with(root) && !output.starts_with(root.join(".tmp")) {
        bail!("Save the project package outside its source workspace or under .tmp/ to exclude it from future packages");
    }
    let parent = output.parent().context("Output directory required")?;
    fs::create_dir_all(parent)?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
    collect_to(root, temporary.as_file_mut())?;
    temporary.as_file_mut().rewind()?;
    let package = inspect_with(temporary.as_file_mut(), &mut |_, _| Ok(()))?;
    temporary.as_file().sync_all()?;
    crate::platform::persist_new_file(temporary, output)?;
    crate::platform::sync_directory(parent)?;
    Ok(
        json!({"output":output,"projectType":package.manifest["projectType"],"workState":package.manifest["workState"],"files":package.manifest["files"].as_array().unwrap().len(),
            "integrity":{"verified":true,"checks":["file-index","sizes","sha256"]},"delivery":delivery_receipt(&package)?}),
    )
}
pub fn open(input: &Path, directory: &Path) -> Result<Value> {
    open_guarded(input,directory,|_,commit|commit())
}

/// Provide a fence for identity-bound imports after validating all bytes and
/// before making the new destination visible.
pub fn open_guarded(input:&Path,directory:&Path,commit:impl FnOnce(&Path,&dyn Fn()->Result<()>)->Result<()>) -> Result<Value> {
    let mut source = fs::File::open(input).with_context(|| format!("Read project package {}", input.display()))?;
    let parent_path = directory.parent().context("Import destination needs a parent directory")?;
    let target = directory.file_name().context("Invalid import destination")?;
    let parent = cap_std::fs::Dir::open_ambient_dir(parent_path, cap_std::ambient_authority())?;
    let staging = tempfile::Builder::new().prefix(".mh-import-").tempdir_in(parent_path)?;
    let staged = staging.path();
    let objects = staged.join(".mh/objects");
    let write = |path: &Path, contents: &mut dyn Read| -> Result<()> {
        fs::create_dir_all(path.parent().unwrap())?;
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(path)?;
        std::io::copy(contents, &mut file)?;
        file.sync_all()?;
        Ok(())
    };
    let result = (|| -> Result<Value> {
        // Payload streams straight into staging, which is discarded unless the
        // whole package validates.
        let mut originals = Vec::new();
        let package = inspect_with(&mut source, &mut |name, contents| {
            if let Some(relative) = name.strip_prefix("work/") {
                write(&staged.join(relative), contents)
            } else if let Some(hash) = name.strip_prefix("originals/") {
                originals.push(hash.to_owned());
                write(&objects.join(hash), contents)
            } else {
                bail!("Invalid project payload path: {name}")
            }
        })?;
        let config: Value = serde_json::from_slice(package.files.get("work/mh.json")
            .or_else(|| package.files.get("work/vmg.json")).context("Missing project config")?)?;
        let project_type = domain::project::project_type(&config)?;
        let delivery = delivery_receipt(&package)?;
        for (path, bytes) in &package.files {
            if let Some(relative) = path.strip_prefix("work/") {
                write(&staged.join(relative), &mut bytes.as_slice())?;
            }
        }
        if let Some(layout) = super::audio_layout::portable(&package.manifest["editor"]["audioLayout"]) {
            files::atomic_json(&staged.join(super::audio_layout::LAYOUT_FILE), &layout)?;
        } else if let Some(layout) = super::audio_layout::for_config(&package.manifest["editor"]["standardAudioLayout"], &config) {
            files::atomic_json(&staged.join(super::audio_layout::FILE), &layout)?;
        }
        let mut assets = Assets::open(staged).context("Prepare original asset storage for project import")?;
        let originals = originals
            .into_iter()
            .map(|hash| -> Result<(String, u64)> {
                let size = fs::metadata(objects.join(&hash))?.len();
                Ok((hash, size))
            })
            .collect::<Result<Vec<_>>>()?;
        assets.register_verified_originals(&originals).context("Import original assets")?;
        crate::platform::sync_directory(&objects).context("Flush imported original assets")?;
        crate::platform::sync_directory(staged).context("Flush staged project import")?;
        commit(staged,&|| crate::atomic_directory::rename_new(&parent, staged.file_name().unwrap(), target)
            .with_context(|| format!("Publish project import at {}", directory.display())))?;
        crate::platform::sync_directory(parent_path).context("Flush project import destination")?;
        Ok(
            json!({"directory":directory,"projectType":project_type,"workState":package.manifest["workState"],"history":"empty",
                "integrity":{"verified":true,"checks":["file-index","sizes","sha256"]},"delivery":delivery}),
        )
    })();
    result
}

#[cfg(test)]
pub fn inspect(bytes: &[u8]) -> Result<Package> {
    let mut payload = BTreeMap::new();
    let mut package = inspect_with(Cursor::new(bytes), &mut |name, contents| {
        let mut bytes = Vec::new();
        contents.read_to_end(&mut bytes)?;
        payload.insert(name.to_owned(), bytes);
        Ok(())
    })?;
    package.files.extend(payload);
    Ok(package)
}
#[cfg(test)]
pub fn collect(root: &Path) -> Result<Vec<u8>> {
    Ok(collect_to(root, Cursor::new(Vec::new()))?.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(feature = "auth")]
    #[test]
    fn publication_keeps_legacy_documents_without_time_markers() -> Result<()> {
        let temporary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/archive-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(temporary)?;
        let project = root.path().join("legacy");
        super::super::workspace::initialize(&project, root.path(), Some("0.0.23"))?;
        fs::write(project.join("pnpm-lock.yaml"), "lockfileVersion: '9.0'\n")?;
        files::atomic_json(&project.join("document.json"), &json!({"version":1,"revision":7}))?;

        let bytes = ProjectFiles::publication(&project)?.write_archive(Cursor::new(Vec::new()))?.into_inner();
        let package = inspect(&bytes)?;
        let document: Value = serde_json::from_slice(&package.files["work/document.json"])?;
        assert_eq!(document, json!({"version":1,"revision":0}));
        assert_eq!(files::json(&project.join("document.json"))?["revision"], 7);
        Ok(())
    }

    #[test]
    fn standard_audio_rows_roundtrip_as_optional_metadata_without_source_changes() -> Result<()> {
        let temporary=Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/archive-tests");
        fs::create_dir_all(&temporary)?;let root=tempfile::tempdir_in(temporary)?;
        let project=root.path().join("project");super::super::workspace::initialize_standard(&project)?;
        let mut config=files::json(&project.join("mh.json"))?;
        config["audio"]=json!([{"src":"same.wav","start":0},{"src":"same.wav","start":1}]);
        files::atomic_json(&project.join("mh.json"),&config)?;
        let before=Snapshot::read(&project)?.hash;
        let fingerprint=super::super::audio_layout::fingerprint(&config["audio"]);
        let cached=json!({"version":1,"audioFingerprint":fingerprint,"rows":[0,1]});
        files::atomic_json(&project.join(super::super::audio_layout::FILE),&cached)?;
        let output=root.path().join("rows.vmg");save(&project,&output)?;
        let mut package=inspect(&fs::read(&output)?)?;
        assert_eq!(package.manifest["version"],2);
        assert_eq!(package.manifest["editor"]["standardAudioLayout"],cached,"only saved layout metadata is packaged");
        assert!(package.files.keys().all(|path|!path.contains(".mh")));
        let restored=root.path().join("restored");open(&output,&restored)?;
        assert_eq!(super::super::audio_layout::read(&restored),Some(cached.clone()));
        assert_eq!(files::json(&restored.join("mh.json"))?,config);
        assert_eq!(Snapshot::read(&restored)?.hash,before);
        assert_eq!(Snapshot::read(&project)?.hash,before);
        // Native readers ignore unknown/mismatched optional metadata, preserving
        // authored audio. No optional field remains compatible with older VMGs.
        for (name,layout) in [("old",Value::Null),("unknown",json!({"version":9,"audioFingerprint":fingerprint,"rows":[1,0]})),
            ("wrong-audio",json!({"version":1,"audioFingerprint":"0".repeat(64),"rows":[1,0]}))] {
            if layout.is_null(){package.manifest.as_object_mut().unwrap().remove("editor");}
            else{package.manifest["editor"]=json!({"standardAudioLayout":layout});}
            let mut archive=ZipWriter::new(Cursor::new(Vec::new()));
            for (path,bytes) in &package.files {
                archive.start_file(path,SimpleFileOptions::default().compression_method(CompressionMethod::Stored))?;
                archive.write_all(if path=="manifest.json" { &[] }else{bytes})?;
                if path=="manifest.json"{archive.write_all(&serde_json::to_vec(&package.manifest)?)?;}
            }
            let file=root.path().join(format!("{name}.vmg"));fs::write(&file,archive.finish()?.into_inner())?;
            let target=root.path().join(name);open(&file,&target)?;
            assert!(super::super::audio_layout::read(&target).is_none());
            assert_eq!(files::json(&target.join("mh.json"))?,config);
        }
        config["audio"].as_array_mut().unwrap().swap(0,1);files::atomic_json(&project.join("mh.json"),&config)?;
        assert!(inspect(&collect(&project)?)?.manifest.get("editor").is_none(),"stale cache is ignored during background packing");
        Ok(())
    }

    #[test]
    fn per_clip_audio_rows_roundtrip_and_supersede_legacy_rows() -> Result<()> {
        let temporary=Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/archive-tests");
        fs::create_dir_all(&temporary)?;let root=tempfile::tempdir_in(temporary)?;
        let project=root.path().join("project");super::super::workspace::initialize_standard(&project)?;
        let mut config=files::json(&project.join("mh.json"))?;
        config["audio"]=json!([{"src":"same.wav","start":0},{"src":"same.wav","start":1}]);
        files::atomic_json(&project.join("mh.json"),&config)?;
        let before=Snapshot::read(&project)?.hash;
        let legacy=json!({"version":1,"audioFingerprint":super::super::audio_layout::fingerprint(&config["audio"]),"rows":[0,1]});
        files::atomic_json(&project.join(super::super::audio_layout::FILE),&legacy)?;
        // Rows stay valid for clips that still exist even after the audio changes.
        let layout=json!({"version":2,"clips":[{"key":"c1#0","row":2,"source":"s"},{"key":"gone#0","row":0,"source":"s"}]});
        files::atomic_json(&project.join(super::super::audio_layout::LAYOUT_FILE),&layout)?;
        config["audio"].as_array_mut().unwrap().swap(0,1);files::atomic_json(&project.join("mh.json"),&config)?;
        let output=root.path().join("rows.vmg");save(&project,&output)?;
        let package=inspect(&fs::read(&output)?)?;
        assert_eq!(package.manifest["editor"],json!({"audioLayout":layout}),"the per-clip layout supersedes legacy rows");
        assert!(package.files.keys().all(|path|!path.contains(".mh")));
        let restored=root.path().join("restored");open(&output,&restored)?;
        assert_eq!(super::super::audio_layout::read_layout(&restored),Some(layout.clone()));
        assert!(super::super::audio_layout::read(&restored).is_none());
        assert_eq!(files::json(&restored.join("mh.json"))?,config);
        assert_ne!(Snapshot::read(&project)?.hash,before);
        // An invalid layout is discarded; legacy rows still apply only to their own audio.
        files::atomic_json(&project.join(super::super::audio_layout::LAYOUT_FILE),&json!({"version":2,"clips":[{"key":"","row":0}]}))?;
        assert!(inspect(&collect(&project)?)?.manifest.get("editor").is_none());
        config["audio"].as_array_mut().unwrap().swap(0,1);files::atomic_json(&project.join("mh.json"),&config)?;
        assert_eq!(inspect(&collect(&project)?)?.manifest["editor"],json!({"standardAudioLayout":legacy}));
        Ok(())
    }

    #[test]
    fn originals_stream_through_pack_and_open_and_tampering_is_rejected() -> Result<()> {
        let temporary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/archive-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(temporary)?;
        let project = root.path().join("project");
        super::super::workspace::initialize_standard(&project)?;
        // Larger than every internal buffer, so a whole-file read is not required.
        let original = (0..3 * 1024 * 1024 + 7).map(|index| (index * 31 % 251) as u8).collect::<Vec<_>>();
        let reference = Assets::open(&project)?.import_attachment(&original, "data.bin")?;
        let hash = reference["$asset"].as_str().unwrap().to_owned();
        fs::write(project.join("refs.json"), serde_json::to_vec(&json!({"original":reference}))?)?;
        let output = root.path().join("assets.vmg");
        let receipt = save(&project, &output)?;
        assert_eq!(receipt["integrity"]["verified"], true);
        let package = inspect(&fs::read(&output)?)?;
        assert_eq!(package.files[&format!("originals/{hash}")], original);
        assert!(package.manifest["files"].as_array().unwrap().iter().any(|file| file["path"] == format!("originals/{hash}") && file["size"] == original.len()));
        let mut streamed = collect_file(&project)?;
        let mut bytes = Vec::new();
        streamed.read_to_end(&mut bytes)?;
        assert_eq!(inspect(&bytes)?.manifest["files"], package.manifest["files"]);
        let restored = root.path().join("restored");
        open(&output, &restored)?;
        let assets = Assets::open(&restored)?;
        assert_eq!(assets.read(&reference)?.0, original);
        assert_eq!(assets.info(&hash)?["bytes"], original.len());
        // Same-size corruption keeps the ZIP structure and CRC rewrite valid, so
        // only the content hash can reject it; nothing may be published.
        let mut tampered = package.files.clone();
        tampered.get_mut(&format!("originals/{hash}")).unwrap()[0] ^= 1;
        let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
        for (path, bytes) in &tampered {
            archive.start_file(path, SimpleFileOptions::default().compression_method(CompressionMethod::Stored))?;
            archive.write_all(bytes)?;
        }
        let file = root.path().join("tampered.vmg");
        fs::write(&file, archive.finish()?.into_inner())?;
        let target = root.path().join("tampered");
        let error = open(&file, &target).unwrap_err();
        assert!(format!("{error:#}").contains("Original asset identity differs"), "{error:#}");
        assert!(!target.exists());
        assert!(fs::read_dir(root.path())?.all(|entry| !entry.unwrap().file_name().to_string_lossy().starts_with(".mh-import-")));
        Ok(())
    }

    #[test]
    fn unfinished_dependency_fields_are_preserved_and_never_reported_as_empty() -> Result<()> {
        let temporary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/archive-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(temporary)?;
        for kind in ["standard", "pro"] {
            for (index, manifest) in [br#"{"dependencies":[]}"#.as_slice(), b"[]".as_slice()].into_iter().enumerate() {
                let project = root.path().join(format!("{kind}-{index}"));
                if kind == "standard" { super::super::workspace::initialize_standard(&project)?; }
                else {
                    super::super::workspace::initialize(&project, root.path(), Some("0.0.23"))?;
                    fs::write(project.join("pnpm-lock.yaml"), "lockfileVersion: '9.0'\n")?;
                }
                fs::write(project.join("package.json"), manifest)?;
                let snapshot = Snapshot::read(&project)?;
                let error = super::super::workspace::needs_dependencies(&snapshot).unwrap_err();
                let output = root.path().join(format!("{kind}-{index}.vmg"));
                let packed = save(&project, &output)?;
                assert_eq!(packed["workState"], "unverified");
                assert!(packed["delivery"]["dependencies"]["required"].is_null());
                assert_eq!(packed["delivery"]["dependencies"]["diagnostic"], format!("{error:#}"));
                assert!(packed["delivery"]["dependencies"].get("preparation").is_none());
                let restored = root.path().join(format!("restored-{kind}-{index}"));
                assert_eq!(open(&output, &restored)?["delivery"], packed["delivery"]);
                assert_eq!(fs::read(restored.join("package.json"))?, manifest);
            }
        }
        Ok(())
    }

    #[test]
    fn packages_include_delivery_notes_and_report_integrity_separately_from_rendering() -> Result<()> {
        let temporary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/archive-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(temporary)?;
        for kind in ["standard", "pro"] {
            let project = root.path().join(kind);
            if kind == "standard" { super::super::workspace::initialize_standard(&project)?; }
            else {
                super::super::workspace::initialize(&project, root.path(), Some("0.0.23"))?;
                fs::write(project.join("pnpm-lock.yaml"), "lockfileVersion: '9.0'\n")?;
            }
            let before = Snapshot::read(&project)?.hash;
            let output = root.path().join(format!("{kind}.vmg"));
            let receipt = save(&project, &output)?;
            assert_eq!(receipt["integrity"]["verified"], true);
            assert_eq!(receipt["workState"], "unverified");
            assert_eq!(receipt["projectType"], kind);
            assert_eq!(receipt["delivery"]["dependencies"]["required"], kind == "pro");
            assert_eq!(receipt["delivery"]["config"], "mh.json");
            assert_eq!(receipt["delivery"]["entry"], if kind == "standard" { "src/scene.js" } else { "src/project.ts" });
            assert_eq!(receipt["delivery"]["reopen"], json!(["mh unpack <package.vmg> <new-directory>", "mh open <new-directory>"]));
            assert_eq!(receipt["delivery"]["render"], "mh render <output.mp4> --project <new-directory>");
            assert!(receipt["delivery"]["renderPurpose"].as_str().unwrap().contains("no open command"));
            assert_eq!(receipt["delivery"]["createdWithMh"], env!("CARGO_PKG_VERSION"));
            let mut package = inspect(&fs::read(&output)?)?;
            assert_eq!(package.manifest["delivery"], receipt["delivery"]);
            assert_eq!(Snapshot::read(&project)?.hash, before);
            let imported = root.path().join(format!("{kind}-imported"));
            let reopened = open(&output, &imported)?;
            assert_eq!(reopened["delivery"], receipt["delivery"]);
            assert_eq!(reopened["integrity"]["verified"], true);
            assert_eq!(Snapshot::read(&imported)?.hash, before);
            // Old packages lack notes; derive useful guidance without inventing
            // the version of MotionHarness that originally produced them.
            package.manifest.as_object_mut().unwrap().remove("delivery");
            let old = delivery_receipt(&package)?;
            assert!(old.get("createdWithMh").is_none());
            assert_eq!(old["reopen"], receipt["delivery"]["reopen"]);
            assert_eq!(old["config"], "mh.json");
            assert_eq!(old["entry"], receipt["delivery"]["entry"]);
            // Legacy configuration names and authored relative entry paths remain literal.
            let mut legacy_config: Value = serde_json::from_slice(&package.files.remove("work/mh.json").unwrap())?;
            legacy_config["entry"] = json!("./src/nested/scene.js");
            package.files.insert("work/vmg.json".into(), serde_json::to_vec(&legacy_config)?);
            let legacy = delivery_receipt(&package)?;
            assert_eq!(legacy["config"], "vmg.json");
            assert_eq!(legacy["entry"], "./src/nested/scene.js");
        }
        Ok(())
    }

    #[test]
    fn unfinished_pro_packages_preserve_missing_or_non_string_entries() -> Result<()> {
        let temporary = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.tmp/archive-tests");
        fs::create_dir_all(&temporary)?;
        let root = tempfile::tempdir_in(temporary)?;
        for (index, entry) in [None, Some(json!(42)), Some(Value::Null)].into_iter().enumerate() {
            let project = root.path().join(format!("unfinished-{index}"));
            super::super::workspace::initialize(&project, root.path(), Some("0.0.23"))?;
            fs::write(project.join("pnpm-lock.yaml"), "lockfileVersion: '9.0'\n")?;
            let mut config: Value = serde_json::from_slice(&fs::read(project.join("mh.json"))?)?;
            config.as_object_mut().unwrap().remove("entry");
            if let Some(value) = entry { config["entry"] = value; }
            let config_bytes = serde_json::to_vec_pretty(&config)?;
            fs::write(project.join("mh.json"), &config_bytes)?;
            let output = root.path().join(format!("unfinished-{index}.vmg"));
            let packed = save(&project, &output)?;
            assert_eq!(packed["workState"], "unverified");
            assert_eq!(packed["delivery"]["config"], "mh.json");
            assert_eq!(packed["delivery"]["entry"], Value::Null);
            let imported = root.path().join(format!("imported-{index}"));
            let unpacked = open(&output, &imported)?;
            assert_eq!(unpacked["delivery"], packed["delivery"]);
            assert_eq!(fs::read(imported.join("mh.json"))?, config_bytes);
            assert_eq!(fs::read(project.join("mh.json"))?, config_bytes);
        }
        Ok(())
    }

    #[test]
    fn path_keys_preserve_unicode_normalization_and_case_equivalence() -> Result<()> {
        for (input, expected) in [
            ("work/ＡＢＣ.ts", "work/abc.ts"),
            ("work/e\u{301}.tsx", "work/é.tsx"),
            ("work/ﬀ.ts", "work/ff.ts"),
            ("work/Straße.ts", "work/strasse.ts"),
            ("work/K.ts", "work/k.ts"),
            ("work/你好.tsx", "work/你好.tsx"),
        ] {
            assert_eq!(path_key(input)?, expected, "{input}");
        }
        Ok(())
    }

    #[test]
    fn portable_path_validation_rejects_compatibility_and_format_characters() -> Result<()> {
        for path in [
            "work/ＣＯＮ.txt",
            "work/．．/source.ts",
            "work/a／b.ts",
            "work/a＼b.ts",
            "work/file．",
            "work/file\u{00a0}",
            "work/a\u{0000}.ts",
            "work/a\u{007f}.ts",
            "work/a\u{00ad}.ts",
            "work/a\u{200b}.ts",
            "work/a\u{202e}.ts",
            "work/a\u{2066}.ts",
            "work/a\u{feff}.ts",
            "work/a\u{e0001}.ts",
        ] {
            assert!(safe_path(path).is_err(), "Accepted unsafe path: {path:?}");
        }
        for path in [
            "work/你好.ts",
            "work/café.ts",
            "work/cafe\u{301}.ts",
            "work/🙂.ts",
        ] {
            safe_path(path)?;
        }
        Ok(())
    }

    #[test]
    fn archive_paths_reject_equivalent_files_and_parent_directories() {
        for paths in [
            ["work/src/café.ts", "work/src/cafe\u{301}.ts"],
            ["work/src/Ａ.ts", "work/src/a.ts"],
            ["work/Straße/a.ts", "work/STRASSE/b.ts"],
            ["work/SRC/a.ts", "work/src/b.ts"],
        ] {
            let error = payload_paths(
                [
                    "manifest.json",
                    "work/package.json",
                    "work/pnpm-lock.yaml",
                    "work/mh.json",
                ]
                .into_iter()
                .chain(paths),
            )
            .unwrap_err();
            assert!(
                error.to_string().contains("Equivalent archive paths"),
                "{error:#}"
            );
        }
    }
}
