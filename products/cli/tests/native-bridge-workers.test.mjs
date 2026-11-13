import { completePackageFixture } from './fixtures/bridge-package.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('../../..', import.meta.url));
const binary = join(repository, 'products/cli/target/debug/MotionHarness');
const pause = ms => new Promise(done => setTimeout(done, ms));
async function until(check, label, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const value = await check(); if (value) return value; await pause(50); }
  throw new Error('Timed out: ' + label);
}
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { if (error.code === 'ESRCH') return false; throw error; } };
const spec = { width: 64, height: 48, fps: { num: 30, den: 1 }, startFrame: 0, frameCount: 3, quality: 'high', alpha: 'none', color: 'sdr-rec709', format: 'mp4', codec: 'h264' };

async function fixture(t, bootstrap = '') {
  const temporary = join(repository, '.tmp/bridge-cli-tests'); await mkdir(temporary, { recursive: true });
  const root = await mkdtemp(join(temporary, 'workers-'));
  const packageRoot = join(root, 'package'), configured = join(root, 'default-workspace');
  const manifest = await completePackageFixture(packageRoot, 'worker-fixture');
  // Fault injection is confined to this disposable package. Production has no
  // test switches or alternate execution paths.
  const prelude = `if(process.argv[2]==='--worker') {\nconst mode=process.env.MH_TEST_BRIDGE_BOOTSTRAP;\nif(mode==='fail') throw new Error('fixture bootstrap failure');\nif(mode==='timeout') await new Promise(()=>{setInterval(()=>{},1000)});\nif(mode==='pause'){const fs=await import('node:fs');fs.writeFileSync(process.env.MH_TEST_BOOT_MARKER,JSON.stringify({workerPid:process.pid,supervisorPid:process.ppid}));while(!fs.existsSync(process.env.MH_TEST_BOOT_MARKER+'.release')) await new Promise(done=>setTimeout(done,25));}\n}\n`;
  const runner = join(packageRoot, 'dist/runner.mjs'), bytes = prelude + await readFile(runner, 'utf8');
  await writeFile(runner, bytes);
  manifest.files.find(entry => entry.path === 'dist/runner.mjs').sha256 = createHash('sha256').update(bytes).digest('hex');
  await writeFile(join(packageRoot, 'bridge-manifest.json'), JSON.stringify(manifest));
  const probe = join(root, 'probe.mjs');
  await writeFile(probe, `#!${process.execPath}\nimport {spawn,spawnSync} from 'node:child_process';\nimport {writeFileSync} from 'node:fs';\nimport {dirname,join,basename} from 'node:path';\nif(process.argv.includes('-version')){console.log('owned probe');process.exit(0);}\nconst where=dirname(process.env.MH_BRIDGE_SCRATCH),mode=process.env.MH_TEST_PROBE_MODE||'hold',workerPid=process.ppid;\nconst supervisorPid=Number(spawnSync('/bin/ps',['-o','ppid=','-p',String(workerPid)],{encoding:'utf8'}).stdout.trim());\nlet child;if(mode.includes('descendant'))child=spawn(process.execPath,['-e','setInterval(()=>{},1000)',where],{stdio:['ignore',1,2]});\nwriteFileSync(join(where,'probe.json'),JSON.stringify({pid:process.pid,workerPid,supervisorPid,descendant:child?.pid}));\nprocess.on('SIGINT',()=>process.exit(130));process.on('SIGTERM',()=>process.exit(143));\nif(mode.includes('leader-first'))process.exit(0);\nsetInterval(()=>{},1000);\n`);
  await chmod(probe, 0o755);
  const env = { ...process.env, MH_NODE: process.execPath, MH_FFPROBE: probe, MH_BRIDGE_DIR: join(root, 'components'),
    MH_DAVINCI_SCRIPTS_DIR: join(root, 'scripts'), MH_DAVINCI_NATIVE_CONFIG: join(root, 'native-entry.json'), MH_DAVINCI_OFX_DIR: join(root, 'ofx'),
    MH_DAEMON_DIR: join(root, 'daemon'), MH_TELEMETRY_DATA_DIR: join(root, 'telemetry'), MH_TELEMETRY_ENDPOINT: '', MH_NO_UPDATE_NOTIFIER: '1',
    MH_TEST_BRIDGE_BOOTSTRAP: bootstrap, MH_TEST_BOOT_MARKER: join(root, 'bootstrap.json') };
  const children = new Set(), owned = new Set();
  function start(args) {
    const child = spawn(binary, ['bridge', 'davinci', ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] }); children.add(child);
    const result = new Promise((resolve, reject) => {
      let stdout = '', stderr = '';
      child.stdout.on('data', data => stdout += data); child.stderr.on('data', data => stderr += data);
      child.once('error', reject);
      child.once('close', code => { children.delete(child); resolve({ code, stdout, stderr }); });
    });
    return { child, result };
  }
  const raw = (...args) => start(args).result;
  const run = async (...args) => { const result = await raw(...args); assert.equal(result.code, 0, result.stderr + result.stdout); return JSON.parse(result.stdout); };
  const task = (workspace, taskId) => run('task', '--json', JSON.stringify({ workspace, taskId }));
  async function prepare(name, mode = 'hold') {
    env.MH_TEST_PROBE_MODE = mode;
    const workspace = join(root, name); await mkdir(join(workspace, 'source'), { recursive: true });
    const sourceId = 'source-' + name;
    await writeFile(join(workspace, 'catalog.json'), JSON.stringify({ schemaVersion: 1, revision: 0, sources: { [sourceId]: { id: sourceId, name, locator: 'source', revision: 1, createdAt: new Date().toISOString() } }, bindings: {}, artifacts: {}, jobs: {}, idempotency: {} }));
    const filePath = join(workspace, mode + '.mp4'); await writeFile(filePath, 'Owned lease fixture; the fake probe blocks before decoding.');
    const input = { workspace, sourceId, filePath, policy: 'manual-pinned', outputSpec: spec, idempotencyKey: randomUUID() };
    return { workspace, input, args: ['adopt', '--json', JSON.stringify(input)] };
  }
  async function marker(workspace) {
    const value = await until(() => readFile(join(workspace, 'probe.json'), 'utf8').then(JSON.parse).catch(() => null), 'probe reached');
    for (const pid of Object.values(value)) if (pid) owned.add(pid);
    return value;
  }
  async function cancel(workspace, taskId) {
    await run('cancel', '--json', JSON.stringify({ workspace, taskId }));
    return until(async () => { const value = await task(workspace, taskId); return ['cancelled', 'failed', 'completed', 'outcome-unknown'].includes(value.phase) && value; }, 'task terminal');
  }
  async function busy() {
    for (const args of [['uninstall'], ['install', '--package', packageRoot], ['legacy', 'retire', 'entries', '--json', JSON.stringify({ legacyWorkspace: join(root, 'unused-old-workspace'), apply: true, expectedFingerprint: 'sha256:' + '0'.repeat(64) })]]) {
      const before = Date.now(), result = await raw(...args);
      assert.notEqual(result.code, 0, result.stdout); assert.match(result.stderr, /TASK_BUSY/); assert(Date.now() - before < 5000, 'maintenance must fail promptly');
    }
  }
  async function idle() {
    await until(async () => { const result = await raw('install', '--package', packageRoot); if (result.code === 0) return true; assert.match(result.stderr, /TASK_BUSY/); return false; }, 'installation lease released');
    assert.equal((await run('uninstall')).installed, false);
  }
  t.after(async () => {
    for (const child of children) child.kill('SIGTERM');
    // Also find owned processes when a failure happened before the marker was read.
    const rows = spawnSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).stdout.split('\n');
    for (const row of rows) {
      const match = row.trim().match(/^(\d+) (.+)$/);
      if (match && match[2].includes(root) && /--internal-bridge-worker|runner\.mjs --worker|\/probe\.mjs /.test(match[2])) owned.add(Number(match[1]));
    }
    for (const pid of owned) {
      const command = spawnSync('/bin/ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).stdout;
      if (command.includes(root)) { try { process.kill(pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; } }
    }
    await until(() => [...owned].every(pid => !alive(pid)), 'owned fixture cleanup', 5000);
    await rm(root, { recursive: true, force: true });
  });
  await run('install', '--package', packageRoot, '--workspace', configured);
  return { root, env, packageRoot, raw, run, start, task, prepare, marker, cancel, busy, idle, owned };
}

const options = { timeout: 60000, skip: process.platform === 'win32' };
test('workers in two non-default workspaces retain the installation after acknowledgement and one cancellation', options, async t => {
  const f = await fixture(t), first = await f.prepare('first'), second = await f.prepare('second');
  const a = await f.run(...first.args), ap = await f.marker(first.workspace);
  assert.equal((await f.task(first.workspace, a.taskId)).phase, 'validating'); await f.busy();
  const b = await f.run(...second.args), bp = await f.marker(second.workspace);
  assert.equal((await f.cancel(first.workspace, a.taskId)).phase, 'cancelled');
  await until(() => !alive(ap.workerPid) && !alive(ap.pid), 'first worker cleanup');
  assert(alive(bp.workerPid)); await f.busy();
  assert.equal((await f.cancel(second.workspace, b.taskId)).phase, 'cancelled');
  await until(() => !alive(bp.workerPid) && !alive(bp.pid), 'second worker cleanup'); await f.idle();
});

for (const mode of ['descendant', 'leader-first-descendant']) test('cancellation cleans a pipe-holding descendant: ' + mode, options, async t => {
  const f = await fixture(t), input = await f.prepare('pipes', mode), accepted = await f.run(...input.args), pids = await f.marker(input.workspace);
  if (mode.startsWith('leader-first')) await until(() => !alive(pids.pid), 'probe exited before cancellation');
  assert.equal((await f.cancel(input.workspace, accepted.taskId)).phase, 'cancelled');
  await until(() => [pids.workerPid, pids.pid, pids.descendant, pids.supervisorPid].every(pid => !alive(pid)), 'owned group cleanup'); await f.idle();
});

for (const target of ['workerPid', 'supervisorPid']) test('a single killed ' + target + ' cannot leave owned work running across uninstall', options, async t => {
  const f = await fixture(t), input = await f.prepare('killed', 'descendant');
  await f.run(...input.args); const pids = await f.marker(input.workspace); await f.busy();
  process.kill(pids[target], 'SIGKILL');
  await until(() => Object.values(pids).every(pid => !alive(pid)), 'single fault cleans group'); await f.idle();
});

for (const mode of ['fail', 'timeout']) test('bootstrap ' + mode + ' records failure and resumes the original task explicitly', options, async t => {
  const f = await fixture(t, mode), input = await f.prepare('bootstrap'), failed = await f.raw(...input.args);
  assert.notEqual(failed.code, 0); assert.match(failed.stderr, /WORKER_START_FAILED/);
  const original = await f.run('task', '--json', JSON.stringify({ workspace: input.workspace, idempotencyKey: input.input.idempotencyKey }));
  assert.equal(original.phase, 'failed'); assert.equal(original.error.code, 'WORKER_START_FAILED'); assert.equal(original.error.details.neverStarted, true);
  const checked = await f.run('recover', '--json', JSON.stringify({ workspace: input.workspace, taskId: original.taskId, action: 'check' }));
  assert.equal(checked.phase, 'failed'); assert.equal(checked.recovery.neverStarted, true);
  f.env.MH_TEST_BRIDGE_BOOTSTRAP = '';
  await f.run('recover', '--json', JSON.stringify({ workspace: input.workspace, taskId: original.taskId, action: 'resume' }));
  const pids = await f.marker(input.workspace); await f.busy();
  assert.equal((await f.cancel(input.workspace, original.taskId)).phase, 'cancelled');
  await until(() => !alive(pids.workerPid) && !alive(pids.pid), 'resumed worker cleanup'); await f.idle();
});

// The worker has inherited the installation lease even before module startup.
// Killing its supervisor in this window must never authorize maintenance while
// that worker can still execute. The resumed task remains explicit.
test('supervisor loss before readiness retains installation protection until the worker is gone', options, async t => {
  const f = await fixture(t, 'pause'), input = await f.prepare('pre-ready'), pending = f.start(input.args);
  const pids = await until(() => readFile(f.env.MH_TEST_BOOT_MARKER, 'utf8').then(JSON.parse).catch(() => null), 'worker bootstrap');
  for (const pid of Object.values(pids)) f.owned.add(pid);
  process.kill(pids.supervisorPid, 'SIGKILL');
  // Hold bootstrap while every maintenance operation checks the inherited lease.
  // A timed pause could expire between commands on a loaded machine.
  try { await f.busy(); } finally { await writeFile(f.env.MH_TEST_BOOT_MARKER + '.release', ''); }
  const result = await pending.result;
  // No task body may escape supervisor loss, whether startup reports an error
  // or managed shutdown raced with the readiness acknowledgement.
  await until(() => !alive(pids.workerPid), 'pre-ready worker cleanup');
  const catalog = JSON.parse(await readFile(join(input.workspace, 'catalog.json'), 'utf8'));
  assert.equal(Object.keys(catalog.jobs).length, 1); assert.equal(Object.keys(catalog.artifacts).length, 0);
  assert(Number.isInteger(result.code)); await f.idle();
});
