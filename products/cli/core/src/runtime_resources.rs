use anyhow::{bail, Context, Result};
use flate2::read::GzDecoder;
use serde::Deserialize;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::OnceLock,
    thread,
    time::{Duration, Instant},
};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    pub source: &'static str,
    pub root: PathBuf,
    pub payload_sha256: Option<&'static str>,
    pub cache_path: Option<PathBuf>,
}

static LOCATION: OnceLock<Location> = OnceLock::new();

pub fn locate(deadline: Instant) -> Result<Location> {
    crate::check_cancel(deadline)?;
    if let Some(embedded) = crate::build_info::get().embedded {
        if let Some(location) = LOCATION.get() {
            return Ok(location.clone());
        }
        let base = cache_base()?;
        let root = materialize(
            &base,
            embedded.archive,
            embedded.index,
            embedded.sha256,
            deadline,
        )?;
        let location = Location {
            source: "embedded",
            cache_path: Some(root.clone()),
            root,
            payload_sha256: Some(embedded.sha256),
        };
        let _ = LOCATION.set(location.clone());
        Ok(location)
    } else {
        let root = development_root()?;
        Ok(Location {
            source: "development",
            root,
            payload_sha256: None,
            cache_path: None,
        })
    }
}

fn development_root() -> Result<PathBuf> {
    if let Some(path) = std::env::var_os("MH_CLI_RUNTIME") {
        let root = std::fs::canonicalize(path).context("Invalid MH_CLI_RUNTIME host installation")?;
        if root.join("prebuilt/manifest.json").is_file() {
            return Ok(root);
        }
        bail!("Invalid MH_CLI_RUNTIME host installation: missing prebuilt/manifest.json");
    }
    if let Some(path) = std::env::var_os("MH_CLI_BRIDGE") {
        let target = std::fs::canonicalize(path).context("Invalid MH_CLI_BRIDGE host installation")?;
        if target.is_dir() && target.join("prebuilt/manifest.json").is_file() {
            return Ok(target);
        }
        if let Some(root) = target.parent().and_then(Path::parent) {
            if root.join("prebuilt/manifest.json").is_file() {
                return Ok(root.to_owned());
            }
        }
        bail!("Invalid MH_CLI_BRIDGE host installation");
    }
    let root = crate::build_info::get()
        .dev_cli_root
        .context("The development CLI is missing its prebuilt runtime shells")?;
    let root = std::fs::canonicalize(root).context("The development CLI is missing its prebuilt runtime shells")?;
    if !root.join("prebuilt/manifest.json").is_file() {
        bail!(
            "The development CLI is missing prebuilt/manifest.json at {}; run pnpm --filter @motionharness/cli run build:shells",
            root.display()
        );
    }
    Ok(root)
}

pub(crate) fn configured_cache_base(override_path: Option<PathBuf>, home: Option<PathBuf>) -> Result<PathBuf> {
    if let Some(path) = override_path {
        if !path.is_absolute() {
            bail!("MH_CACHE_DIR must be an absolute path");
        }
        return Ok(path);
    }
    let home =
        home.context("HOME is unavailable; set MH_CACHE_DIR to an absolute writable directory")?;
    if !home.is_absolute() {
        bail!("HOME must be absolute; set MH_CACHE_DIR");
    }
    #[cfg(windows)]
    return Ok(home.join("mh/cache-v2"));
    #[cfg(unix)]
    Ok(home.join("Library/Caches/mh"))
}

pub(crate) fn cache_base() -> Result<PathBuf> {
    Ok(cache_directory()?.path)
}

pub fn cache_directory() -> Result<crate::platform::StateDirectory> {
    crate::platform::state_directory("cache", "MH_CACHE_DIR", || {
        configured_cache_base(
            None,
            std::env::var_os(if cfg!(windows) { "LOCALAPPDATA" } else { "HOME" }).map(PathBuf::from),
        )
    })
}

#[derive(Deserialize)]
struct Index {
    files: Vec<IndexedFile>,
}

#[derive(Deserialize)]
struct IndexedFile {
    path: String,
    size: u64,
    mode: u32,
    sha256: String,
}

fn canonical_relative(path: &str) -> Result<()> {
    crate::platform::validate_relative(path)?;
    if path.is_empty()
        || path.contains(['\\', '\0', ':'])
        || path
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        bail!("Invalid embedded resource path: {path}");
    }
    Ok(())
}

fn private_directory(path: &Path) -> Result<()> {
    crate::platform::private_directory(path).with_context(|| format!("Prepare private runtime directory {}", path.display()))
}

fn acquire_lock(path: &Path, deadline: Instant) -> Result<File> {
    use fs2::FileExt;
    let file = crate::platform::lock_file_in_private_directory(path)
        .with_context(|| format!("Open runtime lock {}", path.display()))?;
    loop {
        crate::check_cancel(deadline)?;
        match file.try_lock_exclusive() {
            Ok(()) => return Ok(file),
            Err(error) if crate::platform::lock_contended(&error) || error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error.into()),
        }
        thread::sleep(Duration::from_millis(20));
    }
}

fn digest(reader: &mut impl Read, deadline: Instant) -> Result<(u64, String)> {
    let mut hash = Sha256::new();
    let mut size = 0;
    let mut buffer = [0; 64 * 1024];
    loop {
        crate::check_cancel(deadline)?;
        let count = reader.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        size += count as u64;
        hash.update(&buffer[..count]);
    }
    Ok((size, format!("{:x}", hash.finalize())))
}

#[derive(Debug)]
struct CacheMismatch(String);

impl std::fmt::Display for CacheMismatch {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str(&self.0)
    }
}

impl std::error::Error for CacheMismatch {}

fn expected_directories(files: &BTreeMap<&str, &IndexedFile>) -> HashSet<String> {
    let mut directories = HashSet::new();
    for path in files.keys() {
        for (index, byte) in path.bytes().enumerate() {
            if byte == b'/' {
                directories.insert(path[..index].to_owned());
            }
        }
    }
    directories
}

fn validate(root: &Path, files: &BTreeMap<&str, &IndexedFile>, deadline: Instant) -> Result<()> {
    crate::check_cancel(deadline)?;
    private_directory(root)?;
    let valid_dirs = expected_directories(files);
    let mut seen = BTreeSet::new();
    let mut to_hash: Vec<(PathBuf, String, u64, &str)> = Vec::with_capacity(files.len());
    fn walk<'a>(
        root: &Path,
        folder: &Path,
        files: &BTreeMap<&str, &'a IndexedFile>,
        valid_dirs: &HashSet<String>,
        seen: &mut BTreeSet<String>,
        to_hash: &mut Vec<(PathBuf, String, u64, &'a str)>,
        deadline: Instant,
    ) -> Result<()> {
        for entry in fs::read_dir(folder)? {
            crate::check_cancel(deadline)?;
            let entry = entry?;
            let path = entry.path();
            let stat = fs::symlink_metadata(&path)?;
            let relative = crate::platform::portable_path(path.strip_prefix(root)?)?;
            if stat.is_dir() {
                crate::platform::resource_metadata(&path, &stat, None)?;
                if !valid_dirs.contains(&relative) {
                    bail!(CacheMismatch(format!("Unexpected cache directory: {relative}")));
                }
                walk(root, &path, files, valid_dirs, seen, to_hash, deadline)?;
            } else {
                let expected = files
                    .get(relative.as_str())
                    .ok_or_else(|| CacheMismatch(format!("Unexpected cache file: {relative}")))?;
                if !stat.is_file() || stat.len() != expected.size {
                    bail!(CacheMismatch(format!("Cached resource type or size differs: {relative}")));
                }
                crate::platform::resource_metadata(&path, &stat, Some(expected.mode))?;
                seen.insert(relative.clone());
                to_hash.push((path, relative, expected.size, expected.sha256.as_str()));
            }
        }
        Ok(())
    }
    walk(root, root, files, &valid_dirs, &mut seen, &mut to_hash, deadline)?;
    if seen.len() != files.len() {
        bail!(CacheMismatch("Cached resource files are missing".into()));
    }
    let worker_count = thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(1)
        .min(8)
        .min(to_hash.len().max(1));
    if worker_count <= 1 || to_hash.len() < 16 {
        for (path, relative, expected_size, expected_sha256) in &to_hash {
            verify_file_digest(path, relative, *expected_size, expected_sha256, deadline)?;
        }
    } else {
        let chunk_size = to_hash.len().div_ceil(worker_count);
        thread::scope(|scope| -> Result<()> {
            let handles: Vec<_> = to_hash
                .chunks(chunk_size)
                .map(|chunk| {
                    scope.spawn(move || -> Result<()> {
                        for (path, relative, expected_size, expected_sha256) in chunk {
                            verify_file_digest(path, relative, *expected_size, expected_sha256, deadline)?;
                        }
                        Ok(())
                    })
                })
                .collect();
            for handle in handles {
                handle.join().unwrap()?;
            }
            Ok(())
        })?;
    }
    Ok(())
}

fn verify_file_digest(
    path: &Path,
    relative: &str,
    expected_size: u64,
    expected_sha256: &str,
    deadline: Instant,
) -> Result<()> {
    let mut options = OpenOptions::new();
    options.read(true);
    crate::platform::resource_options(&mut options);
    let mut file = options.open(path)?;
    let (size, hash) = digest(&mut file, deadline)?;
    if size != expected_size || hash != expected_sha256 {
        bail!(CacheMismatch(format!("Cached resource digest differs: {relative}")));
    }
    Ok(())
}

fn validate_cached(root: &Path, files: &BTreeMap<&str, &IndexedFile>, deadline: Instant) -> Result<()> {
    validate(root, files, deadline).map_err(|error| {
        let path = root.display();
        let message = if error.downcast_ref::<std::io::Error>().is_some_and(|error| error.kind() == std::io::ErrorKind::TimedOut) {
            format!("Runtime cache verification timed out at {path}. Retry the command.")
        } else if error.is::<CacheMismatch>() {
            format!("Runtime cache contents differ from the installed runtime at {path}. Close MotionHarness, rename this cache directory to keep a copy, then retry to rebuild it from the installed program.")
        } else {
            format!("Could not verify the runtime cache at {path}")
        };
        error.context(message)
    })
}

fn materialize(
    base: &Path,
    payload: &[u8],
    index: &[u8],
    hash: &str,
    deadline: Instant,
) -> Result<PathBuf> {
    crate::check_cancel(deadline)?;
    if hash.len() != 64
        || !hash
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    {
        bail!("Invalid embedded payload hash");
    }
    let index: Index = serde_json::from_slice(index).context("Invalid embedded resource index")?;
    let mut files = BTreeMap::new();
    for file in &index.files {
        canonical_relative(&file.path)?;
        if file.mode & !0o777 != 0
            || file.mode & 0o022 != 0
            || file.sha256.len() != 64
            || files.insert(file.path.as_str(), file).is_some()
        {
            bail!("Invalid or duplicate embedded resource index entry");
        }
    }
    if files.is_empty() {
        bail!("Empty embedded resource index");
    }
    private_directory(base)
        .context("Cannot prepare MH_CACHE_DIR; choose an absolute writable private directory")?;
    let base = fs::canonicalize(base)?;
    let runtime = base.join("runtime");
    private_directory(&runtime)?;
    let root = runtime.join(hash);
    let _lock = acquire_lock(&runtime.join(format!("{hash}.lock")), deadline)
        .with_context(|| format!("Could not acquire the runtime cache lock at {}", root.display()))?;
    match fs::symlink_metadata(&root) {
        Ok(_) => {
            validate_cached(&root, &files, deadline)?;
            return Ok(root);
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    if digest(&mut &payload[..], deadline)?.1 != hash {
        bail!("Embedded resource archive digest differs");
    }
    let prefix = format!(".{hash}-");
    #[cfg(unix)]
    let temporary = {
        use std::os::unix::fs::PermissionsExt;
        tempfile::Builder::new()
            .prefix(&prefix)
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir_in(&runtime)?
    };
    #[cfg(windows)]
    let security = crate::platform::windows::PrivateSecurity::new()?;
    #[cfg(windows)]
    let temporary = security.temp_directory(&runtime, &prefix)?;
    private_directory(temporary.path())?;
    let mut prepared_dirs: HashSet<PathBuf> = HashSet::new();
    prepared_dirs.insert(temporary.path().to_path_buf());
    let mut archive = tar::Archive::new(GzDecoder::new(payload));
    let mut seen = BTreeSet::new();
    let mut buffer = [0; 64 * 1024];
    for entry in archive.entries()?.raw(true) {
        crate::check_cancel(deadline)?;
        let mut entry = entry?;
        if !entry.header().entry_type().is_file() {
            bail!("Non-regular embedded archive entry");
        }
        let name = std::str::from_utf8(&entry.path_bytes())?.to_owned();
        canonical_relative(&name)?;
        let expected = files
            .get(name.as_str())
            .with_context(|| format!("Unexpected embedded archive entry: {name}"))?;
        if !seen.insert(name.clone()) {
            bail!("Duplicate embedded archive entry: {name}");
        }
        if entry.size() != expected.size || entry.header().mode()? != expected.mode {
            bail!("Embedded archive metadata differs: {name}");
        }
        let path = temporary.path().join(&name);
        let parent = path.parent().unwrap();
        if !prepared_dirs.contains(parent) {
            #[cfg(unix)]
            private_directory(parent)?;
            #[cfg(windows)]
            security.prepare_resource_parent(temporary.path(), parent)?;
            let mut cursor = parent;
            while cursor.starts_with(temporary.path()) {
                if !prepared_dirs.insert(cursor.to_path_buf()) {
                    break;
                }
                match cursor.parent() {
                    Some(next) => cursor = next,
                    None => break,
                }
            }
        }
        #[cfg(unix)]
        let mut output = {
            let mut options = OpenOptions::new();
            options.write(true).create_new(true);
            crate::platform::resource_options(&mut options);
            options.open(&path)?
        };
        #[cfg(windows)]
        let mut output = security.create_file(&path)?;
        let mut file_hash = Sha256::new();
        let mut written = 0u64;
        loop {
            crate::check_cancel(deadline)?;
            let count = entry.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            written += count as u64;
            file_hash.update(&buffer[..count]);
            output.write_all(&buffer[..count])?;
        }
        if written != expected.size || format!("{:x}", file_hash.finalize()) != expected.sha256 {
            bail!("Embedded archive digest differs: {name}");
        }
        crate::platform::resource_mode(&output, expected.mode)?;
    }
    let mut decoder = archive.into_inner();
    let mut trailing = [0; 64 * 1024];
    loop {
        crate::check_cancel(deadline)?;
        let count = decoder.read(&mut trailing)?;
        if count == 0 {
            break;
        }
        if trailing[..count].iter().any(|byte| *byte != 0) {
            bail!("Unexpected bytes after embedded archive");
        }
    }
    if seen.len() != files.len() {
        bail!("Embedded archive files are missing");
    }
    crate::check_cancel(deadline)?;
    let parent = cap_std::fs::Dir::open_ambient_dir(&runtime, cap_std::ambient_authority()).context("Open runtime cache parent for publication")?;
    crate::atomic_directory::rename_new(
        &parent,
        temporary.path().file_name().unwrap(),
        std::ffi::OsStr::new(hash),
    ).context("Publish complete runtime cache")?;
    Ok(root)
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::GzEncoder, Compression};
    use serde_json::json;
    #[cfg(unix)]
    use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};

    #[cfg(unix)]
    fn private_tempdir() -> Result<tempfile::TempDir> {
        Ok(tempfile::Builder::new()
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir()?)
    }

    #[cfg(windows)]
    fn private_tempdir() -> Result<crate::platform::windows::PrivateTempDir> {
        let security = crate::platform::windows::PrivateSecurity::new()?;
        Ok(security.temp_directory(&std::env::temp_dir(), "mh-runtime-test-")?)
    }

    fn deadline() -> Instant {
        Instant::now() + Duration::from_secs(10)
    }
    fn archive(entries: &[(&str, u8, &[u8], u32)]) -> Vec<u8> {
        let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
        for (name, kind, bytes, mode) in entries {
            let mut header = tar::Header::new_ustar();
            header.as_mut_bytes()[..name.len()].copy_from_slice(name.as_bytes());
            header.set_entry_type(tar::EntryType::new(*kind));
            header.set_size(bytes.len() as u64);
            header.set_mode(*mode);
            header.set_cksum();
            tar.append(&header, *bytes).unwrap();
        }
        tar.into_inner().unwrap().finish().unwrap()
    }
    fn fixture(bytes: &[u8]) -> (Vec<u8>, Vec<u8>, String) {
        let payload = archive(&[
            ("prebuilt/manifest.json", b'0', bytes, 0o644),
            ("native/tools/tool", b'0', b"executable", 0o755),
        ]);
        let index = serde_json::to_vec(&json!({"files":[
            {"path":"prebuilt/manifest.json","size":bytes.len(),"mode":0o644,"sha256":format!("{:x}",Sha256::digest(bytes))},
            {"path":"native/tools/tool","size":10,"mode":0o755,"sha256":format!("{:x}",Sha256::digest(b"executable"))}
        ]})).unwrap();
        let hash = format!("{:x}", Sha256::digest(&payload));
        (payload, index, hash)
    }
    #[test]
    fn extract_reuse_permissions_and_version_isolation() -> Result<()> {
        let base = private_tempdir()?;
        let (payload, index, hash) = fixture(b"original");
        let root = materialize(base.path(), &payload, &index, &hash, deadline())?;
        #[cfg(unix)]
        let inode = fs::metadata(root.join("prebuilt/manifest.json"))?.ino();
        #[cfg(unix)]
        assert_eq!(
            fs::metadata(root.join("native/tools/tool"))?.mode() & 0o777,
            0o755
        );
        assert_eq!(
            root,
            materialize(base.path(), &payload, &index, &hash, deadline())?
        );
        #[cfg(unix)]
        assert_eq!(inode, fs::metadata(root.join("prebuilt/manifest.json"))?.ino());
        let (payload, index, hash) = fixture(b"updated");
        let next = materialize(base.path(), &payload, &index, &hash, deadline())?;
        assert_ne!(root, next);
        assert_eq!(fs::read(root.join("prebuilt/manifest.json"))?, b"original");
        Ok(())
    }
    #[test]
    fn concurrent_first_starts_publish_one_complete_directory() -> Result<()> {
        let base = private_tempdir()?;
        let (payload, index, hash) = fixture(&vec![42; 1024 * 1024]);
        let roots = thread::scope(|scope| {
            let tasks: Vec<_> = (0..6)
                .map(|_| {
                    scope.spawn(|| materialize(base.path(), &payload, &index, &hash, deadline()))
                })
                .collect();
            tasks
                .into_iter()
                .map(|task| task.join().unwrap())
                .collect::<Result<Vec<_>>>()
        })?;
        assert!(roots.iter().all(|root| root == &roots[0]));
        assert_eq!(fs::read_dir(base.path().join("runtime"))?.count(), 2);
        Ok(())
    }
    #[test]
    fn corrupt_cache_is_not_replaced() -> Result<()> {
        for mutation in [
            "bytes",
            "missing",
            "extra",
            "permissions",
            "symlink",
            "directory",
        ] {
            #[cfg(windows)]
            if ["permissions", "symlink"].contains(&mutation) { continue; }
            let base = private_tempdir()?;
            let (payload, index, hash) = fixture(b"original");
            let root = materialize(base.path(), &payload, &index, &hash, deadline())?;
            let file = root.join("prebuilt/manifest.json");
            match mutation {
                "bytes" => fs::write(&file, b"modified").context("Mutate cached bytes")?,
                "missing" => fs::remove_file(&file).context("Remove cached file")?,
                "extra" => fs::write(root.join("extra"), b"extra").context("Add unexpected cache file")?,
                #[cfg(unix)]
                "permissions" => fs::set_permissions(&file, fs::Permissions::from_mode(0o755))?,
                #[cfg(unix)]
                "symlink" => {
                    fs::remove_file(&file)?;
                    symlink("../native/tools/tool", &file)?;
                }
                _ => private_directory(&root.join("unexpected"))?,
            }
            let error = materialize(base.path(), &payload, &index, &hash, deadline()).unwrap_err();
            if mutation == "permissions" {
                assert!(error.to_string().starts_with("Could not verify the runtime cache"), "{error:#}");
            } else {
                assert!(error.to_string().contains("rename this cache directory to keep a copy"), "{error:#}");
            }
            assert!(root.exists());
            if mutation == "bytes" {
                assert_eq!(fs::read(&file)?, b"modified");
                let retained = root.with_extension("retained");
                fs::rename(&root, &retained)?;
                assert_eq!(materialize(base.path(), &payload, &index, &hash, deadline())?, root);
                assert_eq!(fs::read(file)?, b"original");
                assert_eq!(fs::read(retained.join("prebuilt/manifest.json"))?, b"modified");
            }
        }
        Ok(())
    }
    #[test]
    fn cache_verification_timeout_preserves_an_existing_cache() -> Result<()> {
        let base = private_tempdir()?;
        let (payload, index, hash) = fixture(b"original");
        let root = materialize(base.path(), &payload, &index, &hash, deadline())?;
        let index: Index = serde_json::from_slice(&index)?;
        let files = index.files.iter().map(|file| (file.path.as_str(), file)).collect();

        let error = validate_cached(&root, &files, Instant::now()).unwrap_err();
        assert!(error.to_string().starts_with("Runtime cache verification timed out"), "{error:#}");
        assert!(error.to_string().ends_with("Retry the command."), "{error:#}");
        assert_eq!(fs::read(root.join("prebuilt/manifest.json"))?, b"original");
        validate_cached(&root, &files, deadline())?;
        Ok(())
    }
    #[test]
    fn rejects_invalid_archive_entries_without_publishing() -> Result<()> {
        let (_, index, _) = fixture(b"original");
        let valid = ("prebuilt/manifest.json", b'0', b"original".as_slice(), 0o644);
        for entries in [
            vec![("../escape", b'0', b"".as_slice(), 0o644)],
            vec![("/absolute", b'0', b"".as_slice(), 0o644)],
            vec![("prebuilt/../escape", b'0', b"".as_slice(), 0o644)],
            vec![("prebuilt//manifest.json", b'0', b"original".as_slice(), 0o644)],
            vec![("prebuilt/manifest.json", b'2', b"".as_slice(), 0o644)],
            vec![("prebuilt/manifest.json", b'1', b"".as_slice(), 0o644)],
            vec![("prebuilt/manifest.json", b'6', b"".as_slice(), 0o644)],
            vec![("prebuilt/manifest.json", b'x', b"".as_slice(), 0o644)],
            vec![valid, valid],
            vec![("prebuilt/manifest.json", b'0', b"wrong".as_slice(), 0o644)],
            vec![valid],
        ] {
            let base = private_tempdir()?;
            let payload = archive(&entries);
            let hash = format!("{:x}", Sha256::digest(&payload));
            assert!(materialize(base.path(), &payload, &index, &hash, deadline()).is_err());
            let names =
                fs::read_dir(base.path().join("runtime"))?.collect::<std::io::Result<Vec<_>>>()?;
            assert_eq!(names.len(), 1, "only the lock should remain");
            assert!(names[0].file_name().to_string_lossy().ends_with(".lock"));
        }
        Ok(())
    }
    #[test]
    fn corrupt_archive_and_index_fail_closed() -> Result<()> {
        let base = private_tempdir()?;
        let (mut payload, index, hash) = fixture(b"original");
        payload[12] ^= 1;
        assert!(materialize(base.path(), &payload, &index, &hash, deadline()).is_err());
        let hash = format!("{:x}", Sha256::digest(&payload));
        assert!(materialize(base.path(), &payload, &index, &hash, deadline()).is_err());
        let (payload, _, hash) = fixture(b"original");
        assert!(materialize(base.path(), &payload, b"{}", &hash, deadline()).is_err());
        Ok(())
    }
    #[test]
    fn deadline_and_lock_wait_do_not_publish() -> Result<()> {
        let base = private_tempdir()?;
        let (payload, index, hash) = fixture(b"original");
        assert!(materialize(base.path(), &payload, &index, &hash, Instant::now()).is_err());
        let runtime = base.path().join("runtime");
        private_directory(&runtime)?;
        let lock = acquire_lock(&runtime.join(format!("{hash}.lock")), deadline())?;
        let started = Instant::now();
        let error = materialize(
            base.path(),
            &payload,
            &index,
            &hash,
            started + Duration::from_millis(60),
        )
        .unwrap_err();
        assert!(format!("{error:#}").contains("Could not acquire the runtime cache lock"));
        assert!(format!("{error:#}").contains("timed out"));
        assert!(started.elapsed() < Duration::from_secs(1));
        assert!(!runtime.join(&hash).exists());
        drop(lock);
        materialize(base.path(), &payload, &index, &hash, deadline())?;
        Ok(())
    }
    #[test]
    fn cancellation_while_extracting_cleans_partial_directory() -> Result<()> {
        const CHILD: &str = "MH_TEST_RESOURCE_CANCEL";
        if std::env::var_os(CHILD).is_some() {
            let base = private_tempdir()?;
            let (payload, index, hash) = fixture(&vec![7; 32 * 1024 * 1024]);
            let runtime = base.path().join("runtime");
            let watch = runtime.clone();
            let signal = thread::spawn(move || {
                let end = deadline();
                while Instant::now() < end {
                    if fs::read_dir(&watch).ok().is_some_and(|entries| {
                        entries
                            .flatten()
                            .any(|entry| entry.file_name().to_string_lossy().starts_with('.'))
                    }) {
                        crate::INTERRUPTED
                            .store(libc::SIGTERM, std::sync::atomic::Ordering::Relaxed);
                        return;
                    }
                    thread::sleep(Duration::from_millis(1));
                }
            });
            let error = materialize(base.path(), &payload, &index, &hash, deadline()).unwrap_err();
            signal.join().unwrap();
            assert!(format!("{error:#}").contains("cancelled"));
            assert_eq!(fs::read_dir(runtime)?.count(), 1);
            return Ok(());
        }
        let result = std::process::Command::new(std::env::current_exe()?)
            .args([
                "--exact",
                "runtime_resources::tests::cancellation_while_extracting_cleans_partial_directory",
            ])
            .env(CHILD, "1")
            .output()?;
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stdout)
        );
        Ok(())
    }
    #[test]
    #[cfg(unix)]
    fn cache_configuration_and_unwritable_or_linked_directories() -> Result<()> {
        assert!(configured_cache_base(Some("relative".into()), None).is_err());
        assert_eq!(
            configured_cache_base(None, Some("/home/user".into()))?,
            PathBuf::from("/home/user/Library/Caches/mh")
        );
        assert!(configured_cache_base(None, None).is_err());
        let parent = tempfile::tempdir()?;
        let base = parent.path().join("cache");
        private_directory(&base)?;
        fs::set_permissions(&base, fs::Permissions::from_mode(0o500))?;
        let (payload, index, hash) = fixture(b"original");
        let result = materialize(&base, &payload, &index, &hash, deadline());
        fs::set_permissions(&base, fs::Permissions::from_mode(0o700))?;
        if unsafe { libc::geteuid() } != 0 {
            assert!(result.is_err());
        }
        let link = parent.path().join("linked");
        symlink(&base, &link)?;
        assert!(materialize(&link, &payload, &index, &hash, deadline()).is_err());
        Ok(())
    }
}
