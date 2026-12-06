use anyhow::{bail, Result};
use std::{
    ffi::OsStr,
    fs::{self, File},
    io,
    os::windows::{
        ffi::OsStrExt,
        fs::OpenOptionsExt,
        io::{AsRawHandle, FromRawHandle},
    },
    path::{Path, PathBuf},
};
use windows_sys::Win32::{
    Foundation::*,
    Security::{Authorization::*, *},
    Storage::FileSystem::*,
    System::Threading::*,
    UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
};

pub fn wide(value: impl AsRef<OsStr>) -> Vec<u16> {
    value.as_ref().encode_wide().chain(Some(0)).collect()
}
fn file_path(path: &Path) -> Vec<u16> {
    // Verbatim Win32 paths must already have normalized separators and dots.
    let absolute = std::path::absolute(path).unwrap_or_else(|_| path.to_owned());
    let path = absolute.as_path();
    let value = path.as_os_str().to_string_lossy();
    if value.starts_with(r"\\?\") {
        return wide(path);
    }
    if let Some(unc) = value.strip_prefix(r"\\") {
        return wide(format!(r"\\?\UNC\{unc}"));
    }
    if path.is_absolute() {
        return wide(format!(r"\\?\{value}"));
    }
    wide(path)
}
fn checked(ok: i32) -> io::Result<()> {
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub struct Handle(pub HANDLE);
unsafe impl Send for Handle {}
unsafe impl Sync for Handle {}
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

pub fn isolate_standard_handles() -> Result<()> {
    use windows_sys::Win32::System::Console::*;
    // Rust duplicates explicitly selected stdio for each child. The original
    // inherited Node pipes must not leak into an independent daemon/uploader.
    unsafe {
        for kind in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
            let handle = GetStdHandle(kind);
            let mut flags = 0;
            if !handle.is_null()
                && handle != INVALID_HANDLE_VALUE
                && GetHandleInformation(handle, &mut flags) != 0
                && flags & HANDLE_FLAG_INHERIT != 0
            {
                checked(SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0))?;
            }
        }
    }
    Ok(())
}

/// A forcibly terminated npm wrapper must not leave its native command alive.
/// Child guards observe our exit and close their Jobs; daemons run independently.
pub fn watch_wrapper() -> Result<()> {
    let Some(pid) = std::env::var_os("MH_WINDOWS_WRAPPER_PID") else {
        return Ok(());
    };
    let pid: u32 = pid
        .to_str()
        .ok_or_else(|| anyhow::anyhow!("Invalid MotionHarness wrapper PID"))?
        .parse()?;
    let parent = unsafe { OpenProcess(0x00100000, 0, pid) };
    if parent.is_null() {
        bail!("MotionHarness npm wrapper exited before command startup");
    }
    let parent = Handle(parent);
    std::thread::Builder::new()
        .name("npm-wrapper-watch".into())
        .spawn(move || {
            let parent = parent;
            if unsafe { WaitForSingleObject(parent.0, INFINITE) } == WAIT_OBJECT_0 {
                std::process::exit(1);
            }
        })?;
    Ok(())
}

fn user_sid() -> Result<Vec<u32>> {
    unsafe {
        let mut token = std::ptr::null_mut();
        checked(OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_QUERY,
            &mut token,
        ))?;
        let token = Handle(token);
        let mut size = 0;
        GetTokenInformation(token.0, TokenUser, std::ptr::null_mut(), 0, &mut size);
        let mut data = vec![0usize; (size as usize).div_ceil(std::mem::size_of::<usize>())];
        checked(GetTokenInformation(
            token.0,
            TokenUser,
            data.as_mut_ptr().cast(),
            size,
            &mut size,
        ))?;
        let sid = (*(data.as_ptr().cast::<TOKEN_USER>())).User.Sid;
        let size = GetLengthSid(sid);
        let mut result = vec![0u32; (size as usize).div_ceil(4)];
        checked(CopySid(size, result.as_mut_ptr().cast(), sid))?;
        Ok(result)
    }
}

/// Signals that this process runs with a restricted token or in an
/// AppContainer, as agent sandboxes on Windows do.
pub fn token_confinement() -> Vec<&'static str> {
    let mut signals = Vec::new();
    unsafe {
        let mut token = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return signals;
        }
        let token = Handle(token);
        if IsTokenRestricted(token.0) != 0 {
            signals.push("restricted-token");
        }
        let mut app_container: u32 = 0;
        let mut size = 0;
        if GetTokenInformation(token.0, TokenIsAppContainer, (&mut app_container as *mut u32).cast(), 4, &mut size) != 0 && app_container != 0 {
            signals.push("appcontainer");
        }
    }
    signals
}

/// Whether the Job this process belongs to kills its members when it closes,
/// and whether children may leave it. `None` outside a Job.
pub fn job_limits() -> Option<(bool, bool)> {
    use windows_sys::Win32::System::JobObjects::*;
    unsafe {
        let mut in_job = 0;
        if IsProcessInJob(GetCurrentProcess(), std::ptr::null_mut(), &mut in_job) == 0 || in_job == 0 {
            return None;
        }
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        // A null Job handle queries the Job of the calling process.
        if QueryInformationJobObject(std::ptr::null_mut(), JobObjectExtendedLimitInformation, (&mut limits as *mut JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(), std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32, std::ptr::null_mut()) == 0 {
            return None;
        }
        let flags = limits.BasicLimitInformation.LimitFlags;
        Some((flags & JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE != 0, flags & (JOB_OBJECT_LIMIT_BREAKAWAY_OK | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK) != 0))
    }
}

struct LocalMemory(*mut std::ffi::c_void);

impl Drop for LocalMemory {
    fn drop(&mut self) {
        unsafe { LocalFree(self.0) };
    }
}

/// Security attributes for newly created storage. A full administrator token
/// can default to the Administrators group as owner, even under LocalAppData.
pub struct PrivateSecurity {
    descriptor: LocalMemory,
}

impl PrivateSecurity {
    pub fn new() -> Result<Self> {
        unsafe {
            let sid = user_sid()?;
            let mut sid_text = std::ptr::null_mut();
            checked(ConvertSidToStringSidW(
                sid.as_ptr().cast_mut().cast(),
                &mut sid_text,
            ))?;
            let sid_text = LocalMemory(sid_text.cast());
            let start = sid_text.0.cast::<u16>();
            let mut length = 0;
            while *start.add(length) != 0 {
                length += 1;
            }
            let text = String::from_utf16_lossy(std::slice::from_raw_parts(start, length));
            let sddl = wide(format!(
                "O:{text}D:P(A;OICI;FA;;;{text})(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)"
            ));
            let mut descriptor = std::ptr::null_mut();
            checked(ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                std::ptr::null_mut(),
            ))?;
            Ok(Self {
                descriptor: LocalMemory(descriptor),
            })
        }
    }

    fn attributes(&self) -> SECURITY_ATTRIBUTES {
        SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: self.descriptor.0,
            bInheritHandle: 0,
        }
    }

    fn create_directory(&self, path: &Path) -> io::Result<()> {
        unsafe {
            checked(CreateDirectoryW(
                file_path(path).as_ptr(),
                &self.attributes(),
            ))
        }
    }

    pub fn prepare_resource_parent(&self, staging: &Path, parent: &Path) -> Result<()> {
        reject_reparse_ancestors(parent)?;
        // The parent comes from a validated archive entry. Only create
        // private ancestors inside the extraction directory.
        let missing: Vec<_> = parent
            .ancestors()
            .take_while(|path| *path != staging && !path.exists())
            .collect();
        for directory in missing.into_iter().rev() {
            allow_existing_directory(directory, self.create_directory(directory))?;
        }
        validate_directory(parent)
    }

    fn open_file(
        &self,
        path: &Path,
        access: u32,
        disposition: FILE_CREATION_DISPOSITION,
    ) -> io::Result<File> {
        unsafe {
            let handle = CreateFileW(
                file_path(path).as_ptr(),
                access,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                &self.attributes(),
                disposition,
                FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            );
            if handle == INVALID_HANDLE_VALUE {
                return Err(io::Error::last_os_error());
            }
            Ok(File::from_raw_handle(handle))
        }
    }

    pub fn create_file(&self, path: &Path) -> io::Result<File> {
        self.open_file(path, GENERIC_WRITE, CREATE_NEW)
    }

    pub fn temp_directory(&self, parent: &Path, prefix: &str) -> io::Result<PrivateTempDir> {
        let path = parent.join(format!("{prefix}{}", uuid::Uuid::new_v4().simple()));
        self.create_directory(&path)?;
        Ok(PrivateTempDir(path))
    }
}

pub struct PrivateTempDir(PathBuf);

impl PrivateTempDir {
    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for PrivateTempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(super) fn open_private_lock(path: &Path) -> Result<File> {
    // OPEN_ALWAYS applies the descriptor only to new locks.
    let file =
        PrivateSecurity::new()?.open_file(path, GENERIC_READ | GENERIC_WRITE, OPEN_ALWAYS)?;
    super::validate_lock_file(path, file)
}

pub fn private_directory(path: &Path) -> Result<()> {
    directory(path, false)
}

pub fn protect_project_directory(path: &Path) -> Result<()> {
    directory(path, true)
}

fn directory(path: &Path, repair_owned: bool) -> Result<()> {
    reject_reparse_ancestors(path)?;
    if path.exists() {
        if repair_owned {
            protect_owned_directory(path)?;
        }
    } else {
        // Only the requested directory is private. Let ordinary parents
        // inherit permissions, and resolve '..' before creating any of them.
        let absolute = std::path::absolute(path)?;
        let security = PrivateSecurity::new()?;
        let mut created = security.create_directory(&absolute);
        if created
            .as_ref()
            .is_err_and(|error| error.kind() == io::ErrorKind::NotFound)
        {
            if let Some(parent) = absolute.parent() {
                fs::create_dir_all(parent)?;
                created = security.create_directory(&absolute);
            }
        }
        allow_existing_directory(&absolute, created)?;
    }
    validate_directory(path)
}

fn allow_existing_directory(path: &Path, created: io::Result<()>) -> Result<()> {
    match created {
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => reject_reparse_point(path),
        result => Ok(result?),
    }
}

fn reject_reparse_point(path: &Path) -> Result<()> {
    if fs::symlink_metadata(path).is_ok_and(|stat| super::is_link(&stat)) {
        bail!(
            "Private MotionHarness storage cannot traverse a reparse point: {}",
            path.display()
        );
    }
    Ok(())
}

fn reject_reparse_ancestors(path: &Path) -> Result<()> {
    for ancestor in path.ancestors() {
        reject_reparse_point(ancestor)?;
    }
    Ok(())
}

fn validate_directory(path: &Path) -> Result<()> {
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_dir() || super::is_link(&metadata) {
        bail!("Invalid private MotionHarness directory");
    }
    validate_private_handle(&file)
}

fn protect_owned_directory(path: &Path) -> Result<()> {
    let name = file_path(path);
    unsafe {
        let sid = user_sid()?;
        let mut owner = std::ptr::null_mut();
        let mut descriptor = std::ptr::null_mut();
        let result = GetNamedSecurityInfoW(
            name.as_ptr(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION,
            &mut owner,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut descriptor,
        );
        if result != ERROR_SUCCESS {
            return Err(io::Error::from_raw_os_error(result as i32).into());
        }
        let _descriptor = LocalMemory(descriptor);
        if owner.is_null() || EqualSid(owner, sid.as_ptr().cast_mut().cast()) == 0 {
            let account = match (std::env::var("USERDOMAIN"), std::env::var("USERNAME")) {
                (Ok(domain), Ok(user)) if !domain.is_empty() => format!("{domain}\\{user}"),
                (_, Ok(user)) => user,
                _ => "%USERNAME%".into(),
            };
            bail!("{}", super::ownership_hint(path, &account));
        }
        let security = PrivateSecurity::new()?;
        let mut dacl = std::ptr::null_mut();
        let mut present = 0;
        let mut defaulted = 0;
        checked(GetSecurityDescriptorDacl(
            security.descriptor.0,
            &mut present,
            &mut dacl,
            &mut defaulted,
        ))?;
        // The owner can repair the DACL without ordinary directory read access.
        let result = SetNamedSecurityInfoW(
            name.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            dacl,
            std::ptr::null_mut(),
        );
        if result != ERROR_SUCCESS {
            return Err(io::Error::from_raw_os_error(result as i32).into());
        }
        Ok(())
    }
}

/// Windows can use Builtin Administrators as the default owner for files made
/// by an elevated process. This is still an error for ordinary private storage.
#[derive(Debug)]
struct AdministratorsOwner;

impl std::fmt::Display for AdministratorsOwner {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("MotionHarness storage must be private and owned by this user (owner is Administrators)")
    }
}

impl std::error::Error for AdministratorsOwner {}

#[cfg(test)]
#[test]
fn studio_response_preserves_the_administrators_owner_diagnostic() {
    let error = AdministratorsOwner.into();
    assert_eq!(
        crate::host::errors::response(&error)["error"],
        "MotionHarness storage must be private and owned by this user (owner is Administrators)"
    );
}

/// Pre-consent telemetry used the token's default owner for its directory and
/// upload lock. Never replace them: doing so would fork the queue or its lock.
/// Only the default telemetry store opts in, and only after strict validation
/// identifies the owner as the *only* mismatch.
pub(crate) fn migrate_legacy_telemetry_owner<T>(path: &Path, open: impl Fn() -> Result<T>) -> Result<T> {
    match open() {
        Err(error) if error.is::<AdministratorsOwner>() => (),
        result => return result,
    }
    reject_reparse_ancestors(path)?;
    let file = fs::OpenOptions::new()
        .access_mode(READ_CONTROL | WRITE_OWNER | FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)?;
    // Re-check on the very handle we modify. Another process may already have
    // migrated it. Do not change the DACL or take ownership of another user's file.
    match validate_private_handle(&file) {
        Err(error) if error.is::<AdministratorsOwner>() => unsafe {
            let sid = user_sid()?;
            let result = SetSecurityInfo(file.as_raw_handle(), SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION,
                sid.as_ptr().cast_mut().cast(), std::ptr::null_mut(), std::ptr::null(), std::ptr::null());
            if result != ERROR_SUCCESS {
                return Err(io::Error::from_raw_os_error(result as i32).into());
            }
        },
        result => result?,
    }
    open()
}

pub fn validate_private_handle(file: &File) -> Result<()> {
    let metadata = file.metadata()?;
    if super::is_link(&metadata) {
        bail!("Private MotionHarness file is a reparse point");
    }
    unsafe {
        if metadata.is_file() {
            let mut identity: BY_HANDLE_FILE_INFORMATION = std::mem::zeroed();
            checked(GetFileInformationByHandle(file.as_raw_handle(), &mut identity))?;
            if identity.nNumberOfLinks != 1 {
                bail!("Private MotionHarness file cannot have multiple hard links");
            }
        }
        let sid = user_sid()?;
        let mut owner = std::ptr::null_mut();
        let mut dacl = std::ptr::null_mut();
        let mut descriptor = std::ptr::null_mut();
        let result = GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            std::ptr::null_mut(),
            &mut dacl,
            std::ptr::null_mut(),
            &mut descriptor,
        );
        if result != 0 {
            return Err(std::io::Error::from_raw_os_error(result as i32).into());
        }
        let outcome = (|| {
            if owner.is_null() || dacl.is_null() {
                bail!("MotionHarness storage must be private and owned by this user");
            }
            let mut system = [0u32; 17];
            let mut admins = [0u32; 17];
            let mut size = 68;
            checked(CreateWellKnownSid(
                WinLocalSystemSid,
                std::ptr::null_mut(),
                system.as_mut_ptr().cast(),
                &mut size,
            ))?;
            size = 68;
            checked(CreateWellKnownSid(
                WinBuiltinAdministratorsSid,
                std::ptr::null_mut(),
                admins.as_mut_ptr().cast(),
                &mut size,
            ))?;
            let owned = EqualSid(owner, sid.as_ptr().cast_mut().cast()) != 0;
            if !owned && EqualSid(owner, admins.as_mut_ptr().cast()) == 0 {
                bail!("MotionHarness storage must be private and owned by this user");
            }
            // A group owner alone does not identify this user's legacy store.
            // Require the user's own effective grant to change the owner, not
            // just access obtained through an elevated Administrators token.
            let mut user_can_set_owner = false;
            let mut has_deny = false;
            for index in 0..(*dacl).AceCount as u32 {
                let mut ace = std::ptr::null_mut();
                checked(GetAce(dacl, index, &mut ace))?;
                let header = &*(ace.cast::<ACE_HEADER>());
                if header.AceType == 1 { // ACCESS_DENIED_ACE_TYPE
                    has_deny = true;
                    continue;
                }
                if header.AceType != 0 {
                    bail!("Unsupported ACL in private MotionHarness storage");
                }
                let allowed = &*(ace.cast::<ACCESS_ALLOWED_ACE>());
                let principal = std::ptr::addr_of!(allowed.SidStart).cast_mut().cast();
                if EqualSid(principal, sid.as_ptr().cast_mut().cast()) != 0 {
                    user_can_set_owner |= u32::from(header.AceFlags) & INHERIT_ONLY_ACE == 0
                        && allowed.Mask & (WRITE_OWNER | GENERIC_ALL) != 0;
                } else if EqualSid(principal, system.as_mut_ptr().cast()) == 0
                    && EqualSid(principal, admins.as_mut_ptr().cast()) == 0
                {
                    bail!("MotionHarness storage grants access to another principal; choose a private user directory");
                }
            }
            if !owned {
                if !user_can_set_owner || has_deny {
                    bail!("MotionHarness storage must be private and owned by this user");
                }
                return Err(AdministratorsOwner.into());
            }
            Ok(())
        })();
        LocalFree(descriptor);
        outcome
    }
}

pub fn process_alive(pid: u32) -> bool {
    unsafe {
        let handle = OpenProcess(0x00100000, 0, pid);
        if handle.is_null() {
            return GetLastError() != ERROR_INVALID_PARAMETER;
        }
        let handle = Handle(handle);
        WaitForSingleObject(handle.0, 0) != WAIT_OBJECT_0
    }
}

pub fn open_url(url: &str) -> Result<()> {
    unsafe {
        if ShellExecuteW(
            std::ptr::null_mut(),
            wide("open").as_ptr(),
            wide(url).as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        ) as usize
            <= 32
        {
            bail!("Could not open the default browser");
        }
    }
    Ok(())
}

pub fn reveal_directory(path: &Path) -> Result<()> {
    let argument = format!("/select,{}", path.display());
    let status = std::process::Command::new("explorer.exe")
        .arg(argument)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()?;
    // explorer.exe often returns exit code 1 even when it succeeds.
    let _ = status;
    Ok(())
}

pub fn trash_directory(path: &Path) -> Result<()> {
    use windows_sys::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT,
        FO_DELETE, SHFILEOPSTRUCTW,
    };
    let mut from: Vec<u16> = path.as_os_str().encode_wide().collect();
    from.push(0);
    from.push(0);
    let mut operation = SHFILEOPSTRUCTW {
        hwnd: std::ptr::null_mut(),
        wFunc: FO_DELETE,
        pFrom: from.as_ptr(),
        pTo: std::ptr::null(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT) as u16,
        fAnyOperationsAborted: 0,
        hNameMappings: std::ptr::null_mut(),
        lpszProgressTitle: std::ptr::null(),
    };
    let code = unsafe { SHFileOperationW(&mut operation) };
    if code != 0 || operation.fAnyOperationsAborted != 0 {
        bail!("Could not move project directory to Recycle Bin (code {code})");
    }
    Ok(())
}

pub fn replace_file(source: &Path, target: &Path) -> Result<()> {
    unsafe {
        checked(MoveFileExW(
            file_path(source).as_ptr(),
            file_path(target).as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        ))?;
    }
    Ok(())
}

/// Same-volume move that never replaces `target`. A moved file keeps its
/// security descriptor, here the private `.mh` one, so it then takes the
/// destination folder's inherited permissions as a copy would; if that fails
/// it moves back and the caller copies.
pub fn move_new_file(source: &Path, target: &Path) -> io::Result<bool> {
    let (from, to) = (file_path(source), file_path(target));
    unsafe {
        if MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) == 0 {
            let error = io::Error::last_os_error();
            return match error.raw_os_error().map(|code| code as u32) {
                Some(ERROR_FILE_EXISTS | ERROR_ALREADY_EXISTS) => Err(io::Error::new(io::ErrorKind::AlreadyExists, error)),
                // ERROR_NOT_SAME_DEVICE and other refusals: copy instead.
                _ => Ok(false),
            };
        }
        if inherit_parent_permissions(&to).is_err() {
            if MoveFileExW(to.as_ptr(), from.as_ptr(), MOVEFILE_WRITE_THROUGH) != 0 {
                return Ok(false);
            }
            return Err(io::Error::other("The moved export could not take the output folder's permissions"));
        }
    }
    Ok(true)
}

/// An empty, unprotected DACL leaves only the ACEs inherited from the parent.
unsafe fn inherit_parent_permissions(path: &[u16]) -> io::Result<()> {
    let mut acl: ACL = std::mem::zeroed();
    checked(InitializeAcl(&mut acl, std::mem::size_of::<ACL>() as u32, ACL_REVISION))?;
    let result = SetNamedSecurityInfoW(
        path.as_ptr(),
        SE_FILE_OBJECT,
        DACL_SECURITY_INFORMATION | UNPROTECTED_DACL_SECURITY_INFORMATION,
        std::ptr::null_mut(),
        std::ptr::null_mut(),
        &acl,
        std::ptr::null(),
    );
    if result != ERROR_SUCCESS {
        return Err(io::Error::from_raw_os_error(result as i32));
    }
    Ok(())
}

pub fn publish_file(source: &Path, target: &Path) -> Result<()> {
    unsafe {
        checked(MoveFileExW(
            file_path(source).as_ptr(),
            file_path(target).as_ptr(),
            MOVEFILE_WRITE_THROUGH,
        ))?;
    }
    Ok(())
}
