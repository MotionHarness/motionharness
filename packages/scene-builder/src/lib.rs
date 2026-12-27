pub mod diagnostics;
pub mod sdk_reference;
mod paths;
mod platform;
mod styles;
mod vite_assets;
mod workers;

pub use platform::build_platform;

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
    collections::{BTreeMap, HashMap, HashSet},
    env,
    ffi::{CStr, c_char},
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
};

pub const BUILDER_VERSION: &str = "rust-rolldown-4";
pub const DEFAULT_RUNTIME_ENTRY_VERSION: &str = "core-frame-session-v1";
static BUILDER_VERSION_CSTR: &[u8] = b"rust-rolldown-4\0";

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneBuildRequest {
    pub version: u32,
    #[serde(default)]
    pub mode: Option<String>,
    pub project_root: PathBuf,
    #[serde(default)]
    pub diagnostics_root: Option<PathBuf>,
    #[serde(default)]
    pub directory: PathBuf,
    #[serde(default)]
    pub symbol: Option<String>,
    #[serde(default)]
    pub diagnostics: Option<String>,
    #[serde(default)]
    pub core_dist_dir: Option<PathBuf>,
    #[serde(default)]
    pub host_entries: Option<BTreeMap<String, String>>,
    #[serde(default)]
    pub scene_entries: Option<Vec<String>>,
    #[serde(default)]
    pub prebuilt_hosts: bool,
    #[serde(default)]
    pub external_runtime: Option<Vec<String>>,
    #[serde(default)]
    pub cache_key: Option<String>,
    #[serde(default)]
    pub source_hash: Option<String>,
    #[serde(default)]
    pub runtime_entry_version: Option<String>,
    #[serde(default)]
    pub typechecker_path: Option<PathBuf>,
    #[serde(default)]
    pub pro_runtime_dir: Option<PathBuf>,
    #[serde(default)]
    pub skip_typecheck: bool,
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
    let canonical = paths::canonicalize(&candidate)
        .with_context(|| format!("Resolving asset {specifier}"))?;
    ensure!(
        paths::is_within(&canonical, root) && canonical.is_file(),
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
    let filename = format!("a-{hash}.{ext}");
    fs::create_dir_all(asset_dir)?;
    let target = asset_dir.join(&filename);
    if !target.exists() {
        fs::copy(path, &target)?;
    }
    let relative = format!("./assets/{filename}");
    cache.insert(path.to_owned(), relative.clone());
    Ok(relative)
}

fn asset_relative_to_entry(entry_name: &str, relative: &str) -> String {
    let depth = entry_name.matches('/').count();
    if depth == 0 {
        return relative.to_owned();
    }
    let trimmed = relative.strip_prefix("./").unwrap_or(relative);
    format!("{}{trimmed}", "../".repeat(depth))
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

fn resolve_pro_runtime_root(project: &Path, fallback: Option<&Path>) -> Result<(PathBuf, bool)> {
    if project.join("node_modules/@motionharness/sdk/package.json").is_file()
        || project.join("node_modules/react/package.json").is_file()
    {
        return Ok((project.to_owned(), true));
    }
    if let Some(dir) = fallback {
        let canonical = paths::canonicalize(dir).with_context(|| {
            format!("Cannot locate built-in Pro runtime at {}", dir.display())
        })?;
        return Ok((canonical, false));
    }
    Ok((project.to_owned(), true))
}

#[derive(Debug)]
struct SceneImports {
    pro_runtime_anchor: Option<String>,
    styles: Mutex<styles::Styles>,
    root: PathBuf,
    config_path: PathBuf,
    style_dir: PathBuf,
    style_inputs: PathBuf,
    asset_dir: PathBuf,
    author_entry: String,
    external_specs: HashSet<String>,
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
        if let Some(target) = args.specifier.strip_prefix("\0mh-prebuilt:") {
            return Ok(Some(HookResolveIdOutput {
                id: target.into(),
                external: Some(true.into()),
                ..Default::default()
            }));
        }
        if self.external_specs.contains(args.specifier) {
            return Ok(Some(HookResolveIdOutput {
                id: args.specifier.into(),
                external: Some(true.into()),
                ..Default::default()
            }));
        }
        if let Some((specifier, query)) = args.specifier.split_once('?') {
            if query
                .split('&')
                .any(|part| part == "worker" || part == "sharedworker")
            {
                ensure!(
                    query == "worker",
                    "Only a plain ?worker module import is supported by the native MotionHarness builder"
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
                    paths::module_path(&target)?
                ))));
            }
            if query == "url" || query == "url&no-inline" {
                let target = resolve_project_file(args.importer, &self.root, specifier)?;
                return Ok(Some(HookResolveIdOutput::from_id(format!(
                    "\0scene-url:{}",
                    paths::module_path(&target)?
                ))));
            }
        }
        let Some(entry) = &self.pro_runtime_anchor else {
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
        if paths::canonicalize(path)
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
                .load(args.id, &self.root, &self.style_dir, &self.style_inputs)?;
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
        if self.pro_runtime_anchor.is_none() {
            let canonical = paths::canonicalize(path)?;
            ensure!(
                paths::is_within(&canonical, &self.root),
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

pub async fn build_scene(request: &SceneBuildRequest) -> Result<Value> {
    ensure!(request.version == 1, "Unsupported scene build request version");
    if request.mode.as_deref() == Some("sdk-reference") {
        let query = request.symbol.as_deref().context("Missing SDK symbol query")?;
        return sdk_reference::inspect_symbol(&request.project_root, query);
    }
    if request.mode.as_deref() == Some("platform") {
        return platform::build_platform(&request.project_root, &request.directory).await;
    }
    let project = paths::canonicalize(&request.project_root)?;
    let config_path = if project.join("mh.json").is_file() {
        project.join("mh.json")
    } else {
        project.join("vmg.json")
    };
    let config_path = paths::canonicalize(&config_path)?;
    let config: Value = serde_json::from_slice(&fs::read(&config_path)?)?;
    for file in fs::read_dir(&project)? {
        let name = file?.file_name();
        if name.to_string_lossy().starts_with("vite.config.") {
            bail!(
                "Custom Vite configuration ({}) is not supported by the native MotionHarness builder.",
                name.to_string_lossy()
            );
        }
    }
    let kind = config["projectType"]
        .as_str()
        .or_else(|| (config["version"] == 2).then_some("pro"))
        .context("Missing project type")?;
    let entry = paths::canonicalize(
        &project.join(config["entry"].as_str().context("Missing entry")?),
    )?;
    ensure!(paths::is_within(&entry, &project), "Entry outside project");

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

    let author_entry = paths::module_path(&entry)?;
    let author = json!(author_entry.as_str());
    let mut entries = Vec::new();
    let mut add = |name: &str, source: String| -> Result<()> {
        let path = inputs.path().join(format!("{name}.js"));
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir)?;
        }
        fs::write(&path, source)?;
        entries.push(InputItem {
            name: Some(name.into()),
            import: paths::module_path(&path)?.into(),
        });
        Ok(())
    };
    let mut pro_typechecker = None;
    let mut pro_runtime_anchor = None;
    let mut pro_fallback_runtime: Option<PathBuf> = None;
    let manifest_entries = match kind {
        "standard" => {
            let mut staged_audio = Vec::new();
            if let Some(tracks) = config["audio"].as_array() {
                let mut cache = static_assets.lock().unwrap();
                for track in tracks {
                    let src = track["src"]
                        .as_str()
                        .context("Missing src in Standard audio track")?;
                    let target = resolve_project_file(None, &project, src)?;
                    let relative = stage_static_asset(&target, &asset_dir, &mut cache)?;
                    staged_audio.push((track.clone(), relative));
                }
            }
            let format_audio = |entry_name: &str| -> String {
                if staged_audio.is_empty() {
                    return "[]".into();
                }
                let items: Vec<String> = staged_audio
                    .iter()
                    .map(|(track, rel)| {
                        let mapped = asset_relative_to_entry(entry_name, rel);
                        format!("{{...{track},src:new URL({},import.meta.url).href}}", json!(mapped))
                    })
                    .collect();
                format!("[{}]", items.join(","))
            };
            add("project", format!("export const audio={};", format_audio("project")))?;
            if let Some(host_map) = &request.host_entries {
                let scene_set: HashSet<&str> = request
                    .scene_entries
                    .as_ref()
                    .map(|list| list.iter().map(String::as_str).collect())
                    .unwrap_or_else(|| HashSet::from(["frame", "execution"]));
                let mut map = serde_json::Map::new();
                for (name, target) in host_map {
                    let host_spec = if request.prebuilt_hosts {
                        format!("\0mh-prebuilt:{target}")
                    } else {
                        paths::module_path(Path::new(target))?
                    };
                    let audio_expr = format_audio(name);
                    let fields = format!(
                        "config:{config},buildId:{},audio:{audio_expr}",
                        json!(build_id)
                    );
                    let code = if scene_set.contains(name.as_str()) {
                        format!(
                            "import {{mountStandardHost}} from {};let disposed=false;addEventListener('pagehide',()=>{{disposed=true;}},{{once:true}});const cancelled=()=>new DOMException('Scene initialization was cancelled','AbortError');import factory from {author};globalThis.__mhMount=Promise.resolve().then(async()=>{{if(disposed)throw cancelled();if(typeof factory!=='function')throw new Error('Standard entry must export a default scene factory');const createScene=async context=>{{if(disposed)throw cancelled();const scene=await factory(context);if(disposed){{if(typeof scene?.dispose==='function')await scene.dispose();throw cancelled();}}return scene;}};return mountStandardHost({{{fields},createScene}});}});globalThis.__mhMount.catch(()=>{{}});",
                            json!(host_spec)
                        )
                    } else {
                        format!(
                            "import {{mountStandardHost}} from {};globalThis.__mhMount=Promise.resolve().then(()=>mountStandardHost({{{fields}}}));globalThis.__mhMount.catch(()=>{{}});",
                            json!(host_spec)
                        )
                    };
                    add(name, code)?;
                    map.insert(name.clone(), json!(format!("{name}.js")));
                }
                Value::Object(map)
            } else {
                let core = paths::canonicalize(
                    request.core_dist_dir.as_ref().context("Missing coreDistDir")?,
                )?;
                let frame = core.join("standard/frame-entry.js");
                let capture = core.join("standard/capture-host.js");
                ensure!(frame.is_file(), "Missing Core standard/frame-entry.js");
                ensure!(capture.is_file(), "Missing Core standard/capture-host.js");
                let fields = format!(
                    "config:{config},buildId:{},audio:{}",
                    json!(build_id),
                    format_audio("frame")
                );
                add(
                    "frame",
                    format!(
                        "import factory from {author};import {{mountStandardHost}} from {};globalThis.__mhMount=Promise.resolve().then(()=>mountStandardHost({{{fields},createScene:factory}}));",
                        json!(paths::module_path(&frame)?)
                    ),
                )?;
                add(
                    "capture",
                    format!(
                        "import {{mountStandardCaptureHost}} from {};globalThis.__mhMount=Promise.resolve().then(()=>mountStandardCaptureHost({{{fields}}}));",
                        json!(paths::module_path(&capture)?)
                    ),
                )?;
                json!({"frame": "frame.js", "capture": "capture.js"})
            }
        }
        "pro" => {
            let (runtime_root, uses_local_runtime) =
                resolve_pro_runtime_root(&project, request.pro_runtime_dir.as_deref())?;
            verify_sdk_compatibility(&runtime_root)?;
            if uses_local_runtime {
                pro_runtime_anchor = Some(author_entry.clone());
            } else {
                pro_runtime_anchor = Some(paths::module_path(
                    &runtime_root.join("node_modules/@motionharness/sdk/package.json"),
                )?);
                pro_fallback_runtime = Some(runtime_root);
            }
            if !request.skip_typecheck {
                pro_typechecker = Some(resolve_typechecker(request.typechecker_path.as_deref())?);
            }
            add(
                "discovery",
                format!(
                    "import composition from {author};import {{discoverComposition}} from '@motionharness/sdk';export {{composition}};export const schema=discoverComposition(composition);export const buildId={};",
                    json!(build_id)
                ),
            )?;
            if let Some(host_map) = &request.host_entries {
                let mut map = serde_json::Map::new();
                map.insert("discovery".into(), json!("discovery.js"));
                for (name, target) in host_map {
                    let host_spec = if request.prebuilt_hosts {
                        format!("\0mh-prebuilt:{target}")
                    } else {
                        paths::module_path(Path::new(target))?
                    };
                    let discovery_rel = asset_relative_to_entry(name, "./discovery.js");
                    add(
                        name,
                        format!(
                            "import {{composition,schema,buildId}} from {};import {{mountCompositionHost}} from {};globalThis.__mhMount=Promise.resolve().then(()=>mountCompositionHost({{composition,schema,buildId}}));globalThis.__mhMount.catch(()=>{{}});",
                            json!(discovery_rel),
                            json!(host_spec)
                        ),
                    )?;
                    map.insert(name.clone(), json!(format!("{name}.js")));
                }
                Value::Object(map)
            } else {
                let core = paths::canonicalize(
                    request.core_dist_dir.as_ref().context("Missing coreDistDir")?,
                )?;
                let frame = core.join("composition/frame-entry.js");
                let capture = core.join("composition/capture-host.js");
                ensure!(frame.is_file(), "Missing Core composition/frame-entry.js");
                ensure!(capture.is_file(), "Missing Core composition/capture-host.js");
                add(
                    "frame",
                    format!(
                        "import {{composition,schema,buildId}} from './discovery.js';import {{mountCompositionHost}} from {};globalThis.__mhMount=Promise.resolve().then(()=>mountCompositionHost({{composition,schema,buildId}}));",
                        json!(paths::module_path(&frame)?)
                    ),
                )?;
                add(
                    "capture",
                    format!(
                        "import {{schema,buildId}} from './discovery.js';import {{mountCompositionCaptureHost}} from {};globalThis.__mhMount=Promise.resolve().then(()=>mountCompositionCaptureHost({{schema,buildId}}));",
                        json!(paths::module_path(&capture)?)
                    ),
                )?;
                json!({"frame": "frame.js", "capture": "capture.js", "discovery": "discovery.js"})
            }
        }
        _ => bail!("Unsupported project type {kind}"),
    };

    let style_dir = staging.path().join("styles");
    fs::create_dir(&style_dir)?;
    let external_specs: HashSet<String> = request
        .external_runtime
        .clone()
        .unwrap_or_default()
        .into_iter()
        .collect();
    let plugin = Arc::new(SceneImports {
        pro_runtime_anchor,
        originals: Mutex::default(),
        styles: Mutex::default(),
        style_dir,
        style_inputs: inputs.path().to_owned(),
        asset_dir,
        root: project.clone(),
        config_path,
        author_entry,
        external_specs,
        static_assets,
        standard_audio_mutable: Mutex::new(true),
    });
    let options = BundlerOptions {
        cwd: Some(PathBuf::from(paths::module_path(&project)?)),
        dir: Some(paths::module_path(&paths::canonicalize(staging.path())?)?),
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
        let typecheck_future = check_pro_types_with_runtime(
            &project,
            request.diagnostics_root.as_deref(),
            Some(typechecker),
            pro_fallback_runtime.as_deref(),
        );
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
    let _ = staging.keep();
    let mut manifest = json!({
        "version": 1,
        "projectType": kind,
        "buildId": build_id,
        "cacheKey": cache_key,
        "sourceHash": source_hash,
        "builder": "rust-rolldown",
        "builderVersion": BUILDER_VERSION,
        "runtimeEntryVersion": runtime_entry_version,
        "directory": paths::canonicalize(&request.directory)?,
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
    let resolved = paths::canonicalize(&candidate).with_context(|| {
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
    check_pro_types_to(project, None, typechecker_path).await
}

pub async fn check_pro_types_to(
    project: &Path,
    diagnostics_root: Option<&Path>,
    typechecker_path: Option<&Path>,
) -> Result<()> {
    check_pro_types_with_runtime(project, diagnostics_root, typechecker_path, None).await
}

fn portable_ts_path(path: &Path) -> Result<String> {
    Ok(paths::module_path(path)?.replace('\\', "/"))
}

fn build_runtime_tsconfig(project: &Path, fallback_runtime: Option<&Path>) -> Result<Value> {
    let project_mod = portable_ts_path(project)?;
    let existing_cfg_path = project.join("tsconfig.json");
    let has_tsconfig = existing_cfg_path.is_file();
    let existing_cfg: Option<Value> = has_tsconfig
        .then(|| fs::read(&existing_cfg_path).ok())
        .flatten()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok());

    let mut compiler_options = serde_json::Map::new();
    if !has_tsconfig {
        compiler_options.insert("target".into(), json!("ES2022"));
        compiler_options.insert("module".into(), json!("ESNext"));
        compiler_options.insert("moduleResolution".into(), json!("Bundler"));
        compiler_options.insert("jsx".into(), json!("react-jsx"));
        compiler_options.insert("strict".into(), json!(true));
        compiler_options.insert("skipLibCheck".into(), json!(true));
    }
    compiler_options.insert("noEmit".into(), json!(true));

    if let Some(runtime_root) = fallback_runtime {
        let nm = runtime_root.join("node_modules");
        let nm_mod = portable_ts_path(&nm)?;
        let mut path_map = serde_json::Map::new();
        if let Some(existing_paths) = existing_cfg
            .as_ref()
            .and_then(|v| v.pointer("/compilerOptions/paths"))
            .and_then(Value::as_object)
        {
            for (key, targets) in existing_paths {
                let Some(arr) = targets.as_array() else {
                    continue;
                };
                let resolved: Vec<Value> = arr
                    .iter()
                    .filter_map(Value::as_str)
                    .map(|target| {
                        let norm = target.replace('\\', "/");
                        if norm.starts_with('/') || norm.get(1..2) == Some(":") {
                            json!(norm)
                        } else {
                            let trimmed = norm.strip_prefix("./").unwrap_or(&norm);
                            json!(format!("{project_mod}/{trimmed}"))
                        }
                    })
                    .collect();
                if !resolved.is_empty() {
                    path_map.insert(key.clone(), Value::Array(resolved));
                }
            }
        }
        let types_react = nm.join("@types/react");
        if types_react.is_dir() {
            let react_mod = portable_ts_path(&types_react)?;
            path_map
                .entry("react".to_owned())
                .or_insert_with(|| json!([format!("{react_mod}/index.d.ts")]));
            path_map
                .entry("react/*".to_owned())
                .or_insert_with(|| json!([format!("{react_mod}/*")]));
        }
        let types_react_dom = nm.join("@types/react-dom");
        if types_react_dom.is_dir() {
            let react_dom_mod = portable_ts_path(&types_react_dom)?;
            path_map
                .entry("react-dom".to_owned())
                .or_insert_with(|| json!([format!("{react_dom_mod}/index.d.ts")]));
            path_map
                .entry("react-dom/*".to_owned())
                .or_insert_with(|| json!([format!("{react_dom_mod}/*")]));
        }
        let sdk_root = nm.join("@motionharness/sdk");
        let sdk_pkg_path = sdk_root.join("package.json");
        if let Ok(bytes) = fs::read(&sdk_pkg_path)
            && let Ok(manifest) = serde_json::from_slice::<Value>(&bytes)
            && let Some(exports) = manifest["exports"].as_object()
        {
            let sdk_mod = portable_ts_path(&sdk_root)?;
            for (subpath, entry) in exports {
                let Some(types_rel) = entry
                    .get("types")
                    .and_then(Value::as_str)
                    .map(|s| s.trim_start_matches("./").replace('\\', "/"))
                else {
                    continue;
                };
                let spec = if subpath == "." {
                    "@motionharness/sdk".to_owned()
                } else {
                    format!("@motionharness/sdk/{}", subpath.trim_start_matches("./"))
                };
                path_map
                    .entry(spec)
                    .or_insert_with(|| json!([format!("{sdk_mod}/{types_rel}")]));
            }
        }
        if !path_map.is_empty() {
            compiler_options.insert("paths".into(), Value::Object(path_map));
        }
        let mut type_roots = vec![format!("{nm_mod}/@types")];
        if project.join("node_modules/@types").is_dir() {
            type_roots.insert(0, format!("{project_mod}/node_modules/@types"));
        }
        compiler_options.insert("typeRoots".into(), json!(type_roots));
    }

    let mut cfg = serde_json::Map::new();
    if has_tsconfig {
        cfg.insert("extends".into(), json!(format!("{project_mod}/tsconfig.json")));
    }
    cfg.insert("compilerOptions".into(), Value::Object(compiler_options));
    let has_custom_include = existing_cfg
        .as_ref()
        .is_some_and(|v| v.get("include").is_some() || v.get("files").is_some());
    if !has_custom_include {
        cfg.insert(
            "include".into(),
            json!([
                format!("{project_mod}/**/*.ts"),
                format!("{project_mod}/**/*.tsx")
            ]),
        );
    }
    let has_custom_exclude = existing_cfg
        .as_ref()
        .is_some_and(|v| v.get("exclude").is_some());
    if !has_custom_exclude {
        cfg.insert(
            "exclude".into(),
            json!([
                format!("{project_mod}/node_modules"),
                format!("{project_mod}/.mh"),
                format!("{project_mod}/.vmg")
            ]),
        );
    }
    Ok(Value::Object(cfg))
}

pub async fn check_pro_types_with_runtime(
    project: &Path,
    diagnostics_root: Option<&Path>,
    typechecker_path: Option<&Path>,
    fallback_runtime: Option<&Path>,
) -> Result<()> {
    let executable = resolve_typechecker(typechecker_path)?;
    let temp_dir = if fallback_runtime.is_some() || !project.join("tsconfig.json").is_file() {
        let dir = tempfile::Builder::new().prefix("mh-tsconfig-").tempdir()?;
        let cfg = build_runtime_tsconfig(project, fallback_runtime)?;
        fs::write(dir.path().join("tsconfig.json"), serde_json::to_vec_pretty(&cfg)?)?;
        Some(dir)
    } else {
        None
    };
    let project_arg = match &temp_dir {
        Some(dir) => dir.path().join("tsconfig.json"),
        None => PathBuf::from("."),
    };
    let output = tokio::process::Command::new(&executable)
        .arg("--noEmit")
        .arg("--noUncheckedSideEffectImports")
        .arg("false")
        .arg("--project")
        .arg(&project_arg)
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
        let raw = match (stdout.is_empty(), stderr.is_empty()) {
            (false, false) => format!("{stdout}\n{stderr}"),
            (false, true) => stdout,
            (true, false) => stderr,
            (true, true) => format!("exit status {}", output.status),
        };
        let formatted =
            diagnostics::format_typecheck_diagnostics_to(project, diagnostics_root, &raw);
        bail!("Pro TypeScript validation failed:\n{formatted}");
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
    let outcome = std::panic::catch_unwind(|| -> Result<i32> {
        let req_path = if request_path.is_null() {
            bail!("Missing build request path");
        } else {
            PathBuf::from(unsafe { CStr::from_ptr(request_path) }.to_str()?)
        };
        let resp_path = if response_path.is_null() {
            bail!("Missing build response path");
        } else {
            PathBuf::from(unsafe { CStr::from_ptr(response_path) }.to_str()?)
        };
        let request: SceneBuildRequest = serde_json::from_slice(&fs::read(&req_path)?)?;
        let result = if request.mode.as_deref() == Some("sdk-reference") {
            match request.symbol.as_deref() {
                Some(query) => sdk_reference::inspect_symbol(&request.project_root, query),
                None => Err(anyhow::anyhow!("Missing SDK symbol query")),
            }
        } else if request.mode.as_deref() == Some("format-diagnostics") {
            match request.diagnostics.as_deref() {
                Some(raw) => Ok(json!({
                    "formatted": diagnostics::format_typecheck_diagnostics_to(
                        &request.project_root,
                        request.diagnostics_root.as_deref(),
                        raw,
                    )
                })),
                None => Err(anyhow::anyhow!("Missing diagnostics payload")),
            }
        } else {
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .build()?;
            runtime.block_on(build_scene(&request))
        };
        match result {
            Ok(manifest) => {
                let body = serde_json::to_vec(&json!({"status": "ok", "manifest": manifest}))?;
                fs::write(&resp_path, body)?;
                Ok(0)
            }
            Err(error) => {
                let body = serde_json::to_vec(
                    &json!({"status": "error", "message": format!("{error:#}")}),
                )?;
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
    async fn rejects_vite_config_and_builds_standard_scene() -> Result<()> {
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
            core_dist_dir: Some(core_dist.clone()),
            cache_key: Some("cache-key-1".into()),
            source_hash: Some("source-hash-1".into()),
            ..Default::default()
        })
        .await?;
        assert_eq!(manifest["version"], 1);
        assert_eq!(manifest["projectType"], "standard");
        assert_eq!(manifest["builder"], "rust-rolldown");
        assert_eq!(manifest["cacheKey"], "cache-key-1");
        assert!(out_ok.join("frame.js").is_file());
        assert!(out_ok.join("capture.js").is_file());
        assert!(out_ok.join("project.js").is_file());

        fs::write(project.join("vite.config.js"), "export default {};\n")?;
        let err = build_scene(&SceneBuildRequest {
            version: 1,
            project_root: project,
            directory: dir.path().join("out-compat"),
            core_dist_dir: Some(core_dist),
            ..Default::default()
        })
        .await
        .unwrap_err();
        assert!(err.to_string().contains("Custom Vite configuration"));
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
            core_dist_dir: Some(core_dist),
            ..Default::default()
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

    #[tokio::test]
    async fn builds_standard_scene_with_prebuilt_host_entries() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let project = dir.path().join("prebuilt-standard");
        fs::create_dir_all(&project)?;
        fs::write(
            project.join("mh.json"),
            r#"{"version":3,"projectType":"standard","runtimeVersion":1,"entry":"scene.js","width":320,"height":180,"duration":2,"fps":30}"#,
        )?;
        fs::write(
            project.join("scene.js"),
            "export default function() { return { prepareFrame() {}, dispose() {} }; }\n",
        )?;
        let out = dir.path().join("out");
        let manifest = build_scene(&SceneBuildRequest {
            version: 1,
            project_root: project,
            directory: out.clone(),
            host_entries: Some(BTreeMap::from([
                ("frame".into(), "../../prebuilt/standard/frame.js".into()),
                ("studio".into(), "../../prebuilt/standard/studio.js".into()),
                ("studio/runtime".into(), "../../../prebuilt/hub/standard-studio.js".into()),
            ])),
            scene_entries: Some(vec!["frame".into(), "studio/runtime".into()]),
            prebuilt_hosts: true,
            ..Default::default()
        })
        .await?;
        assert_eq!(manifest["entries"]["frame"], "frame.js");
        assert_eq!(manifest["entries"]["studio"], "studio.js");
        assert_eq!(manifest["entries"]["studio/runtime"], "studio/runtime.js");
        assert!(fs::read_to_string(out.join("frame.js"))?.contains("../../prebuilt/standard/frame.js"));
        assert!(fs::read_to_string(out.join("studio.js"))?.contains("../../prebuilt/standard/studio.js"));
        assert!(
            fs::read_to_string(out.join("studio/runtime.js"))?
                .contains("../../../prebuilt/hub/standard-studio.js")
        );
        assert!(out.join("project.js").is_file());
        Ok(())
    }

    #[tokio::test]
    async fn builds_platform_runtime_modules() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let project = dir.path().join("pro-platform");
        let nm = project.join("node_modules");
        fs::create_dir_all(nm.join("@motionharness"))?;
        let repo_root = paths::canonicalize(
            &PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.."),
        )?;
        let sdk_pkg = paths::canonicalize(
            &PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../products/sdk"),
        )?;
        if !repo_root.join("node_modules/react/package.json").is_file()
            || !sdk_pkg.join("dist/index.js").is_file()
        {
            return Ok(());
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(repo_root.join("node_modules/react"), nm.join("react"))?;
            std::os::unix::fs::symlink(
                repo_root.join("node_modules/react-dom"),
                nm.join("react-dom"),
            )?;
            std::os::unix::fs::symlink(&sdk_pkg, nm.join("@motionharness/sdk"))?;
        }
        #[cfg(windows)]
        {
            junction::create(repo_root.join("node_modules/react"), nm.join("react"))?;
            junction::create(
                repo_root.join("node_modules/react-dom"),
                nm.join("react-dom"),
            )?;
            junction::create(&sdk_pkg, nm.join("@motionharness/sdk"))?;
        }
        fs::write(project.join("package.json"), r#"{"name":"pro-platform"}"#)?;
        let out = dir.path().join("platform-out");
        let result = build_scene(&SceneBuildRequest {
            version: 1,
            mode: Some("platform".into()),
            project_root: project,
            directory: out.clone(),
            ..Default::default()
        })
        .await?;
        let imports = result["imports"].as_object().context("Missing imports map")?;
        for spec in [
            "react",
            "react/jsx-runtime",
            "react/jsx-dev-runtime",
            "react-dom",
            "react-dom/client",
            "@motionharness/sdk",
            "@motionharness/sdk/host",
        ] {
            let url = imports
                .get(spec)
                .and_then(Value::as_str)
                .with_context(|| format!("Missing platform import for {spec}"))?;
            let rel = url.strip_prefix("/platform/").context("Expected /platform/ prefix")?;
            assert!(out.join(rel).is_file(), "Missing emitted file {}", rel);
        }
        let react_js = fs::read_to_string(out.join("react.js"))?;
        assert!(react_js.contains("useState"));
        assert!(react_js.contains("createElement"));
        Ok(())
    }

    #[tokio::test]
    async fn builds_and_typechecks_zero_dep_pro_scene_with_builtin_runtime() -> Result<()> {
        let repo_root = paths::canonicalize(
            &PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.."),
        )?;
        let sdk_pkg = paths::canonicalize(
            &PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../products/sdk"),
        )?;
        let core_dist = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../core/dist");
        if !repo_root.join("node_modules/react/package.json").is_file()
            || !sdk_pkg.join("dist/index.js").is_file()
            || !core_dist.join("composition/frame-entry.js").is_file()
        {
            return Ok(());
        }

        let dir = tempfile::tempdir()?;
        let runtime_dir = dir.path().join("pro-runtime");
        let nm = runtime_dir.join("node_modules");
        fs::create_dir_all(nm.join("@motionharness"))?;
        fs::create_dir_all(nm.join("@types"))?;
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(repo_root.join("node_modules/react"), nm.join("react"))?;
            std::os::unix::fs::symlink(
                repo_root.join("node_modules/react-dom"),
                nm.join("react-dom"),
            )?;
            std::os::unix::fs::symlink(
                repo_root.join("node_modules/@types/react"),
                nm.join("@types/react"),
            )?;
            std::os::unix::fs::symlink(
                repo_root.join("node_modules/@types/react-dom"),
                nm.join("@types/react-dom"),
            )?;
            std::os::unix::fs::symlink(&sdk_pkg, nm.join("@motionharness/sdk"))?;
        }
        #[cfg(windows)]
        {
            junction::create(repo_root.join("node_modules/react"), nm.join("react"))?;
            junction::create(
                repo_root.join("node_modules/react-dom"),
                nm.join("react-dom"),
            )?;
            junction::create(
                repo_root.join("node_modules/@types/react"),
                nm.join("@types/react"),
            )?;
            junction::create(
                repo_root.join("node_modules/@types/react-dom"),
                nm.join("@types/react-dom"),
            )?;
            junction::create(&sdk_pkg, nm.join("@motionharness/sdk"))?;
        }

        let project = dir.path().join("zero-dep-pro");
        fs::create_dir_all(project.join("src"))?;
        fs::write(
            project.join("mh.json"),
            r#"{"version":3,"projectType":"pro","runtimeVersion":1,"entry":"src/project.tsx"}"#,
        )?;
        fs::write(
            project.join("src/project.tsx"),
            r#"import {
  defineComponent,
  defineComposition,
  field,
  Layer,
  basicTransformParameters,
  basicTransformValue,
  useTime,
} from '@motionharness/sdk';

const Card = defineComponent({
  id: 'card',
  parameters: {
    label: field.text({ label: 'Label', default: 'Hello' }),
    ...basicTransformParameters(),
  },
  component(values) {
    const t = useTime();
    return (
      <Layer bindings="parameters" value={basicTransformValue(values)}>
        <div style={{ opacity: Math.min(1, t) }}>{values.label}</div>
      </Layer>
    );
  },
});

export default defineComposition({
  id: 'zero-dep',
  component: Card,
  width: 640,
  height: 360,
  fps: 30,
  duration: 2,
});
"#,
        )?;

        let ts7 = find_workspace_ts7(&repo_root);
        let out = dir.path().join("out");
        let manifest = build_scene(&SceneBuildRequest {
            version: 1,
            project_root: project.clone(),
            directory: out.clone(),
            core_dist_dir: Some(core_dist.clone()),
            pro_runtime_dir: Some(runtime_dir.clone()),
            typechecker_path: ts7.clone(),
            skip_typecheck: ts7.is_none(),
            ..Default::default()
        })
        .await?;
        assert_eq!(manifest["projectType"], "pro");
        assert!(out.join("frame.js").is_file());
        assert!(out.join("discovery.js").is_file());

        if let Some(tc) = ts7 {
            fs::write(
                project.join("src/project.tsx"),
                "import { defineComposition } from '@motionharness/sdk';\nconst bad: number = 'oops';\nexport default defineComposition;\nvoid bad;\n",
            )?;
            let err = check_pro_types_with_runtime(&project, None, Some(&tc), Some(&runtime_dir))
                .await
                .unwrap_err();
            assert!(err.to_string().contains("Pro TypeScript validation failed"), "{err}");
        }
        Ok(())
    }

    fn find_workspace_ts7(repo_root: &Path) -> Option<PathBuf> {
        let bin = if cfg!(windows) { "tsc.exe" } else { "tsc" };
        let pnpm_dir = repo_root.join("node_modules/.pnpm");
        for entry in fs::read_dir(&pnpm_dir).ok()?.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with("@typescript+typescript-") {
                let pkg_dir = entry.path().join("node_modules/@typescript");
                for sub in fs::read_dir(&pkg_dir).ok()?.flatten() {
                    let cand = sub.path().join("lib").join(bin);
                    if cand.is_file() {
                        return Some(cand);
                    }
                }
            }
        }
        None
    }
}
