use fs2::FileExt;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const NOTICE_VERSION: u32 = 1;
pub(super) const PRODUCER_WAIT: Duration = Duration::from_millis(250);
const SETTINGS_WAIT: Duration = Duration::from_secs(12);

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct Epoch(u64);

impl Serialize for Epoch {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0.to_string())
    }
}

impl<'de> Deserialize<'de> for Epoch {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = String::deserialize(deserializer)?;
        Self::parse(&value).ok_or_else(|| serde::de::Error::custom("Expected a canonical decimal u64 epoch"))
    }
}

impl Epoch {
    pub(super) fn parse(value: &str) -> Option<Self> {
        if value.is_empty() || value.len() > 20 || value.len() > 1 && value.starts_with('0')
            || !value.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        value.parse().ok().map(Self)
    }

    fn next(self) -> io::Result<Self> {
        self.0.checked_add(1).map(Self).ok_or_else(|| io::Error::other("Telemetry policy epoch exhausted"))
    }
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct TelemetrySettings {
    pub enabled: bool,
    pub configured: bool,
    #[serde(rename = "choicePending")]
    pub choice_pending: bool,
    pub epoch: Epoch,
    pub notice: Notice,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Notice {
    pub state: &'static str,
    pub version: u32,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Policy {
    schema_version: u32,
    enabled: bool,
    epoch: Epoch,
    cli_notice_version: u32,
    studio_notice_version: u32,
}

impl Default for Policy {
    fn default() -> Self {
        Self { schema_version: 1, enabled: false, epoch: Epoch::default(), cli_notice_version: 0, studio_notice_version: 0 }
    }
}

pub(super) struct Locked {
    pub base: PathBuf,
    policy: Policy,
    _lock: File,
}

pub(super) fn lock(base: &Path, name: &str, deadline: Instant) -> io::Result<File> {
    acquire_lock(base, name, deadline, false)
}

fn acquire_lock(base: &Path, name: &str, deadline: Instant, shared: bool) -> io::Result<File> {
    let file = open_policy_lock(base, name)?;
    loop {
        let attempt = if shared { FileExt::try_lock_shared(&file) } else { file.try_lock_exclusive() };
        match attempt {
            Ok(()) => return Ok(file),
            Err(error) if crate::platform::lock_contended(&error) && Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(error) if crate::platform::lock_contended(&error) => {
                return Err(io::Error::new(io::ErrorKind::TimedOut, "Telemetry settings are busy; retry the command"));
            }
            Err(error) => return Err(error),
        }
    }
}

#[cfg(windows)]
fn open_policy_lock(base: &Path, name: &str) -> io::Result<File> {
    fn prepare<T>(path: &Path, migrate: bool, open: impl Fn() -> anyhow::Result<T>) -> io::Result<T> {
        let result = if migrate { crate::platform::windows::migrate_legacy_telemetry_owner(path, open) } else { open() };
        result.map_err(|error| io::Error::other(format!("Cannot access private telemetry storage at {}: {error:#}. Check its owner and permissions, then retry.", path.display())))
    }
    let legacy_default = std::env::var_os("MH_TELEMETRY_DATA_DIR").is_none()
        && crate::platform::user_directory("telemetry", ".mh/telemetry").is_ok_and(|default| default == base);
    prepare(base, legacy_default, || crate::platform::private_directory(base))?;
    let path = base.join(name);
    prepare(&path, legacy_default, || crate::platform::lock_file_in_private_directory(&path))
}

#[cfg(unix)]
fn open_policy_lock(base: &Path, name: &str) -> io::Result<File> {
    crate::platform::private_directory(base).map_err(io::Error::other)?;
    let path = base.join(name);
    if name == "upload.lock" {
        use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
        let file = fs::OpenOptions::new().read(true).write(true).create(true).truncate(false)
            .mode(0o600).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(&path)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() || metadata.uid() != unsafe { libc::geteuid() } || metadata.nlink() != 1 {
            return Err(io::Error::other("Invalid telemetry upload lock"));
        }
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    crate::platform::lock_file_in_private_directory(&path).map_err(io::Error::other)
}

impl Locked {
    pub fn read(base: &Path, deadline: Instant) -> io::Result<Self> {
        let lock = lock(base, "policy.lock", deadline)?;
        Self::load(base, lock, true)
    }

    pub fn producer(base: &Path, deadline: Instant) -> io::Result<Self> {
        loop {
            let lock = acquire_lock(base, "policy.lock", deadline, true)?;
            match Self::load(base, lock, false) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    drop(Self::read(base, deadline)?);
                }
                result => return result,
            }
        }
    }

    fn load(base: &Path, lock: File, initialize: bool) -> io::Result<Self> {
        let path = base.join("policy.json");
        let policy = match File::open(&path) {
            Ok(file) => {
                let mut bytes = Vec::new();
                file.take(4097).read_to_end(&mut bytes)?;
                if bytes.len() > 4096 { return Err(io::Error::other("Telemetry policy is too large; collection is paused")); }
                let policy: Policy = serde_json::from_slice(&bytes)
                    .map_err(|error| io::Error::other(format!("Invalid telemetry policy; collection is paused: {error}")))?;
                if policy.schema_version != 1 { return Err(io::Error::other("Unsupported telemetry policy; collection is paused")); }
                policy
            }
            Err(error) if initialize && error.kind() == io::ErrorKind::NotFound => {
                let policy = Policy::default();
                super::outbox::atomic_write(&path, &serde_json::to_vec(&policy)?)?;
                policy
            }
            Err(error) => return Err(error),
        };
        Ok(Self { base: base.to_owned(), policy, _lock: lock })
    }

    pub fn snapshot(&self) -> TelemetrySettings {
        TelemetrySettings {
            enabled: self.policy.enabled,
            configured: super::endpoint().is_some(),
            choice_pending: self.choice_pending(),
            epoch: self.policy.epoch,
            notice: Notice { state: if self.policy.studio_notice_version >= NOTICE_VERSION { "presented" } else { "pending" }, version: self.policy.studio_notice_version.max(NOTICE_VERSION) },
        }
    }

    fn choice_pending(&self) -> bool { !self.policy.enabled && self.policy.epoch == Epoch::default() }

    pub fn epoch(&self) -> Epoch { self.policy.epoch }
    pub fn enabled(&self) -> bool { self.policy.enabled }
    fn persist(&self) -> io::Result<()> {
        super::outbox::atomic_write(&self.base.join("policy.json"), &serde_json::to_vec(&self.policy)?)
    }
}

fn base() -> io::Result<PathBuf> {
    super::outbox::base().ok_or_else(|| io::Error::other("MotionHarness telemetry directory is unavailable"))
}

pub(crate) fn settings() -> io::Result<TelemetrySettings> {
    Ok(Locked::read(&base()?, Instant::now() + SETTINGS_WAIT)?.snapshot())
}

pub(crate) fn set_enabled(enabled: bool) -> io::Result<TelemetrySettings> {
    set_enabled_at(&base()?, enabled, false)
}

pub(crate) fn choose_initial_preference(enabled: bool) -> io::Result<TelemetrySettings> {
    set_enabled_at(&base()?, enabled, true)
}

fn set_enabled_at(base: &Path, enabled: bool, initial_choice: bool) -> io::Result<TelemetrySettings> {
    let deadline = Instant::now() + SETTINGS_WAIT;
    let _upload = lock(base, "upload.lock", deadline)?;
    let mut state = Locked::read(base, deadline)?;
    if initial_choice && (!state.choice_pending() || super::endpoint().is_none()) {
        return Ok(state.snapshot());
    }
    if enabled && !state.enabled() {
        super::outbox::clear(base).map_err(|error| io::Error::other(format!("Telemetry remains disabled; queue cleanup failed; retry: {error}")))?;
    }
    if state.enabled() != enabled || state.choice_pending() {
        state.policy.epoch = state.epoch().next()?;
        state.policy.enabled = enabled;
        state.persist()?;
    }
    if !enabled {
        super::outbox::clear(base).map_err(|error| io::Error::other(format!("Telemetry is disabled; queue cleanup failed; repeat disable: {error}")))?;
    }
    Ok(state.snapshot())
}

pub(crate) fn mark_notice_presented(version: u32) -> io::Result<TelemetrySettings> {
    if version != NOTICE_VERSION { return Err(io::Error::new(io::ErrorKind::InvalidInput, "Unsupported telemetry notice version")); }
    let mut state = Locked::read(&base()?, Instant::now() + SETTINGS_WAIT)?;
    if state.policy.studio_notice_version < version {
        state.policy.studio_notice_version = version;
        state.persist()?;
    }
    Ok(state.snapshot())
}

pub(crate) fn present_cli_notice() -> io::Result<()> {
    if super::endpoint().is_none() { return Ok(()); }
    let mut state = Locked::read(&base()?, Instant::now() + PRODUCER_WAIT)?;
    if state.policy.cli_notice_version >= NOTICE_VERSION { return Ok(()); }
    let mut stderr = io::stderr().lock();
    writeln!(stderr, "MotionHarness telemetry is {}. It uses a stable random installation ID for fixed interactions, non-text key codes, versions and error categories. Run `mh telemetry enable` to allow collection, `mh telemetry disable` to stop collection and future uploads and clear unsent events, or `mh telemetry status` to check your preference.",
        if state.enabled() { "enabled" } else { "disabled" })?;
    stderr.flush()?;
    state.policy.cli_notice_version = NOTICE_VERSION;
    state.persist()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn directory() -> tempfile::TempDir {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../.tmp/telemetry-controls/rust-owner/unit");
        fs::create_dir_all(&root).unwrap();
        let directory = tempfile::tempdir_in(root).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700)).unwrap();
        }
        crate::platform::private_directory(directory.path()).unwrap();
        directory
    }

    #[test]
    fn epochs_accept_only_canonical_decimal_u64_strings() {
        for value in ["0", "1", "18446744073709551615"] {
            let epoch = Epoch::parse(value).unwrap();
            assert_eq!(serde_json::to_string(&epoch).unwrap(), format!("\"{value}\""));
        }
        for value in ["", "00", "01", "-1", "+1", " 1", "1.0", "1e2", "18446744073709551616"] {
            assert!(Epoch::parse(value).is_none(), "{value}");
        }
        assert!(Epoch(u64::MAX).next().is_err());
        assert!(serde_json::from_str::<Epoch>("0").is_err());
    }

    #[test]
    fn toggles_are_durable_idempotent_and_preserve_identity_notices_and_upload_state() {
        let directory = directory();
        let base = directory.path();
        let mut state = Locked::read(base, Instant::now() + SETTINGS_WAIT).unwrap();
        assert!(!state.enabled());
        assert!(state.snapshot().choice_pending);
        assert_eq!(state.epoch(), Epoch(0));
        state.policy.enabled = true;
        state.policy.cli_notice_version = 1;
        state.policy.studio_notice_version = 1;
        state.persist().unwrap();
        drop(state);
        fs::write(base.join("installation-id"), "stable-original-id\n").unwrap();
        fs::write(base.join("upload-state.json"), "unchanged-backoff").unwrap();
        let outbox = base.join("outbox");
        fs::create_dir(&outbox).unwrap();
        fs::write(outbox.join("event.json"), "{}").unwrap();
        fs::write(outbox.join("event.incomplete.tmp"), "partial").unwrap();
        assert_eq!(set_enabled_at(base, true, false).unwrap().epoch, Epoch(0));
        assert_eq!(fs::read_dir(&outbox).unwrap().count(), 2);
        let disabled = set_enabled_at(base, false, false).unwrap();
        assert!(!disabled.enabled);
        assert_eq!(disabled.epoch, Epoch(1));
        assert_eq!(disabled.notice.state, "presented");
        assert_eq!(fs::read_dir(&outbox).unwrap().count(), 0);
        assert_eq!(set_enabled_at(base, false, false).unwrap().epoch, Epoch(1));
        assert_eq!(set_enabled_at(base, true, false).unwrap().epoch, Epoch(2));
        let state = Locked::read(base, Instant::now() + SETTINGS_WAIT).unwrap();
        assert_eq!(state.policy.cli_notice_version, 1);
        assert_eq!(state.policy.studio_notice_version, 1);
        assert_eq!(fs::read(base.join("installation-id")).unwrap(), b"stable-original-id\n");
        assert_eq!(fs::read(base.join("upload-state.json")).unwrap(), b"unchanged-backoff");
    }

    #[test]
    fn explicit_disable_resolves_an_initial_choice_without_enabling_collection() {
        let directory = directory();
        let base = directory.path();
        let initial = Locked::read(base, Instant::now() + SETTINGS_WAIT).unwrap().snapshot();
        assert!(initial.choice_pending);
        assert!(!initial.enabled);
        let disabled = set_enabled_at(base, false, false).unwrap();
        assert!(!disabled.choice_pending);
        assert!(!disabled.enabled);
        assert_eq!(disabled.epoch, Epoch(1));
        assert_eq!(set_enabled_at(base, false, false).unwrap().epoch, disabled.epoch);
    }

    #[test]
    fn cleanup_failure_commits_disabled_and_enable_cannot_replay_leftovers() {
        let directory = directory();
        let base = directory.path();
        let outbox = base.join("outbox");
        fs::create_dir(&outbox).unwrap();
        fs::create_dir(outbox.join("blocked.json")).unwrap();
        assert!(set_enabled_at(base, false, false).unwrap_err().to_string().contains("Telemetry is disabled"));
        assert!(!Locked::read(base, Instant::now() + SETTINGS_WAIT).unwrap().enabled());
        assert!(set_enabled_at(base, true, false).unwrap_err().to_string().contains("remains disabled"));
        assert!(!Locked::read(base, Instant::now() + SETTINGS_WAIT).unwrap().enabled());
        fs::remove_dir(outbox.join("blocked.json")).unwrap();
        assert_eq!(set_enabled_at(base, false, false).unwrap().epoch, Epoch(1));
        assert_eq!(set_enabled_at(base, true, false).unwrap().epoch, Epoch(2));
        assert!(!base.join("installation-id").exists());
    }

    #[test]
    fn malformed_policy_is_never_replaced_by_default_settings() {
        let directory = directory();
        let base = directory.path();
        let path = base.join("policy.json");
        for bytes in ["{", "{}", r#"{"schemaVersion":2,"enabled":true,"epoch":"0","cliNoticeVersion":0,"studioNoticeVersion":0}"#,
            r#"{"schemaVersion":1,"enabled":true,"epoch":"00","cliNoticeVersion":0,"studioNoticeVersion":0}"#] {
            fs::write(&path, bytes).unwrap();
            assert!(Locked::read(base, Instant::now() + SETTINGS_WAIT).is_err());
            assert!(set_enabled_at(base, true, false).is_err());
            assert!(set_enabled_at(base, false, false).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), bytes);
        }
        assert!(!base.join("installation-id").exists());
    }

    #[test]
    fn producer_policy_lock_does_not_wait_for_upload_lock() {
        let directory = directory();
        let base = directory.path();
        let _upload = lock(base, "upload.lock", Instant::now() + SETTINGS_WAIT).unwrap();
        let state = Locked::producer(base, Instant::now() + PRODUCER_WAIT).unwrap();
        assert!(!state.enabled());
        assert!(state.choice_pending());
        drop(state);
        let second = lock(base, "upload.lock", Instant::now()).unwrap_err();
        assert_eq!(second.kind(), io::ErrorKind::TimedOut);
    }

    #[test]
    fn concurrent_producers_share_policy_until_the_writer_can_commit() {
        let directory = directory();
        let base = directory.path();
        let first = Locked::producer(base, Instant::now() + PRODUCER_WAIT).unwrap();
        let second = Locked::producer(base, Instant::now() + PRODUCER_WAIT).unwrap();
        assert_eq!(first.epoch(), second.epoch());
        assert_eq!(lock(base, "policy.lock", Instant::now()).unwrap_err().kind(), io::ErrorKind::TimedOut);
        drop(first);
        assert_eq!(lock(base, "policy.lock", Instant::now()).unwrap_err().kind(), io::ErrorKind::TimedOut);
        drop(second);
        drop(lock(base, "policy.lock", Instant::now() + PRODUCER_WAIT).unwrap());
    }
}
