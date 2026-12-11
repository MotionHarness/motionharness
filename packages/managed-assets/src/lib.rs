pub mod archive;
pub mod browser;
pub mod engine;
pub mod fs_util;
pub mod manager;
pub mod media;
pub mod paths;
pub mod pnpm;
pub mod receipt;

pub use archive::{
    extract_archive, extract_archive_file, parse_checksums, sha256_bytes, sha256_file,
    sha256_file_cancellable, strip_top_directory, validate_archive_relative, ArchiveFormat,
    Checksum, ExtractedFile,
};
pub use engine::{
    fetch_bytes, parse_content_range, provision_asset, AssetError, AssetSpec, AssetStatus,
    DownloadSource,
};
pub use manager::{AssetManager, AssetProvider};
pub use paths::{
    auto_download_enabled, default_cache_base, download_base_urls, env_override,
    legacy_mh_cache_seeds, seed_reuse_enabled, CorruptPolicy, StoragePolicy,
};
pub use receipt::{
    build_receipt_from_dir, read_receipt, receipt_path, verify_receipt, write_receipt,
    AssetReceipt, ReceiptFile, RECEIPT_FILENAME,
};

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::GzEncoder, Compression};
    use std::{
        fs,
        io::{BufRead, BufReader, Cursor, Read, Write},
        net::{TcpListener, TcpStream},
        path::PathBuf,
        sync::{
            atomic::{AtomicBool, AtomicUsize, Ordering},
            Arc, Mutex,
        },
        time::Duration,
    };

    fn make_tar_gz(entries: &[(&str, u32, &[u8])]) -> (Vec<u8>, String) {
        let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
        for (name, mode, bytes) in entries {
            let mut header = tar::Header::new_ustar();
            header.set_size(bytes.len() as u64);
            header.set_mode(*mode);
            header.set_cksum();
            tar.append_data(&mut header, name, *bytes).unwrap();
        }
        let raw = tar.into_inner().unwrap().finish().unwrap();
        let digest = sha256_bytes(&raw);
        (raw, digest)
    }

    struct RangeStubServer {
        url: String,
        requests: Arc<AtomicUsize>,
        stop: Arc<AtomicBool>,
        handle: Option<std::thread::JoinHandle<()>>,
    }

    impl Drop for RangeStubServer {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            if let Some(addr) = self
                .url
                .strip_prefix("http://")
                .and_then(|s| s.split('/').next())
            {
                let _ = TcpStream::connect(addr);
            }
            if let Some(handle) = self.handle.take() {
                let _ = handle.join();
            }
        }
    }

    fn spawn_range_server(
        body: Vec<u8>,
        truncate_first_at: Option<usize>,
        delay_per_chunk: Duration,
    ) -> RangeStubServer {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let requests = Arc::new(AtomicUsize::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let req_count = requests.clone();
        let stop_flag = stop.clone();

        let handle = std::thread::spawn(move || {
            for stream in listener.incoming() {
                if stop_flag.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(mut stream) = stream else { break };
                let idx = req_count.fetch_add(1, Ordering::SeqCst);
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut range_start: Option<usize> = None;
                let mut line = String::new();
                loop {
                    line.clear();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                        break;
                    }
                    let lower = line.to_ascii_lowercase();
                    if let Some(val) = lower.strip_prefix("range: bytes=") {
                        if let Some(start_s) = val.trim().split('-').next() {
                            range_start = start_s.parse::<usize>().ok();
                        }
                    }
                }
                let total = body.len();
                let (status_line, extra_hdr, slice) = if let Some(start) = range_start {
                    if start >= total {
                        let _ = stream.write_all(
                            format!(
                                "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{total}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                            )
                            .as_bytes(),
                        );
                        continue;
                    }
                    (
                        "HTTP/1.1 206 Partial Content",
                        format!("Content-Range: bytes {start}-{}/{total}\r\n", total - 1),
                        &body[start..],
                    )
                } else {
                    ("HTTP/1.1 200 OK", String::new(), body.as_slice())
                };
                let send_len = if idx == 0 {
                    truncate_first_at.unwrap_or(slice.len()).min(slice.len())
                } else {
                    slice.len()
                };
                let header = format!(
                    "{status_line}\r\n{extra_hdr}Content-Length: {}\r\nConnection: close\r\n\r\n",
                    slice.len()
                );
                if stream.write_all(header.as_bytes()).is_err() {
                    continue;
                }
                for chunk in slice[..send_len].chunks(16) {
                    if !delay_per_chunk.is_zero() {
                        std::thread::sleep(delay_per_chunk);
                    }
                    if stream.write_all(chunk).is_err() {
                        break;
                    }
                }
                let _ = stream.flush();
            }
        });

        RangeStubServer {
            url: format!("http://{addr}/asset.tar.gz"),
            requests,
            stop,
            handle: Some(handle),
        }
    }

    #[test]
    fn extract_tar_gz_and_zip_preserve_executables_and_reject_traversal() -> anyhow::Result<()> {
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

        assert!(validate_archive_relative("../escape").is_err());
        assert!(validate_archive_relative("/abs").is_err());
        assert!(validate_archive_relative("a\\b").is_err());
        assert!(
            parse_checksums(&format!("{}  file.tar.gz\n", "a".repeat(64)), "file.tar.gz").is_some()
        );
        assert!(parse_checksums("bad  file.tar.gz\n", "file.tar.gz").is_none());
        Ok(())
    }

    #[test]
    fn resumes_interrupted_download_with_http_range() -> anyhow::Result<()> {
        let (archive, sha) = make_tar_gz(&[("tool", 0o755, b"hello-resumable-payload-0123456789")]);
        let cut = archive.len() / 2;
        let server = spawn_range_server(archive.clone(), Some(cut), Duration::ZERO);
        let root = tempfile::tempdir()?;
        let policy = StoragePolicy::app_managed(root.path().to_path_buf(), Vec::new(), Vec::new());
        let spec = AssetSpec {
            category: "tools".to_owned(),
            entry_name: "demo-1.0".to_owned(),
            sources: vec![DownloadSource {
                url: server.url.clone(),
                checksum: Checksum::Sha256(sha),
            }],
            format: ArchiveFormat::TarGz,
            strip_prefix: String::new(),
            expected_size: Some(archive.len() as u64),
            max_bytes: 1024 * 1024,
            timeout: Duration::from_secs(10),
            allowed_files: None,
            expected_file_sha256s: None,
            user_agent: "Test/0.1".to_owned(),
        };
        let cancel = AtomicBool::new(false);
        let first = provision_asset(
            &policy,
            &spec,
            true,
            None,
            &cancel,
            |d| d.join("tool").is_file(),
            |d| {
                anyhow::ensure!(d.join("tool").is_file(), "missing tool");
                Ok(())
            },
            |_| Ok(()),
            |_, mode| mode.is_some_and(|m| m & 0o111 != 0),
            || Ok(()),
            &mut |_| {},
        );
        assert!(first.is_err());
        let part = spec.part_file_path(&root.path().join("tools"));
        assert_eq!(fs::metadata(&part)?.len() as usize, cut);

        let dir = provision_asset(
            &policy,
            &spec,
            true,
            None,
            &cancel,
            |d| d.join("tool").is_file(),
            |d| {
                anyhow::ensure!(d.join("tool").is_file(), "missing tool");
                Ok(())
            },
            |_| Ok(()),
            |_, mode| mode.is_some_and(|m| m & 0o111 != 0),
            || Ok(()),
            &mut |_| {},
        )?;
        assert_eq!(fs::read(dir.join("tool"))?, b"hello-resumable-payload-0123456789");
        assert_eq!(server.requests.load(Ordering::SeqCst), 2);
        assert!(!part.exists());
        Ok(())
    }

    #[test]
    fn manager_deduplicates_concurrent_callers_and_emits_progress() -> anyhow::Result<()> {
        struct DemoProvider {
            policy: StoragePolicy,
            spec: AssetSpec,
        }
        impl AssetProvider for DemoProvider {
            fn find_installed(&self) -> Option<PathBuf> {
                let target = self
                    .policy
                    .root
                    .join(&self.spec.category)
                    .join(&self.spec.entry_name);
                target.join("tool").is_file().then_some(target)
            }
            fn provision(
                &self,
                cancel: &AtomicBool,
                on_status: &mut dyn FnMut(AssetStatus),
            ) -> Result<PathBuf, AssetError> {
                provision_asset(
                    &self.policy,
                    &self.spec,
                    true,
                    None,
                    cancel,
                    |d| d.join("tool").is_file(),
                    |d| {
                        anyhow::ensure!(d.join("tool").is_file(), "missing tool");
                        Ok(())
                    },
                    |_| Ok(()),
                    |_, mode| mode.is_some_and(|m| m & 0o111 != 0),
                    || Ok(()),
                    on_status,
                )
            }
        }

        let (archive, sha) = make_tar_gz(&[("tool", 0o755, b"singleflight-payload-0123456789")]);
        let server = spawn_range_server(archive.clone(), None, Duration::from_millis(2));
        let root = tempfile::tempdir()?;
        let spec = AssetSpec {
            category: "tools".to_owned(),
            entry_name: "sf-1.0".to_owned(),
            sources: vec![DownloadSource {
                url: server.url.clone(),
                checksum: Checksum::Sha256(sha),
            }],
            format: ArchiveFormat::TarGz,
            strip_prefix: String::new(),
            expected_size: Some(archive.len() as u64),
            max_bytes: 1024 * 1024,
            timeout: Duration::from_secs(10),
            allowed_files: None,
            expected_file_sha256s: None,
            user_agent: "Test/0.1".to_owned(),
        };
        let manager = Arc::new(AssetManager::new(Arc::new(DemoProvider {
            policy: StoragePolicy::app_managed(root.path().to_path_buf(), Vec::new(), Vec::new()),
            spec,
        })));
        let events = Arc::new(Mutex::new(Vec::<AssetStatus>::new()));
        let events_cb = events.clone();
        manager.subscribe(move |status| events_cb.lock().unwrap().push(status));

        let mut handles = Vec::new();
        for _ in 0..3 {
            let m = manager.clone();
            handles.push(std::thread::spawn(move || {
                m.ensure_ready(&AtomicBool::new(false))
            }));
        }
        for handle in handles {
            let dir = handle.join().unwrap()?;
            assert!(dir.join("tool").is_file());
        }
        assert_eq!(server.requests.load(Ordering::SeqCst), 1);
        let seen = events.lock().unwrap();
        assert!(seen
            .iter()
            .any(|s| matches!(s, AssetStatus::Downloading { .. })));
        assert!(seen.iter().any(|s| matches!(s, AssetStatus::Installing)));
        assert!(seen.iter().any(|s| matches!(s, AssetStatus::Ready { .. })));
        Ok(())
    }

    #[test]
    fn quarantine_and_redownload_heals_same_size_tampering() -> anyhow::Result<()> {
        let (archive, sha) = make_tar_gz(&[("tool", 0o755, b"good")]);
        let server = spawn_range_server(archive.clone(), None, Duration::ZERO);
        let root = tempfile::tempdir()?;
        let policy = StoragePolicy::app_managed(root.path().to_path_buf(), Vec::new(), Vec::new());
        let spec = AssetSpec {
            category: "tools".to_owned(),
            entry_name: "heal-1.0".to_owned(),
            sources: vec![DownloadSource {
                url: server.url.clone(),
                checksum: Checksum::Sha256(sha),
            }],
            format: ArchiveFormat::TarGz,
            strip_prefix: String::new(),
            expected_size: Some(archive.len() as u64),
            max_bytes: 1024 * 1024,
            timeout: Duration::from_secs(10),
            allowed_files: None,
            expected_file_sha256s: None,
            user_agent: "Test/0.1".to_owned(),
        };
        let cancel = AtomicBool::new(false);
        let dir = provision_asset(
            &policy,
            &spec,
            true,
            None,
            &cancel,
            |d| d.join("tool").is_file(),
            |d| {
                anyhow::ensure!(d.join("tool").is_file(), "missing tool");
                Ok(())
            },
            |_| Ok(()),
            |_, mode| mode.is_some_and(|m| m & 0o111 != 0),
            || Ok(()),
            &mut |_| {},
        )?;
        assert_eq!(fs::read(dir.join("tool"))?, b"good");

        fs::write(dir.join("tool"), b"evil")?;
        let healed = provision_asset(
            &policy,
            &spec,
            true,
            None,
            &cancel,
            |d| d.join("tool").is_file(),
            |d| {
                anyhow::ensure!(d.join("tool").is_file(), "missing tool");
                Ok(())
            },
            |_| Ok(()),
            |_, mode| mode.is_some_and(|m| m & 0o111 != 0),
            || Ok(()),
            &mut |_| {},
        )?;
        assert_eq!(healed, dir);
        assert_eq!(fs::read(healed.join("tool"))?, b"good");
        assert_eq!(server.requests.load(Ordering::SeqCst), 2);
        Ok(())
    }

    #[test]
    fn parses_content_range_headers() {
        assert_eq!(
            parse_content_range("bytes 100-199/500"),
            Some((100, 199, Some(500)))
        );
        assert_eq!(parse_content_range("bytes 0-9/*"), Some((0, 9, None)));
        assert_eq!(parse_content_range("items 0-9/10"), None);
    }

    #[test]
    fn rejects_invalid_checksum_and_cleans_partial_file() -> anyhow::Result<()> {
        let (archive, _) = make_tar_gz(&[("tool", 0o755, b"payload")]);
        let server = spawn_range_server(archive.clone(), None, Duration::ZERO);
        let root = tempfile::tempdir()?;
        let policy = StoragePolicy::app_managed(root.path().to_path_buf(), Vec::new(), Vec::new());
        let spec = AssetSpec {
            category: "tools".to_owned(),
            entry_name: "bad-hash-1.0".to_owned(),
            sources: vec![DownloadSource {
                url: server.url.clone(),
                checksum: Checksum::Sha256("0".repeat(64)),
            }],
            format: ArchiveFormat::TarGz,
            strip_prefix: String::new(),
            expected_size: Some(archive.len() as u64),
            max_bytes: 1024 * 1024,
            timeout: Duration::from_secs(10),
            allowed_files: None,
            expected_file_sha256s: None,
            user_agent: "Test/0.1".to_owned(),
        };
        let cancel = AtomicBool::new(false);
        let err = provision_asset(
            &policy,
            &spec,
            true,
            None,
            &cancel,
            |d| d.join("tool").is_file(),
            |_| Ok(()),
            |_| Ok(()),
            |_, _| false,
            || Ok(()),
            &mut |_| {},
        )
        .unwrap_err();
        assert!(err.to_string().contains("digest mismatch"));
        assert!(!spec.part_file_path(&root.path().join("tools")).exists());
        assert!(!root.path().join("tools").join("bad-hash-1.0").exists());
        let mut cursor = Cursor::new(archive);
        let mut buf = Vec::new();
        cursor.read_to_end(&mut buf)?;
        assert!(!buf.is_empty());
        Ok(())
    }
}
