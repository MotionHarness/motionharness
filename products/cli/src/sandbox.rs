//! Agent harnesses (Codex, DSH, WorkBuddy and others) may run `mh` inside an
//! OS sandbox that blocks writes outside the workspace, loopback networking or
//! system services. Report those limits as such instead of as broken installs.
use serde::Serialize;

pub const DOCTOR_NEXT: &str = "Run `mh doctor`; it reports which directories, network access or system services are blocked and what to ask the user";

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detection {
    /// `Some(true)` only with evidence of an agent-style sandbox. Seccomp or a
    /// PID namespace alone also describe ordinary containers, so they stay signals.
    pub confined: Option<bool>,
    pub harness: Option<&'static str>,
    pub signals: Vec<String>,
    pub network_disabled: Option<bool>,
    /// `Some(false)` when the sandbox kills background processes as each
    /// command ends, so the daemon and an open Studio cannot persist.
    pub daemon_outlives_command: Option<bool>,
}

pub fn detect() -> Detection {
    let mut detection = Detection::default();
    if let Some(value) = std::env::var_os("CODEX_SANDBOX") {
        detection.harness = Some("codex");
        detection.confined = Some(true);
        detection.signals.push(format!("CODEX_SANDBOX={}", value.to_string_lossy()));
    }
    // Codex sets only this variable on Linux and Windows, and only with network access off.
    if std::env::var_os("CODEX_SANDBOX_NETWORK_DISABLED").is_some_and(|value| value == "1") {
        detection.harness = Some("codex");
        detection.confined = Some(true);
        detection.network_disabled = Some(true);
        detection.signals.push("CODEX_SANDBOX_NETWORK_DISABLED=1".into());
    }
    #[cfg(target_os = "macos")]
    if seatbelt() {
        detection.confined = Some(true);
        detection.signals.push("seatbelt".into());
    }
    #[cfg(target_os = "linux")]
    {
        let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
        let uid_map = std::fs::read_to_string("/proc/self/uid_map").unwrap_or_default();
        linux(&mut detection, &status, &uid_map);
    }
    #[cfg(windows)]
    {
        let signals = crate::platform::windows::token_confinement();
        if !signals.is_empty() { detection.confined = Some(true); }
        detection.signals.extend(signals.into_iter().map(String::from));
        if let Some((kill_on_close, breakaway)) = crate::platform::windows::job_limits() {
            detection.signals.push(format!("job(kill-on-close={kill_on_close},breakaway={breakaway})"));
            // The daemon asks to leave the Job, which only works when the Job allows it.
            if kill_on_close && !breakaway { detection.daemon_outlives_command = Some(false); }
        }
    }
    detection
}

/// Bubblewrap-style sandboxes (Codex, DSH) map only the caller's IDs into a new
/// user namespace or combine a seccomp filter with no_new_privs; containers
/// normally map the full range and leave no_new_privs off.
#[cfg(any(target_os = "linux", test))]
fn linux(detection: &mut Detection, status: &str, uid_map: &str) {
    let (mut seccomp, mut no_new_privileges, mut pid_namespace) = (false, false, false);
    for line in status.lines() {
        let mut parts = line.split_whitespace();
        match (parts.next(), parts.collect::<Vec<_>>()) {
            (Some("Seccomp:"), values) => seccomp = values == ["2"],
            (Some("NoNewPrivs:"), values) => no_new_privileges = values == ["1"],
            (Some("NSpid:"), values) => pid_namespace = values.len() > 1,
            _ => {}
        }
    }
    let user_namespace = uid_map.lines().map(str::split_whitespace).any(|mut fields| {
        fields.nth(2).and_then(|count| count.parse::<u64>().ok()).is_some_and(|count| count < 65536)
    });
    for (present, signal) in [(seccomp, "seccomp-filter"), (no_new_privileges, "no-new-privileges"), (pid_namespace, "pid-namespace"), (user_namespace, "user-namespace")] {
        if present { detection.signals.push(signal.into()); }
    }
    if user_namespace || (seccomp && no_new_privileges) {
        detection.confined = Some(true);
    }
    // Bubblewrap's PID namespace ends when the sandboxed command exits.
    if detection.confined == Some(true) && pid_namespace {
        detection.daemon_outlives_command = Some(false);
    }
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

    #[test]
    fn linux_sandboxes_differ_from_ordinary_containers() {
        let mut codex = Detection::default();
        linux(&mut codex, "NoNewPrivs:\t1\nSeccomp:\t2\nNSpid:\t4182\t2\n", "      1000       1000          1\n");
        assert_eq!(codex.confined, Some(true));
        assert_eq!(codex.daemon_outlives_command, Some(false));
        assert_eq!(codex.signals, ["seccomp-filter", "no-new-privileges", "pid-namespace", "user-namespace"]);
        let mut docker = Detection::default();
        linux(&mut docker, "NoNewPrivs:\t0\nSeccomp:\t2\nNSpid:\t4182\t1\n", "         0          0 4294967295\n");
        assert_eq!((docker.confined, docker.daemon_outlives_command), (None, None));
        let mut host = Detection::default();
        linux(&mut host, "NoNewPrivs:\t0\nSeccomp:\t0\nNSpid:\t4182\n", "         0          0 4294967295\n");
        assert!(host.signals.is_empty() && host.confined.is_none());
    }
}
