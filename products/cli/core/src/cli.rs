use anyhow::{bail, Context, Result};
use clap::{Arg, ArgAction, ArgGroup, Command};
use serde_json::{json,Value};
use std::{
    ffi::OsString,
    io::Read,
    sync::atomic::{AtomicBool, Ordering},
};

static TEXT_OUTPUT: AtomicBool = AtomicBool::new(false);
pub(crate) fn text_output_enabled() -> bool {
    TEXT_OUTPUT.load(Ordering::Relaxed)
}
static MARKER_COMMAND: AtomicBool = AtomicBool::new(false);
static MARKER_REMINDER: std::sync::Mutex<Option<Value>> = std::sync::Mutex::new(None);
static STUDIO_LINK: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
pub fn set_studio_link(url: &str) {
    *STUDIO_LINK.lock().unwrap() = Some(url.to_owned());
}
pub fn set_marker_reminder(snapshot:&Value) {
    *MARKER_REMINDER.lock().unwrap() = Some(crate::marker_context::reminder(snapshot));
}
pub fn output(value: &Value) -> Result<()> {
    let mut value = value.clone();
    let reminder = MARKER_REMINDER.lock().unwrap().clone()
        .filter(|reminder| reminder["pendingCount"] != 0 || MARKER_COMMAND.load(Ordering::Relaxed));
    if value.is_object() { if let Some(reminder) = &reminder { value["userMarkers"] = reminder.clone(); } }
    let studio = STUDIO_LINK.lock().unwrap().take().filter(|_| value.is_object() && value.get("studio").is_none());
    if let Some(url) = &studio { value["studio"] = json!({"url":url}); }
    if TEXT_OUTPUT.load(Ordering::Relaxed) {
        if let Some(content) = crate::host::inspect::text(&value).or_else(||crate::skill::text(&value)).or_else(||value.get("content").and_then(Value::as_str).map(str::to_owned)) {
            println!("{content}");
            if let Some(reminder) = reminder { println!("MotionHarness user marker version: {}",serde_json::to_string(&reminder)?); }
            if let Some(url) = studio { println!("MotionHarness Studio: {url}"); }
        } else {
            println!("{}", serde_json::to_string_pretty(&value)?);
        }
    } else {
        println!("{}", serde_json::to_string(&value)?);
    }
    Ok(())
}

struct Spec {
    path: &'static str,
    command: &'static str,
    prefix: &'static str,
    fields: &'static [&'static str],
    about: &'static str,
}
fn is_flag(name: &str) -> bool {
    if matches!(name, "yes" | "purge" | "all" | "no-browser" | "first-install" | "new-attempt" | "no-open" | "no-preview-video" | "featured" | "recommended" | "reset" | "revoke") { return true; }
    matches!(name, "browser" | "local-only" | "no-install" | "check" | "contact-sheet" | "check-playback" | "list" | "no-wait" | "performance")
}
const SPECS: &[Spec] = &[
    Spec {path:"cache status",command:"cache",prefix:"status",fields:&[],about:"Show local storage and reclaimable bytes"},
    Spec {path:"cache clean",command:"cache",prefix:"clean",fields:&["--all?", "--yes?"],about:"Remove unused resources. --all also removes current caches and requires downloads on next use. --yes confirms"},
    Spec {path:"uninstall",command:"uninstall",prefix:"",fields:&["--purge?", "--yes?"],about:"Remove the npm global CLI and caches. --purge also removes user settings and credentials. --yes confirms"},
    Spec {path:"telemetry status",command:"telemetry",prefix:"status",fields:&[],about:"Read the installation-wide telemetry preference"},
    Spec {path:"telemetry disable",command:"telemetry",prefix:"disable",fields:&[],about:"Stop telemetry collection and future uploads and clear unsent events"},
    Spec {path:"telemetry enable",command:"telemetry",prefix:"enable",fields:&[],about:"Enable telemetry for future activity"},
    Spec {path:"bridge davinci sidebar-guide",command:"bridge-davinci",prefix:"sidebar-guide",fields:&["@?"],about:"Read optional sidebar setup steps and the local illustrated guide; does not modify Resolve"},
    Spec {path:"bridge davinci describe",command:"bridge-davinci",prefix:"describe",fields:&["@"],about:"Describe the installed adapter request schema; for example {operation:insert}"},
    Spec {path:"bridge davinci runtime-identity",command:"bridge-davinci",prefix:"runtime-identity",fields:&[],about:"Fingerprint the current public CLI host for immutable render verification"},
    Spec {path:"bridge davinci install",command:"bridge-davinci",prefix:"install",fields:&["--package?","--workspace?"],about:"Install or repair the optional DaVinci component; does not bundle it with the CLI"},
    Spec {path:"bridge davinci uninstall",command:"bridge-davinci",prefix:"uninstall",fields:&[],about:"Remove owned DaVinci entry resources; preserve projects and associations"},
    Spec {path:"bridge davinci doctor",command:"bridge-davinci",prefix:"doctor",fields:&["@?"],about:"Check installed component, Resolve and media dependencies"},
    Spec {path:"bridge davinci status",command:"bridge-davinci",prefix:"status",fields:&["@?"],about:"Read component connection, source bindings and active task"},
    Spec {path:"bridge davinci action prepare",command:"bridge-davinci",prefix:"action-prepare",fields:&["@"],about:"Prepare a fixed send or update target for confirmation without rendering or writing Resolve"},
    Spec {path:"bridge davinci send",command:"bridge-davinci",prefix:"send",fields:&["@"],about:"Render and send ordinary video to the current Resolve timeline"},
    Spec {path:"bridge davinci insert",command:"bridge-davinci",prefix:"insert",fields:&["@"],about:"Insert an existing validated artifact at an explicit timeline position"},
    Spec {path:"bridge davinci edit",command:"bridge-davinci",prefix:"edit",fields:&["@?"],about:"Open the selected linked MotionHarness source"},
    Spec {path:"bridge davinci update",command:"bridge-davinci",prefix:"update",fields:&["@"],about:"Render and update a binding while preserving native timeline edits"},
    Spec {path:"bridge davinci restore",command:"bridge-davinci",prefix:"restore",fields:&["@"],about:"Restore a recorded prior artifact or verified missing association metadata"},
    Spec {path:"bridge davinci relink",command:"bridge-davinci",prefix:"relink",fields:&["@"],about:"Relocate an associated source with verified identity and content"},
    Spec {path:"bridge davinci migrate",command:"bridge-davinci",prefix:"migrate",fields:&["@"],about:"Inspect or copy a legacy catalog into an empty component workspace"},
    Spec {path:"bridge davinci legacy retire mcp",command:"bridge-davinci",prefix:"legacy-retire-mcp",fields:&["@"],about:"Preview or retire one verified legacy user MCP definition using its client's supported command"},
    Spec {path:"bridge davinci legacy retire entries",command:"bridge-davinci",prefix:"legacy-retire-entries",fields:&["@"],about:"Preview or forward an owned legacy launcher with a recoverable original backup"},
    Spec {path:"bridge davinci legacy entry",command:"bridge-davinci",prefix:"legacy-entry",fields:&["@"],about:"Resolve a migrated legacy button to one verified native selection without opening or updating it"},
    Spec {path:"bridge davinci legacy preview",command:"bridge-davinci",prefix:"legacy-preview",fields:&["@"],about:"Preview recognized legacy generator conversion without changing its timeline"},
    Spec {path:"bridge davinci legacy convert",command:"bridge-davinci",prefix:"legacy-convert",fields:&["@"],about:"Convert a reviewed legacy plan only in a duplicated timeline"},
    Spec {path:"bridge davinci entry restore",command:"bridge-davinci",prefix:"entry-restore",fields:&["@?"],about:"Restore the entry when supported; preserve the source association"},
    Spec {path:"bridge davinci entry inspect",command:"bridge-davinci",prefix:"entry-inspect",fields:&["@"],about:"Read the captured clip identity and available recovery actions"},
    Spec {path:"bridge davinci entry prepare",command:"bridge-davinci",prefix:"entry-prepare",fields:&["@"],about:"Prepare an exact native target and a human-readable recovery confirmation"},
    Spec {path:"bridge davinci task",command:"bridge-davinci",prefix:"task",fields:&["@"],about:"Read a durable task by taskId or idempotencyKey"},
    Spec {path:"bridge davinci cancel",command:"bridge-davinci",prefix:"cancel",fields:&["@"],about:"Cancel the owned task without cancelling other Resolve jobs"},
    Spec {path:"bridge davinci recover",command:"bridge-davinci",prefix:"recover",fields:&["@"],about:"Read back an interrupted task before optionally resuming it"},
    Spec {path:"bridge davinci inspect",command:"bridge-davinci",prefix:"inspect",fields:&["@"],about:"Inspect a source or binding and native usage"},
    Spec {path:"bridge davinci selection",command:"bridge-davinci",prefix:"selection",fields:&["@?"],about:"Resolve the currently selected linked source"},
    Spec {path:"bridge davinci timeline",command:"bridge-davinci",prefix:"timeline",fields:&["@"],about:"Read an explicit Resolve timeline fingerprint"},
    Spec {path:"bridge davinci bind",command:"bridge-davinci",prefix:"bind",fields:&["@"],about:"Associate an editable source with a known media item"},
    Spec {path:"bridge davinci render",command:"bridge-davinci",prefix:"render",fields:&["@"],about:"Render an immutable versioned artifact"},
    Spec {path:"bridge davinci adopt",command:"bridge-davinci",prefix:"adopt",fields:&["@"],about:"Validate and adopt externally rendered media"},
    Spec {path:"bridge davinci apply",command:"bridge-davinci",prefix:"apply",fields:&["@"],about:"Apply an artifact to an explicit binding"},
    Spec {path:"bridge davinci sync",command:"bridge-davinci",prefix:"sync",fields:&["@"],about:"Update explicit versioned binding targets"},
    Spec {path:"bridge davinci duplicate",command:"bridge-davinci",prefix:"duplicate",fields:&["@"],about:"Copy editable source and optionally detach one verified timeline instance"},
    Spec {path:"hook context",command:"hook",prefix:"context",fields:&["--agent?"],about:"Read current user markers as Hook context without starting a project; accepts Hook JSON on stdin or --project"},
    Spec {path:"hook config",command:"hook",prefix:"config",fields:&["--agent"],about:"Print a configuration template for codex, claude-code or kimi-code; does not install it"},
    Spec {path:"hook install",command:"hook",prefix:"install",fields:&["--agent"],about:"Configure AI marker synchronization for this Agent; preserve existing settings and any MotionHarness opt-out"},
    Spec {path:"hook status",command:"hook",prefix:"status",fields:&[],about:"Inspect Hook availability and whether the current Hook has run"},
    Spec {path:"hook enable",command:"hook",prefix:"enable",fields:&["--agent?"],about:"Resume automatic AI marker synchronization globally or for one Agent on this machine"},
    Spec {path:"hook disable",command:"hook",prefix:"disable",fields:&["--agent?"],about:"Pause automatic AI marker synchronization globally or for one Agent; keep markers and Agent settings"},
    Spec {path:"instance delete",command:"instances/delete",prefix:"",fields:&["@"],about:"Delete instanceIds; source-owned layers become hidden pending deletion requests"},
    #[cfg(feature = "auth")]
    Spec { path:"auth login", command:"auth", prefix:"login", fields:&["--server?", "--name?", "--browser?", "--no-wait?"], about:"Authorize this CLI through the MotionHarness website; no project required" },
    #[cfg(feature = "auth")]
    Spec { path:"auth wait", command:"auth", prefix:"wait", fields:&["--server?"], about:"Resume waiting for a pending MotionHarness device authorization" },
    #[cfg(feature = "auth")]
    Spec { path:"auth status", command:"auth", prefix:"status", fields:&["--server?"], about:"Verify the current MotionHarness account and CLI credential" },
    #[cfg(feature = "auth")]
    Spec { path:"auth logout", command:"auth", prefix:"logout", fields:&["--server?"], about:"Revoke this CLI credential and cancel pending authorization" },
    #[cfg(feature = "auth")]
    Spec { path:"hub build", command:"hub", prefix:"build", fields:&["input", "--output", "--toolchain-digest?", "--no-preview-video?"], about:"Build a packed VMG into a local Hub runtime directory" },
    #[cfg(feature = "auth")]
    Spec { path:"hub submit", command:"hub", prefix:"submit", fields:&["input", "--artifacts?", "--title", "--license?", "--description?", "--attribution?", "--purpose?", "--styles?", "--template?", "--server?", "--new-attempt?", "--no-wait?"], about:"Submit a local Hub build archive for human review. Use --artifacts with the runtime output directory. Requires mh auth login" },
    #[cfg(feature = "auth")]
    Spec { path:"hub import", command:"hub", prefix:"import", fields:&["input", "--directory", "--no-open?", "--server?"], about:"Verify a fixed template version, create a separate project and open it in Studio" },
    #[cfg(feature = "auth")]
    Spec { path:"hub browse", command:"hub", prefix:"browse", fields:&["--query?", "--purpose?", "--styles?", "--featured?", "--recommended?", "--project-type?", "--sort?", "--limit?", "--covers-dir?", "--server?"], about:"Browse published Motion Hub templates with concise summaries and optional cover downloads" },
    #[cfg(feature = "auth")]
    Spec { path:"hub preview", command:"hub", prefix:"preview", fields:&["input", "--times?", "--contact-sheet?", "--columns?", "--output-dir", "--server?"], about:"Capture reference frames directly from a template's prebuilt online preview runtime" },
    #[cfg(feature = "auth")]
    Spec { path:"hub draft create", command:"publish", prefix:"create", fields:&["@"], about:"Create a resumable draft linked to an editable project directory" },
    #[cfg(feature = "auth")]
    Spec { path:"hub draft list", command:"publish", prefix:"list", fields:&["@?"], about:"List local resumable publication drafts" },
    #[cfg(feature = "auth")]
    Spec { path:"hub draft get", command:"publish", prefix:"get", fields:&["@"], about:"Read the current state of a publication draft" },
    #[cfg(feature = "auth")]
    Spec { path:"hub draft inspect", command:"publish", prefix:"inspect", fields:&["@"], about:"Check the actual size of the publication package" },
    #[cfg(feature = "auth")]
    Spec { path:"hub draft metadata", command:"publish", prefix:"metadata", fields:&["@"], about:"Save draft title, description, license, attribution, purpose, styles or target template ID" },
    #[cfg(feature = "auth")]
    Spec { path:"hub draft preview", command:"publish", prefix:"preview", fields:&["@"], about:"Reopen the exact package and verify rendered frames" },
    #[cfg(feature = "auth")]
    Spec { path:"hub draft freeze", command:"publish", prefix:"freeze", fields:&["@"], about:"Freeze the exact verified package for upload" },
    #[cfg(feature = "auth")]
    Spec { path:"hub draft submit", command:"publish", prefix:"submit", fields:&["@"], about:"Start or resume the frozen request under its original account" },
    #[cfg(feature = "auth")]
    Spec { path:"hub draft status", command:"publish", prefix:"status", fields:&["@"], about:"Refresh the server build and review status" },
    #[cfg(feature = "auth")]
    Spec { path:"hub draft retry", command:"publish", prefix:"retry", fields:&["@"], about:"Retry a failed build for the same submitted package" },
    #[cfg(feature = "auth")]
    Spec { path:"hub status", command:"hub", prefix:"status", fields:&["submission", "--server?"], about:"Show one submission's state, build phase and failure diagnostics" },
    #[cfg(feature = "auth")]
    Spec { path:"hub list", command:"hub", prefix:"list", fields:&["--server?"], about:"List your template community submissions" },
    #[cfg(feature = "auth")]
    Spec { path:"hub retry", command:"hub", prefix:"retry", fields:&["submission", "--server?", "--no-wait?"], about:"Retry a temporarily failed build with the same frozen input" },
    #[cfg(feature = "auth")]
    Spec { path:"hub cancel", command:"hub", prefix:"cancel", fields:&["submission", "--server?"], about:"Cancel a submission that is uploading, building or waiting for review" },
    #[cfg(feature = "auth")]
    Spec { path:"cloud push", command:"cloud", prefix:"push", fields:&["--server?"], about:"Build this project locally, upload the source and runtime to its private cloud space, and wait for server validation. A successful push closes every open review comment. Requires mh auth login" },
    #[cfg(feature = "auth")]
    Spec { path:"cloud share", command:"cloud", prefix:"share", fields:&["--reset?", "--revoke?", "--comments?"], about:"Create the review link (shown only once), reset or revoke it, or turn comments on or off" },
    #[cfg(feature = "auth")]
    Spec { path:"cloud pull", command:"cloud", prefix:"pull", fields:&[], about:"Write open cloud review comments as local user markers; adds, updates and removes them by comment ID" },
    #[cfg(feature = "auth")]
    Spec { path:"cloud status", command:"cloud", prefix:"status", fields:&[], about:"Show the review link, current build, open comments and whether local work is unpushed" },
    Spec {
        path: "new",
        command: "new",
        prefix: "",
        fields: &["directory", "--type?", "--sdk?", "--no-install?"],
        about: "Create a Standard browser scene",
    },
    Spec {
        path: "open",
        command: "open",
        prefix: "",
        fields: &["directory?", "--browser?", "--local-only?"],
        about: "Open/reuse a project and return Studio URLs (network access enabled unless --local-only)",
    },
    Spec {
        path: "close",
        command: "close",
        prefix: "",
        fields: &["directory?"],
        about: "Release this project session; reject busy or unsaved work",
    },
    Spec {
        path: "status",
        command: "status",
        prefix: "",
        fields: &[],
        about: "Inspect running project status without starting a session",
    },
    Spec {
        path: "pack",
        command: "pack",
        prefix: "",
        fields: &["output"],
        about: "Package current editable work without history",
    },
    Spec {
        path: "unpack",
        command: "unpack",
        prefix: "",
        fields: &["input", "directory"],
        about: "Unpack into a new directory and prepare dependencies",
    },
    Spec {
        path: "inspect",
        command: "inspect",
        prefix: "",
        fields: &["--view?", "--instance?", "--parameter?", "--query?", "--offset?", "--limit?"],
        about: "Inspect current project status, declared parameters or full state",
    },
    Spec {
        path: "preview",
        command: "preview",
        prefix: "",
        fields: &["--file?", "--time?", "--output?", "--times?", "--output-dir?", "--contact-sheet?", "--columns?", "--check-playback?"],
        about: "Capture frames or inspect audio/video files in the background; leave Studio untouched",
    },
    Spec {
        path: "render",
        command: "render",
        prefix: "",
        fields: &["output?", "@?", "--owner?", "--engine?", "--performance?"],
        about: "Export video, animated images, PNG frames or WAV in the background; wait until saved",
    },
    Spec {
        path: "render plan",
        command: "render-plan",
        prefix: "",
        fields: &["@?"],
        about: "Inspect export sampling without opening Studio",
    },
    Spec {
        path: "render status",
        command: "render-status",
        prefix: "",
        fields: &[],
        about: "Status export",
    },
    Spec {
        path: "render cancel",
        command: "render-cancel",
        prefix: "",
        fields: &[],
        about: "Cancel export",
    },
    Spec {
        path: "capabilities",
        command: "capabilities",
        prefix: "",
        fields: &[],
        about: "Discover supported operations without starting a session",
    },
    Spec {
        path: "describe",
        command: "describe",
        prefix: "",
        fields: &["operation", "instance?", "parameter?", "--type?"],
        about: "Describe a command and its input",
    },
    Spec {
        path: "project rename",
        command: "rename",
        prefix: "",
        fields: &["name"],
        about: "Project rename",
    },
    Spec {
        path: "project settings",
        command: "settings",
        prefix: "",
        fields: &["@"],
        about: "Project settings",
    },
    Spec {
        path: "project reload",
        command: "reload",
        prefix: "",
        fields: &[],
        about: "Project reload",
    },
    Spec {
        path: "project migrate file",
        command: "migrate",
        prefix: "file",
        fields: &["@"],
        about: "Project migrate file",
    },
    Spec {
        path: "project migrate rename",
        command: "migrate",
        prefix: "rename",
        fields: &["component", "from", "to"],
        about: "Project migrate rename",
    },
    Spec {
        path: "project migrate convert",
        command: "migrate",
        prefix: "convert",
        fields: &["component", "parameter", "to"],
        about: "Project migrate convert",
    },
    Spec {
        path: "project migrate drop",
        command: "migrate",
        prefix: "drop",
        fields: &["component", "parameter"],
        about: "Project migrate drop",
    },
    Spec {
        path: "project migrate reset",
        command: "migrate",
        prefix: "reset",
        fields: &["component", "parameter"],
        about: "Project migrate reset",
    },
    Spec {
        path: "project migrate accept",
        command: "migrate",
        prefix: "accept",
        fields: &["component", "parameter"],
        about: "Project migrate accept",
    },
    Spec {
        path: "param set",
        command: "edit",
        prefix: "",
        fields: &["instance", "parameter", "--value", "--time?"],
        about: "Set a saved parameter value",
    },
    Spec {
        path: "param reset",
        command: "reset",
        prefix: "",
        fields: &["@"],
        about: "Restore declared parameter defaults",
    },
    Spec {
        path: "instance timing",
        command: "timing",
        prefix: "",
        fields: &["instance", "--start?", "--duration?", "--offset?", "--time?", "--edge?", "--timeSpace?"],
        about: "Instance timing",
    },
    Spec {
        path: "instance geometry",
        command: "geometry",
        prefix: "",
        fields: &["@"],
        about: "Instance geometry",
    },
    Spec {
        path: "instance stagger",
        command: "stagger",
        prefix: "",
        fields: &["@"],
        about: "Instance stagger",
    },
    Spec {
        path: "list add",
        command: "list",
        prefix: "add",
        fields: &["owner", "parameter", "--preset?"],
        about: "List add",
    },
    Spec {
        path: "list duplicate",
        command: "list",
        prefix: "duplicate",
        fields: &["owner", "parameter", "instance"],
        about: "Duplicate a list item",
    },
    Spec {
        path: "list remove",
        command: "list",
        prefix: "remove",
        fields: &["owner", "parameter", "instance"],
        about: "List remove",
    },
    Spec {
        path: "list move",
        command: "list",
        prefix: "move",
        fields: &["owner", "parameter", "instance", "--index"],
        about: "List move",
    },
    Spec {
        path: "keyframe set",
        command: "keyframe",
        prefix: "set",
        fields: &["instance", "parameter", "--time", "--value?"],
        about: "Keyframe set",
    },
    Spec {
        path: "keyframe edit",
        command: "keyframe",
        prefix: "edit",
        fields: &["instance", "parameter", "key", "--time", "--easing?"],
        about: "Keyframe edit",
    },
    Spec {
        path: "keyframe remove",
        command: "keyframe",
        prefix: "remove",
        fields: &["instance", "parameter", "key", "--time"],
        about: "Keyframe remove",
    },
    Spec {
        path: "keyframe loop",
        command: "keyframe",
        prefix: "loop",
        fields: &["instance", "parameter", "@"],
        about: "Keyframe loop",
    },
    Spec {
        path: "keyframe list",
        command: "keyframes",
        prefix: "list",
        fields: &["--instance?", "--parameter?", "--offset?", "--limit?"],
        about: "List stable key identities with project/local times; filter before keyframe apply",
    },
    Spec {
        path: "keyframe apply",
        command: "keyframes",
        prefix: "",
        fields: &["@"],
        about: "Edit selected keys directly, including animation timing with move/scale",
    },
    Spec {
        path: "keyframe bake",
        command: "bake",
        prefix: "",
        fields: &["@"],
        about: "Convert computed motion to independent sampled keys",
    },
    Spec {
        path: "keyframe sequence",
        command: "sequence",
        prefix: "",
        fields: &["@"],
        about: "Keyframe sequence",
    },
    Spec {path:"audio config",command:"audio-config",prefix:"",fields:&["@"],about:"Edit one existing Standard audio clip in mh.json"},
    Spec {path:"audio context",command:"audio-context",prefix:"",fields:&["--instance?"],about:"Read Pro sound clips and media context; Standard declares audio in mh.json"},
    Spec {path:"marker list",command:"markers",prefix:"list",fields:&["--instance?","--kind?"],about:"Read AI markers; canvas time, position and notes take priority over hit-object hints; explicit object/parameter targets remain primary"},
    Spec {path:"marker edit",command:"markers",prefix:"edit",fields:&["@"],about:"Incrementally write, explicitly replace or delete AI markers"},
    Spec {path:"marker complete",command:"markers",prefix:"complete",fields:&["@"],about:"Confirm verified AI marker instructions with their request version and applicable retention policy"},
    Spec {
        path: "audio edit",
        command: "audio",
        prefix: "",
        fields: &["@"],
        about: "Add and edit native sound instances",
    },
    Spec {path:"time retime",command:"time-retime",prefix:"",fields:&["@"],about:"Edit clip speed segments; prefer keyframe apply for ordinary animation timing"},
    Spec {path:"time stretch",command:"time-stretch",prefix:"",fields:&["@"],about:"Stretch a content clock; use keyframe apply scale to retime editable keys"},
    Spec {
        path: "time remap",
        command: "time-remap",
        prefix: "",
        fields: &["@"],
        about: "Map media or whole-sequence time; prefer direct keys for routine animation edits",
    },
    Spec {
        path: "camera set",
        command: "camera",
        prefix: "",
        fields: &["@"],
        about: "Camera set",
    },
    Spec {
        path: "effect apply",
        command: "effects",
        prefix: "",
        fields: &["@"],
        about: "Effect apply",
    },
    Spec {
        path: "table import",
        command: "table",
        prefix: "",
        fields: &["@"],
        about: "Import rows into a declared table parameter",
    },
    Spec {
        path: "component action",
        command: "action",
        prefix: "",
        fields: &["instance", "action", "--time?"],
        about: "Component action",
    },
    Spec {
        path: "component control",
        command: "control",
        prefix: "",
        fields: &["@"],
        about: "Component control",
    },
    Spec {
        path: "history undo",
        command: "undo",
        prefix: "",
        fields: &[],
        about: "History undo",
    },
    Spec {
        path: "history redo",
        command: "redo",
        prefix: "",
        fields: &[],
        about: "History redo",
    },
    Spec {
        path: "checkpoint list",
        command: "checkpoint",
        prefix: "list",
        fields: &[],
        about: "Checkpoint list",
    },
    Spec {
        path: "checkpoint create",
        command: "checkpoint",
        prefix: "create",
        fields: &["label"],
        about: "Checkpoint create",
    },
    Spec {
        path: "checkpoint restore",
        command: "checkpoint",
        prefix: "restore",
        fields: &["id"],
        about: "Checkpoint restore",
    },
    Spec {
        path: "checkpoint gc",
        command: "checkpoint",
        prefix: "gc",
        fields: &[],
        about: "Checkpoint gc",
    },
    Spec {
        path: "checkpoint recover-work",
        command: "checkpoint",
        prefix: "recover-work",
        fields: &["directory"],
        about: "Checkpoint recover-work",
    },
    Spec {
        path: "batch",
        command: "batch",
        prefix: "",
        fields: &["@"],
        about: "Commit edits atomically",
    },
    Spec {
        path: "asset bind",
        command: "asset",
        prefix: "",
        fields: &["instance", "parameter", "file"],
        about: "Asset bind",
    },
    Spec {
        path: "asset list",
        command: "assets",
        prefix: "list",
        fields: &["@?"],
        about: "Asset list",
    },
    Spec {
        path: "asset import",
        command: "assets",
        prefix: "import",
        fields: &["file", "--label?"],
        about: "Asset import",
    },
    Spec {
        path: "asset usage",
        command: "assets",
        prefix: "usage",
        fields: &["hash"],
        about: "Asset usage",
    },
    Spec {
        path: "asset info",
        command: "assets",
        prefix: "info",
        fields: &["hash"],
        about: "Asset info",
    },
    Spec {
        path: "asset thumbnail",
        command: "assets",
        prefix: "thumbnail",
        fields: &["hash", "--output"],
        about: "Asset thumbnail",
    },
    Spec {
        path: "asset rename",
        command: "assets",
        prefix: "rename",
        fields: &["hash", "name"],
        about: "Asset rename",
    },
    Spec {
        path: "asset tags",
        command: "assets",
        prefix: "tags",
        fields: &["hash", "@"],
        about: "Asset tags",
    },
    Spec {
        path: "asset replace",
        command: "assets",
        prefix: "replace",
        fields: &["hash", "replacement"],
        about: "Asset replace",
    },
    Spec {
        path: "asset replace-file",
        command: "assets",
        prefix: "replace-file",
        fields: &["hash", "file"],
        about: "Asset replace-file",
    },
    Spec {
        path: "asset remove",
        command: "assets",
        prefix: "remove",
        fields: &["hash"],
        about: "Asset remove",
    },
    Spec {
        path: "asset device",
        command: "assets",
        prefix: "device",
        fields: &[],
        about: "Asset device",
    },
    Spec {
        path: "asset favorite",
        command: "assets",
        prefix: "favorite",
        fields: &["hash"],
        about: "Asset favorite",
    },
    Spec {
        path: "asset unfavorite",
        command: "assets",
        prefix: "unfavorite",
        fields: &["hash"],
        about: "Asset unfavorite",
    },
    Spec {
        path: "asset device-update",
        command: "assets",
        prefix: "device-update",
        fields: &["hash", "@?"],
        about: "Asset device-update",
    },
    Spec {
        path: "asset use-device",
        command: "assets",
        prefix: "use-device",
        fields: &["hash"],
        about: "Asset use-device",
    },
    Spec {
        path: "studio home",
        command: "studio-home",
        prefix: "",
        fields: &["--no-browser?", "--first-install?", "--template?"],
        about: "Open the local Studio home without an existing project",
    },
    Spec {
        path: "studio sessions",
        command: "studio",
        prefix: "list",
        fields: &[],
        about: "Studio sessions",
    },
    Spec {
        path: "studio seek",
        command: "studio",
        prefix: "seek",
        fields: &["seconds", "--client?"],
        about: "Pause and seek Studio to a time in seconds; wait for its frame",
    },
    Spec {
        path: "studio play",
        command: "studio",
        prefix: "play",
        fields: &["--client?"],
        about: "Start playback in the user's Studio for requested viewing or playback diagnostics",
    },
    Spec {
        path: "studio pause",
        command: "studio",
        prefix: "pause",
        fields: &["--client?"],
        about: "Pause playback in the connected Studio",
    },
    Spec {
        path: "studio control",
        command: "studio",
        prefix: "control",
        fields: &["@"],
        about: "Studio control",
    },
    Spec {
        path: "daemon start",
        command: "daemon",
        prefix: "start",
        fields: &[],
        about: "Daemon start",
    },
    Spec {
        path: "daemon status",
        command: "daemon",
        prefix: "status",
        fields: &[],
        about: "Daemon status",
    },
    Spec {
        path: "daemon logs",
        command: "daemon",
        prefix: "logs",
        fields: &[],
        about: "Daemon logs",
    },
    Spec {
        path: "daemon stop",
        command: "daemon",
        prefix: "stop",
        fields: &[],
        about: "Daemon stop",
    },
    Spec {
        path: "skill",
        command: "skill",
        prefix: "",
        fields: &["--name?", "--reference?", "--section?", "--symbol?", "--list?"],
        about: "Read a bundled Agent guide",
    },
    Spec {
        path: "doctor",
        command: "doctor",
        prefix: "",
        fields: &[],
        about: "Check installed tools",
    },
    Spec {
        path: "update",
        command: "update",
        prefix: "",
        fields: &["--check?", "--timeout-seconds?"],
        about: "Check or install a CLI update",
    },
    Spec {
        path: "update channel",
        command: "update",
        prefix: "channel",
        fields: &[],
        about: "Show the active software update channel",
    },
    Spec {
        path: "update channel set",
        command: "update",
        prefix: "channel set",
        fields: &["registry?", "--tag?"],
        about: "Switch software updates to a custom npm registry or dist-tag",
    },
    Spec {
        path: "update channel reset",
        command: "update",
        prefix: "channel reset",
        fields: &[],
        about: "Reset software updates to the default release channel",
    },
];

fn leaf(spec: &Spec, name: &'static str, standard: bool) -> Command {
    let mut command = Command::new(name).about(spec.about);
    for field in spec.fields {
        let optional = field.ends_with('?');
        let field = field.trim_end_matches('?');
        if field == "@" {
            command = command
                .arg(
                    Arg::new("json")
                        .long("json")
                        .value_name("JSON")
                        .help("Inline JSON payload. Windows PowerShell 5.1 and cmd can strip its double quotes; use --file there"),
                )
                .arg(
                    Arg::new("file")
                        .long("file")
                        .value_name("PATH")
                        .help("Read JSON payload from a UTF-8 file"),
                )
                .arg(
                    Arg::new("stdin")
                        .long("stdin")
                        .action(ArgAction::SetTrue)
                        .help("Read JSON payload from stdin"),
                )
                .group(
                    ArgGroup::new("payload")
                        .args(["json", "file", "stdin"])
                        .required(!optional),
                );
        } else if let Some(name) = field.strip_prefix("--") {
            let mut arg = Arg::new(name).long(name).required(!optional);
            if is_flag(name) {
                arg = arg.action(ArgAction::SetTrue);
            } else {
                arg = arg.allow_hyphen_values(true);
            }
            command = command.arg(arg);
        } else {
            let standard_key = standard && spec.path == "param set" && field == "parameter";
            let mut argument = Arg::new(field).required(!optional && !standard_key);
            if spec.path == "param set" || spec.path == "describe" {
                let offset = usize::from(spec.path == "describe");
                argument = argument.index(match field {
                    "operation" => 1,
                    "instance" => 1 + offset,
                    "parameter" => 2 + offset,
                    _ => unreachable!(),
                });
            }
            if spec.path == "describe" && field == "operation" {
                argument = argument.help("CLI command, e.g. render or \"marker complete\"");
            }
            command = command.arg(argument);
        }
    }
    if spec.path == "open" {
        command = command.mut_arg("local-only", |arg| arg.help("Restrict the entire running Studio service to loopback connections"));
    }
    if spec.path == "new" {
        command = command.mut_arg("directory", |arg| arg.help("New directory or an existing assets directory; never overwrites conflicting files"))
            .mut_arg("type", |arg| arg.value_parser(["standard", "pro"]).help("Project type (default: standard)"))
            .mut_arg("sdk", |arg| arg.help("Pro SDK version or local package; requires --type pro"))
            .mut_arg("no-install", |arg| arg.help("Skip Pro dependency installation"));
    }
    if spec.path == "render" {
        command = command.mut_arg("output", |arg| arg.help("Output .png, .mp4, .mov, .gif, .webp, .apng, .zip (PNG sequence) or .wav; relative to terminal working directory, even with --project; format follows the extension"))
            .mut_arg("owner", |arg| arg.help("Client task identifier, persisted separately from export settings"))
            .mut_arg("engine", |arg| arg.value_parser(["cef", "auto", "chromium"]).help("Override the export engine with cef, auto or chromium. By default, use managed CEF with automatic Chromium fallback for unsupported H.264 footage."))
            .mut_arg("performance", |arg| arg.help("Also record per-frame and stage timings; the result names the saved report"));
    }
    if spec.path == "preview" {
        command = command.mut_arg("file", |arg| arg.help("Read an existing audio/video file without opening a project; frame times require video"))
            .mut_arg("check-playback", |arg| arg.requires("file").help("Play the saved file to completion in an isolated, silent browser; report playback errors and dropped video frames, not listening/visual quality"))
            .mut_arg("time", |arg| arg.requires("output").conflicts_with_all(["times", "output-dir"]))
            .mut_arg("output", |arg| arg.requires("time"))
            .mut_arg("times", |arg| arg.conflicts_with_all(["time", "output"]))
            .mut_arg("output-dir", |arg| arg.requires("times"))
            .mut_arg("contact-sheet", |arg| arg.requires("times"))
            .mut_arg("columns", |arg| arg.requires("contact-sheet").help("Contact sheet columns (1–8, default 4)"))
            .group(ArgGroup::new("preview-mode").args(["file", "time", "times"]).required(true).multiple(true));
    }
    if spec.path == "cloud share" {
        command = command.mut_arg("reset", |arg| arg.help("Replace the link with a new one; the old link stops working"))
            .mut_arg("revoke", |arg| arg.help("Turn the link off; viewers lose access"))
            .mut_arg("comments", |arg| arg.value_parser(["on", "off"]).help("Allow or stop new comments; existing comments stay visible"))
            .group(ArgGroup::new("share-action").args(["reset", "revoke", "comments"]).multiple(false));
    }
    if matches!(spec.path, "studio seek" | "studio play" | "studio pause") {
        command = command.mut_arg("client", |arg| arg.help("Studio client ID from mh studio sessions; optional when one page is connected"));
        if spec.path == "studio seek" {
            command = command.mut_arg("seconds", |arg| arg.allow_hyphen_values(true).help("Finite, non-negative project time in seconds"));
        }
    }
    if spec.path == "hub preview" {
        command = command
            .mut_arg("columns", |arg| arg.requires("contact-sheet").help("Contact sheet columns (1–8, default 3)"))
            .mut_arg("times", |arg| arg.help("JSON array of project seconds; omit to sample 5 interior frames automatically"));
    }
    if spec.path == "skill" {
        let name_help = if cfg!(feature = "auth") {
            "Skill name (default: mh-author; use mh-style for template style selection)"
        } else {
            "Skill name (default: mh-author)"
        };
        command = command.mut_arg("name", |arg| arg.conflicts_with("symbol").help(name_help))
            .mut_arg("reference", |arg| arg.value_parser(crate::skill::ReferenceParser).help("Canonical guide name; use --list for names and sections"))
            .mut_arg("section", |arg| arg.help("Read one heading and its subsections; use --list for available headings"))
            .mut_arg("symbol", |arg| arg.conflicts_with_all(["name", "reference", "section", "list"]).help("Read an installed SDK symbol, e.g. TrimPath or field.table; * lists public symbols"))
            .mut_arg("list", |arg| arg.conflicts_with_all(["reference", "section", "symbol"]).help("List guide names, headings and executable commands"));
    }
    if standard {
        let hidden: &[&str] = match spec.path {
            "new" => &["type", "sdk", "no-install"],
            "inspect" => &["instance", "query"],
            "describe" => &["parameter", "type"],
            "marker list" => &["instance"],
            "param set" => &["parameter", "time"],
            "skill" => &["symbol"],
            _ => &[],
        };
        for name in hidden { command = command.mut_arg(*name, |arg| arg.hide(true)); }
        if spec.path == "marker list" { command = command.about("Read project-time AI markers, canvas positions, notes and attachments"); }
        if spec.path == "param set" {
            command = command.mut_arg("instance", |arg| arg.value_name("PARAMETER").help("Parameter key declared in mh.json"));
        }
        if spec.path == "describe" {
            command = command.mut_arg("instance", |arg| arg.value_name("PARAMETER").help("Optional Standard parameter key for param set or table import"));
        }
    }
    if let Some(help) = crate::host::capabilities::command_help(spec.path, standard) {
        command = command.after_help(help);
    }
    command
}
fn group_description(path: &str) -> &'static str {
    match path {
        #[cfg(feature = "auth")]
        "auth" => "Authorize, inspect and revoke this CLI's MotionHarness account access",
        #[cfg(feature = "auth")]
        "hub" => "Browse, preview, import and submit templates in the MotionHarness template community",
        #[cfg(feature = "auth")]
        "cloud" => "Share this project for review from a private cloud space and pull comments back as markers",
        "asset" => "Import, bind, inspect and organize original assets",
        "audio" => "Pro sound instances; Standard declares audio in mh.json",
        "camera" => "Edit the output camera",
        "checkpoint" => "Save and restore runnable source, data and originals",
        "component" => "Invoke declared actions and custom controls",
        "daemon" => "Inspect or explicitly manage the shared background host",
        "effect" => "Edit ordered effects and their parameter keys",
        "history" => "Undo or redo Studio user edits in this session",
        "instance" => "Edit instance timing, geometry and ordered starts",
        "cache" => "Inspect local storage and clean managed caches",
        "keyframe" => "Edit animation keys, selections and sampled outputs",
        "list" => "Add, duplicate, remove or reorder component-list items",
        "param" => "Set saved parameter values or restore source defaults",
        "project" => "Manage project settings, names and source-contract changes",
        "project migrate" => "Resolve pending source-contract changes explicitly",
        "studio" => "Inspect and control connected Studio views",
        "table" => "Import rows into declared data tables",
        _ => "Project operations",
    }
}

fn default_command(path: &str) -> bool {
    path == "studio home" || crate::host::capabilities::standard_action(operation_id(path))
        || matches!(path.split(' ').next().unwrap_or(path), "new" | "open" | "close" | "status" | "pack" | "unpack" | "capabilities" | "describe" | "skill" | "doctor" | "update" | "uninstall" | "cache" | "daemon" | "hook" | "auth" | "hub" | "cloud")
}

fn children(prefix: &str, standard: bool) -> Vec<Command> {
    let mut names = std::collections::BTreeSet::new();
    for spec in SPECS {
        if let Some(rest) = spec.path.strip_prefix(prefix) {
            if let Some(name) = rest.split(' ').next() {
                if !name.is_empty() {
                    names.insert(name);
                }
            }
        }
    }
    names
        .into_iter()
        .map(|name| {
            let path = format!("{prefix}{name}");
            let spec = SPECS.iter().find(|spec| spec.path == path);
            let mut command = spec.map(|spec| leaf(spec, name, standard)).unwrap_or_else(|| {
                Command::new(name)
                    .about(group_description(&path))
                    .subcommand_required(true)
                    .arg_required_else_help(true)
            });
            let nested = children(&format!("{path} "), standard);
            if !nested.is_empty() {
                command = command
                    .subcommands(nested)
                    .subcommand_precedence_over_arg(true);
            }
            let visible = SPECS.iter().any(|spec| (spec.path == path || spec.path.starts_with(&format!("{path} "))) && default_command(spec.path));
            let parent_is_default = prefix.is_empty() || SPECS.iter().any(|spec| spec.path.starts_with(prefix) && default_command(spec.path));
            command.hide(!visible && parent_is_default)
        })
        .collect()
}
pub fn describe_group(path: &str) -> Option<Value> {
    let path = path.split_whitespace().collect::<Vec<_>>().join(" ");
    if path.is_empty() || SPECS.iter().any(|spec| spec.path == path) { return None; }
    let tree = grammar();
    let mut command = &tree;
    for name in path.split(' ') {
        command = command.get_subcommands().find(|child| child.get_name() == name)?;
    }
    let commands = command.get_subcommands().filter(|child| !child.is_hide_set()).map(|child| {
        let child_path = format!("{path} {}", child.get_name());
        json!({"command":child_path,"description":child.get_about().map(ToString::to_string),
            "describe":format!("mh describe {child_path:?}"),"help":format!("mh {child_path} --help")})
    }).collect::<Vec<_>>();
    if commands.is_empty() { return None; }
    Some(json!({"command":path,"description":command.get_about().map(ToString::to_string),
        "commands":commands,"help":format!("mh {path} --help"),
        "cliInput":"Choose a subcommand below; describe it for inputs and project requirements."}))
}

pub fn grammar() -> Command { grammar_for(true) }

fn grammar_for(standard: bool) -> Command {
    let help = "Project commands use the current directory by default; sessions start on demand.\nEditing commands open the project's Studio once per working round (it ends after 30 idle minutes); preview and render stay in the background. A round's first receipt includes studio.url. Background commands release sessions without a Studio page; Studio sessions keep a 30-minute reconnect grace.\nGuide: mh skill. Pro authoring and editing: mh skill --reference pro.";
    let help = if standard { help.to_owned() } else { format!("This is a Pro project; its type and saved editable work are preserved.\n{help}") };
    let help = if crate::build_info::is_embedded() {
        help
    } else {
        format!("{help}\nDevelopment build: mh doctor reports the executable and runtime source.")
    };
    Command::new("mh").version(crate::build_info::cli_version())
        .about("MotionHarness motion graphics with Standard browser scenes")
        .after_help(help)
        .arg(Arg::new("project").long("project").global(true).value_name("DIRECTORY").help("Project directory (default: current directory)"))
        .arg(Arg::new("output-format").long("output-format").global(true).value_parser(["json", "text"]).default_value("json"))
        .subcommand_required(true).arg_required_else_help(true).subcommands(children("", true))
}

fn payload(matches: &clap::ArgMatches) -> Result<Option<String>> {
    let (text, source) = if let Some(json) = matches.get_one::<String>("json") {
        (json.clone(), "--json".to_owned())
    } else if let Some(file) = matches.get_one::<String>("file") {
        let text = std::fs::read_to_string(file)
            .with_context(|| format!("Cannot read JSON file {file}"))?;
        (text, format!("--file {file}"))
    } else if matches.get_flag("stdin") {
        let mut text = String::new();
        std::io::stdin().read_to_string(&mut text)?;
        (text, "--stdin".to_owned())
    } else {
        return Ok(None);
    };
    parse_payload(&text, &source).map(Some)
}

fn parse_payload(text: &str, source: &str) -> Result<String> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let value = serde_json::from_str::<Value>(text).map_err(|error| {
        let hint = if source == "--json" {
            " If the shell removed its quotes, as Windows PowerShell 5.1 and cmd can, write the object to a UTF-8 file and pass --file <options.json>."
        } else { "" };
        anyhow::anyhow!("Invalid JSON payload from {source}: {error}.{hint}")
    })?;
    Ok(serde_json::to_string(&value)?)
}

fn describe_arguments(raw: &[OsString]) -> Vec<OsString> {
    let mut args = raw.to_vec();
    let mut index = 1;
    while let Some(value) = args.get(index).and_then(|value| value.to_str()) {
        match value {
            "--project" | "--output-format" => index += 2,
            value if value.starts_with("--project=") || value.starts_with("--output-format=") => index += 1,
            "describe" => { index += 1; break; }
            _ => return args,
        }
    }
    while let Some(value) = args.get(index).and_then(|value| value.to_str()) {
        if matches!(value, "--project" | "--output-format" | "--type") { index += 2; }
        else if ["--project=", "--output-format=", "--type="].iter().any(|prefix| value.starts_with(prefix)) { index += 1; }
        else { break; }
    }
    let Some(first) = args.get(index).and_then(|value| value.to_str()) else { return args; };
    if SPECS.iter().any(|spec| spec.path == first) || OPERATION_PATHS.iter().any(|(id, _)| *id == first) {
        return args;
    }
    let mut path = first.to_owned();
    if !SPECS.iter().any(|spec| spec.path.starts_with(&format!("{path} "))) { return args; }
    let mut end = index + 1;
    let mut matched = None;
    while let Some(word) = args.get(end).and_then(|value| value.to_str()) {
        if word.starts_with('-') { break; }
        path.push(' ');
        path.push_str(word);
        end += 1;
        if SPECS.iter().any(|spec| spec.path == path) { matched = Some((end, path.clone())); break; }
        if !SPECS.iter().any(|spec| spec.path.starts_with(&format!("{path} "))) { break; }
        matched = Some((end, path.clone()));
    }
    if let Some((end, command)) = matched { args.splice(index..end, [OsString::from(command)]); }
    args
}

pub fn run(raw: &[OsString]) -> Result<()> {
    let args = describe_arguments(raw);
    let raw = args.as_slice();
    if raw.len() == 1 {
        let (kind, diagnostic) = crate::host::capabilities::discovery_project_type(std::path::Path::new("."));
        if let Some(diagnostic) = diagnostic { eprintln!("{diagnostic}"); }
        grammar_for(kind != "pro").print_help()?;
        return Ok(());
    }
    let parsed = match grammar().try_get_matches_from(raw) {
        Ok(parsed) => parsed,
        Err(error)
            if matches!(
                error.kind(),
                clap::error::ErrorKind::DisplayHelp | clap::error::ErrorKind::DisplayVersion
            ) =>
        {
            if error.kind() == clap::error::ErrorKind::DisplayHelp {
                let project = raw.iter().enumerate().find_map(|(index, arg)| {
                    let text = arg.to_str()?;
                    text.strip_prefix("--project=").map(std::path::PathBuf::from)
                        .or_else(|| (text == "--project").then(|| raw.get(index + 1).map(std::path::PathBuf::from)).flatten())
                }).unwrap_or_else(|| std::path::PathBuf::from("."));
                let (kind, diagnostic) = crate::host::capabilities::discovery_project_type(&project);
                if let Some(diagnostic) = diagnostic { eprintln!("{diagnostic}"); }
                if kind == "pro" {
                    let error = grammar_for(false).try_get_matches_from(raw).unwrap_err();
                    print!("{error}");
                    return Ok(());
                }
            }
            print!("{error}");
            return Ok(());
        }
        Err(error) => return Err(error.into()),
    };
    TEXT_OUTPUT.store(
        parsed
            .get_one::<String>("output-format")
            .is_some_and(|value| value == "text"),
        Ordering::Relaxed,
    );
    let mut matches = &parsed;
    let mut parts = Vec::new();
    while let Some((name, next)) = matches.subcommand() {
        parts.push(name);
        matches = next;
    }
    let path = parts.join(" ");
    if parts.first() == Some(&"skill") && parsed.value_source("output-format") == Some(clap::parser::ValueSource::DefaultValue) {
        TEXT_OUTPUT.store(true, Ordering::Relaxed);
    }
    let spec = SPECS
        .iter()
        .find(|spec| spec.path == path)
        .context("Command required")?;
    MARKER_COMMAND.store(spec.command == "markers", Ordering::Relaxed);
    if spec.command == "cache" {
        let all = spec.prefix == "clean" && matches.get_flag("all");
        if all { crate::host::storage::confirm("Clear all caches? The next launch may download rendering tools again.", matches.get_flag("yes"))?; }
        let result = crate::host::storage::command(spec.prefix, all)?;
        if text_output_enabled() {
            println!("Cache: {}\nUpdates: {}", result["cacheDirectory"].as_str().unwrap(), result["updateDirectory"].as_str().unwrap());
            for (name, size) in result["categories"].as_object().unwrap() { println!("{name}: {size} bytes"); }
            println!("Total: {} bytes\nReclaimable: {} bytes\nRemoved: {} bytes", result["totalBytes"], result["reclaimableBytes"], result["removedBytes"]);
            for path in result["skipped"].as_array().unwrap() { println!("Skipped: {path}"); }
            return Ok(());
        }
        return output(&result);
    }
    if spec.command == "uninstall" {
        let purge = matches.get_flag("purge");
        crate::host::storage::confirm(if purge { "Uninstall MotionHarness and delete shared settings, credentials and telemetry data?" } else { "Uninstall MotionHarness and clear caches?" }, matches.get_flag("yes"))?;
        return crate::host::updates::uninstall(purge);
    }
    if spec.command == "telemetry" {
        let settings = match spec.prefix {
            "status" => crate::telemetry::settings()?,
            "enable" => crate::telemetry::set_enabled(true)?,
            "disable" => crate::telemetry::set_enabled(false)?,
            _ => unreachable!(),
        };
        return output(&serde_json::to_value(settings)?);
    }
    if spec.command == "studio-home" {
        if matches.get_flag("first-install") && !crate::host::session::studio_welcome::claim_install_launch()? {
            return output(&json!({"status":if crate::host::session::studio_welcome::pending() {"automaticLaunchAlreadyHandled"} else {"alreadyAcknowledged"},"next":"Run mh studio home to open Studio."}));
        }
        let daemon = crate::host::daemon::ensure()?;
        return output(&crate::host::daemon::request(&daemon, "POST", "/daemon/home", Some(json!({
            "browser":!matches.get_flag("no-browser"),"firstInstall":matches.get_flag("first-install"),
            "template":matches.get_one::<String>("template")
        })))?);
    }
    #[cfg(feature = "auth")]
    if spec.command == "auth" { return crate::auth::command(spec.prefix, matches); }
    #[cfg(feature = "auth")]
    if spec.command == "publish" {
        let input: Value = payload(matches)?.map(|value|serde_json::from_str(&value)).transpose()?.unwrap_or_else(||json!({}));
        let daemon = crate::host::daemon::ensure()?;
        return output(&crate::host::daemon::request(&daemon, "POST", "/daemon/publication", Some(json!({"action":spec.prefix,"input":input})))?);
    }
    #[cfg(feature = "auth")]
    if spec.command == "hub" { return crate::hub::command(spec.prefix, matches); }
    let project = parsed
        .get_one::<String>("project")
        .map(String::as_str)
        .unwrap_or(".");
    #[cfg(feature = "auth")]
    if spec.command == "cloud" { return crate::cloud::command(spec.prefix, std::path::Path::new(project), matches); }
    if spec.command == "hook" {
        return match spec.prefix {
            "context" => crate::marker_context::context(parsed.get_one::<String>("project").map(String::as_str),matches.get_one::<String>("agent").map(String::as_str)),
            "config" => output(&crate::marker_context::configuration(matches.get_one::<String>("agent").unwrap())?),
            "install" => output(&crate::agent_hooks::install(matches.get_one::<String>("agent").unwrap())?),
            "status" => output(&crate::agent_hooks::status()?),
            "enable" | "disable" => output(&crate::agent_hooks::set_enabled(spec.prefix=="enable",matches.get_one::<String>("agent").map(String::as_str))?),
            _ => unreachable!(),
        };
    }
    if spec.command == "bridge-davinci" {
        let input = if spec.prefix == "install" { json!({"packagePath":matches.get_one::<String>("package"),"workspace":matches.get_one::<String>("workspace")}) }
            else if spec.fields.iter().any(|field| field.starts_with('@')) { payload(matches)?.map(|value|serde_json::from_str(&value)).transpose()?.unwrap_or_else(||json!({})) }
            else { json!({}) };
        if !input.is_object() { bail!("Bridge request must be an object"); }
        let explicit_project = parsed.get_one::<String>("project").map(std::path::Path::new);
        let project = explicit_project.or_else(|| matches!(spec.prefix, "send"|"bind").then(|| std::path::Path::new(project)));
        return output(&crate::bridge::request(spec.prefix, project, input)?);
    }
    if matches!(spec.command, "skill" | "doctor" | "update") {
        match spec.command {
            "skill" => {
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
                if let Some(symbol) = matches.get_one::<String>("symbol") {
                    return output(&crate::skill::symbol(std::path::Path::new(project), symbol, deadline)?);
                }
                let reference = matches.get_one::<crate::skill::Reference>("reference").copied();
                return output(&crate::skill::read(
                    std::path::Path::new(project),
                    matches.get_one::<String>("name").map(String::as_str),
                    reference,
                    matches.get_one::<String>("section").map(String::as_str), matches.get_flag("list"), deadline,
                )?);
            }
            "doctor" => return crate::host::doctor::run(if parsed.get_one::<String>("project").is_some() || std::path::Path::new(project).join("mh.json").is_file() { Some(std::path::Path::new(project)) } else { None }),
            "update" => {
                let json_output = !TEXT_OUTPUT.load(Ordering::Relaxed);
                return match path.as_str() {
                    "update channel" => crate::host::updates::channel_command("show", None, None, json_output),
                    "update channel set" => crate::host::updates::channel_command(
                        "set",
                        matches.get_one::<String>("registry").map(String::as_str),
                        matches.get_one::<String>("tag").map(String::as_str),
                        json_output,
                    ),
                    "update channel reset" => crate::host::updates::channel_command("reset", None, None, json_output),
                    _ => crate::host::updates::command(
                        matches.get_flag("check"),
                        json_output,
                        matches.get_one::<String>("timeout-seconds").map(String::as_str),
                    ),
                };
            }
            _ => unreachable!(),
        }
    }
    let mut values = Vec::new();
    if !spec.prefix.is_empty() {
        values.push(spec.prefix.to_owned());
    }
    for field in spec.fields {
        let field = field.trim_end_matches('?');
        if field == "@" {
            if let Some(value) = payload(matches)? {
                values.push(value);
            } else if path == "render" {
                values.push("{}".into());
            }
        } else {
            let name = field.trim_start_matches("--");
            if is_flag(name) {
                if matches.get_flag(name) {
                    values.push(format!("--{name}"));
                }
            } else if name == "reference" {
            } else if let Some(value) = matches.get_one::<String>(name) {
                if matches!(name, "sdk" | "preset") || path == "new" && name == "type" || path == "render" && matches!(name, "owner" | "engine") {
                    values.push(format!("--{name}"));
                }
                values.push(value.clone());
            }
        }
    }
    if path == "param set" {
        values = vec![serde_json::to_string(&param_set_request(matches))?];
    }
    if matches!(path.as_str(), "studio seek" | "studio play" | "studio pause") {
        let seconds = if path == "studio seek" { matches.get_one::<String>("seconds").map(String::as_str) } else { None };
        let request = studio_playback_request(spec.prefix, seconds, matches.get_one::<String>("client").map(String::as_str))?;
        values = vec!["control".into(), serde_json::to_string(&request)?];
    }
    if path == "instance timing" {
        let mut timing = serde_json::Map::new();
        for name in ["start", "duration", "offset", "time"] {
            if let Some(value) = matches.get_one::<String>(name) {
                let value = if value == "none" && name == "duration" {
                    Value::Null
                } else {
                    serde_json::Number::from_f64(
                        value
                            .parse::<f64>()
                            .with_context(|| format!("--{name} must be a number"))?,
                    )
                    .map(Value::Number)
                    .context("Expected a finite number")?
                };
                if !value.is_number() && !(name == "duration" && value.is_null()) {
                    bail!("--{name} must be a number");
                }
                timing.insert(name.into(), value);
            }
        }
        if timing.contains_key("time")||matches.get_one::<String>("edge").is_some()||matches.get_one::<String>("timeSpace").is_some(){
            if ["start","duration","offset"].iter().any(|key|timing.contains_key(*key)){bail!("Use --start/--duration/--offset or --time/--edge/--timeSpace, not both");}
            if !timing.contains_key("time"){bail!("Clip positioning requires --time");}
            timing.insert("edge".into(),json!(matches.get_one::<String>("edge").context("Clip positioning requires --edge start|end")?));
            timing.insert("timeSpace".into(),json!(matches.get_one::<String>("timeSpace").context("Clip positioning requires --timeSpace project|parent")?));
        }else if !timing.contains_key("start"){bail!("Window editing requires --start");}
        values = vec![
            matches.get_one::<String>("instance").unwrap().clone(),
            serde_json::to_string(&timing)?,
        ];
    }
    if path == "render" && matches.get_one::<String>("output").is_none() {
        bail!("An output path is required: mh render <output.png|mp4|mov|gif|webp|apng|zip|wav>");
    }
    if path == "describe" {
        let mut target = serde_json::Map::new();
        for (flag, key) in [("instance", "instanceId"), ("parameter", "parameter"), ("type", "batchType")] {
            if let Some(value) = matches.get_one::<String>(flag) {
                target.insert(key.into(), Value::String(value.clone()));
            }
        }
        let command = matches.get_one::<String>("operation").unwrap();
        target.insert("cliCommand".into(), json!(command));
        values = vec![describe_operation(command)?.to_owned(), serde_json::to_string(&target)?];
    }
    if path == "audio context" || path == "inspect" || path == "keyframe list" || path == "marker list" || path == "preview" {
        let mut options = serde_json::Map::new();
        for field in spec.fields {
            let name = field.trim_end_matches('?').trim_start_matches("--");
            if matches!(name, "contact-sheet" | "check-playback") {
                if matches.get_flag(name) { options.insert(name.into(), Value::Bool(true)); }
            } else if let Some(value) = matches.get_one::<String>(name) {
                options.insert(name.into(), Value::String(value.clone()));
            }
        }
        values = if path == "keyframe list" || path == "marker list" { vec!["list".into()] } else { vec![] };
        values.push(serde_json::to_string(&options)?);
    }
    let mut args = vec![OsString::from("mh"), OsString::from(spec.command)];
    if matches!(spec.command, "open" | "close") {
        if parsed.get_one::<String>("project").is_some()
            && matches.get_one::<String>("directory").is_some()
        {
            bail!("Use either a directory argument or --project, not both");
        }
        let directory = matches
            .get_one::<String>("directory")
            .map(String::as_str)
            .unwrap_or(project);
        args.push(directory.into());
        values.retain(|value| value.starts_with("--"));
    } else if !matches!(path.as_str(), "new" | "unpack") && spec.command != "daemon" {
        args.push(project.into());
    }
    args.extend(values.into_iter().map(OsString::from));
    if !crate::host::cli::dispatch(&args)? {
        bail!("Command handler unavailable: {path}");
    }
    Ok(())
}

fn param_set_request(matches: &clap::ArgMatches) -> Value {
    let first = matches.get_one::<String>("instance").unwrap();
    let value = matches.get_one::<String>("value").unwrap();
    let mut request = match matches.get_one::<String>("parameter") {
        Some(parameter) => json!({"instanceId":first,"parameter":parameter,"value":value}),
        None => json!({"parameter":first,"value":value}),
    };
    if let Some(time) = matches.get_one::<String>("time") {
        request["time"] = json!(time);
    }
    request
}

fn studio_playback_request(action: &str, seconds: Option<&str>, client: Option<&str>) -> Result<Value> {
    let mut operation = json!({"type":action});
    if action == "seek" {
        let time = seconds.context("Seek requires a time in seconds")?.parse::<f64>()
            .context("Seek time must be a finite, non-negative number of seconds")?;
        if !time.is_finite() || time < 0.0 { bail!("Seek time must be a finite, non-negative number of seconds"); }
        operation["time"] = json!(time);
    }
    let mut request = json!({"operation":{"type":"playback","operation":operation}});
    if let Some(client) = client {
        if client.trim().is_empty() { bail!("--client must be a non-empty Studio client ID from mh studio sessions"); }
        request["clientId"] = json!(client);
    }
    Ok(request)
}

const OPERATION_PATHS: &[(&str, &str)] = &[
    ("instances.delete", "instance delete"),
    ("assets.device", "asset device"),
    ("studio.list", "studio sessions"),
    ("assets.list", "asset list"),
    ("assets.usage", "asset usage"),
    ("assets.info", "asset info"),
    ("assets.thumbnail", "asset thumbnail"),
    ("render.plan", "render plan"),
    ("keyframes.list", "keyframe list"),
    ("inspect", "inspect"),
    ("preview", "preview"),
    ("checkpoint.list", "checkpoint list"),
    ("render.status", "render status"),
    ("render.cancel", "render cancel"),
    ("instance.rename", "batch"),
    ("visibility", "batch"),
    ("layer-order", "batch"),
    ("asset.favorite", "asset favorite"),
    ("asset.unfavorite", "asset unfavorite"),
    ("asset.device-update", "asset device-update"),
    ("asset.device-use", "asset use-device"),
    ("asset.replace-all", "asset replace-file"),
    ("camera", "camera set"),
    ("time-remap", "time remap"),
    ("time-stretch", "time stretch"),
    ("time-retime", "time retime"),
    ("audio", "audio edit"),
    ("elements", "batch"),
    ("audio.context", "audio context"),
    ("audio.config", "audio config"),
    ("markers.list", "marker list"),
    ("markers", "marker edit|marker complete"),
    ("library", "asset rename|asset tags|asset replace|asset remove"),
    ("asset.import", "asset import"),
    ("geometry", "instance geometry"),
    ("component.action", "component action"),
    ("component.control", "component control"),
    ("effects", "effect apply"),
    ("bake", "keyframe bake"),
    ("undo", "history undo"),
    ("redo", "history redo"),
    ("reset", "param reset"),
    ("sequence", "keyframe sequence"),
    ("table", "table import"),
    ("stagger", "instance stagger"),
    ("edit", "param set"),
    ("keyframe.loop", "keyframe loop"),
    ("keyframe.set", "keyframe set"),
    ("keyframe.remove", "keyframe remove"),
    ("keyframe.edit", "keyframe edit"),
    ("keyframes.selection", "keyframe apply"),
    ("list", "list add|list duplicate|list remove|list move"),
    ("timing", "instance timing"),
    ("rename", "project rename"),
    ("settings", "project settings"),
    ("asset.replace", "asset bind"),
    ("reload", "project reload"),
    ("migrate", "project migrate file|project migrate rename|project migrate convert|project migrate drop|project migrate reset|project migrate accept"),
    ("checkpoint.create", "checkpoint create"),
    ("checkpoint.restore", "checkpoint restore"),
    ("checkpoint.collect", "checkpoint gc"),
    ("checkpoint.recover-work", "checkpoint recover-work"),
    ("project.pack", "pack"),
    ("render", "render"),
    ("studio.control", "studio control"),
    ("studio.seek", "studio seek"),
    ("studio.play", "studio play"),
    ("studio.pause", "studio pause"),
    ("batch", "batch"),
];
pub fn operation_id(path: &str) -> &str {
    if OPERATION_PATHS.iter().any(|(id, _)| *id == path) {
        return path;
    }
    OPERATION_PATHS
        .iter()
        .find(|(_, paths)| paths.split('|').any(|entry| entry == path))
        .map(|(id, _)| *id)
        .unwrap_or(path)
}
fn describe_operation(path: &str) -> Result<&str> {
    let id = operation_id(path);
    if id == path && !OPERATION_PATHS.iter().any(|(known, _)| *known == path) {
        let command = path.replace('.', " ");
        if operation_id(&command) != command.as_str() {
            bail!("Unknown operation {path:?}. Use mh describe {command:?}.");
        }
    }
    Ok(id)
}
pub fn syntax_for(operation: &str) -> String {
    let paths = OPERATION_PATHS
        .iter()
        .find(|(id, _)| *id == operation)
        .map(|(_, paths)| *paths)
        .unwrap_or(operation);
    paths
        .split('|')
        .map(|path| {
            let spec = SPECS
                .iter()
                .find(|spec| spec.path == path)
                .expect("Capability must have a CLI command");
            let mut usage = spec.path.to_owned();
            for field in spec.fields {
                let optional = field.ends_with('?');
                let field = field.trim_end_matches('?');
                let argument = if field == "@" {
                    "--json <JSON> | --file <PATH> | --stdin".into()
                } else if let Some(name) = field.strip_prefix("--") {
                    if is_flag(name) {
                        field.into()
                    } else {
                        format!("--{name} <value>")
                    }
                } else {
                    format!("<{field}>")
                };
                usage.push(' ');
                if optional {
                    usage.push('[');
                }
                usage.push_str(&argument);
                if optional {
                    usage.push(']');
                }
            }
            usage.push_str(" [--project <directory>]");
            usage
        })
        .collect::<Vec<_>>()
        .join("; ")
}

pub fn project_directory(raw: &[OsString]) -> Option<std::path::PathBuf> {
    let args = describe_arguments(raw);
    let raw = args.as_slice();
    let parsed = grammar().try_get_matches_from(raw).ok()?;
    let (top, child) = parsed.subcommand()?;
    if top == "studio" && child.subcommand_name() == Some("home") { return None; }
    if matches!(top, "daemon" | "skill" | "doctor" | "update" | "bridge" | "telemetry") {
        return None;
    }
    #[cfg(feature = "auth")]
    if top == "auth" || top == "hub" {
        return None;
    }
    let mut leaf = &parsed;
    while let Some((_, child)) = leaf.subcommand() {
        leaf = child;
    }
    let directory = if matches!(top, "new" | "open" | "close" | "unpack") {
        leaf.get_one::<String>("directory")
    } else {
        None
    };
    Some(
        directory
            .or_else(|| parsed.get_one::<String>("project"))
            .map(String::as_str)
            .unwrap_or(".")
            .into(),
    )
}

#[cfg(test)]
pub(crate) fn telemetry_command_paths() -> Vec<&'static str> { SPECS.iter().map(|spec|spec.path).collect() }
pub fn command_name(raw: &[OsString]) -> Option<String> {
    let args = describe_arguments(raw);
    let raw = args.as_slice();
    if raw.len() == 2 && matches!(raw[1].to_str(), Some("--version" | "-V" | "--help" | "-h")) {
        return raw[1].to_str().map(str::to_owned);
    }
    let matches = grammar().try_get_matches_from(raw).ok()?;
    let mut current = &matches;
    let mut path = Vec::new();
    while let Some((name, next)) = current.subcommand() {
        path.push(name);
        current = next;
    }
    if path.first() == Some(&"telemetry") { None } else { Some(path.join(" ")) }
}

pub fn is_local_management(raw: &[OsString]) -> bool {
    let mut args = raw.iter().skip(1);
    while let Some(arg) = args.next() {
        let Some(arg) = arg.to_str() else { return false; };
        if matches!(arg, "--project" | "--output-format") { let _ = args.next(); continue; }
        if arg.starts_with("--project=") || arg.starts_with("--output-format=") { continue; }
        return matches!(arg, "telemetry" | "cache" | "uninstall");
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn studio_shortcuts_share_control_payload_and_validate_before_dispatch() {
        assert_eq!(studio_playback_request("seek", Some("1.125"), None).unwrap(), json!({"operation":{"type":"playback","operation":{"type":"seek","time":1.125}}}));
        for action in ["play", "pause"] {
            assert_eq!(studio_playback_request(action, None, Some("page-2")).unwrap(), json!({"clientId":"page-2","operation":{"type":"playback","operation":{"type":action}}}));
        }
        for time in ["-1", "NaN", "inf", "-inf", "1e999", "oops"] {
            let raw = ["mh", "studio", "seek", time].map(OsString::from);
            assert!(run(&raw).unwrap_err().to_string().contains("finite, non-negative"), "{time}");
        }
        assert!(studio_playback_request("seek", None, None).is_err());
        for action in ["play", "pause", "seek"] {
            assert!(studio_playback_request(action, Some("0"), Some(" ")).is_err());
        }
        for args in [vec!["mh", "studio", "seek"], vec!["mh", "studio", "play", "1"], vec!["mh", "studio", "pause", "--json", "{}"], vec!["mh", "studio", "seek", "2", "--client"]] {
            assert!(grammar().try_get_matches_from(args).is_err());
        }
    }
    #[test]
    fn grammar_is_consistent() {
        grammar().debug_assert();
    }
    #[test]
    fn development_help_preserves_the_machine_version_format() {
        let version = grammar().try_get_matches_from(["mh", "--version"]).unwrap_err();
        assert_eq!(version.kind(), clap::error::ErrorKind::DisplayVersion);
        assert_eq!(version.to_string(), format!("mh {}\n", crate::build_info::cli_version()));
        let help = grammar().try_get_matches_from(["mh", "--help"]).unwrap_err().to_string();
        assert_eq!(help.contains("Development build:"), !crate::build_info::is_embedded());
    }
    #[test]
    fn skill_references_accept_only_canonical_names() {
        use crate::skill::Reference;
        let help = grammar().try_get_matches_from(["mh", "skill", "--help"]).unwrap_err().to_string();
        for (name, expected) in [
            ("authoring", Reference::Authoring), ("editing", Reference::Editing),
            ("materials", Reference::Materials), ("audio", Reference::Audio),
            ("rendering", Reference::Rendering), ("parameters", Reference::Parameters), ("davinci", Reference::Davinci), ("time-remapping", Reference::TimeRemapping),
        ] {
            let parsed = grammar().try_get_matches_from(["mh", "skill", "--reference", name]).unwrap();
            assert_eq!(parsed.subcommand_matches("skill").unwrap().get_one::<Reference>("reference"), Some(&expected));
            assert_eq!(help.contains(name), matches!(expected, Reference::Materials | Reference::Audio | Reference::Rendering | Reference::Parameters));
            for file in [format!("{name}.md"), format!("references/{name}.md"), format!("standard/{name}.md"), format!("pro/references/{name}.md")] {
                let error = grammar().try_get_matches_from(["mh", "skill", "--reference", &file]).unwrap_err();
                assert_eq!(error.kind(), clap::error::ErrorKind::InvalidValue);
                assert!(error.to_string().contains(&format!("Use mh skill --reference {name}.")));
            }
        }
    }
    #[test]
    fn group_descriptions_share_help_visibility_and_leave_executable_commands_alone() {
        let studio = describe_group("studio").unwrap();
        let names = studio["commands"].as_array().unwrap().iter().map(|item| item["command"].as_str().unwrap()).collect::<Vec<_>>();
        assert_eq!(names, vec!["studio control", "studio home", "studio pause", "studio play", "studio seek", "studio sessions"]);
        assert!(describe_group("project migrate").unwrap()["commands"].as_array().unwrap().len() > 0);
        assert!(describe_group("keyframe").unwrap()["commands"].as_array().unwrap().len() > 0);
        let project = describe_group("project").unwrap();
        assert!(project["commands"].as_array().unwrap().iter().all(|item| item["command"] == "project rename" || item["command"] == "project reload"));
        for leaf in ["open", "pack", "preview", "studio control", "marker list"] {
            assert!(describe_group(leaf).is_none(), "{leaf}");
        }
        assert!(describe_group("missing group").is_none());
    }
    #[test]
    fn describe_uses_cli_commands_and_corrects_unrecognized_dotted_names() {
        for (input, expected) in [("render", "render"), ("project settings", "settings"), ("marker complete", "markers"), ("studio.control", "studio.control")] {
            assert_eq!(describe_operation(input).unwrap(), expected);
        }
        let error = describe_operation("project.settings").unwrap_err().to_string();
        assert!(error.contains("mh describe \"project settings\""));
        assert_eq!(describe_operation("unknown.operation").unwrap(), "unknown.operation");
        for (words, command, instance, parameter) in [
            (vec!["studio", "control"], "studio control", None, None),
            (vec!["project", "settings"], "project settings", None, None),
            (vec!["marker", "complete"], "marker complete", None, None),
            (vec!["project", "migrate"], "project migrate", None, None),
            (vec!["project", "migrate", "rename", "instance-1", "x"], "project migrate rename", Some("instance-1"), Some("x")),
            (vec!["param", "set", "instance-1", "x"], "param set", Some("instance-1"), Some("x")),
            (vec!["param set", "instance-1", "x"], "param set", Some("instance-1"), Some("x")),
            (vec!["studio.control", "instance-1", "x"], "studio.control", Some("instance-1"), Some("x")),
            (vec!["render", "plan", "x"], "render", Some("plan"), Some("x")),
            (vec!["list", "add", "x"], "list", Some("add"), Some("x")),
            (vec!["studio", "unknown"], "studio", Some("unknown"), None),
            (vec!["unknown", "control"], "unknown", Some("control"), None),
        ] {
            let raw = [vec!["mh", "--project", "describe", "describe", "--type", "edit"], words, vec!["--output-format", "json"]].concat().into_iter().map(OsString::from).collect::<Vec<_>>();
            let normalized = describe_arguments(&raw);
            let parsed = grammar().try_get_matches_from(&normalized).unwrap();
            let description = parsed.subcommand_matches("describe").unwrap();
            assert_eq!(description.get_one::<String>("operation").map(String::as_str), Some(command));
            assert_eq!(description.get_one::<String>("instance").map(String::as_str), instance);
            assert_eq!(description.get_one::<String>("parameter").map(String::as_str), parameter);
            assert_eq!(description.get_one::<String>("type").map(String::as_str), Some("edit"));
            assert_eq!(project_directory(&raw), Some(std::path::PathBuf::from("describe")));
            assert_eq!(command_name(&raw).as_deref(), Some("describe"));
        }
        for raw in [vec!["mh", "open", "describe"], vec!["mh", "--project=describe", "studio", "sessions"], vec!["mh", "describe", "--", "studio", "control"]] {
            let raw = raw.into_iter().map(OsString::from).collect::<Vec<_>>();
            assert_eq!(describe_arguments(&raw), raw);
        }
        let parsed = grammar().try_get_matches_from(["mh", "describe", "param set", "instance-1", "x"]).unwrap();
        let description = parsed.subcommand_matches("describe").unwrap();
        assert_eq!(description.get_one::<String>("operation").map(String::as_str), Some("param set"));
        assert_eq!(description.get_one::<String>("instance").map(String::as_str), Some("instance-1"));
        assert_eq!(description.get_one::<String>("parameter").map(String::as_str), Some("x"));
    }
    #[test]
    fn retired_skill_references_fail_with_the_current_entry() {
        for (old, current) in [("transactions", "editing"), ("agent-transactions", "editing"), ("authoring-contract", "authoring"), ("audio-time", "audio")] {
            for input in [old.to_owned(), format!("{old}.md"), format!("references/{old}.md")] {
                let error = grammar().try_get_matches_from(["mh", "skill", "--reference", &input]).unwrap_err();
                assert_eq!(error.kind(), clap::error::ErrorKind::InvalidValue);
                assert!(error.to_string().contains(&format!("Use mh skill --reference {current}.")));
            }
        }
        let error = grammar().try_get_matches_from(["mh", "skill", "--reference", "unknown"]).unwrap_err();
        assert_eq!(error.kind(), clap::error::ErrorKind::InvalidValue);
        assert!(error.to_string().contains("possible values: pro, materials, audio, rendering"));
    }
    #[test]
    fn marker_help_includes_descriptions_without_examples() {
        assert_eq!(operation_id("marker complete"), "markers");
        for action in ["list", "edit", "complete"] {
            let help = grammar().try_get_matches_from(["mh", "marker", action, "--help"]).unwrap_err();
            assert_eq!(help.kind(), clap::error::ErrorKind::DisplayHelp);
            let text = help.to_string();
            assert!(text.contains("requestVersion"), "{action}: {text}");
            assert!(!text.contains("--instance"), "{action}: {text}");
            let pro_text = grammar_for(false).try_get_matches_from(["mh", "marker", action, "--help"]).unwrap_err().to_string();
            assert!(pro_text.contains("requestVersion"));
            assert!(!pro_text.contains("--instance"));
        }
        let help = grammar().try_get_matches_from(["mh", "render", "--help"]).unwrap_err().to_string();
        assert!(help.contains("Examples (output path is positional; options use --json):"));
        assert!(help.contains("mh render"));
        assert!(help.contains("use --file there"));
    }
    #[test]
    fn payloads_accept_a_byte_order_mark_and_explain_stripped_quotes() {
        assert_eq!(parse_payload("\u{feff}{\"start\":1.5}\r\n", "--file options.json").unwrap(), r#"{"start":1.5}"#);
        assert_eq!(parse_payload("\u{feff}{\"start\":1.5}", "--stdin").unwrap(), r#"{"start":1.5}"#);
        let stripped = format!("{:#}", parse_payload("{start:1.5}", "--json").unwrap_err());
        assert!(stripped.starts_with("Invalid JSON payload from --json: key must be a string"), "{stripped}");
        assert!(stripped.contains("--file <options.json>"), "{stripped}");
        let file = format!("{:#}", parse_payload("{", "--file options.json").unwrap_err());
        assert!(file.starts_with("Invalid JSON payload from --file options.json:") && !file.contains("--file <"), "{file}");
        assert_eq!(crate::telemetry::error_code(&parse_payload("{start:1}", "--json").unwrap_err()), "operation_error");
    }
    #[test]
    fn account_commands_follow_the_compiled_auth_feature() {
        let enabled = cfg!(feature = "auth");
        assert_eq!(grammar().find_subcommand("auth").is_some(), enabled);
        for subcommand in ["login", "wait", "status", "logout"] {
            let raw = ["mh", "auth", subcommand].map(OsString::from);
            let parsed = grammar().try_get_matches_from(&raw);
            assert_eq!(parsed.is_ok(), enabled, "{subcommand}");
            assert_eq!(command_name(&raw).is_some(), enabled, "{subcommand}");
            assert!(project_directory(&raw).is_none());
            if !enabled {
                assert_eq!(parsed.unwrap_err().kind(), clap::error::ErrorKind::InvalidSubcommand);
            }
        }
    }
    #[test]
    fn rejects_ambiguous_payloads_and_old_commands() {
        for args in [
            vec!["mh", "camera", "set", "--json", "{}", "--stdin"],
            vec!["mh", "init", "x"],
            vec!["mh", "param", "set", "id", "x", "1"],
        ] {
            assert!(grammar().try_get_matches_from(args).is_err());
        }
    }
    #[test]
    fn project_and_named_numbers_are_global() {
        let matches = grammar()
            .try_get_matches_from([
                "mh",
                "instance",
                "timing",
                "id",
                "--start",
                "-1",
                "--offset",
                "2",
                "--project",
                "demo",
            ])
            .unwrap();
        assert_eq!(matches.get_one::<String>("project").unwrap(), "demo");
    }
    #[test]
    fn standard_parameter_and_table_commands_parse_and_filter_help_cleanly() {
        let standard = grammar().try_get_matches_from(["mh", "param", "set", "title", "--value", "\"Hello\""]).unwrap();
        let set_matches = standard.subcommand_matches("param").unwrap().subcommand_matches("set").unwrap();
        assert_eq!(param_set_request(set_matches), json!({"parameter": "title", "value": "\"Hello\""}));

        let pro = grammar().try_get_matches_from(["mh", "param", "set", "inst-1", "x", "--value", "-2.5", "--time", "0.5"]).unwrap();
        let pro_matches = pro.subcommand_matches("param").unwrap().subcommand_matches("set").unwrap();
        assert_eq!(param_set_request(pro_matches), json!({"instanceId": "inst-1", "parameter": "x", "value": "-2.5", "time": "0.5"}));

        let reset = grammar().try_get_matches_from(["mh", "param", "reset", "--json", "{\"parameters\":[{\"parameter\":\"title\"}]}"]).unwrap();
        assert!(reset.subcommand_matches("param").unwrap().subcommand_matches("reset").is_some());

        let table = grammar().try_get_matches_from(["mh", "table", "import", "--json", "{\"parameter\":\"data\",\"rows\":[]}"]).unwrap();
        assert!(table.subcommand_matches("table").unwrap().subcommand_matches("import").is_some());

        let top_help = grammar().try_get_matches_from(["mh", "--help"]).unwrap_err().to_string();
        assert!(top_help.contains("  param"));
        assert!(top_help.contains("  table"));
        assert!(!top_help.contains("  keyframe"));
        assert!(!top_help.contains("  instance"));

        let set_help = grammar().try_get_matches_from(["mh", "param", "set", "--help"]).unwrap_err().to_string();
        assert!(set_help.contains("<PARAMETER>"));
        assert!(!set_help.contains("--time"));

        let inspect_help = grammar().try_get_matches_from(["mh", "inspect", "--help"]).unwrap_err().to_string();
        assert!(inspect_help.contains("--parameter"));
        assert!(inspect_help.contains("--limit"));
        assert!(inspect_help.contains("--offset"));
        assert!(!inspect_help.contains("--instance"));
        assert!(!inspect_help.contains("--query"));

        let param_group = describe_group("param").unwrap();
        let param_names = param_group["commands"].as_array().unwrap().iter().map(|item| item["command"].as_str().unwrap()).collect::<Vec<_>>();
        assert_eq!(param_names, vec!["param reset", "param set"]);
        let table_group = describe_group("table").unwrap();
        let table_names = table_group["commands"].as_array().unwrap().iter().map(|item| item["command"].as_str().unwrap()).collect::<Vec<_>>();
        assert_eq!(table_names, vec!["table import"]);
    }
}
