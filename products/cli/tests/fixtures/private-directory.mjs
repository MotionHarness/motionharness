import { chmod } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// mkdtemp's Unix 0700 contract does not set a Windows DACL. Credentials and
// telemetry fixtures must create genuinely private storage on both platforms.
export async function privateTestDirectory(path) {
  if (process.platform !== 'win32') { await chmod(path, 0o700); return; }
  const { PSModulePath, ...env } = process.env;
  await promisify(execFile)('powershell.exe', ['-NoProfile', '-Command', `$ErrorActionPreference='Stop';
    $user=[Security.Principal.WindowsIdentity]::GetCurrent().User;
    $acl=[Security.AccessControl.DirectorySecurity]::new();
    $acl.SetOwner($user); $acl.SetAccessRuleProtection($true,$false);
    foreach($sid in @($user.Value,'S-1-5-18','S-1-5-32-544')) {
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),'FullControl','ContainerInherit,ObjectInherit','None','Allow'));
    }
    Set-Acl -LiteralPath $env:MH_TEST_PRIVATE_DIRECTORY -AclObject $acl;`], { env: { ...env, MH_TEST_PRIVATE_DIRECTORY: path }, windowsHide: true });
}
