import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, writeFile, rm, realpath, cp, symlink, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { command } from './process.mjs';
const packageName = '@motionharness/cli';
const checkInterval = 12 * 60 * 60 * 1000;

const platformName = `@motionharness/cli-${process.platform}-${process.arch}`;
const nativeBinary = process.env.MH_NATIVE_TEST_BINARY || new URL('../target/debug/MotionHarness', import.meta.url);
const skip = process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch);
const json = async (path, value) => writeFile(path, JSON.stringify(value));
async function fixture(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'mh-update-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const prefix = join(directory, 'prefix with spaces'), root = join(prefix, 'lib/node_modules');
  const entry = join(root, packageName, 'package.json');
  await mkdir(join(root, packageName), { recursive: true });
  await json(entry, { name: packageName, version: '1.0.0' });
  const env = { ...process.env, MH_DAEMON_DIR: join(directory, 'daemon'), MH_TELEMETRY_DATA_DIR: join(directory, 'telemetry'), MH_TELEMETRY_ENDPOINT: '' };
  return { directory, prefix, root, entry, env };
}

// Real npm + a disposable registry prove package replacement, launcher output and
// optional dependency resolution. The tiny executable is a version-only stand-in.
test('real npm upgrades an isolated global prefix through the packaged launcher', { skip: skip && !(process.platform === 'linux' && process.arch === 'x64'), timeout: 60000 }, async t => {
  const f = await fixture(t); await rm(f.prefix, { recursive: true });
  const packages = new Map(), requests = [];
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); requests.push(path);
    for (const [name, versions] of packages) {
      for (const item of versions) if (path === '/' + item.filename) { res.end(item.bytes); return; }
      if (path === '/' + name) {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ name, 'dist-tags': { latest: '1.1.0' }, versions: Object.fromEntries(versions.map(item => [item.manifest.version, { ...item.manifest, dist: { tarball: `http://127.0.0.1:${server.address().port}/${item.filename}`, integrity: item.integrity } }])) })); return;
      }
    }
    res.statusCode = 404; res.end('{}');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); });
  const npmrc = join(f.directory, 'npmrc'); await writeFile(npmrc, '');
  const env = { ...f.env, npm_config_userconfig: npmrc, npm_config_globalconfig: join(f.directory, 'global-npmrc'), npm_config_registry: `http://127.0.0.1:${server.address().port}/`, npm_config_prefix: f.prefix, npm_config_cache: join(f.directory, 'npm-cache'), MH_BRIDGE_DIR:join(f.directory,'bridge'), TMPDIR:f.directory, CI: 'true' };
  const run = async (program, args, options = {}) => (await command(program, args, { ...options, env, cwd: f.directory, capture: true })).stdout.trim();
  for (const version of ['1.0.0', '1.1.0']) for (const name of [packageName, platformName]) {
    const folder = join(f.directory, `${name.replaceAll('/', '-')}-${version}`); await mkdir(join(folder, 'bin'), { recursive: true });
    const manifest = { name, version, type: 'module', ...(name === packageName ? { bin: { mh: 'bin/mh' }, optionalDependencies: { [platformName]: version } } : { os: [process.platform], cpu: [process.arch] }) };
    await json(join(folder, 'package.json'), manifest);
    if (name === packageName) {
      for (const [source, destination] of [['npm-entry.mjs', 'mh'], ['npm-launcher.mjs', 'npm-resolve.mjs']]) await cp(new URL(source, import.meta.url), join(folder, 'bin', destination));
      await chmod(join(folder, 'bin/mh'), 0o755);
    } else if (version === '1.0.0') await cp(nativeBinary, join(folder, 'bin/MotionHarness'));
    else await writeFile(join(folder, 'bin/MotionHarness'), `#!/usr/bin/env node\nconsole.log('mh ${version}');\n`, { mode: 0o755 });
    const [packed] = JSON.parse(await run('npm', ['pack', '--json', '--ignore-scripts', folder, '--pack-destination', f.directory]));
    const bytes = await readFile(join(f.directory, packed.filename));
    const item = { manifest, filename: packed.filename, bytes, integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') };
    packages.set(name, [...packages.get(name) ?? [], item]);
  }
  await run('npm', ['install', '-g', `${packageName}@1.0.0`, '--ignore-scripts', '--include=optional', '--no-audit', '--no-fund']);
  const launcher = join(f.prefix, 'bin/mh');
  const checked = JSON.parse(await run(launcher, ['--output-format', 'json', 'update', '--check']));
  assert.equal(checked.currentVersion, '1.0.0'); assert(checked.updateAvailable, JSON.stringify({ checked, requests })); assert(!checked.updated);
  const upgraded = JSON.parse(await run(launcher, ['update', '--output-format', 'json']));
  assert(upgraded.updated); assert.equal(upgraded.installedVersion, '1.1.0');
  assert.equal(await run(launcher, ['--version']), 'mh 1.1.0');
  assert.equal(JSON.parse(await readFile(join(f.prefix, 'lib/node_modules', packageName, 'package.json'))).version, '1.1.0');
  assert(requests.some(path => path.includes(platformName)));
});

async function launcherFixture(t) {
  const f = await fixture(t);
  const bin = join(f.root, packageName, 'bin'); await mkdir(bin);
  await cp(new URL('./npm-entry.mjs', import.meta.url), join(bin, 'mh'));
  await chmod(join(bin, 'mh'), 0o755);
  await cp(new URL('./npm-launcher.mjs', import.meta.url), join(bin, 'npm-resolve.mjs'));
  const platform = join(f.root, packageName, 'node_modules', platformName);
  await mkdir(join(platform, 'bin'), { recursive: true });
  await json(f.entry, { name: packageName, version: '1.0.0', type: 'module', optionalDependencies: { [platformName]: '1.0.0' } });
  await json(join(platform, 'package.json'), { name: platformName, version: '1.0.0' });
  await cp(nativeBinary, join(platform, 'bin/MotionHarness'));
  const commands = join(f.directory, 'commands'); await mkdir(commands);
  f.launcher = join(bin, 'mh'); f.npm = join(commands, 'npm');
  f.env = { ...f.env, PATH: commands + ':' + process.env.PATH, CI: '', XDG_CACHE_HOME: join(f.directory, 'cache'), MH_NO_UPDATE_NOTIFIER: '', MH_BRIDGE_DIR:join(f.directory,'bridge'), MH_DAEMON_DIR:join(f.directory,'daemon'), MH_TELEMETRY_DATA_DIR:join(f.directory,'telemetry'), MH_TELEMETRY_ENDPOINT:'', TMPDIR:f.directory };
  return f;
}
function capture(program, args, env) {
  const child = spawn(program, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.on('data', b => stdout += b); child.stderr.on('data', b => stderr += b);
  const done = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr })));
  return { child, done, output: () => stdout + stderr };
}
async function until(check) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) { if (await check()) return; await new Promise(r => setTimeout(r, 20)); }
  throw new Error('Timed out waiting for child readiness');
}
for (const signal of ['SIGINT', 'SIGTERM']) test(`update ${signal} waits for npm cleanup, releases lock and emits only a JSON error`, { skip, timeout: 10000 }, async t => {
  const f = await launcherFixture(t), ready = join(f.directory, 'ready'), stopped = join(f.directory, 'stopped');
  await writeFile(f.npm, `#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'view') console.log('"1.1.0"');
else if (args[0] === 'root') console.log(${JSON.stringify(f.root)});
else if (args[0] === 'prefix') console.log(${JSON.stringify(f.prefix)});
else {
  process.on('${signal}', () => setTimeout(() => { writeFileSync(${JSON.stringify(stopped)}, 'yes'); process.exit(1); }, 50));
  writeFileSync(${JSON.stringify(ready)}, String(process.pid));
  console.log('npm install output'); console.error('npm diagnostics'); setInterval(() => {}, 1000);
}
`, { mode: 0o755 });
  // The shell execs the actual Rust CLI, which owns the npm subprocess.
  const { child, done } = capture(f.launcher, ['update', '--output-format', 'json'], f.env);
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  await until(() => readFile(ready).then(() => true, () => false));
  child.kill(signal); const result = await done;
  assert.equal(result.code, signal === 'SIGINT' ? 130 : 143); assert.equal(result.stdout, '');
  assert.match(JSON.parse(result.stderr).error, /interrupted/); assert.equal(await readFile(stopped, 'utf8'), 'yes');
  await assert.rejects(readFile(join(f.root, '@motionharness/.mh-update.lock')), { code: 'ENOENT' });
});
test('native explicit check timeout accepts leading global flags and emits a structured error', { skip, timeout: 5000 }, async t => {
  const f = await launcherFixture(t);
  await writeFile(f.npm, '#!/usr/bin/env node\nsetInterval(()=>{},1000);\n', { mode: 0o755 });
  const { done } = capture(f.launcher, ['update', '--output-format', 'json', '--timeout-seconds=1', '--check'], f.env);
  const result = await done; assert.equal(result.code, 1); assert.equal(result.stdout, ''); assert.match(JSON.parse(result.stderr).error, /timed out/);
});
test('a native normal command cancels its slow notification child on exit', { skip, timeout: 10000 }, async t => {
  const f = await launcherFixture(t), ready = join(f.directory, 'check-pid');
  await writeFile(f.npm, `#!/usr/bin/env node\nimport { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(ready)}, JSON.stringify({ pid: process.pid, started: Date.now() })); setInterval(()=>{},1000);\n`, { mode: 0o755 });
  // Wait for the notification process to exist before doctor can finish. Codec
  // probes belong to media tests and must not consume this cleanup deadline.
  f.env.MH_FFMPEG = join(f.directory, 'unavailable-ffmpeg');
  await writeFile(join(f.directory, 'commands/pnpm'), `#!/usr/bin/env node
import { access } from 'node:fs/promises';
const deadline = Date.now() + 3000;
while (!await access(${JSON.stringify(ready)}).then(() => true, () => false)) {
  if (Date.now() >= deadline) process.exit(1);
  await new Promise(resolve => setTimeout(resolve, 20));
}
console.log('10.33.0');
`, { mode: 0o755 });
  // A real PTY exercises Rust IsTerminal checks rather than mocking Node state.
  const { done } = capture('/usr/bin/script', ['-q', '/dev/null', f.launcher, 'doctor', '--output-format', 'text'], f.env);
  const result = await done;
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /node|Node/);
  const { pid, started } = JSON.parse(await readFile(ready, 'utf8'));
  assert(Date.now() - started < 5000, 'normal command waited for the npm check');
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

async function nativeNpm(t, mode = 'success') {
  const f = await launcherFixture(t);
  f.calls = join(f.directory, 'npm-calls');
  await writeFile(f.npm, `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2), mode = ${JSON.stringify(mode)};
fs.appendFileSync(${JSON.stringify(f.calls)}, JSON.stringify(args) + '\\n');
if (args[0] === 'view') console.log(JSON.stringify(mode === 'platform' && args[1].includes('darwin') ? '1.0.0' : '1.1.0'));
else if (args[0] === 'root') console.log(${JSON.stringify(f.root)});
else if (args[0] === 'prefix') console.log(${JSON.stringify(f.prefix)});
else if (args[0] === 'install') {
  if (mode === 'install') { console.error('deliberate install failure'); process.exit(1); }
  setTimeout(() => {
    const entry = ${JSON.stringify(f.entry)};
    const manifest = JSON.parse(fs.readFileSync(entry));
    manifest.version = mode === 'entry' ? '1.0.0' : '1.1.0';
    manifest.optionalDependencies[${JSON.stringify(platformName)}] = manifest.version;
    fs.writeFileSync(entry, JSON.stringify(manifest));
    const platform = path.join(path.dirname(entry), 'node_modules', ${JSON.stringify(platformName)});
    fs.writeFileSync(path.join(platform, 'package.json'), JSON.stringify({name:${JSON.stringify(platformName)},version:mode === 'platform-installed' ? '1.0.0' : '1.1.0'}));
    const binary = path.join(platform, 'bin/MotionHarness');
    fs.writeFileSync(binary + '.new', '#!/bin/sh\\necho mh ' + (mode === 'binary' ? '1.0.0' : '1.1.0') + '\\n', {mode:0o755});
    fs.renameSync(binary + '.new', binary);
  }, 400);
} else { console.error('Unexpected npm arguments'); process.exit(2); }
`, { mode: 0o755 });
  f.run = args => capture(f.launcher, args, f.env).done;
  f.readCalls = async () => (await readFile(f.calls, 'utf8')).trim().split('\n').map(JSON.parse);
  return f;
}
const nativeUpdateOnly = { skip, timeout: 30000 };
test('native updater rejects missing platform and incomplete installations and releases its lock', nativeUpdateOnly, async t => {
  for (const mode of ['platform', 'install', 'entry', 'platform-installed', 'binary']) {
    const f = await nativeNpm(t, mode);
    const result = await f.run(['update', '--output-format', 'json']);
    assert.equal(result.code, 1, mode); assert.equal(result.stdout, '', mode);
    const error = JSON.parse(result.stderr).error;
    assert.match(error, mode === 'platform' ? /Missing matching platform/ : /Installation may be incomplete/);
    await assert.rejects(readFile(join(f.root, '@motionharness/.mh-update.lock')), { code: 'ENOENT' });
    assert.equal((await f.readCalls()).some(args => args[0] === 'install'), mode !== 'platform');
  }
});
test('native updater checks without mutation and refuses non-npm global installation markers', nativeUpdateOnly, async t => {
  const f = await nativeNpm(t);
  const checked = await f.run(['--output-format', 'json', 'update', '--check']);
  assert.equal(checked.code, 0); assert.equal(JSON.parse(checked.stdout).updateAvailable, true);
  assert.deepEqual((await f.readCalls()).map(args => args[0]), ['view']);
  for (const marker of ['.modules.yaml', '.yarn-integrity']) {
    await writeFile(join(f.root, marker), 'marker');
    const result = await f.run(['update', '--output-format', 'json']);
    assert.equal(result.code, 1); assert.equal(result.stderr, '');
    assert.equal(JSON.parse(result.stdout).ok, false);
    assert.match(JSON.parse(result.stdout).message, /confirmed npm global installation/);
    await rm(join(f.root, marker));
  }
  assert(!(await f.readCalls()).some(args => args[0] === 'install'));
});
test('native concurrent updates install once and reread the installed version under the lock', nativeUpdateOnly, async t => {
  const f = await nativeNpm(t);
  const results = await Promise.all([f.run(['update', '--output-format', 'json']), f.run(['update', '--output-format', 'json'])]);
  for (const result of results) assert.equal(result.code, 0, result.stderr);
  assert.equal(results.filter(result => JSON.parse(result.stdout).updated).length, 1);
  const installs = (await f.readCalls()).filter(args => args[0] === 'install');
  assert.equal(installs.length, 1);
  assert.deepEqual(installs[0], ['install', '--global', '--prefix', f.prefix, `${packageName}@1.1.0`, '--include=optional', '--ignore-scripts', '--no-audit', '--no-fund']);
  await assert.rejects(readFile(join(f.root, '@motionharness/.mh-update.lock')), { code: 'ENOENT' });
});

test('native notification cache throttles successful and failed checks and honors silent modes', nativeUpdateOnly, async t => {
  const f = await launcherFixture(t), calls = join(f.directory, 'notification-calls');
  const gate = join(f.directory, 'doctor-finish');
  await writeFile(join(f.directory, 'commands/pnpm'), `#!/usr/bin/env node
import { access } from 'node:fs/promises';
const gate = process.env.MH_TEST_DOCTOR_GATE;
if (gate) {
  const deadline = Date.now() + 5000;
  while (!await access(gate).then(() => true, () => false)) {
    if (Date.now() >= deadline) process.exit(1);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
} else await new Promise(resolve => setTimeout(resolve, 300));
console.log('10.33.0');
`, { mode: 0o755 });
  const cache = join(f.env.XDG_CACHE_HOME, 'mh/updates', createHash('sha256').update(f.entry).digest('hex') + '.json');
  await writeFile(f.npm, `#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(calls)}, 'call\\n'); console.log('"1.1.0"');\n`, { mode: 0o755 });
  const run = async (args = ['doctor', '--output-format', 'text'], extra = {}, expectNotice = false) => {
    if (expectNotice) await rm(gate, { force: true });
    const pending = capture('/usr/bin/script', ['-q', '/dev/null', f.launcher, ...args], { ...f.env, ...extra, ...(expectNotice ? { MH_TEST_DOCTOR_GATE: gate } : {}) });
    // Notification is asynchronous and deliberately cancelled when the command exits.
    // Keep doctor alive until its output arrives, rather than racing a fixed sleep.
    if (expectNotice) {
      try { await until(() => pending.output().includes('MotionHarness update available: 1.0.0')); }
      finally { await writeFile(gate, 'finish'); await pending.done; }
    }
    return pending.done;
  };
  for (let index = 0; index < 2; index++) {
    const result = await run(undefined, {}, true); assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /MotionHarness update available: 1.0.0/);
  }
  assert.equal(await readFile(calls, 'utf8'), 'call\n');
  for (const [args, env] of [[['doctor', '--output-format', 'json'], {}], [['doctor'], { CI: 'true' }], [['doctor'], { MH_NO_UPDATE_NOTIFIER: '1' }]]) {
    const result = await run(args, env); assert.equal(result.code, 0);
    assert(!result.stdout.includes('MotionHarness update available'));
  }
  await writeFile(cache, 'corrupt');
  await writeFile(f.npm, `#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(calls)}, 'failed\\n');process.exit(1);\n`, { mode: 0o755 });
  for (let index = 0; index < 2; index++) {
    const result = await run(); assert.equal(result.code, 0); assert(!result.stdout.includes('MotionHarness update available'));
  }
  assert.equal(await readFile(calls, 'utf8'), 'call\nfailed\n');
  const saved = JSON.parse(await readFile(cache));
  assert.equal(saved.latest, undefined); assert(Date.now() - saved.checkedAt < checkInterval);
});

// Future-version executables are fixtures: test updater ordering separately
// from the real native compatibility diagnostics.
async function bridgeNpm(t,mode='success') {
  const f=await launcherFixture(t),root=join(f.env.MH_BRIDGE_DIR,'davinci'),packageRoot=join(root,'versions/fixture');await mkdir(join(packageRoot,'dist'),{recursive:true});
  const runner='throw new Error("compatibility probe must not load the runner");\n';await writeFile(join(packageRoot,'dist/runner.mjs'),runner);
  const cliVersion=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8')).version;
  const manifest={schemaVersion:1,protocol:1,name:'@motionharness/bridge-davinci',version:'fixture',cliVersion,cliRange:{minInclusive:'0.0.0',maxExclusive:'2.0.0'},files:[{path:'dist/runner.mjs',sha256:createHash('sha256').update(runner).digest('hex')}]};await json(join(packageRoot,'bridge-manifest.json'),manifest);
  f.record=join(root,'installation.json');await json(f.record,{protocol:1,component:'davinci',version:'fixture',package:'versions/fixture',manifestSha256:createHash('sha256').update(JSON.stringify(manifest)).digest('hex'),workspace:join(root,'workspace')});
  const native=await capture(f.launcher,['--internal-bridge-compatibility'],f.env).done;assert.equal(native.code,0,native.stderr);const report=JSON.parse(native.stdout);assert.equal(report.component.available,true);report.host.cliVersion='1.1.0';
  if(mode==='incompatible'){report.component.available=false;report.component.code='COMPONENT_INCOMPATIBLE';}
  f.calls=join(f.directory,'npm-calls');f.probes=join(f.directory,'bridge-probes');
  const binary=role=>`#!/usr/bin/env node
import fs from 'node:fs';
if(process.argv[2]==='--version')console.log('mh 1.1.0');
else if(process.argv[2]==='--internal-bridge-compatibility'){
fs.appendFileSync(${JSON.stringify(f.probes)},${JSON.stringify(role+'\n')});
const report=${JSON.stringify(report)};
if(${JSON.stringify(mode==='bad-candidate'&&role==='candidate')})report.host.cliVersion='9.9.9';
if(${JSON.stringify(mode==='bad-installed'&&role==='installed')})report.host.protocol=9;
console.log(JSON.stringify(report));
}else process.exit(2);
`;
  await writeFile(f.npm,`#!/usr/bin/env node
import fs from 'node:fs';import path from 'node:path';const args=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(f.calls)},JSON.stringify(args)+'\\n');
if(args[0]==='view')console.log('"1.1.0"');
else if(args[0]==='root')console.log(${JSON.stringify(f.root)});
else if(args[0]==='prefix')console.log(${JSON.stringify(f.prefix)});
else if(args[0]==='install'){
 if(args.includes('--global=false')){
  const stage=args[args.indexOf('--prefix')+1],platform=path.join(stage,'node_modules',${JSON.stringify(platformName)});
  fs.mkdirSync(path.join(platform,'bin'),{recursive:true});fs.writeFileSync(path.join(platform,'package.json'),JSON.stringify({name:${JSON.stringify(platformName)},version:'1.1.0'}));
  fs.writeFileSync(path.join(platform,'bin/MotionHarness'),${JSON.stringify(binary('candidate'))},{mode:0o755});
 }else{
  const entry=${JSON.stringify(f.entry)},manifest=JSON.parse(fs.readFileSync(entry));manifest.version='1.1.0';manifest.optionalDependencies[${JSON.stringify(platformName)}]='1.1.0';fs.writeFileSync(entry,JSON.stringify(manifest));
  const platform=path.join(path.dirname(entry),'node_modules',${JSON.stringify(platformName)});fs.writeFileSync(path.join(platform,'package.json'),JSON.stringify({name:${JSON.stringify(platformName)},version:'1.1.0'}));
  fs.writeFileSync(path.join(platform,'bin/MotionHarness.new'),${JSON.stringify(binary('installed'))},{mode:0o755});fs.renameSync(path.join(platform,'bin/MotionHarness.new'),path.join(platform,'bin/MotionHarness'));
 }
}else process.exit(2);
`,{mode:0o755});
  f.run=args=>capture(f.launcher,args,f.env).done;f.readCalls=async()=>(await readFile(f.calls,'utf8')).trim().split('\n').map(JSON.parse);f.componentRoot=root;return f;
}
test('installed bridge prevents incompatible or unverifiable candidate upgrades before global install',nativeUpdateOnly,async t=>{
  for(const mode of['incompatible','bad-candidate']){const f=await bridgeNpm(t,mode),before=await readFile(f.record),entryBefore=await readFile(f.entry);const result=await f.run(['update','--output-format','json']);assert.equal(result.code,1);
    if(mode==='incompatible'){const response=JSON.parse(result.stdout);assert.equal(response.code,'COMPONENT_INCOMPATIBLE');assert.equal(response.updated,false);assert.equal(response.bridgeDavinci.candidateVerified,true);}else assert.match(result.stderr,/current CLI was preserved/);
    const installs=(await f.readCalls()).filter(args=>args[0]==='install');assert.equal(installs.length,1);assert(installs[0].includes('--global=false'));const stage=installs[0][installs[0].indexOf('--prefix')+1];assert(stage.startsWith(f.directory+'/'));await assert.rejects(readFile(join(stage,'node_modules',platformName,'package.json')),{code:'ENOENT'});
    assert.deepEqual(await readFile(f.record),before);assert.deepEqual(await readFile(f.entry),entryBefore);assert.equal(await readFile(f.probes,'utf8'),'candidate\n');}
});
test('compatible bridge is verified by candidate and installed binaries while preserving its record',nativeUpdateOnly,async t=>{
  const f=await bridgeNpm(t),before=await readFile(f.record);const checked=await f.run(['update','--check','--output-format','json']);assert.equal(checked.code,0);assert.equal(JSON.parse(checked.stdout).bridgeDavinci.candidateVerified,false);assert(!(await f.readCalls()).some(args=>args[0]==='install'));
  const result=await f.run(['update','--output-format','json']);assert.equal(result.code,0,result.stderr);const response=JSON.parse(result.stdout);assert.equal(response.updated,true);assert.equal(response.bridgeDavinci.candidateVerified,true);assert.equal(response.bridgeDavinci.installedVerified,true);assert.deepEqual(response.bridgeDavinci.candidate,response.bridgeDavinci.installed);
  assert.equal(await readFile(f.probes,'utf8'),'candidate\ninstalled\n');assert.deepEqual(await readFile(f.record),before);assert.equal((await f.readCalls()).filter(args=>args[0]==='install'&&args.includes('--global')).length,1);
});
test('post-install compatibility must match the candidate and unfinished native installs never start an upgrade',nativeUpdateOnly,async t=>{
  const changed=await bridgeNpm(t,'bad-installed'),before=await readFile(changed.record);const failure=await changed.run(['update','--output-format','json']);assert.equal(failure.code,1);assert.match(failure.stderr,/compatibility differs from the verified candidate/);assert.equal(await readFile(changed.probes,'utf8'),'candidate\ninstalled\n');assert.deepEqual(await readFile(changed.record),before);
  const pending=await bridgeNpm(t);await json(join(pending.componentRoot,'native-install.pending.json'),{token:'pending-fixture'});const entryBefore=await readFile(pending.entry);const blocked=await pending.run(['update','--output-format','json']);assert.equal(blocked.code,1);assert.equal(JSON.parse(blocked.stdout).code,'INSTALLATION_REPAIR_REQUIRED');assert(!(await pending.readCalls()).some(args=>args[0]==='install'));assert.deepEqual(await readFile(pending.entry),entryBefore);
});
