mod styles;
mod vite_assets;
mod workers;

use anyhow::{Context, Result, bail, ensure};
use rolldown::plugin::{
    HookGenerateBundleArgs, HookLoadArgs, HookLoadOutput, HookLoadReturn, HookNoopReturn,
    HookResolveIdArgs, HookResolveIdOutput, HookResolveIdReturn, HookTransformArgs,
    HookTransformReturn, HookUsage, Plugin, PluginContext, PluginContextResolveOptions,
    SharedLoadPluginContext, SharedTransformPluginContext,
};
use rolldown::{Bundler, BundlerOptions, InputItem, ModuleType, Platform, PreserveEntrySignatures};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    collections::{BTreeMap, HashMap},
    env,
    ffi::{CStr, c_char},
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
};
use styles::COMPAT_PREFIX;

pub const BUILDER_VERSION: &str = "rust-rolldown-3";
pub const DEFAULT_RUNTIME_ENTRY_VERSION: &str = "core-frame-session-v1";
static BUILDER_VERSION_CSTR: &[u8] = b"rust-rolldown-3\0";

#[derive(Debug)]
pub enum SceneBuildError {
    CompatibilityRequired(String),
    Failed(anyhow::Error),
}

impl std::fmt::Display for SceneBuildError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::CompatibilityRequired(reason) => write!(f, "Compatibility builder required: {reason}"),
            Self::Failed(error) => write!(f, "{error:#}"),
        }
    }
}

impl std::error::Error for SceneBuildError {}

impl From<anyhow::Error> for SceneBuildError {
    fn from(error: anyhow::Error) -> Self {
        let full = format!("{error:#}");
        if let Some((_, reason)) = full.split_once(COMPAT_PREFIX) {
            let reason = reason.lines().next().unwrap_or(reason).trim().to_owned();
            return Self::CompatibilityRequired(reason);
        }
        Self::Failed(error)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneBuildRequest {
    pub version: u32,
    pub project_root: PathBuf,
    pub directory: PathBuf,
    pub core_dist_dir: PathBuf,
    #[serde(default)]
    pub cache_key: Option<String>,
    #[serde(default)]
    pub source_hash: Option<String>,
    #[serde(default)]
    pub runtime_entry_version: Option<String>,
    #[serde(default)]
    pub typechecker_path: Option<PathBuf>,
    #[serde(default)]
    pub performance: bool,
}

fn identify_original(bytes: &[u8]) -> Result<(&'static str, &'static str)> {
    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE".as_slice()) {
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
    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP".as_slice()) {
        return Ok(("image", "image/webp"));
    }
    if bytes.len() >= 13 && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        return Ok(("image", "image/gif"));
    }
    if bytes.len() >= 16 && bytes.get(4..8) == Some(b"ftyp".as_slice()) {
        let size = u32::from_be_bytes(bytes[..4].try_into().unwrap()) as usize;
        if size >= 16 && size <= bytes.len() && size % 4 == 0 {
            let ftyp = &bytes[..size];
            let mut brands = std::iter::once(&ftyp[8..12]).chain(ftyp[16..].chunks_exact(4));
            if brands.any(|brand| brand == b"avif" || brand == b"avis") {
                return Ok(("image", "image/avif"));
            }
            let mut brands = std::iter::once(&ftyp[8..12]).chain(ftyp[16..].chunks_exact(4));
            if brands.any(|brand| brand == b"M4A " || brand == b"M4B ") {
                return Ok(("audio", "audio/mp4"));
            }
            return Ok(("video", "video/mp4"));
        }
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
    if bytes.starts_with(b"glTF") {
        return Ok(("model", "model/gltf-binary"));
    }
    bail!("Unsupported original asset format")
}

fn is_original_asset_extension(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "svg"
            | "gif"
            | "avif"
            | "woff"
            | "woff2"
            | "ttf"
            | "otf"
            | "mp4"
            | "webm"
            | "wav"
            | "mp3"
            | "m4a"
            | "aac"
            | "glb"
    )
}

fn hash_file(path: &Path) -> Result<String> {
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let count = file.read(&mut buf)?;
        if count == 0 {
            break;
        }
        hasher.update(&buf[..count]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn resolve_project_file(importer: Option<&str>, root: &Path, specifier: &str) -> Result<PathBuf> {
    let candidate = if specifier.starts_with("./") || specifier.starts_with("../") {
        let importer_path = Path::new(importer.context("Expected an importer for relative asset")?);
        importer_path
            .parent()
            .context("Missing importer directory")?
            .join(specifier)
    } else if let Some(stripped) = specifier.strip_prefix('/') {
        root.join(stripped)
    } else {
        root.join(specifier)
    };
    let canonical = candidate
        .canonicalize()
        .with_context(|| format!("Resolving asset {specifier}"))?;
    ensure!(
        canonical.starts_with(root) && canonical.is_file(),
        "Asset outside project: {specifier}"
    );
    Ok(canonical)
}

fn stage_static_asset(
    path: &Path,
    asset_dir: &Path,
    cache: &mut HashMap<PathBuf, String>,
) -> Result<String> {
    if let Some(existing) = cache.get(path) {
        return Ok(existing.clone());
    }
    let hash = hash_file(path)?;
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .filter(|e| !e.is_empty() && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .unwrap_or_else(|| "bin".into());
    let filename = format!("{hash}.{ext}");
    fs::create_dir_all(asset_dir)?;
    let target = asset_dir.join(&filename);
    if !target.exists() {
        fs::copy(path, &target)?;
    }
    let relative = format!("./assets/{filename}");
    cache.insert(path.to_owned(), relative.clone());
    Ok(relative)
}

pub fn verify_sdk_compatibility(project: &Path) -> Result<()> {
    let sdk_root = project.join("node_modules/@motionharness/sdk");
    let pkg_path = sdk_root.join("package.json");
    ensure!(
        pkg_path.is_file(),
        "Missing @motionharness/sdk in {}; install project dependencies before building",
        project.display()
    );
    let manifest: Value = serde_json::from_slice(&fs::read(&pkg_path)?)?;
    let version = manifest["version"].as_str().unwrap_or("unknown");
    let Some(host_export) = manifest["exports"]["./host"]["import"].as_str() else {
        bail!(
            "Outdated @motionharness/sdk@{version} in {}: missing \"./host\" runtime export (requires evaluateTimeRemap and audioContract). Upgrade @motionharness/sdk to the current workspace version.",
            project.display()
        );
    };
    let host_entry = sdk_root.join(host_export);
    ensure!(
        host_entry.is_file(),
        "Incomplete @motionharness/sdk@{version} installation: missing {host_export}"
    );
    let host_text = fs::read_to_string(&host_entry)?;
    let mut missing: Vec<&str> = ["audioContract", "textContract"]
        .into_iter()
        .filter(|symbol| !host_text.contains(symbol))
        .collect();
    let has_time_remap = manifest["exports"]["."]["import"]
        .as_str()
        .and_then(|root_rel| fs::read_to_string(sdk_root.join(root_rel)).ok())
        .is_some_and(|root_text| {
            root_text.contains("evaluateTimeRemap")
                || (root_text.contains("time-remap")
                    && fs::read_to_string(sdk_root.join("dist/time-remap.js"))
                        .is_ok_and(|remap_text| remap_text.contains("evaluateTimeRemap")))
        });
    if !has_time_remap {
        missing.push("evaluateTimeRemap");
    }
    ensure!(
        missing.is_empty(),
        "Outdated @motionharness/sdk@{version} in {}: missing required runtime export(s) {}. Upgrade @motionharness/sdk to match this MotionHarness runtime.",
        project.display(),
        missing.join(", ")
    );
    Ok(())
}

#[derive(Debug)]
struct SceneImports {
    pro_entry: Option<String>,
    styles: Mutex<styles::Styles>,
    root: PathBuf,
    config_path: PathBuf,
    style_dir: PathBuf,
    style_inputs: PathBuf,
    asset_dir: PathBuf,
    author_entry: String,
    originals: Mutex<BTreeMap<String, (Value, Vec<u8>)>>,
    static_assets: Arc<Mutex<HashMap<PathBuf, String>>>,
    standard_audio_mutable: Mutex<bool>,
}

impl Plugin for SceneImports {
    fn name(&self) -> Cow<'static, str> {
        "motion-scene-imports".into()
    }

    fn register_hook_usage(&self) -> HookUsage {
        HookUsage::Load | HookUsage::ResolveId | HookUsage::Transform | HookUsage::GenerateBundle
    }

    async fn transform(
        &self,
        ctx: SharedTransformPluginContext,
        args: &HookTransformArgs<'_>,
    ) -> HookTransformReturn {
        let worker_out = workers::transform(ctx, args, &self.root)?;
        let current_code = worker_out
            .as_ref()
            .and_then(|out| out.code.as_deref())
            .unwrap_or(args.code);
        if let Some(asset_out) = vite_assets::transform(args.id, current_code, &self.root)? {
            return Ok(Some(asset_out));
        }
        Ok(worker_out)
    }

    async fn generate_bundle(
        &self,
        ctx: &PluginContext,
        _args: &mut HookGenerateBundleArgs<'_>,
    ) -> HookNoopReturn {
        self.styles.lock().unwrap().order(
            &self.author_entry,
            ctx,
            &self.style_inputs,
            &self.style_dir,
        )
    }

    async fn resolve_id(
        &self,
        ctx: &PluginContext,
        args: &HookResolveIdArgs<'_>,
    ) -> HookResolveIdReturn {
        if let Some((specifier, query)) = args.specifier.split_once('?') {
            if query
                .split('&')
                .any(|part| part == "worker" || part == "sharedworker")
            {
                ensure!(
                    query == "worker",
                    "{COMPAT_PREFIX}Only a plain ?worker module import is supported by the Rust builder"
                );
                let importer = Path::new(args.importer.context("Expected a worker importer")?);
                let entry = workers::worker_entry(importer, &self.root, specifier)?;
                return Ok(Some(HookResolveIdOutput::from_id(format!(
                    "\0scene-worker:{entry}"
                ))));
            }
            if query == "raw" {
                let target = resolve_project_file(args.importer, &self.root, specifier)?;
                return Ok(Some(HookResolveIdOutput::from_id(format!(
                    "\0scene-raw:{}",
                    target.display()
                ))));
            }
            if query == "url" || query == "url&no-inline" {
                let target = resolve_project_file(args.importer, &self.root, specifier)?;
                return Ok(Some(HookResolveIdOutput::from_id(format!(
                    "\0scene-url:{}",
                    target.display()
                ))));
            }
        }
        let Some(entry) = &self.pro_entry else {
            return Ok(None);
        };
        let pkg = args.specifier;
        if !["@motionharness/sdk", "react", "react-dom"]
            .iter()
            .any(|name| {
                pkg == *name
                    || pkg
                        .strip_prefix(name)
                        .is_some_and(|tail| tail.starts_with('/'))
            })
        {
            return Ok(None);
        }
        let resolved = ctx
            .resolve(
                pkg,
                Some(entry),
                Some(PluginContextResolveOptions {
                    import_kind: args.kind,
                    ..Default::default()
                }),
            )
            .await??;
        Ok(Some(HookResolveIdOutput::from_resolved_id(resolved)))
    }

    async fn load(&self, ctx: SharedLoadPluginContext, args: &HookLoadArgs<'_>) -> HookLoadReturn {
        if let Some(entry) = args.id.strip_prefix("\0scene-worker:") {
            let reference = ctx.emit_chunk(rolldown_common::EmittedChunk {
                id: entry.to_owned(),
                ..Default::default()
            })?;
            let code = format!(
                "export default function SceneWorker(options) {{ return new Worker(import.meta.ROLLDOWN_FILE_URL_{reference}, {{...options, type:'module'}}); }}"
            );
            return Ok(Some(HookLoadOutput {
                code: code.into(),
                module_type: Some(ModuleType::Js),
                ..Default::default()
            }));
        }
        if let Some(raw_path) = args.id.strip_prefix("\0scene-raw:") {
            let text = fs::read_to_string(raw_path)
                .with_context(|| format!("Reading raw asset {raw_path}"))?;
            return Ok(Some(HookLoadOutput {
                code: format!("export default {};", serde_json::to_string(&text)?).into(),
                module_type: Some(ModuleType::Js),
                ..Default::default()
            }));
        }
        if let Some(url_path) = args.id.strip_prefix("\0scene-url:") {
            let relative = {
                let mut cache = self.static_assets.lock().unwrap();
                stage_static_asset(Path::new(url_path), &self.asset_dir, &mut cache)?
            };
            return Ok(Some(HookLoadOutput {
                code: format!(
                    "export default new URL({}, import.meta.url).href;",
                    json!(relative)
                )
                .into(),
                module_type: Some(ModuleType::Js),
                ..Default::default()
            }));
        }
        let path = Path::new(args.id);
        if path
            .canonicalize()
            .ok()
            .is_some_and(|canonical| canonical == self.config_path)
        {
            *self.standard_audio_mutable.lock().unwrap() = false;
            return Ok(None);
        }
        if path.extension().is_some_and(|e| e == "css") {
            let code = self
                .styles
                .lock()
                .unwrap()
                .load(path, &self.root, &self.style_dir, &self.style_inputs)?;
            return Ok(Some(HookLoadOutput {
                code: code.into(),
                module_type: Some(ModuleType::Js),
                ..Default::default()
            }));
        }
        let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
            return Ok(None);
        };
        if !is_original_asset_extension(ext) {
            return Ok(None);
        }
        if self.pro_entry.is_none() {
            let canonical = path.canonicalize()?;
            ensure!(
                canonical.starts_with(&self.root),
                "Asset outside project: {}",
                path.display()
            );
            let relative = {
                let mut cache = self.static_assets.lock().unwrap();
                stage_static_asset(&canonical, &self.asset_dir, &mut cache)?
            };
            return Ok(Some(HookLoadOutput {
                code: format!(
                    "export default new URL({}, import.meta.url).href;",
                    json!(relative)
                )
                .into(),
                module_type: Some(ModuleType::Js),
                ..Default::default()
            }));
        }
        let bytes = fs::read(path)?;
        let (kind, mime) = identify_original(&bytes)
            .with_context(|| format!("Invalid original asset {}", path.display()))?;
        let hash = format!("{:x}", Sha256::digest(&bytes));
        let file = format!("originals/{hash}");
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .context("Missing original name")?;
        let reference = json!({"$asset": hash, "kind": kind, "name": name});
        let code = format!("export default Object.freeze({reference});");
        self.originals.lock().unwrap().insert(
            file.clone(),
            (
                json!({"reference": reference, "mime": mime, "file": file}),
                bytes,
            ),
        );
        Ok(Some(HookLoadOutput {
            code: code.into(),
            module_type: Some(ModuleType::Js),
            ..Default::default()
        }))
    }
}

pub async fn build_scene(request: &SceneBuildRequest) -> std::result::Result<Value, SceneBuildError> {
    build_scene_inner(request).await.map_err(SceneBuildError::from)
}

async fn build_scene_inner(request: &SceneBuildRequest) -> Result<Value> {
    ensure!(request.version == 1, "Unsupported scene build request version");
    let project = request.project_root.canonicalize()?;
    let core = request.core_dist_dir.canonicalize()?;
    let config_path = if project.join("mh.json").is_file() {
        project.join("mh.json")
    } else {
        project.join("vmg.json")
    };
    let config_path = config_path.canonicalize()?;
    let config: Value = serde_json::from_slice(&fs::read(&config_path)?)?;
    for file in fs::read_dir(&project)? {
        let name = file?.file_name();
        if name.to_string_lossy().starts_with("vite.config.") {
            bail!(
                "{COMPAT_PREFIX}Project defines custom Vite configuration ({})",
                name.to_string_lossy()
            );
        }
    }
    let kind = config["projectType"]
        .as_str()
        .or_else(|| (config["version"] == 2).then_some("pro"))
        .context("Missing project type")?;
    let entry = project
        .join(config["entry"].as_str().context("Missing entry")?)
        .canonicalize()?;
    ensure!(entry.starts_with(&project), "Entry outside project");

    let parent = request
        .directory
        .parent()
        .context("Missing output parent")?;
    fs::create_dir_all(parent)?;
    let staging = tempfile::Builder::new().prefix("scene-").tempdir_in(parent)?;
    let inputs = tempfile::Builder::new().prefix("entries-").tempdir_in(parent)?;
    let asset_dir = staging.path().join("assets");
    let static_assets = Arc::new(Mutex::new(HashMap::new()));

    let source_hash = request.source_hash.clone().unwrap_or_else(|| {
        format!(
            "{:x}",
            Sha256::digest(
                format!("{}:{}", project.display(), entry.display()).as_bytes()
            )
        )
    });
    let runtime_entry_version = request
        .runtime_entry_version
        .clone()
        .unwrap_or_else(|| DEFAULT_RUNTIME_ENTRY_VERSION.to_owned());
    let cache_key = request.cache_key.clone().unwrap_or_else(|| {
        format!(
            "{:x}",
            Sha256::digest(
                serde_json::to_vec(&json!([
                    source_hash,
                    "rust-rolldown",
                    BUILDER_VERSION,
                    runtime_entry_version,
                    request.performance
                ]))
                .unwrap()
            )
        )
    });
    let build_id = cache_key.clone();

    let author = json!(entry);
    let mut entries = Vec::new();
    let mut add = |name: &str, source: String| -> Result<()> {
        let path = inputs.path().join(format!("{name}.js"));
        fs::write(&path, source)?;
        entries.push(InputItem {
            name: Some(name.into()),
            import: path.to_str().context("Expected UTF-8 path")?.into(),
        });
        Ok(())
    };
    let mut pro_typechecker = None;
    let manifest_entries = match kind {
        "standard" => {
            let frame = core.join("standard/frame-entry.js");
            let capture = core.join("standard/capture-host.js");
            ensure!(frame.is_file(), "Missing Core standard/frame-entry.js");
            ensure!(capture.is_file(), "Missing Core standard/capture-host.js");
            let audio_expr = if let Some(tracks) = config["audio"].as_array() {
                let mut cache = static_assets.lock().unwrap();
                let mut items = Vec::with_capacity(tracks.len());
                for track in tracks {
                    let src = track["src"]
                        .as_str()
                        .context("Missing src in Standard audio track")?;
                    let target = resolve_project_file(None, &project, src)?;
                    let relative = stage_static_asset(&target, &asset_dir, &mut cache)?;
                    items.push(format!(
                        "{{...{},src:new URL({},import.meta.url).href}}",
                        track,
                        json!(relative)
                    ));
                }
                format!("[{}]", items.join(","))
            } else {
                "[]".into()
            };
            let fields = format!(
                "config:{config},buildId:{},audio:{audio_expr}",
                json!(build_id)
            );
            add(
                "frame",
                format!(
                    "import factory from {author};import {{mountStandardHost}} from {};globalThis.__mhMount=Promise.resolve().then(()=>mountStandardHost({{{fields},createScene:factory}}));",
                    json!(frame)
                ),
            )?;
            add(
                "capture",
                format!(
                    "import {{mountStandardCaptureHost}} from {};globalThis.__mhMount=Promise.resolve().then(()=>mountStandardCaptureHost({{{fields}}}));",
                    json!(capture)
                ),
            )?;
            json!({"frame": "frame.js", "capture": "capture.js"})
        }
        "pro" => {
            verify_sdk_compatibility(&project)?;
            pro_typechecker = Some(resolve_typechecker(request.typechecker_path.as_deref())?);
            let frame = core.join("composition/frame-entry.js");
            let capture = core.join("composition/capture-host.js");
            ensure!(frame.is_file(), "Missing Core composition/frame-entry.js");
            ensure!(capture.is_file(), "Missing Core composition/capture-host.js");
            add(
                "discovery",
                format!(
                    "import composition from {author};import {{discoverComposition}} from '@motionharness/sdk';export {{composition}};export const schema=discoverComposition(composition);export const buildId={};",
                    json!(build_id)
                ),
            )?;
            add(
                "frame",
                format!(
                    "import {{composition,schema,buildId}} from './discovery.js';import {{mountCompositionHost}} from {};globalThis.__mhMount=Promise.resolve().then(()=>mountCompositionHost({{composition,schema,buildId}}));",
                    json!(frame)
                ),
            )?;
            add(
                "capture",
                format!(
                    "import {{schema,buildId}} from './discovery.js';import {{mountCompositionCaptureHost}} from {};globalThis.__mhMount=Promise.resolve().then(()=>mountCompositionCaptureHost({{schema,buildId}}));",
                    json!(capture)
                ),
            )?;
            json!({"frame": "frame.js", "capture": "capture.js", "discovery": "discovery.js"})
        }
        _ => bail!("Unsupported project type {kind}"),
    };

    let style_dir = staging.path().join("styles");
    fs::create_dir(&style_dir)?;
    let plugin = Arc::new(SceneImports {
        pro_entry: (kind == "pro").then(|| entry.to_string_lossy().into_owned()),
        originals: Mutex::default(),
        styles: Mutex::default(),
        style_dir,
        style_inputs: inputs.path().to_owned(),
        asset_dir,
        root: project.clone(),
        config_path,
        author_entry: entry.to_str().context("Expected UTF-8 entry")?.to_owned(),
        static_assets,
        standard_audio_mutable: Mutex::new(true),
    });
    let options = BundlerOptions {
        cwd: Some(project.clone()),
        dir: Some(
            staging
                .path()
                .canonicalize()?
                .to_string_lossy()
                .into_owned(),
        ),
        input: Some(entries),
        platform: Some(Platform::Browser),
        preserve_entry_signatures: Some(PreserveEntrySignatures::Strict),
        define: Some(
            [
                ("process.env.NODE_ENV".into(), "\"production\"".into()),
                (
                    "__MH_PERF__".into(),
                    if request.performance { "true" } else { "false" }.into(),
                ),
            ]
            .into_iter()
            .collect(),
        ),
        ..Default::default()
    };
    let mut bundler =
        Bundler::with_plugins(options, vec![plugin.clone()]).map_err(|e| anyhow::anyhow!("{e}"))?;
    let output = if let Some(typechecker) = pro_typechecker.as_deref() {
        let bundle_future = async {
            bundler
                .write()
                .await
                .map_err(|e| anyhow::anyhow!("{e}"))
        };
        let typecheck_future = check_pro_types(&project, Some(typechecker));
        let (bundle_result, typecheck_result) = tokio::join!(bundle_future, typecheck_future);
        typecheck_result?;
        bundle_result?
    } else {
        bundler.write().await.map_err(|e| anyhow::anyhow!("{e}"))?
    };
    ensure!(
        output.warnings.is_empty(),
        "Build warnings: {:?}",
        output.warnings
    );
    let styles = plugin.styles.lock().unwrap().entries.clone();
    let mut assets = Vec::new();
    let originals = plugin.originals.lock().unwrap();
    if !originals.is_empty() {
        fs::create_dir(staging.path().join("originals"))?;
    }
    for (file, (asset, bytes)) in originals.iter() {
        fs::write(staging.path().join(file), bytes)?;
        assets.push(asset.clone());
    }
    ensure!(!request.directory.exists(), "Output directory already exists");
    fs::rename(staging.path(), &request.directory)?;
    let mut manifest = json!({
        "version": 1,
        "projectType": kind,
        "buildId": build_id,
        "cacheKey": cache_key,
        "sourceHash": source_hash,
        "builder": "rust-rolldown",
        "builderVersion": BUILDER_VERSION,
        "runtimeEntryVersion": runtime_entry_version,
        "directory": request.directory.canonicalize()?,
        "config": config,
        "styles": styles,
        "assets": assets,
        "entries": manifest_entries,
    });
    if kind == "standard" {
        manifest["standardAudioMutable"] = json!(*plugin.standard_audio_mutable.lock().unwrap());
    }
    Ok(manifest)
}

pub fn resolve_typechecker(typechecker_path: Option<&Path>) -> Result<PathBuf> {
    let candidate = typechecker_path
        .map(Path::to_path_buf)
        .or_else(|| env::var_os("MH_TYPECHECKER_PATH").map(PathBuf::from))
        .context(
            "Missing native TypeScript 7 typechecker for Pro project; provide typecheckerPath or set MH_TYPECHECKER_PATH",
        )?;
    let resolved = fs::canonicalize(&candidate).with_context(|| {
        format!(
            "Cannot locate native TypeScript 7 typechecker at {}",
            candidate.display()
        )
    })?;
    ensure!(
        resolved.is_file(),
        "Native TypeScript 7 typechecker is not a file: {}",
        resolved.display()
    );
    Ok(resolved)
}

pub async fn check_pro_types(project: &Path, typechecker_path: Option<&Path>) -> Result<()> {
    let executable = resolve_typechecker(typechecker_path)?;
    let project_str = project.to_str().context("Expected UTF-8 project path")?;
    let output = tokio::process::Command::new(&executable)
        .arg("--noEmit")
        .arg("--noUncheckedSideEffectImports")
        .arg("false")
        .arg("--project")
        .arg(project_str)
        .current_dir(project)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .output()
        .await
        .with_context(|| {
            format!(
                "Failed to run native TypeScript 7 typechecker {}",
                executable.display()
            )
        })?;
    if !output.status.success() {
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        let diagnostics = match (stdout.is_empty(), stderr.is_empty()) {
            (false, false) => format!("{stdout}\n{stderr}"),
            (false, true) => stdout,
            (true, false) => stderr,
            (true, true) => format!("exit status {}", output.status),
        };
        bail!("Pro TypeScript validation failed:\n{diagnostics}");
    }
    Ok(())
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn mh_scene_builder_version_v1() -> *const c_char {
    BUILDER_VERSION_CSTR.as_ptr().cast()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn mh_scene_build_v1(
    request_path: *const c_char,
    response_path: *const c_char,
) -> i32 {
    let outcome = std::panic::catch_unwind(|| {
        let req_path = if request_path.is_null() {
            return Err(SceneBuildError::Failed(anyhow::anyhow!(
                "Missing build request path"
            )));
        } else {
            let s = unsafe { CStr::from_ptr(request_path) }
                .to_str()
                .map_err(|e| SceneBuildError::Failed(e.into()))?;
            PathBuf::from(s)
        };
        let resp_path = if response_path.is_null() {
            return Err(SceneBuildError::Failed(anyhow::anyhow!(
                "Missing build response path"
            )));
        } else {
            let s = unsafe { CStr::from_ptr(response_path) }
                .to_str()
                .map_err(|e| SceneBuildError::Failed(e.into()))?;
            PathBuf::from(s)
        };
        let request: SceneBuildRequest = serde_json::from_slice(
            &fs::read(&req_path).map_err(|e| SceneBuildError::Failed(e.into()))?,
        )
        .map_err(|e| SceneBuildError::Failed(e.into()))?;
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .map_err(|e| SceneBuildError::Failed(e.into()))?;
        let result = runtime.block_on(build_scene(&request));
        match result {
            Ok(manifest) => {
                let body = serde_json::to_vec(&json!({"status": "ok", "manifest": manifest}))
                    .map_err(|e| SceneBuildError::Failed(e.into()))?;
                fs::write(&resp_path, body).map_err(|e| SceneBuildError::Failed(e.into()))?;
                Ok(0)
            }
            Err(SceneBuildError::CompatibilityRequired(reason)) => {
                let body =
                    serde_json::to_vec(&json!({"status": "compat_required", "reason": reason}))
                        .map_err(|e| SceneBuildError::Failed(e.into()))?;
                let _ = fs::write(&resp_path, body);
                Ok(10)
            }
            Err(SceneBuildError::Failed(error)) => {
                let body = serde_json::to_vec(
                    &json!({"status": "error", "message": format!("{error:#}")}),
                )
                .map_err(|e| SceneBuildError::Failed(e.into()))?;
                let _ = fs::write(&resp_path, body);
                Ok(1)
            }
        }
    });
    match outcome {
        Ok(Ok(code)) => code,
        Ok(Err(error)) => {
            eprintln!("{error}");
            1
        }
        Err(_) => 2,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_outdated_sdk_with_upgrade_diagnostic() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let sdk = dir.path().join("node_modules/@motionharness/sdk/dist");
        fs::create_dir_all(&sdk)?;
        fs::write(
            dir.path().join("node_modules/@motionharness/sdk/package.json"),
            r#"{"name":"@motionharness/sdk","version":"0.0.10","exports":{".":{"import":"./dist/index.js"},"./host":{"import":"./dist/host.js"}}}"#,
        )?;
        fs::write(sdk.join("host.js"), "export const legacyOnly = true;")?;
        fs::write(sdk.join("index.js"), "export const legacyRoot = true;")?;
        let err = verify_sdk_compatibility(dir.path()).unwrap_err();
        let msg = err.to_string();
        assert!(msg.contains("0.0.10") && msg.contains("evaluateTimeRemap") && msg.contains("audioContract"));
        Ok(())
    }

    #[tokio::test]
    async fn reports_vite_config_as_compatibility_required_and_builds_standard_scene() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let project = dir.path().join("standard");
        fs::create_dir_all(&project)?;
        fs::write(
            project.join("mh.json"),
            r#"{"version":3,"projectType":"standard","runtimeVersion":1,"entry":"scene.js","width":320,"height":180,"duration":2,"fps":30}"#,
        )?;
        fs::write(
            project.join("scene.js"),
            "export default function() { return { prepareFrame() {}, dispose() {} }; }\n",
        )?;
        let core_dist = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../core/dist");
        let out_ok = dir.path().join("out-ok");
        let manifest = build_scene(&SceneBuildRequest {
            version: 1,
            project_root: project.clone(),
            directory: out_ok.clone(),
            core_dist_dir: core_dist.clone(),
            cache_key: Some("cache-key-1".into()),
            source_hash: Some("source-hash-1".into()),
            runtime_entry_version: None,
            typechecker_path: None,
            performance: false,
        })
        .await?;
        assert_eq!(manifest["version"], 1);
        assert_eq!(manifest["projectType"], "standard");
        assert_eq!(manifest["builder"], "rust-rolldown");
        assert_eq!(manifest["cacheKey"], "cache-key-1");
        assert!(out_ok.join("frame.js").is_file());
        assert!(out_ok.join("capture.js").is_file());

        fs::write(project.join("vite.config.js"), "export default {};\n")?;
        let err = build_scene(&SceneBuildRequest {
            version: 1,
            project_root: project,
            directory: dir.path().join("out-compat"),
            core_dist_dir: core_dist,
            cache_key: None,
            source_hash: None,
            runtime_entry_version: None,
            typechecker_path: None,
            performance: false,
        })
        .await
        .unwrap_err();
        assert!(matches!(err, SceneBuildError::CompatibilityRequired(_)));
        Ok(())
    }

    #[test]
    fn reports_missing_typechecker_path_clearly() {
        let missing = Path::new("/nonexistent/motionharness/ts7/tsc");
        let err = resolve_typechecker(Some(missing)).unwrap_err();
        assert!(err.to_string().contains("Cannot locate native TypeScript 7 typechecker"));
    }

    #[tokio::test]
    async fn builds_standard_scene_with_audio_raw_url_new_url_and_eager_glob() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let project = dir.path().join("complex-standard");
        fs::create_dir_all(project.join("src"))?;
        fs::create_dir_all(project.join("assets/img"))?;
        fs::create_dir_all(project.join("assets/audio"))?;
        fs::write(project.join("assets/audio/bed.wav"), b"RIFF\x24\x00\x00\x00WAVEfmt ")?;
        fs::write(project.join("assets/img/a.png"), b"\x89PNG\r\n\x1a\n1234567890123456")?;
        fs::write(project.join("assets/img/b.jpg"), b"\xff\xd8\xff\xe01234")?;
        fs::write(project.join("assets/img/icon.svg"), b"<svg></svg>")?;
        fs::write(project.join("assets/model.glb"), b"glTF\x02\x00\x00\x00")?;
        fs::write(
            project.join("mh.json"),
            r#"{"version":3,"projectType":"standard","runtimeVersion":1,"entry":"src/scene.js","width":320,"height":180,"duration":2,"fps":30,"audio":[{"src":"assets/audio/bed.wav","start":0,"duration":1}]}"#,
        )?;
        fs::write(
            project.join("src/scene.js"),
            r#"import config from '../mh.json';
import iconRaw from '../assets/img/icon.svg?raw';
import aUrl from '../assets/img/a.png?url';
const glbUrl = new URL('../assets/model.glb', import.meta.url).href;
const gallery = import.meta.glob('../assets/img/*.{png,jpg}', { eager: true, query: '?url', import: 'default' });
export default function() {
  return { config, iconRaw, aUrl, glbUrl, gallery, prepareFrame() {}, dispose() {} };
}
"#,
        )?;
        let core_dist = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../core/dist");
        let out = dir.path().join("out");
        let manifest = build_scene(&SceneBuildRequest {
            version: 1,
            project_root: project,
            directory: out.clone(),
            core_dist_dir: core_dist,
            cache_key: None,
            source_hash: None,
            runtime_entry_version: None,
            typechecker_path: None,
            performance: false,
        })
        .await?;
        assert_eq!(manifest["builder"], "rust-rolldown");
        assert_eq!(manifest["standardAudioMutable"], false);
        let frame_js = fs::read_to_string(out.join("frame.js"))?;
        assert!(frame_js.contains("<svg></svg>"));
        assert!(frame_js.contains(".glb"));
        assert!(frame_js.contains(".wav"));
        assert!(frame_js.contains("../assets/img/a.png"));
        assert!(frame_js.contains("../assets/img/b.jpg"));
        let asset_count = fs::read_dir(out.join("assets"))?.count();
        assert_eq!(asset_count, 4);
        Ok(())
    }
}
