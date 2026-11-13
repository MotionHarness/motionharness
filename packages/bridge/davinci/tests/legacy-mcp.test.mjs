import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../dist/core/store.js';
import { digest } from '../dist/core/hash.js';
import { BridgeError } from '../dist/core/errors.js';
import { legacyEntryRegistration } from '../dist/legacy-entry.js';
import { retireLegacyMcp, readCodexTarget } from '../dist/legacy-mcp.js';

const unrelatedSecret = 'UNRELATED_FAKE_CREDENTIAL_MUST_NOT_BE_COPIED';
const childSecret = 'FAKE_CHILD_STDERR_MUST_NOT_LEAK';
const publicMh = '/known-public-cli/mh';
async function fixture(t) {
  const temporary = fileURLToPath(new URL('../../../../.tmp/bridge-tests/', import.meta.url));
  await mkdir(temporary, { recursive: true });
  const root = await mkdtemp(join(temporary, 'legacy-mcp-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new Store(join(root, 'new-workspace')), old = new Store(join(root, 'old-workspace'));
  await store.initialize(); await old.initialize();
  const catalog = { schemaVersion: 1, revision: 0, sources: {}, bindings: {}, artifacts: {}, jobs: {}, idempotency: {} };
  await writeFile(old.path('catalog.json'), JSON.stringify(catalog));
  const fingerprint = digest(catalog), key = 'legacy-migration:' + digest({ root: old.root, fingerprint }).slice(7);
  const backupLocator = 'migration-' + key.slice('legacy-migration:'.length) + '.json';
  await writeFile(store.path(backupLocator), JSON.stringify(catalog));
  await store.mutate(current => { current.idempotency[key] = {
    hash: digest({ operation: 'legacy-migration', root: old.root, fingerprint }),
    result: { applied: true, legacyFingerprint: fingerprint, legacyEntry: legacyEntryRegistration(old.root, old.root), backupLocator },
  }; });
  const packageRoot = join(root, 'old-package'), entry = join(packageRoot, 'dist/cli.js'), node = join(root, 'node');
  await mkdir(join(packageRoot, 'dist'), { recursive: true });
  await writeFile(entry, '// Known legacy fixture; never executed.\n');
  await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: '@motionharness/resolve-bridge', version: '0.5.0-alpha.3', bin: { 'mh-bridge': 'dist/cli.js' } }));
  const configPath = join(root, 'synthetic-user-config.toml');
  const rest = 'model = "fixture"\nlarge_counter = 9223372036854775807\n[mcp_servers.other]\ncommand = "/other/server"\nargs = []\n[mcp_servers.other.env]\nTOKEN = ' + JSON.stringify(unrelatedSecret) + '\n';
  const args = [entry, 'mcp', '--workspace', old.root];
  const section = '\n[mcp_servers."mh-bridge"]\ncommand = ' + JSON.stringify(node) + '\nargs = ' + JSON.stringify(args) + '\nstartup_timeout_sec = 20\n[mcp_servers."mh-bridge".env]\nMH_BRIDGE_MH = ' + JSON.stringify(publicMh) + '\n';
  const before = rest + section;
  await writeFile(configPath, before);
  const context = { executable: join(root, 'fake-codex'), executableSha256: digest('fake-codex-v1'), version: 'codex-cli 0.163.0', configPath, configRealPath: configPath, codexHome: root };
  const effective = { name: 'mh-bridge', enabled: true, disabled_reason: null,
    transport: { type: 'stdio', command: node, args, env: { MH_BRIDGE_MH: publicMh }, env_vars: [], cwd: null },
    enabled_tools: null, disabled_tools: null, startup_timeout_sec: 20, tool_timeout_sec: null };
  const calls = { contexts: 0, gets: 0, removes: [] };
  let onGet, onRemove = async () => writeFile(configPath, rest);
  const adapter = {
    async context() { calls.contexts++; return structuredClone(context); },
    async readConfig(value) { return readFile(value.configPath); },
    async get(_context, name) { calls.gets++; assert.equal(name, 'mh-bridge'); if (onGet) return onGet(); return structuredClone(effective); },
    async remove(value, name) { calls.removes.push(name); assert.equal(value.configPath, configPath); await onRemove(); },
  };
  const inspect = async root => {
    const current = JSON.parse(await readFile(join(root, 'catalog.json'), 'utf8'));
    const jobs = Object.values(current.jobs);
    if (jobs.some(job => job.phase === 'outcome-unknown')) throw new BridgeError('APPLY_OUTCOME_UNKNOWN', 'fixture unknown');
    if (jobs.some(job => !['completed', 'failed', 'cancelled'].includes(job.phase))) throw new BridgeError('TASK_BUSY', 'fixture active');
    return digest(current);
  };
  const gate = { inspect, async withIdle(root, expected, action) {
    if (await inspect(root) !== expected) throw new BridgeError('VERSION_CONFLICT', 'fixture old snapshot changed');
    return action();
  } };
  const deps = { store, gate, adapter };
  const preview = () => retireLegacyMcp({ serverName: 'mh-bridge', legacyWorkspace: old.root }, deps);
  const apply = value => retireLegacyMcp({ apply: true, previewId: value.previewId, expectedPreviewFingerprint: value.expectedPreviewFingerprint }, deps);
  return { root, store, old, packageRoot, entry, configPath, before, rest, section, context, effective, calls, deps, preview, apply,
    onRemove(value) { onRemove = value; }, onGet(value) { onGet = value; } };
}

test('previews one global legacy target, privately backs up only that section, and removes it with readback', async t => {
  const f = await fixture(t), oldBefore = await readFile(f.old.path('catalog.json'));
  const p = await f.preview();
  assert.equal(p.canApply, true); assert.equal(p.scope, 'user');
  assert.deepEqual(p.target.environmentKeys, ['MH_BRIDGE_MH']);
  assert.equal(JSON.stringify(p).includes(publicMh), false);
  assert.equal(JSON.stringify(p).includes(unrelatedSecret), false);
  assert.equal(await readFile(f.configPath, 'utf8'), f.before); assert.deepEqual(f.calls.removes, []);
  const privateReceipt = await readFile(f.store.path(p.backupLocator), 'utf8');
  assert.equal(privateReceipt.includes(unrelatedSecret), false);
  assert.equal(privateReceipt.includes(publicMh), true);
  if (process.platform !== 'win32') assert.equal((await stat(f.store.path(p.backupLocator))).mode & 0o777, 0o600);
  const result = await f.apply(p);
  assert.equal(result.removed, true); assert.equal(result.currentConfigurationChecked, true);
  assert.equal(result.reconnectRequired, true); assert.deepEqual(f.calls.removes, ['mh-bridge']);
  assert.equal(await readFile(f.configPath, 'utf8'), f.rest);
  assert.deepEqual(await readFile(f.old.path('catalog.json')), oldBefore);
  assert.equal(await readFile(f.entry, 'utf8'), '// Known legacy fixture; never executed.\n');
});

test('a completed receipt never removes a later configuration with the same name', async t => {
  const f = await fixture(t), p = await f.preview(); await f.apply(p);
  await writeFile(f.configPath, f.before);
  const replay = await f.apply(p);
  assert.equal(replay.reused, true); assert.equal(replay.currentConfigurationChecked, false);
  assert.equal(replay.historicalReceipt, true); assert.match(replay.message, /历史结果/);
  assert.equal(await readFile(f.configPath, 'utf8'), f.before);
  assert.deepEqual(f.calls.removes, ['mh-bridge']);
});

test('keeps project overrides and effective-only targets outside the explicit user scope', async t => {
  const f = await fixture(t);
  f.effective.transport.args = [f.entry, 'mcp', '--workspace', join(f.root, 'another-workspace')];
  assert.equal((await f.preview()).reason.code, 'CODEX_SCOPE_UNSUPPORTED');
  await writeFile(f.configPath, f.rest);
  assert.equal((await f.preview()).reason.code, 'CODEX_TARGET_MISSING');
  assert.deepEqual(f.calls.removes, []);
});

test('keeps unrecognized wrappers, environments and foreign packages', async t => {
  const f = await fixture(t);
  await writeFile(f.configPath, f.before.replace('command = ' + JSON.stringify(f.effective.transport.command), 'command = "/bin/sh"'));
  assert.equal((await f.preview()).reason.code, 'LEGACY_MCP_UNRECOGNIZED');
  await writeFile(f.configPath, f.before.replace('[mcp_servers."mh-bridge".env]', 'env_vars = ["CUSTOM_TOKEN"]\n[mcp_servers."mh-bridge".env]'));
  assert.equal((await f.preview()).canApply, false);
  await writeFile(f.configPath, f.before);
  await writeFile(join(f.packageRoot, 'package.json'), JSON.stringify({ name: '@someone/resolve-bridge', version: '1.0.0', bin: { 'mh-bridge': 'dist/cli.js' } }));
  assert.equal((await f.preview()).reason.code, 'LEGACY_MCP_UNRECOGNIZED');
  assert.deepEqual(f.calls.removes, []);
});

test('unknown clients are preserved without reading Codex configuration', async t => {
  const f = await fixture(t);
  const value = await retireLegacyMcp({ client: 'unknown-client', serverName: 'mh-bridge', legacyWorkspace: f.old.root }, f.deps);
  assert.equal(value.supported, false); assert.equal(value.preserved, true);
  assert.equal(f.calls.contexts, 0); assert.equal(f.calls.gets, 0); assert.deepEqual(f.calls.removes, []);
  assert.equal(await readFile(f.configPath, 'utf8'), f.before);
});

test('apply rechecks configuration, package bytes and the exact preview fingerprint before remove', async t => {
  const f = await fixture(t), p = await f.preview();
  await assert.rejects(f.apply({ ...p, expectedPreviewFingerprint: digest('another-preview') }), { code: 'RECOVERY_CONFLICT' });
  await writeFile(f.configPath, f.before + '\n# changed since preview\n');
  await assert.rejects(f.apply(p), { code: 'VERSION_CONFLICT' });
  await writeFile(f.configPath, f.before);
  await writeFile(f.entry, '// Changed after preview.\n');
  await assert.rejects(f.apply(p), { code: 'VERSION_CONFLICT' });
  assert.deepEqual(f.calls.removes, []);
});

test('old active and unknown jobs block retirement before Codex removal', async t => {
  const f = await fixture(t), p = await f.preview();
  const old = JSON.parse(await readFile(f.old.path('catalog.json'), 'utf8'));
  old.jobs['old-active'] = { phase: 'queued' };
  await writeFile(f.old.path('catalog.json'), JSON.stringify(old));
  await assert.rejects(f.apply(p), { code: 'TASK_BUSY' });
  old.jobs['old-active'].phase = 'outcome-unknown';
  await writeFile(f.old.path('catalog.json'), JSON.stringify(old));
  assert.equal((await f.preview()).reason.code, 'APPLY_OUTCOME_UNKNOWN');
  assert.deepEqual(f.calls.removes, []); assert.equal(await readFile(f.configPath, 'utf8'), f.before);
});

test('lost remove acknowledgement is recovered by exact readback and never retried', async t => {
  const f = await fixture(t), p = await f.preview();
  f.onRemove(async () => { await writeFile(f.configPath, f.rest); throw new Error(childSecret); });
  const value = await f.apply(p);
  assert.equal(value.status, 'removed');
  assert.equal(JSON.stringify(value).includes(childSecret), false);
  assert.equal((await readFile(f.store.path(p.backupLocator), 'utf8')).includes(childSecret), false);
  assert.equal((await f.apply(p)).reused, true);
  assert.deepEqual(f.calls.removes, ['mh-bridge']);
});

test('failed remove preserves the original config and same receipt cannot issue a second remove', async t => {
  const f = await fixture(t), p = await f.preview();
  f.onRemove(async () => { throw new Error(childSecret); });
  const value = await f.apply(p);
  assert.equal(value.status, 'retained'); assert.equal(value.removed, false);
  assert.equal(JSON.stringify(value).includes(childSecret), false);
  f.onRemove(async () => writeFile(f.configPath, f.rest));
  assert.equal((await f.apply(p)).historicalReceipt, true);
  assert.deepEqual(f.calls.removes, ['mh-bridge']);
  assert.equal(await readFile(f.configPath, 'utf8'), f.before);
});

test('other-setting changes remain unknown; later recovery observes without another write', async t => {
  const f = await fixture(t), p = await f.preview();
  f.onRemove(async () => writeFile(f.configPath, f.rest.replace('model = "fixture"', 'model = "changed"')));
  const first = await f.apply(p);
  assert.equal(first.status, 'outcome-unknown');
  assert.equal(first.otherConfigurationVerified, false);
  assert.deepEqual(f.calls.removes, ['mh-bridge']);
  await writeFile(f.configPath, f.rest);
  const recovered = await f.apply(p);
  assert.equal(recovered.status, 'removed'); assert.equal(recovered.reused, true);
  assert.equal(recovered.currentConfigurationChecked, true);
  assert.deepEqual(f.calls.removes, ['mh-bridge']);
});

test('parser fingerprints large integers without losing type and sanitizes unsupported input', () => {
  const large = readCodexTarget(Buffer.from('large = 9223372036854775807\n'), 'mh-bridge');
  assert.match(large.remainderFingerprint, /^sha256:/);
  assert.notEqual(readCodexTarget(Buffer.from('number = 1\n'), 'mh-bridge').remainderFingerprint,
    readCodexTarget(Buffer.from('number = 1.0\n'), 'mh-bridge').remainderFingerprint);
  for (const text of ['token = "FAKE_CONFIG_SECRET\n', '__proto__.token = "FAKE_CONFIG_SECRET"\n',
    'date = 1979-05-27T07:32:00.123456789Z\n', 'number = nan\n']) {
    assert.throws(() => readCodexTarget(Buffer.from(text), 'mh-bridge'), error => {
      assert.ok(['CODEX_CONFIG_INVALID', 'CODEX_CONFIG_UNSUPPORTED'].includes(error.code));
      assert.equal(String(error).includes('FAKE_CONFIG_SECRET'), false);
      return true;
    });
  }
});

test('raw Codex configuration-query failures never appear in preview diagnostics', async t => {
  const f = await fixture(t);
  f.onGet(async () => { throw new Error(childSecret); });
  const value = await f.preview();
  assert.equal(value.canApply, false);
  assert.equal(JSON.stringify(value).includes(childSecret), false);
  assert.equal(JSON.stringify(value).includes(unrelatedSecret), false);
  assert.deepEqual(f.calls.removes, []);
});
