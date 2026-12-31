use crate::paths;
#[cfg(not(windows))]
use cap_std::{ambient_authority, fs::{Dir, OpenOptions}};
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
    io::Write,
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
        (paths::canonicalize(project_root), paths::canonicalize(path))
    {
        if let Some(rel) = paths::portable_relative(&canonical_path, &canonical_root) {
            return rel;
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
    format_typecheck_diagnostics_to(project_root, None, raw)
}

fn write_confined_diagnostics_log(log_root: &Path, file_name: &str, raw: &str) -> std::io::Result<()> {
    #[cfg(not(windows))]
    {
        let project_dir = Dir::open_ambient_dir(log_root, ambient_authority())?;
        project_dir.create_dir_all(".tmp/build-diagnostics")?;
        let log_path = format!(".tmp/build-diagnostics/{file_name}");
        project_dir
            .open_with(&log_path, OpenOptions::new().write(true).create_new(true))?
            .write_all(raw.as_bytes())
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        let is_reparse = |meta: &fs::Metadata| meta.file_attributes() & 0x400 != 0;
        let root_meta = fs::symlink_metadata(log_root)?;
        if !root_meta.is_dir() || is_reparse(&root_meta) {
            return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "invalid log root"));
        }
        let mut dir = log_root.to_path_buf();
        for seg in [".tmp", "build-diagnostics"] {
            dir.push(seg);
            match fs::symlink_metadata(&dir) {
                Ok(meta) if meta.is_dir() && !is_reparse(&meta) => {}
                Ok(_) => {
                    return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "invalid diagnostics dir"));
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => fs::create_dir(&dir)?,
                Err(error) => return Err(error),
            }
        }
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .custom_flags(0x0020_0000)
            .open(dir.join(file_name))?
            .write_all(raw.as_bytes())
    }
}

pub fn format_typecheck_diagnostics_to(
    project_root: &Path,
    log_root: Option<&Path>,
    raw: &str,
) -> String {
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
    let log_root = log_root
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(project_root);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut hasher = Sha256::new();
    hasher.update(nanos.to_le_bytes());
    hasher.update(raw.as_bytes());
    let id = format!("{:x}", hasher.finalize());
    let file_name = format!("{}.log", &id[..16]);
    let log_path = format!(".tmp/build-diagnostics/{file_name}");
    if write_confined_diagnostics_log(log_root, &file_name, raw).is_err() {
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
        "{introduction}{visible_text}\n{} TypeScript diagnostics; {} shown. Complete diagnostics: {log_path}\n",
        entries.len(),
        visible.len(),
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
        assert!(log_path.starts_with(".tmp/build-diagnostics/"));
        assert_eq!(fs::read_to_string(dir.path().join(log_path)).unwrap(), raw);
    }

    #[test]
    fn skips_diagnostics_log_when_project_temp_points_outside_project() -> Result<(), Box<dyn std::error::Error>> {
        let project = tempfile::tempdir()?;
        let outside = tempfile::tempdir()?;
        fs::write(project.path().join("draw.ts"), "export const draw = () => <div />;\n")?;
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.path(), project.path().join(".tmp"))?;
        #[cfg(windows)]
        junction::create(outside.path(), project.path().join(".tmp"))?;
        let raw = "draw.ts(1,33): error TS1005: '>' expected.\n";
        let formatted = format_typecheck_diagnostics(project.path(), raw);
        assert!(formatted.contains("JSX requires a .tsx file"));
        assert!(!formatted.contains("Complete diagnostics:"));
        assert_eq!(outside.path().read_dir()?.count(), 0);
        Ok(())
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

    #[test]
    fn writes_complete_diagnostics_log_to_explicit_log_root() {
        let snapshot = tempfile::tempdir().unwrap();
        let workspace = tempfile::tempdir().unwrap();
        let src = snapshot.path().join("src");
        fs::create_dir_all(&src).unwrap();
        fs::write(
            src.join("draw.ts"),
            "export function Draw() { return <div />; }\n",
        )
        .unwrap();
        let raw = "src/draw.ts(1,37): error TS1005: '>' expected.\n";
        let formatted = format_typecheck_diagnostics_to(snapshot.path(), Some(workspace.path()), raw);
        let log_line = formatted
            .lines()
            .find(|line| line.contains("Complete diagnostics: "))
            .unwrap();
        let log_path = log_line.split("Complete diagnostics: ").nth(1).unwrap();
        assert!(log_path.starts_with(".tmp/build-diagnostics/"));
        assert_eq!(fs::read_to_string(workspace.path().join(log_path)).unwrap(), raw);
        assert!(!snapshot.path().join(".tmp").exists());
    }

    #[test]
    fn writes_diagnostics_log_on_configured_storage_root() {
        let dir = match std::env::var("MH_SMB_TEST_DIR") {
            Ok(base) if !base.trim().is_empty() => {
                let path = std::path::PathBuf::from(base)
                    .join(format!("mh-diag-{}", SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos()));
                fs::create_dir_all(&path).unwrap();
                path
            }
            _ => tempfile::tempdir().unwrap().keep(),
        };
        let src = dir.join("src");
        fs::create_dir_all(&src).unwrap();
        fs::write(
            src.join("draw.ts"),
            "export function Draw() { return <div style={{ width: 10 }} />; }\n",
        )
        .unwrap();
        let raw = "src/draw.ts(1,37): error TS1005: '>' expected.\n";
        let formatted = format_typecheck_diagnostics(&dir, raw);
        let ok = formatted.contains("Complete diagnostics: .tmp/build-diagnostics/");
        let _ = fs::remove_dir_all(&dir);
        assert!(ok, "{formatted}");
    }
}
