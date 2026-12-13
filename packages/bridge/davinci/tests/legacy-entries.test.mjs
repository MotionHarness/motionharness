import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, lstat, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { adoptFixture, bridgeMetadata, catalogBytes, fixture, runnerRequest, scope, tempDir, withEnv } from './helpers.mjs';
import { Bridge } from '../dist/core/bridge.js';
import { Store } from '../dist/core/store.js';
import { digest } from '../dist/core/hash.js';
import { BridgeError } from '../dist/core/errors.js';
import { execute } from '../dist/runner.js';
import { installNative, uninstallNative } from '../dist/native-install.js';
import { finishNativeInstall } from '../dist/native-transaction.js';
import { legacyEntryRegistration, resolveLegacyEntry } from '../dist/legacy-entry.js';
import { recognizeLegacyLauncher, retireLegacyEntries } from '../dist/legacy-entries.js';
import { readCodexTarget, retireLegacyMcp } from '../dist/legacy-mcp.js';

const mac = { skip: process.platform !== 'darwin' };
const text = path => readFile(path, 'utf8');
const lua = value => '"' + value.replace(/[\\"\x00-\x1f\x7f]/g, c => c === '\\' ? '\\\\' : c === '"' ? '\\"' : '\\' + c.charCodeAt(0).toString().padStart(3, '0')) + '"';
function oldLua(template, workspace, version = 1) {
  const values = { NODE: '/fixture/node', CLI: `/fixture/legacy v${version}/bin/cli.js`, WORKSPACE: workspace, MH: '/fixture/mh', NODE_DIR: '/fixture' };
  return template.replace(/@@(NODE|CLI|WORKSPACE|MH|NODE_DIR)@@/g, (_token, key) => lua(values[key]));
}
async function tree(root) {
  const result = {};
  async function visit(path, relative = '') {
    const info = await lstat(path); result[relative] = { kind: info.isDirectory() ? 'directory' : 'file', mode: info.mode & 0o777 };
    if (info.isDirectory()) for (const name of (await readdir(path)).sort()) await visit(join(path, name), relative ? relative + '/' + name : name);
    else result[relative].bytes = (await readFile(path)).toString('base64');
  }
  await visit(root); return result;
}

async function entrySetup(t) {
  const f = await fixture(t), { artifact } = await adoptFixture(f);
  await f.bridge.store.mutate(c => { Object.assign(c.bindings[f.binding.id], { artifactId: artifact.id, state: 'manual-pinned' }); });
  const destination = join(f.root, 'migrated'), migration = runnerRequest(f, 'migrate', { legacyWorkspace: f.bridge.store.root, apply: true }, destination);
  const migrated = await execute(migration), copy = new Bridge(destination, f.mh, f.host, f.media);
  const selected = { scope, timelineId: 'legacy-timeline', selectedCount: 1, fingerprint: 'legacy-selection',
    item: { id: 'legacy-item', name: 'Old title', mediaPoolItemId: f.binding.resolve.mediaPoolItemId, bridgeMetadata: bridgeMetadata(f.binding, artifact.id) } };
  let reads = 0; f.host.selection = async () => { reads++; return structuredClone(selected); };
  f.host.media = f.host.timeline = async () => { throw new Error('Legacy entry must not perform a full scan'); };
  f.mh.inspect = f.mh.projectPath = f.mh.openStudio = async () => { throw new Error('Resolution must not open the source'); };
  const request = { action: 'edit', workspaceKey: digest(f.bridge.store.root), sourceId: f.source.id, bindingId: f.binding.id };
  return { ...f, artifact, destination, migration, migrated, copy, selected, request, reads: () => reads };
}

test('legacy workspace identity hashes the JSON string and preserves a proven lexical alias', async t => {
  const f = await fixture(t), alias = join(f.root, 'workspace-alias'); await symlink(f.bridge.store.root, alias, 'dir');
  const result = await execute(runnerRequest(f, 'migrate', { legacyWorkspace: alias, apply: true }, join(f.root, 'copy')));
  const oldKey = path => 'sha256:' + createHash('sha256').update(JSON.stringify(path)).digest('hex');
  assert.deepEqual(new Set(result.legacyEntry.workspaceKeys), new Set([oldKey(alias), oldKey(f.bridge.store.root)]));
  assert.equal(result.legacyEntry.legacyRoot, f.bridge.store.root); assert.notEqual(oldKey(alias), 'sha256:' + createHash('sha256').update(alias).digest('hex'));
  assert.deepEqual(legacyEntryRegistration(f.bridge.store.root, alias), result.legacyEntry);
});
test('legacy entry resolves one native target without opening source or changing catalogs', async t => {
  const f = await entrySetup(t), before = await catalogBytes(f.copy), original = await catalogBytes(f.bridge);
  const resolved = await resolveLegacyEntry(f.copy, f.request); assert.equal(resolved.action, 'edit'); assert.equal(resolved.request.bindingId, f.binding.id);
  assert.deepEqual(resolved.request.selection, { scope, timelineId: 'legacy-timeline', itemId: 'legacy-item', mediaPoolItemId: f.binding.resolve.mediaPoolItemId, bindingId: f.binding.id, sourceId: f.source.id, artifactId: f.artifact.id });
  await rm(f.project, { recursive: true }); const more = await resolveLegacyEntry(f.copy, { ...f.request, action: 'more' });
  assert.equal(more.action, 'manage'); assert.deepEqual(Object.keys(more.request), ['selection']);
  assert.deepEqual(await catalogBytes(f.copy), before); assert.deepEqual(await catalogBytes(f.bridge), original); assert.equal(f.reads(), 2);
});
test('unknown workspace and copied native identity never redirect an old button', async t => {
  const f = await entrySetup(t); await assert.rejects(resolveLegacyEntry(f.copy, { ...f.request, workspaceKey: 'sha256:' + '0'.repeat(64) }), { code: 'LEGACY_ENTRY_UNREGISTERED' });
  await assert.rejects(resolveLegacyEntry(f.copy, { ...f.request, sourceId: 'another-source' }), { code: 'VERSION_CONFLICT' }); assert.equal(f.reads(), 0);
  const original = structuredClone(f.selected);
  for (const change of [v => { v.scope = { ...scope, projectId: 'another-project' }; }, v => { v.item.mediaPoolItemId = 'copied-media'; }, v => { v.selectedCount = 2; }, v => { v.item.bridgeMetadata = bridgeMetadata(f.binding, 'stale-artifact'); }]) {
    Object.assign(f.selected, structuredClone(original)); change(f.selected); await assert.rejects(resolveLegacyEntry(f.copy, f.request), { code: 'SELECTION_UNAVAILABLE' });
  }
});
test('legacy resolution checks backup integrity and concurrent native-read changes', async t => {
  const f = await entrySetup(t); f.host.selection = async () => { await f.copy.store.mutate(c => { c.sources[f.source.id].name = 'concurrent edit'; }); return structuredClone(f.selected); };
  await assert.rejects(resolveLegacyEntry(f.copy, f.request), { code: 'VERSION_CONFLICT' }); f.host.selection = async () => { throw new Error('Damaged backup must fail before host access'); };
  const backup = JSON.parse(await text(f.migrated.backup)); backup.revision++; await writeFile(f.migrated.backup, JSON.stringify(backup));
  await assert.rejects(resolveLegacyEntry(f.copy, f.request), { code: 'MIGRATION_BACKUP_CONFLICT' });
});
test('older migration receipts are changed only by explicit registration', async t => {
  const f = await entrySetup(t), key = Object.keys((await f.copy.store.read()).idempotency).find(value => value.startsWith('legacy-migration:'));
  await f.copy.store.mutate(c => { delete c.idempotency[key].result.legacyEntry; }); const before = await catalogBytes(f.copy);
  assert.equal((await execute(f.migration)).reused, true); assert.deepEqual(await catalogBytes(f.copy), before);
  await assert.rejects(resolveLegacyEntry(f.copy, f.request), { code: 'LEGACY_ENTRY_UNREGISTERED' });
  const original = await f.copy.store.read(), registered = await execute({ ...f.migration, input: { ...f.migration.input, registerLegacyEntry: true } });
  assert.equal(registered.reused, true); assert(registered.legacyEntry.workspaceKeys.includes(f.request.workspaceKey));
  const after = await f.copy.store.read(); for (const field of ['sources', 'bindings', 'artifacts', 'jobs']) assert.deepEqual(after[field], original[field]);
  const stable = await catalogBytes(f.copy); await execute({ ...f.migration, input: { ...f.migration.input, registerLegacyEntry: true } });
  assert.deepEqual(await catalogBytes(f.copy), stable); assert.equal((await resolveLegacyEntry(f.copy, f.request)).resolved, true);
});
test('legacy click pins the exact instance before asynchronous routing', async t => {
  const f = await entrySetup(t), clicked = { projectId: scope.projectId, timelineId: 'legacy-timeline', itemId: 'legacy-item' };
  assert.equal((await resolveLegacyEntry(f.copy, { ...f.request, clicked })).resolved, true);
  const before = await catalogBytes(f.copy);
  for (const key of ['projectId', 'timelineId', 'itemId']) await assert.rejects(resolveLegacyEntry(f.copy, { ...f.request, clicked: { ...clicked, [key]: 'another' } }), { code: 'VERSION_CONFLICT' });
  assert.deepEqual(await catalogBytes(f.copy), before);
});

async function entriesSetup(t) {
  const f = await fixture(t), destination = join(f.root, 'migrated');
  await execute(runnerRequest(f, 'migrate', { legacyWorkspace: f.bridge.store.root, apply: true }, destination));
  const copy = new Bridge(destination, f.mh, f.host, f.media);
  for (const key of ['capabilities', 'selection', 'call', 'media', 'timeline']) f.host[key] = async () => { throw new Error('Entry retirement must not call Resolve'); };
  const root = join(f.root, 'native'), componentRoot = join(root, 'component'), resources = join(componentRoot, 'resources'); await mkdir(resources, { recursive: true });
  for (const name of ['menu-entry.py', 'legacy-forwarder.lua', 'legacy-inspector-v1.lua']) await writeFile(join(resources, name), await readFile(new URL('../resources/' + name, import.meta.url)));
  await writeFile(join(resources, 'HotionHarnessStatus'), 'fixture helper v1');
  withEnv(t, { MH_DAVINCI_SCRIPTS_DIR: join(root, 'menus'), MH_DAVINCI_OFX_DIR: join(root, 'ofx'), MH_DAVINCI_NATIVE_CONFIG: join(root, 'entry.json') });
  const options = { cliPath: '/fixture/mh', componentRoot, configRoot: join(root, 'config'), workspace: destination };
  await installNative(options);
  const template = await text(join(resources, 'legacy-inspector-v1.lua')), launcher = join(root, 'shared/MHBridgeInspector.lua'), original = oldLua(template, f.bridge.store.root);
  await mkdir(dirname(launcher), { recursive: true }); await writeFile(launcher, original); await chmod(launcher, 0o644);
  const api = { bridge: copy, cliPath: options.cliPath, componentRoot, configRoot: options.configRoot };
  const request = { legacyWorkspace: f.bridge.store.root, launcherPath: launcher };
  return { ...f, copy, destination, nativeRoot: root, resources, options, api, request, template, launcher, original, manifest: join(options.configRoot, 'native-install.json'), helper: join(options.configRoot, 'bin/HotionHarnessStatus') };
}
async function applyEntries(f, preview) {
  preview ??= await retireLegacyEntries(f.api, f.request);
  return retireLegacyEntries(f.api, { ...f.request, apply: true, expectedFingerprint: preview.fingerprint });
}

test('entry retirement preview is completely read-only and an ordinary install never takes the old launcher', mac, async t => {
  const f = await entriesSetup(t), before = await tree(f.root);
  const p = await retireLegacyEntries(f.api, f.request);
  assert.equal(p.applied, false); assert.equal(p.canApply, true); assert.equal(p.alreadyForwarded, false);
  assert.deepEqual(await tree(f.root), before); assert.equal(await text(f.launcher), f.original);
  await installNative({ ...f.options, workspace: join(f.root, 'another-default') });
  assert.equal(await text(f.launcher), f.original); assert.equal(JSON.parse(await text(f.manifest)).legacyForwarder, undefined);
  await assert.rejects(readFile(p.backup), { code: 'ENOENT' });
});
test('legacy forwarding uses the installed app helper after upgrading from a bare helper', mac, async t => {
  const f = await entriesSetup(t), application = join(f.resources, 'MotionHarnessBridge.app');
  const executable = join(application, 'Contents/MacOS/MotionHarnessBridge');
  await mkdir(dirname(executable), { recursive: true }); await writeFile(executable, 'fixture app helper'); await chmod(executable, 0o755);
  await writeFile(join(application, 'Contents/Info.plist'), '<plist><dict/></plist>'); await rm(join(f.resources, 'HotionHarnessStatus'));
  await installNative(f.options); await assert.rejects(readFile(f.helper), { code: 'ENOENT' });
  const helper = join(f.options.configRoot, 'bin/MotionHarnessBridge.app/Contents/MacOS/MotionHarnessBridge');
  assert.equal(JSON.parse(await text(f.manifest)).statusExecutable, helper);
  assert.equal((await applyEntries(f)).applied, true); assert((await text(f.launcher)).includes(lua(helper)));
  await uninstallNative(f.options); assert.equal(await text(f.launcher), f.original);
});
test('only the exact legacy generator is recognized, including its literal escaping', mac, async t => {
  const f = await entriesSetup(t), strange = '/旧目录/"quote"/slash\\name/control\n';
  assert.equal(recognizeLegacyLauncher(f.template, Buffer.from(oldLua(f.template, strange))).WORKSPACE, strange);
  for (const customized of [f.original + '-- user change\n', f.original.replace('os.execute(command', 'print(command')]) {
    await writeFile(f.launcher, customized); const before = await tree(f.root);
    await assert.rejects(retireLegacyEntries(f.api, f.request), { code: 'INSTALL_CONFLICT' }); assert.deepEqual(await tree(f.root), before);
  }
});
test('explicit apply preserves both catalogs, records ownership and replays a lost acknowledgement without writes', mac, async t => {
  const f = await entriesSetup(t), oldCatalog = await catalogBytes(f.bridge), newCatalog = await catalogBytes(f.copy);
  const preview = await retireLegacyEntries(f.api, f.request);
  await assert.rejects(retireLegacyEntries(f.api, { ...f.request, apply: true }), { code: 'VERSION_CONFLICT' });
  const result = await applyEntries(f, preview), manifest = JSON.parse(await text(f.manifest));
  assert.equal(result.applied, true); assert.equal(result.reused, false); assert.equal(result.mcpRetired, false);
  assert.equal(await text(result.backup), f.original); assert.equal((await lstat(result.backup)).mode & 0o777, 0o600);
  assert.equal(manifest.legacyForwarder.workspace, f.destination); assert.equal(manifest.legacyForwarder.planFingerprint, preview.fingerprint);
  assert.equal(manifest.files.filter(file => file.path === f.launcher).length, 1); assert(!manifest.files.some(file => file.path === result.backup));
  assert.match(await text(f.launcher), /^local helper, config, workspace = /);
  assert.deepEqual(await catalogBytes(f.bridge), oldCatalog); assert.deepEqual(await catalogBytes(f.copy), newCatalog);
  const before = await tree(f.root); assert.equal((await applyEntries(f, preview)).reused, true); assert.deepEqual(await tree(f.root), before);
});
test('repair preserves the registered workspace, recreates a missing owned forwarder and refuses a helper-less downgrade', mac, async t => {
  const f = await entriesSetup(t), preview = await retireLegacyEntries(f.api, f.request); await applyEntries(f, preview);
  const originalForwarder = await text(f.launcher), other = join(f.root, 'new-default');
  await writeFile(join(f.resources, 'HotionHarnessStatus'), 'fixture helper v2'); await rm(f.launcher);
  await installNative({ ...f.options, workspace: other });
  assert.equal(await text(f.launcher), originalForwarder); assert.equal(await text(f.helper), 'fixture helper v2');
  const manifest = JSON.parse(await text(f.manifest)); assert.equal(manifest.legacyForwarder.workspace, f.destination);
  assert.equal(JSON.parse(await text(manifest.nativeConfig)).workspace, other); assert.equal((await applyEntries(f, preview)).reused, true);
  await rm(join(f.resources, 'HotionHarnessStatus')); const before = await tree(f.root);
  await assert.rejects(installNative({ ...f.options, workspace: other }), { code: 'INSTALL_CONFLICT' }); assert.deepEqual(await tree(f.root), before);
});
test('uninstall restores exact original bytes and mode, retaining the private backup', mac, async t => {
  const f = await entriesSetup(t), applied = await applyEntries(f), result = await uninstallNative(f.options);
  assert.equal(result.legacyForwarder.restored, true); assert.equal(await text(f.launcher), f.original);
  assert.equal((await lstat(f.launcher)).mode & 0o777, 0o644); assert.equal(await text(applied.backup), f.original);
  assert.equal((await lstat(applied.backup)).mode & 0o777, 0o600);
  const manifest = JSON.parse(await text(f.manifest)); assert.equal(manifest.legacyForwarder, undefined); assert(!manifest.files.some(file => file.path === f.launcher));
  await assert.rejects(readFile(f.helper), { code: 'ENOENT' });
});
test('retiring a later original at the same path preserves both historical backups', mac, async t => {
  const f = await entriesSetup(t), first = await applyEntries(f); await uninstallNative(f.options);
  const later = oldLua(f.template, f.bridge.store.root, 2); await writeFile(f.launcher, later); await chmod(f.launcher, 0o640);
  await installNative(f.options); assert.equal(await text(f.launcher), later);
  const second = await applyEntries(f); assert.notEqual(second.backup, first.backup);
  assert.equal(await text(first.backup), f.original); assert.equal(await text(second.backup), later);
  await uninstallNative(f.options); assert.equal(await text(f.launcher), later); assert.equal((await lstat(f.launcher)).mode & 0o777, 0o640);
});
test('user edits to the forwarder, its permissions or backup block repair and uninstall before removing the helper', mac, async t => {
  for (const kind of ['contents', 'mode', 'backup']) await t.test(kind, async st => {
    const f = await entriesSetup(st), applied = await applyEntries(f);
    if (kind === 'contents') await writeFile(f.launcher, (await text(f.launcher)) + '-- user customization\n');
    if (kind === 'mode') await chmod(f.launcher, 0o600);
    if (kind === 'backup') await writeFile(applied.backup, 'user modified backup');
    const before = await tree(f.root);
    await assert.rejects(installNative(f.options), { code: 'INSTALL_CONFLICT' }); assert.deepEqual(await tree(f.root), before);
    await assert.rejects(uninstallNative(f.options), { code: 'INSTALL_CONFLICT' }); assert.deepEqual(await tree(f.root), before);
    assert.equal(await text(f.helper), 'fixture helper v1');
  });
});
test('old operation locks, active jobs and unknown jobs prevent entry takeover without interruption or writes', mac, async t => {
  await t.test('held operation lock', async st => {
    const f = await entriesSetup(st);
    await f.bridge.store.withLock('operations', async () => {
      const before = await tree(f.root), preview = await retireLegacyEntries(f.api, f.request);
      assert.equal(preview.canApply, false); assert(preview.blockers.some(value => value.code === 'TASK_BUSY' && value.locks.includes('operations')));
      await assert.rejects(applyEntries(f, preview), { code: 'TASK_BUSY' }); assert.deepEqual(await tree(f.root), before);
    });
  });
  for (const phase of ['queued', 'outcome-unknown']) await t.test(phase, async st => {
    const f = await entriesSetup(st); await f.bridge.store.mutate(c => { c.jobs['legacy-pending'] = { id: 'legacy-pending', phase }; });
    const before = await tree(f.root), preview = await retireLegacyEntries(f.api, f.request), code = phase === 'queued' ? 'TASK_BUSY' : 'APPLY_OUTCOME_UNKNOWN';
    assert.equal(preview.canApply, false); assert(preview.blockers.some(value => value.code === code));
    await assert.rejects(applyEntries(f, preview), { code }); assert.deepEqual(await tree(f.root), before);
  });
});
test('source or target catalog drift after preview rejects the stale takeover', mac, async t => {
  for (const side of ['old', 'target']) await t.test(side, async st => {
    const f = await entriesSetup(st), preview = await retireLegacyEntries(f.api, f.request), store = side === 'old' ? f.bridge.store : f.copy.store;
    await store.mutate(c => { c.sources[f.source.id].name = 'changed after preview'; });
    const before = await tree(f.root); await assert.rejects(applyEntries(f, preview), { code: 'VERSION_CONFLICT' });
    assert.deepEqual(await tree(f.root), before); assert.equal(await text(f.launcher), f.original);
  });
});
test('an interrupted component activation rolls the registered forwarder and config back together', mac, async t => {
  const f = await entriesSetup(t); await applyEntries(f);
  await writeFile(join(f.resources, 'HotionHarnessStatus'), 'fixture helper v2'); const before = await tree(f.root);
  const previousConfig = process.env.MH_DAVINCI_NATIVE_CONFIG;
  process.env.MH_DAVINCI_NATIVE_CONFIG = join(f.nativeRoot, 'replacement-entry.json');
  try {
    await installNative({ ...f.options, workspace: join(f.root, 'another-default'), activationToken: randomUUID() });
    assert.match(await text(f.launcher), /replacement-entry\.json/);
    await finishNativeInstall(f.options.configRoot, false);
  } finally { process.env.MH_DAVINCI_NATIVE_CONFIG = previousConfig; }
  assert.deepEqual(await tree(f.root), before); assert.equal(await text(f.helper), 'fixture helper v1');
});

const unrelatedSecret = 'UNRELATED_FAKE_CREDENTIAL_MUST_NOT_BE_COPIED';
const childSecret = 'FAKE_CHILD_STDERR_MUST_NOT_LEAK';
const publicMh = '/known-public-cli/mh';
async function mcpFixture(t) {
  const root = await tempDir(t, 'legacy-mcp-');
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
  const before = rest + section; await writeFile(configPath, before);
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
  const inspect = async dir => {
    const current = JSON.parse(await text(join(dir, 'catalog.json'))), jobs = Object.values(current.jobs);
    if (jobs.some(job => job.phase === 'outcome-unknown')) throw new BridgeError('APPLY_OUTCOME_UNKNOWN', 'fixture unknown');
    if (jobs.some(job => !['completed', 'failed', 'cancelled'].includes(job.phase))) throw new BridgeError('TASK_BUSY', 'fixture active');
    return digest(current);
  };
  const gate = { inspect, async withIdle(dir, expected, action) {
    if (await inspect(dir) !== expected) throw new BridgeError('VERSION_CONFLICT', 'fixture old snapshot changed');
    return action();
  } };
  const deps = { store, gate, adapter };
  const preview = () => retireLegacyMcp({ serverName: 'mh-bridge', legacyWorkspace: old.root }, deps);
  const apply = value => retireLegacyMcp({ apply: true, previewId: value.previewId, expectedPreviewFingerprint: value.expectedPreviewFingerprint }, deps);
  return { root, store, old, packageRoot, entry, configPath, before, rest, effective, calls, deps, preview, apply,
    onRemove(value) { onRemove = value; }, onGet(value) { onGet = value; } };
}

test('previews one global legacy target, privately backs up only that section, and removes it with readback', async t => {
  const f = await mcpFixture(t), oldBefore = await catalogBytes(f.old), p = await f.preview();
  assert.equal(p.canApply, true); assert.equal(p.scope, 'user'); assert.deepEqual(p.target.environmentKeys, ['MH_BRIDGE_MH']);
  assert.equal(JSON.stringify(p).includes(publicMh), false); assert.equal(JSON.stringify(p).includes(unrelatedSecret), false);
  assert.equal(await text(f.configPath), f.before); assert.deepEqual(f.calls.removes, []);
  const privateReceipt = await text(f.store.path(p.backupLocator));
  assert.equal(privateReceipt.includes(unrelatedSecret), false); assert.equal(privateReceipt.includes(publicMh), true);
  if (process.platform !== 'win32') assert.equal((await stat(f.store.path(p.backupLocator))).mode & 0o777, 0o600);
  const result = await f.apply(p);
  assert.equal(result.removed, true); assert.equal(result.currentConfigurationChecked, true); assert.equal(result.reconnectRequired, true);
  assert.deepEqual(f.calls.removes, ['mh-bridge']); assert.equal(await text(f.configPath), f.rest);
  assert.deepEqual(await catalogBytes(f.old), oldBefore); assert.equal(await text(f.entry), '// Known legacy fixture; never executed.\n');
});
test('a completed receipt never removes a later configuration with the same name', async t => {
  const f = await mcpFixture(t), p = await f.preview(); await f.apply(p); await writeFile(f.configPath, f.before);
  const replay = await f.apply(p);
  assert.equal(replay.reused, true); assert.equal(replay.currentConfigurationChecked, false);
  assert.equal(replay.historicalReceipt, true); assert.match(replay.message, /历史结果/);
  assert.equal(await text(f.configPath), f.before); assert.deepEqual(f.calls.removes, ['mh-bridge']);
});
test('keeps project overrides and effective-only targets outside the explicit user scope', async t => {
  const f = await mcpFixture(t); f.effective.transport.args = [f.entry, 'mcp', '--workspace', join(f.root, 'another-workspace')];
  assert.equal((await f.preview()).reason.code, 'CODEX_SCOPE_UNSUPPORTED');
  await writeFile(f.configPath, f.rest); assert.equal((await f.preview()).reason.code, 'CODEX_TARGET_MISSING'); assert.deepEqual(f.calls.removes, []);
});
test('keeps unrecognized wrappers, environments and foreign packages', async t => {
  const f = await mcpFixture(t);
  await writeFile(f.configPath, f.before.replace('command = ' + JSON.stringify(f.effective.transport.command), 'command = "/bin/sh"'));
  assert.equal((await f.preview()).reason.code, 'LEGACY_MCP_UNRECOGNIZED');
  await writeFile(f.configPath, f.before.replace('[mcp_servers."mh-bridge".env]', 'env_vars = ["CUSTOM_TOKEN"]\n[mcp_servers."mh-bridge".env]'));
  assert.equal((await f.preview()).canApply, false); await writeFile(f.configPath, f.before);
  await writeFile(join(f.packageRoot, 'package.json'), JSON.stringify({ name: '@someone/resolve-bridge', version: '1.0.0', bin: { 'mh-bridge': 'dist/cli.js' } }));
  assert.equal((await f.preview()).reason.code, 'LEGACY_MCP_UNRECOGNIZED'); assert.deepEqual(f.calls.removes, []);
});
test('unknown clients are preserved without reading Codex configuration', async t => {
  const f = await mcpFixture(t);
  const value = await retireLegacyMcp({ client: 'unknown-client', serverName: 'mh-bridge', legacyWorkspace: f.old.root }, f.deps);
  assert.equal(value.supported, false); assert.equal(value.preserved, true);
  assert.equal(f.calls.contexts, 0); assert.equal(f.calls.gets, 0); assert.deepEqual(f.calls.removes, []); assert.equal(await text(f.configPath), f.before);
});
test('apply rechecks configuration, package bytes and the exact preview fingerprint before remove', async t => {
  const f = await mcpFixture(t), p = await f.preview();
  await assert.rejects(f.apply({ ...p, expectedPreviewFingerprint: digest('another-preview') }), { code: 'RECOVERY_CONFLICT' });
  await writeFile(f.configPath, f.before + '\n# changed since preview\n'); await assert.rejects(f.apply(p), { code: 'VERSION_CONFLICT' });
  await writeFile(f.configPath, f.before); await writeFile(f.entry, '// Changed after preview.\n');
  await assert.rejects(f.apply(p), { code: 'VERSION_CONFLICT' }); assert.deepEqual(f.calls.removes, []);
});
test('old active and unknown jobs block retirement before Codex removal', async t => {
  const f = await mcpFixture(t), p = await f.preview(), old = JSON.parse(await text(f.old.path('catalog.json')));
  old.jobs['old-active'] = { phase: 'queued' }; await writeFile(f.old.path('catalog.json'), JSON.stringify(old));
  await assert.rejects(f.apply(p), { code: 'TASK_BUSY' });
  old.jobs['old-active'].phase = 'outcome-unknown'; await writeFile(f.old.path('catalog.json'), JSON.stringify(old));
  assert.equal((await f.preview()).reason.code, 'APPLY_OUTCOME_UNKNOWN'); assert.deepEqual(f.calls.removes, []); assert.equal(await text(f.configPath), f.before);
});
test('lost remove acknowledgement is recovered by exact readback and never retried', async t => {
  const f = await mcpFixture(t), p = await f.preview();
  f.onRemove(async () => { await writeFile(f.configPath, f.rest); throw new Error(childSecret); });
  const value = await f.apply(p);
  assert.equal(value.status, 'removed'); assert.equal(JSON.stringify(value).includes(childSecret), false);
  assert.equal((await text(f.store.path(p.backupLocator))).includes(childSecret), false);
  assert.equal((await f.apply(p)).reused, true); assert.deepEqual(f.calls.removes, ['mh-bridge']);
});
test('failed remove preserves the original config and same receipt cannot issue a second remove', async t => {
  const f = await mcpFixture(t), p = await f.preview();
  f.onRemove(async () => { throw new Error(childSecret); });
  const value = await f.apply(p); assert.equal(value.status, 'retained'); assert.equal(value.removed, false);
  assert.equal(JSON.stringify(value).includes(childSecret), false);
  f.onRemove(async () => writeFile(f.configPath, f.rest)); assert.equal((await f.apply(p)).historicalReceipt, true);
  assert.deepEqual(f.calls.removes, ['mh-bridge']); assert.equal(await text(f.configPath), f.before);
});
test('other-setting changes remain unknown; later recovery observes without another write', async t => {
  const f = await mcpFixture(t), p = await f.preview();
  f.onRemove(async () => writeFile(f.configPath, f.rest.replace('model = "fixture"', 'model = "changed"')));
  const first = await f.apply(p); assert.equal(first.status, 'outcome-unknown'); assert.equal(first.otherConfigurationVerified, false); assert.deepEqual(f.calls.removes, ['mh-bridge']);
  await writeFile(f.configPath, f.rest); const recovered = await f.apply(p);
  assert.equal(recovered.status, 'removed'); assert.equal(recovered.reused, true); assert.equal(recovered.currentConfigurationChecked, true); assert.deepEqual(f.calls.removes, ['mh-bridge']);
});
test('parser fingerprints large integers without losing type and sanitizes unsupported input', () => {
  assert.match(readCodexTarget(Buffer.from('large = 9223372036854775807\n'), 'mh-bridge').remainderFingerprint, /^sha256:/);
  assert.notEqual(readCodexTarget(Buffer.from('number = 1\n'), 'mh-bridge').remainderFingerprint, readCodexTarget(Buffer.from('number = 1.0\n'), 'mh-bridge').remainderFingerprint);
  for (const input of ['token = "FAKE_CONFIG_SECRET\n', '__proto__.token = "FAKE_CONFIG_SECRET"\n', 'date = 1979-05-27T07:32:00.123456789Z\n', 'number = nan\n']) {
    assert.throws(() => readCodexTarget(Buffer.from(input), 'mh-bridge'), error => {
      assert.ok(['CODEX_CONFIG_INVALID', 'CODEX_CONFIG_UNSUPPORTED'].includes(error.code));
      assert.equal(String(error).includes('FAKE_CONFIG_SECRET'), false); return true;
    });
  }
});
test('raw Codex configuration-query failures never appear in preview diagnostics', async t => {
  const f = await mcpFixture(t); f.onGet(async () => { throw new Error(childSecret); });
  const value = await f.preview();
  assert.equal(value.canApply, false); assert.equal(JSON.stringify(value).includes(childSecret), false);
  assert.equal(JSON.stringify(value).includes(unrelatedSecret), false); assert.deepEqual(f.calls.removes, []);
});
