use crate::paths;
use anyhow::{Context, Result, bail, ensure};
use lightningcss::{
    rules::CssRule,
    stylesheet::{ParserOptions, PrinterOptions, StyleSheet},
    values::url::Url,
    visitor::{Visit, VisitTypes, Visitor},
};
use rolldown::plugin::PluginContext;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

#[derive(Debug, Default)]
pub struct Styles {
    pub entries: Vec<String>,
    sheets: HashMap<PathBuf, (String, String)>,
    visiting: HashSet<PathBuf>,
    roots: HashMap<String, PathBuf>,
}

impl Styles {
    pub fn load(&mut self, id: &str, root: &Path, out: &Path, inputs: &Path) -> Result<String> {
        let path = paths::canonicalize(Path::new(id))?;
        let (_, source) = self.compile(&path, root, out, inputs)?;
        self.roots.insert(id.to_owned(), path);
        Ok(source)
    }

    fn compile(
        &mut self,
        path: &Path,
        root: &Path,
        out: &Path,
        inputs: &Path,
    ) -> Result<(String, String)> {
        if let Some(sheet) = self.sheets.get(path) {
            return Ok(sheet.clone());
        }
        let relative = paths::portable_relative(path, root).context("Stylesheet outside project")?;
        ensure!(
            self.visiting.insert(path.to_owned()),
            "Circular CSS import at {}",
            path.display()
        );
        let source = fs::read_to_string(path)?;
        let module = relative.ends_with(".module.css");
        let mut sheet = StyleSheet::parse(
            &source,
            ParserOptions {
                filename: relative,
                css_modules: module.then(Default::default),
                ..Default::default()
            },
        )
        .map_err(|e| anyhow::anyhow!("{e}"))?;
        sheet.visit(&mut Resources {
            styles: self,
            inputs,
            path,
            root,
            out,
        })?;
        let printed = sheet
            .to_css(PrinterOptions::default())
            .map_err(|e| anyhow::anyhow!("{e}"))?;
        ensure!(
            printed.references.is_none_or(|r| r.is_empty()),
            "CSS Modules comptime references are not supported by the native MotionHarness builder"
        );
        let mut names = BTreeMap::new();
        for (key, export) in printed.exports.unwrap_or_default() {
            ensure!(
                export.composes.is_empty(),
                "CSS Modules composes is not supported by the native MotionHarness builder"
            );
            names.insert(key, export.name);
        }
        let js = if module {
            format!("export default {};", serde_json::to_string(&names)?)
        } else {
            "export {};".into()
        };
        let file = format!("{:x}.css", Sha256::digest(printed.code.as_bytes()));
        fs::write(inputs.join(&file), printed.code)?;
        self.visiting.remove(path);
        self.sheets
            .insert(path.to_owned(), (file.clone(), js.clone()));
        Ok((file, js))
    }

    pub fn order(
        &mut self,
        entry: &str,
        ctx: &PluginContext,
        inputs: &Path,
        out: &Path,
    ) -> Result<()> {
        let mut seen = HashSet::new();
        let mut stack = vec![entry.to_owned()];
        let mut entries = Vec::new();
        while let Some(id) = stack.pop() {
            if !seen.insert(id.clone()) {
                continue;
            }
            if let Some(path) = self.roots.get(&id) {
                entries.push(format!("@import \"{}\";", self.sheets[path].0));
            } else if let Some(info) = ctx.get_module_info(&id) {
                stack.extend(
                    info.imported_ids
                        .iter()
                        .rev()
                        .map(|child| child.as_str().to_owned()),
                );
            }
        }
        ensure!(
            entries.len() == self.roots.len(),
            "Lazy, worker, or unreachable CSS imports are not supported by the native MotionHarness builder"
        );
        if !entries.is_empty() {
            let index = inputs.join("scene.css");
            fs::write(&index, entries.join("\n"))?;
            let provider = lightningcss::bundler::FileProvider::new();
            let mut bundle =
                lightningcss::bundler::Bundler::new(&provider, None, ParserOptions::default());
            let merged = bundle.bundle(&index).map_err(|e| anyhow::anyhow!("{e}"))?;
            let css = merged
                .to_css(PrinterOptions::default())
                .map_err(|e| anyhow::anyhow!("{e}"))?;
            fs::write(out.join("scene.css"), css.code)?;
            self.entries = vec!["styles/scene.css".into()];
        }
        Ok(())
    }
}

struct Resources<'a> {
    styles: &'a mut Styles,
    inputs: &'a Path,
    path: &'a Path,
    root: &'a Path,
    out: &'a Path,
}

impl Resources<'_> {
    fn local(&self, url: &str) -> Result<PathBuf> {
        ensure!(
            !url.is_empty() && !url.starts_with('/') && !url.contains([':', '?', '#', '\\']),
            "Expected a local relative CSS URL: {url}"
        );
        let decoded = percent_encoding::percent_decode_str(url).decode_utf8()?;
        let path = paths::canonicalize(&self.path.with_file_name(decoded.as_ref()))
            .with_context(|| format!("Resolving CSS URL {url} in {}", self.path.display()))?;
        ensure!(
            paths::is_within(&path, self.root) && path.is_file(),
            "CSS resource outside project: {url}"
        );
        Ok(path)
    }
}

impl<'i> Visitor<'i> for Resources<'_> {
    type Error = anyhow::Error;

    fn visit_types(&self) -> VisitTypes {
        VisitTypes::RULES | VisitTypes::URLS
    }

    fn visit_rule(&mut self, rule: &mut CssRule<'i>) -> Result<()> {
        if let CssRule::Import(import) = rule {
            let source = self.local(&import.url)?;
            ensure!(
                !source.to_string_lossy().ends_with(".module.css"),
                "Import CSS Modules from JavaScript"
            );
            import.url = self
                .styles
                .compile(&source, self.root, self.out, self.inputs)?
                .0
                .into();
            return Ok(());
        }
        rule.visit_children(self)
    }

    fn visit_url(&mut self, url: &mut Url<'i>) -> Result<()> {
        if url.url.starts_with('#') || url.url.starts_with("data:") {
            return Ok(());
        }
        let (file, suffix) = url
            .url
            .split_at(url.url.find(['?', '#']).unwrap_or(url.url.len()));
        let path = self.local(file)?;
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .context("Missing CSS asset extension")?;
        if !ext.chars().all(|c| c.is_ascii_alphanumeric()) {
            bail!("Unsupported CSS asset extension");
        }
        let bytes = fs::read(path.as_path())?;
        let output = format!("{:x}.{ext}", Sha256::digest(&bytes));
        fs::write(self.out.join(&output), bytes)?;
        url.url = format!("{output}{suffix}").into();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn css_module_class_hash_uses_portable_relative_filename() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = paths::canonicalize(dir.path())?;
        let out = root.join("out");
        let inputs = root.join("inputs");
        let sheet_path = root.join("src/styles/title.module.css");
        fs::create_dir_all(sheet_path.parent().unwrap())?;
        fs::create_dir_all(&out)?;
        fs::create_dir_all(&inputs)?;
        fs::write(&sheet_path, ".title { color: red; }\n")?;

        let mut styles = Styles::default();
        let js = styles.load(sheet_path.to_str().unwrap(), &root, &out, &inputs)?;
        let expected_sheet = StyleSheet::parse(
            ".title { color: red; }\n",
            ParserOptions {
                filename: "src/styles/title.module.css".into(),
                css_modules: Some(Default::default()),
                ..Default::default()
            },
        )
        .unwrap();
        let expected = expected_sheet.to_css(PrinterOptions::default()).unwrap();
        let expected_name = &expected.exports.unwrap()["title"].name;
        assert!(js.contains(expected_name), "got {js}, expected {expected_name}");
        Ok(())
    }
}
