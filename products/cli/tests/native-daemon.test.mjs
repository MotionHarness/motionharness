import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, symlink, writeFile, rm } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const binary = process.env.MH_NATIVE_TEST_BINARY || fileURLToPath(new URL('../target/debug/MotionHarness', import.meta.url));
const systemdUserScopes = process.platform === 'linux'
  && spawnSync('systemd-run', ['--user', '--scope', '--quiet', '--collect', '--', 'true'], { stdio: 'ignore' }).status === 0;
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
    child.once('close', code => code === 0 ? resolve(JSON.parse(stdout))
      : reject(Object.assign(new Error(stderr || stdout), { code, stdout, stderr })));
  });
  const run = (...args) => invoke(binary, args);
  const restricted = (...args) => invoke('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny network*)', binary, ...args]);
  t.after(async () => { await run('daemon', 'stop'); await rm(root, { recursive: true, force: true }); });
  return { root, invoke, run, restricted, descriptor: async () => JSON.parse(await readFile(join(root, 'daemon/daemon.json'), 'utf8')) };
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

test('a daemon started inside a systemd scope keeps running after that scope stops', { skip: !systemdUserScopes, timeout: 30000 }, async t => {
  const f = await fixture(t);
  const launcher = `mh-test-launcher-${process.pid}-${Date.now()}`;
  const started = await f.invoke('systemd-run', ['--user', '--scope', '--quiet', '--collect', `--unit=${launcher}`, '--', binary, 'daemon', 'start']);
  spawnSync('systemctl', ['--user', 'stop', `${launcher}.scope`], { stdio: 'ignore' });
  assert.equal((await f.run('daemon', 'status')).pid, started.pid);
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

test('incompatible protocol discovery is rejected without stopping the live daemon', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  await f.run('daemon', 'start');
  const descriptor = await f.descriptor();
  const path = join(f.root, 'daemon/daemon.json');
  try {
    await writeFile(path, JSON.stringify({ ...descriptor, protocol: descriptor.protocol + 1 }));
    await assert.rejects(f.run('daemon', 'start'), /incompatible/);
    process.kill(descriptor.pid, 0);
  } finally { await writeFile(path, JSON.stringify(descriptor)); }
  assert.equal((await f.run('daemon', 'status')).instanceId, descriptor.instanceId);
});

test('mismatched daemon version on the same protocol is auto-restarted on start', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  await f.run('daemon', 'start');
  const descriptor = await f.descriptor();
  const path = join(f.root, 'daemon/daemon.json');
  await writeFile(path, JSON.stringify({ ...descriptor, version: 'older-test-version' }));
  const restarted = await f.run('daemon', 'start');
  assert.equal(restarted.running, true);
  assert.notEqual(restarted.instanceId, descriptor.instanceId);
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

test('open returns a copyable command for the same project when loopback is denied', { skip: process.platform !== 'darwin', timeout: 15000 }, async t => {
  const f = await fixture(t);
  const project = join(f.root, 'projects', "中文 project's & studio");
  const sibling = join(f.root, 'projects', 'sibling'), link = join(f.root, 'shortcut');
  await mkdir(sibling, { recursive: true });
  await symlink(sibling, link);
  await f.run('new', project);
  const canonical = await realpath(project);
  const args = ['open', '--project', `${relative(process.cwd(), link)}/../${basename(project)}`];
  const expectRetry = async () => {
    let retry;
    await assert.rejects(f.restricted(...args), error => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, '');
      const report = JSON.parse(error.stderr);
      assert.equal(report.errorCode, 'studio_local_network_denied');
      assert.match(report.error, /Local network permission denied.*127\.0\.0\.1/);
      assert.equal(report.url, undefined);
      retry = report.retry;
      return true;
    });
    const argv = execFileSync('/bin/sh', ['-c', `mh() { printf '%s\\n' "$@"; }; ${retry}`],
      { cwd: f.root, encoding: 'utf8' }).trimEnd().split('\n');
    assert.deepEqual(argv, ['open', '--browser', canonical]);
    return retry;
  };
  const retry = await expectRetry();
  assert.equal((await f.run('daemon', 'status')).running, false);
  const daemon = await f.run('daemon', 'start');
  assert.equal(await expectRetry(), retry);
  await assert.rejects(f.restricted(...args, '--output-format', 'text'), error => {
    assert.ok(error.stderr.includes(`Open Studio from your own terminal:\n${retry}`));
    return true;
  });
  assert.equal((await f.run('daemon', 'status')).instanceId, daemon.instanceId);
});

test('doctor reports a sandbox that blocks loopback as an environment block with exit code 3', { skip: process.platform !== 'darwin', timeout: 60000 }, async t => {
  const f = await fixture(t);
  let failure;
  try { await f.restricted('doctor'); } catch (error) { failure = error; }
  assert.ok(failure, 'doctor must not report ready when loopback is denied');
  assert.equal(failure.code, 3, failure.stderr);
  const report = JSON.parse(failure.stdout);
  assert.equal(report.ok, false);
  assert.equal(report.status, 'environment-blocked');
  assert.ok(report.sandbox.signals.includes('seatbelt'));
  assert.equal(report.network.loopback.denied, true);
  assert.equal(report.capabilities.projects.status, 'ready');
  assert.deepEqual(report.capabilities.preview.blockedBy, ['network.loopback']);
  assert.match(report.next, /Do not reinstall/);
  assert.match(report.next, /loopback networking on 127\.0\.0\.1/);
});

test('an unwritable default daemon directory falls back to a private temporary directory', { skip: process.platform !== 'darwin', timeout: 30000 }, async t => {
  const f = await fixture(t);
  const home = join(f.root, 'home');
  await mkdir(home, { recursive: true });
  const env = { ...process.env, HOME: home, TMPDIR: f.root, MH_TELEMETRY_DATA_DIR: join(f.root, 'telemetry'), MH_TELEMETRY_ENDPOINT: '', MH_NO_UPDATE_NOTIFIER: '1' };
  delete env.MH_DAEMON_DIR;
  const profile = `(version 1)(allow default)(deny file-write* (subpath ${JSON.stringify(await realpath(home))}))`;
  const result = await new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/sandbox-exec', ['-p', profile, binary, 'daemon', 'status'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', bytes => stdout += bytes);
    child.stderr.on('data', bytes => stderr += bytes);
    child.once('error', reject);
    child.once('close', code => resolve({ code, stdout, stderr }));
  });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { running: false });
  const fallback = join(f.root, `mh-${process.getuid()}`, 'daemon');
  assert.ok(result.stderr.includes(`using ${fallback}`), result.stderr);
  assert.match(result.stderr, /run `mh doctor`/i);
});
