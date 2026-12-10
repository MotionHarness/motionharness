use crate::paths;
use anyhow::{Context, Result, bail};
use oxc::{
    allocator::Allocator,
    ast::ast::{
        BindingPattern, Declaration, ExportAllDeclaration, ExportFromDeclaration,
        ExportNamedDeclaration, ImportDeclaration, ImportDeclarationSpecifier, ModuleExportName,
        Program, PropertyKey, Statement, TSInterfaceDeclaration, TSMethodSignature,
        TSPropertySignature, TSSignature, TSType, TSTypeName, TSTypeReference, VariableDeclaration,
    },
    ast_visit::{Visit, walk},
    parser::Parser,
    span::{SourceType, Span},
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    fs,
    path::{Path, PathBuf},
};

const RELATED_LIMIT: usize = 16;
const RELATED_DEPTH: usize = 2;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct SymbolKey {
    file: PathBuf,
    name: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TopDeclKind {
    Interface,
    TypeAlias,
    Function,
    Variable,
    Class,
    Enum,
    Module,
}

#[derive(Clone, Copy, Debug)]
struct TopDecl {
    stmt_index: usize,
    declarator_index: Option<usize>,
    outer_span: Span,
    text_span: Span,
    kind: TopDeclKind,
    is_exported: bool,
}

struct ParsedFile<'a> {
    path: PathBuf,
    source: &'a str,
    line_starts: Vec<usize>,
    program: Program<'a>,
    decls: HashMap<String, Vec<TopDecl>>,
    decl_order: Vec<String>,
    imports: HashMap<String, (PathBuf, String)>,
    reexports: HashMap<String, (PathBuf, String)>,
    local_exports: HashMap<String, String>,
    star_exports: Vec<PathBuf>,
}

impl<'a> ParsedFile<'a> {
    fn line_of(&self, offset: u32) -> usize {
        self.line_starts
            .partition_point(|&start| start <= offset as usize)
    }

    fn slice(&self, span: Span) -> &'a str {
        &self.source[span.start as usize..span.end as usize]
    }

    fn jsdoc_before(&self, start: u32) -> (String, String) {
        let mut candidate: Option<&str> = None;
        for comment in &self.program.comments {
            if comment.span.end > start {
                break;
            }
            if !comment.is_block() {
                continue;
            }
            let between = &self.source[comment.span.end as usize..start as usize];
            if !between.trim().is_empty() {
                continue;
            }
            let raw = self.slice(comment.span);
            if raw.starts_with("/**") && raw.len() >= 5 && raw.ends_with("*/") {
                candidate = Some(raw);
            }
        }
        match candidate {
            Some(raw) => parse_jsdoc(raw),
            None => (String::new(), String::new()),
        }
    }
}

fn parse_jsdoc(raw: &str) -> (String, String) {
    let inner = raw
        .strip_prefix("/**")
        .and_then(|s| s.strip_suffix("*/"))
        .unwrap_or("");
    let cleaned_lines: Vec<String> = inner
        .lines()
        .map(|line| {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix('*') {
                rest.strip_prefix(' ').unwrap_or(rest).trim_end().to_owned()
            } else {
                trimmed.to_owned()
            }
        })
        .collect();
    let joined = cleaned_lines.join("\n");
    let mut doc_lines: Vec<String> = Vec::new();
    let mut tags: Vec<(String, String)> = Vec::new();
    let mut current_tag: Option<(String, Vec<String>)> = None;

    for line in joined.lines() {
        let trimmed = line.trim();
        if let Some((tag_name, rest)) = split_leading_tag(trimmed) {
            if let Some((name, parts)) = current_tag.take() {
                tags.push((name, parts.join("\n").trim().to_owned()));
            }
            current_tag = Some((tag_name, vec![rest.to_owned()]));
        } else if let Some((_, ref mut parts)) = current_tag {
            parts.push(line.to_owned());
        } else if let Some((before, tag_name, rest)) = split_inline_tag(trimmed) {
            if !before.is_empty() {
                doc_lines.push(before.to_owned());
            }
            current_tag = Some((tag_name, vec![rest.to_owned()]));
        } else {
            doc_lines.push(line.to_owned());
        }
    }
    if let Some((name, parts)) = current_tag.take() {
        tags.push((name, parts.join("\n").trim().to_owned()));
    }
    let documentation = doc_lines.join("\n").trim().to_owned();
    let formatted_tags = tags
        .into_iter()
        .map(|(name, text)| {
            if text.is_empty() {
                format!("@{name} ")
            } else {
                format!("@{name} {text}")
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    (documentation, formatted_tags)
}

fn valid_tag_name(bytes: &[u8], start: usize) -> Option<(String, usize)> {
    if bytes.get(start) != Some(&b'@') {
        return None;
    }
    let mut idx = start + 1;
    if !bytes.get(idx).is_some_and(u8::is_ascii_alphabetic) {
        return None;
    }
    while bytes
        .get(idx)
        .is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-')
    {
        idx += 1;
    }
    if bytes.get(idx) == Some(&b'/') {
        return None;
    }
    if idx < bytes.len() && !bytes[idx].is_ascii_whitespace() {
        return None;
    }
    let name = std::str::from_utf8(&bytes[start + 1..idx]).ok()?.to_owned();
    Some((name, idx))
}

fn split_leading_tag(line: &str) -> Option<(String, &str)> {
    let (name, end) = valid_tag_name(line.as_bytes(), 0)?;
    Some((name, line[end..].trim()))
}

fn split_inline_tag(line: &str) -> Option<(&str, String, &str)> {
    let bytes = line.as_bytes();
    for (idx, &b) in bytes.iter().enumerate() {
        if b == b'@' && idx > 0 && bytes[idx - 1].is_ascii_whitespace() {
            if let Some((name, end)) = valid_tag_name(bytes, idx) {
                return Some((line[..idx].trim_end(), name, line[end..].trim()));
            }
        }
    }
    None
}

fn compute_line_starts(source: &str) -> Vec<usize> {
    let mut starts = vec![0usize];
    for (idx, b) in source.bytes().enumerate() {
        if b == b'\n' {
            starts.push(idx + 1);
        }
    }
    starts
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn missing_sdk_error(project: &Path, query: &str) -> anyhow::Error {
    let project_str = project.to_string_lossy();
    let retry = |dir: &Path| {
        format!(
            "mh skill --symbol {} --project {}",
            shell_quote(query),
            shell_quote(&dir.to_string_lossy())
        )
    };
    if !project.join("mh.json").exists() {
        let mut candidates = Vec::new();
        let mut parent = project.parent();
        while let Some(dir) = parent {
            if dir.join("mh.json").exists() {
                candidates.push(dir.to_path_buf());
                break;
            }
            parent = dir.parent();
        }
        if let Ok(entries) = fs::read_dir(project) {
            let mut children = Vec::new();
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name_str = name.to_string_lossy();
                if entry.file_type().is_ok_and(|t| t.is_dir())
                    && !name_str.starts_with('.')
                    && name_str != "node_modules"
                    && entry.path().join("mh.json").exists()
                {
                    children.push(entry.path());
                }
            }
            children.sort();
            candidates.extend(children);
        }
        let recovery = if !candidates.is_empty() {
            let list = candidates
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join(", ");
            format!(
                "MotionHarness projects found: {list}. Choose the intended directory, for example: {}.",
                retry(&candidates[0])
            )
        } else {
            format!(
                "Create a Pro project with mh new <new-directory> --type pro, or select an existing one with mh skill --symbol {} --project <directory>.",
                shell_quote(query)
            )
        };
        return anyhow::anyhow!(
            "No MotionHarness project found at {project_str} (missing {}). {recovery}",
            project.join("mh.json").display()
        );
    }
    let manifest = project.join("package.json");
    if !manifest.exists() {
        return anyhow::anyhow!(
            "Missing project manifest {}. Restore package.json, then install the project's dependencies and retry {}.",
            manifest.display(),
            retry(project)
        );
    }
    anyhow::anyhow!(
        "Cannot resolve the project SDK declarations at {project_str}. Run pnpm install --ignore-workspace --ignore-scripts in {}, then retry {}.",
        shell_quote(&project_str),
        retry(project)
    )
}

fn resolve_sdk_root(project: &Path) -> Option<PathBuf> {
    for ancestor in project.ancestors() {
        let candidate = ancestor.join("node_modules/@motionharness/sdk");
        if candidate.join("package.json").is_file() {
            if let Ok(canonical) = paths::canonicalize(&candidate) {
                if let Ok(bytes) = fs::read(canonical.join("package.json")) {
                    if let Ok(manifest) = serde_json::from_slice::<Value>(&bytes) {
                        if manifest["name"] == "@motionharness/sdk" {
                            return Some(canonical);
                        }
                    }
                }
            }
        }
    }
    None
}

fn resolve_relative_dts(from_file: &Path, specifier: &str, sdk_root: &Path) -> Option<PathBuf> {
    if !specifier.starts_with("./") && !specifier.starts_with("../") {
        return None;
    }
    let dir = from_file.parent()?;
    let mut candidates = Vec::new();
    let stripped = specifier
        .strip_suffix(".js")
        .or_else(|| specifier.strip_suffix(".mjs"))
        .or_else(|| specifier.strip_suffix(".cjs"))
        .or_else(|| specifier.strip_suffix(".jsx"))
        .or_else(|| specifier.strip_suffix(".ts"))
        .or_else(|| specifier.strip_suffix(".tsx"));
    if let Some(stem) = stripped {
        candidates.push(dir.join(format!("{stem}.d.ts")));
        candidates.push(dir.join(format!("{stem}.d.mts")));
    }
    candidates.push(dir.join(specifier));
    if !specifier.ends_with(".d.ts") {
        candidates.push(dir.join(format!("{specifier}.d.ts")));
        candidates.push(dir.join(specifier).join("index.d.ts"));
    }
    for candidate in candidates {
        if candidate.is_file() {
            if let Ok(canonical) = paths::canonicalize(&candidate) {
                if paths::is_within(&canonical, sdk_root) && canonical.is_file() {
                    return Some(canonical);
                }
            }
        }
    }
    None
}

fn module_export_name(name: &ModuleExportName<'_>) -> String {
    match name {
        ModuleExportName::IdentifierName(id) => id.name.as_str().to_owned(),
        ModuleExportName::IdentifierReference(id) => id.name.as_str().to_owned(),
        ModuleExportName::StringLiteral(lit) => lit.value.as_str().to_owned(),
    }
}

fn property_key_name(key: &PropertyKey<'_>) -> Option<String> {
    match key {
        PropertyKey::StaticIdentifier(id) => Some(id.name.as_str().to_owned()),
        PropertyKey::StringLiteral(lit) => Some(lit.value.as_str().to_owned()),
        _ => None,
    }
}

struct DtsProgram<'a> {
    allocator: &'a Allocator,
    sdk_root: PathBuf,
    files: HashMap<PathBuf, ParsedFile<'a>>,
}

impl<'a> DtsProgram<'a> {
    fn new(allocator: &'a Allocator, sdk_root: PathBuf) -> Self {
        Self {
            allocator,
            sdk_root,
            files: HashMap::new(),
        }
    }

    fn load_file(&mut self, path: &Path) -> Result<()> {
        if self.files.contains_key(path) {
            return Ok(());
        }
        let text = fs::read_to_string(path)
            .with_context(|| format!("Reading SDK declaration {}", path.display()))?;
        let source: &'a str = self.allocator.alloc_str(&text);
        let line_starts = compute_line_starts(source);
        let source_type = SourceType::d_ts();
        let parsed = Parser::new(self.allocator, source, source_type).parse();
        let program = parsed.program;

        let mut decls: HashMap<String, Vec<TopDecl>> = HashMap::new();
        let mut decl_order = Vec::new();
        let mut imports = HashMap::new();
        let mut reexports = HashMap::new();
        let mut local_exports = HashMap::new();
        let mut star_exports = Vec::new();
        let mut pending_loads = Vec::new();

        let mut record_decl = |name: String, decl: TopDecl| {
            if !decls.contains_key(&name) {
                decl_order.push(name.clone());
            }
            decls.entry(name).or_default().push(decl);
        };

        for (stmt_index, stmt) in program.body.iter().enumerate() {
            match stmt {
                Statement::ImportDeclaration(imp) => {
                    index_import(imp, path, &self.sdk_root, &mut imports, &mut pending_loads);
                }
                Statement::ExportAllDeclaration(exp) => {
                    index_export_all(exp, path, &self.sdk_root, &mut star_exports, &mut pending_loads);
                }
                Statement::ExportDeclaration(exp) => {
                    index_declaration(&exp.declaration, stmt_index, exp.span, true, &mut record_decl);
                }
                Statement::ExportNamedDeclaration(exp) => {
                    index_export_named(exp, &mut local_exports);
                }
                Statement::ExportFromDeclaration(exp) => {
                    index_export_from(exp, path, &self.sdk_root, &mut reexports, &mut pending_loads);
                }
                _ => {
                    if let Some(decl) = stmt.as_declaration() {
                        index_declaration(decl, stmt_index, stmt_span(stmt), false, &mut record_decl);
                    }
                }
            }
        }

        self.files.insert(
            path.to_path_buf(),
            ParsedFile {
                path: path.to_path_buf(),
                source,
                line_starts,
                program,
                decls,
                decl_order,
                imports,
                reexports,
                local_exports,
                star_exports,
            },
        );

        for target in pending_loads {
            self.load_file(&target)?;
        }
        Ok(())
    }

    fn exports_of(&self, file: &Path, visited: &mut HashSet<PathBuf>) -> BTreeMap<String, SymbolKey> {
        let mut out = BTreeMap::new();
        if !visited.insert(file.to_path_buf()) {
            return out;
        }
        let Some(parsed) = self.files.get(file) else {
            return out;
        };
        for name in &parsed.decl_order {
            if let Some(list) = parsed.decls.get(name) {
                if list.iter().any(|d| d.is_exported) {
                    out.insert(
                        name.clone(),
                        SymbolKey {
                            file: file.to_path_buf(),
                            name: name.clone(),
                        },
                    );
                }
            }
        }
        for (exported, local) in &parsed.local_exports {
            if let Some(resolved) = self.resolve_symbol(file, local, &mut HashSet::new()) {
                out.insert(exported.clone(), resolved);
            }
        }
        for (exported, (target_file, orig)) in &parsed.reexports {
            if let Some(resolved) = self.resolve_export(target_file, orig, &mut HashSet::new()) {
                out.insert(exported.clone(), resolved);
            }
        }
        for star_target in &parsed.star_exports {
            let sub = self.exports_of(star_target, visited);
            for (name, key) in sub {
                if name != "default" {
                    out.entry(name).or_insert(key);
                }
            }
        }
        out
    }

    fn resolve_export(
        &self,
        file: &Path,
        name: &str,
        visited: &mut HashSet<(PathBuf, String)>,
    ) -> Option<SymbolKey> {
        if !visited.insert((file.to_path_buf(), name.to_owned())) {
            return None;
        }
        let parsed = self.files.get(file)?;
        if let Some(list) = parsed.decls.get(name) {
            if list.iter().any(|d| d.is_exported) {
                return Some(SymbolKey {
                    file: file.to_path_buf(),
                    name: name.to_owned(),
                });
            }
        }
        if let Some(local) = parsed.local_exports.get(name) {
            if let Some(resolved) = self.resolve_symbol(file, local, &mut HashSet::new()) {
                return Some(resolved);
            }
        }
        if let Some((target_file, orig)) = parsed.reexports.get(name) {
            return self.resolve_export(target_file, orig, visited);
        }
        for star_target in &parsed.star_exports {
            if let Some(found) = self.resolve_export(star_target, name, visited) {
                return Some(found);
            }
        }
        None
    }

    fn resolve_symbol(
        &self,
        file: &Path,
        name: &str,
        visited: &mut HashSet<(PathBuf, String)>,
    ) -> Option<SymbolKey> {
        if !visited.insert((file.to_path_buf(), name.to_owned())) {
            return None;
        }
        let parsed = self.files.get(file)?;
        if parsed.decls.contains_key(name) {
            return Some(SymbolKey {
                file: file.to_path_buf(),
                name: name.to_owned(),
            });
        }
        if let Some((target_file, orig)) = parsed.imports.get(name) {
            return self.resolve_export(target_file, orig, &mut HashSet::new());
        }
        if let Some((target_file, orig)) = parsed.reexports.get(name) {
            return self.resolve_export(target_file, orig, &mut HashSet::new());
        }
        None
    }

    fn top_decls(&self, key: &SymbolKey) -> Option<(&ParsedFile<'a>, &[TopDecl])> {
        let parsed = self.files.get(&key.file)?;
        let list = parsed.decls.get(&key.name)?;
        Some((parsed, list.as_slice()))
    }

    fn is_related_type(&self, key: &SymbolKey) -> bool {
        self.top_decls(key).is_some_and(|(_, decls)| {
            decls
                .iter()
                .any(|d| matches!(d.kind, TopDeclKind::Interface | TopDeclKind::TypeAlias))
        })
    }

    fn find_member_on_symbol<'b>(
        &'b self,
        key: &SymbolKey,
        member: &str,
        visited: &mut HashSet<SymbolKey>,
    ) -> Option<MemberTarget<'b, 'a>> {
        if !visited.insert(key.clone()) {
            return None;
        }
        let (parsed, decls) = self.top_decls(key)?;
        for decl in decls {
            let stmt = &parsed.program.body[decl.stmt_index];
            match stmt_declaration(stmt) {
                Some(Declaration::VariableDeclaration(var)) => {
                    if let Some(idx) = decl.declarator_index {
                        if let Some(declarator) = var.declarations.get(idx) {
                            if let Some(ann) = &declarator.type_annotation {
                                if let Some(found) =
                                    self.find_member_in_type(&key.file, &ann.type_annotation, member, visited)
                                {
                                    return Some(found);
                                }
                            }
                        }
                    }
                }
                Some(Declaration::TSTypeAliasDeclaration(alias)) => {
                    if let Some(found) =
                        self.find_member_in_type(&key.file, &alias.type_annotation, member, visited)
                    {
                        return Some(found);
                    }
                }
                Some(Declaration::TSInterfaceDeclaration(iface)) => {
                    if let Some(found) = self.find_member_in_interface(&key.file, iface, member, visited) {
                        return Some(found);
                    }
                }
                _ => {}
            }
        }
        None
    }

    fn find_member_in_interface<'b>(
        &'b self,
        file: &Path,
        iface: &'b TSInterfaceDeclaration<'a>,
        member: &str,
        visited: &mut HashSet<SymbolKey>,
    ) -> Option<MemberTarget<'b, 'a>> {
        if let Some(found) = find_member_in_signatures(file, &iface.body.body, member) {
            return Some(found);
        }
        for heritage in &iface.extends {
            if let TSTypeName::IdentifierReference(ident) = &heritage.type_name {
                if let Some(target_key) =
                    self.resolve_symbol(file, ident.name.as_str(), &mut HashSet::new())
                {
                    if let Some(found) = self.find_member_on_symbol(&target_key, member, visited) {
                        return Some(found);
                    }
                }
            }
        }
        None
    }

    fn find_member_in_type<'b>(
        &'b self,
        file: &Path,
        ty: &'b TSType<'a>,
        member: &str,
        visited: &mut HashSet<SymbolKey>,
    ) -> Option<MemberTarget<'b, 'a>> {
        match ty {
            TSType::TSTypeLiteral(lit) => find_member_in_signatures(file, &lit.members, member),
            TSType::TSParenthesizedType(paren) => {
                self.find_member_in_type(file, &paren.type_annotation, member, visited)
            }
            TSType::TSIntersectionType(inter) => {
                for item in &inter.types {
                    if let Some(found) = self.find_member_in_type(file, item, member, visited) {
                        return Some(found);
                    }
                }
                None
            }
            TSType::TSTypeReference(tr) => {
                if let TSTypeName::IdentifierReference(ident) = &tr.type_name {
                    let name = ident.name.as_str();
                    if matches!(name, "Readonly" | "Partial" | "Required" | "Omit" | "Pick") {
                        if let Some(args) = &tr.type_arguments {
                            if let Some(first) = args.params.first() {
                                return self.find_member_in_type(file, first, member, visited);
                            }
                        }
                    }
                    if let Some(target_key) = self.resolve_symbol(file, name, &mut HashSet::new()) {
                        return self.find_member_on_symbol(&target_key, member, visited);
                    }
                }
                None
            }
            TSType::TSTypeQuery(query) => {
                if let oxc::ast::ast::TSTypeQueryExprName::IdentifierReference(ident) = &query.expr_name {
                    if let Some(target_key) =
                        self.resolve_symbol(file, ident.name.as_str(), &mut HashSet::new())
                    {
                        return self.find_member_on_symbol(&target_key, member, visited);
                    }
                }
                None
            }
            TSType::TSImportType(imp) => {
                if let Some(oxc::ast::ast::TSImportTypeQualifier::Identifier(ident)) = &imp.qualifier {
                    if let Some(target_file) =
                        resolve_relative_dts(file, imp.source.value.as_str(), &self.sdk_root)
                    {
                        if let Some(target_key) = self.resolve_export(
                            &target_file,
                            ident.name.as_str(),
                            &mut HashSet::new(),
                        ) {
                            return self.find_member_on_symbol(&target_key, member, visited);
                        }
                    }
                }
                None
            }
            _ => None,
        }
    }
}

enum MemberTarget<'b, 'a> {
    Property {
        file: PathBuf,
        sig: &'b TSPropertySignature<'a>,
    },
    Method {
        file: PathBuf,
        sig: &'b TSMethodSignature<'a>,
    },
}

impl<'b, 'a> MemberTarget<'b, 'a> {
    fn file(&self) -> &Path {
        match self {
            Self::Property { file, .. } | Self::Method { file, .. } => file,
        }
    }

    fn span(&self) -> Span {
        match self {
            Self::Property { sig, .. } => sig.span,
            Self::Method { sig, .. } => sig.span,
        }
    }

    fn value_type(&self) -> Option<&'b TSType<'a>> {
        match self {
            Self::Property { sig, .. } => sig.type_annotation.as_ref().map(|a| &a.type_annotation),
            Self::Method { sig, .. } => sig.return_type.as_ref().map(|r| &r.type_annotation),
        }
    }
}

fn find_member_in_signatures<'b, 'a>(
    file: &Path,
    signatures: &'b [TSSignature<'a>],
    member: &str,
) -> Option<MemberTarget<'b, 'a>> {
    for sig in signatures {
        match sig {
            TSSignature::TSPropertySignature(prop) if !prop.computed => {
                if property_key_name(&prop.key).as_deref() == Some(member) {
                    return Some(MemberTarget::Property {
                        file: file.to_path_buf(),
                        sig: prop,
                    });
                }
            }
            TSSignature::TSMethodSignature(method) if !method.computed => {
                if property_key_name(&method.key).as_deref() == Some(member) {
                    return Some(MemberTarget::Method {
                        file: file.to_path_buf(),
                        sig: method,
                    });
                }
            }
            _ => {}
        }
    }
    None
}

fn stmt_declaration<'b, 'a>(stmt: &'b Statement<'a>) -> Option<&'b Declaration<'a>> {
    match stmt {
        Statement::ExportDeclaration(exp) => Some(&exp.declaration),
        _ => stmt.as_declaration(),
    }
}

fn stmt_span(stmt: &Statement<'_>) -> Span {
    use oxc::span::GetSpan;
    stmt.span()
}

fn index_import(
    imp: &ImportDeclaration<'_>,
    from_file: &Path,
    sdk_root: &Path,
    imports: &mut HashMap<String, (PathBuf, String)>,
    pending_loads: &mut Vec<PathBuf>,
) {
    let Some(target) = resolve_relative_dts(from_file, imp.source.value.as_str(), sdk_root) else {
        return;
    };
    let Some(specifiers) = &imp.specifiers else {
        return;
    };
    let mut used = false;
    for spec in specifiers {
        match spec {
            ImportDeclarationSpecifier::ImportSpecifier(named) => {
                let orig = module_export_name(&named.imported);
                let local = named.local.name.as_str().to_owned();
                imports.insert(local, (target.clone(), orig));
                used = true;
            }
            ImportDeclarationSpecifier::ImportDefaultSpecifier(def) => {
                imports.insert(def.local.name.as_str().to_owned(), (target.clone(), "default".into()));
                used = true;
            }
            ImportDeclarationSpecifier::ImportNamespaceSpecifier(_) => {}
        }
    }
    if used {
        pending_loads.push(target);
    }
}

fn index_export_all(
    exp: &ExportAllDeclaration<'_>,
    from_file: &Path,
    sdk_root: &Path,
    star_exports: &mut Vec<PathBuf>,
    pending_loads: &mut Vec<PathBuf>,
) {
    if exp.exported.is_some() {
        return;
    }
    if let Some(target) = resolve_relative_dts(from_file, exp.source.value.as_str(), sdk_root) {
        star_exports.push(target.clone());
        pending_loads.push(target);
    }
}

fn index_var_decls(
    var: &VariableDeclaration<'_>,
    stmt_index: usize,
    outer_span: Span,
    is_exported: bool,
    record_decl: &mut impl FnMut(String, TopDecl),
) {
    for (declarator_index, declarator) in var.declarations.iter().enumerate() {
        if let BindingPattern::BindingIdentifier(ident) = &declarator.id {
            record_decl(
                ident.name.as_str().to_owned(),
                TopDecl {
                    stmt_index,
                    declarator_index: Some(declarator_index),
                    outer_span,
                    text_span: declarator.span,
                    kind: TopDeclKind::Variable,
                    is_exported,
                },
            );
        }
    }
}

fn index_declaration(
    decl: &Declaration<'_>,
    stmt_index: usize,
    outer_span: Span,
    is_exported: bool,
    record_decl: &mut impl FnMut(String, TopDecl),
) {
    match decl {
        Declaration::FunctionDeclaration(f) => {
            if let Some(id) = &f.id {
                record_decl(
                    id.name.as_str().to_owned(),
                    TopDecl {
                        stmt_index,
                        declarator_index: None,
                        outer_span,
                        text_span: outer_span,
                        kind: TopDeclKind::Function,
                        is_exported,
                    },
                );
            }
        }
        Declaration::TSInterfaceDeclaration(iface) => {
            record_decl(
                iface.id.name.as_str().to_owned(),
                TopDecl {
                    stmt_index,
                    declarator_index: None,
                    outer_span,
                    text_span: outer_span,
                    kind: TopDeclKind::Interface,
                    is_exported,
                },
            );
        }
        Declaration::TSTypeAliasDeclaration(alias) => {
            record_decl(
                alias.id.name.as_str().to_owned(),
                TopDecl {
                    stmt_index,
                    declarator_index: None,
                    outer_span,
                    text_span: outer_span,
                    kind: TopDeclKind::TypeAlias,
                    is_exported,
                },
            );
        }
        Declaration::VariableDeclaration(var) => {
            index_var_decls(var, stmt_index, outer_span, is_exported, record_decl);
        }
        Declaration::ClassDeclaration(cls) => {
            if let Some(id) = &cls.id {
                record_decl(
                    id.name.as_str().to_owned(),
                    TopDecl {
                        stmt_index,
                        declarator_index: None,
                        outer_span,
                        text_span: outer_span,
                        kind: TopDeclKind::Class,
                        is_exported,
                    },
                );
            }
        }
        Declaration::TSEnumDeclaration(en) => {
            record_decl(
                en.id.name.as_str().to_owned(),
                TopDecl {
                    stmt_index,
                    declarator_index: None,
                    outer_span,
                    text_span: outer_span,
                    kind: TopDeclKind::Enum,
                    is_exported,
                },
            );
        }
        Declaration::TSNamespaceDeclaration(ns) => {
            record_decl(
                ns.id.name.as_str().to_owned(),
                TopDecl {
                    stmt_index,
                    declarator_index: None,
                    outer_span,
                    text_span: outer_span,
                    kind: TopDeclKind::Module,
                    is_exported,
                },
            );
        }
        _ => {}
    }
}

fn index_export_named(
    exp: &ExportNamedDeclaration<'_>,
    local_exports: &mut HashMap<String, String>,
) {
    for spec in &exp.specifiers {
        let local = module_export_name(&spec.local);
        let exported = module_export_name(&spec.exported);
        local_exports.insert(exported, local);
    }
}

fn index_export_from(
    exp: &ExportFromDeclaration<'_>,
    from_file: &Path,
    sdk_root: &Path,
    reexports: &mut HashMap<String, (PathBuf, String)>,
    pending_loads: &mut Vec<PathBuf>,
) {
    if let Some(target) = resolve_relative_dts(from_file, exp.source.value.as_str(), sdk_root) {
        let mut used = false;
        for spec in &exp.specifiers {
            let orig = module_export_name(&spec.local);
            let exported = module_export_name(&spec.exported);
            reexports.insert(exported, (target.clone(), orig));
            used = true;
        }
        if used {
            pending_loads.push(target);
        }
    }
}

struct TypeRefCollector {
    refs: Vec<String>,
}

impl<'a> Visit<'a> for TypeRefCollector {
    fn visit_ts_type_reference(&mut self, it: &TSTypeReference<'a>) {
        walk::walk_ts_type_reference(self, it);
        if let TSTypeName::IdentifierReference(ident) = &it.type_name {
            self.refs.push(ident.name.as_str().to_owned());
        }
    }
}

fn collect_refs_in_member<'b, 'a>(target: &MemberTarget<'b, 'a>, priority_only: bool) -> Vec<String> {
    let mut visitor = TypeRefCollector { refs: Vec::new() };
    if priority_only {
        if let Some(ty) = target.value_type() {
            visitor.visit_ts_type(ty);
        }
        return visitor.refs;
    }
    match target {
        MemberTarget::Property { sig, .. } => visitor.visit_ts_property_signature(sig),
        MemberTarget::Method { sig, .. } => visitor.visit_ts_method_signature(sig),
    }
    visitor.refs
}

fn collect_refs_in_top_decl<'b, 'a>(
    parsed: &'b ParsedFile<'a>,
    decl: &TopDecl,
    priority_only: bool,
) -> Vec<String> {
    let mut visitor = TypeRefCollector { refs: Vec::new() };
    let stmt = &parsed.program.body[decl.stmt_index];
    if priority_only {
        match stmt_declaration(stmt) {
            Some(Declaration::FunctionDeclaration(f)) => {
                if let Some(ret) = &f.return_type {
                    visitor.visit_ts_type(&ret.type_annotation);
                }
            }
            Some(Declaration::VariableDeclaration(var)) => {
                if let Some(idx) = decl.declarator_index {
                    if let Some(declarator) = var.declarations.get(idx) {
                        if let Some(ann) = &declarator.type_annotation {
                            visitor.visit_ts_type(&ann.type_annotation);
                        }
                    }
                }
            }
            Some(Declaration::TSTypeAliasDeclaration(alias)) => {
                visitor.visit_ts_type(&alias.type_annotation);
            }
            _ => {}
        }
        return visitor.refs;
    }
    match stmt_declaration(stmt) {
        Some(Declaration::VariableDeclaration(var)) => {
            if let Some(idx) = decl.declarator_index {
                if let Some(declarator) = var.declarations.get(idx) {
                    visitor.visit_variable_declarator(declarator);
                }
            }
        }
        Some(other) => visitor.visit_declaration(other),
        None => visitor.visit_statement(stmt),
    }
    visitor.refs
}

struct RelatedEntry {
    name: String,
    path: PathBuf,
    line: usize,
    command: Option<String>,
    declaration: Option<String>,
    reason: Option<&'static str>,
}

impl RelatedEntry {
    fn to_related_json(&self) -> Value {
        let mut obj = serde_json::Map::new();
        obj.insert("name".into(), json!(self.name));
        obj.insert(
            "location".into(),
            json!({ "path": self.path, "line": self.line }),
        );
        if let Some(cmd) = &self.command {
            obj.insert("command".into(), json!(cmd));
        }
        if let Some(decl) = &self.declaration {
            obj.insert("declaration".into(), json!(decl));
        }
        Value::Object(obj)
    }

    fn to_omitted_json(&self) -> Value {
        let mut obj = serde_json::Map::new();
        obj.insert("name".into(), json!(self.name));
        obj.insert(
            "location".into(),
            json!({ "path": self.path, "line": self.line }),
        );
        if let Some(cmd) = &self.command {
            obj.insert("command".into(), json!(cmd));
        }
        if let Some(reason) = self.reason {
            obj.insert("reason".into(), json!(reason));
        }
        Value::Object(obj)
    }
}

pub fn inspect_symbol(project: &Path, query: &str) -> Result<Value> {
    let resolved_project = if project.is_absolute() {
        project.to_path_buf()
    } else {
        std::env::current_dir()?.join(project)
    };
    let Some(sdk_root) = resolve_sdk_root(&resolved_project) else {
        return Err(missing_sdk_error(&resolved_project, query));
    };
    let manifest: Value = serde_json::from_slice(
        &fs::read(sdk_root.join("package.json"))
            .context("Resolved SDK declarations have no package manifest.")?,
    )?;
    let sdk_name = manifest["name"]
        .as_str()
        .context("Resolved SDK declarations have no package manifest.")?;
    let sdk_version = manifest["version"].as_str().unwrap_or("");

    let mut entries = Vec::new();
    if let Some(exports) = manifest["exports"].as_object() {
        for (name, entry) in exports {
            let Some(types) = entry["types"].as_str() else {
                continue;
            };
            let path = paths::canonicalize(&sdk_root.join(types))
                .with_context(|| format!("SDK declaration missing: {name} -> {types}"))?;
            if !paths::is_within(&path, &sdk_root) {
                bail!("SDK declaration escapes its package: {name}");
            }
            let import_from = if name == "." {
                sdk_name.to_owned()
            } else {
                format!("{sdk_name}{}", &name[1..])
            };
            entries.push((import_from, path));
        }
    }

    let allocator = Allocator::default();
    let mut program = DtsProgram::new(&allocator, sdk_root.clone());
    for (_, path) in &entries {
        program.load_file(path)?;
    }

    let mut symbols: BTreeMap<String, (SymbolKey, Vec<String>)> = BTreeMap::new();
    for (import_from, path) in &entries {
        let exported = program.exports_of(path, &mut HashSet::new());
        for (name, key) in exported {
            let row = symbols
                .entry(name)
                .or_insert_with(|| (key, Vec::new()));
            if !row.1.contains(import_from) {
                row.1.push(import_from.clone());
            }
        }
    }

    let sdk = json!({ "version": sdk_version, "packagePath": sdk_root });
    if query == "*" {
        let rows: Vec<Value> = symbols
            .iter()
            .map(|(name, (_, import_from))| json!({ "name": name, "importFrom": import_from }))
            .collect();
        let lines: Vec<String> = symbols
            .iter()
            .map(|(name, (_, import_from))| format!("{name} — {}", import_from.join(", ")))
            .collect();
        let content = format!(
            "SDK {sdk_version} — {}\n\n{}\n",
            sdk_root.display(),
            lines.join("\n")
        );
        return Ok(json!({
            "ok": true,
            "sdk": sdk,
            "symbols": rows,
            "content": content,
        }));
    }

    let parts: Vec<&str> = query.split('.').collect();
    let base = parts[0];
    let members = &parts[1..];
    let Some((base_key, import_from)) = symbols.get(base) else {
        let needle = base.to_lowercase();
        let similar: Vec<&str> = symbols
            .keys()
            .filter(|name| name.to_lowercase().contains(&needle))
            .take(20)
            .map(String::as_str)
            .collect();
        let hint = if similar.is_empty() {
            String::new()
        } else {
            format!("Matches: {}. ", similar.join(", "))
        };
        bail!(
            "Unknown public SDK symbol {query}. {hint}Use mh skill --symbol '*' to list public symbols."
        );
    };

    let mut public_by_key: HashMap<SymbolKey, String> = HashMap::new();
    for (name, (key, _)) in &symbols {
        public_by_key.entry(key.clone()).or_insert_with(|| name.clone());
    }

    let (root_symbol_key, signature, documentation, tags, location, initial_refs) =
        if members.is_empty() {
            let (parsed, decls) = program
                .top_decls(base_key)
                .context("Resolved symbol declaration is missing")?;
            let sig_text = decls
                .iter()
                .map(|d| parsed.slice(d.text_span))
                .collect::<Vec<_>>()
                .join("\n");
            let first = decls[0];
            let (doc, tags) = parsed.jsdoc_before(first.outer_span.start);
            let loc = json!({
                "path": parsed.path,
                "line": parsed.line_of(first.text_span.start),
            });
            let mut priority = Vec::new();
            for d in decls {
                for r in collect_refs_in_top_decl(parsed, d, true) {
                    priority.push((parsed.path.clone(), r));
                }
            }
            for d in decls {
                for r in collect_refs_in_top_decl(parsed, d, false) {
                    priority.push((parsed.path.clone(), r));
                }
            }
            (Some(base_key.clone()), sig_text, doc, tags, Some(loc), priority)
        } else {
            let mut current = program
                .find_member_on_symbol(base_key, members[0], &mut HashSet::new())
                .with_context(|| {
                    format!(
                        "Unknown SDK member {query}. Read mh skill --symbol {base} for available members."
                    )
                })?;
            for &member in &members[1..] {
                let next_ty = current.value_type().with_context(|| {
                    format!(
                        "Unknown SDK member {query}. Read mh skill --symbol {base} for available members."
                    )
                })?;
                current = program
                    .find_member_in_type(current.file(), next_ty, member, &mut HashSet::new())
                    .with_context(|| {
                        format!(
                            "Unknown SDK member {query}. Read mh skill --symbol {base} for available members."
                        )
                    })?;
            }
            let parsed = program
                .files
                .get(current.file())
                .context("Missing parsed file for SDK member")?;
            let span = current.span();
            let sig_text = parsed.slice(span).to_owned();
            let (doc, tags) = parsed.jsdoc_before(span.start);
            let loc = json!({
                "path": parsed.path,
                "line": parsed.line_of(span.start),
            });
            let mut refs = Vec::new();
            for r in collect_refs_in_member(&current, true) {
                refs.push((parsed.path.clone(), r));
            }
            for r in collect_refs_in_member(&current, false) {
                refs.push((parsed.path.clone(), r));
            }
            (None, sig_text, doc, tags, Some(loc), refs)
        };

    let mut related: Vec<RelatedEntry> = Vec::new();
    let mut omitted: Vec<RelatedEntry> = Vec::new();
    let mut seen: HashSet<SymbolKey> = HashSet::new();
    if let Some(root_key) = &root_symbol_key {
        seen.insert(root_key.clone());
    }
    let mut pending: VecDeque<(SymbolKey, usize)> = VecDeque::new();

    let enqueue_refs = |refs: Vec<(PathBuf, String)>,
                        depth: usize,
                        seen: &mut HashSet<SymbolKey>,
                        pending: &mut VecDeque<(SymbolKey, usize)>,
                        omitted: &mut Vec<RelatedEntry>| {
        for (file, name) in refs {
            let Some(target) = program.resolve_symbol(&file, &name, &mut HashSet::new()) else {
                continue;
            };
            if !program.is_related_type(&target) || !seen.insert(target.clone()) {
                continue;
            }
            if depth > RELATED_DEPTH {
                if let Some((parsed, decls)) = program.top_decls(&target) {
                    let first = decls
                        .iter()
                        .find(|d| matches!(d.kind, TopDeclKind::Interface | TopDeclKind::TypeAlias))
                        .unwrap_or(&decls[0]);
                    omitted.push(RelatedEntry {
                        name: target.name.clone(),
                        path: parsed.path.clone(),
                        line: parsed.line_of(first.text_span.start),
                        command: public_by_key
                            .get(&target)
                            .map(|sym| format!("mh skill --symbol {sym}")),
                        declaration: None,
                        reason: Some("depth-limit"),
                    });
                }
            } else {
                pending.push_back((target, depth));
            }
        }
    };

    enqueue_refs(initial_refs, 0, &mut seen, &mut pending, &mut omitted);

    while let Some((target, depth)) = pending.pop_front() {
        let Some((parsed, decls)) = program.top_decls(&target) else {
            continue;
        };
        let type_decls: Vec<&TopDecl> = decls
            .iter()
            .filter(|d| matches!(d.kind, TopDeclKind::Interface | TopDeclKind::TypeAlias))
            .collect();
        let Some(&first) = type_decls.first() else {
            continue;
        };
        let command = public_by_key
            .get(&target)
            .map(|sym| format!("mh skill --symbol {sym}"));
        if related.len() >= RELATED_LIMIT {
            omitted.push(RelatedEntry {
                name: target.name.clone(),
                path: parsed.path.clone(),
                line: parsed.line_of(first.text_span.start),
                command,
                declaration: None,
                reason: Some("type-limit"),
            });
            continue;
        }
        let decl_text = type_decls
            .iter()
            .map(|d| parsed.slice(d.text_span))
            .collect::<Vec<_>>()
            .join("\n");
        related.push(RelatedEntry {
            name: target.name.clone(),
            path: parsed.path.clone(),
            line: parsed.line_of(first.text_span.start),
            command,
            declaration: Some(decl_text),
            reason: None,
        });
        let mut next_refs = Vec::new();
        for d in type_decls {
            for r in collect_refs_in_top_decl(parsed, d, false) {
                next_refs.push((parsed.path.clone(), r));
            }
        }
        enqueue_refs(next_refs, depth + 1, &mut seen, &mut pending, &mut omitted);
    }

    let related_json: Vec<Value> = related.iter().map(RelatedEntry::to_related_json).collect();
    let omitted_json: Vec<Value> = omitted.iter().map(RelatedEntry::to_omitted_json).collect();

    let mut content = format!(
        "SDK {sdk_version} — {}\nSymbol: {query}\nImport: {}\n",
        sdk_root.display(),
        import_from.join(", ")
    );
    if let Some(loc) = &location {
        if let (Some(path), Some(line)) = (loc["path"].as_str(), loc["line"].as_u64()) {
            content.push_str(&format!("Declaration: {path}:{line}\n"));
        }
    }
    content.push('\n');
    content.push_str(&documentation);
    if !tags.is_empty() {
        content.push('\n');
        content.push_str(&tags);
    }
    content.push_str("\n\n");
    content.push_str(&signature);
    content.push('\n');
    for entry in &related {
        if let Some(decl) = &entry.declaration {
            content.push('\n');
            content.push_str(decl);
            content.push('\n');
        }
    }
    if !omitted.is_empty() {
        content.push_str(&format!(
            "\nRelated types omitted (limit {RELATED_LIMIT}, depth {RELATED_DEPTH}):\n"
        ));
        let lines: Vec<String> = omitted
            .iter()
            .map(|entry| {
                let target = entry.command.clone().unwrap_or_else(|| {
                    format!("declaration: {}:{}", entry.path.display(), entry.line)
                });
                format!(
                    "{} ({}) — {target}",
                    entry.name,
                    entry.reason.unwrap_or("omitted")
                )
            })
            .collect();
        content.push_str(&lines.join("\n"));
        content.push('\n');
    }

    Ok(json!({
        "ok": true,
        "sdk": sdk,
        "symbol": query,
        "importFrom": import_from,
        "documentation": documentation,
        "tags": tags,
        "signature": signature,
        "related": related_json,
        "omittedRelated": omitted_json,
        "location": location,
        "content": content,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn installed_sdk(declarations: &str) -> (tempfile::TempDir, PathBuf, PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let sdk = root.path().join("installed-sdk");
        let project = root.path().join("project");
        fs::create_dir_all(sdk.join("dist")).unwrap();
        fs::create_dir_all(project.join("node_modules/@motionharness")).unwrap();
        fs::write(
            sdk.join("package.json"),
            r#"{"name":"@motionharness/sdk","version":"9.8.7","type":"module","exports":{".":{"types":"./dist/index.d.ts","import":"./dist/index.js"}}}"#,
        )
        .unwrap();
        fs::write(
            sdk.join("dist/index.js"),
            r#"throw new Error("SDK runtime must not execute");"#,
        )
        .unwrap();
        fs::write(sdk.join("dist/index.d.ts"), declarations).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&sdk, project.join("node_modules/@motionharness/sdk")).unwrap();
        #[cfg(windows)]
        junction::create(&sdk, project.join("node_modules/@motionharness/sdk"))
            .unwrap();
        (root, sdk, project)
    }

    #[test]
    fn symbol_lookup_follows_symlink_and_extracts_docs_and_members() {
        let (_root, sdk, project) = installed_sdk(
            r#"
            /** Project-specific option shape. */
            export interface ProjectOptions { value: number }
            /** Actual project API. @example ProjectOnly({value:2}) */
            export declare function ProjectOnly(options: ProjectOptions): number;
            export declare const field: { table(options: { minItems?: number }): void };
            "#,
        );
        let result = inspect_symbol(&project, "ProjectOnly").unwrap();
        assert_eq!(result["sdk"]["version"], "9.8.7");
        assert_eq!(
            result["sdk"]["packagePath"],
            json!(paths::canonicalize(&sdk).unwrap())
        );
        assert!(result["signature"].as_str().unwrap().contains("ProjectOnly"));
        assert!(
            result["documentation"]
                .as_str()
                .unwrap()
                .contains("Actual project API")
        );
        assert!(
            result["tags"]
                .as_str()
                .unwrap()
                .contains("@example ProjectOnly({value:2})")
        );
        assert!(result["related"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["declaration"].as_str().unwrap().contains("value: number")));
        let table = inspect_symbol(&project, "field.table").unwrap();
        assert!(table["signature"].as_str().unwrap().contains("minItems"));
        let all = inspect_symbol(&project, "*").unwrap();
        assert!(all["symbols"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["name"] == "ProjectOnly"));
        let err = inspect_symbol(&project, "missing").unwrap_err().to_string();
        assert!(err.contains("list public symbols"), "{err}");
    }

    #[test]
    fn missing_sdk_guidance_distinguishes_empty_wrong_and_uninstalled() {
        let root = tempfile::tempdir().unwrap();
        let empty = root.path().join("empty");
        fs::create_dir_all(&empty).unwrap();
        let err = inspect_symbol(&empty, "*").unwrap_err().to_string();
        assert!(err.contains(&empty.to_string_lossy().into_owned()), "{err}");
        assert!(err.contains("mh new <new-directory>"), "{err}");
        assert!(!err.contains("pnpm install"), "{err}");

        let project = root.path().join("project with 'quote'");
        fs::create_dir_all(project.join("src")).unwrap();
        fs::write(
            project.join("mh.json"),
            r#"{"version":2,"entry":"src/project.tsx"}"#,
        )
        .unwrap();
        for wrong in [root.path().to_path_buf(), project.join("src")] {
            let err = inspect_symbol(&wrong, "field.table").unwrap_err().to_string();
            assert!(err.contains(&wrong.to_string_lossy().into_owned()), "{err}");
            assert!(err.contains(&project.to_string_lossy().into_owned()), "{err}");
            assert!(err.contains("--project"), "{err}");
            assert!(!err.contains("pnpm install"), "{err}");
        }
        let err = inspect_symbol(&project, "*").unwrap_err().to_string();
        assert!(
            err.contains("Missing project manifest") && err.contains("package.json"),
            "{err}"
        );
        fs::write(
            project.join("package.json"),
            r#"{"dependencies":{"@motionharness/sdk":"0.0.12"}}"#,
        )
        .unwrap();
        let err = inspect_symbol(&project, "field.table")
            .unwrap_err()
            .to_string();
        assert!(err.contains(&project.to_string_lossy().into_owned()), "{err}");
        assert!(
            err.contains("pnpm install --ignore-workspace --ignore-scripts"),
            "{err}"
        );
        assert!(
            err.contains("mh skill --symbol 'field.table' --project"),
            "{err}"
        );
        assert!(err.contains("'\\''"), "{err}");
    }

    #[test]
    fn direct_generic_payloads_precede_containers_and_survive_budget() {
        let noise: Vec<String> = (0..20)
            .map(|i| format!("export interface Option{i} {{ value: number }}"))
            .collect();
        let fields: Vec<String> = (0..20)
            .map(|i| format!("option{i}: Option{i};"))
            .collect();
        let declarations = format!(
            "{}\nexport interface Parameter<T> {{ value: T; {} }}\nexport interface TableRow<T> {{ id: string; values: T }}\ntype TableValues<C> = {{ [K in keyof C]: C[K] extends Parameter<infer T> ? T : never }};\nexport declare const field: {{\n  table<C extends Record<string, Parameter<number>>>(options: {{ columns: C }}): Parameter<TableRow<TableValues<C>>[]>;\n}};",
            noise.join("\n"),
            fields.join(" ")
        );
        let (_root, _sdk, project) = installed_sdk(&declarations);
        let result = inspect_symbol(&project, "field.table").unwrap();
        let names: Vec<&str> = result["related"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["name"].as_str().unwrap())
            .collect();
        assert_eq!(&names[..3], &["TableValues", "TableRow", "Parameter"]);
        assert_eq!(names.len(), 16);
        let top60: String = result["content"]
            .as_str()
            .unwrap()
            .lines()
            .take(60)
            .collect::<Vec<_>>()
            .join("\n");
        assert!(top60.contains("interface TableRow<T> { id: string; values: T }"));
        let omitted = result["omittedRelated"].as_array().unwrap();
        assert!(!omitted.is_empty());
        for entry in omitted {
            assert_eq!(entry["reason"], "type-limit");
            assert!(entry["location"]["line"].as_u64().unwrap() > 0);
            assert!(entry["command"]
                .as_str()
                .unwrap()
                .starts_with("mh skill --symbol Option"));
            let name = entry["name"].as_str().unwrap();
            assert_eq!(inspect_symbol(&project, name).unwrap()["symbol"], name);
        }
    }

    #[test]
    fn related_depth_limits_are_explicit_and_cycles_do_not_duplicate() {
        let (_root, _sdk, project) = installed_sdk(
            r#"
            export interface Fourth { value: number }
            export interface Third { next: Fourth }
            export interface Second { next: Third }
            export interface First { next: Second; self: First }
            export declare function read(): First;
            "#,
        );
        let result = inspect_symbol(&project, "read").unwrap();
        let names: Vec<&str> = result["related"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, vec!["First", "Second", "Third"]);
        let omitted: Vec<(&str, &str)> = result["omittedRelated"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| (row["name"].as_str().unwrap(), row["reason"].as_str().unwrap()))
            .collect();
        assert_eq!(omitted, vec![("Fourth", "depth-limit")]);
        assert!(inspect_symbol(&project, "Fourth").unwrap()["omittedRelated"]
            .as_array()
            .unwrap()
            .is_empty());
        let first = inspect_symbol(&project, "First").unwrap();
        let first_related: Vec<&str> = first["related"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["name"].as_str().unwrap())
            .collect();
        assert_eq!(first_related, vec!["Second", "Third", "Fourth"]);
        assert_eq!(
            first["content"]
                .as_str()
                .unwrap()
                .matches("export interface First")
                .count(),
            1
        );
        assert!(first["omittedRelated"].as_array().unwrap().is_empty());
    }
}
