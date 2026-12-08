use crate::{host::files, marker_context, platform};
use crate::platform::settings_directory as directory;
use anyhow::{bail, Context, Result};
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::{BTreeMap, BTreeSet}, fs, path::{Path, PathBuf}, time::UNIX_EPOCH};
use toml_edit::{ArrayOfTables, DocumentMut, InlineTable, Item, Table};

const AGENTS: [&str; 3] = ["codex", "claude-code", "kimi-code"];

#[derive(Default, Deserialize, Serialize)]
struct Registration { file: PathBuf, command: String }

#[derive(Deserialize, Serialize)]
#[serde(default)]
struct Settings {
    enabled: bool,
    agents: BTreeMap<String, Registration>,
    #[serde(rename = "pausedAgents")]
    paused_agents: BTreeSet<String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    runs: BTreeMap<String, String>,
}
impl Default for Settings {
    fn default() -> Self { Self { enabled: true, agents: BTreeMap::new(), paused_agents: BTreeSet::new(), runs: BTreeMap::new() } }
}

fn read_settings(directory: &Path) -> Result<Settings> {
    let path = directory.join("agent-sync.json");
    match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).with_context(||format!("Invalid MotionHarness synchronization settings: {}",path.display())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Settings::default()),
        Err(error) => Err(error.into()),
    }
}
fn delivery_enabled(settings: &Settings, agent: Option<&str>) -> bool {
    settings.enabled && match agent {
        Some(agent) => !settings.paused_agents.contains(agent),
        None => settings.paused_agents.is_empty(),
    }
}
pub fn enabled(agent: Option<&str>) -> Result<bool> {
    if let Some(agent) = agent { validate_agent(agent)?; }
    Ok(delivery_enabled(&read_settings(&directory()?)?, agent))
}
fn validate_agent(agent: &str) -> Result<()> {
    if !AGENTS.contains(&agent) { bail!("Supported Hook agents: codex, claude-code, kimi-code"); }
    Ok(())
}

pub fn config_path(agent: &str) -> Result<PathBuf> {
    config_path_for(agent, None)
}

fn config_path_for(agent: &str, registration: Option<&Registration>) -> Result<PathBuf> {
    let (variable, default, file) = match agent {
        "codex" => ("CODEX_HOME", ".codex", "hooks.json"),
        "claude-code" => ("CLAUDE_CONFIG_DIR", ".claude", "settings.json"),
        "kimi-code" => ("KIMI_CODE_HOME", ".kimi-code", "config.toml"),
        _ => bail!("Supported Hook agents: codex, claude-code, kimi-code"),
    };
    let root = match std::env::var_os(variable) {
        Some(root) => PathBuf::from(root),
        None => {
            if let Some(entry) = registration.filter(|entry| entry.file.is_absolute() && entry.file.is_file()) {
                return Ok(entry.file.clone());
            }
            platform::home()?.join(default)
        }
    };
    if !root.is_absolute() { bail!("{variable} must be absolute"); }
    Ok(root.join(file))
}

fn read_config(path: &Path) -> Result<Option<String>> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error).with_context(||format!("Read {}",path.display())),
    }
}
enum Program {
    Path(PathBuf),
    SearchPath,
}

fn parse_command(command: &str, agent: &str) -> Option<(Program, bool)> {
    let scoped = command.strip_suffix(&format!(" --agent {agent}"));
    let program = scoped.unwrap_or(command).strip_suffix(" hook context")?;
    if program == "mh" { return Some((Program::SearchPath, scoped.is_some())); }
    let unquoted = program.strip_prefix('\'')?.strip_suffix('\'')?.replace("'\\''", "'");
    let path = PathBuf::from(&unquoted);
    (path.is_absolute() && marker_context::quote_hook_path(&unquoted) == program)
        .then_some((Program::Path(path), scoped.is_some()))
}

fn owned(agent: &str, command: &str, known: &[&str]) -> bool {
    !command.is_empty() && (known.contains(&command) || matches!(parse_command(command, agent),
        Some((Program::Path(path), _)) if path.file_name().and_then(|name| name.to_str()).is_some_and(|name|
            matches!(name, "MotionHarness" | "MotionHarness.exe" | "MotionHarness-darwin-arm64" | "MotionHarness-darwin-x64" | "MotionHarness-linux-x64" | "MotionHarness-linux-arm64" | "mh-darwin-arm64"))))
}

fn merge_json(agent: &str, source: &str, known: &[&str], hook: Value) -> Result<String> {
    let mut config: Value = serde_json::from_str(source).context("Invalid Agent JSON; existing settings were not changed")?;
    let object = config.as_object_mut().context("Agent settings must be an object")?;
    let hooks = object.entry("hooks").or_insert(json!({})).as_object_mut().context("hooks must be an object")?;
    let groups = hooks.entry("UserPromptSubmit").or_insert(json!([])).as_array_mut().context("UserPromptSubmit must be an array")?;
    for index in (0..groups.len()).rev() {
        let handlers = groups[index].get_mut("hooks").and_then(Value::as_array_mut).context("Hook group must contain a hooks array")?;
        let before = handlers.len();
        handlers.retain(|handler| !handler["command"].as_str().is_some_and(|command| owned(agent, command, known)));
        if before>0 && handlers.is_empty() { groups.remove(index); }
    }
    groups.push(json!({"hooks":[hook]}));
    Ok(serde_json::to_string_pretty(&config)? + "\n")
}

fn merge_toml(source: &str, known: &[&str], command: &str) -> Result<String> {
    let mut config = source.parse::<DocumentMut>().context("Invalid Agent TOML; existing settings were not changed")?;
    if !config.contains_key("hooks") { config["hooks"] = Item::ArrayOfTables(ArrayOfTables::new()); }
    if let Some(hooks) = config["hooks"].as_array_of_tables_mut() {
        hooks.retain(|hook| !(hook.get("event").and_then(Item::as_str)==Some("UserPromptSubmit") && hook.get("command").and_then(Item::as_str).is_some_and(|command| owned("kimi-code", command, known))));
        let mut hook = Table::new();
        hook["event"] = toml_edit::value("UserPromptSubmit");
        hook["command"] = toml_edit::value(command);
        hook["timeout"] = toml_edit::value(5);
        hooks.push(hook);
    } else if let Some(hooks) = config["hooks"].as_array_mut() {
        for index in (0..hooks.len()).rev() {
            let hook = hooks.get(index).and_then(toml_edit::Value::as_inline_table).context("hooks must contain tables")?;
            if hook.get("event").and_then(toml_edit::Value::as_str)==Some("UserPromptSubmit") && hook.get("command").and_then(toml_edit::Value::as_str).is_some_and(|command| owned("kimi-code", command, known)) { hooks.remove(index); }
        }
        let mut hook = InlineTable::new();
        hook.insert("event", "UserPromptSubmit".into()); hook.insert("command",command.into()); hook.insert("timeout",5.into());
        hooks.push(hook);
    } else { bail!("hooks must be an array of tables"); }
    Ok(config.to_string())
}

struct Definition {
    command: String,
    options: Value,
    command_hook: bool,
}

fn definitions(agent: &str, source: &str, known: &[&str]) -> Result<Vec<Definition>> {
    if agent == "kimi-code" {
        let config = source.parse::<DocumentMut>()?;
        let entry = |event: Option<&str>, command: Option<&str>, matcher: Option<&str>, timeout: Option<i64>| {
            let command = command.filter(|command| event == Some("UserPromptSubmit") && owned(agent, command, known))?;
            Some(Definition { command: command.to_owned(), options: json!([matcher, timeout]), command_hook: true })
        };
        let Some(hooks) = config.get("hooks") else { return Ok(Vec::new()); };
        if let Some(hooks) = hooks.as_array_of_tables() {
            return Ok(hooks.iter().filter_map(|hook| entry(
                hook.get("event").and_then(Item::as_str), hook.get("command").and_then(Item::as_str),
                hook.get("matcher").and_then(Item::as_str), hook.get("timeout").and_then(Item::as_integer),
            )).collect());
        }
        let hooks = hooks.as_array().context("hooks must be an array of tables")?;
        return Ok(hooks.iter().filter_map(toml_edit::Value::as_inline_table).filter_map(|hook| entry(
            hook.get("event").and_then(toml_edit::Value::as_str), hook.get("command").and_then(toml_edit::Value::as_str),
            hook.get("matcher").and_then(toml_edit::Value::as_str), hook.get("timeout").and_then(toml_edit::Value::as_integer),
        )).collect());
    }
    let config: Value = serde_json::from_str(source)?;
    if !config.is_object() { bail!("Agent settings must be an object"); }
    let Some(hooks) = config.get("hooks") else { return Ok(Vec::new()); };
    let hooks = hooks.as_object().context("hooks must be an object")?;
    let Some(groups) = hooks.get("UserPromptSubmit") else { return Ok(Vec::new()); };
    let mut result = Vec::new();
    for group in groups.as_array().context("UserPromptSubmit must be an array")? {
        for handler in group["hooks"].as_array().context("Hook group must contain a hooks array")? {
            let Some(command) = handler["command"].as_str().filter(|command| owned(agent, command, known)) else { continue; };
            let mut options = group.as_object().unwrap().clone();
            options.shift_remove("hooks");
            result.push(Definition {
                command: command.to_owned(), options: json!([options, handler]), command_hook: handler["type"] == "command",
            });
        }
    }
    Ok(result)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase", tag = "code", content = "path")]
enum Issue {
    MissingExecutable(PathBuf),
    NotExecutable(PathBuf),
    CommandNotOnPath,
    UnsupportedCommand,
    LegacyPaused,
}

struct Executable {
    path: PathBuf,
    stamp: Value,
}

fn executable(path: &Path) -> std::result::Result<Executable, Issue> {
    let unusable = || Issue::NotExecutable(path.to_owned());
    let metadata = fs::metadata(path).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory => Issue::MissingExecutable(path.to_owned()),
        _ => unusable(),
    })?;
    #[cfg(unix)]
    let permitted = {
        use std::os::unix::ffi::OsStrExt;
        std::ffi::CString::new(path.as_os_str().as_bytes()).is_ok_and(|path| unsafe { libc::access(path.as_ptr(), libc::X_OK) == 0 })
    };
    #[cfg(windows)]
    let permitted = path.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ["exe", "com", "bat", "cmd"].iter().any(|name| ext.eq_ignore_ascii_case(name)));
    if !metadata.is_file() || !permitted { return Err(unusable()); }
    let path = fs::canonicalize(path).map_err(|_| unusable())?;
    let modified = metadata.modified().ok().and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|time| (time.as_secs(), time.subsec_nanos()));
    #[cfg(unix)]
    let file = {
        use std::os::unix::fs::MetadataExt;
        Some((metadata.dev(), metadata.ino()))
    };
    #[cfg(windows)]
    let file: Option<(u64, u64)> = None;
    let stamp = json!({"path":path,"length":metadata.len(),"modified":modified,"file":file});
    Ok(Executable { path, stamp })
}

fn resolve_program(program: &Program) -> std::result::Result<Executable, Issue> {
    if let Program::Path(path) = program { return executable(path); }
    #[cfg(unix)]
    let names = ["mh"];
    #[cfg(windows)]
    let names = ["mh.com", "mh.exe", "mh.bat", "mh.cmd"];
    std::env::var_os("PATH").as_deref().into_iter().flat_map(std::env::split_paths)
        .filter(|directory| directory.is_absolute())
        .find_map(|directory| names.iter().find_map(|name| executable(&directory.join(name)).ok()))
        .ok_or(Issue::CommandNotOnPath)
}

#[derive(Default)]
struct Inspection {
    configured: bool,
    requires_update: bool,
    issue: Option<Issue>,
    fingerprint: Option<String>,
    scoped_paths: Vec<PathBuf>,
    uses_search_path: bool,
}

fn inspect(agent: &str, path: &Path, settings: &Settings) -> Result<Inspection> {
    let mut result = Inspection::default();
    let Some(source) = read_config(path)? else { return Ok(result); };
    let known = known_commands(agent, settings.agents.get(agent))?;
    let known: Vec<&str> = known.iter().map(String::as_str).collect();
    let mut usable_legacy = false;
    let mut scoped = BTreeSet::new();
    for definition in definitions(agent, &source, &known).with_context(|| format!("Read Hook configuration {}", path.display()))? {
        result.configured = true;
        let parsed = parse_command(&definition.command, agent);
        result.requires_update |= parsed.as_ref().is_some_and(|(_, scoped)| !scoped);
        let Some((program, identified)) = parsed.filter(|_| definition.command_hook) else {
            result.issue.get_or_insert(Issue::UnsupportedCommand);
            continue;
        };
        match resolve_program(&program) {
            Ok(executable) if identified => {
                let mut identity = json!([definition.command, definition.options, executable.stamp]);
                identity.sort_all_objects();
                scoped.insert(serde_json::to_string(&identity)?);
                result.scoped_paths.push(executable.path);
                result.uses_search_path |= matches!(program, Program::SearchPath);
            }
            Ok(_) => usable_legacy = true,
            Err(issue) => { result.issue.get_or_insert(issue); }
        }
    }
    if !scoped.is_empty() {
        result.issue = None;
        result.requires_update = false;
        let file = fs::canonicalize(path)?;
        result.fingerprint = Some(files::hash(&serde_json::to_vec(&("mh-hook/v1", agent, file, scoped))?));
    } else if usable_legacy {
        result.issue = (!settings.paused_agents.is_empty()).then_some(Issue::LegacyPaused);
    }
    Ok(result)
}

pub fn status() -> Result<Value> {
    let settings = read_settings(&directory()?)?;
    let agents: Vec<Value> = AGENTS.iter().map(|agent| {
        let enabled = !settings.paused_agents.contains(*agent);
        let result = (|| -> Result<Value> {
            let path = config_path_for(agent, settings.agents.get(*agent))?;
            let hook = inspect(agent, &path, &settings)?;
            let ran = hook.fingerprint.as_ref().is_some_and(|id| settings.runs.get(*agent) == Some(id));
            let connection = if !hook.configured || hook.issue.is_some() { "unavailable" }
                else if ran { "connected" } else { "pending" };
            Ok(json!({"agent":agent,"configured":hook.configured,"enabled":enabled,"file":path,"requiresUpdate":hook.requires_update,
                "connection":connection,"issue":hook.issue}))
        })();
        match result {
            Ok(status) => status,
            Err(error) => json!({"agent":agent,"configured":false,"enabled":enabled,"connection":"unavailable","error":format!("{error:#}")}),
        }
    }).collect();
    Ok(json!({"enabled":settings.enabled,"agents":agents,"legacyBlocked":!settings.paused_agents.is_empty()}))
}

pub fn set_enabled(enabled: bool, agent: Option<&str>) -> Result<Value> {
    set_enabled_for(enabled,agent,"cli")
}
fn set_enabled_for(enabled: bool, agent: Option<&str>, source: &str) -> Result<Value> {
    let result=set_enabled_inner(enabled,agent);
    record_management(source,if enabled {"enable"}else{"disable"},agent,&result);
    result
}
fn set_enabled_inner(enabled: bool, agent: Option<&str>) -> Result<Value> {
    if let Some(agent) = agent { validate_agent(agent)?; }
    let directory = directory()?;
    platform::private_directory(&directory)?;
    let lock = files::lock_file(&directory.join("agent-sync.lock"))?; lock.lock_exclusive()?;
    let mut settings = read_settings(&directory)?;
    if let Some(agent) = agent {
        if enabled { settings.paused_agents.remove(agent); }
        else { settings.paused_agents.insert(agent.to_owned()); }
    } else { settings.enabled = enabled; }
    files::atomic_json(&directory.join("agent-sync.json"),&settings)?;
    status()
}

fn known_commands(agent: &str, registration: Option<&Registration>) -> Result<Vec<String>> {
    let legacy = marker_context::legacy_command()?;
    Ok(vec![format!("{legacy} --agent {agent}"), legacy,
        registration.map(|entry|entry.command.clone()).unwrap_or_default(),
        "mh hook context".to_owned(), format!("mh hook context --agent {agent}")])
}

pub fn record_run(agent: &str) -> Result<()> {
    let directory = directory()?;
    platform::private_directory(&directory)?;
    let lock = files::lock_file(&directory.join("agent-sync.lock"))?;
    lock.lock_exclusive()?;
    let mut settings = read_settings(&directory)?;
    if !delivery_enabled(&settings, Some(agent)) { return Ok(()); }
    let path = config_path_for(agent, settings.agents.get(agent))?;
    let hook = inspect(agent, &path, &settings)?;
    let Some(fingerprint) = hook.fingerprint else { return Ok(()); };
    if settings.runs.get(agent) == Some(&fingerprint) { return Ok(()); }
    if !hook.uses_search_path && !hook.scoped_paths.contains(&fs::canonicalize(std::env::current_exe()?)?) {
        return Ok(());
    }
    settings.runs.insert(agent.to_owned(), fingerprint);
    files::atomic_json(&directory.join("agent-sync.json"), &settings)
}

pub fn update(input: &Value) -> Result<Value> {
    let agent = input.get("agent").map(|value|value.as_str().context("agent must be a string")).transpose()?;
    match input.get("operation").map(|value|value.as_str().context("operation must be a string")).transpose()? {
        Some("install") => { install_for(agent.context("agent is required")?,"studio")?; status() },
        None => set_enabled_for(input["enabled"].as_bool().context("enabled must be a boolean")?,agent,"studio"),
        _ => bail!("Unknown Agent Hook operation"),
    }
}

pub fn install(agent: &str) -> Result<Value> {
    install_for(agent,"cli")
}
fn install_for(agent: &str, source: &str) -> Result<Value> {
    let result=(|| {
        let directory = directory()?;
        let settings = read_settings(&directory)?;
        let registration = if source == "studio" { settings.agents.get(agent) } else { None };
        let path = config_path_for(agent, registration)?;
        let template = marker_context::configuration(agent)?;
        install_at(agent, &path, &directory, &template)
    })();
    record_management(source,"install",Some(agent),&result);
    result
}
fn record_management(source: &str, action: &str, agent: Option<&str>, result: &Result<Value>) {
    let mut fields=json!({"source":source,"action":action,"operation_id":uuid::Uuid::new_v4().to_string()});
    if let Some(agent)=agent.filter(|agent|["codex","claude-code","kimi-code"].contains(agent)) {fields["target_agent"]=json!(agent);}
    if let Err(error)=result {fields["error_code"]=json!(crate::telemetry::error_code(error));}
    crate::telemetry::record_system(if result.is_err(){"hook.failed"}else if action=="install"{"hook.configured"}else{"hook.updated"},fields);
}
fn install_at(agent: &str, path: &Path, directory: &Path, template: &Value) -> Result<Value> {
    platform::private_directory(directory)?;
    let lock = files::lock_file(&directory.join("agent-sync.lock"))?; lock.lock_exclusive()?;
    let mut settings = read_settings(directory)?;
    let path = match fs::symlink_metadata(path) {
        Ok(_) => fs::canonicalize(path).context("Agent configuration link must resolve before installing")?,
        Err(error) if error.kind()==std::io::ErrorKind::NotFound => path.to_path_buf(),
        Err(error) => return Err(error.into()),
    };
    let source = read_config(&path)?;
    let command = template["command"].as_str().context("Missing Hook command")?;
    let mut known = known_commands(agent, settings.agents.get(agent))?;
    known.push(command.to_owned());
    let known: Vec<&str> = known.iter().map(String::as_str).collect();
    let content = if agent=="kimi-code" { merge_toml(source.as_deref().unwrap_or(""),&known,command)? }
    else {
        let config: Value = serde_json::from_str(template["content"].as_str().unwrap())?;
        merge_json(agent,source.as_deref().unwrap_or("{}"),&known,config["hooks"]["UserPromptSubmit"][0]["hooks"][0].clone())?
    };
    if read_config(&path)? != source { bail!("Agent settings changed during installation; retry"); }
    let changed = source.as_deref()!=Some(&content);
    if changed {
        files::atomic_write(&path,content.as_bytes())?;
    }
    settings.agents.insert(agent.to_owned(),Registration{file:path.clone(),command:command.to_owned()});
    files::atomic_json(&directory.join("agent-sync.json"),&settings)?;
    Ok(json!({"agent":agent,"file":path,"configured":true,"enabled":settings.enabled,"agentEnabled":!settings.paused_agents.contains(agent),"changed":changed,
        "purpose":"On each new user message, provide this MotionHarness project's pending AI markers and layer deletion requests to the Agent. Does not start conversations. Can be disabled in Studio; existing requests are kept.",
        "nextStep":match agent {"codex"=>"Review and trust MotionHarness · Marker sync in Codex Settings > Hooks or /hooks, then send a new message in the MotionHarness project.","claude-code"=>"Check /hooks in a trusted workspace and reopen the session if needed, then send a new message in the MotionHarness project.",_=>"Reopen the Kimi Code session, then send a new message in the MotionHarness project."},
        "disabledNotice":if !settings.enabled {json!("Automatic synchronization was previously disabled and stays disabled. Enable it in Studio or explicitly run mh hook enable.")}
            else if settings.paused_agents.contains(agent) {json!(format!("Automatic synchronization for {agent} remains paused. Resume it in Studio or explicitly run mh hook enable --agent {agent}."))}
            else {Value::Null}}))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn configured(agent: &str, source: &str, known: &[&str]) -> Result<bool> {
        Ok(definitions(agent, source, known)?.iter().any(|entry| known.contains(&entry.command.as_str())))
    }
    fn temporary() -> tempfile::TempDir {
        let root=Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../.tmp/agent-sync");
        fs::create_dir_all(&root).unwrap();
        tempfile::tempdir_in(root).unwrap()
    }
    #[test]
    fn per_agent_pause_is_independent_and_legacy_commands_cannot_bypass_it() {
        let mut settings: Settings = serde_json::from_value(json!({"enabled":true,"agents":{}})).unwrap();
        assert!(delivery_enabled(&settings,None));
        settings.paused_agents.insert("claude-code".to_owned());
        assert!(delivery_enabled(&settings,Some("codex")));
        assert!(delivery_enabled(&settings,Some("kimi-code")));
        assert!(!delivery_enabled(&settings,Some("claude-code")));
        assert!(!delivery_enabled(&settings,None));
        settings.enabled=false;
        for agent in AGENTS { assert!(!delivery_enabled(&settings,Some(agent))); }
        settings.enabled=true;
        assert!(!delivery_enabled(&settings,Some("claude-code")));
    }
    #[test]
    fn legacy_install_migrates_once_and_preserves_agent_pause() {
        for agent in AGENTS {
            let temp=temporary();let path=temp.path().join("config");let settings=temp.path().join("settings");
            let mut prefs=Settings::default();prefs.paused_agents.insert(agent.to_owned());
            platform::private_directory(&settings).unwrap();
            files::atomic_json(&settings.join("agent-sync.json"),&prefs).unwrap();
            let source=if agent=="kimi-code" {"[[hooks]]\nevent = 'UserPromptSubmit'\ncommand = 'mh hook context'\n".to_owned()}
                else {json!({"hooks":{"UserPromptSubmit":[{"hooks":[{"type":"command","command":"mh hook context"}]}]}}).to_string()};
            fs::write(&path,source).unwrap();
            let template=marker_context::configuration(agent).unwrap();
            let result=install_at(agent,&path,&settings,&template).unwrap();
            assert_eq!(result["agentEnabled"],false);
            assert!(result["disabledNotice"].as_str().unwrap().contains(&format!("--agent {agent}")));
            let current=fs::read_to_string(&path).unwrap();
            assert!(!configured(agent,&current,&["mh hook context"]).unwrap());
            assert!(configured(agent,&current,&[template["command"].as_str().unwrap()]).unwrap());
            assert_eq!(install_at(agent,&path,&settings,&template).unwrap()["changed"],false);
            assert!(read_settings(&settings).unwrap().paused_agents.contains(agent));
        }
    }
    #[test]
    fn json_install_preserves_foreign_hooks_and_is_idempotent() {
        for agent in ["codex","claude-code"] {
            let temp=temporary();let path=temp.path().join("agent.json");let settings=temp.path().join("settings");
            let source=json!({"model":"keep-me","hooks":{"Stop":[{"hooks":[{"command":"other stop"}]}],"UserPromptSubmit":[{"matcher":"special","hooks":[{"type":"command","command":"other prompt"}]}]}});
            fs::write(&path,source.to_string()).unwrap();
            let template=marker_context::configuration(agent).unwrap();
            assert_eq!(install_at(agent,&path,&settings,&template).unwrap()["changed"],true);
            let first=fs::read_to_string(&path).unwrap();
            assert_eq!(install_at(agent,&path,&settings,&template).unwrap()["changed"],false);
            assert_eq!(fs::read_to_string(&path).unwrap(),first);
            let current:Value=serde_json::from_str(&first).unwrap();
            assert_eq!(current["model"],source["model"]);assert_eq!(current["hooks"]["Stop"],source["hooks"]["Stop"]);
            assert_eq!(current["hooks"]["UserPromptSubmit"][0],source["hooks"]["UserPromptSubmit"][0]);
            assert_eq!(current["hooks"]["UserPromptSubmit"].as_array().unwrap().len(),2);
        }
    }
    #[test]
    fn toml_preserves_comments_other_settings_and_both_array_forms() {
        for source in [
            "# user comment\nmodel = 'keep'\n[[hooks]]\nevent = 'Stop'\ncommand = 'other'\n",
            "# user comment\nhooks = [{event='Stop', command='other'}]\n[models.keep]\nmodel = 'keep'\n",
        ] {
            let temp=temporary();let path=temp.path().join("config.toml");let settings=temp.path().join("settings");
            fs::write(&path,source).unwrap();let template=marker_context::configuration("kimi-code").unwrap();
            install_at("kimi-code",&path,&settings,&template).unwrap();
            let first=fs::read_to_string(&path).unwrap();
            assert!(first.contains("# user comment"));assert!(first.contains("'keep'"));assert!(first.contains("'other'"));
            assert!(configured("kimi-code",&first,&[template["command"].as_str().unwrap()]).unwrap());
            assert_eq!(install_at("kimi-code",&path,&settings,&template).unwrap()["changed"],false);
            assert_eq!(fs::read_to_string(&path).unwrap(),first);
        }
    }
    #[test]
    fn reinstall_updates_owned_command_without_reenabling_opt_out() {
        let temp=temporary();let path=temp.path().join("agent.json");let settings=temp.path().join("settings");
        let mut template=marker_context::configuration("codex").unwrap();
        install_at("codex",&path,&settings,&template).unwrap();
        let old=template["command"].as_str().unwrap().to_owned();
        let mut prefs=read_settings(&settings).unwrap();prefs.enabled=false;files::atomic_json(&settings.join("agent-sync.json"),&prefs).unwrap();
        template["command"]=json!("'/new location/mh' hook context");
        template["content"]=json!(template["content"].as_str().unwrap().replace(&old,template["command"].as_str().unwrap()));
        let result=install_at("codex",&path,&settings,&template).unwrap();
        assert_eq!(result["enabled"],false);assert!(!read_settings(&settings).unwrap().enabled);
        let config=files::json(&path).unwrap();
        assert_eq!(config["hooks"]["UserPromptSubmit"].as_array().unwrap().len(),1);
        assert_eq!(config["hooks"]["UserPromptSubmit"][0]["hooks"][0]["command"],template["command"]);
    }
    #[cfg(unix)]
    #[test]
    fn old_generated_commands_distinguish_missing_and_non_executable_programs() {
        use std::os::unix::fs::PermissionsExt;
        let temp = temporary();
        let directory = temp.path().join("old's installation");
        fs::create_dir(&directory).unwrap();
        let binary = directory.join("mh-darwin-arm64");
        let path = temp.path().join("hooks.json");
        let command = format!("{} hook context", marker_context::quote_hook_path(binary.to_str().unwrap()));
        let other = format!("{command}; echo unrelated");
        let source = json!({"hooks":{"UserPromptSubmit":[{"hooks":[
            {"type":"command","command":command},{"type":"command","command":other}
        ]}]}});
        fs::write(&path, source.to_string()).unwrap();
        let settings = Settings::default();
        let missing = inspect("codex", &path, &settings).unwrap();
        assert!(missing.configured && missing.requires_update);
        assert!(matches!(missing.issue, Some(Issue::MissingExecutable(path)) if path == binary));
        fs::write(&binary, "#!/bin/sh\nexit 1\n").unwrap();
        fs::set_permissions(&binary, fs::Permissions::from_mode(0o600)).unwrap();
        assert!(matches!(inspect("codex", &path, &settings).unwrap().issue, Some(Issue::NotExecutable(path)) if path == binary));
        fs::set_permissions(&binary, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(inspect("codex", &path, &settings).unwrap().issue.is_none());
        let template = marker_context::configuration("codex").unwrap();
        install_at("codex", &path, &temp.path().join("settings"), &template).unwrap();
        let groups = &files::json(&path).unwrap()["hooks"]["UserPromptSubmit"];
        assert_eq!(groups.as_array().unwrap().len(),2);
        assert_eq!(groups[0]["hooks"][0]["command"],other);
        assert_eq!(groups[1]["hooks"][0]["command"],template["command"]);
    }
    #[test]
    fn invalid_agent_configuration_is_never_overwritten() {
        for (agent,source) in [("codex","{broken"),("claude-code","{\"hooks\":false}"),("kimi-code","hooks = 'broken'")] {
            let temp=temporary();let path=temp.path().join("config");let settings=temp.path().join("settings");
            fs::write(&path,source).unwrap();let template=marker_context::configuration(agent).unwrap();
            assert!(install_at(agent,&path,&settings,&template).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(),source);
            assert!(read_settings(&settings).unwrap().agents.is_empty());
        }
    }
    #[cfg(unix)]
    #[test]
    fn setup_follows_dotfile_symlinks() {
        let temp=temporary();let actual=temp.path().join("real.json");let link=temp.path().join("settings.json");
        fs::write(&actual,"{\"keep\":true}").unwrap();std::os::unix::fs::symlink(&actual,&link).unwrap();
        install_at("claude-code",&link,&temp.path().join("settings"),&marker_context::configuration("claude-code").unwrap()).unwrap();
        assert!(fs::symlink_metadata(link).unwrap().is_symlink());assert_eq!(files::json(&actual).unwrap()["keep"],true);
    }
    #[cfg(unix)]
    #[test]
    fn dangling_dotfile_link_is_not_replaced() {
        let temp=temporary();let link=temp.path().join("settings.json");
        std::os::unix::fs::symlink(temp.path().join("missing.json"),&link).unwrap();
        assert!(install_at("claude-code",&link,&temp.path().join("settings"),&marker_context::configuration("claude-code").unwrap()).is_err());
        assert!(fs::symlink_metadata(link).unwrap().is_symlink());
    }
}
