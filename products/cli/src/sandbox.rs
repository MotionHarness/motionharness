//! Agent harnesses (Codex, DSH, WorkBuddy and others) may run `mh` inside an
//! OS sandbox that blocks writes outside the workspace, loopback networking or
//! system services. Report those limits as such instead of as broken installs.
use serde::Serialize;

pub const DOCTOR_NEXT: &str = "Run `mh doctor`; it reports which directories, network access or system services are blocked and what to ask the user";

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detection {
    /// `Some(true)` only with direct evidence of confinement. Linux seccomp and
    /// namespaces are also used by ordinary containers, so they stay signals.
    pub confined: Option<bool>,
    pub harness: Option<&'static str>,
    pub signals: Vec<String>,
    pub network_disabled: Option<bool>,
}

pub fn detect() -> Detection {
    let mut detection = Detection::default();
    if let Some(value) = std::env::var_os("CODEX_SANDBOX") {
        detection.harness = Some("codex");
        detection.confined = Some(true);
        detection.signals.push(format!("CODEX_SANDBOX={}", value.to_string_lossy()));
    }
    if std::env::var_os("CODEX_SANDBOX_NETWORK_DISABLED").is_some_and(|value| value == "1") {
        detection.network_disabled = Some(true);
        detection.signals.push("CODEX_SANDBOX_NETWORK_DISABLED=1".into());
    }
    #[cfg(target_os = "macos")]
    if seatbelt() {
        detection.confined = Some(true);
        detection.signals.push("seatbelt".into());
    }
    #[cfg(target_os = "linux")]
    if let Ok(status) = std::fs::read_to_string("/proc/self/status") {
        for line in status.lines() {
            let mut parts = line.split_whitespace();
            match (parts.next(), parts.collect::<Vec<_>>()) {
                (Some("Seccomp:"), values) if values == ["2"] => detection.signals.push("seccomp-filter".into()),
                (Some("NoNewPrivs:"), values) if values == ["1"] => detection.signals.push("no-new-privileges".into()),
                (Some("NSpid:"), values) if values.len() > 1 => detection.signals.push("pid-namespace".into()),
                _ => {}
            }
        }
    }
    detection
}

#[cfg(target_os = "macos")]
fn seatbelt() -> bool {
    extern "C" {
        fn sandbox_check(pid: libc::pid_t, operation: *const libc::c_char, filter: libc::c_int, ...) -> libc::c_int;
    }
    // A null operation asks whether the process has any sandbox profile.
    unsafe { sandbox_check(libc::getpid(), std::ptr::null(), 0) > 0 }
}

pub fn denied_io(error: &std::io::Error) -> bool {
    matches!(error.kind(), std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::ReadOnlyFilesystem)
}

/// True when the failure chain contains an OS permission denial.
pub fn denied(error: &anyhow::Error) -> bool {
    error.is::<crate::host::daemon::LocalNetworkDenied>()
        || error.chain().any(|cause| cause.downcast_ref::<std::io::Error>().is_some_and(denied_io))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_permission_denials_anywhere_in_the_chain() {
        let error = anyhow::Error::new(std::io::Error::from(std::io::ErrorKind::PermissionDenied)).context("Open runtime lock /x");
        assert!(denied(&error));
        let error = anyhow::Error::new(std::io::Error::from(std::io::ErrorKind::NotFound)).context("Open runtime lock /x");
        assert!(!denied(&error));
        assert!(denied(&anyhow::anyhow!("connect").context(crate::host::daemon::LocalNetworkDenied)));
    }
}
