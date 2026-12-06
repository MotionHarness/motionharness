import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile, rm, cp, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { command } from './process.mjs';
import { spawn } from 'node:child_process';
import { auditBinary } from './audit.mjs';
import { packNpmRelease } from './npm-pack.mjs';
import { releasePlatform } from './platform.mjs';
import { resolveBinary } from './npm-launcher.mjs';
import { sha256 } from './dependencies.mjs';

const windows = { skip: process.platform !== 'win32', timeout: 120000 };
const entryName = '@motionharness/cli', platformName = '@motionharness/cli-win32-x64';
async function temporary(t) {
  const base = fileURLToPath(new URL('../../../.tmp/windows-release-tests/', import.meta.url));
  await mkdir(base, { recursive: true });
  const root = await realpath(await mkdtemp(join(base, 'candidate-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return root;
}

for (const selected of [undefined, ['win32-x64']]) test(`Windows npm tarballs declare and publish ${selected ? 'Windows only' : 'all platforms'}`, windows, async t => {
  const root = await temporary(t), platform = releasePlatform('win32', 'x64');
  const version = JSON.parse(await readFile(new URL('../package.json', import.meta.url))).version;
  const bytes = Buffer.alloc(256); bytes.write('MZ'); bytes.writeUInt32LE(64, 60);
  bytes.write('PE\0\0', 64); bytes.writeUInt16LE(0x8664, 68); bytes.writeUInt16LE(0x20b, 88);
  const binary = join(root, platform.filename); await writeFile(binary, bytes);
  assert.equal((await auditBinary(binary, { platform })).bytes, bytes.length);
  bytes.writeUInt16LE(0xaa64, 68); await writeFile(binary, bytes);
  await assert.rejects(auditBinary(binary, { platform }), /x64 PE/);
  bytes.writeUInt16LE(0x8664, 68); await writeFile(binary, bytes);
  await writeFile(join(root, 'build-report.json'), JSON.stringify({ cliVersion: version, platform, filename: platform.filename, sha256: sha256(bytes) }));
  if (selected) await assert.rejects(packNpmRelease(root, { platforms: ['darwin-arm64'] }), /built platform win32-x64 must be included/);
  const report = await packNpmRelease(root, { platforms: selected });
  assert.deepEqual(report.packages[0].manifest.os, ['win32']);
  assert.deepEqual(report.packages[0].manifest.cpu, ['x64']);
  const manifest = report.packages[1].manifest;
  assert.deepEqual(report.releasePlatforms, selected ?? ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64', 'linux-arm64']);
  assert.deepEqual(manifest.optionalDependencies, selected ? { [platformName]: version } : { '@motionharness/cli-darwin-arm64': version, '@motionharness/cli-darwin-x64': version, [platformName]: version, '@motionharness/cli-linux-x64': version, '@motionharness/cli-linux-arm64': version });
  assert.deepEqual(manifest.os, selected ? ['win32'] : ['darwin', 'win32', 'linux']);
  assert.deepEqual(manifest.cpu, selected ? ['x64'] : ['arm64', 'x64']);
  assert.equal(manifest.engines.node, '>=22.15.0');
  assert(!report.packages[0].manifest.scripts); assert.deepEqual(manifest.scripts, { postinstall: 'node bin/install-studio.mjs' });
  const publication = await readFile(join(root, 'PUBLISH.md'), 'utf8');
  assert.match(publication, /```powershell/);
  assert.match(publication, /\$LASTEXITCODE -ne 0/);
  if (selected) { assert.match(publication, /one matching machine/); assert(!publication.includes('darwin-arm64')); }
  const published = [...publication.matchAll(/^npm publish '([^']+)'/gm)].map(match => match[1]);
  assert.deepEqual(published, [
    join(root, `motionharness-cli-win32-x64-${version}.tgz`),
    ...(!selected ? [join(root, `motionharness-cli-darwin-arm64-${version}.tgz`), join(root, `motionharness-cli-darwin-x64-${version}.tgz`), join(root, `motionharness-cli-linux-x64-${version}.tgz`), join(root, `motionharness-cli-linux-arm64-${version}.tgz`)] : []),
    join(root, `motionharness-cli-${version}.tgz`),
  ]);
});

test('real npm installation, PowerShell/CMD entry, missing packages, and awaited Windows updates', windows, async t => {
  const directory = await temporary(t), prefix = join(directory, '中文 prefix 空格');
  const packages = new Map(), calls = [], current = '0.0.15';
  const latest = JSON.parse(await readFile(new URL('../package.json', import.meta.url))).version;
  let failTarball = false, stall = false, stallInstall = false, reached;
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); calls.push(path);
    for (const [name, versions] of packages) {
      for (const item of versions) if (path === '/' + item.filename) {
        if(stallInstall&&item.manifest.version===latest){reached?.();return;}
        if (failTarball && item.manifest.version === latest) { res.statusCode = 500; res.end('deliberate update failure'); }
        else res.end(item.bytes);
        return;
      }
      if (path === '/' + name) {
        if(stall&&name===entryName){reached?.();return;}
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ name, 'dist-tags': { latest }, versions: Object.fromEntries(versions.map(item => [item.manifest.version, { ...item.manifest, dist: { tarball: `http://127.0.0.1:${server.address().port}/${item.filename}`, integrity: item.integrity } }])) })); return;
      }
    }
    res.statusCode = 404; res.end('{}');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const npmrc = join(directory, 'npmrc'); await writeFile(npmrc, '');
  const env = { ...process.env, CI: 'true', npm_config_userconfig: npmrc, npm_config_globalconfig: join(directory, 'global-npmrc'), npm_config_registry: `http://127.0.0.1:${server.address().port}/`, npm_config_prefix: prefix, npm_config_cache: join(directory, 'cache'), npm_config_fetch_retries: '0', MH_TELEMETRY_ENDPOINT: '', MH_DAEMON_DIR: join(directory, 'daemon') };
  const run = (program, args, extra = {}) => command(program, args, { cwd: directory, env, capture: true, ...extra });
  for (const version of [current, latest]) for (const name of [entryName, platformName]) {
    const folder = join(directory, name.replaceAll('/', '-') + '-' + version); await mkdir(join(folder, 'bin'), { recursive: true });
    const manifest = { name, version, type: 'module', ...(name === entryName ? { engines: { node: '>=22.15.0' }, bin: { mh: 'bin/mh' }, optionalDependencies: { [platformName]: version } } : { os: ['win32'], cpu: ['x64'] }) };
    await writeFile(join(folder, 'package.json'), JSON.stringify(manifest));
    if (name === entryName) {
      for (const [source, destination] of [['npm-entry.mjs', 'mh'], ['npm-launcher.mjs', 'npm-resolve.mjs'], ['windows-update.mjs', 'windows-update.mjs']]) await cp(new URL(source, import.meta.url), join(folder, 'bin', destination));
    } else await cp(process.env.MH_WINDOWS_TEST_BINARY || new URL('../target/debug/MotionHarness.exe', import.meta.url), join(folder, 'bin/MotionHarness.exe'));
    const [packed] = JSON.parse((await run('npm', ['pack', '--json', '--ignore-scripts', folder, '--pack-destination', directory])).stdout);
    const bytes = await readFile(join(directory, packed.filename));
    packages.set(name, [...packages.get(name) ?? [], { manifest, filename: packed.filename, bytes, integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') }]);
  }
  const install = async ignore => run('npm', ['install', '-g', `${entryName}@${current}`, '--include=optional', ...(ignore ? ['--ignore-scripts'] : []), '--no-audit', '--no-fund']);
  const packageJson = join(prefix, 'node_modules', entryName, 'package.json');
  const launcher = join(prefix, 'node_modules', entryName, 'bin/mh');
  for (const ignore of [false, true]) {
    await install(ignore);
    assert.equal((await run(process.execPath, [launcher, '--version'])).stdout.trim(), `mh ${latest}`);
  }
  t.diagnostic('ordinary and ignore-scripts installation passed');
  const echoer=join(directory,'echo.mjs');
  await writeFile(echoer,"let input='';process.stdin.on('data',chunk=>input+=chunk);process.stdin.on('end',()=>{console.log(JSON.stringify({args:process.argv.slice(2),input}));console.error('native stderr');process.exitCode=23;});");
  const argumentsToForward=['a b','中文 & 字符','$literal',String.raw`C:\path\with\"quote`];
  const child=spawn(process.execPath,[launcher,'--internal-process-guard',String(process.pid),process.execPath,echoer,...argumentsToForward],{env,cwd:directory,windowsHide:true});
  let stdout='',stderr='';child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
  const finished=once(child,'close');child.stdin.end('actual stdin\n');
  assert.equal((await finished)[0],23);
  assert.deepEqual(JSON.parse(stdout),{args:argumentsToForward,input:'actual stdin\n'});
  assert.equal(stderr.trim(),'native stderr');
  t.diagnostic('stdin, stdout, stderr, arguments, and exit status passed');
  const shellScript = join(directory, 'entry.ps1');
  await writeFile(shellScript, `& $env:MH_TEST_COMMAND --version\nexit $LASTEXITCODE\n`);
  assert.equal((await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', shellScript], { env: { ...env, MH_TEST_COMMAND: join(prefix, 'mh.ps1') } })).stdout.trim(), `mh ${latest}`);
  const cmdScript = join(directory, 'entry.cmd');
  await writeFile(cmdScript, '@echo off\r\ncall "%MH_TEST_COMMAND%" --version\r\nexit /b %ERRORLEVEL%\r\n');
  assert.equal((await run('cmd.exe', ['/d', '/c', cmdScript], { env: { ...env, MH_TEST_COMMAND: join(prefix, 'mh.cmd') } })).stdout.trim(), `mh ${latest}`);
  const platformJson = join(resolveBinary(packageJson), '../../package.json');
  const saved = await readFile(platformJson);
  await writeFile(platformJson, JSON.stringify({ name: platformName, version: '9.0.0' }));
  assert.throws(() => resolveBinary(packageJson), /version mismatch/);
  await rm(platformJson); assert.throws(() => resolveBinary(packageJson), /--include=optional/);
  await writeFile(platformJson, saved);
  t.diagnostic('PowerShell/CMD entry and platform package validation passed');
  const checked = JSON.parse((await run(process.execPath, [launcher, '--output-format', 'json', 'update', '--check'])).stdout);
  assert.equal(checked.currentVersion, current); assert(checked.updateAvailable); assert(!checked.updated);
  await run(process.execPath,[launcher,'daemon','start']);
  failTarball = true;
  await rm(join(directory, 'cache'), { recursive: true, force: true });
  const failed = await run(process.execPath, [launcher, 'update', '--output-format', 'json'], { expectedCode: 1 });
  assert.equal(failed.stdout, ''); assert.match(JSON.parse(failed.stderr).error, /Installation may be incomplete/);
  failTarball = false; await install(true);
  assert.equal(JSON.parse((await run(process.execPath,[launcher,'daemon','status'])).stdout).running,false,'idle daemon stopped before updating');
  t.diagnostic('failed update reports failure and stops the idle daemon');
  const results=await Promise.all([run(process.execPath, [launcher, '--output-format', 'json', 'update']),run(process.execPath, [launcher, '--output-format', 'json', 'update'])]);
  const summaries=results.map(result=>JSON.parse(result.stdout));
  assert.equal(summaries.filter(result=>result.updated).length,1,'concurrent requests install once');
  const upgraded = summaries.find(result=>result.updated);
  assert(upgraded.updated); assert.equal(upgraded.installedVersion, latest);
  assert.equal((await run(process.execPath, [launcher, '--version'])).stdout.trim(), `mh ${latest}`);
  await assert.rejects(readFile(join(prefix, 'node_modules/@motionharness/.mh-update.lock')), { code: 'ENOENT' });
  assert(calls.some(path => path.includes('cli-win32-x64')));
  stall=true;
  const processSnapshot=async()=>{
    const output=await run('powershell.exe',['-NoProfile','-Command',`Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,@{Name='Started';Expression={if($_.CreationDate){$_.CreationDate.ToUniversalTime().Ticks.ToString()}else{'0'}}} | ConvertTo-Json -Compress`]);
    return [].concat(JSON.parse(output.stdout));
  };
  const descendants=async pid=>{
    const items=await processSnapshot(), result=[], owner=items.find(item=>item.ProcessId===pid);
    assert(owner,'process owner is still running');
    const parents=new Map([[pid,BigInt(owner.Started)]]);
    // Windows quickly reuses PIDs. An older process's parent PID is not evidence
    // that it belongs to a newly created owner with that same PID.
    for(let changed=true;changed;) {
      changed=false;
      for(const item of items)if(parents.has(item.ParentProcessId)&&!parents.has(item.ProcessId)&&BigInt(item.Started)>=parents.get(item.ParentProcessId)){
        parents.set(item.ProcessId,BigInt(item.Started));result.push(item);changed=true;
      }
    }
    return result;
  };
  const cleaned=async owned=>{
    const deadline=Date.now()+10000;
    let remaining=owned;
    while(remaining.length&&Date.now()<deadline){
      const current=await processSnapshot();
      remaining=remaining.filter(item=>current.some(other=>other.ProcessId===item.ProcessId&&other.Started===item.Started));
      if(remaining.length)await new Promise(r=>setTimeout(r,25));
    }
    assert.deepEqual(remaining,[],'owned process identities cleaned');
  };
  let requestReached=new Promise(resolve=>reached=resolve);
  const interrupted=spawn(process.execPath,[launcher,'update','--check'],{env,windowsHide:true,stdio:'ignore'});
  t.after(()=>{if(interrupted.exitCode===null)interrupted.kill();});
  await requestReached;
  const owned=await descendants(interrupted.pid);assert(owned.length>=3,'native command, guard and npm worker started');
  const interruptedDone=once(interrupted,'close');interrupted.kill();await interruptedDone;
  await cleaned(owned);
  t.diagnostic('forced npm-wrapper exit cleans native command, guard and npm worker');
  const controller=join(directory,'ctrl-c.ps1'),ready=join(directory,'signal-ready'),pidFile=join(directory,'console-pid'),resultFile=join(directory,'console-result');
  await writeFile(controller,`$ErrorActionPreference='Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class MHConsole {
 [DllImport("kernel32.dll", SetLastError=true)] public static extern bool FreeConsole();
 [DllImport("kernel32.dll", SetLastError=true)] public static extern bool AttachConsole(uint pid);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern bool SetConsoleCtrlHandler(IntPtr handler,bool ignore);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern bool GenerateConsoleCtrlEvent(uint kind,uint group);
}
'@
$arguments=@(('"'+$env:MH_TEST_LAUNCHER+'"'),'update','--check')
if($env:MH_TEST_INSTALL -eq '1'){$arguments=@(('"'+$env:MH_TEST_LAUNCHER+'"'),'update','--output-format','json')}
$child=Start-Process -FilePath $env:MH_TEST_NODE -ArgumentList $arguments -WindowStyle Hidden -PassThru
[IO.File]::WriteAllText($env:MH_TEST_PID,[string]$child.Id)
try {
 $deadline=[DateTime]::UtcNow.AddSeconds(15)
 while (!(Test-Path -LiteralPath $env:MH_TEST_READY)) {if([DateTime]::UtcNow -gt $deadline){throw 'MotionHarness update did not start'};Start-Sleep -Milliseconds 25}
 [MHConsole]::FreeConsole() | Out-Null
 if(![MHConsole]::AttachConsole($child.Id)){throw ('AttachConsole: '+[Runtime.InteropServices.Marshal]::GetLastWin32Error())}
 [MHConsole]::SetConsoleCtrlHandler([IntPtr]::Zero,$true) | Out-Null
 if(![MHConsole]::GenerateConsoleCtrlEvent(0,0)){throw 'GenerateConsoleCtrlEvent failed'}
 if(!$child.WaitForExit(15000)){throw 'Ctrl+C did not complete'}
 [IO.File]::WriteAllText($env:MH_TEST_RESULT,[string]$child.ExitCode)
} finally {
 [MHConsole]::FreeConsole() | Out-Null
 if(!$child.HasExited){Stop-Process -Id $child.Id -Force}
}
`);
  requestReached=new Promise(resolve=>reached=resolve);
  const controlEnv={...env,MH_TEST_NODE:process.execPath,MH_TEST_LAUNCHER:launcher,MH_TEST_PID:pidFile,MH_TEST_READY:ready,MH_TEST_RESULT:resultFile};
  const controlled=run('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',controller],{env:controlEnv});
  await Promise.race([requestReached,controlled.then(()=>{throw new Error('Ctrl+C controller exited before the update request');})]);
  const consolePid=Number(await readFile(pidFile,'utf8')),consoleOwned=await descendants(consolePid);
  await writeFile(ready,'ready');await controlled;
  assert.equal((await readFile(resultFile,'utf8')).trim(),'130');
  await cleaned(consoleOwned);
  t.diagnostic('real hidden Windows console Ctrl+C waits for native cleanup and returns 130');
  stall=false;
  await install(true);await rm(join(directory,'cache'),{recursive:true,force:true});await rm(ready);
  stallInstall=true;requestReached=new Promise(resolve=>reached=resolve);
  const helperControlled=run('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',controller],{env:{...controlEnv,MH_TEST_INSTALL:'1'}});
  await Promise.race([requestReached,helperControlled.then(()=>{throw new Error('Ctrl+C controller exited before npm installation');})]);
  const helperPid=Number(await readFile(pidFile,'utf8')),helperOwned=await descendants(helperPid);
  await writeFile(ready,'ready');await helperControlled;
  assert.equal((await readFile(resultFile,'utf8')).trim(),'130');await cleaned(helperOwned);
  await assert.rejects(readFile(join(prefix,'node_modules/@motionharness/.mh-update.lock')),{code:'ENOENT'});
  stallInstall=false;await install(true);await rm(join(directory,'cache'),{recursive:true,force:true});stallInstall=true;
  requestReached=new Promise(resolve=>reached=resolve);
  const killedHelper=spawn(process.execPath,[launcher,'update','--output-format','json'],{env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let killedHelperOutput='';
  killedHelper.stdout.on('data',chunk=>killedHelperOutput+=chunk);
  killedHelper.stderr.on('data',chunk=>killedHelperOutput+=chunk);
  t.after(()=>{if(killedHelper.exitCode===null)killedHelper.kill();});
  await requestReached;
  const installOwned=await descendants(killedHelper.pid);
  assert(installOwned.length>=2,'external updater and npm installer started');
  const killedHelperDone=once(killedHelper,'close');killedHelper.kill();await killedHelperDone;
  await cleaned(installOwned);
  assert.match(killedHelperOutput,/Update interrupted/);
  await assert.rejects(readFile(join(prefix,'node_modules/@motionharness/.mh-update.lock')),{code:'ENOENT'});
  t.diagnostic('forced wrapper exit during installation cancels the external updater and npm, then releases the lock');
  stallInstall=false;await install(true);await rm(join(directory,'cache'),{recursive:true,force:true});stallInstall=true;
  const timedOut=await run(process.execPath,[launcher,'update','--output-format','json','--timeout-seconds','3'],{expectedCode:1});
  assert.equal(timedOut.stdout,'');assert.match(JSON.parse(timedOut.stderr).error,/Update timed out.*Installation may be incomplete/s);
  await assert.rejects(readFile(join(prefix,'node_modules/@motionharness/.mh-update.lock')),{code:'ENOENT'});
  t.diagnostic('external updater Ctrl+C and timeout release the lock, await npm exit and report failure');
});
