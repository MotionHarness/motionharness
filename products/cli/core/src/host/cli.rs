use super::{daemon, files, workspace};
use anyhow::{bail, Context, Result};
use base64::Engine;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::{
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

fn output(value: &Value) -> Result<()> {
    crate::cli::output(value)
}

pub fn dispatch(raw: &[OsString]) -> Result<bool> {
    let args = raw
        .iter()
        .skip(1)
        .map(|arg| arg.to_str().map(str::to_owned).context("Invalid argument"))
        .collect::<Result<Vec<_>>>()?;
    let Some(command) = args.first().map(String::as_str) else {
        return Ok(false);
    };
    match command {
        "daemon" => daemon::command(&args[1..])?,
        "open" => {
            let root = fs::canonicalize(argument(&args, 1)?)?;
            require_project(&root, "Choose the directory that contains mh.json, or create a project with mh new <directory>.")?;
            let local_only = args.iter().any(|arg|arg=="--local-only");
            let mut session = open_project(&root, args.iter().any(|arg|arg=="--browser"), true, true, Some(!local_only))
                .map_err(|error| studio_open_error(error, &root, local_only))?;
            if let Some(object) = session.as_object_mut() {
                object.remove("announceStudio");
                object.remove("created");
            }
            if !session["urls"].is_array() { bail!("This daemon does not support Studio network mode; stop it with `mh daemon stop` and retry"); }
            session["event"] = json!("project-opened");
            crate::telemetry::record_cli_event("project.opened", "open", None);
            output(&session)?;
        }
        "status" | "close" => {
            let root = fs::canonicalize(argument(&args, 1)?)?;
            let (descriptor, session) = find_session(&root)?;
            if command == "status" {
                output(&session.map(|mut value| { value["running"]=json!(true); value }).unwrap_or(json!({"running":false,"directory":root})))?;
            } else if let Some(session) = session {
                output(&daemon::request(descriptor.as_ref().unwrap(), "POST", "/daemon/sessions/close", Some(json!({"sessionId":session["sessionId"]})))?)?;
            } else { output(&json!({"closed":true,"directory":root}))?; }
        }
        "new" => {
            let directory = absolute(argument(&args, 1)?)?;
            let runtime = crate::runtime_resources::locate(Instant::now() + Duration::from_secs(120))?;
            let sdk = args.iter().position(|arg|arg=="--sdk").map(|index| argument(&args,index+1)).transpose()?;
            let project_type = args.iter().position(|arg|arg=="--type").map(|index| argument(&args,index+1)).transpose()?.unwrap_or("standard");
            match project_type {
                "standard" => { if sdk.is_some() { bail!("--sdk is a Pro option; use --type pro"); } workspace::initialize_standard(&directory)?; }
                "pro" => workspace::initialize(&directory, &runtime.root, sdk)?,
                _ => bail!("Project type must be standard or pro"),
            }
            if project_type == "pro" && !args.iter().any(|arg|arg=="--no-install") {
                tokio::runtime::Builder::new_current_thread().enable_all().build()?.block_on(async {
                    let cancel = tokio_util::sync::CancellationToken::new();
                    workspace::require_pnpm(&directory, &cancel).await?;
                    workspace::run_pnpm(
                        &["install", "--ignore-workspace", "--ignore-scripts"].map(str::to_owned),
                        &directory, &cancel, Duration::from_secs(120),
                    ).await
                })
                    .with_context(||format!("Project retained at {}; after fixing the dependency error, run pnpm install --ignore-workspace --ignore-scripts there",directory.display()))?;
            }
            let config = "mh.json";
            let created_config = files::json(&directory.join(config))?;
            let entry = created_config["entry"].as_str().context("Created project config is missing an entry path")?;
            #[cfg(unix)]
            let _ = fs::create_dir_all(directory.join(".mh"));
            crate::telemetry::record_cli_event("project.created", "new", None);
            output(&json!({"event":"created","directory":directory,"config":config,"entry":entry,"projectType":project_type,"dependencies":{"prepared":!args.iter().any(|arg|arg=="--no-install")}}))?;
        }
        "pack" => {
            if args.len() != 3 {
                bail!("Usage: mh pack <output.vmg> [--project <directory>]");
            }
            let root = fs::canonicalize(&args[1])?;
            let destination = absolute(&args[2])?;
            let result = match files::ProjectWriter::acquire(&root) {
                Ok(_writer) => {
                    let result = super::archive::save(&root, &destination)?;
                    crate::telemetry::record_cli_event("project.packed", "pack", None);
                    result
                },
                Err(error) if error.to_string().contains("already managed") => {
                    let session = files::json(&root.join(".mh/session.json"))?;
                    project_request(
                        &session,
                        "project/pack",
                        Some(json!({"output":destination})),
                    )?
                }
                Err(error) => return Err(error),
            };
            output(&result)?;
        }
        "unpack" => {
            if args.len() != 3 {
                bail!("Usage: mh unpack <input.vmg> <new-directory>");
            }
            let input = absolute(&args[1])?;
            let directory = absolute(&args[2])?;
            let mut result = super::archive::open(&input, &directory)?;
            let _writer = files::ProjectWriter::acquire(&directory)?;
            let snapshot = workspace::Snapshot::read(&directory)?;
            let prepared = workspace::verify_dependencies(&directory, &snapshot).is_err();
            tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .build()?
                .block_on(workspace::prepare_dependencies(
                    &directory,
                    &snapshot,
                    &tokio_util::sync::CancellationToken::new(),
                ))
                .with_context(|| {
                    format!("Project materials preserved at {}", directory.display())
                })?;
            result["dependencies"] = json!({"prepared":prepared});
            crate::telemetry::record_cli_event("project.opened", "unpack", None);
            output(&result)?;
        }
        "capabilities" | "describe" => {
            let root = absolute(argument(&args, 1)?)?;
            let path = root.join(".mh/session.json");
            let action = if command == "describe" {
                Some(argument(&args, 2)?)
            } else {
                None
            };
            let target: Value = args.get(3).map(|value| serde_json::from_str(value)).transpose()?.unwrap_or(json!({}));
            if let Some(group) = action.and_then(|action| crate::cli::describe_group(target["cliCommand"].as_str().unwrap_or(action))) {
                if super::domain::object(&target)?.keys().any(|key| key != "cliCommand") {
                    bail!("This command lists subcommands; select one below before supplying target options: {}", group["help"]);
                }
                let (kind, diagnostic) = super::capabilities::discovery_project_type(&root);
                let mut group = group;
                group["projectType"] = json!(kind);
                if let Some(diagnostic) = diagnostic { group["diagnostic"] = json!(diagnostic); }
                output(&group)?;
                return Ok(true);
            }
            let mut query = url::form_urlencoded::Serializer::new(String::new());
            if let Some(action) = action {
                query.append_pair("action", action);
            }
            for (key, value) in super::domain::object(&target)? {
                if key == "cliCommand" { continue; }
                query.append_pair(key, value.as_str().unwrap());
            }
            let route = format!("{command}?{}", query.finish());
            let result = match fs::read(&path) {
                Ok(bytes) => {
                    let session: Value = serde_json::from_slice(&bytes)?;
                    match project_request(&session, &route, None) {
                        Ok(result) => Some(result),
                        Err(error)
                            if error.downcast_ref::<ureq::Error>().is_some_and(|error| {
                                matches!(error, ureq::Error::Transport(_))
                            }) =>
                        {
                            None
                        }
                        Err(error) => return Err(error),
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
                Err(error) => return Err(error.into()),
            };
            let standard = result.as_ref().and_then(|value| value["projectType"].as_str())
                .map(|kind| Ok(kind == "standard")).unwrap_or_else(|| super::capabilities::project_type(&root).map(|kind| kind == "standard"))?;
            let result = match result {
                Some(result) => result,
                None => match action {
                    Some(action) => super::capabilities::describe(action, None, &target)?,
                    None => super::capabilities::catalog(None)?,
                },
            };
            output(&super::capabilities::cli_view(result, standard, target["cliCommand"].as_str()))?;
        }
        "inspect" | "edit" | "rename" | "settings" | "batch" | "timing" | "keyframe" | "list"
        | "undo" | "redo" | "studio" | "render-plan" | "time-stretch" | "time-remap" | "time-retime" | "audio" | "audio-config" | "audio-context" | "markers" | "camera" | "geometry" | "effects" | "instances/delete"
        | "reset" | "sequence" | "table" | "stagger" | "action" | "control" | "bake"
        | "migrate" | "keyframes" | "render" | "render-status" | "render-cancel" | "preview"
        | "assets" | "asset" | "checkpoint" | "reload" => {
            project_command(command, &args[1..])?
        }
        _ => return Ok(false),
    }
    Ok(true)
}

fn argument(args: &[String], index: usize) -> Result<&str> {
    args.get(index)
        .map(String::as_str)
        .with_context(|| format!("Missing argument {}", index + 1))
}
fn numeric(value: &str) -> Result<f64> {
    let number = value.parse::<f64>()?;
    if !number.is_finite() {
        bail!("Expected a finite number");
    }
    Ok(number)
}
fn studio_open_error(error: anyhow::Error, directory: &Path, local_only: bool) -> anyhow::Error {
    if !error.is::<daemon::LocalNetworkDenied>() {
        return error;
    }
    super::errors::StudioOpenFailure::StudioLocalNetworkDenied {
        error: format!("Could not open Studio: {error:#}"),
        retry: super::command_hints::studio_open_retry(directory, local_only),
        retry_shell: cfg!(windows).then(|| "powershell".to_owned()),
    }.into()
}

fn require_project(root: &Path, retry: &str) -> Result<()> {
    let markers = ["mh.json", "vmg.json", ".mh/recovery.json", ".mh/preview.json"];
    if markers.iter().any(|name| root.join(name).is_file()) { return Ok(()); }
    bail!("No MotionHarness project in {}: mh.json was not found. {retry}", root.display())
}

fn find_session(root: &Path) -> Result<(Option<daemon::Descriptor>, Option<Value>)> {
    let descriptor = daemon::discover()?;
    let sessions = match &descriptor {
        Some(descriptor) => daemon::request(descriptor, "GET", "/daemon/sessions", None)?,
        None => json!({"sessions":[]}),
    };
    let session = sessions["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|session| session["directory"] == json!(root))
        .cloned();
    Ok((descriptor, session))
}

fn open_project(root: &Path, browser: bool, allow_auto_browser: bool, announce: bool, network: Option<bool>) -> Result<Value> {
    let descriptor = daemon::ensure()?;
    let auto_browser = allow_auto_browser && std::env::var_os("MH_NO_BROWSER").as_deref() != Some(std::ffi::OsStr::new("1"));
    let session = daemon::request(&descriptor, "POST", "/daemon/sessions/open",
        Some(json!({"directory":root,"browser":browser,"autoBrowser":auto_browser,"announce":announce,"network":network})))?;
    if session["browser"]["status"] == "failed" {
        eprintln!("MotionHarness: {}", session["browser"]["error"].as_str().unwrap_or("Could not open Studio"));
    }
    Ok(session)
}
#[cfg(feature = "auth")]
pub(crate) fn background_session(root: &Path) -> Result<Value> {
    require_project(root, "Run the command in the project directory, or add --project <directory>.")?;
    open_project(root, false, false, false, None)
}
pub fn project_request(session: &Value, route: &str, body: Option<Value>) -> Result<Value> {
    let preview_count = if route == "preview/capture" { body.as_ref().and_then(|body| body["times"].as_array()).map_or(0, Vec::len).min(32) } else { 0 };
    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(180 + preview_count as u64 * 45));
    let request = project_http(agent, session, route, body.is_some())?;
    let response = match body {
        Some(body) => request.set("Content-Type", "application/json").send_string(&serde_json::to_string(&body)?),
        None => request.call(),
    };
    project_response(session, response)
}

fn project_http(agent: ureq::AgentBuilder, session: &Value, route: &str, post: bool) -> Result<ureq::Request> {
    let address = session["url"].as_str().context("Invalid project session")?;
    let url = url::Url::parse(address)?;
    if url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || url.port().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        bail!("Invalid local project address");
    }
    let api = session["api"]
        .as_str()
        .filter(|path| path.starts_with('/'))
        .context("Invalid session API")?;
    Ok(agent
        .redirects(0)
        .build()
        .request(
            if post { "POST" } else { "GET" },
            &format!("{address}{api}/{route}"),
        ).set("X-MH-Source", "cli").set("X-MH-Operation", &crate::telemetry::operation_id().to_string()))
}

fn project_response(session: &Value, response: std::result::Result<ureq::Response, ureq::Error>) -> Result<Value> {
    let (ok, response) = match response {
        Ok(response) => (true, response),
        Err(ureq::Error::Status(_, response)) => (false, response),
        Err(error) => return Err(error.into()),
    };
    let mut body = String::new();
    response.into_reader().read_to_string(&mut body)?;
    let result: Value = serde_json::from_str(&body)?;
    if !ok {
        if let Some(code) = result["errorCode"].as_str().filter(|code| code.starts_with("preview_")) {
            return Err(super::preview::error(code, result["error"].as_str().unwrap_or("Project request failed")));
        }
        bail!(
            "{}",
            result["error"].as_str().unwrap_or("Project request failed")
        );
    }
    if let (Some(root), Some(document), Some(agent_decides)) = (
        session["directory"].as_str(),
        result.get("document").filter(|value| value.is_object()),
        result["uiPreferences"]["markerAgentDecides"].as_bool(),
    ) {
        if let Ok(snapshot) = crate::marker_context::snapshot_with_policy(Path::new(root), document, agent_decides) {
            crate::cli::set_marker_reminder(&snapshot);
        }
    }
    Ok(result)
}
fn checkpoint_label(args: &[String]) -> Result<String> {
    if args.is_empty() { bail!("Checkpoint label required"); }
    let label = args.join(" ");
    if label.trim().is_empty() || label.encode_utf16().count() > 200 {
        bail!("Checkpoint needs a label of at most 200 characters");
    }
    Ok(label)
}
fn project_command(command: &str, args: &[String]) -> Result<()> {
    let root = absolute(argument(args, 0)?)?;
    let checkpoint_label = if command == "checkpoint" && args.get(1).is_some_and(|operation| operation == "create") {
        Some(checkpoint_label(&args[2..])?)
    } else { None };
    if command == "preview" {
        let options: Value = serde_json::from_str(argument(args, 1)?)?;
        if options.get("file").is_some() {
            return output(&super::preview::video::run(&options, &root)?);
        }
    }
    let polling = matches!(command, "render-status" | "render-cancel") || (command == "studio" && args.get(1).is_some_and(|arg|arg=="list"));
    if !polling {
        require_project(&root, "Run the command in the project directory, or add --project <directory>.")?;
    }
    if command == "render" {
        let destination = absolute(argument(args, 1)?)?;
        match fs::symlink_metadata(&destination) {
            Ok(_) => {
                let retry = match super::command_hints::render_retry(&root, &destination, &args[1..]) {
                    Ok(command) => format!("\nRetry with a new output path:\n{command}"),
                    Err(error) => format!("\nCannot suggest an unused output path: {error:#}"),
                };
                bail!("Output already exists: {}. Choose a new output path.{retry}", destination.display());
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
            Err(error) => return Err(error).with_context(|| format!("Inspect output {}", destination.display())),
        }
        fs::create_dir_all(destination.parent().context("Output directory required")?)
            .with_context(|| format!("Create output directory for {}", destination.display()))?;
    }
    let (session, created) = if polling {
        let root = fs::canonicalize(&root)?;
        match find_session(&root)?.1 {
            Some(session) => (session, false),
            None => return output(&if command == "studio" {json!({"sessions":[]})} else {json!({"locked":false,"running":false})}),
        }
    } else {
        let mut session = open_project(&root, false, !matches!(command, "preview" | "render" | "render-plan"), true, None)?;
        let created = session.as_object_mut().and_then(|object| object.remove("created")) == Some(json!(true));
        if session.as_object_mut().and_then(|object| object.remove("announceStudio")) == Some(json!(true)) {
            if let Some(url) = session["url"].as_str() { crate::cli::set_studio_link(url); }
        }
        (session, created)
    };
    let _background_close = (created && matches!(command, "inspect" | "preview" | "render" | "render-plan"))
        .then(|| BackgroundSessionClose::new(session.clone()));
    let args = &args[1..];
    if command == "render" {
        return render(&session, args);
    }
    if command == "studio" {
        return match args.first().map(String::as_str).unwrap_or("list") {
            "list" => output(&project_request(&session, "studio/sessions", None)?),
            "control" => {
                let input: Value = serde_json::from_str(argument(args, 1)?)?;
                super::domain::object(&input)?;
                output(&project_request(&session, "studio/control", Some(input))?)
            }
            _ => bail!("Usage: mh studio sessions | control --file <request.json> [--project <directory>]"),
        };
    }
    if command == "preview" {
        let options: Value = serde_json::from_str(argument(args, 0)?)?;
        let quote = |text: &str| format!("'{}'", text.replace('\'', "'\\''"));
        let mut retry = super::preview::split_retry(&options, &root, None, false).unwrap_or_else(|| format!("mh preview --project {} {}{}", quote(&super::files::display_path(&root)),
            if let Some(times) = options["times"].as_str() { format!("--times {}", quote(times)) }
            else { format!("--time {} --output {}", quote(options["time"].as_str().unwrap_or("0")), quote(options["output"].as_str().unwrap_or("frame.png"))) },
            if options["contact-sheet"] == true {
                format!(" --contact-sheet{}", options["columns"].as_str().map(|columns| format!(" --columns {}", quote(columns))).unwrap_or_default())
            } else { String::new() }));
        let state = project_request(&session, "preview/prepare", Some(json!({})))
            .map_err(|error| super::preview::failure(error, None, retry.clone()))?;
        if let Some(split) = super::preview::split_retry(&options, &root, state["document"]["settings"]["duration"].as_f64(), false) { retry = split; }
        if let Some(times) = options["times"].as_str() {
            let directory = match options["output-dir"].as_str() {
                Some(path) => absolute(path)?,
                None => root.join(".tmp/previews").join(uuid::Uuid::new_v4().to_string()),
            };
            let columns = options["columns"].as_str().map(str::parse::<u64>).transpose().context("--columns requires an integer from 1 to 8")?.unwrap_or(4);
            if !(1..=8).contains(&columns) { bail!("--columns requires an integer from 1 to 8"); }
            let manifest_path = directory.join("manifest.json");
            let mut claimed = false;
            let manifest = super::preview::sequence(&session, &state, serde_json::from_str(times)?, &directory, options["contact-sheet"] == true, columns, &mut claimed)
                .map_err(|error| super::preview::failure(error, (claimed && manifest_path.exists()).then_some(manifest_path.as_path()), retry.clone()))?;
            output(&super::preview::cli_view(&manifest))?;
            if manifest["complete"] != true {
                let error = super::preview::error(manifest["errorCode"].as_str().unwrap_or("preview_failed"), manifest["error"].as_str().unwrap_or("Preview sequence failed"));
                return Err(super::preview::failure(error, Some(&manifest_path), retry));
            }
            return Ok(());
        }
        let time = numeric(options["time"].as_str().context("--time is required")?)?;
        let destination = absolute(options["output"].as_str().context("--output is required")?)?;
        let format = destination
            .extension()
            .and_then(|extension| extension.to_str())
            .unwrap_or("png")
            .to_ascii_lowercase();
        let result = project_request(
            &session,
            "preview/capture",
            Some(
                json!({"time":time,"format":format,"expectedRevision":state["document"]["revision"],"expectedBuildId":state["buildId"]}),
            ),
        ).map_err(|error| super::preview::failure(error, None, retry.clone()))?;
        let mut saved = super::preview::save_frame(result, &destination)
            .map_err(|error| super::preview::failure(error, None, retry))?;
        saved["audio"] = json!("not-applicable");
        saved["studioUrl"] = session["url"].clone();
        return output(&saved);
    }
    let state = project_request(&session, "state", None)?;
    if command == "checkpoint" {
        let operation = args.first().map(String::as_str).unwrap_or("list");
        if operation == "list" {
            return output(&state["history"]);
        }
        let route = match operation {
            "create" => "create",
            "restore" => "restore",
            "gc" => "collect",
            "recover-work" => "recover-work",
            _ => bail!("Unknown Checkpoint operation"),
        };
        let mut input = json!({"expectedRevision":state["document"]["revision"],"expectedBuildId":state["buildId"]});
        match operation {
            "create" => {
                let label = checkpoint_label.as_ref().context("Checkpoint label required")?;
                let prepared = project_request(&session, "exports/prepare", Some(json!({})))?;
                input["expectedRevision"] = prepared["document"]["revision"].clone();
                input["expectedBuildId"] = prepared["buildId"].clone();
                input["label"] = json!(label);
            }
            "restore" => {
                input["id"] = json!(argument(args, 1)?)
            }
            "recover-work" => input["directory"] = json!(absolute(argument(args, 1)?)?),
            _ => {}
        }
        let result = project_request(
            &session,
            &format!("checkpoints/{route}"),
            Some(input),
        )?;
        return output(&if operation == "create" {
            super::checkpoints::create_receipt(&result)
        } else {
            result
        });
    }
    if command == "assets" {
        return asset_command(&session, &state, args);
    }
    if command == "asset" {
        let path = absolute(argument(args, 2)?)?;
        return upload_original(
            &session,
            &state,
            "assets/replace",
            &path,
            json!({"instanceId":argument(args,0)?,"parameter":argument(args,1)?}),
        );
    }
    if command == "render-status" {
        return output(&super::exports::cli_status(&state["export"]));
    }
    if command == "render-cancel" {
        return output(&if state["export"]["locked"] == true {
            project_request(
                &session,
                &format!(
                    "exports/{}/cancel",
                    super::domain::string(&state["export"]["id"])?
                ),
                Some(json!({})),
            )?
        } else {
            json!({"locked":false})
        });
    }
    if command == "inspect" {
        let options = args.first().map(|value| serde_json::from_str(value)).transpose()?.unwrap_or(json!({}));
        return output(&super::inspect::inspect(&state, &options)?);
    }
    if command == "render-plan" {
        let mut options = json!({"format":"mp4"});
        if let Some(input) = args.first() {
            let input: Value = serde_json::from_str(input)?;
            options
                .as_object_mut()
                .unwrap()
                .extend(super::domain::object(&input)?.clone());
        }
        return output(&super::domain::export_plan::plan(
            &state["document"]["settings"],
            &options,
        )?);
    }
    if command=="audio-context"{
        if state["projectType"] == "standard" {
            bail!("Standard audio is declared in mh.json. Edit its audio array; read mh skill --reference audio for track options. No Pro instance or owner is required.");
        }
        let document=&state["document"];let schema=&state["schema"];let owners=super::domain::commands::owners_for_context(document,schema)?;
        let options:Value=args.first().map(|value|serde_json::from_str(value)).transpose()?.unwrap_or(json!({}));
        let filter=options.get("instance").map(super::domain::string).transpose()?;
        if let Some(id)=filter {
            let instance=document["instances"].get(id).context("Unknown audio context instance")?;
            if schema["components"][super::domain::string(&instance["componentId"])?]["audio"].is_null(){bail!("Audio context instance must be a sound");}
        }
        let mut originals=serde_json::Map::new();let mut clips=Vec::new();let mut clocks=serde_json::Map::new();
        for(id,instance)in super::domain::object(&document["instances"])?{let binding=&schema["components"][super::domain::string(&instance["componentId"])?]["audio"];if binding.is_null()||filter.is_some_and(|selected|selected!=id){continue;}let reference=&instance["values"][super::domain::string(&binding["asset"])?];
            let hash=super::domain::string(&reference["$asset"])?;
            if !originals.contains_key(hash){let metadata=match project_request(&session,&format!("assets/info?hash={hash}"),None){Ok(info)=>info,Err(error)=>json!({"error":error.to_string()})};originals.insert(hash.into(),json!({"reference":reference,"metadata":metadata,"access":{"url":format!("{}{}/assets/{hash}",super::domain::string(&session["url"] )?,super::domain::string(&session["api"] )?),"scope":"running local MotionHarness session"}}));}
            let mut time_path=Vec::new();let mut at=Some(id.as_str());
            while let Some(current)=at{
                time_path.push(current.to_owned());
                if !clocks.contains_key(current){
                    let item=&document["instances"][current];let contract=&schema["components"][super::domain::string(&item["componentId"])?];
                    let mut values=serde_json::Map::new();let mut tracks=serde_json::Map::new();
                    for binding in [&contract["video"],&contract["audio"]] {
                        for role in ["asset","startFrom","playbackRate","loop","hold","holdAt"] {
                            if let Some(name)=binding[role].as_str(){
                                if let Some(value)=item["values"].get(name){values.insert(name.into(),value.clone());}
                                if let Some(track)=item["tracks"].get(name){tracks.insert(name.into(),track.clone());}
                            }
                        }
                    }
                    clocks.insert(current.into(),json!({"timing":item["timing"],"timeRemap":item["timeRemap"],"videoBinding":contract["video"],"audioBinding":contract["audio"],"values":values,"tracks":tracks}));
                }
                at=owners.get(current).map(String::as_str);
            }
            time_path.reverse();
            let occurrences=super::domain::time_remap::intervals_json(super::domain::time_remap::project_intervals(document,schema,id,super::domain::time_remap::Interval{start:-f64::MAX,end:f64::MAX},true)?);
            clips.push(json!({"instanceId":id,"ownerId":owners.get(id),"name":instance["name"],"timing":instance["timing"],"timeRemap":instance["timeRemap"],"linkedVideo":instance["linkedVideo"]==true,"values":instance["values"],"tracks":instance["tracks"],"binding":binding,"timePath":time_path,"occurrences":occurrences}));
        }
        return output(&json!({"revision":document["revision"],"buildId":state["buildId"],"duration":document["settings"]["duration"],"clips":clips,"clocks":clocks,"originals":originals,"markers":super::domain::markers::list(document,schema,&if let Some(id)=filter{json!({"instanceId":id})}else{json!({})})?["markers"],"timeSemantics":"Clip start/offset/duration use owner content seconds; time-remap keys use input seconds; source markers use original media seconds.","analysis":{"providedBy":"agent","builtIn":false,"code":"AUDIO_ANALYSIS_REQUIRES_AGENT","whenUnavailable":"MotionHarness does not analyze speech or beats. If this Agent cannot analyze audio, add markers manually or use an Agent with audio analysis."}}));
    }
    if command=="markers"&&args.first().is_some_and(|arg|arg=="list"){
        let options:Value=args.get(1).map(|value|serde_json::from_str(value)).transpose()?.unwrap_or(json!({}));let mut query=json!({});
        if state["projectType"] == "standard" && options.get("instance").is_some() {
            bail!("Standard markers have no instance targets. Use mh marker list without --instance.");
        }
        if let Some(id)=options.get("instance"){query["instanceId"]=id.clone();}if let Some(kind)=options.get("kind"){query["kind"]=kind.clone();}
        let mut result=super::domain::markers::list(&state["document"],&state["schema"],&query)?;result["revision"]=state["document"]["revision"].clone();result["buildId"]=state["buildId"].clone();
        crate::marker_context::attachment_files(&fs::canonicalize(&root)?,result["markers"].as_array_mut().context("Invalid marker list")?)?;
        let agent_decides = state["uiPreferences"]["markerAgentDecides"].as_bool()
            .context("Cannot read the Studio marker retention setting")?;
        let snapshot = crate::marker_context::snapshot_with_policy(&fs::canonicalize(&root)?, &state["document"], agent_decides)?;
        result["markerAgentDecides"] = snapshot["markerAgentDecides"].clone();
        result["markerSnapshot"] = crate::marker_context::reminder(&snapshot);
        result["markerSnapshot"]["complete"] = json!(query.as_object().unwrap().is_empty());
        result["readHint"] = json!(crate::marker_context::reading_hint(&result["markerSnapshot"]));
        return output(&result);
    }
    let mut route = command.to_owned();
    if command == "keyframes" && args.first().is_some_and(|argument| argument == "list") {
        let options = args.get(1).map(|value| serde_json::from_str(value)).transpose()?.unwrap_or(json!({}));
        return output(&super::inspect::keyframes(&state, &options)?);
    }
    let input = match command {
        "instances/delete" => serde_json::from_str(argument(args,0)?)?,
        "markers"=>{
            let mut input:Value=serde_json::from_str(argument(args,1)?)?;
            super::domain::object(&input)?;
            if args.first().is_some_and(|argument|argument=="complete") {
                if input.get("operation").is_some_and(|operation|operation!="complete") { bail!("marker complete requires operation complete"); }
                input["operation"]=json!("complete");
            }
            input
        },
        "edit" => edit_input(&state, argument(args, 0)?)?,
        "rename" => json!({"title":argument(args,0)?}),
        "reload" => {
            route = "document/reload".into();
            json!({"fileHash":state["documentConflict"]["actualHash"]})
        }
        "settings" => json!({"settings":serde_json::from_str::<Value>(argument(args,0)?)?}),
        "batch" => {
            let operations = serde_json::from_str::<Value>(argument(args,0)?)?;
            if let Some(items) = operations.as_array() { crate::telemetry::batch_size(items.len()); }
            json!({"operations":operations})
        },
        "keyframes" => {
            route = "keyframes/selection".into();
            serde_json::from_str(argument(args, 0)?)?
        }
        "migrate" => {
            if state.get("migration").is_none() {
                bail!("No source contract is waiting for migration");
            }
            let mode = argument(args, 0)?;
            let operations = match mode {
                "file" => serde_json::from_str(argument(args, 1)?)?,
                "rename" => {
                    json!([{"operation":mode,"componentId":argument(args,1)?,"from":argument(args,2)?,"to":argument(args,3)?}])
                }
                "convert" => {
                    json!([{"operation":mode,"componentId":argument(args,1)?,"parameter":argument(args,2)?,"to":argument(args,3)?}])
                }
                "drop" | "reset" | "accept" => {
                    json!([{"operation":mode,"componentId":argument(args,1)?,"parameter":argument(args,2)?}])
                }
                _ => bail!("Unknown migration operation"),
            };
            json!({"sourceHash":state["migration"]["sourceHash"],"operations":operations})
        }
        "audio-config" => {route="audio/config".into();serde_json::from_str(argument(args,0)?)?}
        "time-retime" => {route="time-remap/retime".into();serde_json::from_str(argument(args,0)?)?}
        "time-stretch" => {route="time-remap/stretch".into();serde_json::from_str(argument(args,0)?)?}
        "reset" => reset_input(&state, argument(args, 0)?)?,
        "table" => table_input(&state, argument(args, 0)?)?,
        "time-remap" | "audio" | "camera" | "geometry" | "effects" | "sequence" | "stagger" | "bake" => {
            serde_json::from_str(argument(args, 0)?)?
        }
        "control" => {
            route = "component/control".into();
            serde_json::from_str(argument(args, 0)?)?
        }
        "action" => {
            route = "component/action".into();
            json!({"instanceId":argument(args,0)?,"action":argument(args,1)?,"time":args.get(2).map(|time|numeric(time)).transpose()?.unwrap_or(0.0)})
        }
        "undo" | "redo" => json!({}),
        "timing" => {
            let id = argument(args, 0)?;
            let mut timing = state["document"]["instances"][id]["timing"].clone();
            let patch: Value = serde_json::from_str(argument(args, 1)?)?;
            if ["time","edge","timeSpace"].iter().any(|key|patch.get(key).is_some()){
                let mut input=super::domain::object(&patch)?.clone();input.insert("instanceId".into(),json!(id));Value::Object(input)
            }else{
            for (key, value) in super::domain::object(&patch)? {
                if value.is_null() { timing.as_object_mut().context("Invalid instance timing")?.shift_remove(key); }
                else { timing[key] = value.clone(); }
            }
            json!({"instanceId":id,"timing":timing})
            }
        }
        "keyframe" => {
            let operation = argument(args, 0)?;
            route = format!("keyframe/{operation}");
            let mut input = json!({"instanceId":argument(args,1)?,"parameter":argument(args,2)?});
            match operation {
                "loop" => input["loop"] = serde_json::from_str(argument(args, 3)?)?,
                "set" => {
                    input["time"] = json!(numeric(argument(args, 3)?)?);
                    if let Some(value) = args.get(4) {
                        input["value"] = serde_json::from_str(value)?;
                    }
                }
                "remove" | "edit" => {
                    input["keyframeId"] = json!(argument(args, 3)?);
                    input["time"] = json!(numeric(argument(args, 4)?)?);
                    if let Some(easing) = args.get(5) {
                        input["easing"] = if easing.trim().starts_with('{') {
                            serde_json::from_str(easing)?
                        } else {
                            json!(easing)
                        };
                    }
                }
                _ => bail!("Unknown keyframe operation"),
            }
            input
        }
        "list" => {
            let operation = argument(args, 0)?;
            let mut input = json!({"operation":operation,"ownerId":argument(args,1)?,"parameter":argument(args,2)?});
            if operation == "add" {
                if args.len() > 3 {
                    if args.len() != 5 || args[3] != "--preset" {
                        bail!("list add <owner> <parameter> [--preset <id>]");
                    }
                    input["preset"] = json!(&args[4]);
                }
            } else {
                input["instanceId"] = json!(argument(args, 3)?);
                if let Some(index) = args.get(4) {
                    input["index"] = json!(numeric(index)?);
                }
            }
            input
        }
        _ => bail!("Unknown native project command"),
    };
    mutate(&session, &state, &route, input, json!({}))
}

fn edit_input(state: &Value, raw: &str) -> Result<Value> {
    let mut input: Value = serde_json::from_str(raw)?;
    let standard = state["projectType"] == "standard";
    if standard && input.get("instanceId").is_some() {
        bail!("Standard param set takes only a parameter. Use mh param set <parameter> --value <JSON>");
    }
    if !standard && input.get("instanceId").is_none() {
        bail!("Pro param set requires an instance. Use mh param set <instance> <parameter> --value <JSON>");
    }
    if let Some(time) = input.get("time") {
        if standard { bail!("Standard parameters are static. Omit --time"); }
        input["time"] = json!(numeric(super::domain::string(time)?)?);
    }
    input["value"] = serde_json::from_str(super::domain::string(&input["value"])?)
        .context("Pass a JSON value to --value")?;
    Ok(input)
}

fn reset_input(state: &Value, raw: &str) -> Result<Value> {
    let input: Value = serde_json::from_str(raw)?;
    let object = super::domain::object(&input)?;
    if state["projectType"] == "standard" {
        if object.contains_key("settings") || object.contains_key("timings") {
            bail!("Standard param reset only resets declared parameters in mh.json");
        }
        if let Some(items) = object.get("parameters").and_then(Value::as_array) {
            if items.iter().any(|item| item.get("instanceId").is_some()) {
                bail!("Standard param reset does not take instanceId; omit instanceId");
            }
        }
    } else if let Some(items) = object.get("parameters").and_then(Value::as_array) {
        if items.iter().any(|item| item.get("instanceId").is_none()) {
            bail!("Pro param reset requires instanceId on each parameter target");
        }
    }
    Ok(input)
}

fn table_input(state: &Value, raw: &str) -> Result<Value> {
    let input: Value = serde_json::from_str(raw)?;
    let object = super::domain::object(&input)?;
    if state["projectType"] == "standard" {
        if object.contains_key("instanceId") {
            bail!("Standard table import does not take instanceId; omit instanceId");
        }
    } else if !object.contains_key("instanceId") {
        bail!("Pro table import requires instanceId");
    }
    Ok(input)
}

struct BackgroundSessionClose {
    session: Value,
}
impl BackgroundSessionClose {
    fn new(session: Value) -> Self { Self { session } }
}
impl Drop for BackgroundSessionClose {
    fn drop(&mut self) {
        let Some(session_id) = self.session["sessionId"].as_str() else { return; };
        let Ok(Some(descriptor)) = daemon::discover() else { return; };
        let _ = daemon::request(&descriptor, "POST", "/daemon/sessions/close", Some(json!({"sessionId":session_id,"keepStudio":true})));
    }
}

fn mutate(
    session: &Value,
    state: &Value,
    route: &str,
    mut input: Value,
    details: Value,
) -> Result<()> {
    versioned_input(state, &mut input)?;
    mutation_receipt(project_request(session, route, Some(input))?, details)
}

fn versioned_input(state: &Value, input: &mut Value) -> Result<()> {
    super::domain::object(&input)?;
    input["origin"] = json!("agent");
    input["expectedRevision"] = state["document"]["revision"].clone();
    input["expectedBuildId"] = state["buildId"].clone();
    Ok(())
}

fn mutation_receipt(result: Value, mut details: Value) -> Result<()> {
    details.as_object_mut().unwrap().extend(serde_json::from_value::<serde_json::Map<String,Value>>(json!({"applied":true,"saved":true,"displayed":result["displayed"]["buildId"]==result["buildId"]&&result["displayed"]["revision"]==result["document"]["revision"],"revision":result["document"]["revision"],"buildId":result["buildId"]}))?);
    if let Some(imported) = result.get("imported") {
        details["reference"] = imported.clone();
    }
    if let Some(retiming) = result.get("retiming") { details["retiming"] = retiming.clone(); }
    output(&details)
}

fn upload_original(session: &Value, state: &Value, route: &str, path: &Path, mut input: Value) -> Result<()> {
    let file = fs::File::open(path).with_context(|| format!("Open original {}", path.display()))?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        bail!("Choose a regular original file");
    }
    let size = metadata.len();
    versioned_input(state, &mut input)?;
    input["name"] = json!(path.file_name().and_then(|name| name.to_str()).context("Invalid original name")?);
    let boundary = uuid::Uuid::new_v4().simple().to_string();
    let prefix = format!("--{boundary}\r\nContent-Disposition: form-data; name=\"metadata\"\r\n\r\n{}\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"original\"\r\nContent-Type: application/octet-stream\r\n\r\n", serde_json::to_string(&input)?);
    let suffix = format!("\r\n--{boundary}--\r\n");
    let length = prefix.len() as u64 + size + suffix.len() as u64;
    let original = ExactUploadReader(file.take(size));
    let body = std::io::Cursor::new(prefix.into_bytes())
        .chain(original)
        .chain(std::io::Cursor::new(suffix.into_bytes()));
    let agent = ureq::AgentBuilder::new().timeout_read(Duration::from_secs(180)).timeout_write(Duration::from_secs(180));
    let response = project_http(agent, session, route, true)?
        .set("Content-Type", &format!("multipart/form-data; boundary={boundary}"))
        .set("Content-Length", &length.to_string())
        .send(body);
    mutation_receipt(project_response(session, response)?, json!({}))?;
    crate::telemetry::asset_input(path, size as usize);
    Ok(())
}

struct ExactUploadReader<R>(std::io::Take<R>);

impl<R: Read> Read for ExactUploadReader<R> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let count = self.0.read(buffer)?;
        if count == 0 && !buffer.is_empty() && self.0.limit() > 0 {
            return Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "Original changed while it was being uploaded"));
        }
        Ok(count)
    }
}

fn asset_command(session: &Value, state: &Value, args: &[String]) -> Result<()> {
    let operation = args.first().map(String::as_str).unwrap_or("list");
    if operation == "device" {
        return output(&project_request(session, "assets/device", None)?);
    }
    if operation == "use-device" {
        return mutate(
            session,
            state,
            "assets/device/use",
            json!({"assetId":argument(args,1)?}),
            json!({}),
        );
    }
    if matches!(operation, "favorite" | "unfavorite" | "device-update") {
        let mut body = if operation == "device-update" {
            serde_json::from_str::<Value>(args.get(2).map(String::as_str).unwrap_or("{}"))?
        } else {
            json!({})
        };
        super::domain::object(&body)?;
        body["assetId"] = json!(argument(args, 1)?);
        let action = match operation {
            "favorite" => "favorite",
            "unfavorite" => "remove",
            _ => "update",
        };
        return output(&project_request(
            session,
            &format!("assets/device/{action}"),
            Some(body),
        )?);
    }
    let usages = super::domain::library::usages(
        &state["document"],
        &state["schema"],
        state["sourceAssets"].as_array().unwrap(),
    )?;
    let known = |hash: &str| -> Result<Value> {
        let entry = state["assets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["reference"]["$asset"] == hash)
            .context("Unknown original")?;
        Ok(state["document"]["assetLibrary"]
            .get(hash)
            .map(|entry| entry["reference"].clone())
            .or_else(|| {
                usages
                    .iter()
                    .find(|usage| usage["reference"]["$asset"] == hash)
                    .map(|usage| usage["reference"].clone())
            })
            .unwrap_or(entry["reference"].clone()))
    };
    let query = |items: &[(&str, String)]| {
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        for (key, value) in items {
            query.append_pair(key, value);
        }
        query.finish()
    };
    match operation {
        "list" => output(&project_request(
            session,
            &format!(
                "assets/catalog?{}",
                query(&[("filters", args.get(1).cloned().unwrap_or("{}".into()))])
            ),
            None,
        )?),
        "usage" => {
            let hash = argument(args, 1)?;
            output(
                &json!({"reference":known(hash)?,"usages":usages.iter().filter(|usage|usage["reference"]["$asset"]==hash).collect::<Vec<_>>()}),
            )
        }
        "info" | "thumbnail" => {
            let hash = argument(args, 1)?;
            known(hash)?;
            let mut info = project_request(
                session,
                &format!(
                    "assets/info?{}",
                    query(&[
                        ("hash", hash.into()),
                        ("thumbnail", (operation == "thumbnail").to_string())
                    ])
                ),
                None,
            )?;
            if operation == "thumbnail" {
                let destination = absolute(argument(args, 2)?)?;
                let bytes = base64::engine::general_purpose::STANDARD.decode(
                    info["thumbnail"]
                        .as_str()
                        .context("Thumbnail unavailable")?,
                )?;
                fs::create_dir_all(destination.parent().context("Output directory required")?)?;
                let mut file = fs::OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(&destination)?;
                file.write_all(&bytes)?;
                crate::platform::sync_file(&file)?;
                info.as_object_mut().unwrap().shift_remove("thumbnail");
                info["output"] = json!(destination);
                info["outputMime"] = json!("image/png");
                info["thumbnailWidth"] = json!(256);
                info["thumbnailHeight"] = json!(192);
            }
            output(&info)
        }
        "import" | "replace-file" => {
            let path = absolute(argument(args, if operation == "import" { 1 } else { 2 })?)?;
            let mut input = json!({});
            let route = if operation == "import" {
                if let Some(label) = args.get(2) {
                    input["label"] = json!(label);
                }
                "assets/import"
            } else {
                let hash = argument(args, 1)?;
                known(hash)?;
                input["assetId"] = json!(hash);
                "assets/library-replace"
            };
            upload_original(session, state, route, &path, input)
        }
        "rename" | "tags" => {
            let reference = known(argument(args, 1)?)?;
            let mut input = json!({"operation":"put","reference":reference});
            if operation == "rename" {
                input["label"] = json!(argument(args, 2)?);
            } else {
                input["tags"] = serde_json::from_str(argument(args, 2)?)?;
            }
            mutate(session, state, "library", input, json!({}))
        }
        "remove" => mutate(
            session,
            state,
            "library",
            json!({"operation":"remove","assetId":argument(args,1)?}),
            json!({}),
        ),
        "replace" => {
            let hash = argument(args, 1)?;
            known(hash)?;
            let replacement = known(argument(args, 2)?)?;
            let references = usages
                .iter()
                .filter(|usage| usage["reference"]["$asset"] == hash)
                .collect::<Vec<_>>();
            let editable = references
                .iter()
                .filter(|usage| matches!(usage["kind"].as_str(), Some("parameter" | "effect")))
                .count();
            mutate(
                session,
                state,
                "library",
                json!({"operation":"replace","assetId":hash,"replacement":replacement}),
                json!({"editableReferencesUpdated":editable,"sourceReferencesUnchanged":references.len()-editable}),
            )
        }
        _ => bail!("Unknown assets operation"),
    }
}
fn absolute(path: &str) -> Result<PathBuf> {
    let path = PathBuf::from(path);
    let path = if path.is_absolute() {
        path
    } else {
        std::env::current_dir()?.join(path)
    };
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                normalized.pop();
            }
            component => normalized.push(component.as_os_str()),
        }
    }
    Ok(normalized)
}

async fn render_step<T>(
    work: impl std::future::Future<Output = Result<T>>,
    signal: &mut (impl std::future::Future<Output = Result<i32>> + Unpin),
) -> Result<Option<T>> {
    tokio::select! {
        biased;
        signal = signal => { signal?; Ok(None) },
        result = work => result.map(Some),
    }
}

async fn render_rpc(session: &Value, route: String, body: Option<Value>) -> Result<Value> {
    let session = session.clone();
    tokio::task::spawn_blocking(move || {
        if route == "exports/prepare" || (body.is_none() && route.ends_with("/state")) {
            let first = project_request(&session, &route, body.clone());
            let interrupted = first.as_ref().err().is_some_and(|error| {
                matches!(error.downcast_ref::<ureq::Error>(), Some(ureq::Error::Transport(e)) if e.kind() == ureq::ErrorKind::Io)
                    && !error.chain().any(|cause| cause.downcast_ref::<std::io::Error>().is_some_and(|io|
                        matches!(io.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock)))
            });
            if !interrupted { return first; }
        }
        project_request(&session, &route, body)
    }).await?
}

fn progress_line(job: &Value, elapsed: Duration) -> Option<String> {
    let (completed, total) = (job["progress"]["completed"].as_u64()?, job["progress"]["total"].as_u64()?);
    let percent = if total == 0 { 0 } else { completed * 100 / total };
    Some(format!("{} {completed}/{total} ({percent}%), {} s", job["phase"].as_str().unwrap_or("rendering"), elapsed.as_secs()))
}

fn render(session: &Value, args: &[String]) -> Result<()> {
    let destination = absolute(argument(args, 0)?)?;
    let mut options = args
        .get(1)
        .map(|text| serde_json::from_str::<Value>(text))
        .transpose()?
        .unwrap_or(json!({}));
    super::domain::object(&options)?;
    let output_format=super::exports::format_for_output(&destination)?;
    if options.get("format").is_some_and(|v|!v.is_null() && v!=output_format) { bail!("Export format does not match the output filename"); }
    options["format"]=json!(output_format);
    let owner = args.iter().position(|value|value == "--owner").map(|index| argument(args,index+1).map(str::to_owned)).transpose()?
        .unwrap_or_else(||format!("cli-{}",uuid::Uuid::new_v4()));
    if owner.trim().is_empty() || owner.len() > 200 || owner.chars().any(char::is_control) { bail!("Render owner must be a nonempty task identifier of at most 200 bytes"); }
    let agent = crate::telemetry::detect_agent();
    let initiator = if agent == "unknown" { json!({"kind":"cli"}) } else { json!({"kind":"agent","name":agent}) };
    let engine = args.iter().position(|value| value == "--engine").map(|index| argument(args, index + 1).map(str::to_owned)).transpose()?;
    if let Some(value) = &engine {
        super::browser::Engine::parse(value)?;
    }
    let temporary_output = destination.components().any(|part| part.as_os_str() == ".tmp");
    let performance = args.iter().any(|value| value == "--performance");
    let mut request = json!({"temporaryOutput":temporary_output,"initiator":initiator,"owner":owner,"parentOperationId":crate::telemetry::operation_id().to_string(),"request":options,"recordPerformance":performance});
    if let Some(value) = engine {
        request["renderEngine"] = json!(value);
    }
    let reports = session["directory"].as_str().map(|directory| Path::new(directory).join(".mh/exports"));
    let progress = std::io::IsTerminal::is_terminal(&std::io::stderr());
    let render_started = std::time::Instant::now();
    let session = session.clone();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let finished=runtime.block_on(async move{
        let mut termination=Box::pin(crate::platform::termination());
        let state = tokio::select! {
            biased;
            signal = &mut termination => { signal?; bail!("Export cancelled during workspace preparation"); },
            state = render_rpc(&session, "exports/prepare".into(), Some(json!({}))) => state?,
        };
        request["expectedRevision"] = state["document"]["revision"].clone();
        request["expectedBuildId"] = state["buildId"].clone();
        request["expectedSourceHash"] = state["sourceHash"].clone();
        let start_submitted = std::cell::Cell::new(false);
        let start = async {
            start_submitted.set(true);
            render_rpc(&session, "exports/start".into(), Some(request)).await
        };
        tokio::pin!(start);
        let mut interrupted = false;
        let mut job = tokio::select! {
            biased;
            signal = &mut termination => {
                signal?;
                if !start_submitted.get() { bail!("Export cancelled before starting"); }
                interrupted = true;
                termination = Box::pin(crate::platform::termination());
                start.await?
            },
            job = &mut start => job?,
        };
        let id=super::domain::string(&job["id"] )?.to_owned();
        if interrupted {
            render_rpc(&session, format!("exports/{id}/cancel"), Some(json!({}))).await?;
        }
        let mut reported = std::time::Instant::now();
        while job["locked"]==true{
            if progress && reported.elapsed() >= Duration::from_secs(3) {
                reported = std::time::Instant::now();
                if let Some(line) = progress_line(&job, render_started.elapsed()) { eprintln!("{line}"); }
            }
            tokio::select!{
                signal=&mut termination=>{
                    signal?;
                    interrupted = true;
                    termination=Box::pin(crate::platform::termination());
                    render_rpc(&session,format!("exports/{id}/cancel"),Some(json!({}))).await?;
                },
                _=tokio::time::sleep(Duration::from_millis(150))=>{},
            }
            job = match render_step(render_rpc(&session,format!("exports/{id}/state"),None), &mut termination).await? {
                Some(job) => job,
                None => {
                    interrupted = true;
                    termination = Box::pin(crate::platform::termination());
                    render_rpc(&session,format!("exports/{id}/cancel"),Some(json!({}))).await?
                }
            };
        }
        if interrupted { bail!("Export cancelled"); }
        if job["phase"]!="completed"{bail!("{}",job["error"].as_str().map(str::to_owned).unwrap_or_else(||format!("Export {}",job["phase"])));}
        fs::create_dir_all(destination.parent().context("Output directory required")?)?;
        if render_step(std::future::ready(Ok(())), &mut termination).await?.is_none() {
            bail!("Export cancelled before saving");
        }
        let save_submitted = std::cell::Cell::new(false);
        let save = async {
            save_submitted.set(true);
            render_rpc(&session,format!("exports/{id}/save"),Some(json!({"output":destination}))).await
        };
        tokio::pin!(save);
        if render_step(&mut save, &mut termination).await?.is_none() {
            if !save_submitted.get() { bail!("Export cancelled before saving"); }
            save.await?;
            bail!("Export interrupted after saving output to {}", destination.display());
        }
        let mut receipt = super::exports::receipt(&job, &destination);
        if let Some(report) = reports.filter(|_| performance).map(|directory| directory.join(format!("{id}.performance.json"))) {
            if report.is_file() { receipt["performance"] = json!(report); }
        }
        Ok(receipt)
    });
    runtime.shutdown_background();
    output(&finished?)
}

#[cfg(test)]
mod render_interruption_tests {
    use super::*;

    #[test]
    fn terminal_progress_reports_phase_counts_and_elapsed_seconds() {
        let job = json!({"phase":"rendering","progress":{"completed":120,"total":2263}});
        assert_eq!(progress_line(&job, Duration::from_secs(12)).as_deref(), Some("rendering 120/2263 (5%), 12 s"));
        assert_eq!(progress_line(&json!({"phase":"preparing"}), Duration::ZERO), None);
    }

    #[test]
    fn checkpoint_label_validation_matches_host_utf16_limit() -> Result<()> {
        assert_eq!(checkpoint_label(&["important".into(), "milestone".into()])?, "important milestone");
        assert!(checkpoint_label(&[]).is_err());
        assert!(checkpoint_label(&["  ".into()]).is_err());
        assert!(checkpoint_label(&["😀".repeat(100)]).is_ok());
        assert!(checkpoint_label(&["😀".repeat(101)]).is_err());
        Ok(())
    }

    #[tokio::test]
    async fn dropped_render_responses_only_repeat_preparation_and_status() -> Result<()> {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let session = json!({"url":format!("http://{}",listener.local_addr()?), "api":"/api"});
        let (stop, mut stopped) = tokio::sync::oneshot::channel::<()>();
        let server = tokio::spawn(async move {
            let mut counts = std::collections::BTreeMap::<String, usize>::new();
            loop {
                let socket = tokio::select! {
                    _ = &mut stopped => break,
                    accepted = listener.accept() => accepted?.0,
                };
                let mut stream = BufReader::new(socket);
                let mut line = String::new();
                stream.read_line(&mut line).await?;
                let route = line.split_whitespace().nth(1).unwrap().to_owned();
                let mut length = 0;
                loop {
                    line.clear(); stream.read_line(&mut line).await?;
                    if line.trim().is_empty() { break; }
                    if let Some((name, value)) = line.split_once(':') {
                        if name.eq_ignore_ascii_case("content-length") { length = value.trim().parse()?; }
                    }
                }
                stream.read_exact(&mut vec![0; length]).await?;
                let count = counts.entry(route.clone()).or_default(); *count += 1;
                let response = if route.contains("conflict") {
                    "HTTP/1.1 409 Conflict\r\nContent-Length: 17\r\n\r\n{\"error\":\"stale\"}"
                } else if *count == 1 || route.contains("always-drops") {
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                } else {
                    "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}"
                };
                stream.get_mut().write_all(response.as_bytes()).await?;
            }
            Ok::<_, anyhow::Error>(counts)
        });
        for (route, read_only, succeeds) in [
            ("exports/prepare",false,true), ("exports/job/state",true,true),
            ("exports/start",false,false), ("exports/job/save",false,false), ("exports/job/cancel",false,false),
            ("exports/conflict/state",true,false), ("exports/always-drops/state",true,false),
        ] {
            let result = render_rpc(&session, route.to_owned(), (!read_only).then(|| json!({}))).await;
            assert_eq!(result.is_ok(), succeeds, "{route}: {result:?}");
            if route.contains("conflict") { assert_eq!(result.unwrap_err().to_string(), "stale"); }
        }
        let _ = stop.send(());
        let counts = server.await??;
        assert_eq!(counts.len(), 7);
        for (route, count) in counts {
            let expected = if route.ends_with("/prepare") || ["job/state","always-drops/state"].iter().any(|end| route.ends_with(end)) { 2 } else { 1 };
            assert_eq!(count, expected, "{route}");
        }
        Ok(())
    }

    #[tokio::test]
    async fn signal_while_final_status_is_pending_prevents_save() -> Result<()> {
        let (send, receive) = tokio::sync::oneshot::channel();
        let mut signal = Box::pin(async { receive.await?; Ok(libc::SIGINT) });
        let status = async {
            send.send(()).unwrap();
            tokio::task::yield_now().await;
            Ok(json!({"phase":"completed", "locked":false}))
        };
        assert!(render_step(status, &mut signal).await?.is_none());
        Ok(())
    }

    #[tokio::test]
    async fn already_delivered_signal_wins_completion_and_save_preflight() -> Result<()> {
        let mut signal = std::future::ready(Ok(libc::SIGINT));
        assert!(render_step(std::future::ready(Ok(json!({"phase":"completed"}))), &mut signal).await?.is_none());
        let mut signal = std::future::ready(Ok(libc::SIGINT));
        assert!(render_step(std::future::ready(Ok(())), &mut signal).await?.is_none());
        let submitted = std::cell::Cell::new(false);
        let work = async { submitted.set(true); Ok(()) };
        let mut signal = std::future::ready(Ok(libc::SIGINT));
        assert!(render_step(work, &mut signal).await?.is_none());
        assert!(!submitted.get(), "a queued signal must not submit start/save just to drain it");
        Ok(())
    }
}

#[cfg(test)]
mod original_upload_tests {
    use super::*;

    #[test]
    fn a_truncated_original_does_not_send_the_multipart_terminator() {
        let file = ExactUploadReader(b"short".as_slice().take(10));
        let mut body = file.chain(b"terminator".as_slice());
        let mut written = Vec::new();
        assert_eq!(body.read_to_end(&mut written).unwrap_err().kind(), std::io::ErrorKind::UnexpectedEof);
        assert_eq!(written, b"short");
    }
}

#[cfg(test)]
mod project_directory_tests {
    use super::*;

    #[test]
    fn project_commands_name_the_directory_without_mh_json_before_opening_a_session() -> Result<()> {
        let temporary = fs::canonicalize(crate::test_support::tmp_base("project-directory-tests")?)?;
        let directory = tempfile::tempdir_in(&temporary)?;
        let root = directory.path();
        let error = project_command("render-plan", &[root.display().to_string()]).unwrap_err().to_string();
        assert!(error.starts_with(&format!("No MotionHarness project in {}: mh.json was not found.", root.display())), "{error}");
        assert!(error.contains("--project <directory>"), "{error}");
        assert!(!root.join(".mh").exists(), "a rejected directory must not receive session state");
        let output = root.join("out/clip.mov");
        assert!(project_command("render", &[root.display().to_string(), output.display().to_string()]).is_err());
        assert!(!root.join("out").exists(), "a rejected render must not create its output directory");
        for marker in ["mh.json", "vmg.json", ".mh/recovery.json", ".mh/preview.json"] {
            let project = tempfile::tempdir_in(&temporary)?;
            fs::create_dir_all(project.path().join(".mh"))?;
            fs::write(project.path().join(marker), b"{}")?;
            require_project(project.path(), "")?;
        }
        Ok(())
    }

    #[test]
    fn parameter_and_table_inputs_enforce_standard_and_pro_boundaries() -> Result<()> {
        let standard = json!({"projectType": "standard"});
        let pro = json!({"projectType": "pro"});

        assert_eq!(
            edit_input(&standard, &json!({"parameter": "title", "value": "\"Hello\""}).to_string())?,
            json!({"parameter": "title", "value": "Hello"})
        );
        assert!(edit_input(&standard, &json!({"instanceId": "root", "parameter": "title", "value": "\"Hello\""}).to_string()).is_err());
        assert!(edit_input(&standard, &json!({"parameter": "speed", "value": "1.5", "time": "0.5"}).to_string()).is_err());

        assert_eq!(
            edit_input(&pro, &json!({"instanceId": "inst-1", "parameter": "x", "value": "10", "time": "0.25"}).to_string())?,
            json!({"instanceId": "inst-1", "parameter": "x", "value": 10, "time": 0.25})
        );
        assert!(edit_input(&pro, &json!({"parameter": "x", "value": "10"}).to_string()).is_err());

        assert_eq!(
            reset_input(&standard, r#"{"parameters":[{"parameter":"title"}]}"#)?,
            json!({"parameters":[{"parameter":"title"}]})
        );
        assert!(reset_input(&standard, r#"{"parameters":[{"instanceId":"inst-1","parameter":"title"}]}"#).is_err());
        assert!(reset_input(&standard, r#"{"settings":["fps"]}"#).is_err());
        assert!(reset_input(&standard, r#"{"timings":["inst-1"]}"#).is_err());

        assert_eq!(
            reset_input(&pro, r#"{"parameters":[{"instanceId":"inst-1","parameter":"title"}]}"#)?,
            json!({"parameters":[{"instanceId":"inst-1","parameter":"title"}]})
        );
        assert_eq!(reset_input(&pro, r#"{"settings":["fps"]}"#)?, json!({"settings":["fps"]}));
        assert!(reset_input(&pro, r#"{"parameters":[{"parameter":"title"}]}"#).is_err());

        assert_eq!(
            table_input(&standard, r#"{"parameter":"data","rows":[{"id":"a","score":1}]}"#)?,
            json!({"parameter":"data","rows":[{"id":"a","score":1}]})
        );
        assert_eq!(
            table_input(&standard, r#"{"parameter":"data","text":"id\tscore\na\t1","delimiter":"\t"}"#)?,
            json!({"parameter":"data","text":"id\tscore\na\t1","delimiter":"\t"})
        );
        assert!(table_input(&standard, r#"{"instanceId":"inst-1","parameter":"data","rows":[]}"#).is_err());

        assert_eq!(
            table_input(&pro, r#"{"instanceId":"inst-1","parameter":"grid","rows":[]}"#)?,
            json!({"instanceId":"inst-1","parameter":"grid","rows":[]})
        );
        assert!(table_input(&pro, r#"{"parameter":"grid","rows":[]}"#).is_err());
        Ok(())
    }
}
