use crate::platform;
use anyhow::{bail, Context, Result};
use flate2::read::GzDecoder;
use fs2::FileExt;
use sha2::{Digest, Sha256};
use std::{
    ffi::{OsStr, OsString},
    fs::{self, File, OpenOptions},
    io::{Cursor, Read},
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArchiveFormat {
    TarGz,
    Zip,
}

#[derive(Clone, Copy, Debug)]
pub enum Checksum<'a> {
    Sha256(&'a str),
    ChecksumsFile { url: &'a str, filename: &'a str },
}

#[derive(Clone, Copy, Debug)]
pub struct ArchiveSpec<'a> {
    pub category: &'a str,
    pub entry_name: &'a str,
    pub url: &'a str,
    pub format: ArchiveFormat,
    pub checksum: Checksum<'a>,
    pub strip_prefix: &'a str,
    pub max_bytes: u64,
    pub timeout: Duration,
}

pub fn default_cache_base() -> Result<PathBuf> {
    if let Some(path) = std::env::var_os("MH_CACHE_DIR") {
        let path = PathBuf::from(path);
        if !path.is_absolute() {
            bail!("MH_CACHE_DIR must be an absolute path");
        }
        return Ok(path);
    }
    let home = std::env::var_os(if cfg!(windows) { "LOCALAPPDATA" } else { "HOME" })
        .map(PathBuf::from)
        .context("HOME is unavailable; set MH_CACHE_DIR to an absolute writable directory")?;
    if !home.is_absolute() {
        bail!("HOME must be absolute; set MH_CACHE_DIR");
    }
    #[cfg(windows)]
    return Ok(home.join("mh/cache-v2"));
    #[cfg(unix)]
    Ok(home.join("Library/Caches/mh"))
}

pub fn auto_download_enabled(env_var: &str) -> bool {
    std::env::var_os(env_var).as_deref() != Some(OsStr::new("0"))
}

pub fn download_base_urls(override_env: &str, defaults: &[&str]) -> Vec<String> {
    if let Ok(url) = std::env::var(override_env) {
        let trimmed = url.trim();
        if !trimmed.is_empty() {
            return vec![trimmed.to_owned()];
        }
    }
    defaults.iter().map(|url| (*url).to_owned()).collect()
}

pub fn env_override(env_var: &str, label: &str) -> Result<Option<OsString>> {
    match std::env::var_os(env_var) {
        Some(value) if value.is_empty() => bail!("The {label} override ({env_var}) must not be empty"),
        Some(value) => Ok(Some(value)),
        None => Ok(None),
    }
}

pub fn sha256_bytes(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn sha256_file(path: &Path) -> Result<String> {
    let mut file = File::open(path)?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

pub fn parse_checksums(text: &str, filename: &str) -> Option<String> {
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some((digest, name)) = trimmed.split_once("  ") {
            if name == filename
                && digest.len() == 64
                && digest
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            {
                return Some(digest.to_owned());
            }
        }
    }
    None
}

pub fn validate_archive_relative(path: &str) -> Result<String> {
    let normalized = path.trim_start_matches("./");
    if normalized.is_empty()
        || normalized.starts_with('/')
        || normalized.contains(['\\', '\0', ':'])
        || normalized
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        bail!("Unsafe archive path: {path}");
    }
    Ok(normalized.to_owned())
}

pub fn strip_top_directory(path: &str, expected_prefix: &str) -> Result<Option<String>> {
    let normalized = validate_archive_relative(path)?;
    if !expected_prefix.is_empty() {
        if let Some(rest) = normalized.strip_prefix(expected_prefix) {
            if rest.is_empty() {
                return Ok(None);
            }
            return Ok(Some(validate_archive_relative(rest)?));
        }
    }
    Ok(Some(normalized))
}

pub fn extract_archive(
    archive_bytes: &[u8],
    format: ArchiveFormat,
    destination: &Path,
    strip_prefix: &str,
    executable_matcher: impl Fn(&str, Option<u32>) -> bool,
) -> Result<()> {
    match format {
        ArchiveFormat::Zip => {
            let mut archive =
                zip::ZipArchive::new(Cursor::new(archive_bytes)).context("Invalid ZIP archive")?;
            for index in 0..archive.len() {
                let mut entry = archive.by_index(index)?;
                let name = entry.name().to_owned();
                if entry.is_dir() || name.ends_with('/') {
                    continue;
                }
                if entry.is_symlink() {
                    bail!("Unexpected symlink entry in archive: {name}");
                }
                let unix_mode = entry.unix_mode();
                let Some(relative) = strip_top_directory(&name, strip_prefix)? else {
                    continue;
                };
                let target = destination.join(&relative);
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent)?;
                }
                let mut output = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&target)?;
                std::io::copy(&mut entry, &mut output)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let mode = if executable_matcher(&relative, unix_mode) {
                        0o755
                    } else {
                        0o644
                    };
                    output.set_permissions(fs::Permissions::from_mode(mode))?;
                }
                #[cfg(not(unix))]
                let _ = (&executable_matcher, unix_mode);
            }
        }
        ArchiveFormat::TarGz => {
            let mut archive = tar::Archive::new(GzDecoder::new(archive_bytes));
            for entry in archive.entries()? {
                let mut entry = entry?;
                let entry_type = entry.header().entry_type();
                if entry_type.is_dir() {
                    continue;
                }
                if entry_type.is_hard_link() {
                    let raw_name = std::str::from_utf8(&entry.path_bytes())?.to_owned();
                    let Some(relative) = strip_top_directory(&raw_name, strip_prefix)? else {
                        continue;
                    };
                    let link_bytes = entry
                        .link_name_bytes()
                        .context("Missing target for tar hard link entry")?;
                    let raw_link = std::str::from_utf8(&link_bytes)?.to_owned();
                    let Some(link_relative) = strip_top_directory(&raw_link, strip_prefix)? else {
                        bail!("Invalid tar hard link target: {raw_link}");
                    };
                    let source = destination.join(&link_relative);
                    let target = destination.join(&relative);
                    if !source.is_file() {
                        bail!("Tar hard link target does not exist: {link_relative}");
                    }
                    if let Some(parent) = target.parent() {
                        fs::create_dir_all(parent)?;
                    }
                    fs::copy(&source, &target)?;
                    continue;
                }
                if !entry_type.is_file() {
                    bail!("Unexpected non-regular entry in tar archive");
                }
                let unix_mode = entry.header().mode().ok();
                let raw_name = std::str::from_utf8(&entry.path_bytes())?.to_owned();
                let Some(relative) = strip_top_directory(&raw_name, strip_prefix)? else {
                    continue;
                };
                let target = destination.join(&relative);
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent)?;
                }
                let mut output = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&target)?;
                std::io::copy(&mut entry, &mut output)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let mode = if executable_matcher(&relative, unix_mode) {
                        0o755
                    } else {
                        0o644
                    };
                    output.set_permissions(fs::Permissions::from_mode(mode))?;
                }
                #[cfg(not(unix))]
                let _ = (&executable_matcher, unix_mode);
            }
        }
    }
    Ok(())
}

pub fn fetch_bytes(url: &str, timeout: Duration, max_bytes: u64) -> Result<Vec<u8>> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout(timeout)
        .build();
    let response = agent
        .get(url)
        .call()
        .with_context(|| format!("Failed to download managed tool asset from {url}"))?;
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(max_bytes + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max_bytes {
        bail!("Downloaded managed tool asset from {url} exceeds {max_bytes} byte limit");
    }
    Ok(bytes)
}

pub fn acquire_lock(
    path: &Path,
    deadline: Instant,
    check_cancel: impl Fn() -> Result<()>,
) -> Result<File> {
    let file = platform::lock_file_in_private_directory(path)
        .with_context(|| format!("Open managed tool lock {}", path.display()))?;
    loop {
        check_cancel()?;
        if Instant::now() >= deadline {
            bail!("Timed out waiting for managed tool lock {}", path.display());
        }
        match file.try_lock_exclusive() {
            Ok(()) => return Ok(file),
            Err(error)
                if platform::lock_contended(&error)
                    || error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error.into()),
        }
        thread::sleep(Duration::from_millis(20));
    }
}

pub fn provision_archive<R, V, E, C>(
    cache_base: &Path,
    spec: &ArchiveSpec<'_>,
    deadline: Instant,
    is_ready: R,
    verify: V,
    executable_matcher: E,
    check_cancel: C,
) -> Result<PathBuf>
where
    R: Fn(&Path) -> bool,
    V: Fn(&Path) -> Result<()>,
    E: Fn(&str, Option<u32>) -> bool,
    C: Fn() -> Result<()>,
{
    let category_dir = cache_base.join(spec.category);
    platform::private_directory(&category_dir)?;
    let target = category_dir.join(spec.entry_name);
    let _lock = acquire_lock(
        &category_dir.join(format!("{}.lock", spec.entry_name)),
        deadline,
        &check_cancel,
    )?;
    if is_ready(&target) {
        verify(&target)?;
        return Ok(target);
    }
    let expected_sha256 = match spec.checksum {
        Checksum::Sha256(digest) => digest.to_owned(),
        Checksum::ChecksumsFile { url, filename } => {
            let bytes = fetch_bytes(url, Duration::from_secs(30), 4 * 1024 * 1024)?;
            let text = String::from_utf8(bytes).context("Invalid SHA256SUMS.txt")?;
            parse_checksums(&text, filename)
                .with_context(|| format!("Checksum missing for {filename}"))?
        }
    };
    check_cancel()?;
    let archive_bytes = fetch_bytes(spec.url, spec.timeout, spec.max_bytes)?;
    let actual_sha256 = sha256_bytes(&archive_bytes);
    if actual_sha256 != expected_sha256 {
        bail!(
            "Downloaded archive digest mismatch for {}: expected {}, got {}",
            spec.entry_name,
            expected_sha256,
            actual_sha256
        );
    }
    let prefix = format!(".{}-", spec.entry_name);
    #[cfg(unix)]
    let temporary = {
        use std::os::unix::fs::PermissionsExt;
        tempfile::Builder::new()
            .prefix(&prefix)
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir_in(&category_dir)?
    };
    #[cfg(windows)]
    let temporary = tempfile::Builder::new()
        .prefix(&prefix)
        .tempdir_in(&category_dir)?;
    extract_archive(
        &archive_bytes,
        spec.format,
        temporary.path(),
        spec.strip_prefix,
        executable_matcher,
    )?;
    verify(temporary.path())?;
    let parent = cap_std::fs::Dir::open_ambient_dir(&category_dir, cap_std::ambient_authority())
        .context("Open managed tool cache parent")?;
    let source_name = temporary.path().file_name().context("Missing temp dir name")?;
    match platform::rename_new(&parent, source_name, OsStr::new(spec.entry_name)) {
        Ok(()) => {
            let _ = temporary.keep();
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists && is_ready(&target) => {
            verify(&target)?;
        }
        Err(error) => {
            return Err(error).with_context(|| {
                format!("Publish verified managed tool cache {}", spec.entry_name)
            });
        }
    }
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::GzEncoder, Compression};
    use std::io::Write;

    #[test]
    fn extract_tar_gz_and_zip_preserve_executables_and_reject_traversal() -> Result<()> {
        let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
        for (name, mode, bytes) in [
            ("pkg-1.0/bin/tool", 0o755, b"bin".as_slice()),
            ("pkg-1.0/README.txt", 0o644, b"doc".as_slice()),
        ] {
            let mut header = tar::Header::new_ustar();
            header.set_size(bytes.len() as u64);
            header.set_mode(mode);
            header.set_cksum();
            tar.append_data(&mut header, name, bytes)?;
        }
        let mut link_header = tar::Header::new_ustar();
        link_header.set_entry_type(tar::EntryType::Link);
        link_header.set_size(0);
        link_header.set_mode(0o644);
        tar.append_link(&mut link_header, "pkg-1.0/COPY.txt", "pkg-1.0/README.txt")?;
        let tar_bytes = tar.into_inner()?.finish()?;
        let out_tar = tempfile::tempdir()?;
        extract_archive(
            &tar_bytes,
            ArchiveFormat::TarGz,
            out_tar.path(),
            "pkg-1.0/",
            |_, mode| mode.is_some_and(|m| m & 0o111 != 0),
        )?;
        assert_eq!(fs::read(out_tar.path().join("bin/tool"))?, b"bin");
        assert_eq!(fs::read(out_tar.path().join("README.txt"))?, b"doc");
        assert_eq!(fs::read(out_tar.path().join("COPY.txt"))?, b"doc");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_ne!(
                fs::metadata(out_tar.path().join("bin/tool"))?
                    .permissions()
                    .mode()
                    & 0o111,
                0
            );
            assert_eq!(
                fs::metadata(out_tar.path().join("README.txt"))?
                    .permissions()
                    .mode()
                    & 0o111,
                0
            );
        }

        let mut zip_buf = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut zip_buf);
            let exec_opts = zip::write::SimpleFileOptions::default().unix_permissions(0o755);
            writer.start_file("shell/run", exec_opts)?;
            writer.write_all(b"run")?;
            let data_opts = zip::write::SimpleFileOptions::default().unix_permissions(0o644);
            writer.start_file("shell/data.bin", data_opts)?;
            writer.write_all(b"data")?;
            writer.finish()?;
        }
        let out_zip = tempfile::tempdir()?;
        extract_archive(
            zip_buf.get_ref(),
            ArchiveFormat::Zip,
            out_zip.path(),
            "shell/",
            |_, mode| mode.is_some_and(|m| m & 0o111 != 0),
        )?;
        assert_eq!(fs::read(out_zip.path().join("run"))?, b"run");
        assert_eq!(fs::read(out_zip.path().join("data.bin"))?, b"data");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_ne!(
                fs::metadata(out_zip.path().join("run"))?
                    .permissions()
                    .mode()
                    & 0o111,
                0
            );
            assert_eq!(
                fs::metadata(out_zip.path().join("data.bin"))?
                    .permissions()
                    .mode()
                    & 0o111,
                0
            );
        }

        assert!(validate_archive_relative("../escape").is_err());
        assert!(validate_archive_relative("/abs").is_err());
        assert!(validate_archive_relative("a\\b").is_err());
        assert!(parse_checksums(&format!("{}  file.tar.gz\n", "a".repeat(64)), "file.tar.gz").is_some());
        assert!(parse_checksums("bad  file.tar.gz\n", "file.tar.gz").is_none());
        Ok(())
    }

    #[test]
    fn provision_archive_downloads_verifies_and_caches_from_local_server() -> Result<()> {
        let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
        let mut header = tar::Header::new_ustar();
        header.set_size(4);
        header.set_mode(0o755);
        header.set_cksum();
        tar.append_data(&mut header, "tool", b"good".as_slice())?;
        let archive = tar.into_inner()?.finish()?;
        let digest = sha256_bytes(&archive);

        let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
        let addr = listener.local_addr()?;
        let payload = archive.clone();
        let server = thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut req = [0u8; 1024];
                let _ = stream.read(&mut req);
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    payload.len()
                );
                let _ = stream.write_all(header.as_bytes());
                let _ = stream.write_all(&payload);
            }
        });

        let cache = tempfile::tempdir()?;
        let url = format!("http://{addr}/tool.tar.gz");
        let spec = ArchiveSpec {
            category: "tools",
            entry_name: "demo-1.0",
            url: &url,
            format: ArchiveFormat::TarGz,
            checksum: Checksum::Sha256(&digest),
            strip_prefix: "",
            max_bytes: 1024 * 1024,
            timeout: Duration::from_secs(10),
        };
        let deadline = Instant::now() + Duration::from_secs(30);
        let dir = provision_archive(
            cache.path(),
            &spec,
            deadline,
            |d| d.join("tool").is_file(),
            |d| {
                if !d.join("tool").is_file() {
                    bail!("missing tool");
                }
                Ok(())
            },
            |_, mode| mode.is_some_and(|m| m & 0o111 != 0),
            || Ok(()),
        )?;
        let _ = server.join();
        assert_eq!(fs::read(dir.join("tool"))?, b"good");

        let cached_spec = ArchiveSpec {
            url: "http://127.0.0.1:1/unreachable",
            ..spec
        };
        let dir2 = provision_archive(
            cache.path(),
            &cached_spec,
            deadline,
            |d| d.join("tool").is_file(),
            |_| Ok(()),
            |_, _| false,
            || Ok(()),
        )?;
        assert_eq!(dir, dir2);
        Ok(())
    }
}
