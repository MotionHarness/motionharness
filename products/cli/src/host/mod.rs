//! Native, user-scoped project host. Node handles transient compilation and SDK declaration queries.
pub mod archive;
pub mod audio_layout;
pub mod assets;
pub mod browser;
pub mod build;
pub mod capabilities;
pub mod checkpoints;
pub mod cli;
mod command_hints;
pub mod daemon;
pub mod device_assets;
pub mod doctor;
pub mod errors;
pub(crate) mod file_picker;
pub mod domain;
pub mod exports;
pub mod encoders;
mod export_performance;
pub mod files;
pub mod inspect;
pub mod process;
mod project_entries;
pub mod preview;
#[cfg(unix)]
pub mod process_guard;
#[cfg(windows)]
#[path = "process_guard_windows.rs"]
pub mod process_guard;
mod scaffold;
pub mod recovery;
pub mod session;
pub mod studio;
pub mod software_updates;
pub mod updates;
pub mod workspace;
