import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from './verification-process.mjs';
import { privateTestDirectory } from './fixtures/private-directory.mjs';
import { acceptTelemetryBatch } from './fixtures/telemetry-receiver.mjs';

const binary = process.env.MH_NATIVE_TEST_BINARY || fileURLToPath(new URL('../target/debug/MotionHarness', import.meta.url));
import { randomUUID, createHash } from 'node:crypto';
async function run(program, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => stdout += data);
    child.stderr.on('data', data => stderr += data);
    child.once('error', reject);
    child.once('exit', code => resolve({ code, stdout, stderr }));
  });
}
async function waitFor(check) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error('Telemetry condition timed out');
}
async function fixture(callback, { existingEnabled = true } = {}) {
  const temporary = fileURLToPath(new URL('../../../.tmp/telemetry-controls/cli-tests/', import.meta.url));
  await mkdir(temporary, { recursive: true });
  const directory = await mkdtemp(join(temporary, 'mh-native-telemetry-test-'));
  await privateTestDirectory(directory);
  const requests = [];
  let clientEnv;
  let handler = async (body, response) => { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(await acceptTelemetryBatch(body))); };
  const server = createServer(async (request, response) => {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks)); requests.push(body);
    await handler(body, response);
  });
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const env = { MH_DAEMON_DIR: join(directory, 'daemon'), MH_SETTINGS_DIR: join(directory, 'settings'), MH_TELEMETRY_DATA_DIR: directory, MH_TELEMETRY_ENDPOINT: `http://127.0.0.1:${server.address().port}/v1/events`, MH_TELEMETRY_EXECUTABLE: binary };
    clientEnv = env;
    if (existingEnabled) {
      await writeFile(join(directory, 'policy.json'), JSON.stringify({ schemaVersion: 1, enabled: true, epoch: '0', cliNoticeVersion: 0, studioNoticeVersion: 0 }));
    }
    let seeded = false;
    const installationId = randomUUID();
    const environment = { product: 'cli', product_version: '0.0.8', os: 'darwin', os_version: 'test', arch: 'arm64', node_version: null, browser_version: null, sdk_version: null, release_channel: 'development' };
    const contextId = createHash('sha256').update(JSON.stringify(environment)).digest('hex');
    const seed = async (count = 1, policyEpoch) => {
      await mkdir(join(directory, 'outbox'), { recursive: true });
      await privateTestDirectory(join(directory, 'outbox'));
      await writeFile(join(directory, 'installation-id'), installationId);
      const names = [...(seeded ? [] : ['installation.first_run']), ...Array(count).fill('command.started')];
      seeded = true;
      for (const name of names) {
        const event = { event_id: randomUUID(), event_name: name, occurred_at: new Date().toISOString(), source: 'cli', context_id: contextId, ...(name === 'command.started' ? { command: 'inspect' } : {}) };
        await writeFile(join(directory, 'outbox', `${Date.now()}-${event.event_id}.json`), JSON.stringify({ installationId, environment, contextId, event, ...(policyEpoch === undefined ? {} : { policyEpoch }) }));
      }
    };
    const flush = () => run(binary, ['--internal-telemetry-upload'], env);
    const queued = () => readdir(join(directory, 'outbox'));
    await callback({ directory, env, requests, seed, flush, queued, respond: next => { handler = next; } });
  } finally {
    if (clientEnv) {
      const stopped = await run(binary, ['telemetry', 'disable'], clientEnv);
      assert.equal(stopped.code, 0, stopped.stderr);
      await run(binary, ['--internal-telemetry-upload'], clientEnv);
    }
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
}

test('a fresh CLI starts with collection off until the user opts in', () => fixture(async ({ directory, env, requests, flush }) => {
  const first = await run(binary, ['--version'], env);
  assert.equal(first.code, 0);
  assert.match(first.stderr, /telemetry is disabled.*mh telemetry enable/);
  const initial = JSON.parse((await run(binary, ['telemetry', 'status'], env)).stdout);
  assert.equal(initial.enabled, false);
  assert.equal(initial.choicePending, true);
  await flush();
  assert.equal(requests.length, 0);
  await assert.rejects(readFile(join(directory, 'installation-id')), { code: 'ENOENT' });
  const enabled = JSON.parse((await run(binary, ['telemetry', 'enable'], env)).stdout);
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.choicePending, false);
  assert.equal((await run(binary, ['--version'], env)).code, 0);
  await flush();
  await waitFor(() => requests.some(body => body.events.some(event => event.event_name === 'installation.first_run')));
}, { existingEnabled: false }));

test('Rust-only commands upload without Node and preserve output and exit status', () => fixture(async ({ env, requests, queued }) => {
  const result = await run(binary, ['--version'], { ...env, PATH: '/usr/bin:/bin' });
  assert.equal(result.code, 0); assert.match(result.stdout, /^mh \d+\.\d+\.\d+\n$/); assert.match(result.stderr, /^MotionHarness telemetry is enabled\..*stable random installation ID.*mh telemetry disable.*\n$/);
  await waitFor(async () => requests.length > 0 && (await queued()).length === 0);
  assert.deepEqual(new Set(requests.flatMap(body => body.events.map(event => event.event_name))), new Set(['installation.first_run', 'command.completed']));
  const failed = await run(binary, ['build'], { ...env, PATH: '/usr/bin:/bin' });
  assert.equal(failed.code, 1); assert.equal(failed.stdout, ''); assert.match(JSON.parse(failed.stderr).error, /unrecognized subcommand/);
  await waitFor(() => requests.some(body => body.events.some(event => event.event_name === 'runtime.failed')));
}));

test('Rust batches persisted and native records and omits acknowledged snapshots', () => fixture(async ({ env, requests, seed, queued }) => {
  await seed(125);
  const result = await run(binary, ['--version'], env); assert.equal(result.code, 0);
  await waitFor(async () => requests.length >= 2 && (await queued()).length === 0);
  const events = requests.flatMap(body => body.events);
  assert.equal(events.length, 127);
  assert.equal(new Set(events.map(event => event.event_id)).size, 127);
  assert.ok(requests.every(body => body.events.length <= 100 && Buffer.byteLength(JSON.stringify(body)) <= 256 * 1024));
  assert.equal(events.filter(event => event.command === 'inspect').length, 125);
  const snapshotIds = requests.flatMap(body => Object.keys(body.snapshots));
  assert.ok(requests.flatMap(body => Object.values(body.snapshots)).every(snapshot => snapshot.release_channel === 'development'));
  assert.equal(snapshotIds.length, new Set(snapshotIds).size);
}));

test('read-only hooks stay silent and hook management presents the first configured notice', () => fixture(async ({ directory, env, requests, flush }) => {
  for (const args of [['hook', 'status'], ['hook', 'config', '--agent', 'claude-code']]) {
    const result = await run(binary, args, env);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, '');
  }
  await assert.rejects(readFile(join(directory, 'installation-id')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(directory, 'policy.json')), { code: 'ENOENT' });
  assert.equal(requests.length, 0);
  const managed = await run(binary, ['hook', 'disable'], env);
  assert.equal(managed.code, 0, managed.stderr);
  assert.match(managed.stderr, /MotionHarness telemetry.*mh telemetry disable/);
  assert.equal((await run(binary, ['telemetry', 'enable'], env)).code, 0);
  assert.equal((await run(binary, ['hook', 'enable'], env)).stderr, '');
  await flush();
  const policy = JSON.parse(await readFile(join(directory, 'policy.json'), 'utf8'));
  assert.equal(policy.cliNoticeVersion, 1);
  assert.equal(policy.studioNoticeVersion, 0);
  assert(requests.flatMap(body => body.events).some(event => event.event_name === 'hook.updated'));
  assert(!requests.flatMap(body => body.events).some(event => event.event_name.startsWith('command.')));
}, { existingEnabled: false }));

test('rate limiting retains IDs and persists retry timing across Rust processes', () => fixture(async ({ directory, requests, seed, flush, queued, respond }) => {
  await seed();
  respond((_body, response) => { response.writeHead(429, { 'Retry-After': '45' }); response.end(); });
  await flush();
  assert.equal((await queued()).length, 2);
  const statePath = join(directory, 'upload-state.json');
  const state = JSON.parse(await readFile(statePath)); assert.ok(state.next_attempt_ms > Date.now() + 40_000);
  await flush(); assert.equal(requests.length, 1);
  state.next_attempt_ms = 0; await writeFile(statePath, JSON.stringify(state));
  respond((body, response) => response.end(JSON.stringify({ accepted: body.events.length })));
  await flush(); assert.equal((await queued()).length, 0);
  assert.deepEqual(requests[1].events.map(event => event.event_id), requests[0].events.map(event => event.event_id));
}));

test('missing snapshots are resent and malformed successful replies do not delete data', () => fixture(async ({ requests, seed, flush, queued, respond }) => {
  await seed(); await flush(); await seed();
  let seen = 0;
  respond((body, response) => {
    if (++seen === 1) { assert.deepEqual(body.snapshots, {}); response.writeHead(409); response.end(); }
    else { assert.ok(Object.keys(body.snapshots).length); response.end(JSON.stringify({ accepted: body.events.length })); }
  });
  await flush(); assert.equal((await queued()).length, 0); assert.equal(seen, 2);
  await seed(); respond((_body, response) => response.end('<html>proxy page</html>'));
  await flush(); assert.equal((await queued()).length, 1);
  assert.ok(requests.length >= 4);
}));

test('oversized and corrupt local records cannot block valid records', () => fixture(async ({ directory, requests, seed, flush, queued }) => {
  await seed();
  const files = await queued();
  const first = join(directory, 'outbox', files[0]);
  const damaged = JSON.parse(await readFile(first)); damaged.event.error_code = 'x'.repeat(300_000);
  await writeFile(first, JSON.stringify(damaged));
  await writeFile(join(directory, 'outbox', 'corrupt.json'), '{');
  await flush(); assert.equal((await queued()).length, 0); assert.equal(requests.flatMap(body => body.events).length, 1);
}));

test('concurrent Rust uploaders share one lock and do not send duplicate batches', () => fixture(async ({ requests, seed, flush, queued, respond }) => {
  await seed(10);
  respond((body, response) => setTimeout(() => response.end(JSON.stringify({ accepted: body.events.length })), 150));
  const results = await Promise.all([flush(), flush(), flush()]);
  assert.ok(results.every(result => result.code === 0)); assert.equal(requests.length, 1); assert.equal((await queued()).length, 0);
}));

test('native command exits before a slow upload and redirects retain the queue', () => fixture(async ({ env, requests, queued, respond }) => {
  let respondLater;
  respond((_body, response) => { respondLater = () => { response.writeHead(302, { Location: env.MH_TELEMETRY_ENDPOINT }); response.end(); }; });
  const result = await run(binary, ['--version'], { ...env, PATH: '/usr/bin:/bin' });
  assert.equal(result.code, 0); assert.match(result.stderr, /^MotionHarness telemetry is enabled\..*stable random installation ID.*mh telemetry disable.*\n$/);
  await waitFor(() => Boolean(respondLater));
  respondLater();
  await waitFor(async () => { try { return JSON.parse(await readFile(join(env.MH_TELEMETRY_DATA_DIR, 'upload-state.json'))).next_attempt_ms > Date.now(); } catch { return false; } });
  assert.equal(requests.length, 1); assert.equal((await queued()).length, 2);
}));

test('concurrent native CLI collectors publish one complete installation id', () => fixture(async ({ directory, env, requests, queued, flush }) => {
  const results = await Promise.all(Array.from({ length: 12 }, () => run(binary, ['--help'], env)));
  assert.ok(results.every(result => result.code === 0));
  await flush();
  await waitFor(async () => (await queued()).length === 0);
  const id = (await readFile(join(directory, 'installation-id'), 'utf8')).trim();
  assert.ok(requests.every(body => body.context.installation_id === id));
  const events = requests.flatMap(body => body.events);
  assert.equal(events.length, 13);
  assert.equal(events.filter(event => event.event_name === 'installation.first_run').length, 1);
}));

test('disable waits for the entire loaded upload round while producers can still publish', () => fixture(async ({ directory, env, requests, seed, queued, flush, respond }) => {
  await seed(201);
  let receive;
  const received = new Promise(resolve => { receive = resolve; });
  respond((body, response) => receive({ body, response }));
  const uploading = flush();
  const first = await Promise.race([received, uploading.then(result => { throw new Error(`Uploader exited before reaching the receiver: ${result.code} ${result.stderr}`); })]);
  assert.equal(first.body.events.length, 100);
  let disabled = false;
  const disabling = run(binary, ['telemetry', 'disable'], env).then(result => { disabled = true; return result; });
  const producer = await run(binary, ['--version'], env);
  assert.equal(producer.code, 0);
  assert.equal(disabled, false);
  const pending = await Promise.all((await queued()).filter(name => name.endsWith('.json')).map(name => readFile(join(directory, 'outbox', name), 'utf8').then(JSON.parse)));
  assert.equal(pending.filter(record => record.event.command === '--version').length, 1);
  respond((body, response) => response.end(JSON.stringify({ accepted: body.events.length })));
  first.response.end(JSON.stringify({ accepted: first.body.events.length }));
  assert.equal((await uploading).code, 0);
  const result = await disabling;
  assert.equal(result.code, 0, result.stderr);
  const policy = JSON.parse(result.stdout);
  assert.equal(policy.enabled, false);
  assert.equal(policy.epoch, '1');
  assert.deepEqual(await queued(), []);
  const completedRequests = requests.length;
  await flush();
  assert.equal((await run(binary, ['--version'], env)).code, 0);
  await flush();
  assert.equal(requests.length, completedRequests);
  assert.equal((await run(binary, ['telemetry', 'enable'], env)).code, 0);
  assert.equal((await run(binary, ['--version'], env)).code, 0);
  await flush();
  const newEvents = requests.slice(completedRequests).flatMap(body => body.events);
  assert.deepEqual(newEvents.map(event => event.event_name), ['command.completed']);
  assert(newEvents.every(event => event.command === '--version'));
  assert(requests.every(body => !('policyEpoch' in body) && body.events.every(event => !('policyEpoch' in event))));
}));

test('uploaders discard legacy and explicit stale epochs after disable and enable', () => fixture(async ({ directory, env, requests, seed, flush, queued }) => {
  await seed();
  const identity = await readFile(join(directory, 'installation-id'));
  assert.equal((await run(binary, ['telemetry', 'disable'], env)).code, 0);
  await writeFile(join(directory, 'outbox', 'interrupted.event.tmp'), 'partial');
  assert.equal((await run(binary, ['telemetry', 'enable'], env)).code, 0);
  assert.deepEqual(await queued(), []);
  await seed(1);
  await seed(1, '0');
  await seed(1, '2');
  await flush();
  assert.deepEqual(await queued(), []);
  assert.equal(requests.flatMap(body => body.events).length, 1);
  assert.deepEqual(await readFile(join(directory, 'installation-id')), identity);
}));

test('polled read-only queries record one success per window while other commands record every run', () => fixture(async ({ env, requests, flush, queued }) => {
  for (const args of [['--version'], ['--version'], ['--version'], ['--help'], ['--help']]) assert.equal((await run(binary, args, env)).code, 0);
  await flush();
  await waitFor(async () => (await queued()).length === 0);
  const completed = requests.flatMap(body => body.events).filter(event => event.event_name === 'command.completed');
  assert.deepEqual(completed.map(event => event.command).sort(), ['--help', '--help', '--version']);
}));
