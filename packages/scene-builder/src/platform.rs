use anyhow::{Context, Result, ensure};
use oxc::{
    allocator::Allocator,
    ast::ast::{AssignmentExpression, AssignmentTarget, Expression},
    ast_visit::{Visit, walk},
    parser::Parser,
    span::SourceType,
};
use rolldown::plugin::{
    HookLoadArgs, HookLoadOutput, HookLoadReturn, HookResolveIdArgs, HookResolveIdOutput,
    HookResolveIdReturn, HookUsage, Plugin, PluginContext, PluginContextResolveOptions,
    SharedLoadPluginContext,
};
use rolldown::{Bundler, BundlerOptions, InputItem, ModuleType, Platform, PreserveEntrySignatures};
use serde_json::{Value, json};
use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

struct CjsExportCollector {
    names: BTreeSet<String>,
}

impl<'a> Visit<'a> for CjsExportCollector {
    fn visit_assignment_expression(&mut self, expr: &AssignmentExpression<'a>) {
        if let AssignmentTarget::StaticMemberExpression(member) = &expr.left {
            if let Expression::Identifier(obj) = &member.object {
                if obj.name == "exports" {
                    let name = member.property.name.as_str();
                    if name != "default" && name != "__esModule" {
                        self.names.insert(name.to_owned());
                    }
                }
            }
        }
        walk::walk_assignment_expression(self, expr);
    }
}

fn extract_cjs_named_exports(file: &Path) -> Result<Vec<String>> {
    let source = fs::read_to_string(file)
        .with_context(|| format!("Reading CommonJS module {}", file.display()))?;
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, &source, SourceType::cjs()).parse();
    ensure!(
        parsed.diagnostics.is_empty(),
        "Cannot parse CommonJS exports from {}",
        file.display()
    );
    let mut collector = CjsExportCollector {
        names: BTreeSet::new(),
    };
    collector.visit_program(&parsed.program);
    Ok(collector.names.into_iter().collect())
}

fn resolve_package_dir(project: &Path, package_name: &str) -> Result<PathBuf> {
    for ancestor in project.ancestors() {
        let candidate = ancestor.join("node_modules").join(package_name);
        if candidate.join("package.json").is_file() {
            return Ok(candidate.canonicalize()?);
        }
    }
    anyhow::bail!(
        "Missing installed package {package_name} in {}",
        project.display()
    )
}

fn resolve_cjs_production_file(package_dir: &Path, entry_file: &str) -> Result<PathBuf> {
    let entry = package_dir.join(entry_file);
    let source = fs::read_to_string(&entry)
        .with_context(|| format!("Reading package entry {}", entry.display()))?;
    for needle in ["'./cjs/", "\"./cjs/"] {
        if let Some(start) = source.find(needle) {
            let rest = &source[start + 1..];
            let quote = if needle.starts_with('\'') { '\'' } else { '"' };
            if let Some(end) = rest.find(quote) {
                let rel = &rest[..end];
                if rel.contains("production") {
                    let candidate = entry.parent().unwrap_or(package_dir).join(rel);
                    if candidate.is_file() {
                        return Ok(candidate.canonicalize()?);
                    }
                }
            }
        }
    }
    Ok(entry.canonicalize()?)
}

fn package_installed(project: &Path, package_name: &str) -> bool {
    let root_pkg = if package_name.starts_with('@') {
        package_name
            .split('/')
            .take(2)
            .collect::<Vec<_>>()
            .join("/")
    } else {
        package_name
            .split('/')
            .next()
            .unwrap_or(package_name)
            .to_owned()
    };
    resolve_package_dir(project, &root_pkg).is_ok()
}

#[derive(Debug)]
struct PlatformPlugin {
    modules: BTreeMap<String, String>,
    pinned: BTreeMap<String, String>,
    dedupe_pkgs: BTreeSet<String>,
    project_anchor: String,
}

impl Plugin for PlatformPlugin {
    fn name(&self) -> Cow<'static, str> {
        "mh-platform".into()
    }

    fn register_hook_usage(&self) -> HookUsage {
        HookUsage::ResolveId | HookUsage::Load
    }

    async fn resolve_id(
        &self,
        ctx: &PluginContext,
        args: &HookResolveIdArgs<'_>,
    ) -> HookResolveIdReturn {
        if let Some(name) = args.specifier.strip_prefix("mh-platform:") {
            return Ok(Some(HookResolveIdOutput::from_id(format!(
                "\0mh-platform:{name}"
            ))));
        }
        if let Some(target) = self.pinned.get(args.specifier) {
            return Ok(Some(HookResolveIdOutput::from_id(target.clone())));
        }
        let from_virtual = args
            .importer
            .is_some_and(|imp| imp.starts_with("\0mh-platform:"));
        let should_dedupe = args.importer != Some(self.project_anchor.as_str())
            && self.dedupe_pkgs.iter().any(|pkg| {
                args.specifier == pkg
                    || args
                        .specifier
                        .strip_prefix(pkg)
                        .is_some_and(|tail| tail.starts_with('/'))
            });
        if from_virtual || should_dedupe {
            let resolved = ctx
                .resolve(
                    args.specifier,
                    Some(&self.project_anchor),
                    Some(PluginContextResolveOptions {
                        import_kind: args.kind,
                        ..Default::default()
                    }),
                )
                .await??;
            return Ok(Some(HookResolveIdOutput::from_resolved_id(resolved)));
        }
        Ok(None)
    }

    async fn load(
        &self,
        _ctx: SharedLoadPluginContext,
        args: &HookLoadArgs<'_>,
    ) -> HookLoadReturn {
        if let Some(name) = args.id.strip_prefix("\0mh-platform:") {
            let code = self
                .modules
                .get(name)
                .with_context(|| format!("Missing virtual platform entry {name}"))?;
            return Ok(Some(HookLoadOutput {
                code: code.clone().into(),
                module_type: Some(ModuleType::Js),
                ..Default::default()
            }));
        }
        Ok(None)
    }
}

pub async fn build_platform(project_root: &Path, directory: &Path) -> Result<Value> {
    let project = project_root.canonicalize()?;
    let parent = directory
        .parent()
        .context("Missing platform output parent")?;
    fs::create_dir_all(parent)?;
    let staging = tempfile::Builder::new()
        .prefix("platform-")
        .tempdir_in(parent)?;

    let mut entries = Vec::new();
    let mut modules = BTreeMap::new();
    let mut pinned = BTreeMap::new();
    let mut imports = BTreeMap::new();
    let mut dedupe_pkgs = BTreeSet::from([
        "react".to_owned(),
        "react-dom".to_owned(),
        "@motionharness/sdk".to_owned(),
    ]);
    let mut add = |name: &str, code: String| {
        modules.insert(name.to_owned(), code);
        entries.push(InputItem {
            name: Some(name.into()),
            import: format!("mh-platform:{name}"),
        });
    };

    let react_dir = resolve_package_dir(&project, "react")?;
    let react_dom_dir = resolve_package_dir(&project, "react-dom")?;
    for (specifier, name, dir, entry_file) in [
        ("react", "react", &react_dir, "index.js"),
        ("react/jsx-runtime", "jsx", &react_dir, "jsx-runtime.js"),
        (
            "react/jsx-dev-runtime",
            "jsx-dev",
            &react_dir,
            "jsx-dev-runtime.js",
        ),
        ("react-dom", "dom", &react_dom_dir, "index.js"),
        ("react-dom/client", "client", &react_dom_dir, "client.js"),
    ] {
        let prod_file = resolve_cjs_production_file(dir, entry_file)?;
        let keys = extract_cjs_named_exports(&prod_file)?;
        let target = prod_file
            .to_str()
            .context("Expected UTF-8 module path")?
            .to_owned();
        pinned.insert(specifier.to_owned(), target.clone());
        let exports_clause = if keys.is_empty() {
            String::new()
        } else {
            format!("export const {{ {} }} = implementation;", keys.join(", "))
        };
        add(
            name,
            format!(
                "import implementation from {}; export default implementation; {exports_clause}",
                json!(target)
            ),
        );
        imports.insert(specifier.to_owned(), format!("/platform/{name}.js"));
    }

    let sdk_dir = resolve_package_dir(&project, "@motionharness/sdk")?;
    let sdk_manifest: Value = serde_json::from_slice(&fs::read(sdk_dir.join("package.json"))?)?;
    let optional_entries = sdk_manifest["mhOptionalEntries"].as_object();
    let mut optional_modules = BTreeSet::new();
    let mut index = 0usize;
    if let Some(exports) = sdk_manifest["exports"].as_object() {
        for (subpath, entry) in exports {
            let Some(import_rel) = entry["import"].as_str() else {
                continue;
            };
            let peers: Vec<&str> = optional_entries
                .and_then(|map| map.get(subpath))
                .and_then(Value::as_array)
                .map(|arr| arr.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            if peers.iter().any(|peer| !package_installed(&project, peer)) {
                continue;
            }
            for peer in peers {
                optional_modules.insert(peer.to_owned());
                dedupe_pkgs.insert(peer.to_owned());
            }
            let target = sdk_dir.join(import_rel).canonicalize()?;
            ensure!(
                target.starts_with(&sdk_dir),
                "SDK runtime export escapes its package"
            );
            let name = format!("sdk-{index}");
            index += 1;
            let spec = if subpath == "." {
                "@motionharness/sdk".to_owned()
            } else {
                format!("@motionharness/sdk{}", &subpath[1..])
            };
            let target_str = target
                .to_str()
                .context("Expected UTF-8 SDK path")?
                .to_owned();
            pinned.insert(spec.clone(), target_str.clone());
            add(&name, format!("export * from {};", json!(target_str)));
            imports.insert(spec, format!("/platform/{name}.js"));
        }
    }
    for specifier in &optional_modules {
        let name = format!("optional-{index}");
        index += 1;
        add(&name, format!("export * from {};", json!(specifier)));
        imports.insert(specifier.clone(), format!("/platform/{name}.js"));
    }
    ensure!(
        imports.contains_key("@motionharness/sdk"),
        "The installed SDK has no React authoring runtime"
    );

    let plugin = Arc::new(PlatformPlugin {
        modules,
        pinned,
        dedupe_pkgs,
        project_anchor: project
            .join("package.json")
            .to_str()
            .context("Expected UTF-8 project path")?
            .to_owned(),
    });
    let options = BundlerOptions {
        cwd: Some(project),
        dir: Some(
            staging
                .path()
                .canonicalize()?
                .to_string_lossy()
                .into_owned(),
        ),
        input: Some(entries),
        entry_filenames: Some("[name].js".to_owned().into()),
        chunk_filenames: Some("chunks/[name]-[hash].js".to_owned().into()),
        platform: Some(Platform::Browser),
        preserve_entry_signatures: Some(PreserveEntrySignatures::Strict),
        define: Some(
            [("process.env.NODE_ENV".into(), "\"production\"".into())]
                .into_iter()
                .collect(),
        ),
        ..Default::default()
    };
    let mut bundler =
        Bundler::with_plugins(options, vec![plugin]).map_err(|e| anyhow::anyhow!("{e}"))?;
    let _output = bundler.write().await.map_err(|e| anyhow::anyhow!("{e}"))?;
    if directory.exists() {
        fs::remove_dir_all(directory)?;
    }
    fs::rename(staging.path(), directory)?;
    let _ = staging.keep();
    Ok(json!({ "imports": imports }))
}
