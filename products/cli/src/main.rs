mod atomic_directory;
#[cfg(feature = "auth")]
mod auth;
#[cfg(feature = "auth")]
mod hub;
#[cfg(feature = "auth")]
mod hub_preview;
#[cfg(feature = "auth")]
mod hub_preview_video;
#[cfg(feature = "auth")]
mod publish;
#[cfg(feature = "auth")]
mod cloud;
mod cli;
mod bridge;
mod host;
mod platform;
mod runtime_resources;
mod sandbox;
mod media_tools;
mod skill;
mod marker_context;
mod marker_policy;
mod pro_handoff;
mod agent_hooks;
mod telemetry;

use anyhow::{bail, Result};
use std::{
    sync::atomic::{AtomicI32, Ordering},
    time::Instant,
};
static INTERRUPTED: AtomicI32 = AtomicI32::new(0);

fn check_cancel(deadline: Instant) -> Result<()> {
    if INTERRUPTED.load(Ordering::Relaxed) != 0 {
        bail!("Operation cancelled");
    }
    if Instant::now() >= deadline {
        return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "Operation timed out").into());
    }
    Ok(())
}
fn bridge_path(deadline: Instant) -> Result<std::path::PathBuf> {
    runtime_resources::bridge(deadline)
}
fn run() -> Result<()> {
    let raw: Vec<_> = std::env::args_os().collect();
    cli::run(&raw)
}

fn main() {
    if std::env::args_os().nth(1).is_some_and(|arg| arg == "--internal-software-update-guard") {
        let result = (|| -> Result<()> {
            let _lease = bridge::cli_update_lease()?;
            use std::io::{Read, Write};
            println!("ready"); std::io::stdout().flush()?;
            let mut buffer = [0u8; 1]; while std::io::stdin().read(&mut buffer)? != 0 {}
            Ok(())
        })();
        if let Err(error) = result { eprintln!("{error:#}"); std::process::exit(1); }
        return;
    }
    if std::env::args_os().nth(1).is_some_and(|arg| arg == "--internal-software-update-health") {
        match runtime_resources::locate(Instant::now() + std::time::Duration::from_secs(120)) {
            Ok(_) => println!("{}", serde_json::json!({"ok":true,"version":env!("CARGO_PKG_VERSION")})),
            Err(error) => { eprintln!("{error:#}"); std::process::exit(1); }
        }
        return;
    }
    if std::env::args_os().nth(1).is_some_and(|arg| arg == "--internal-bridge-compatibility") {
        match bridge::compatibility_report() {
            Ok(report) => println!("{report}"),
            Err(error) => { eprintln!("{error:#}"); std::process::exit(1); }
        }
        return;
    }
    #[cfg(windows)]
    if let Err(error)=platform::windows::isolate_standard_handles() { eprintln!("{error:#}");std::process::exit(1); }
    if std::env::args_os().nth(1).is_some_and(|arg| arg == "--internal-file-picker") {
        if let Err(error) = host::file_picker::run() { eprintln!("{error:#}"); std::process::exit(1); }
        return;
    }
    #[cfg(unix)]
    if std::env::args_os().nth(1).is_some_and(|arg| arg == "--internal-bridge-worker") {
        let result = bridge::run_worker(&std::env::args_os().skip(2).collect::<Vec<_>>());
        match result { Ok(code) => std::process::exit(code), Err(error) => { eprintln!("Bridge worker: {error:#}"); std::process::exit(1); } }
    }
    if std::env::args_os().nth(1).is_some_and(|arg| arg == "--internal-process-guard") {
        let result = host::process_guard::run(&std::env::args_os().skip(2).collect::<Vec<_>>());
        match result { Ok(code) => std::process::exit(code), Err(error) => { eprintln!("Process guard: {error:#}"); std::process::exit(1); } }
    }
    if std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--internal-daemon")
    {
        let result = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .map_err(anyhow::Error::from)
            .and_then(|runtime| runtime.block_on(host::daemon::serve()));
        if let Err(error) = result {
            eprintln!("{error:#}");
            std::process::exit(if error.is::<host::daemon::LocalNetworkDenied>() {
                host::daemon::LOCAL_NETWORK_DENIED_EXIT
            } else {
                1
            });
        }
        return;
    }
    // Hook commands do not start update checks or a project host.
    let args: Vec<_> = std::env::args_os().collect();
    if args.windows(3).any(|parts| parts[0] == "studio" && parts[1] == "home" && parts[2] == "--first-install") {
        if let Err(error) = cli::run(&args) { eprintln!("{error:#}"); std::process::exit(1); }
        return;
    }
    if cli::is_telemetry_management(&args) {
        if let Err(error) = cli::run(&args) {
            eprintln!("{}", serde_json::json!({"error":format!("{error:#}")}));
            std::process::exit(1);
        }
        return;
    }
    if args.windows(2).any(|pair| pair[0] == "hook" && matches!(pair[1].to_str(), Some("context" | "config" | "install" | "status" | "enable" | "disable"))) {
        let management=args.windows(2).any(|pair|pair[0]=="hook"&&matches!(pair[1].to_str(),Some("install"|"enable"|"disable")));
        if management {let _ = telemetry::present_cli_notice();telemetry::begin_cli();telemetry::record_first_run();}
        let result=cli::run(&args);
        if management {telemetry::start_uploader();}
        if let Err(error) = result { eprintln!("{error:#}"); std::process::exit(1); }
        return;
    }
    if std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--internal-telemetry-upload")
    {
        telemetry::run_uploader();
        return;
    }
    #[cfg(windows)]
    if let Err(error)=platform::windows::watch_wrapper() { eprintln!("{error:#}");std::process::exit(1); }
    let _ = telemetry::present_cli_notice();
    telemetry::begin_cli();
    telemetry::record_first_run();
    let notifier = host::updates::Notifier::start(&std::env::args().skip(1).collect::<Vec<_>>());
    let tracked_command = telemetry::command_name();
    let tracked = tracked_command.is_some();
    let command = tracked_command.unwrap_or_default();
    let operation = telemetry::operation_id();
    let started = Instant::now();
    // Only the outcome is recorded; it carries the operation ID that child events reference.
    let result = run();
    if let Err(error) = &result { telemetry::command_failure(error,error.downcast_ref::<host::updates::Interrupted>().map(|error|128+error.signal).unwrap_or(1)); }
    if command == "preview" {
        telemetry::record_cli_event(if result.is_ok() { "preview.completed" } else { "preview.failed" }, "preview", Some(started.elapsed().as_millis() as u64));
    }
    drop(notifier);
    if tracked {
        telemetry::record_command(
            if result.is_ok() {
                "command.completed"
            } else {
                "command.failed"
            },
            &command,
            operation,
            started.elapsed().as_millis() as u64,
        );
    }
    if let Err(error) = result {
        if !tracked && !format!("{error:#}").starts_with("Unknown command") {
            telemetry::record_runtime_failure(&error);
        }
        telemetry::start_uploader();
        #[cfg(feature = "auth")]
        if let Some(failure) = error.downcast_ref::<auth::Failure>() {
            eprintln!("{}", serde_json::json!({"error":failure.code,"message":failure.message}));
            std::process::exit(1);
        }
        #[cfg(feature = "auth")]
        if let Some(failure) = error.downcast_ref::<hub::Failure>() {
            let mut report = serde_json::json!({"error":failure.code,"message":failure.message});
            if let Some(next) = &failure.next { report["next"] = serde_json::json!(next); }
            eprintln!("{report}");
            std::process::exit(1);
        }
        if error
            .downcast_ref::<host::updates::ReportedFailure>()
            .is_none()
        {
            if let Some(failure) = error.downcast_ref::<bridge::Failure>() {
                eprintln!("{}", failure.0);
            } else if let Some(failure) = error.downcast_ref::<host::preview::Failure>() {
                eprintln!("{}", failure.report);
            } else if let Some(failure) = error.downcast_ref::<host::errors::StudioOpenFailure>() {
                if cli::text_output_enabled() {
                    eprintln!("{}", failure.text());
                } else {
                    eprintln!("{}", serde_json::json!(failure));
                }
            } else if error.is::<host::doctor::Unready>() {
                // The report on stdout already explains the result.
            } else if sandbox::denied(&error) {
                eprintln!("{}", serde_json::json!({"error": format!("{error:#}"), "errorCode": "permission_denied", "next": sandbox::DOCTOR_NEXT}));
            } else {
                eprintln!("{}", serde_json::json!({"error": format!("{error:#}")}));
            }
        }
        std::process::exit(
            error
                .downcast_ref::<host::updates::Interrupted>()
                .map(|error| 128 + error.signal)
                .or_else(|| error.downcast_ref::<host::doctor::Unready>().map(host::doctor::Unready::exit_code))
                .unwrap_or(1),
        );
    }
    telemetry::start_uploader();
}
