use crate::{
    archive::{
        extract_archive_file, parse_checksums, sha256_file_cancellable, ArchiveFormat, Checksum,
    },
    fs_util,
    paths::{same_path, CorruptPolicy, StoragePolicy},
    receipt::{
        build_receipt_from_dir, receipt_path, verify_receipt, write_receipt, AssetReceipt,
        RECEIPT_FILENAME,
    },
};
use anyhow::{anyhow, bail, Context, Result};
use http_content_range::ContentRange;
use std::{
    ffi::OsStr,
    fmt,
    fs::{self, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

const IO_CHUNK_BYTES: usize = 64 * 1024;
const PROGRESS_STEP_BYTES: u64 = 256 * 1024;
const PROGRESS_STEP_INTERVAL: Duration = Duration::from_millis(100);

#[derive(Debug)]
pub enum AssetError {
    Cancelled,
    Disabled(String),
    Io(io::Error),
    Other(anyhow::Error),
}

impl fmt::Display for AssetError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Cancelled => f.write_str("Managed asset operation cancelled"),
            Self::Disabled(message) => f.write_str(message),
            Self::Io(err) => err.fmt(f),
            Self::Other(err) => write!(f, "{err:#}"),
        }
    }
}

impl std::error::Error for AssetError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io(err) => Some(err),
            Self::Other(err) => Some(err.root_cause()),
            _ => None,
        }
    }
}

impl From<io::Error> for AssetError {
    fn from(err: io::Error) -> Self {
        Self::Io(err)
    }
}

impl From<anyhow::Error> for AssetError {
    fn from(err: anyhow::Error) -> Self {
        Self::Other(err)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AssetStatus {
    NotInstalled,
    Downloading {
        downloaded_bytes: u64,
        total_bytes: Option<u64>,
    },
    Installing,
    Ready {
        dir: PathBuf,
    },
    Failed {
        error: String,
    },
}

impl AssetStatus {
    pub fn is_active(&self) -> bool {
        matches!(self, Self::Downloading { .. } | Self::Installing)
    }

    pub fn fraction(&self) -> Option<f32> {
        match *self {
            Self::Downloading {
                downloaded_bytes,
                total_bytes: Some(total),
            } if total > 0 => {
                Some((downloaded_bytes as f64 / total as f64).clamp(0.0, 1.0) as f32)
            }
            Self::Installing => Some(1.0),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DownloadSource {
    pub url: String,
    pub checksum: Checksum,
}

#[derive(Clone, Debug)]
pub struct AssetSpec {
    pub category: String,
    pub entry_name: String,
    pub sources: Vec<DownloadSource>,
    pub format: ArchiveFormat,
    pub strip_prefix: String,
    pub expected_size: Option<u64>,
    pub max_bytes: u64,
    pub timeout: Duration,
    pub allowed_files: Option<Vec<String>>,
    pub expected_file_sha256s: Option<Vec<(String, String)>>,
    pub user_agent: String,
}

impl AssetSpec {
    pub fn pinned_archive_sha256(&self) -> Option<&str> {
        self.sources.iter().find_map(|source| match &source.checksum {
            Checksum::Sha256(digest) => Some(digest.as_str()),
            Checksum::ChecksumsFile { .. } => None,
        })
    }

    pub fn part_file_path(&self, category_dir: &Path) -> PathBuf {
        category_dir.join(format!(
            ".{}.{}.part",
            self.entry_name,
            self.format.extension()
        ))
    }

    pub fn lock_file_path(&self, category_dir: &Path) -> PathBuf {
        category_dir.join(format!(".{}.lock", self.entry_name))
    }
}

#[allow(deprecated)]
fn tls_config() -> ureq::tls::TlsConfig {
    ureq::tls::TlsConfig::builder()
        .provider(ureq::tls::TlsProvider::Rustls)
        .root_certs(ureq::tls::RootCerts::WebPki)
        .unversioned_rustls_crypto_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .build()
}

fn build_http_agent(read_timeout: Duration) -> ureq::Agent {
    ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .tls_config(tls_config())
            .http_status_as_error(false)
            .timeout_resolve(Some(Duration::from_secs(15)))
            .timeout_connect(Some(Duration::from_secs(20)))
            .timeout_recv_response(Some(read_timeout.min(Duration::from_secs(30))))
            .timeout_per_read(Some(read_timeout.min(Duration::from_secs(30))))
            .timeout_recv_body(None)
            .build(),
    )
}

pub fn fetch_bytes(url: &str, timeout: Duration, max_bytes: u64) -> Result<Vec<u8>> {
    let agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .tls_config(tls_config())
            .timeout_resolve(Some(Duration::from_secs(15)))
            .timeout_connect(Some(Duration::from_secs(15)))
            .timeout_global(Some(timeout))
            .build(),
    );
    let mut response = agent
        .get(url)
        .call()
        .with_context(|| format!("Failed to download managed asset from {url}"))?;
    let mut bytes = Vec::new();
    response
        .body_mut()
        .as_reader()
        .take(max_bytes + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max_bytes {
        bail!("Downloaded managed asset from {url} exceeds {max_bytes} byte limit");
    }
    Ok(bytes)
}

pub fn parse_content_range(header: &str) -> Option<(u64, u64, Option<u64>)> {
    match ContentRange::parse(header.trim())? {
        ContentRange::Bytes(range) => Some((
            range.first_byte,
            range.last_byte,
            Some(range.complete_length),
        )),
        ContentRange::UnboundBytes(range) => Some((range.first_byte, range.last_byte, None)),
        _ => None,
    }
}

fn check_deadline_and_cancel(
    deadline: Option<Instant>,
    cancel: &AtomicBool,
    check_cancel: &impl Fn() -> Result<()>,
) -> Result<(), AssetError> {
    if cancel.load(Ordering::Relaxed) {
        return Err(AssetError::Cancelled);
    }
    check_cancel()?;
    if let Some(limit) = deadline {
        if Instant::now() >= limit {
            return Err(AssetError::Other(anyhow!(
                "Managed asset operation timed out"
            )));
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn download_file_resumable(
    part_path: &Path,
    url: &str,
    expected_sha256: &str,
    expected_size: Option<u64>,
    max_bytes: u64,
    timeout: Duration,
    user_agent: &str,
    deadline: Option<Instant>,
    cancel: &AtomicBool,
    check_cancel: &impl Fn() -> Result<()>,
    on_status: &mut dyn FnMut(AssetStatus),
) -> Result<(), AssetError> {
    let agent = build_http_agent(timeout);
    let mut allow_fresh_retry = true;

    loop {
        check_deadline_and_cancel(deadline, cancel, check_cancel)?;
        let mut existing_len = fs::metadata(part_path).map(|m| m.len()).unwrap_or(0);
        if let Some(exp_size) = expected_size {
            if existing_len > exp_size {
                let _ = fs::remove_file(part_path);
                existing_len = 0;
            } else if existing_len == exp_size {
                let digest = sha256_file_cancellable(part_path, cancel)?;
                if digest.eq_ignore_ascii_case(expected_sha256) {
                    on_status(AssetStatus::Downloading {
                        downloaded_bytes: existing_len,
                        total_bytes: Some(exp_size),
                    });
                    return Ok(());
                }
                let _ = fs::remove_file(part_path);
                existing_len = 0;
            }
        } else if existing_len > max_bytes {
            let _ = fs::remove_file(part_path);
            existing_len = 0;
        }

        let mut req = agent
            .get(url)
            .header("Accept-Encoding", "identity")
            .header("User-Agent", user_agent);
        if existing_len > 0 {
            req = req.header("Range", &format!("bytes={existing_len}-"));
        }

        let mut response = req.call().map_err(|err| {
            AssetError::Other(anyhow!("Failed to request managed asset from {url}: {err}"))
        })?;
        let status = response.status().as_u16();

        if status == 416 && existing_len > 0 && allow_fresh_retry {
            allow_fresh_retry = false;
            let _ = fs::remove_file(part_path);
            continue;
        }

        let (mut file, mut downloaded, total_bytes) = match status {
            206 => {
                let content_range = response
                    .headers()
                    .get("content-range")
                    .and_then(|v| v.to_str().ok())
                    .ok_or_else(|| {
                        AssetError::Other(anyhow!(
                            "Server returned HTTP 206 without Content-Range header for {url}"
                        ))
                    })?;
                let Some((start, _end, total)) = parse_content_range(content_range) else {
                    if allow_fresh_retry {
                        allow_fresh_retry = false;
                        let _ = fs::remove_file(part_path);
                        continue;
                    }
                    return Err(AssetError::Other(anyhow!(
                        "Invalid Content-Range header from {url}: {content_range}"
                    )));
                };
                if start != existing_len {
                    if allow_fresh_retry {
                        allow_fresh_retry = false;
                        let _ = fs::remove_file(part_path);
                        continue;
                    }
                    return Err(AssetError::Other(anyhow!(
                        "Resumed download offset mismatch for {url}: expected {existing_len}, got {start}"
                    )));
                }
                if let (Some(exp), Some(tot)) = (expected_size, total) {
                    if exp != tot {
                        let _ = fs::remove_file(part_path);
                        return Err(AssetError::Other(anyhow!(
                            "Remote asset size mismatch for {url}: expected {exp} bytes, got {tot} bytes"
                        )));
                    }
                }
                let file = OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(part_path)?;
                (file, existing_len, total.or(expected_size))
            }
            200 => {
                let content_len = response
                    .headers()
                    .get("content-length")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.trim().parse::<u64>().ok());
                if let (Some(exp), Some(len)) = (expected_size, content_len) {
                    if exp != len {
                        let _ = fs::remove_file(part_path);
                        return Err(AssetError::Other(anyhow!(
                            "Remote asset size mismatch for {url}: expected {exp} bytes, got {len} bytes"
                        )));
                    }
                }
                let file = OpenOptions::new()
                    .create(true)
                    .write(true)
                    .truncate(true)
                    .open(part_path)?;
                (file, 0u64, content_len.or(expected_size))
            }
            code => {
                return Err(AssetError::Other(anyhow!(
                    "Downloading managed asset from {url} returned HTTP {code}"
                )));
            }
        };

        let size_limit = expected_size
            .map(|n| n.min(max_bytes))
            .unwrap_or(max_bytes);
        on_status(AssetStatus::Downloading {
            downloaded_bytes: downloaded,
            total_bytes,
        });

        let mut reader = response.body_mut().as_reader();
        let mut buf = vec![0u8; IO_CHUNK_BYTES];
        let mut last_reported_bytes = downloaded;
        let mut last_reported_at = Instant::now();

        loop {
            check_deadline_and_cancel(deadline, cancel, check_cancel)?;
            let read = match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(err) => {
                    let _ = file.flush();
                    return Err(AssetError::Other(anyhow!(
                        "Download interrupted for {url}: {err}"
                    )));
                }
            };
            downloaded = downloaded.saturating_add(read as u64);
            if downloaded > size_limit {
                drop(file);
                let _ = fs::remove_file(part_path);
                return Err(AssetError::Other(anyhow!(
                    "Downloaded managed asset from {url} exceeds {size_limit} byte limit"
                )));
            }
            file.write_all(&buf[..read])?;

            if downloaded.saturating_sub(last_reported_bytes) >= PROGRESS_STEP_BYTES
                || last_reported_at.elapsed() >= PROGRESS_STEP_INTERVAL
            {
                last_reported_bytes = downloaded;
                last_reported_at = Instant::now();
                on_status(AssetStatus::Downloading {
                    downloaded_bytes: downloaded,
                    total_bytes,
                });
            }
        }

        file.flush()?;
        let _ = file.sync_data();
        on_status(AssetStatus::Downloading {
            downloaded_bytes: downloaded,
            total_bytes,
        });

        if let Some(expected_total) = total_bytes {
            if downloaded != expected_total {
                return Err(AssetError::Other(anyhow!(
                    "Download incomplete for {url}: received {downloaded} of {expected_total} bytes"
                )));
            }
        }
        return Ok(());
    }
}

fn verify_installed_target<V>(
    target: &Path,
    spec: &AssetSpec,
    verify: &V,
    cancel: &AtomicBool,
) -> Result<(), AssetError>
where
    V: Fn(&Path) -> Result<()>,
{
    if receipt_path(target).is_file() {
        verify_receipt(
            target,
            &spec.entry_name,
            spec.pinned_archive_sha256(),
            true,
            cancel,
        )?;
    }
    verify(target).map_err(AssetError::Other)
}

fn remove_corrupt_target(path: &Path) -> Result<()> {
    let stat = match fs::symlink_metadata(path) {
        Ok(stat) => stat,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err.into()),
    };
    if fs_util::is_link(&stat) || !stat.is_dir() {
        fs::remove_file(path)?;
    } else {
        fs::remove_dir_all(path)?;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn try_import_from_seeds<R, V, VS>(
    policy: &StoragePolicy,
    category_dir: &Path,
    target: &Path,
    spec: &AssetSpec,
    is_ready: &R,
    verify: &V,
    verify_seed: &VS,
    cancel: &AtomicBool,
    on_status: &mut dyn FnMut(AssetStatus),
) -> Result<Option<PathBuf>, AssetError>
where
    R: Fn(&Path) -> bool,
    V: Fn(&Path) -> Result<()>,
    VS: Fn(&Path) -> Result<()>,
{
    for seed_root in &policy.seed_roots {
        if same_path(seed_root, &policy.root) {
            continue;
        }
        let seed_dir = seed_root.join(&spec.category).join(&spec.entry_name);
        let Ok(stat) = fs::symlink_metadata(&seed_dir) else {
            continue;
        };
        if !stat.is_dir() || fs_util::is_link(&stat) || !is_ready(&seed_dir) {
            continue;
        }
        let seed_archive_sha = if receipt_path(&seed_dir).is_file() {
            match verify_receipt(
                &seed_dir,
                &spec.entry_name,
                spec.pinned_archive_sha256(),
                true,
                cancel,
            ) {
                Ok(receipt) => {
                    if verify(&seed_dir).is_err() {
                        continue;
                    }
                    receipt.archive_sha256
                }
                Err(AssetError::Cancelled) => return Err(AssetError::Cancelled),
                Err(_) => continue,
            }
        } else {
            if verify_seed(&seed_dir).is_err() {
                continue;
            }
            None
        };

        on_status(AssetStatus::Installing);
        let prefix = format!(".{}-seed-", spec.entry_name);
        let staging = fs_util::create_staging_dir(category_dir, &prefix)?;
        fs_util::hardlink_or_copy_tree(
            &seed_dir,
            staging.path(),
            Some(RECEIPT_FILENAME),
            cancel,
        )?;
        verify(staging.path())?;
        let receipt = build_receipt_from_dir(
            staging.path(),
            &spec.entry_name,
            seed_archive_sha,
            cancel,
        )?;
        write_receipt(staging.path(), &receipt)?;

        let parent =
            cap_std::fs::Dir::open_ambient_dir(category_dir, cap_std::ambient_authority())
                .context("Open managed asset parent for seed publish")?;
        let source_name = staging
            .path()
            .file_name()
            .context("Missing seed staging directory name")?;
        match fs_util::rename_new(&parent, source_name, OsStr::new(&spec.entry_name)) {
            Ok(()) => {
                let _ = staging.keep();
                return Ok(Some(target.to_path_buf()));
            }
            Err(error)
                if error.kind() == io::ErrorKind::AlreadyExists
                    && is_ready(target)
                    && verify_installed_target(target, spec, verify, cancel).is_ok() =>
            {
                return Ok(Some(target.to_path_buf()));
            }
            Err(error) => {
                return Err(AssetError::Other(anyhow::Error::new(error).context(format!(
                    "Publish hardlinked seed cache {}",
                    spec.entry_name
                ))));
            }
        }
    }
    Ok(None)
}

#[allow(clippy::too_many_arguments)]
pub fn provision_asset<R, V, VS, E, C>(
    policy: &StoragePolicy,
    spec: &AssetSpec,
    allow_download: bool,
    deadline: Option<Instant>,
    cancel: &AtomicBool,
    is_ready: R,
    verify: V,
    verify_seed: VS,
    executable_matcher: E,
    check_cancel: C,
    on_status: &mut dyn FnMut(AssetStatus),
) -> Result<PathBuf, AssetError>
where
    R: Fn(&Path) -> bool,
    V: Fn(&Path) -> Result<()>,
    VS: Fn(&Path) -> Result<()>,
    E: Fn(&str, Option<u32>) -> bool,
    C: Fn() -> Result<()>,
{
    check_deadline_and_cancel(deadline, cancel, &check_cancel)?;
    let category_dir = policy.root.join(&spec.category);
    fs_util::ensure_directory(&category_dir, policy.strict_private)?;
    let target = category_dir.join(&spec.entry_name);
    let _lock = fs_util::acquire_lock(
        &spec.lock_file_path(&category_dir),
        deadline,
        cancel,
        &check_cancel,
    )?;

    if fs::symlink_metadata(&target).is_ok() {
        let ready = is_ready(&target);
        let verification = if ready {
            verify_installed_target(&target, spec, &verify, cancel)
        } else {
            Err(AssetError::Other(anyhow!(
                "Managed asset cache {} is incomplete",
                target.display()
            )))
        };
        match verification {
            Ok(()) => return Ok(target),
            Err(AssetError::Cancelled) => return Err(AssetError::Cancelled),
            Err(err) => match policy.on_corrupt {
                CorruptPolicy::FailClosed => return Err(err),
                CorruptPolicy::QuarantineAndRedownload => {
                    remove_corrupt_target(&target)?;
                }
            },
        }
    }

    if let Some(seeded) = try_import_from_seeds(
        policy,
        &category_dir,
        &target,
        spec,
        &is_ready,
        &verify,
        &verify_seed,
        cancel,
        on_status,
    )? {
        return Ok(seeded);
    }

    if !allow_download {
        return Err(AssetError::Disabled(format!(
            "Managed asset {} is not installed at {} and automatic download is disabled",
            spec.entry_name,
            target.display()
        )));
    }
    if spec.sources.is_empty() {
        return Err(AssetError::Other(anyhow!(
            "No download sources configured for {}",
            spec.entry_name
        )));
    }

    let part_path = spec.part_file_path(&category_dir);
    let mut last_error: Option<AssetError> = None;

    for source in &spec.sources {
        check_deadline_and_cancel(deadline, cancel, &check_cancel)?;
        let expected_sha256 = match &source.checksum {
            Checksum::Sha256(digest) => digest.to_ascii_lowercase(),
            Checksum::ChecksumsFile { url, filename } => {
                match fetch_bytes(url, Duration::from_secs(30), 4 * 1024 * 1024).and_then(|bytes| {
                    let text = String::from_utf8(bytes).context("Invalid SHA256SUMS.txt")?;
                    parse_checksums(&text, filename)
                        .with_context(|| format!("Checksum missing for {filename}"))
                }) {
                    Ok(digest) => digest,
                    Err(err) => {
                        last_error = Some(AssetError::Other(err));
                        continue;
                    }
                }
            }
        };

        if let Err(err) = download_file_resumable(
            &part_path,
            &source.url,
            &expected_sha256,
            spec.expected_size,
            spec.max_bytes,
            spec.timeout,
            &spec.user_agent,
            deadline,
            cancel,
            &check_cancel,
            on_status,
        ) {
            if matches!(err, AssetError::Cancelled) {
                return Err(err);
            }
            last_error = Some(err);
            continue;
        }

        check_deadline_and_cancel(deadline, cancel, &check_cancel)?;
        let actual_size = fs::metadata(&part_path)?.len();
        if let Some(expected_size) = spec.expected_size {
            if actual_size != expected_size {
                let _ = fs::remove_file(&part_path);
                last_error = Some(AssetError::Other(anyhow!(
                    "Downloaded archive size mismatch for {}: expected {expected_size}, got {actual_size}",
                    spec.entry_name
                )));
                continue;
            }
        }
        let actual_sha256 = sha256_file_cancellable(&part_path, cancel)?;
        if !actual_sha256.eq_ignore_ascii_case(&expected_sha256) {
            let _ = fs::remove_file(&part_path);
            last_error = Some(AssetError::Other(anyhow!(
                "Downloaded archive SHA-256 digest mismatch for {}: expected {expected_sha256}, got {actual_sha256}",
                spec.entry_name
            )));
            continue;
        }

        on_status(AssetStatus::Installing);
        let prefix = format!(".{}-", spec.entry_name);
        let staging = fs_util::create_staging_dir(&category_dir, &prefix)?;
        let extracted = match extract_archive_file(
            &part_path,
            spec.format,
            staging.path(),
            &spec.strip_prefix,
            spec.allowed_files.as_deref(),
            spec.expected_file_sha256s.as_deref(),
            &executable_matcher,
            cancel,
        ) {
            Ok(files) => files,
            Err(AssetError::Cancelled) => return Err(AssetError::Cancelled),
            Err(err) => {
                let _ = fs::remove_file(&part_path);
                last_error = Some(err);
                continue;
            }
        };

        if let Err(err) = verify(staging.path()) {
            let _ = fs::remove_file(&part_path);
            last_error = Some(AssetError::Other(err));
            continue;
        }

        let receipt = AssetReceipt::from_extracted(
            spec.entry_name.clone(),
            Some(expected_sha256),
            extracted,
        );
        write_receipt(staging.path(), &receipt)?;

        let parent =
            cap_std::fs::Dir::open_ambient_dir(&category_dir, cap_std::ambient_authority())
                .context("Open managed asset cache parent")?;
        let source_name = staging
            .path()
            .file_name()
            .context("Missing staging directory name")?;
        match fs_util::rename_new(&parent, source_name, OsStr::new(&spec.entry_name)) {
            Ok(()) => {
                let _ = staging.keep();
                let _ = fs::remove_file(&part_path);
                return Ok(target);
            }
            Err(error)
                if error.kind() == io::ErrorKind::AlreadyExists
                    && is_ready(&target)
                    && verify_installed_target(&target, spec, &verify, cancel).is_ok() =>
            {
                let _ = fs::remove_file(&part_path);
                return Ok(target);
            }
            Err(error) => {
                return Err(AssetError::Other(anyhow::Error::new(error).context(format!(
                    "Publish verified managed asset cache {}",
                    spec.entry_name
                ))));
            }
        }
    }

    Err(last_error.unwrap_or_else(|| {
        AssetError::Other(anyhow!("Failed to provision {}", spec.entry_name))
    }))
}
