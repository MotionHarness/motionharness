use crate::paths;
use anyhow::{Context, Result, bail, ensure};
use oxc::{
    allocator::Allocator,
    ast::ast::{
        Argument, CallExpression, Expression, NewExpression, ObjectExpression, ObjectPropertyKind,
        Program,
    },
    ast_visit::{Visit, walk},
    parser::Parser,
    semantic::{IsGlobalReference, Scoping, SemanticBuilder},
    span::{SourceType, Span},
};
use rolldown::plugin::{HookTransformOutput, HookTransformReturn};
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
};

struct AssetSite {
    span: Span,
    kind: SiteKind,
}

enum SiteKind {
    StaticUrl(String),
    Glob {
        patterns: Vec<String>,
        query: Option<String>,
        import_name: Option<String>,
    },
}

struct AssetVisitor<'s> {
    scope: &'s Scoping,
    sites: Vec<AssetSite>,
    unsupported: Option<String>,
}

pub(crate) fn import_meta_url<'a>(expr: &'a NewExpression<'_>, scope: &Scoping) -> Option<&'a str> {
    if !expr.callee.is_specific_id("URL") || !expr.callee.is_global_reference(scope) {
        return None;
    }
    let [
        Argument::StringLiteral(file),
        Argument::StaticMemberExpression(base),
    ] = expr.arguments.as_slice()
    else {
        return None;
    };
    (base.property.name == "url" && matches!(&base.object, Expression::ImportMeta(_)))
        .then_some(file.value.as_str())
}

pub(crate) fn with_parsed_module<T>(
    id: &str,
    code: &str,
    root: &Path,
    error_context: &str,
    visit: impl for<'a> FnOnce(&Path, &Program<'a>, &Scoping) -> Result<T>,
) -> Result<Option<T>> {
    let Ok(path) = paths::canonicalize(Path::new(id)) else {
        return Ok(None);
    };
    if !paths::is_within(&path, root) {
        return Ok(None);
    }
    let Ok(source_type) = SourceType::from_path(&path) else {
        return Ok(None);
    };
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, code, source_type).parse();
    ensure!(parsed.diagnostics.is_empty(), "{error_context} {id}");
    let semantic = SemanticBuilder::new().build(&parsed.program).semantic;
    Ok(Some(visit(&path, &parsed.program, semantic.scoping())?))
}

fn is_import_meta_prop(expr: &Expression<'_>, prop: &str) -> bool {
    let Expression::StaticMemberExpression(member) = expr else {
        return false;
    };
    member.property.name == prop && matches!(&member.object, Expression::ImportMeta(_))
}

fn parse_glob_patterns(arg: &Argument<'_>) -> Option<Vec<String>> {
    match arg {
        Argument::StringLiteral(lit) => Some(vec![lit.value.as_str().to_owned()]),
        Argument::ArrayExpression(arr) => {
            let mut out = Vec::with_capacity(arr.elements.len());
            for elem in &arr.elements {
                let oxc::ast::ast::ArrayExpressionElement::StringLiteral(lit) = elem else {
                    return None;
                };
                out.push(lit.value.as_str().to_owned());
            }
            Some(out)
        }
        _ => None,
    }
}

fn parse_glob_options(
    obj: &ObjectExpression<'_>,
) -> std::result::Result<(bool, Option<String>, Option<String>), String> {
    let mut eager = false;
    let mut query = None;
    let mut import_name = None;
    for prop in &obj.properties {
        let ObjectPropertyKind::ObjectProperty(item) = prop else {
            return Err("Spread properties in import.meta.glob options are not supported".into());
        };
        if item.computed {
            return Err("Computed keys in import.meta.glob options are not supported".into());
        }
        if item.key.is_specific_static_name("eager") {
            let Expression::BooleanLiteral(b) = &item.value else {
                return Err("Non-literal eager option in import.meta.glob is not supported".into());
            };
            eager = b.value;
        } else if item.key.is_specific_static_name("query") {
            let Expression::StringLiteral(s) = &item.value else {
                return Err("Non-string query option in import.meta.glob is not supported".into());
            };
            let q = s.value.as_str();
            if q != "?url" && q != "?raw" {
                return Err(format!("Unsupported import.meta.glob query {q}"));
            }
            query = Some(q.to_owned());
        } else if item.key.is_specific_static_name("import") {
            let Expression::StringLiteral(s) = &item.value else {
                return Err("Non-string import option in import.meta.glob is not supported".into());
            };
            import_name = Some(s.value.as_str().to_owned());
        } else {
            return Err("Unsupported import.meta.glob option".into());
        }
    }
    Ok((eager, query, import_name))
}

impl<'a> Visit<'a> for AssetVisitor<'_> {
    fn visit_new_expression(&mut self, expr: &NewExpression<'a>) {
        if let Some(file) = import_meta_url(expr, self.scope) {
            if file.starts_with("./") || file.starts_with("../") {
                self.sites.push(AssetSite {
                    span: expr.span,
                    kind: SiteKind::StaticUrl(file.to_owned()),
                });
                return;
            }
        }
        walk::walk_new_expression(self, expr);
    }

    fn visit_call_expression(&mut self, expr: &CallExpression<'a>) {
        if is_import_meta_prop(&expr.callee, "glob") {
            let Some(first) = expr.arguments.first() else {
                self.unsupported = Some("import.meta.glob missing pattern".into());
                return;
            };
            let Some(patterns) = parse_glob_patterns(first) else {
                self.unsupported = Some("Dynamic import.meta.glob patterns are not supported".into());
                return;
            };
            let (eager, query, import_name) = match expr.arguments.get(1) {
                None => (false, None, None),
                Some(Argument::ObjectExpression(obj)) => match parse_glob_options(obj) {
                    Ok(parsed) => parsed,
                    Err(reason) => {
                        self.unsupported = Some(reason);
                        return;
                    }
                },
                Some(_) => {
                    self.unsupported = Some("Non-literal import.meta.glob options are not supported".into());
                    return;
                }
            };
            if !eager {
                self.unsupported = Some("Lazy import.meta.glob is not supported; pass { eager: true }".into());
                return;
            }
            if expr.arguments.len() > 2 {
                self.unsupported = Some("Unexpected import.meta.glob arguments".into());
                return;
            }
            self.sites.push(AssetSite {
                span: expr.span,
                kind: SiteKind::Glob {
                    patterns,
                    query,
                    import_name,
                },
            });
            return;
        }
        walk::walk_call_expression(self, expr);
    }
}

fn expand_braces(pattern: &str) -> Result<Vec<String>> {
    let Some(open) = pattern.find('{') else {
        return Ok(vec![pattern.to_owned()]);
    };
    let mut depth = 0usize;
    let mut close = None;
    let bytes = pattern.as_bytes();
    for (idx, &b) in bytes.iter().enumerate().skip(open) {
        if b == b'{' {
            depth += 1;
        } else if b == b'}' {
            depth -= 1;
            if depth == 0 {
                close = Some(idx);
                break;
            }
        }
    }
    let Some(close) = close else {
        bail!("Unclosed brace in glob pattern {pattern}");
    };
    let prefix = &pattern[..open];
    let body = &pattern[open + 1..close];
    let suffix = &pattern[close + 1..];
    let mut parts = Vec::new();
    let mut start = 0usize;
    let mut inner_depth = 0usize;
    for (idx, &b) in body.as_bytes().iter().enumerate() {
        match b {
            b'{' => inner_depth += 1,
            b'}' => inner_depth = inner_depth.saturating_sub(1),
            b',' if inner_depth == 0 => {
                parts.push(&body[start..idx]);
                start = idx + 1;
            }
            _ => {}
        }
    }
    parts.push(&body[start..]);
    let mut results = Vec::new();
    for part in parts {
        let combined = format!("{prefix}{part}{suffix}");
        results.extend(expand_braces(&combined)?);
    }
    Ok(results)
}

fn segment_matches(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0, 0);
    let (mut star_p, mut star_t) = (None, 0);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_p = Some(pi);
            star_t = ti;
            pi += 1;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn path_matches(pattern: &[&str], path: &[&str]) -> bool {
    if pattern.is_empty() {
        return path.is_empty();
    }
    if pattern[0] == "**" {
        if path_matches(&pattern[1..], path) {
            return true;
        }
        return !path.is_empty() && path_matches(pattern, &path[1..]);
    }
    if path.is_empty() {
        return false;
    }
    segment_matches(pattern[0], path[0]) && path_matches(&pattern[1..], &path[1..])
}

fn split_static_prefix(pattern: &str) -> (&str, &str) {
    let mut last_slash = 0usize;
    for (idx, ch) in pattern.char_indices() {
        if matches!(ch, '*' | '?' | '[' | ']') {
            return (&pattern[..last_slash], &pattern[last_slash..]);
        }
        if ch == '/' {
            last_slash = idx + 1;
        }
    }
    match pattern.rfind('/') {
        Some(idx) => (&pattern[..idx + 1], &pattern[idx + 1..]),
        None => ("", pattern),
    }
}

fn collect_glob_files(
    dir: &Path,
    base: &Path,
    root: &Path,
    recursive: bool,
    out: &mut Vec<(String, PathBuf)>,
) -> Result<()> {
    if !dir.is_dir() {
        return Ok(());
    }
    let mut entries = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if ["node_modules", ".git", ".mh", ".tmp"].contains(&name.as_str()) {
            continue;
        }
        entries.push((name, entry.path()));
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    for (_, path) in entries {
        let meta = fs::symlink_metadata(&path)?;
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            if recursive {
                collect_glob_files(&path, base, root, true, out)?;
            }
        } else if meta.is_file() {
            let canonical = paths::canonicalize(&path)?;
            if !paths::is_within(&canonical, root) {
                continue;
            }
            let rel = path
                .strip_prefix(base)?
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            out.push((rel, canonical));
        }
    }
    Ok(())
}

fn expand_single_glob(importer_dir: &Path, root: &Path, pattern: &str) -> Result<Vec<String>> {
    ensure!(
        pattern.starts_with("./") || pattern.starts_with("../"),
        "Only relative import.meta.glob patterns are supported ({pattern})"
    );
    let expanded = expand_braces(pattern)?;
    let mut matched = BTreeSet::new();
    for concrete in expanded {
        let (prefix, tail) = split_static_prefix(&concrete);
        let search_dir = importer_dir.join(prefix);
        if !search_dir.is_dir() {
            continue;
        }
        let canonical_dir = paths::canonicalize(&search_dir)?;
        ensure!(
            paths::is_within(&canonical_dir, root),
            "Glob directory outside project: {concrete}"
        );
        let recursive = tail.contains('/') || tail.contains("**");
        let pattern_parts: Vec<&str> = tail.split('/').filter(|s| !s.is_empty()).collect();
        let mut files = Vec::new();
        collect_glob_files(&canonical_dir, &canonical_dir, root, recursive, &mut files)?;
        for (rel, _) in files {
            let rel_parts: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
            if path_matches(&pattern_parts, &rel_parts) {
                matched.insert(format!("{prefix}{rel}"));
            }
        }
    }
    Ok(matched.into_iter().collect())
}

fn resolve_glob_keys(importer: &Path, root: &Path, patterns: &[String]) -> Result<Vec<String>> {
    let importer_dir = importer
        .parent()
        .context("Missing importer parent directory")?;
    let mut keys = BTreeSet::new();
    for raw in patterns {
        if let Some(neg) = raw.strip_prefix('!') {
            for key in expand_single_glob(importer_dir, root, neg)? {
                keys.remove(&key);
            }
        } else {
            for key in expand_single_glob(importer_dir, root, raw)? {
                keys.insert(key);
            }
        }
    }
    Ok(keys.into_iter().collect())
}

pub fn transform(id: &str, code: &str, root: &Path) -> HookTransformReturn {
    if !code.contains("import.meta.url") && !code.contains("import.meta.glob") {
        return Ok(None);
    }
    let Some((path, mut sites)) = with_parsed_module(
        id,
        code,
        root,
        "Cannot parse module for asset transform",
        |path, program, scope| {
            let mut visitor = AssetVisitor {
                scope,
                sites: Vec::new(),
                unsupported: None,
            };
            visitor.visit_program(program);
            if let Some(reason) = visitor.unsupported {
                bail!("{reason} in {id}");
            }
            Ok((path.to_path_buf(), visitor.sites))
        },
    )?
    else {
        return Ok(None);
    };
    if sites.is_empty() {
        return Ok(None);
    }
    sites.sort_by_key(|site| site.span.start);
    let mut imports = Vec::new();
    let mut replacements = Vec::new();
    let mut counter = 0usize;
    for site in sites {
        match site.kind {
            SiteKind::StaticUrl(specifier) => {
                let ident = format!("__mh_asset_url_{counter}");
                counter += 1;
                let url_spec = if specifier.contains('?') {
                    specifier
                } else {
                    format!("{specifier}?url")
                };
                imports.push(format!(
                    "import {ident} from {};",
                    serde_json::to_string(&url_spec)?
                ));
                replacements.push((site.span, format!("new URL({ident})")));
            }
            SiteKind::Glob {
                patterns,
                query,
                import_name,
            } => {
                let keys = resolve_glob_keys(&path, root, &patterns)?;
                let mut entries = Vec::with_capacity(keys.len());
                for key in keys {
                    let ident = format!("__mh_glob_{counter}");
                    counter += 1;
                    let spec = match &query {
                        Some(q) => format!("{key}{q}"),
                        None => key.clone(),
                    };
                    let spec_lit = serde_json::to_string(&spec)?;
                    let import_stmt = match import_name.as_deref() {
                        Some("default") => format!("import {ident} from {spec_lit};"),
                        None | Some("*") => format!("import * as {ident} from {spec_lit};"),
                        Some(name) => format!("import {{ {name} as {ident} }} from {spec_lit};"),
                    };
                    imports.push(import_stmt);
                    entries.push(format!("{}: {ident}", serde_json::to_string(&key)?));
                }
                replacements.push((site.span, format!("({{{}}})", entries.join(","))));
            }
        }
    }
    let mut rewritten = code.to_owned();
    for (span, replacement) in replacements.into_iter().rev() {
        rewritten.replace_range(span.start as usize..span.end as usize, &replacement);
    }
    let header = format!("{}\n", imports.join("\n"));
    if rewritten.starts_with("#!") {
        if let Some(nl) = rewritten.find('\n') {
            rewritten.insert_str(nl + 1, &header);
        } else {
            rewritten.push('\n');
            rewritten.push_str(&header);
        }
    } else {
        rewritten.insert_str(0, &header);
    }
    Ok(Some(HookTransformOutput {
        code: Some(rewritten),
        ..Default::default()
    }))
}
