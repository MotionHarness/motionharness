use crate::platform;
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
        Self {
            inner,
            digest: Sha256::new(),
            len: 0,
        }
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
            let nonce = uuid::Uuid::new_v4().as_u128();
            Self {
                device: (nonce >> 64) as u64,
                inode: nonce as u64,
                length: metadata.len(),
                modified: (0, 0),
                changed: (0, 0),
            }
        }
    }
}

pub fn display_path(path: &Path) -> String {
    let canonical =
        |path: &Path| platform::canonicalize(path).unwrap_or_else(|_| platform::simplified(path));
    std::env::current_dir()
        .ok()
        .and_then(|cwd| platform::strip_within(&canonical(path), &canonical(&cwd)))
        .filter(|relative| !relative.as_os_str().is_empty())
        .map_or_else(
            || platform::simplified(path).display().to_string(),
            |relative| relative.display().to_string(),
        )
}

pub fn json(path: &Path) -> Result<Value> {
    serde_json::from_slice(&fs::read(path).with_context(|| format!("Read {}", path.display()))?)
        .with_context(|| format!("Invalid JSON in {}", path.display()))
}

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
    platform::sync_file(temporary.as_file())?;
    #[cfg(unix)]
    temporary.persist(path)?;
    #[cfg(windows)]
    {
        let temp_path = temporary.into_temp_path();
        platform::replace_file(&temp_path, path)?;
        let _ = temp_path.keep();
    }
    platform::sync_directory(
        path.parent()
            .context("Output must have a parent directory")?,
    )
}

pub fn atomic_json(path: &Path, value: &impl serde::Serialize) -> Result<()> {
    let mut bytes = serde_json::to_vec_pretty(value)?;
    bytes.push(b'\n');
    atomic_write(path, &bytes)
}

pub fn private_directory(path: &Path) -> Result<()> {
    platform::private_directory(path)
}

pub fn lock_file(path: &Path) -> Result<File> {
    platform::lock_file(path)
}

pub struct ProjectWriter {
    path: PathBuf,
    token: String,
    lock: File,
}

fn migrate_legacy_state_dir(root: &Path) -> Result<()> {
    let legacy = root.join(".vmg");
    if !root.join(".mh").exists() && legacy.is_dir() {
        fs::rename(&legacy, root.join(".mh"))?;
    }
    Ok(())
}

fn write_new_file(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    if let Err(error) = file
        .write_all(bytes)
        .and_then(|()| platform::sync_file(&file))
    {
        drop(file);
        let _ = fs::remove_file(path);
        return Err(error);
    }
    Ok(())
}

impl ProjectWriter {
    pub fn acquire(root: &Path) -> Result<Self> {
        migrate_legacy_state_dir(root)?;
        fs::create_dir_all(root.join(".mh"))?;
        let lock = platform::project_lock_file(&root.join(".mh/writer.lock"))?;
        match lock.try_lock_exclusive() {
            Ok(()) => {}
            Err(error) if platform::is_unsupported_lock_error(&error) => {}
            Err(error) => {
                return Err(error).context("Workspace is already managed by another session");
            }
        }
        let path = root.join(".mh/writer.json");
        let token = uuid::Uuid::new_v4().to_string();
        let claim_bytes = {
            let mut bytes = serde_json::to_vec_pretty(
                &serde_json::json!({"pid":std::process::id(),"token":token}),
            )?;
            bytes.push(b'\n');
            bytes
        };
        let claim = root.join(".mh").join(format!("writer.{token}.claim"));
        atomic_write(&claim, &claim_bytes)?;
        let acquired = (|| -> Result<()> {
            for _ in 0..3 {
                let link_result = match fs::hard_link(&claim, &path) {
                    Ok(()) => Ok(()),
                    Err(error) if platform::is_unsupported_hard_link_error(&error) => {
                        write_new_file(&path, &claim_bytes)
                    }
                    Err(error) => Err(error),
                };
                match link_result {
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
                        let alive = platform::process_alive(pid as u32);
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
        Ok(Self { path, token, lock })
    }

    pub fn assert(&self) -> Result<()> {
        if json(&self.path)?["token"].as_str() != Some(&self.token) {
            bail!("Workspace writer ownership changed");
        }
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn try_clone_lock(&self) -> std::io::Result<File> {
        self.lock.try_clone()
    }
}

impl Drop for ProjectWriter {
    fn drop(&mut self) {
        if self.assert().is_ok() {
            let _ = fs::remove_file(&self.path);
        }
        let _ = FileExt::unlock(&self.lock);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_ownership_is_exclusive_and_released() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let writer = ProjectWriter::acquire(directory.path())?;
        assert!(ProjectWriter::acquire(directory.path()).is_err());
        writer.assert()?;
        let inherited_lock = writer.try_clone_lock()?;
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

    #[test]
    fn project_writer_tolerates_shared_nas_lock_permissions_and_direct_claim() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let mh_dir = directory.path().join(".mh");
        fs::create_dir_all(&mh_dir)?;
        let lock_path = mh_dir.join("writer.lock");
        fs::write(&lock_path, b"")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&lock_path, fs::Permissions::from_mode(0o777))?;
        }
        let writer = ProjectWriter::acquire(directory.path())?;
        writer.assert()?;
        drop(writer);

        let direct_path = mh_dir.join("direct-claim.json");
        write_new_file(&direct_path, b"{\"ok\":true}\n")?;
        assert_eq!(fs::read(&direct_path)?, b"{\"ok\":true}\n");
        let conflict = write_new_file(&direct_path, b"{\"ok\":false}\n").unwrap_err();
        assert_eq!(conflict.kind(), io::ErrorKind::AlreadyExists);
        Ok(())
    }
}
