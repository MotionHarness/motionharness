use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Directory,
    Destination,
    Vmg,
    File,
}

#[derive(Deserialize, Serialize)]
struct Picker {
    kind: Kind,
    #[serde(default)]
    english: bool,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Selection {
    path: Option<PathBuf>,
}

static OPEN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

impl Picker {
    fn text<'a>(&self, zh: &'a str, en: &'a str) -> &'a str {
        if self.english {
            en
        } else {
            zh
        }
    }
}

pub(crate) async fn pick(
    input: serde_json::Value,
    cancel: &CancellationToken,
) -> Result<Selection> {
    let picker: Picker = serde_json::from_value(input).context("Invalid file picker request")?;
    let _open = OPEN.try_lock().map_err(|_| {
        anyhow::anyhow!(picker.text(
            "已有一个文件选择窗口打开，请先完成或取消选择。",
            "A file picker is already open. Complete or cancel that selection first.",
        ))
    })?;
    // AppKit requires the main thread. Own the helper's process tree so
    // closing the session also ends any Linux fallback dialog it started.
    let executable = std::env::current_exe()?;
    let unavailable = || {
        picker.text(
        "无法打开系统文件选择窗口。请确认 MotionHarness 正在本机图形桌面会话中运行。",
        "Could not open the system file picker. Make sure MotionHarness is running in a local desktop session.",
    )
    };
    let output = super::process::run(
        executable
            .to_str()
            .context("Invalid MotionHarness executable path")?,
        &[
            "--internal-file-picker".into(),
            serde_json::to_string(&picker)?,
        ],
        &std::env::current_dir()?,
        None,
        cancel,
        Duration::from_secs(175),
    )
    .await
    .map_err(|error| {
        anyhow::anyhow!(if super::process::timed_out(&error) {
            picker.text(
                "文件选择已超时，请重试。",
                "File selection timed out. Please try again.",
            )
        } else {
            unavailable()
        })
    })?;
    let selection: Selection = serde_json::from_slice(&output).with_context(unavailable)?;
    if let Some(path) = &selection.path {
        let valid = path.is_absolute()
            && match picker.kind {
                Kind::Directory => path.is_dir(),
                Kind::Vmg => {
                    path.is_file()
                        && path
                            .extension()
                            .is_some_and(|ext| ext.eq_ignore_ascii_case("vmg"))
                }
                Kind::File => path.is_file(),
                Kind::Destination => match path.symlink_metadata() {
                    Ok(_) => bail!(picker.text(
                        "这个名称已被使用，请选择新的工程名。",
                        "That name is already in use. Choose a new project name."
                    )),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                        path.parent().is_some_and(|parent| parent.is_dir())
                    }
                    Err(_) => false,
                },
            };
        if !valid {
            bail!(picker.text(
                "所选位置不可用，请重新选择。",
                "The selected location is unavailable. Choose another location."
            ));
        }
    }
    Ok(selection)
}

// RFD returns None for both cancellation and failure. Capture its errors
// inside the helper so an unavailable desktop does not look like a cancel.
struct PickerLog(AtomicBool);
static LOG: PickerLog = PickerLog(AtomicBool::new(false));
impl log::Log for PickerLog {
    fn enabled(&self, metadata: &log::Metadata<'_>) -> bool {
        // Ignore portal connection errors: a successful fallback can still
        // return None when the user cancels the dialog.
        metadata.level() == log::Level::Error
            && metadata.target() == "rfd::backend::xdg_desktop_portal"
    }
    fn log(&self, record: &log::Record<'_>) {
        if self.enabled(record.metadata()) {
            self.0.store(true, Ordering::Relaxed);
        }
    }
    fn flush(&self) {}
}

pub(crate) fn run() -> Result<()> {
    let picker: Picker = serde_json::from_str(
        &std::env::args()
            .nth(2)
            .context("File picker arguments required")?,
    )?;
    log::set_logger(&LOG)
        .map_err(|_| anyhow::anyhow!("Could not initialize file picker diagnostics"))?;
    log::set_max_level(log::LevelFilter::Error);
    #[cfg(target_os = "macos")]
    {
        use objc2::{runtime::NSObjectProtocol, sel, MainThreadMarker};
        use objc2_app_kit::{NSApplication, NSApplicationActivationPolicy};
        let app = NSApplication::sharedApplication(
            MainThreadMarker::new().context("Picker must run on the main thread")?,
        );
        app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
        // The request came from a browser click; ask for keyboard focus in
        // addition to making the panel visible. Retain support for older macOS.
        if app.respondsToSelector(sel!(activate)) {
            app.activate();
        } else {
            #[allow(deprecated)]
            app.activateIgnoringOtherApps(true);
        }
    }
    let dialog = rfd::FileDialog::new();
    let path = match picker.kind {
        Kind::Directory => dialog
            .set_title(picker.text("选择工程文件夹", "Choose a project folder"))
            .pick_folder(),
        Kind::Destination => dialog
            .set_title(picker.text(
                "选择新工程的位置和名称",
                "Choose a location and name for the new project",
            ))
            .set_file_name(picker.text("未命名工程", "Untitled Project"))
            .save_file(),
        Kind::Vmg => dialog
            .set_title(picker.text("选择 .vmg 工程文件", "Choose a .vmg project file"))
            .add_filter("MotionHarness (.vmg)", &["vmg"])
            .pick_file(),
        Kind::File => dialog
            .set_title(picker.text("选择替换文件", "Choose a replacement file"))
            .pick_file(),
    };
    if path.is_none() && LOG.0.load(Ordering::Relaxed) {
        bail!("Could not open the system file picker");
    }
    println!("{}", serde_json::to_string(&Selection { path })?);
    Ok(())
}
