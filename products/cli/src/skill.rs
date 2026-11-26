use anyhow::{bail, Context, Result};
use clap::{builder::{EnumValueParser, PossibleValue, TypedValueParser}, ValueEnum};
use serde_json::{json, Value};
use std::{fs::File, io::Read, path::Path, time::{Duration, Instant}};

#[derive(Clone, Copy, Debug, PartialEq, Eq, ValueEnum)]
pub enum Reference {
    Pro,
    #[value(hide = true)]
    Authoring,
    #[value(hide = true)]
    Editing,
    Materials,
    Audio,
    Rendering,
    #[value(hide = true)]
    Davinci,
    #[value(hide = true)]
    TimeRemapping,
    #[value(hide = true)]
    Conversion,
    #[cfg_attr(not(feature = "auth"), value(hide = true))]
    Hub,
}

impl Reference {
    fn name(self) -> &'static str {
        match self { Self::Pro => "pro", Self::Authoring => "authoring", Self::Editing => "editing", Self::Materials => "materials", Self::Audio => "audio", Self::Rendering => "rendering", Self::Davinci => "davinci", Self::TimeRemapping => "time-remapping", Self::Conversion => "conversion", Self::Hub => "hub" }
    }
    fn file(self) -> &'static str {
        match self { Self::Pro => "guide.md", Self::Authoring => "references/authoring.md", Self::Editing => "references/editing.md", Self::Materials => "references/materials.md", Self::Audio => "references/audio.md", Self::Rendering => "references/rendering.md", Self::Davinci => "references/davinci.md", Self::TimeRemapping => "references/time-remapping.md", Self::Conversion => "conversion.md", Self::Hub => "hub.md" }
    }
}

#[derive(Clone)]
pub struct ReferenceParser;

impl TypedValueParser for ReferenceParser {
    type Value = Reference;

    fn parse_ref(&self, cmd: &clap::Command, arg: Option<&clap::Arg>, value: &std::ffi::OsStr) -> Result<Reference, clap::Error> {
        // Retired names and file paths give migration hints, never document aliases.
        if let Some(input) = value.to_str() {
            let stem = ["standard/", "pro/references/", "pro/", "references/"]
                .iter().find_map(|prefix| input.strip_prefix(*prefix)).unwrap_or(input);
            let stem = stem.strip_suffix(".md").unwrap_or(stem);
            let canonical = match stem {
                "authoring-contract" => "authoring",
                "agent-transactions" | "transactions" => "editing",
                "audio-time" => "audio",
                _ => stem,
            };
            if let Ok(reference) = Reference::from_str(canonical, false) {
                if input != reference.name() {
                    return Err(clap::Error::raw(clap::error::ErrorKind::InvalidValue,
                        format!("Reference {input:?} is not supported. Use mh skill --reference {}.", reference.name()))
                        .with_cmd(cmd));
                }
            }
        }
        EnumValueParser::<Reference>::new().parse_ref(cmd, arg, value)
    }

    fn possible_values(&self) -> Option<Box<dyn Iterator<Item = PossibleValue> + '_>> {
        Some(Box::new(Reference::value_variants().iter().filter_map(ValueEnum::to_possible_value)))
    }
}

fn read_file(root: &Path, relative: &str) -> Result<String> {
    let mut content = String::new();
    File::open(root.join(relative))
        .context("The installed CLI is missing its bundled authoring guide")?
        .take(128 * 1024 + 1)
        .read_to_string(&mut content)?;
    if content.len() > 128 * 1024 { bail!("Bundled authoring guide exceeds its size limit"); }
    Ok(content)
}

fn headings(content: &str) -> Vec<(usize, usize, String)> {
    let mut fenced = false;
    content.lines().enumerate().filter_map(|(line, text)| {
        if text.starts_with("```") { fenced = !fenced; return None; }
        if fenced { return None; }
        let level = text.chars().take_while(|ch| *ch == '#').count();
        (level > 0 && text.as_bytes().get(level) == Some(&b' '))
            .then(|| (line, level, text[level + 1..].trim().to_owned()))
    }).collect()
}

fn section(content: &str, query: &str) -> Result<String> {
    let normalize = |text: &str| text.to_lowercase().split(|ch: char| !ch.is_alphanumeric()).filter(|part| !part.is_empty()).collect::<Vec<_>>().join("-");
    let entries = headings(content);
    let matches: Vec<_> = entries.iter().filter(|(_, _, title)| normalize(title) == normalize(query)).collect();
    if matches.len() != 1 {
        bail!("Section {query:?} is unknown or ambiguous. Available sections: {}. Use mh skill --list to see the commands.", entries.iter().map(|(_, _, title)| title.as_str()).collect::<Vec<_>>().join(", "));
    }
    let (start, level, _) = matches[0];
    let end = entries.iter().find(|(line, depth, _)| line > start && depth <= level).map(|(line, _, _)| *line).unwrap_or(content.lines().count());
    Ok(content.lines().skip(*start).take(end - start).collect::<Vec<_>>().join("\n") + "\n")
}

/// Builds without the account module cannot access hub/style guides or cloud
/// projects, so the guide omits those hints and the cloud review section.
fn without_hub(guide: &str) -> String {
    let mut cloud = false;
    guide.lines().filter(|line| {
        if line.starts_with("## ") { cloud = *line == "## Cloud review comments"; }
        !cloud && !line.contains("--reference hub") && !line.contains("mh-style")
    }).map(|line| format!("{line}\n")).collect()
}

pub fn text(value: &Value) -> Option<String> {
    if !matches!(value.get("name")?.as_str()?, "mh-author" | "mh-style") { return None; }
    let content = value.get("content")?.as_str()?;
    let source = Path::new(value.get("root")?.as_str()?).join(value.get("file")?.as_str()?);
    Some(format!("Source: {}\nRelative links resolve from this file's directory.\n\n{content}", source.display()))
}

pub fn read(project: &Path, name: Option<&str>, reference: Option<Reference>, selected_section: Option<&str>, list: bool, deadline: Instant) -> Result<Value> {
    crate::check_cancel(deadline)?;
    let bridge = crate::bridge_path(deadline)?;
    let skills_root = bridge
        .parent()
        .and_then(|path| path.parent())
        .context("Cannot locate the installed authoring guide")?
        .join("skills");
    let skill_name = name.unwrap_or("mh-author");
    if skill_name == "mh-style" {
        if !cfg!(feature = "auth") {
            bail!("Template style selection is not available in this build.");
        }
        if reference.is_some() {
            bail!("mh-style has no sub-references. Read mh skill --name mh-style or pass --section / --list.");
        }
        let root = skills_root.join("mh-style");
        let guide = read_file(&root, "SKILL.md")?;
        let mut index = Vec::new();
        let content = if list {
            let sections: Vec<_> = headings(&guide).into_iter().map(|(_, _, title)| title).collect();
            let mut out = String::from("# MotionHarness style guide index\n\nRead the guide: mh skill --name mh-style\n\n");
            for title in &sections {
                out.push_str(&format!("  mh skill --name mh-style --section {:?}\n", title));
            }
            index.push(json!({"name":"mh-style","file":"SKILL.md","sections":sections}));
            out
        } else if let Some(query) = selected_section {
            section(&guide, query)?
        } else {
            guide
        };
        crate::check_cancel(deadline)?;
        return Ok(json!({
            "ok": true, "name": "mh-style", "diagnostic": Value::Null, "projectType": Value::Null,
            "root": root, "file": if list { Value::Null } else { json!("SKILL.md") },
            "content": content, "references": [], "section": selected_section, "index": index
        }));
    }
    if skill_name != "mh-author" {
        bail!("Unknown skill {skill_name:?}. Available skills: mh-author{}.", if cfg!(feature = "auth") { ", mh-style" } else { "" });
    }
    let root = skills_root.join("mh-author");
    let (kind, diagnostic) = crate::host::capabilities::discovery_project_type(project);
    let pro = kind == "pro";
    let topics = [Reference::Materials, Reference::Audio, Reference::Rendering];
    let references = topics.iter().map(|reference| reference.name()).collect::<Vec<_>>();
    let relative = match reference {
        Some(Reference::Pro) => "pro/guide.md".to_owned(),
        Some(Reference::Conversion) => "pro/conversion.md".to_owned(),
        // Publishing is the same for both project types.
        Some(Reference::Hub) if cfg!(feature = "auth") => "hub.md".to_owned(),
        Some(Reference::Hub) => bail!("Template community publishing is not available in this build."),
        Some(reference) if pro => format!("pro/{}", reference.file()),
        Some(reference) if topics.contains(&reference) => format!("standard/{}.md", reference.name()),
        Some(Reference::Authoring) if !pro => "SKILL.md".to_owned(),
        Some(_) => bail!("This reference requires Pro. Standard edits its scene source directly. Read mh skill --reference pro to explore Pro without changing this project."),
        None => "SKILL.md".to_owned(),
    };
    let pro_notice = concat!(
        "This is a Pro project. Keep its project type and saved editable work.\n",
        "For saved-work edits: mh skill --reference pro --section \"Common edits\"\n",
        "For source changes: mh skill --reference pro --section \"Authoring rules\"\n",
        "Shared open, preview, render, checkpoint, pack and unpack commands remain the same.\n",
    );
    let mut content = if list {
        String::new()
    } else {
        let mut guide = read_file(&root, &relative)?;
        if !cfg!(feature = "auth") { guide = without_hub(&guide); }
        if pro && reference.is_none() {
            format!("{pro_notice}\n{}", section(&guide, "First handoff")?)
        } else {
            guide
        }
    };
    let mut index = Vec::new();
    if list {
        content = "# MotionHarness guide index\n\nRead the main guide: mh skill\nExplore Pro explicitly: mh skill --reference pro\n\n".into();
        if pro { content.push_str(pro_notice); content.push('\n'); }
        for reference in topics.iter().filter(|_| !pro) {
            let file = if pro {format!("pro/{}",reference.file())}else{format!("standard/{}.md",reference.name())};
            let sections: Vec<_> = headings(&read_file(&root, &file)?).into_iter().map(|(_, _, title)| title).collect();
            content.push_str(&format!("{} — {}\n  mh skill --reference {}\n", reference.name(), file, reference.name()));
            for title in &sections { content.push_str(&format!("  mh skill --reference {} --section {:?}\n", reference.name(), title)); }
            content.push('\n');
            index.push(json!({"name":reference.name(),"file":file,"sections":sections}));
        }
        let hub = Reference::Hub;
        if cfg!(feature = "auth") {
            let sections: Vec<_> = headings(&read_file(&root, hub.file())?).into_iter().map(|(_, _, title)| title).collect();
            content.push_str(&format!("{} — {}\n  mh skill --reference {}\n", hub.name(), hub.file(), hub.name()));
            for title in &sections { content.push_str(&format!("  mh skill --reference {} --section {:?}\n", hub.name(), title)); }
            index.push(json!({"name":hub.name(),"file":hub.file(),"sections":sections}));
        }
    } else if let Some(query) = selected_section {
        content = section(&content, query)?;
    }
    if let Some(diagnostic) = &diagnostic { content = format!("{diagnostic}\n\n{content}"); }
    crate::check_cancel(deadline)?;
    Ok(
        json!({"ok":true,"name":"mh-author","diagnostic":diagnostic,"projectType":kind,"root":root,"file":if list || pro && reference.is_none() { Value::Null } else { json!(relative) },"content":content,
        "references":references,"section":selected_section,"index":index}),
    )
}

pub fn symbol(project: &Path, symbol: &str, deadline: Instant) -> Result<Value> {
    if crate::host::capabilities::project_type(project)? != "pro" {
        bail!("SDK symbols apply to Pro projects. Standard uses ordinary browser APIs and needs no SDK. To explore Pro, read mh skill --reference pro; to query an existing Pro project, pass --project <directory> (current directory: {}).", project.display());
    }
    let resources = crate::runtime_resources::locate(deadline)?;
    let project = std::fs::canonicalize(project)?;
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    let output = runtime.block_on(crate::host::process::run("node", &[
        resources.root.join("node/sdk-reference.mjs").to_string_lossy().into_owned(),
        project.to_string_lossy().into_owned(), symbol.to_owned(),
    ], &resources.root, None, &tokio_util::sync::CancellationToken::new(), Duration::from_secs(30)))?;
    crate::check_cancel(deadline)?;
    Ok(serde_json::from_slice(&output)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn react_contract_section_stops_before_other_authoring_topics() {
        let guide = include_str!("../skills/mh-author/pro/references/authoring.md");
        let text = section(guide, "React and component contracts").unwrap();
        assert!(text.contains("defineComponent"));
        assert!(text.contains("Keep declaration IDs stable"));
        assert!(!text.contains("Three.js"));
        assert!(!text.contains("## Layer hierarchy"));
    }
    #[test]
    fn hub_guide_sections_resolve() {
        let guide = include_str!("../skills/mh-author/hub.md");
        for title in ["Before submitting", "Prepare the original project and submit a verified package", "Errors", "Other commands"] {
            assert!(section(guide, title).unwrap().starts_with(&format!("## {title}\n")));
        }
    }
    #[test]
    fn style_guide_sections_resolve() {
        let guide = include_str!("../skills/mh-style/SKILL.md");
        for title in [
            "When to use and when to skip",
            "1. Browse and shortlist (cover 3-to-1)",
            "2. Capture style frames from the online runtime",
            "3. Optional deep inspection (complex motion or text-only fallback)",
        ] {
            assert!(section(guide, title).unwrap().starts_with(&format!("## {title}\n")));
        }
    }
    #[test]
    fn builds_without_accounts_omit_hub_and_cloud_guidance() {
        let guide = include_str!("../skills/mh-author/SKILL.md");
        assert!(section(guide, "Cloud review comments").unwrap().contains("mh cloud pull"));
        let trimmed = without_hub(guide);
        assert!(!trimmed.contains("mh cloud") && !trimmed.contains("--reference hub"));
        assert!(trimmed.contains("## Studio and files\n") && trimmed.contains("## Delivery\n"));
    }
    #[test]
    fn finds_sections_without_matching_headings_in_code_examples() {
        let text = "# Guide\n## First\na\n```sh\n## Second\n```\n### Details\nb\n## Second\nc\n";
        assert_eq!(section(text, "first").unwrap(), "## First\na\n```sh\n## Second\n```\n### Details\nb\n");
        assert_eq!(section(text, "Second").unwrap(), "## Second\nc\n");
        assert!(section(text, "missing").unwrap_err().to_string().contains("Available sections"));
    }
}
