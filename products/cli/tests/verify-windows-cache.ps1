[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$PackageDirectory,
    [ValidateSet('Controller', 'Standard', 'Elevated')][string]$Account = 'Controller',
    [string]$Work,
    [string]$NodeDirectory
)

$ErrorActionPreference = 'Stop'
if ($Account -eq 'Controller') {
    $root = (Resolve-Path "$PSScriptRoot/../../..").Path
    $Work = Join-Path $root ".tmp/windows-cache/verify-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
    New-Item -ItemType Directory -Path $Work -Force | Out-Null
    $NodeDirectory = Split-Path (Get-Command node.exe).Source
    $name = "MhTest$([guid]::NewGuid().ToString('N').Substring(0, 8))"
    $password = ConvertTo-SecureString ("Aa1!" + [guid]::NewGuid()) -AsPlainText -Force
    $user = New-LocalUser -Name $name -Password $password
    try {
        Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $user
        $credentials = [pscredential]::new("$env:COMPUTERNAME\$name", $password)
        $failed = @()
        foreach ($mode in @('Standard', 'Elevated')) {
            $directory = Join-Path $Work $mode
            New-Item -ItemType Directory -Path $directory | Out-Null
            $login = @{}
            if ($mode -eq 'Standard') {
                & icacls.exe $directory /grant "*$($user.SID.Value):(OI)(CI)M" | Out-Null
                if ($LASTEXITCODE -ne 0) { throw 'Cannot grant the test user access to its working directory' }
                $login = @{ Credential = $credentials; LoadUserProfile = $true }
            }
            $arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$PSCommandPath`" -PackageDirectory `"$PackageDirectory`" -Account $mode -Work `"$directory`" -NodeDirectory `"$NodeDirectory`""
            $stdout = Join-Path $Work "$mode.log"
            $stderr = Join-Path $Work "$mode-errors.log"
            $process = Start-Process (Join-Path $PSHOME 'powershell.exe') -ArgumentList $arguments @login `
                -WorkingDirectory $directory -RedirectStandardOutput $stdout -RedirectStandardError $stderr -Wait -PassThru
            Write-Host "=== $mode (exit $($process.ExitCode)) ==="
            Get-Content $stdout, $stderr | Write-Host
            if ($process.ExitCode -ne 0) { $failed += $mode }
        }
        if ($failed.Count) { throw "Windows cache verification failed: $($failed -join ', ')" }
    } finally {
        Remove-LocalUser -SID $user.SID
    }
    return
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
$elevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$groups = (& "$env:SystemRoot/System32/whoami.exe" /groups /fo csv | Out-String)
if ($LASTEXITCODE -ne 0) { throw 'Cannot inspect the Windows logon token' }
Write-Host "Account=$Account userSid=$($identity.User.Value) elevated=$elevated"
if ($Account -eq 'Standard') {
    if ($elevated -or $groups -match 'S-1-5-32-544' -or $groups -notmatch 'S-1-16-8192') { throw 'Expected a non-administrator account with medium integrity' }
} elseif (!$elevated -or $groups -notmatch 'S-1-16-12288') {
    throw 'Expected an elevated administrator with high integrity'
}

# Use the default CLI cache resolution under an isolated LocalAppData root.
$env:LOCALAPPDATA = Join-Path $Work 'LocalAppData'
$env:npm_config_prefix = Join-Path $Work 'npm'
$env:npm_config_cache = Join-Path $Work 'npm-cache'
$env:Path = "$env:npm_config_prefix;$NodeDirectory;$env:Path"
$env:MH_TELEMETRY_ENDPOINT = 'disabled'
$env:MH_NO_UPDATE_NOTIFIER = '1'
$env:MH_NO_BROWSER = '1'
$env:TEMP = (New-Item -ItemType Directory -Path (Join-Path $Work 'temp')).FullName
$env:TMP = $env:TEMP
Remove-Item Env:MH_CACHE_DIR -ErrorAction SilentlyContinue
$probe = New-Item -ItemType Directory -Path "$env:LOCALAPPDATA/default-owner" -Force
$defaultOwner = (Get-Acl $probe.FullName).GetOwner([Security.Principal.SecurityIdentifier]).Value
Write-Host "Default owner for a directory created by this token: $defaultOwner"

$candidate = Get-Content (Join-Path $PackageDirectory 'npm-report.json') -Raw | ConvertFrom-Json
$packages = @($candidate.packages | ForEach-Object { Join-Path $PackageDirectory $_.filename })
& npm.cmd install -g --no-audit --no-fund @packages
if ($LASTEXITCODE -ne 0) { throw 'Global npm installation failed' }
& mh.cmd --version
if ($LASTEXITCODE -ne 0) { throw 'Installed mh shim did not start' }

function Invoke-Doctor([string]$phase) {
    $ErrorActionPreference = 'Continue'
    $output = & mh.cmd doctor --output-format json 2>&1
    $exit = $LASTEXITCODE
    if ($exit -ne 0) {
        $output | ForEach-Object { Write-Host $_ }
        Get-ChildItem "$env:LOCALAPPDATA/mh" -Directory -ErrorAction SilentlyContinue | ForEach-Object {
            $acl = Get-Acl $_.FullName
            Write-Host "$($_.FullName) owner=$($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value) sddl=$($acl.Sddl)"
        }
        throw "$phase doctor failed (exit $exit)"
    }
    $report = ($output -join "`n") | ConvertFrom-Json
    if (!$report.ok -or $report.resources.source -ne 'embedded') { throw "$phase doctor did not load the embedded payload" }
    if ($phase -eq 'Cold') {
        $binary = $report.cli.executable -replace '^\\\\\?\\', ''
        if ((Get-FileHash -LiteralPath $binary).Hash -ne $candidate.binarySha256) {
            throw 'Installed binary did not come from the local candidate'
        }
    }
    Write-Host "$phase doctor passed: $($report.resources.cachePath)"
    return $report.resources
}

$cold = Invoke-Doctor 'Cold'
$resourceRoot = $cold.cachePath -replace '^\\\\\?\\', ''
$manifest = Join-Path $resourceRoot 'release-manifest.json'
$acl = Get-Acl (Split-Path (Split-Path $resourceRoot))
$owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
Write-Host "Cache root owner=$owner protected=$($acl.AreAccessRulesProtected) sddl=$($acl.Sddl)"
if ($owner -ne $identity.User.Value -or !$acl.AreAccessRulesProtected) { throw 'New cache root does not have a protected ACL and user owner' }

$before = [datetime]::SpecifyKind([datetime]'2001-01-01', 'Utc')
[IO.File]::SetLastWriteTimeUtc($manifest, $before)
$warm = Invoke-Doctor 'Warm'
if ($warm.cachePath -ne $cold.cachePath -or $warm.payloadSha256 -ne $cold.payloadSha256 -or
    [IO.File]::GetLastWriteTimeUtc($manifest) -ne $before) {
    throw 'Warm doctor did not reuse the extracted files'
}

$project = Join-Path $Work 'standard-project'
& mh.cmd new $project --no-install
if ($LASTEXITCODE -ne 0) { throw 'Installed CLI could not create a Standard project' }
try {
    $session = & mh.cmd open $project
    if ($LASTEXITCODE -ne 0) { throw 'Installed CLI could not open the new project' }
    $opened = ($session -join "`n") | ConvertFrom-Json
    $response = Invoke-WebRequest -UseBasicParsing -Uri $opened.url -TimeoutSec 15
    if ($response.StatusCode -ne 200) { throw 'Studio did not serve the opened project' }
    & mh.cmd close $project | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Installed CLI could not close the project' }
    Write-Host 'Created, opened and closed a Standard project; Studio returned HTTP 200'
} finally {
    & mh.cmd daemon stop | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Studio daemon did not stop' }
}

if ($elevated) {
    $env:LOCALAPPDATA = Join-Path $Work 'TelemetryUpgradeLocalAppData'
    $legacy = (New-Item -ItemType Directory -Path "$env:LOCALAPPDATA/mh/telemetry" -Force).FullName
    $acl = Get-Acl $legacy
    $sid = $identity.User.Value
    $acl.SetSecurityDescriptorSddlForm("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;$sid)",
        [Security.AccessControl.AccessControlSections]::Access)
    Set-Acl -LiteralPath $legacy -AclObject $acl
    $lock = Join-Path $legacy 'upload.lock'
    [IO.File]::WriteAllText($lock, 'existing lock')
    [IO.File]::WriteAllText("$legacy/installation-id", 'original-id')
    [IO.File]::WriteAllText("$legacy/policy.json", '{"schemaVersion":1,"enabled":true,"epoch":"8","cliNoticeVersion":1,"studioNoticeVersion":1}')
    New-Item -ItemType Directory "$legacy/outbox" | Out-Null
    [IO.File]::WriteAllText("$legacy/outbox/queued.json", '{}')
    foreach ($path in @($legacy, $lock)) {
        & icacls.exe $path /setowner '*S-1-5-32-544' | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Cannot create group-owned telemetry fixture' }
    }

    $env:MH_TELEMETRY_DATA_DIR = $legacy
    $ErrorActionPreference = 'Continue'
    $rejected = & mh.cmd telemetry disable 2>&1
    $exit = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    Remove-Item Env:MH_TELEMETRY_DATA_DIR
    if ($exit -eq 0 -or ($rejected -join "`n") -notmatch 'TelemetryUpgradeLocalAppData') {
        throw 'Explicit telemetry directory must remain strict and report its path'
    }
    & icacls.exe $legacy /grant '*S-1-1-0:(R)' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Cannot create shared ACL fixture' }
    $before = (Get-Acl $legacy).Sddl
    $ErrorActionPreference = 'Continue'
    $rejected = & mh.cmd telemetry disable 2>&1
    $exit = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    if ($exit -eq 0 -or (Get-Acl $legacy).Sddl -ne $before -or !(Test-Path "$legacy/outbox/queued.json")) {
        throw 'A group-owned but shared telemetry store must be rejected without modification'
    }
    & icacls.exe $legacy /remove:g '*S-1-1-0' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Cannot restore private ACL fixture' }
    & mh.cmd telemetry disable | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Failed to disable telemetry after upgrade' }
    $status = (& mh.cmd telemetry status | ConvertFrom-Json)
    if ($LASTEXITCODE -ne 0 -or $status.enabled -ne $false -or $status.epoch -ne '9' -or $status.notice.state -ne 'presented') {
        throw 'Upgrading did not preserve the existing policy and persist opt-out'
    }
    foreach ($path in @($legacy, $lock)) {
        if ((Get-Acl $path).GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid) { throw "Did not migrate owner of $path" }
    }
    if ([IO.File]::ReadAllText($lock) -ne 'existing lock' -or [IO.File]::ReadAllText("$legacy/installation-id") -ne 'original-id' -or
        (Get-ChildItem "$legacy/outbox" -Force)) { throw 'Lost lock/identity or retained queued events after opt-out' }
    Write-Host 'Migrated the legacy telemetry owner and disabled collection in place'
}

if ($elevated -and $defaultOwner -eq 'S-1-5-32-544') {
    $env:LOCALAPPDATA = Join-Path $Work 'UpgradeLocalAppData'
    $oldCache = (New-Item -ItemType Directory -Path "$env:LOCALAPPDATA/mh/cache" -Force).FullName
    $oldAcl = Get-Acl $oldCache
    $sid = $identity.User.Value
    $oldAcl.SetSecurityDescriptorSddlForm("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;$sid)",
        [Security.AccessControl.AccessControlSections]::Access)
    Set-Acl -Path $oldCache -AclObject $oldAcl
    $oldAcl = Get-Acl $oldCache
    if ($oldAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $defaultOwner) {
        throw 'Expected the legacy cache fixture to be group-owned'
    }
    $before = $oldAcl.Sddl

    $env:MH_CACHE_DIR = $oldCache
    $ErrorActionPreference = 'Continue'
    $rejected = & mh.cmd doctor --output-format json 2>&1
    $exit = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    Remove-Item Env:MH_CACHE_DIR
    if ($exit -eq 0 -or ($rejected -join "`n") -notmatch 'storage must be private and owned by this user') {
        throw 'An explicitly selected cache with the wrong owner was not rejected'
    }
    Write-Host 'Existing group-owned cache rejected when selected via MH_CACHE_DIR'

    $upgraded = Invoke-Doctor 'Upgrade'
    if ($upgraded.cachePath -like "*$oldCache\*" -or (Get-Acl $oldCache).Sddl -ne $before -or (Get-ChildItem $oldCache -Force)) {
        throw 'Upgrade reused or modified the legacy cache directory'
    }
    Write-Host 'Upgrade used the new default and left the group-owned cache intact'
}
