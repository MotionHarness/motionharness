use oxc::{
    allocator::Allocator,
    ast::ast::{JSXElement, JSXFragment},
    ast_visit::{walk, Visit},
    parser::Parser,
    span::SourceType,
};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

struct JsxFinder {
    first: Option<u32>,
}

impl JsxFinder {
    fn record(&mut self, offset: u32) {
        self.first = Some(match self.first {
            Some(current) => current.min(offset),
            None => offset,
        });
    }
}

impl<'a> Visit<'a> for JsxFinder {
    fn visit_jsx_element(&mut self, it: &JSXElement<'a>) {
        self.record(it.span.start);
        walk::walk_jsx_element(self, it);
    }

    fn visit_jsx_fragment(&mut self, it: &JSXFragment<'a>) {
        self.record(it.span.start);
        walk::walk_jsx_fragment(self, it);
    }
}

fn line_col_1based(source: &str, byte_offset: usize) -> (usize, usize) {
    let clamped = byte_offset.min(source.len());
    let prefix = &source[..clamped];
    let line = prefix.bytes().filter(|&b| b == b'\n').count() + 1;
    let line_start = prefix.rfind('\n').map(|i| i + 1).unwrap_or(0);
    let col = source[line_start..clamped].encode_utf16().count() + 1;
    (line, col)
}

fn diagnostic_file(line: &str) -> Option<&str> {
    let paren = line.find('(')?;
    let path = &line[..paren];
    if path.is_empty() || path.starts_with(char::is_whitespace) {
        return None;
    }
    let rest = &line[paren + 1..];
    let close = rest.find("): ")?;
    let coords = &rest[..close];
    let (l, c) = coords.split_once(',')?;
    if !l.chars().all(|ch| ch.is_ascii_digit()) || !c.chars().all(|ch| ch.is_ascii_digit()) {
        return None;
    }
    Some(path)
}

fn display_relative(project_root: &Path, path: &Path, fallback: &str) -> String {
    if let (Ok(canonical_root), Ok(canonical_path)) =
        (fs::canonicalize(project_root), fs::canonicalize(path))
    {
        if let Ok(rel) = canonical_path.strip_prefix(&canonical_root) {
            return rel.to_string_lossy().replace('\\', "/");
        }
    }
    fallback.replace('\\', "/")
}

fn find_jsx_hint(project_root: &Path, relative: &str) -> Option<String> {
    let normalized = relative.replace('\\', "/");
    if !normalized.ends_with(".ts") || normalized.ends_with(".d.ts") {
        return None;
    }
    let path = project_root.join(&normalized);
    let source = fs::read_to_string(&path).ok()?;
    let ts_alloc = Allocator::default();
    let ts_parsed = Parser::new(&ts_alloc, &source, SourceType::ts()).parse();
    if ts_parsed.diagnostics.is_empty() && !ts_parsed.panicked {
        return None;
    }
    let tsx_alloc = Allocator::default();
    let tsx_parsed = Parser::new(&tsx_alloc, &source, SourceType::tsx()).parse();
    if !tsx_parsed.diagnostics.is_empty() || tsx_parsed.panicked {
        return None;
    }
    let mut finder = JsxFinder { first: None };
    finder.visit_program(&tsx_parsed.program);
    let offset = finder.first?;
    let (line, col) = line_col_1based(&source, offset as usize);
    let display = display_relative(project_root, &path, relative);
    let renamed = format!("{display}x");
    Some(format!(
        "{display}({line},{col}): JSX requires a .tsx file. Rename {display} to {renamed}."
    ))
}

fn group_diagnostics(raw: &str) -> Vec<(Option<String>, String)> {
    let mut entries: Vec<(Option<String>, String)> = Vec::new();
    for line in raw.lines() {
        if let Some(file) = diagnostic_file(line) {
            entries.push((Some(file.to_owned()), line.to_owned()));
        } else if let Some(last) = entries.last_mut() {
            last.1.push('\n');
            last.1.push_str(line);
        } else if !line.trim().is_empty() {
            entries.push((None, line.to_owned()));
        }
    }
    entries
}

pub fn format_typecheck_diagnostics(project_root: &Path, raw: &str) -> String {
    let entries = group_diagnostics(raw);
    let mut hints = BTreeMap::new();
    for (file, _) in &entries {
        let Some(file) = file else {
            continue;
        };
        if hints.contains_key(file) {
            continue;
        }
        if let Some(hint) = find_jsx_hint(project_root, file) {
            hints.insert(file.clone(), hint);
        }
    }
    if hints.is_empty() {
        return raw.to_owned();
    }
    let introduction = format!("{}\n", hints.values().cloned().collect::<Vec<_>>().join("\n"));
    let directory = project_root.join(".tmp").join("build-diagnostics");
    if fs::create_dir_all(&directory).is_err() {
        return format!("{introduction}{raw}");
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut hasher = Sha256::new();
    hasher.update(nanos.to_le_bytes());
    hasher.update(raw.as_bytes());
    let id = format!("{:x}", hasher.finalize());
    let log_path = directory.join(format!("{}.log", &id[..16]));
    if fs::write(&log_path, raw).is_err() {
        return format!("{introduction}{raw}");
    }
    let mut counts: HashMap<String, usize> = HashMap::new();
    let mut visible = Vec::new();
    for (file, block) in &entries {
        if let Some(file) = file {
            if hints.contains_key(file) {
                let count = counts.entry(file.clone()).or_insert(0);
                *count += 1;
                if *count > 5 {
                    continue;
                }
            }
        }
        visible.push(block.as_str());
    }
    let visible_text = visible.join("\n");
    format!(
        "{introduction}{visible_text}\n{} TypeScript diagnostics; {} shown. Complete diagnostics: {}\n",
        entries.len(),
        visible.len(),
        log_path.display()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds_tsx_rename_hint_and_writes_complete_diagnostics_log() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src");
        fs::create_dir_all(&src).unwrap();
        fs::write(
            src.join("draw.ts"),
            "export function Draw() { return <div style={{ width: 10 }} />; }\n",
        )
        .unwrap();
        let raw = "src/draw.ts(1,37): error TS1005: '>' expected.\nsrc/draw.ts(1,42): error TS1005: ';' expected.\n";
        let formatted = format_typecheck_diagnostics(dir.path(), raw);
        assert!(formatted.contains("JSX requires a .tsx file. Rename src/draw.ts to src/draw.tsx."));
        assert!(formatted.contains("Complete diagnostics:"));
        let log_line = formatted
            .lines()
            .find(|line| line.contains("Complete diagnostics: "))
            .unwrap();
        let log_path = log_line.split("Complete diagnostics: ").nth(1).unwrap();
        assert_eq!(fs::read_to_string(log_path).unwrap(), raw);
    }

    #[test]
    fn preserves_plain_typescript_errors_without_jsx() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src");
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("bad.ts"), "export const x: number = 'nope';\n").unwrap();
        let raw = "src/bad.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.\n";
        assert_eq!(format_typecheck_diagnostics(dir.path(), raw), raw);
    }

    #[test]
    fn normalizes_traversed_symlink_paths_in_jsx_hints() {
        let dir = tempfile::tempdir().unwrap();
        let proj = dir.path().join("proj");
        let src = proj.join("src");
        fs::create_dir_all(&src).unwrap();
        fs::write(
            src.join("draw.ts"),
            "export function Draw() { return <div />; }\n",
        )
        .unwrap();
        let raw = "../proj/src/draw.ts(1,37): error TS1005: '>' expected.\n";
        let formatted = format_typecheck_diagnostics(&proj, raw);
        assert!(
            formatted.contains("src/draw.ts(1,33): JSX requires a .tsx file. Rename src/draw.ts to src/draw.tsx."),
            "{formatted}"
        );
    }
}
