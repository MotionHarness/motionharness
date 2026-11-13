import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, realpath, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OfxEntry, ofxSourceSchema } from '../dist/core/ofx-entry.js';
import { Store } from '../dist/core/store.js';
import { fileDigest } from '../dist/core/hash.js';
import { BridgeError } from '../dist/core/errors.js';

async function fixture(t) {
  const temporary = fileURLToPath(new URL('../../../../.tmp/bridge-tests/', import.meta.url));
  await mkdir(temporary, { recursive: true });
  const root = await realpath(await mkdtemp(join(temporary, 'ofx-entry-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new Store(join(root, 'workspace'));
  await store.initialize();
  const project = join(root, 'project');
  await mkdir(project);
  const path = store.artifactPath('artifacts/current.mov');
  await writeFile(path, 'fixture-video');
  const scope = { databaseId: 'database-test', projectId: 'project-test' };
  const binding = { id: 'binding-test', sourceId: 'source-test', resolve: { ...scope, mediaPoolItemId: 'media-test' },
    revision: 3, state: 'ready-preview', artifactId: 'artifact-test', createdAt: '2026-01-01T00:00:00Z' };
  const artifact = { id: binding.artifactId, sourceId: binding.sourceId, relativePath: 'artifacts/current.mov', bytes: 13, sha256: await fileDigest(path) };
  const source = { id: binding.sourceId, name: 'test', locator: store.locate(project), revision: 1, createdAt: binding.createdAt };
  await store.mutate(catalog => {
    catalog.bindings[binding.id] = binding;
    catalog.sources[source.id] = source;
    catalog.artifacts[artifact.id] = artifact;
  });
  const metadata = { 'motionharness.bridge': JSON.stringify({ schemaVersion: 1, bindingId: binding.id, sourceId: source.id, artifactId: artifact.id }) };
  const host = {
    calls: [],
    target: { scope, mediaPoolItemId: binding.resolve.mediaPoolItemId, path, metadata, unique: true, fingerprint: 'media-fingerprint' },
    snapshot: { scope, mediaPoolItemId: binding.resolve.mediaPoolItemId, path, metadata, usageScanComplete: true,
      fingerprint: 'media-fingerprint', uses: [{ id: 'use-a', timelineId: 'timeline-a' }, { id: 'use-b', timelineId: 'timeline-b' }] },
    async call(operation, params) {
      this.calls.push({ operation, params: structuredClone(params) });
      assert.equal(operation, 'ofx_source_target');
      assert.deepEqual(params, { scope, mediaPoolItemId: binding.resolve.mediaPoolItemId, path });
      if (this.onCall) await this.onCall(this.calls.length);
      return structuredClone(this.target);
    },
    async media(actualScope, id) {
      assert.fail('OFX identity must not read timeline uses');
      assert.deepEqual(actualScope, scope);
      assert.equal(id, binding.resolve.mediaPoolItemId);
      if (this.onMedia) await this.onMedia();
      return structuredClone(this.snapshot);
    },
  };
  return { root, store, project, path, scope, binding, artifact, source, host, entry: new OfxEntry(store, host) };
}
const rejects = (f, code) => assert.rejects(f.entry.resolve({ path: f.path }), error => error.code === code);

test('OFX request accepts only an absolute input path, never copied binding identifiers', () => {
  for (const input of [{ path: '' }, { path: 'relative.mov' }, { path: '/tmp/a\0b' }, { path: '/tmp/a', bindingId: 'copied' }, { path: '/tmp/a', selection: {} }]) {
    assert.equal(ofxSourceSchema.safeParse(input).success, false);
  }
  assert.equal(ofxSourceSchema.safeParse({ path: '/tmp/video.mov' }).success, true);
});

test('resolves one fixed binding with multiple timeline uses without reading selection or mutating catalog', async t => {
  const f = await fixture(t), before = await f.store.read();
  const { target, ...resolved } = await f.entry.resolve({ path: f.path });
  assert.deepEqual(resolved, { bindingId: f.binding.id, sourceId: f.source.id,
    artifactId: f.artifact.id, expectedRevision: 3, expectedMediaFingerprint: 'media-fingerprint' });
  assert.equal(f.host.calls.length, 1);
  assert.deepEqual(await f.store.read(), before);
});

test('canonical aliases resolve the same current file', async t => {
  const f = await fixture(t), alias = join(f.root, 'alias.mov');
  await symlink(f.path, alias);
  assert.equal((await f.entry.resolve({ path: alias })).bindingId, f.binding.id);
});

test('rejects a duplicate current binding globally even in a different project', async t => {
  const f = await fixture(t);
  await f.store.mutate(catalog => { catalog.bindings.other = { ...f.binding, id: 'other', resolve: { ...f.binding.resolve, projectId: 'other-project' } }; });
  await rejects(f, 'BINDING_CONFLICT');
  assert.equal(f.host.calls.length, 0);
});

test('an unrelated missing video does not block the target', async t => {
  const f = await fixture(t);
  await f.store.mutate(catalog => {
    catalog.artifacts.missing = { ...f.artifact, id: 'missing', relativePath: 'artifacts/missing.mov' };
    catalog.bindings.other = { ...f.binding, id: 'other', resolve: { ...f.binding.resolve, mediaPoolItemId: 'unrelated-media' }, artifactId: 'missing' };
  });
  assert.equal((await f.entry.resolve({ path: f.path })).bindingId, f.binding.id);
  assert.equal(f.host.calls.length, 1);
});

test('old artifact paths never resolve the binding that now uses a new video', async t => {
  const f = await fixture(t), current = f.store.artifactPath('artifacts/new.mov');
  await writeFile(current, 'fixture-video');
  await f.store.mutate(catalog => {
    catalog.artifacts.new = { ...f.artifact, id: 'new', relativePath: 'artifacts/new.mov' };
    catalog.bindings[f.binding.id].artifactId = 'new';
  });
  const before = await f.store.read();
  await assert.rejects(f.entry.resolve({ path: f.path }), error => error.code === 'OFX_SOURCE_STALE' && error.message.includes('更新到达芬奇'));
  assert.equal(f.host.calls.length, 0);
  assert.deepEqual(await f.store.read(), before);
});

test('unregistered media is not mistaken for a stale recorded version', async t => {
  const f = await fixture(t), path = join(f.root, 'unregistered.mov');
  await writeFile(path, 'fixture-video');
  await assert.rejects(f.entry.resolve({ path }), error => error.code === 'BINDING_CONFLICT');
  assert.equal(f.host.calls.length, 0);
});

for (const [name, mutate, code] of [
  ['another active project', f => { f.host.target.scope = { ...f.scope, projectId: 'wrong-project' }; }, 'VERSION_CONFLICT'],
  ['a different MPI', f => { f.host.target.mediaPoolItemId = 'another-media'; }, 'VERSION_CONFLICT'],
  ['duplicate import of the same video', f => { f.host.target.unique = false; }, 'VERSION_CONFLICT'],
  ['missing native metadata', f => { f.host.target.metadata = {}; }, 'BINDING_CONFLICT'],
  ['malformed native metadata', f => { f.host.target.metadata = { 'motionharness.bridge': '{' }; }, 'BINDING_CONFLICT'],
  ['copied binding metadata from another source', f => { f.host.target.metadata = { 'motionharness.bridge': JSON.stringify({ schemaVersion: 1, bindingId: 'copied', sourceId: 'other', artifactId: f.artifact.id }) }; }, 'BINDING_CONFLICT'],
  ['missing media fingerprint', f => { f.host.target.fingerprint = ''; }, 'VERSION_CONFLICT'],
]) {
  test(`rejects ${name}`, async t => { const f = await fixture(t); mutate(f); await rejects(f, code); });
}

test('native wrong-project error is propagated and never retried with another target', async t => {
  const f = await fixture(t);
  f.host.onCall = () => { throw new BridgeError('VERSION_CONFLICT', 'wrong current project'); };
  await rejects(f, 'VERSION_CONFLICT');
  assert.equal(f.host.calls.length, 1);
});

test('rejects a native path switched to another video', async t => {
  const f = await fixture(t), other = join(f.root, 'other.mov');
  await writeFile(other, 'fixture-video');
  f.host.target.path = other;
  await rejects(f, 'VERSION_CONFLICT');
});

test('opening resolves identity without hashing video contents or requiring the source directory', async t => {
  const f = await fixture(t);
  await writeFile(f.path, 'changed-video-with-another-size');
  await rm(f.project, { recursive: true });
  assert.equal((await f.entry.resolve({ path: f.path })).bindingId, f.binding.id);
  assert.equal(f.host.calls.length, 1);
});

test('missing source registration is explicit', async t => {
  const f = await fixture(t);
  await f.store.mutate(catalog => { delete catalog.sources[f.source.id]; });
  await rejects(f, 'SOURCE_MISSING');
});

test('rejects a concurrent catalog revision change even when native paths still match', async t => {
  const f = await fixture(t);
  f.host.onCall = () => f.store.mutate(catalog => { catalog.bindings[f.binding.id].revision++; });
  await rejects(f, 'VERSION_CONFLICT');
});

test('unrelated catalog changes do not invalidate the selected material', async t => {
  const f = await fixture(t);
  f.host.onCall = () => f.store.mutate(catalog => { catalog.sources[f.source.id].name = 'Renamed project'; });
  assert.equal((await f.entry.resolve({ path: f.path })).bindingId, f.binding.id);
});

test('a missing playback file does not prevent resolving a registered identity', async t => {
  const f = await fixture(t);
  await rm(f.path);
  assert.equal((await f.entry.resolve({ path: f.path })).bindingId, f.binding.id);
});
