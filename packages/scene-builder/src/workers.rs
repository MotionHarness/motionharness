use crate::paths;
use anyhow::{Context, Result, ensure};
use oxc::{
    allocator::Allocator,
    ast::ast::{Argument, Expression, NewExpression, ObjectPropertyKind},
    ast_visit::{Visit, walk},
    parser::Parser,
    semantic::{IsGlobalReference, Scoping, SemanticBuilder},
    span::{SourceType, Span},
};
use rolldown::plugin::{
    HookTransformArgs, HookTransformOutput, HookTransformReturn, SharedTransformPluginContext,
};
use rolldown_common::EmittedChunk;
use std::path::Path;

struct Workers<'s> {
    scope: &'s Scoping,
    sites: Vec<(Span, String)>,
    unsupported: bool,
}

fn module_path<'a>(expr: &'a NewExpression<'_>, scope: &Scoping) -> Option<(Span, &'a str)> {
    let [
        Argument::NewExpression(url),
        Argument::ObjectExpression(options),
    ] = expr.arguments.as_slice()
    else {
        return None;
    };
    if !url.callee.is_specific_id("URL") || !url.callee.is_global_reference(scope) {
        return None;
    }
    let [
        Argument::StringLiteral(file),
        Argument::StaticMemberExpression(base),
    ] = url.arguments.as_slice()
    else {
        return None;
    };
    if base.property.name != "url" || !matches!(&base.object, Expression::ImportMeta(_)) {
        return None;
    }
    let mut module = false;
    for field in &options.properties {
        let ObjectPropertyKind::ObjectProperty(item) = field else {
            return None;
        };
        if item.computed {
            return None;
        }
        if item.key.is_specific_static_name("type") {
            module = item.value.is_specific_string_literal("module");
        }
    }
    module.then_some((url.span, file.value.as_str()))
}

impl<'a> Visit<'a> for Workers<'_> {
    fn visit_new_expression(&mut self, expr: &NewExpression<'a>) {
        if expr.callee.is_specific_id("Worker") && expr.callee.is_global_reference(self.scope) {
            if let Some((span, path)) = module_path(expr, self.scope) {
                self.sites.push((span, path.to_owned()));
            } else {
                self.unsupported = true;
            }
        }
        walk::walk_new_expression(self, expr);
    }
}

pub fn transform(
    ctx: SharedTransformPluginContext,
    args: &HookTransformArgs<'_>,
    root: &Path,
) -> HookTransformReturn {
    if !args.code.contains("Worker") {
        return Ok(None);
    }
    let Ok(path) = paths::canonicalize(Path::new(args.id)) else {
        return Ok(None);
    };
    if !paths::is_within(&path, root) {
        return Ok(None);
    }
    let Ok(source_type) = SourceType::from_path(&path) else {
        return Ok(None);
    };
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, args.code, source_type).parse();
    ensure!(
        parsed.diagnostics.is_empty(),
        "Cannot parse worker caller {}",
        args.id
    );
    let semantic = SemanticBuilder::new().build(&parsed.program).semantic;
    let mut workers = Workers {
        scope: semantic.scoping(),
        sites: Vec::new(),
        unsupported: false,
    };
    workers.visit_program(&parsed.program);
    ensure!(
        !workers.unsupported,
        "Expected a static module Worker URL and literal options in {}",
        args.id
    );
    if workers.sites.is_empty() {
        return Ok(None);
    }
    let mut code = args.code.to_string();
    for (span, specifier) in workers.sites.into_iter().rev() {
        let entry = worker_entry(&path, root, &specifier)?;
        let reference = ctx.emit_chunk(EmittedChunk {
            id: entry,
            ..Default::default()
        })?;
        code.replace_range(
            span.start as usize..span.end as usize,
            &format!("import.meta.ROLLDOWN_FILE_URL_{reference}"),
        );
    }
    Ok(Some(HookTransformOutput {
        code: Some(code),
        ..Default::default()
    }))
}

pub fn worker_entry(importer: &Path, root: &Path, specifier: &str) -> Result<String> {
    ensure!(
        specifier.starts_with("./") || specifier.starts_with("../"),
        "Expected a relative worker module path: {specifier}"
    );
    let file = paths::canonicalize(&importer.with_file_name(specifier))
        .with_context(|| format!("Resolving worker {specifier}"))?;
    ensure!(
        paths::is_within(&file, root) && file.is_file(),
        "Worker entry outside project"
    );
    paths::module_path(&file)
}
