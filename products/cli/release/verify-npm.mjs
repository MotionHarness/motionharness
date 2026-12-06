import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve, delimiter, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBinary } from './npm-launcher.mjs';
import { releasePlatform } from './platform.mjs';
import { createHash } from 'node:crypto';
import { createRegistry } from '../tests/fixtures/registry.mjs';
import { command, cleanEnvironment } from './process.mjs';
import { auditRelease } from './audit.mjs';
import { sha256 } from './dependencies.mjs';

const [releaseArg, proofArg, ...extra] = process.argv.slice(2);
if (!releaseArg || extra.length) throw new Error('Usage: node products/cli/release/verify-npm.mjs <release-directory> [new-proof-directory]');
releasePlatform();
const release = resolve(releaseArg), manifest = JSON.parse(await readFile(join(release, 'npm-report.json')));
const temporary=fileURLToPath(new URL('../../../.tmp/',import.meta.url));await mkdir(temporary,{recursive:true});
const output = proofArg ? resolve(proofArg) : await mkdtemp(join(temporary, 'mh-npm-proof-'));
if (proofArg) await mkdir(output);
const prefix = join(output, 'prefix'), npmrc = join(output, 'npmrc'); await writeFile(npmrc, '');
const globalNpmrc = join(output, 'global-npmrc'); await writeFile(globalNpmrc, '');
const env = { ...cleanEnvironment(), PATH: (process.platform==='win32'?prefix:join(prefix, 'bin')) + delimiter + process.env.PATH,
  npm_config_userconfig: npmrc, npm_config_globalconfig: globalNpmrc, npm_config_cache: join(output, 'npm-cache'),
  MH_DAEMON_DIR: join(output, 'daemon'), MH_DEVICE_LIBRARY_PATH: join(output, 'device-assets'), MH_TELEMETRY_DATA_DIR: join(output, 'telemetry'),
  MH_TELEMETRY_ENDPOINT: '', MH_NO_UPDATE_NOTIFIER: '1',
  npm_config_prefix: prefix, npm_config_audit: 'false', npm_config_fund: 'false', MH_CACHE_DIR: join(output, 'runtime-cache') };
const report = { status: 'running', release, output, version: manifest.version, steps: [] };
const packages = new Map();
for (const item of manifest.packages) {
  const bytes = await readFile(join(release, item.filename)); assert.equal(sha256(bytes), item.sha256);
  packages.set(item.manifest.name, { ...item, bytes, integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') });
}
const requests = [];
const server = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname); requests.push(path);
  for (const [name, item] of packages) {
    if (path === `/${item.filename}`) { response.end(item.bytes); return; }
    if (path === `/${name}`) {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ name, 'dist-tags': { latest: manifest.version }, versions: { [manifest.version]: {
        ...item.manifest, dist: { tarball: `http://127.0.0.1:${server.address().port}/${item.filename}`, integrity: item.integrity },
      } } })); return;
    }
  }
  response.statusCode = 404; response.end('{}');
});
let sdkRegistry;
const entryRoot=join(prefix,process.platform==='win32'?'node_modules':'lib/node_modules','@motionharness/cli');
const executable = process.platform==='win32'?join(entryRoot,'bin/mh'):join(prefix, 'bin/mh');
const run = async (program, args, options = {}) => (await command(process.platform==='win32'&&program===executable?process.execPath:program, process.platform==='win32'&&program===executable?[executable,...args]:args, { cwd: output, env, capture: true, ...options })).stdout;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const value = await check(); if (value) return value; await pause(50); }
  throw new Error(`Timed out: ${label}`);
}
async function descendants(pid) {
  if(process.platform==='win32') {
    const text=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command','@(Get-CimInstance Win32_Process | Where-Object ParentProcessId -eq $env:MH_TEST_PARENT_PID | Select-Object -ExpandProperty ProcessId) | ConvertTo-Json -Compress'],{env:{...env,MH_TEST_PARENT_PID:String(pid)}});
    const value=text.trim()?JSON.parse(text):[];const direct=Array.isArray(value)?value:[value];
    const nested=[];for(const child of direct)nested.push(...await descendants(child));return [...direct,...nested];
  }
  const result = await command('pgrep', ['-P', String(pid)], { cwd: output, env, capture: true }).catch(() => null);
  const direct = result?.stdout.trim().split('\n').filter(Boolean).map(Number) ?? [];
  const nested = []; for (const id of direct) nested.push(...await descendants(id));
  return [...direct, ...nested];
}
try {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  env.npm_config_registry = `http://127.0.0.1:${server.address().port}/`;
  await run('npm', ['install', '-g', `@motionharness/cli@${manifest.version}`, '--ignore-scripts', '--include=optional']);
  const binary=resolveBinary(join(entryRoot,'package.json'));
  assert.equal(sha256(await readFile(binary)), manifest.binarySha256);
  assert.equal((await run(executable, ['--version'])).trim(), `mh ${manifest.version}`);
  await run(executable, ['--help']);
  await assert.rejects(lstat(env.MH_CACHE_DIR), { code: 'ENOENT' });
  // A separate prefix/PATH/cache prevents npx from reusing the global installation.
  const npxEnv = { ...env, PATH: process.env.PATH, npm_config_prefix: join(output, 'npx-prefix'), npm_config_cache: join(output, 'npx-cache'), npm_config_ignore_scripts: 'true' };
  await run('npx', ['--yes', `@motionharness/cli@${manifest.version}`, '--help'], { env: npxEnv });
  assert.equal((await run('npx', ['--yes', `@motionharness/cli@${manifest.version}`, '--version'], { env: npxEnv })).trim(), `mh ${manifest.version}`);
  report.steps.push('global npm install and isolated npx install work with installation scripts disabled');
  const cold = JSON.parse(await run(executable, ['doctor', '--output-format', 'json'])); assert(cold.ok); assert.equal(cold.resources.source, 'embedded');
  const warm = JSON.parse(await run(executable, ['doctor', '--output-format', 'json'])); assert(warm.ok); assert.equal(cold.resources.payloadSha256, warm.resources.payloadSha256);
  const original = JSON.parse(await readFile(join(release, 'build-report.json'))); assert.equal(cold.resources.payloadSha256, original.payloadSha256);
  const resources = await realpath(cold.resources.root), before = await auditRelease(resources);
  sdkRegistry = await createRegistry({ cliPackageJson: join(resources, 'package.json') });
  const project = join(output, 'project');
  await run(executable, ["new", project, "--type", "pro", "--no-install"]);
  await run('pnpm', ['install', '--ignore-workspace', '--ignore-scripts', '--registry', sdkRegistry.url], { cwd: project });
  await run('pnpm', ['exec', 'tsc', '--noEmit', '-p', 'tsconfig.json'], { cwd: project });
  report.steps.push('cold/warm embedded doctor, external Pro init and real project typecheck');
  const ready = JSON.parse(await run(executable, ["open", project]));
  const status = JSON.parse(await run(executable, ['daemon', 'status']));
  assert.equal(ready.pid, status.pid);
  assert((await fetch(ready.urls[0])).ok, 'session survives dev CLI exit');
  const repeated = JSON.parse(await run(executable, ["open", project]));
  assert.equal(repeated.sessionId, ready.sessionId);
  assert.equal(repeated.pid, ready.pid);
  for (const pid of await descendants(status.pid)) {
    const name = process.platform==='win32'?(await run('powershell.exe',['-NoProfile','-NonInteractive','-Command','(Get-Process -Id $env:MH_TEST_PID).ProcessName'],{env:{...env,MH_TEST_PID:String(pid)}})).trim():(await run('/bin/ps', ['-p', String(pid), '-o', 'comm='])).trim();
    assert(!/(?:^|\/)node(?:\.exe)?$/.test(name), `resident Node process: ${pid} ${name}`);
  }
  const secondProject = join(output, 'project-two');
  await run(executable, ["new", secondProject, "--no-install"]);
  const second = JSON.parse(await run(executable, ["open", secondProject]));
  assert.equal(second.pid, ready.pid);
  assert.equal(new URL(second.urls[0]).origin, new URL(ready.urls[0]).origin);
  assert.notEqual(second.sessionId, ready.sessionId);
  await run(executable, ["close", ready.directory]);
  // The stable project entry can still serve the page for reopening it.
  assert.equal((await fetch(ready.sessionUrl)).status, 404);
  assert((await fetch(second.urls[0])).ok, 'closing one project preserves the other');
  const pids = [status.pid, ...await descendants(status.pid)];
  await run(executable, ['daemon', 'stop']);
  await until(() => pids.every(pid => { try { process.kill(pid, 0); return false; } catch (error) { if (error.code !== 'ESRCH') throw error; return true; } }), 'daemon descendants reaped', 10000);
  await assert.rejects(fetch(second.urls[0]));
  report.steps.push('npm dev exits, canonical sessions reuse one native daemon, no resident Node, independent session close and daemon cleanup');
  assert.deepEqual((await auditRelease(resources)).files, before.files);
  assert.equal(sha256(await readFile(binary)), manifest.binarySha256);
  report.requests = requests; report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = error.stack; process.exitCode = 1; }
finally {
  await run(executable, ['daemon', 'stop']).catch(() => {});
  await sdkRegistry?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
console.log(join(output, 'report.json')); if (report.error) console.error(report.error);
