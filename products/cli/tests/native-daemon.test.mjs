import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const binary = fileURLToPath(new URL('../target/debug/MotionHarness', import.meta.url));
async function fixture(t) {
  const temporary = fileURLToPath(new URL('../../../.tmp/', import.meta.url));
  await mkdir(temporary, { recursive: true });
  const root = await mkdtemp(join(temporary, 'mh-daemon-test-'));
  const env = { ...process.env, TMPDIR: root, MH_DAEMON_DIR: join(root, 'daemon'), MH_TELEMETRY_DATA_DIR: join(root, 'telemetry'), MH_TELEMETRY_ENDPOINT: '', MH_NO_UPDATE_NOTIFIER: '1' };
  const invoke = (command, args) => new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', bytes => stdout += bytes);
    child.stderr.on('data', bytes => stderr += bytes);
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve(JSON.parse(stdout)) : reject(new Error(stderr || stdout)));
  });
  const run = (...args) => invoke(binary, args);
  const restricted = (...args) => invoke('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny network*)', binary, ...args]);
  t.after(async () => { await run('daemon', 'stop'); await rm(root, { recursive: true, force: true }); });
  return { root, run, restricted, descriptor: async () => JSON.parse(await readFile(join(root, 'daemon/daemon.json'), 'utf8')) };
}

test('concurrent starters reuse one detached Rust daemon and stop releases registration', { timeout: 45000 }, async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.run('daemon', 'status'), { running: false });
  const starts = await Promise.all(Array.from({ length: 8 }, () => f.run('daemon', 'start')));
  assert.equal(new Set(starts.map(status => status.pid)).size, 1);
  assert.equal(new Set(starts.map(status => status.instanceId)).size, 1);
  assert.equal((await f.run('daemon', 'status')).pid, starts[0].pid);
  const first = await f.descriptor();
  assert.equal((await f.run('daemon', 'stop')).stopped, true);
  assert.deepEqual(await f.run('daemon', 'status'), { running: false });
  const restarted = await f.run('daemon', 'start');
  assert.notEqual(restarted.instanceId, first.instanceId);
});

test('daemon management requires its credential and rejects cross-origin calls', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  await f.run('daemon', 'start');
  const { url, token } = await f.descriptor();
  assert.equal((await fetch(url + '/daemon/status')).status, 401);
  assert.equal((await fetch(url + '/daemon/stop', { method: 'POST', headers: { Authorization: 'Bearer wrong' } })).status, 401);
  assert.equal((await fetch(url + '/daemon/status', { headers: { Authorization: `Bearer ${token}`, Origin: 'https://example.com' } })).status, 403);
  assert.equal((await f.run('daemon', 'status')).running, true);
  assert.match((await f.run('daemon', 'logs')).lines.join('\n'), /Rust daemon ready/);
});

test('stale discovery after a killed daemon is replaced on next startup', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const first = await f.run('daemon', 'start');
  process.kill(first.pid, 'SIGKILL');
  const next = await f.run('daemon', 'start');
  assert.notEqual(next.instanceId, first.instanceId);
  assert.equal(next.running, true);
});

test('incompatible discovery is rejected without stopping the live daemon', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  await f.run('daemon', 'start');
  const descriptor = await f.descriptor();
  const path = join(f.root, 'daemon/daemon.json');
  try {
    await writeFile(path, JSON.stringify({ ...descriptor, version: 'incompatible-test-version' }));
    await assert.rejects(f.run('daemon', 'start'), /incompatible/);
    process.kill(descriptor.pid, 0);
  } finally { await writeFile(path, JSON.stringify(descriptor)); }
  assert.equal((await f.run('daemon', 'status')).instanceId, descriptor.instanceId);
});

test('restricted clients report local network permission instead of an empty session or stalled daemon', { skip: process.platform !== 'darwin', timeout: 15000 }, async t => {
  const f = await fixture(t);
  const started = await f.run('daemon', 'start');
  const descriptor = await f.descriptor();
  for (const args of [['daemon', 'status'], ['daemon', 'start'], ['studio', 'sessions', '--project', f.root]]) {
    const begin = performance.now();
    await assert.rejects(f.restricted(...args), /Local network permission denied.*127\.0\.0\.1/);
    assert.ok(performance.now() - begin < 4000, 'permission rejection must not wait for the 30 second startup deadline');
    assert.equal((await f.run('daemon', 'status')).pid, started.pid);
    assert.deepEqual(await f.descriptor(), descriptor, 'a denied client must not replace the active daemon');
  }
});

test('first startup failure includes its bounded cause and retains the stored port', { skip: process.platform !== 'darwin', timeout: 15000 }, async t => {
  const f = await fixture(t);
  await mkdir(join(f.root, 'daemon'), { recursive: true, mode: 0o700 });
  await writeFile(join(f.root, 'daemon/daemon.log'), 'unrelated previous startup failure\n');
  let failure;
  try { await f.restricted('daemon', 'start'); } catch (error) { failure = error; }
  assert.ok(failure, 'restricted initial startup must fail');
  assert.match(failure.message, /Daemon exited during startup/);
  assert.match(failure.message, /Local network permission denied/);
  assert.match(failure.message, /Operation not permitted|Permission denied/);
  assert.doesNotMatch(failure.message, /unrelated previous startup failure/);
  assert.ok(failure.message.length < 4000);

  await f.run('daemon', 'start');
  const port = await readFile(join(f.root, 'daemon/port.json'), 'utf8');
  await f.run('daemon', 'stop');
  await assert.rejects(f.restricted('daemon', 'start'), error => {
    assert.match(error.message, /Local network permission denied/);
    assert.doesNotMatch(error.message, /occupied/);
    return true;
  });
  assert.equal(await readFile(join(f.root, 'daemon/port.json'), 'utf8'), port);
  assert.equal((await f.run('daemon', 'start')).running, true);
});
