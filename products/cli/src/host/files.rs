use anyhow::{bail, Context, Result};
use fs2::FileExt;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;

pub fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn hash_reader(mut source: impl Read) -> io::Result<String> {
    let mut source = HashingReader::new(&mut source);
    io::copy(&mut source, &mut io::sink())?;
    Ok(source.finish().1)
}

pub struct HashingReader<R> {
    inner: R,
    digest: Sha256,
    len: u64,
}
impl<R> HashingReader<R> {
    pub fn new(inner: R) -> Self {
        Self { inner, digest: Sha256::new(), len: 0 }
    }
    pub fn finish(self) -> (u64, String) {
        (self.len, format!("{:x}", self.digest.finalize()))
    }
}
impl<R: Read> Read for HashingReader<R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let count = self.inner.read(buffer)?;
        self.digest.update(&buffer[..count]);
        self.len += count as u64;
        Ok(count)
    }
}

/// ctime detects same-size writes whose mtime was restored; replacing an
/// object changes its inode. Only unchanged, already verified bytes are reused.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct ContentStamp {
    device: u64,
    inode: u64,
    length: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}
impl ContentStamp {
    pub fn read(path: &Path) -> std::io::Result<Self> {
        Ok(Self::from_metadata(&fs::metadata(path)?))
    }
    pub fn from_metadata(metadata: &fs::Metadata) -> Self {
        #[cfg(unix)]
        return Self {
            device: metadata.dev(),
            inode: metadata.ino(),
            length: metadata.len(),
            modified: (metadata.mtime(), metadata.mtime_nsec()),
            changed: (metadata.ctime(), metadata.ctime_nsec()),
        };
        #[cfg(windows)]
        {
            // Windows timestamps alone cannot detect restored same-size writes.
            // A fresh nonce disables metadata-only reuse until an identity stamp
            // with reliable change information is available.
            let nonce=uuid::Uuid::new_v4().as_u128();
            Self {device:(nonce>>64) as u64,inode:nonce as u64,length:metadata.len(),modified:(0,0),changed:(0,0)}
        }
    }
}

/// Receipt paths relative to the caller's working directory when inside it, so
/// they stay short and can be opened directly; other paths remain absolute.
pub fn display_path(path: &Path) -> String {
    let canonical = |path: &Path| fs::canonicalize(path).unwrap_or_else(|_| path.to_owned());
    std::env::current_dir()
        .ok()
        .and_then(|cwd| canonical(path).strip_prefix(canonical(&cwd)).ok().map(Path::to_path_buf))
        .filter(|relative| !relative.as_os_str().is_empty())
        .map_or_else(|| path.display().to_string(), |relative| relative.display().to_string())
}

pub fn json(path: &Path) -> Result<Value> {
    serde_json::from_slice(&fs::read(path).with_context(|| format!("Read {}", path.display()))?)
        .with_context(|| format!("Invalid JSON in {}", path.display()))
}

/// Persist the file and the containing directory before acknowledging a write.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path
        .parent()
        .context("Output must have a parent directory")?;
    atomic_write_in(path, bytes, parent)
}

pub fn atomic_write_in(path: &Path, bytes: &[u8], temporary_directory: &Path) -> Result<()> {
    let parent = path
        .parent()
        .context("Output must have a parent directory")?;
    fs::create_dir_all(parent)?;
    fs::create_dir_all(temporary_directory)?;
    let mut temporary = tempfile::NamedTempFile::new_in(temporary_directory)?;
    temporary.write_all(bytes)?;
    publish_file(temporary, path)
}

pub fn publish_file(temporary: tempfile::NamedTempFile, path: &Path) -> Result<()> {
    temporary.as_file().sync_all()?;
    #[cfg(unix)]
    temporary.persist(path)?;
    #[cfg(windows)]
    crate::platform::windows::replace_file(temporary.path(),path)?;
    crate::platform::sync_directory(path.parent().context("Output must have a parent directory")?)
}

pub fn atomic_json(path: &Path, value: &impl serde::Serialize) -> Result<()> {
    let mut bytes = serde_json::to_vec_pretty(value)?;
    bytes.push(b'\n');
    atomic_write(path, &bytes)
}

pub fn private_directory(path: &Path) -> Result<()> {
    crate::platform::private_directory(path)
}

/// Never unlink a flock file: concurrent processes must lock the same inode.
pub fn lock_file(path: &Path) -> Result<File> {
    crate::platform::lock_file(path)
}

/// The JSON ownership record remains compatible with the previous host. A
/// separate advisory lock serializes recovery without unlinking a live lock.
pub struct ProjectWriter {
    path: PathBuf,
    token: String,
    _lock: File,
}

/// Remove only a dead host's marked scratch directory in the OS temp root.
/// The project writer must already be held by the caller.
pub fn cleanup_previous_scratch(root: &Path) -> Result<()> {
    let Ok(previous) = json(&root.join(".mh/session.json")) else {
        return Ok(());
    };
    let Some(path) = previous["scratch"].as_str().map(std::path::PathBuf::from) else {
        return Ok(());
    };
    let Some(pid) = previous["pid"]
        .as_i64()
        .filter(|pid| *pid > 0 && *pid <= i32::MAX as i64)
    else {
        return Ok(());
    };
    if !path.is_absolute()
        || !path
            .file_name()
            .and_then(|name| name.to_str())
            .and_then(|name| name.strip_prefix("mh-composition-"))
            .is_some_and(|suffix| {
                suffix.len() == 6 && suffix.bytes().all(|byte| byte.is_ascii_alphanumeric())
            })
    {
        return Ok(());
    }
    let temporary = fs::canonicalize(std::env::temp_dir())?;
    if path
        .parent()
        .and_then(|parent| fs::canonicalize(parent).ok())
        .as_ref()
        != Some(&temporary)
    {
        return Ok(());
    }
    let Ok(metadata) = fs::symlink_metadata(&path) else {
        return Ok(());
    };
    if !metadata.is_dir() || crate::platform::is_link(&metadata) {
        return Ok(());
    }
    if crate::platform::process_alive(pid as u32) {
        return Ok(());
    }
    let Ok(owner) = json(&path.join("owner.json")) else {
        return Ok(());
    };
    let Some(token) = owner["token"].as_str().filter(|token| !token.is_empty()) else {
        return Ok(());
    };
    let native_token = previous.get("sessionUrl").unwrap_or(&previous["url"])
        .as_str()
        .and_then(|value| url::Url::parse(value).ok())
        .and_then(|url| url.path().strip_prefix("/s/").map(str::to_owned));
    let matching_root = owner["root"]
        .as_str()
        .and_then(|value| fs::canonicalize(value).ok())
        .as_deref()
        == Some(root);
    if matching_root
        && owner["pid"] == previous["pid"]
        && (previous["api"].as_str() == Some(token) || native_token.as_deref() == Some(token))
    {
        fs::remove_dir_all(path)?;
    }
    Ok(())
}

/// One-time migration: projects created before the `.mh` rename keep their
/// state in `.vmg`; adopt it in place so sessions and checkpoints survive.
fn migrate_legacy_state_dir(root: &Path) -> Result<()> {
    let legacy = root.join(".vmg");
    if !root.join(".mh").exists() && legacy.is_dir() {
        fs::rename(&legacy, root.join(".mh"))?;
    }
    Ok(())
}

impl ProjectWriter {
    pub fn acquire(root: &Path) -> Result<Self> {
        migrate_legacy_state_dir(root)?;
        #[cfg(windows)]
        crate::platform::windows::protect_project_directory(&root.join(".mh"))?;
        #[cfg(unix)]
        fs::create_dir_all(root.join(".mh"))?;
        let lock = crate::platform::lock_file_in_private_directory(&root.join(".mh/writer.lock"))?;
        lock.try_lock_exclusive()
            .context("Workspace is already managed by another session")?;
        let path = root.join(".mh/writer.json");
        let token = uuid::Uuid::new_v4().to_string();
        let claim = root.join(".mh").join(format!("writer.{token}.claim"));
        atomic_json(
            &claim,
            &serde_json::json!({"pid":std::process::id(),"token":token}),
        )?;
        let acquired = (|| -> Result<()> {
            for _ in 0..3 {
                match fs::hard_link(&claim, &path) {
                    Ok(()) => return Ok(()),
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                        let observed =
                            fs::read(&path).context("Workspace writer lock is unreadable")?;
                        let owner: Value = serde_json::from_slice(&observed)?;
                        let pid = owner["pid"]
                            .as_i64()
                            .filter(|pid| *pid > 0 && *pid <= i32::MAX as i64)
                            .context("Invalid workspace writer lock")?
                            as i32;
                        if !owner["token"].is_string() {
                            bail!("Invalid workspace writer lock");
                        }
                        let alive = crate::platform::process_alive(pid as u32);
                        if alive {
                            bail!("Workspace is already managed by process {pid}");
                        }
                        if fs::read(&path)? == observed {
                            fs::remove_file(&path)?;
                        }
                    }
                    Err(error) => return Err(error.into()),
                }
            }
            bail!("Workspace writer changed during acquisition")
        })();
        let _ = fs::remove_file(&claim);
        acquired?;
        Ok(Self {
            path,
            token,
            _lock: lock,
        })
    }

    pub fn assert(&self) -> Result<()> {
        if json(&self.path)?["token"].as_str() != Some(&self.token) {
            bail!("Workspace writer ownership changed");
        }
        Ok(())
    }
}

impl Drop for ProjectWriter {
    fn drop(&mut self) {
        if self.assert().is_ok() {
            let _ = fs::remove_file(&self.path);
        }
        // Closing only our descriptor can leave a forked child's copy holding
        // the flock until exec. Ownership ends here, even if that copy survives.
        let _ = FileExt::unlock(&self._lock);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_scratch_cleanup_requires_matching_dead_owner() -> Result<()> {
        let project = tempfile::tempdir()?;
        let root = fs::canonicalize(project.path())?;
        let _writer = ProjectWriter::acquire(&root)?;
        let scratch = tempfile::Builder::new()
            .prefix("mh-composition-")
            .tempdir()?;
        let token = "scratch-token";
        let record = serde_json::json!({"pid":i32::MAX,"scratch":scratch.path(),"url":format!("http://127.0.0.1:1/s/{token}"),"api":"/api"});
        atomic_json(&root.join(".mh/session.json"), &record)?;
        atomic_json(
            &scratch.path().join("owner.json"),
            &serde_json::json!({"root":root,"pid":i32::MAX,"token":"wrong"}),
        )?;
        cleanup_previous_scratch(&root)?;
        assert!(scratch.path().exists());
        let alive = serde_json::json!({"pid":std::process::id(),"scratch":scratch.path(),"url":format!("http://127.0.0.1:1/s/{token}"),"api":"/api"});
        atomic_json(&root.join(".mh/session.json"), &alive)?;
        atomic_json(
            &scratch.path().join("owner.json"),
            &serde_json::json!({"root":root,"pid":std::process::id(),"token":token}),
        )?;
        cleanup_previous_scratch(&root)?;
        assert!(scratch.path().exists());
        atomic_json(&root.join(".mh/session.json"), &record)?;
        let other = tempfile::tempdir()?;
        atomic_json(
            &scratch.path().join("owner.json"),
            &serde_json::json!({"root":other.path(),"pid":i32::MAX,"token":token}),
        )?;
        cleanup_previous_scratch(&root)?;
        assert!(scratch.path().exists());
        atomic_json(
            &scratch.path().join("owner.json"),
            &serde_json::json!({"root":root,"pid":i32::MAX,"token":token}),
        )?;
        cleanup_previous_scratch(&root)?;
        assert!(!scratch.path().exists());
        Ok(())
    }

    #[test]
    fn project_ownership_is_exclusive_and_released() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let writer = ProjectWriter::acquire(directory.path())?;
        assert!(ProjectWriter::acquire(directory.path()).is_err());
        writer.assert()?;
        // A concurrent fork can retain this open file description until exec.
        // Releasing project ownership must not depend on that child closing it.
        let inherited_lock = writer._lock.try_clone()?;
        drop(writer);
        assert!(!directory.path().join(".mh/writer.json").exists());
        let replacement = ProjectWriter::acquire(directory.path())?;
        drop(inherited_lock);
        assert!(ProjectWriter::acquire(directory.path()).is_err());
        replacement.assert()?;
        Ok(())
    }

    #[test]
    fn legacy_state_dir_is_adopted_on_acquire() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let legacy = directory.path().join(".vmg");
        fs::create_dir_all(&legacy)?;
        fs::write(legacy.join("session.json"), b"{}")?;
        let writer = ProjectWriter::acquire(directory.path())?;
        assert!(!legacy.exists());
        assert!(directory.path().join(".mh/session.json").exists());
        drop(writer);
        // An existing `.mh` wins; a leftover `.vmg` is left untouched.
        fs::create_dir_all(&legacy)?;
        fs::write(legacy.join("stale.json"), b"{}")?;
        let writer = ProjectWriter::acquire(directory.path())?;
        assert!(legacy.join("stale.json").exists());
        drop(writer);
        Ok(())
    }

    #[test]
    fn never_removes_another_owners_record() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let writer = ProjectWriter::acquire(directory.path())?;
        atomic_json(
            &directory.path().join(".mh/writer.json"),
            &serde_json::json!({"pid":std::process::id(),"token":"replacement"}),
        )?;
        assert!(writer.assert().is_err());
        drop(writer);
        assert_eq!(
            json(&directory.path().join(".mh/writer.json"))?["token"],
            "replacement"
        );
        assert!(ProjectWriter::acquire(directory.path()).is_err());
        Ok(())
    }
}
