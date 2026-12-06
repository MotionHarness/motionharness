use super::*;

#[test]
fn package_manager_shims_are_case_insensitive() -> Result<()> {
    let arguments = vec![std::ffi::OsString::from("--version")];
    let lower = command_line(std::ffi::OsStr::new("npm.cmd"), &arguments)?;
    assert_eq!(lower, command_line(std::ffi::OsStr::new("NPM.CMD"), &arguments)?);
    Ok(())
}

#[test]
fn atomic_import_does_not_replace_an_existing_directory() -> Result<()> {
    let base = tempfile::tempdir()?;
    fs::create_dir(base.path().join("source"))?;
    let parent = cap_std::fs::Dir::open_ambient_dir(base.path(), cap_std::ambient_authority())?;
    crate::atomic_directory::rename_new(
        &parent,
        std::ffi::OsStr::new("source"),
        std::ffi::OsStr::new("target"),
    )?;
    fs::create_dir(base.path().join("source"))?;
    assert!(crate::atomic_directory::rename_new(
        &parent,
        std::ffi::OsStr::new("source"),
        std::ffi::OsStr::new("target")
    )
    .is_err());
    assert!(base.path().join("source").is_dir());
    Ok(())
}

#[test]
fn private_storage_and_junction_validation() -> Result<()> {
    let base = tempfile::tempdir()?;
    let private = base.path().join("private");
    private_directory(&private)?;
    let file = lock_file_in_private_directory(&private.join("lock"))?;
    drop(file);
    fs::hard_link(private.join("lock"), private.join("alias-lock"))?;
    assert!(lock_file_in_private_directory(&private.join("lock")).is_err());
    let alias = base.path().join("alias");
    junction::create(&private, &alias)?;
    assert!(private_directory(&alias).is_err());
    assert!(private_directory(&alias.join("nested")).is_err());
    assert!(!private.join("nested").exists());
    junction::delete(&alias)?;
    assert!(validate_relative("src/con.txt").is_err());
    assert!(validate_relative("src/COM¹.txt").is_err());
    assert!(validate_relative("src/日本語 中文.tsx").is_ok());
    Ok(())
}

fn set_test_dacl(path: &Path, sddl: &str) {
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::{Authorization::*, *},
    };
    unsafe {
        let mut descriptor = std::ptr::null_mut();
        let sddl = windows::wide(sddl);
        assert_ne!(
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                1,
                &mut descriptor,
                std::ptr::null_mut()
            ),
            0
        );
        let mut dacl = std::ptr::null_mut();
        let mut present = 0;
        let mut defaulted = 0;
        assert_ne!(
            GetSecurityDescriptorDacl(descriptor, &mut present, &mut dacl, &mut defaulted),
            0
        );
        let result = SetNamedSecurityInfoW(
            windows::wide(path).as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            dacl,
            std::ptr::null_mut(),
        );
        LocalFree(descriptor);
        assert_eq!(result, 0);
    }
}

#[test]
fn private_storage_rejects_broad_or_missing_dacl() -> Result<()> {
    use windows_sys::Win32::Security::{Authorization::*, *};
    let base = tempfile::tempdir()?;
    let path = base.path().join("public");
    private_directory(&path)?;
    set_test_dacl(&path, "D:P(A;OICI;FA;;;WD)");
    let error = private_directory(&path).unwrap_err();
    assert_eq!(
        crate::host::errors::response(&error)["error"],
        "MotionHarness storage grants access to another principal; choose a private user directory"
    );
    assert!(lock_file(&path.join("lock")).is_err());
    unsafe {
        assert_eq!(
            SetNamedSecurityInfoW(
                windows::wide(&path).as_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            ),
            0
        );
    }
    let error = private_directory(&path).unwrap_err();
    assert!(error.to_string().contains("must be private and owned by this user"));
    Ok(())
}

#[test]
fn private_storage_preserves_parent_inheritance_and_resolves_dot_segments() -> Result<()> {
    let base = tempfile::tempdir()?;
    set_test_dacl(base.path(), "D:P(A;OICI;FA;;;WD)");
    let parent = base.path().join("parent");
    private_directory(&parent.join(r"unused\..\cache"))?;
    assert!(parent.join("cache").is_dir());
    assert!(!parent.join("unused").exists());
    assert!(
        private_directory(&parent).is_err(),
        "ordinary parent must keep the inherited ACL"
    );
    Ok(())
}

#[test]
fn private_storage_repairs_an_owned_project_directory_before_listing() -> Result<()> {
    let base = tempfile::tempdir()?;
    let state = base.path().join(".mh");
    private_directory(&state)?;
    // The owner can repair the DACL despite being denied FILE_LIST_DIRECTORY.
    set_test_dacl(&state, "D:P(D;;0x1;;;WD)(A;OICI;FA;;;WD)");
    assert!(fs::read_dir(&state).is_err());
    windows::protect_project_directory(&state)?;
    assert_eq!(fs::read_dir(&state)?.count(), 0);
    Ok(())
}

#[test]
fn atomic_write_and_content_stamp_detect_replacement() -> Result<()> {
    let base = tempfile::tempdir()?;
    let path = base.path().join("data.json");
    crate::host::files::atomic_write(&path, b"first")?;
    let before = crate::host::files::ContentStamp::read(&path)?;
    crate::host::files::atomic_write(&path, b"other")?;
    assert_ne!(before, crate::host::files::ContentStamp::read(&path)?);
    assert_eq!(fs::read(path)?, b"other");
    Ok(())
}

#[test]
fn long_paths_and_locked_replacements_fail_without_losing_content() -> Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    let base = tempfile::tempdir()?;
    let parent = base
        .path()
        .join("中文 空格")
        .join("a".repeat(100))
        .join("b".repeat(100))
        .join("c".repeat(100));
    private_directory(&parent)?;
    let path = parent.join("data.json");
    crate::host::files::atomic_write(&path, b"before")?;
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&path)?;
    assert!(crate::host::files::atomic_write(&path, b"after").is_err());
    assert_eq!(fs::read(&path)?, b"before");
    drop(held);
    crate::host::files::atomic_write(&path, b"after")?;
    assert_eq!(fs::read(&path)?, b"after");
    Ok(())
}

#[tokio::test]
async fn cancelled_and_timed_out_workers_leave_no_descendants() -> Result<()> {
    use std::time::Duration;
    use tokio_util::sync::CancellationToken;
    for cancelled in [true, false] {
        let base = tempfile::tempdir()?;
        let root = base.path().to_owned();
        let cancel = CancellationToken::new();
        let token = cancel.clone();
        let worker = tokio::spawn(async move {
            crate::host::process::run("node", &["-e".into(),"const cp=require('child_process'),fs=require('fs');const c=cp.spawn(process.execPath,['-e','setInterval(()=>{},1000)']);fs.writeFileSync('ready.json',JSON.stringify([process.pid,c.pid]));setInterval(()=>{},1000);".into()], &root,None,&token,Duration::from_secs(if cancelled{10}else{1})).await
        });
        let ready = base.path().join("ready.json");
        tokio::time::timeout(Duration::from_secs(5), async {
            while !ready.exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await?;
        let pids: Vec<u32> = serde_json::from_slice(&fs::read(ready)?)?;
        if cancelled {
            cancel.cancel();
        }
        assert!(worker.await?.is_err());
        for pid in pids {
            tokio::time::timeout(Duration::from_secs(3), async {
                while process_alive(pid) {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await?;
        }
    }
    Ok(())
}
