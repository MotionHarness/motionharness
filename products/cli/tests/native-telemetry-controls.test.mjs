import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { access, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeFixture } from './native-harness.mjs';

const binary = process.env.MH_NATIVE_TEST_BINARY || fileURLToPath(new URL('../target/debug/MotionHarness', import.meta.url));

function capture(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', value => stdout += value);
    child.stderr.on('data', value => stderr += value);
    child.once('error', reject);
    child.once('exit', code => resolve({ code, stdout, stderr }));
  });
}

async function receiver(t, f) {
  const requests = [];
  let accepting = true;
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    requests.push({ accepted: accepting, body });
    response.writeHead(accepting ? 200 : 503, { 'Content-Type': 'application/json', 'Retry-After': '1' });
    response.end(JSON.stringify(accepting ? { accepted: body.events.length } : {}));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  f.env.MH_TELEMETRY_ENDPOINT = `http://127.0.0.1:${server.address().port}/v1/events`;
  return { requests, accept(value) { accepting = value; } };
}

async function queued(f, name = 'outbox') {
  const folder = join(f.env.MH_TELEMETRY_DATA_DIR, name);
  try { return (await readdir(folder)).filter(name => name.endsWith('.json')); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

async function flush(f) {
  const result = await capture(['--internal-telemetry-upload'], f.env);
  assert.equal(result.code, 0, result.stderr);
}

test('first-use disclosure preserves CLI output and invalid policy never resumes collection', { timeout: 60000 }, async t => {
  const f = await nativeFixture(t, 'telemetry-controls-notice');
  const local = await receiver(t, f);
  const first = await capture(['--version'], f.env);
  assert.equal(first.code, 0);
  assert.match(first.stdout, /^mh \d+\.\d+\.\d+\n$/);
  assert.match(first.stderr, /telemetry disable/);
  const identityPath = join(f.env.MH_TELEMETRY_DATA_DIR, 'installation-id');
  await assert.rejects(access(identityPath), { code: 'ENOENT' });
  assert.equal((await f.run('telemetry', 'enable')).enabled, true);
  const second = await capture(['--version'], f.env);
  assert.equal(second.stdout, first.stdout);
  assert.doesNotMatch(second.stderr, /telemetry disable/);
  const identity = await readFile(identityPath);
  await f.run('telemetry', 'disable');
  await flush(f);
  const policyPath = join(f.env.MH_TELEMETRY_DATA_DIR, 'policy.json');
  const invalid = '{"schemaVersion":999,"enabled":true}';
  await writeFile(policyPath, invalid);
  const count = local.requests.length;
  const normal = await capture(['--version'], f.env);
  assert.equal(normal.code, 0, 'telemetry storage failures do not change normal command success');
  assert.equal(normal.stdout, first.stdout);
  await flush(f);
  assert.equal(local.requests.length, count);
  assert.deepEqual(await queued(f), []);
  assert.equal(await readFile(policyPath, 'utf8'), invalid, 'unknown policy is not silently replaced with default-on settings');
  assert.deepEqual(await readFile(identityPath), identity);
});

test('telemetry opt-out works without a project or Node, clears old events and preserves the installation identity', { timeout: 120000 }, async t => {
  const f = await nativeFixture(t, 'telemetry-controls-cli');
  const local = await receiver(t, f);
  const manage = async operation => {
    const result = await capture(['telemetry', operation], { ...f.env, PATH: join(f.root, 'no-tools') });
    assert.equal(result.code, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const initial = await manage('status');
  assert.equal(initial.enabled, false);
  assert.equal(initial.choicePending, true);
  assert.equal((await manage('disable')).enabled, false);
  const identityPath = join(f.env.MH_TELEMETRY_DATA_DIR, 'installation-id');
  await assert.rejects(access(identityPath), { code: 'ENOENT' });
  const version = await capture(['--version'], f.env);
  assert.equal(version.code, 0);
  assert.match(version.stdout, /^mh \d+\.\d+\.\d+\n$/);
  await flush(f);
  assert.equal(local.requests.length, 0);
  assert.deepEqual(await queued(f), []);
  assert.deepEqual(await queued(f, 'operation-scopes'), [], 'disabled commands leave no per-operation telemetry records');
  assert.equal((await f.run('daemon', 'status')).running, false);

  local.accept(false);
  const enabled = await manage('enable');
  assert.equal(enabled.enabled, true);
  assert.equal((await capture(['--version'], f.env)).code, 0);
  await flush(f);
  const identity = await readFile(identityPath);
  const names = await queued(f);
  assert(names.length > 0, 'rejected events remain available for an opt-out cleanup');
  const oldIds = new Set(await Promise.all(names.map(async name => JSON.parse(await readFile(join(f.env.MH_TELEMETRY_DATA_DIR, 'outbox', name), 'utf8')).event.event_id)));
  const disabled = await manage('disable');
  assert.equal(disabled.enabled, false);
  assert.notEqual(disabled.epoch, enabled.epoch);
  assert.deepEqual(await queued(f), []);
  assert.deepEqual(await queued(f, 'operation-scopes'), [], 'disable clears old operation bindings as well as queued events');
  assert.deepEqual(await readFile(identityPath), identity);
  assert.equal((await manage('disable')).epoch, disabled.epoch, 'repeated disable is idempotent');
  assert.equal((await capture(['--version'], f.env)).code, 0);
  await flush(f);
  assert.deepEqual(await queued(f), []);

  local.accept(true);
  const resumed = await manage('enable');
  assert.notEqual(resumed.epoch, disabled.epoch);
  assert.equal((await capture(['--version'], f.env)).code, 0);
  await flush(f);
  assert.deepEqual(await readFile(identityPath), identity);
  await f.until(async () => {
    await flush(f);
    return local.requests.some(request => request.accepted);
  }, 'new events upload after reenabling without bypassing receiver backoff', 15000);
  const accepted = local.requests.filter(request => request.accepted).flatMap(request => request.body.events);
  assert(accepted.length > 0);
  assert(accepted.every(event => !oldIds.has(event.event_id)), 'reenabling never uploads discarded events');
  assert(accepted.every(event => !event.command?.startsWith('telemetry ')), 'management commands are not tracked');
  assert(local.requests.every(request => !JSON.stringify(request.body).includes('policyEpoch')), 'local policy metadata never reaches the receiver');
});

for (const type of ['standard', 'pro']) test(`${type} shares persistent telemetry controls with CLI and rejects stale browser events`, { timeout: 180000 }, async t => {
  const f = await nativeFixture(t, `telemetry-controls-${type}`);
  const local = await receiver(t, f);
  const directory = join(f.root, 'project');
  const sdk = process.env.MH_NATIVE_TEST_SDK || fileURLToPath(new URL('../../sdk', import.meta.url));
  await f.run('new', directory, '--type', type, ...(type === 'pro' ? ['--sdk', `file:${sdk}`] : []));
  const project = await f.run('open', directory);
  const settingsUrl = project.url + project.api + '/telemetry/settings';
  const read = async () => {
    const response = await fetch(settingsUrl);
    assert.equal(response.status, 200);
    return response.json();
  };
  const write = async value => {
    const response = await fetch(settingsUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
    assert.equal(response.status, 200);
    return response.json();
  };
  const initial = await read();
  assert.equal(initial.enabled, false);
  assert.equal(initial.choicePending, true);
  assert.equal(initial.notice.state, 'pending', 'a CLI notice does not consume the first Studio notice');
  const notified = await fetch(project.url + project.api + '/telemetry/notice', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: initial.notice.version }) });
  assert.equal(notified.status, 200);
  assert.equal((await read()).notice.state, 'presented');
  assert.equal((await read()).choicePending, true);
  assert.equal((await write({ enabled: true })).choicePending, false);
  assert.equal((await capture(['--version'], f.env)).code, 0);
  const identityPath = join(f.env.MH_TELEMETRY_DATA_DIR, 'installation-id');
  const identity = await readFile(identityPath);
  const before = (await f.run('inspect', '--view', 'full', '--project', directory)).document;
  const disabled = await write({ enabled: false });
  assert.equal(disabled.enabled, false);
  assert.equal((await f.run('telemetry', 'status')).enabled, false);
  assert.deepEqual(await queued(f), []);
  const after = (await f.run('inspect', '--view', 'full', '--project', directory)).document;
  assert.deepEqual(after, before, 'privacy controls never edit the project');
  const post = async (epoch, target) => {
    const response = await fetch(project.url + project.api + '/telemetry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event_name: 'ui.click', target_id: target, region_id: 'studio', button: 'left', policyEpoch: epoch }) });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ok, true);
  };
  await post(initial.epoch, 'privacy.disabled-period');
  await flush(f);
  assert.deepEqual(await queued(f), []);
  const resumed = await f.run('telemetry', 'enable');
  assert.equal((await read()).epoch, resumed.epoch, 'an already open host sees the CLI change');
  await post(initial.epoch, 'privacy.stale-epoch');
  await post(resumed.epoch, 'privacy.current-epoch');
  await f.until(() => local.requests.some(request => request.body.events.some(event => event.target_id === 'privacy.current-epoch')), 'current-epoch browser event upload', 15000);
  const targets = local.requests.flatMap(request => request.body.events).map(event => event.target_id);
  assert(!targets.includes('privacy.disabled-period'));
  assert(!targets.includes('privacy.stale-epoch'));
  assert.deepEqual(await readFile(identityPath), identity);

  await f.run('telemetry', 'disable');
  const archive = join(f.root, 'work.vmg'), reopened = join(f.root, 'reopened');
  await f.run('pack', archive, '--project', directory);
  await f.run('unpack', archive, reopened);
  await f.run('preview', '--time', '1', '--output', join(f.root, 'reopened.png'), '--project', reopened);
  assert.equal((await f.run('telemetry', 'status')).enabled, false);
  assert.deepEqual(await queued(f), []);
  assert.deepEqual(await readFile(identityPath), identity);
});
