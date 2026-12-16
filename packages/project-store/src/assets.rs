use crate::files;
use anyhow::{bail, Context, Result};
use mh_edit_kernel::values;
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

#[derive(Default)]
struct IsoTracks {
    audio: bool,
    video: bool,
    h264: bool,
}

fn iso_tracks(bytes: &[u8]) -> Result<IsoTracks> {
    fn visit(bytes: &[u8], depth: usize, tracks: &mut IsoTracks) -> Result<()> {
        let mut at = 0;
        while at + 8 <= bytes.len() {
            let short = u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap());
            let mut header = 8;
            let size = if short == 1 {
                if at + 16 > bytes.len() {
                    bail!("Truncated ISO media box");
                }
                header = 16;
                usize::try_from(u64::from_be_bytes(
                    bytes[at + 8..at + 16].try_into().unwrap(),
                ))
                .context("ISO media box exceeds address space")?
            } else if short == 0 {
                bytes.len() - at
            } else {
                short as usize
            };
            if size < header || size > bytes.len() - at {
                bail!("Invalid ISO media box size");
            }
            let kind = &bytes[at + 4..at + 8];
            if kind == b"hdlr" && depth == 3 && size >= header + 12 {
                let handler = &bytes[at + header + 8..at + header + 12];
                tracks.audio |= handler == b"soun";
                tracks.video |= handler == b"vide";
            }
            if depth == 6 && matches!(kind, b"avc1" | b"avc3") {
                tracks.h264 = true;
            }
            if [b"moov", b"trak", b"mdia", b"minf", b"stbl", b"stsd"]
                .get(depth)
                .is_some_and(|expected| kind == expected.as_slice())
            {
                let payload = &bytes[at + header..at + size];
                let children = if kind == b"stsd" {
                    payload.get(8..).unwrap_or_default()
                } else {
                    payload
                };
                visit(children, depth + 1, tracks)?;
            }
            at += size;
        }
        Ok(())
    }
    let mut tracks = IsoTracks::default();
    visit(bytes, 0, &mut tracks)?;
    Ok(tracks)
}

pub fn has_h264(bytes: &[u8]) -> bool {
    bytes.get(4..8) == Some(b"ftyp") && iso_tracks(bytes).is_ok_and(|tracks| tracks.video && tracks.h264)
}

pub fn identify(bytes: &[u8]) -> Result<(&'static str, &'static str)> {
    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE") {
        return Ok(("audio", "audio/wav"));
    }
    if bytes.len() >= 7 && bytes[0] == 255 && bytes[1] & 0xf6 == 0xf0 {
        return Ok(("audio", "audio/aac"));
    }
    if bytes.starts_with(b"ID3") || bytes.len() >= 4 && bytes[0] == 255 && bytes[1] & 0xe0 == 0xe0 {
        return Ok(("audio", "audio/mpeg"));
    }
    if bytes.len() >= 24 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Ok(("image", "image/png"));
    }
    if bytes.len() >= 4 && bytes.starts_with(b"\xff\xd8\xff") {
        return Ok(("image", "image/jpeg"));
    }
    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        return Ok(("image", "image/webp"));
    }
    if bytes.len() >= 13 && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        return Ok(("image", "image/gif"));
    }
    if bytes.len() >= 16 && bytes.get(4..8) == Some(b"ftyp") {
        let size = u32::from_be_bytes(bytes[..4].try_into().unwrap()) as usize;
        if size < 16 || size > bytes.len() || size % 4 != 0 {
            bail!("Invalid ISO media file-type box");
        }
        return iso_media_kind(&bytes[..size], || iso_tracks(bytes));
    }
    let prefix = String::from_utf8_lossy(&bytes[..bytes.len().min(65536)]);
    let mut prefix = prefix.trim_start_matches('\u{feff}').trim_start();
    if prefix.starts_with("<?xml") {
        if let Some(end) = prefix.find("?>") {
            prefix = prefix[end + 2..].trim_start();
        }
    }
    while prefix.starts_with("<!--") {
        match prefix.find("-->") {
            Some(end) => prefix = prefix[end + 3..].trim_start(),
            None => break,
        }
    }
    if prefix.strip_prefix("<svg").is_some_and(|rest| {
        rest.starts_with('>') || rest.chars().next().is_some_and(char::is_whitespace)
    }) {
        return Ok(("image", "image/svg+xml"));
    }
    for (magic, mime) in [
        (b"wOF2", "font/woff2"),
        (b"wOFF", "font/woff"),
        (b"OTTO", "font/otf"),
    ] {
        if bytes.starts_with(magic) {
            return Ok(("font", mime));
        }
    }
    if bytes.len() >= 12 && (bytes.starts_with(&[0, 1, 0, 0]) || bytes.starts_with(b"true")) {
        return Ok(("font", "font/ttf"));
    }
    if bytes.starts_with(&[26, 69, 223, 163]) {
        return Ok(("video", "video/webm"));
    }
    bail!("Unsupported original: expected PNG, JPEG, WebP, SVG, GIF, AVIF, WOFF/WOFF2, TTF, OTF, MP4, WebM, WAV, MP3 or M4A/AAC")
}

fn iso_media_kind(
    ftyp: &[u8],
    tracks: impl FnOnce() -> Result<IsoTracks>,
) -> Result<(&'static str, &'static str)> {
    let brands = std::iter::once(&ftyp[8..12]).chain(ftyp[16..].chunks_exact(4));
    if brands.clone().any(|brand| brand == b"avif" || brand == b"avis") {
        return Ok(("image", "image/avif"));
    }
    let tracks = tracks()?;
    if tracks.video {
        return Ok(("video", "video/mp4"));
    }
    if tracks.audio || brands.clone().any(|brand| brand == b"M4A " || brand == b"M4B ") {
        return Ok(("audio", "audio/mp4"));
    }
    if brands.clone().any(|brand| {
        [b"isom", b"mp41", b"mp42", b"avc1", b"dash", b"M4V ", b"qt  "]
            .iter()
            .any(|known| known.as_slice() == brand)
            || brand.starts_with(b"iso") && (b'2'..=b'9').contains(&brand[3])
    }) {
        return Ok(("video", "video/mp4"));
    }
    bail!("Unsupported ISO media brand");
}

pub fn identify_file(path: &Path) -> Result<(&'static str, &'static str)> {
    let file = fs::File::open(path)?;
    identify_open_file(&file)
}

fn identify_open_file(mut file: &fs::File) -> Result<(&'static str, &'static str)> {
    let len = file.metadata()?.len();
    let mut prefix = Vec::new();
    (&mut file).take(65536).read_to_end(&mut prefix)?;
    if prefix.len() as u64 == len || prefix.len() < 16 || prefix.get(4..8) != Some(b"ftyp") {
        return identify(&prefix);
    }
    let ftyp = u64::from(u32::from_be_bytes(prefix[..4].try_into().unwrap()));
    if ftyp < 16 || ftyp > len || ftyp % 4 != 0 {
        return identify(&prefix);
    }
    let ftyp = read_box(&mut file, 0, ftyp)?;
    iso_media_kind(&ftyp, || file_tracks(file, len))
}

fn read_box(file: &mut &fs::File, at: u64, size: u64) -> Result<Vec<u8>> {
    let mut bytes = vec![0; usize::try_from(size).context("ISO media box exceeds address space")?];
    file.seek(SeekFrom::Start(at))?;
    file.read_exact(&mut bytes)?;
    Ok(bytes)
}

pub fn file_has_h264(file: &fs::File) -> Result<bool> {
    let tracks = file_tracks(file, file.metadata()?.len())?;
    Ok(tracks.video && tracks.h264)
}

fn file_tracks(mut file: &fs::File, len: u64) -> Result<IsoTracks> {
    let mut selected = Vec::new();
    let mut at = 0u64;
    while at + 8 <= len {
        let head = read_box(&mut file, at, 8)?;
        if at == 0 && &head[4..8] != b"ftyp" {
            return Ok(IsoTracks::default());
        }
        let short = u32::from_be_bytes(head[..4].try_into().unwrap());
        let mut header = 8;
        let size = if short == 1 {
            if at + 16 > len {
                bail!("Truncated ISO media box");
            }
            header = 16;
            u64::from_be_bytes(read_box(&mut file, at + 8, 8)?.try_into().unwrap())
        } else if short == 0 {
            len - at
        } else {
            u64::from(short)
        };
        if size < header || size > len - at {
            bail!("Invalid ISO media box size");
        }
        if at > 0 && &head[4..8] == b"moov" {
            selected.extend(read_box(&mut file, at, size)?);
        }
        at += size;
    }
    iso_tracks(&selected)
}

pub struct Assets {
    root: PathBuf,
    entries: serde_json::Map<String, Value>,
    verified: std::sync::Mutex<std::collections::HashMap<String, (files::ContentStamp, Media)>>,
}

#[derive(Clone, Copy)]
pub struct Media {
    pub kind: &'static str,
    pub mime: &'static str,
}

impl Media {
    pub fn from_file(file: &mut fs::File) -> Result<Self> {
        file.rewind()?;
        let (kind, mime) = identify_open_file(file)?;
        file.rewind()?;
        Ok(Self { kind, mime })
    }

    pub fn from_attachment(file: &mut fs::File) -> Result<Self> {
        let media = Self::from_file(file).unwrap_or(Self {
            kind: "file",
            mime: "application/octet-stream",
        });
        file.rewind()?;
        Ok(media)
    }
}

pub struct Original {
    file: std::sync::Mutex<fs::File>,
    _staging: Option<tempfile::TempPath>,
    pub size: u64,
    pub media: Media,
}

impl Original {
    pub fn new(file: fs::File, size: u64, media: Media) -> Self {
        Self {
            file: std::sync::Mutex::new(file),
            _staging: None,
            size,
            media,
        }
    }

    pub fn staged(file: tempfile::NamedTempFile, size: u64, media: Media) -> Self {
        let (file, staging) = file.into_parts();
        Self {
            _staging: Some(staging),
            ..Self::new(file, size, media)
        }
    }

    pub fn read_at<T>(
        &self,
        offset: u64,
        read: impl FnOnce(&mut fs::File) -> Result<T>,
    ) -> Result<T> {
        let mut file = self.file.lock().unwrap();
        file.seek(SeekFrom::Start(offset))?;
        read(&mut file)
    }
}

pub fn reference(name: &str, kind: &str, hash: &str) -> Value {
    let name = Path::new(name)
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("original");
    json!({"$asset":hash,"kind":kind,"name":name})
}

pub fn gif_timing(source: impl Read) -> Result<Value> {
    struct Reader<R> {
        source: R,
    }
    impl<R: Read> Reader<R> {
        fn read<const N: usize>(&mut self) -> Result<[u8; N]> {
            let mut bytes = [0; N];
            self.source
                .read_exact(&mut bytes)
                .context("Truncated GIF original")?;
            Ok(bytes)
        }
        fn byte(&mut self) -> Result<u8> {
            Ok(self.read::<1>()?[0])
        }
        fn skip(&mut self, count: usize) -> Result<()> {
            self.source
                .read_exact(&mut [0; 768][..count])
                .context("Truncated GIF original")
        }
        fn blocks(&mut self) -> Result<()> {
            loop {
                let size = self.byte()? as usize;
                if size == 0 {
                    return Ok(());
                }
                self.skip(size)?;
            }
        }
    }
    fn u16(bytes: &[u8], offset: usize) -> usize {
        usize::from(u16::from_le_bytes([bytes[offset], bytes[offset + 1]]))
    }
    let mut reader = Reader { source };
    let header = reader.read::<6>()?;
    if &header != b"GIF87a" && &header != b"GIF89a" {
        bail!("Invalid GIF header");
    }
    let screen = reader.read::<7>()?;
    let (width, height) = (u16(&screen, 0), u16(&screen, 2));
    if width == 0 || height == 0 {
        bail!("Invalid GIF dimensions");
    }
    if screen[4] & 128 != 0 {
        reader.skip(3 * (1usize << ((screen[4] & 7) + 1)))?;
    }
    let mut ends = Vec::new();
    let (mut delay, mut total) = (0usize, 0usize);
    loop {
        match reader.byte()? {
            0x3b => break,
            0x21 => {
                let label = reader.byte()?;
                if label == 0xf9 {
                    if reader.byte()? != 4 {
                        bail!("Invalid GIF control extension");
                    }
                    delay = u16(&reader.read::<4>()?, 1);
                    if reader.byte()? != 0 {
                        bail!("Invalid GIF control terminator");
                    }
                } else {
                    if label == 1 {
                        bail!("GIF plain-text graphics are not supported");
                    }
                    reader.blocks()?;
                }
            }
            0x2c => {
                let frame = reader.read::<9>()?;
                let (left, top, w, h) = (
                    u16(&frame, 0),
                    u16(&frame, 2),
                    u16(&frame, 4),
                    u16(&frame, 6),
                );
                if w == 0 || h == 0 || left + w > width || top + h > height {
                    bail!("Invalid GIF frame bounds");
                }
                if frame[8] & 128 != 0 {
                    reader.skip(3 * (1usize << ((frame[8] & 7) + 1)))?;
                }
                if !(2..=8).contains(&reader.byte()?) {
                    bail!("Invalid GIF LZW code size");
                }
                reader.blocks()?;
                total += delay;
                ends.push(total);
                delay = 0;
            }
            _ => bail!("Invalid GIF block"),
        }
    }
    if ends.is_empty() {
        bail!("Incomplete GIF original");
    }
    Ok(json!({"width":width,"height":height,"ends":ends,"duration":total as f64/100.0}))
}

pub fn catalog(
    entries: &Value,
    usages: &[Value],
    library: &Value,
    filters: &Value,
) -> Result<Value> {
    let fields = filters.as_object().context("Invalid asset filters")?;
    if fields
        .keys()
        .any(|key| !["kind", "search", "tag", "includeUnused"].contains(&key.as_str()))
    {
        bail!("Invalid asset filters");
    }
    if filters
        .get("kind")
        .is_some_and(|kind| !matches!(kind.as_str(), Some("image" | "font" | "video" | "audio")))
    {
        bail!("Unknown asset kind filter");
    }
    if ["search", "tag"]
        .iter()
        .any(|key| filters.get(*key).is_some_and(|value| !value.is_string()))
        || filters
            .get("includeUnused")
            .is_some_and(|value| !value.is_boolean())
    {
        bail!("Invalid asset filters");
    }
    let search = filters["search"].as_str().unwrap_or("").to_lowercase();
    let mut result = Vec::new();
    for entry in entries.as_array().context("Invalid asset index")? {
        if entry["reference"]["kind"] == "file" {
            continue;
        }
        let hash = entry["reference"]["$asset"]
            .as_str()
            .context("Invalid asset identity")?;
        let saved = library.get(hash);
        let references = usages
            .iter()
            .filter(|usage| usage["reference"]["$asset"] == hash)
            .cloned()
            .collect::<Vec<_>>();
        let label = saved
            .and_then(|saved| saved.get("label"))
            .or_else(|| {
                references
                    .iter()
                    .find(|usage| matches!(usage["kind"].as_str(), Some("parameter" | "effect")))
                    .map(|usage| &usage["reference"]["name"])
            })
            .unwrap_or(&entry["reference"]["name"]);
        let tags = saved
            .and_then(|saved| saved.get("tags"))
            .cloned()
            .unwrap_or(json!([]));
        let editable = references
            .iter()
            .filter(|usage| matches!(usage["kind"].as_str(), Some("parameter" | "effect")))
            .count();
        if filters["includeUnused"] != true && saved.is_none() && references.is_empty() {
            continue;
        }
        if filters
            .get("kind")
            .is_some_and(|kind| *kind != entry["reference"]["kind"])
        {
            continue;
        }
        if filters["tag"].as_str().is_some_and(|tag| {
            !tag.is_empty() && !tags.as_array().unwrap().iter().any(|value| value == tag)
        }) {
            continue;
        }
        if !search.is_empty()
            && !std::iter::once(label)
                .chain([&entry["reference"]["name"], &entry["reference"]["$asset"]])
                .chain(tags.as_array().unwrap())
                .any(|value| {
                    value
                        .as_str()
                        .is_some_and(|value| value.to_lowercase().contains(&search))
                })
        {
            continue;
        }
        let mut item = entry.clone();
        item.as_object_mut().unwrap().extend(serde_json::from_value::<
            serde_json::Map<String, Value>,
        >(json!({
            "label": label,
            "tags": tags,
            "pinned": saved.is_some(),
            "references": references,
            "editableReferences": editable,
            "sourceReferences": references.len() - editable,
        }))?);
        result.push(item);
    }
    result.sort_by(|a, b| {
        a["label"]
            .as_str()
            .unwrap()
            .encode_utf16()
            .cmp(b["label"].as_str().unwrap().encode_utf16())
            .then_with(|| {
                a["reference"]["$asset"]
                    .as_str()
                    .cmp(&b["reference"]["$asset"].as_str())
            })
    });
    Ok(json!(result))
}

impl Assets {
    pub fn collect(&mut self, retained: &std::collections::HashSet<String>) -> Result<usize> {
        for (hash, entry) in &self.entries {
            if retained.contains(hash) {
                self.verify(&entry["reference"])?;
            }
        }
        let mut next = self.entries.clone();
        next.retain(|hash, _| retained.contains(hash));
        let removed = self.entries.len() - next.len();
        files::atomic_json(&self.root.join(".mh/resources.json"), &next)?;
        self.entries = next;
        self.verified
            .lock()
            .unwrap()
            .retain(|hash, _| self.entries.contains_key(hash));
        Ok(removed)
    }

    pub fn open(root: &Path) -> Result<Self> {
        fs::create_dir_all(root.join(".mh/objects"))?;
        let entries = match fs::read(root.join(".mh/resources.json")) {
            Ok(bytes) => serde_json::from_slice::<Value>(&bytes)?
                .as_object()
                .context("Invalid resource index")?
                .clone(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Default::default(),
            Err(error) => return Err(error.into()),
        };
        for (hash, entry) in &entries {
            if !values::original(&entry["reference"]) || entry["reference"]["$asset"] != *hash {
                bail!("Invalid resource index");
            }
        }
        Ok(Self {
            root: root.into(),
            entries,
            verified: Default::default(),
        })
    }

    pub fn list(&self) -> Value {
        Value::Array(self.entries.values().cloned().collect())
    }

    pub fn info(&self, hash: &str) -> Result<Value> {
        let entry = self.entries.get(hash).context("Original not found")?;
        Ok(json!({"kind":entry["reference"]["kind"],"mime":entry["mime"],"bytes":entry["bytes"]}))
    }

    pub fn read(&self, reference: &Value) -> Result<(Vec<u8>, &'static str)> {
        let mut file = fs::File::open(self.known_path(reference)?)?;
        let stamp = files::ContentStamp::from_metadata(&file.metadata()?);
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        let hash = reference["$asset"].as_str().unwrap();
        if files::hash(&bytes) != hash {
            bail!("Original integrity failure: {}", reference["name"]);
        }
        let (kind, mime) = identify(&bytes).unwrap_or(("file", "application/octet-stream"));
        if reference["kind"] != kind {
            bail!("Original kind differs");
        }
        self.verified
            .lock()
            .unwrap()
            .insert(hash.to_owned(), (stamp, Media { kind, mime }));
        Ok((bytes, mime))
    }

    fn known_path(&self, reference: &Value) -> Result<PathBuf> {
        if !values::original(reference) {
            bail!("Invalid original reference");
        }
        let hash = reference["$asset"].as_str().unwrap();
        if self
            .entries
            .get(hash)
            .is_none_or(|entry| entry["reference"]["kind"] != reference["kind"])
        {
            bail!("Unknown original: {}", reference["name"]);
        }
        Ok(self.root.join(".mh/objects").join(hash))
    }

    pub fn open_original(&self, reference: &Value) -> Result<(fs::File, u64)> {
        let mut file = fs::File::open(self.known_path(reference)?)?;
        let media = Media::from_attachment(&mut file)?;
        if reference["kind"] != media.kind {
            bail!("Original kind differs");
        }
        let len = file.metadata()?.len();
        Ok((file, len))
    }

    pub fn register_verified_originals(&mut self, originals: &[(String, u64)]) -> Result<()> {
        let mut entries = self.entries.clone();
        for (hash, len) in originals {
            let (kind, mime) = identify_file(&self.root.join(".mh/objects").join(hash))
                .unwrap_or(("file", "application/octet-stream"));
            let reference = json!({"$asset":hash,"kind":kind,"name":hash});
            entries.insert(
                hash.clone(),
                json!({"reference":reference,"mime":mime,"bytes":len}),
            );
        }
        files::atomic_json(&self.root.join(".mh/resources.json"), &entries)?;
        self.entries = entries;
        Ok(())
    }

    pub fn verify(&self, reference: &Value) -> Result<()> {
        self.open_verified(reference)?;
        Ok(())
    }

    pub fn open_verified(&self, reference: &Value) -> Result<Original> {
        let mut file = fs::File::open(self.known_path(reference)?)?;
        let hash = reference["$asset"].as_str().unwrap();
        let metadata = file.metadata()?;
        let stamp = files::ContentStamp::from_metadata(&metadata);
        let verified = self
            .verified
            .lock()
            .unwrap()
            .get(hash)
            .copied()
            .filter(|(previous, _)| *previous == stamp);
        let media = match verified {
            Some((_, media)) => media,
            None => {
                if files::hash_reader(&mut file)? != hash {
                    bail!("Original integrity failure: {}", reference["name"]);
                }
                Media::from_attachment(&mut file)?
            }
        };
        if reference["kind"] != media.kind {
            bail!("Original kind differs");
        }
        self.verified
            .lock()
            .unwrap()
            .insert(hash.to_owned(), (stamp, media));
        Ok(Original::new(file, metadata.len(), media))
    }

    pub fn open_hash(&self, hash: &str) -> Result<Original> {
        self.open_verified(
            &self
                .entries
                .get(hash)
                .context("Original not found")?["reference"],
        )
    }

    pub fn import(&mut self, bytes: &[u8], name: &str) -> Result<Value> {
        let (kind, mime) = identify(bytes)?;
        self.store(bytes, name, kind, mime)
    }

    pub fn import_attachment(&mut self, bytes: &[u8], name: &str) -> Result<Value> {
        let (kind, mime) = identify(bytes).unwrap_or(("file", "application/octet-stream"));
        self.store(bytes, name, kind, mime)
    }

    fn store(&mut self, bytes: &[u8], name: &str, kind: &str, mime: &str) -> Result<Value> {
        let hash = files::hash(bytes);
        let reference = reference(name, kind, &hash);
        self.store_original(&reference, mime, bytes.len() as u64, bytes)?;
        Ok(reference)
    }

    pub fn store_original(
        &mut self,
        reference: &Value,
        mime: &str,
        size: u64,
        mut source: impl Read,
    ) -> Result<()> {
        let hash = reference["$asset"]
            .as_str()
            .context("Original hash required")?;
        if !values::original(reference) {
            bail!("Invalid original reference");
        }
        let objects = self.root.join(".mh/objects");
        let path = objects.join(hash);
        match fs::File::open(&path) {
            Ok(existing) => {
                if files::hash_reader(existing)? != hash {
                    bail!("Existing original content is corrupt");
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let mut staged = tempfile::NamedTempFile::new_in(&objects)?;
                let mut contents = files::HashingReader::new(&mut source);
                std::io::copy(&mut contents, &mut staged)?;
                let (copied, copied_hash) = contents.finish();
                if copied != size || copied_hash != hash {
                    bail!("Original changed while it was being saved");
                }
                files::publish_file(staged, &path)?;
            }
            Err(error) => return Err(error.into()),
        }
        let mut entries = self.entries.clone();
        entries.insert(
            hash.to_owned(),
            json!({"reference":reference,"mime":mime,"bytes":size}),
        );
        files::atomic_json(&self.root.join(".mh/resources.json"), &entries)?;
        self.entries = entries;
        Ok(())
    }
}

#[cfg(test)]
mod integrity_tests {
    use super::*;

    fn iso_box(kind: &[u8], body: &[u8]) -> Vec<u8> {
        let mut bytes = ((body.len() + 8) as u32).to_be_bytes().to_vec();
        bytes.extend(kind);
        bytes.extend(body);
        bytes
    }

    #[test]
    fn h264_requires_an_avc_sample_entry_not_a_brand_or_payload() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("footage.mp4");
        for codec in [b"avc1", b"avc3", b"vp09", b"av01", b"hvc1"] {
            let mut description = vec![0, 0, 0, 0, 0, 0, 0, 1];
            description.extend(iso_box(codec, b"avc1"));
            let table = iso_box(b"stbl", &iso_box(b"stsd", &description));
            let mut handler = iso_box(b"hdlr", b"\0\0\0\0\0\0\0\0vide");
            handler.extend(iso_box(b"minf", &table));
            let bytes = [
                iso_box(b"ftyp", b"isom\0\0\0\0avc1"),
                iso_box(b"mdat", &vec![0; 100_000]),
                iso_box(b"moov", &iso_box(b"trak", &iso_box(b"mdia", &handler))),
            ].concat();
            let expected = matches!(codec, b"avc1" | b"avc3");
            fs::write(&path, &bytes)?;
            assert_eq!(has_h264(&bytes), expected);
            assert_eq!(file_has_h264(&fs::File::open(&path)?)?, expected);
            assert_eq!(identify_file(&path)?, ("video", "video/mp4"));
        }
        Ok(())
    }

    #[test]
    fn file_identification_matches_whole_file_identification_beyond_the_prefix() -> Result<()> {
        let root = tempfile::tempdir()?;
        let ftyp = iso_box(b"ftyp", b"isom\0\0\0\0isom");
        let mut padding = vec![0; 200_000];
        padding[0] = 1;
        let mut cases = Vec::new();
        for handler in [b"soun", b"vide"] {
            let mut hdlr = vec![0; 8];
            hdlr.extend(handler);
            hdlr.extend([0; 12]);
            let moov = iso_box(
                b"moov",
                &iso_box(b"trak", &iso_box(b"mdia", &iso_box(b"hdlr", &hdlr))),
            );
            cases.push([ftyp.clone(), iso_box(b"mdat", &padding), moov].concat());
        }
        let mut broken = ftyp.clone();
        broken.extend(iso_box(b"mdat", &padding));
        broken.extend(&[0, 0, 0xff, 0xff, b'f', b'r', b'e', b'e']);
        cases.push(broken);
        cases.push(ftyp.clone());
        cases.push(
            [
                iso_box(b"ftyp", b"avif\0\0\0\0avif"),
                iso_box(b"mdat", &padding),
                b"\xff\xff\xff\xffbad!".to_vec(),
            ]
            .concat(),
        );
        cases.push([b"\x89PNG\r\n\x1a\n".as_slice(), &[0; 100_000]].concat());
        for (index, bytes) in cases.iter().enumerate() {
            let path = root.path().join(index.to_string());
            fs::write(&path, bytes)?;
            assert_eq!(identify_file(&path).ok(), identify(bytes).ok(), "case {index}");
        }
        assert_eq!(identify(&cases[0])?, ("audio", "audio/mp4"));
        assert_eq!(identify(&cases[1])?, ("video", "video/mp4"));
        assert!(identify(&cases[2]).is_err());
        Ok(())
    }

    #[test]
    fn annotation_files_preserve_arbitrary_and_empty_originals() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut assets = Assets::open(root.path())?;
        for (name, bytes) in [
            ("no-extension", b"opaque\x00\xff".as_slice()),
            ("empty.txt", b"".as_slice()),
        ] {
            let reference = assets.import_attachment(bytes, name)?;
            assert_eq!(reference["kind"], "file");
            assert_eq!(
                assets.info(reference["$asset"].as_str().unwrap())?["bytes"],
                bytes.len()
            );
            assets.verify(&reference)?;
            let reopened = Assets::open(root.path())?;
            assert_eq!(reopened.read(&reference)?.0, bytes);
            assert!(assets.import(bytes, name).is_err());
        }
        Ok(())
    }

    #[test]
    fn cached_verification_rejects_changed_missing_and_mismatched_originals() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut assets = Assets::open(root.path())?;
        let bytes = b"<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>";
        let reference = assets.import(bytes, "test.svg")?;
        assets.verify(&reference)?;
        assets.verify(&reference)?;
        let path = root
            .path()
            .join(".mh/objects")
            .join(reference["$asset"].as_str().unwrap());
        let modified = fs::metadata(&path)?.modified()?;
        fs::write(&path, vec![b'!'; bytes.len()])?;
        fs::File::options()
            .write(true)
            .open(&path)?
            .set_modified(modified)?;
        assert!(assets
            .verify(&reference)
            .unwrap_err()
            .to_string()
            .contains("integrity"));
        fs::write(&path, bytes)?;
        assets.verify(&reference)?;
        let mut wrong_kind = reference.clone();
        wrong_kind["kind"] = json!("audio");
        assert!(assets.verify(&wrong_kind).is_err());
        fs::remove_file(&path)?;
        assert!(assets.verify(&reference).is_err());
        Ok(())
    }

    #[test]
    fn rejecting_changed_original_bytes_leaves_no_object_and_allows_retry() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut assets = Assets::open(root.path())?;
        let expected = b"original";
        let hash = files::hash(expected);
        let reference = reference("original.txt", "file", &hash);
        assert!(assets
            .store_original(&reference, "application/octet-stream", 8, b"modified".as_slice())
            .is_err());
        assert!(!root.path().join(".mh/objects").join(&hash).exists());
        assert!(assets.info(&hash).is_err());
        assets.store_original(&reference, "application/octet-stream", 8, expected.as_slice())?;
        assets.verify(&reference)?;
        Ok(())
    }
}
