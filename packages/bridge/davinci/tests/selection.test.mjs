import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, scope } from './helpers.mjs';
import { selectedSource } from '../dist/core/selection.js';
import { rm } from 'node:fs/promises';

function selection(f, changes = {}) {
  return { scope, timelineId: 'timeline-fixture', selectedCount: 1, fingerprint: 'selected-one',
    item: { id: 'selected-item', name: 'same-name', mediaPoolItemId: f.binding.resolve.mediaPoolItemId,
      bridgeMetadata: JSON.stringify({ schemaVersion: 1, bindingId: f.binding.id, sourceId: f.source.id }) }, ...changes };
}

test('selection resolves a source by stable native ownership instead of displayed clip name', async t => {
  const f = await fixture(t), snapshot = selection(f);
  const result = selectedSource(await f.bridge.store.read(), snapshot);
  assert.equal(result.canOpen, true);
  assert.equal(result.target.sourceId, f.source.id);
  snapshot.item.name = 'renamed-in-resolve';
  assert.equal(selectedSource(await f.bridge.store.read(), snapshot).target.sourceId, f.source.id);
});

test('empty, multiple, unlinked and malformed selections cannot open an arbitrary source', async t => {
  const f = await fixture(t), catalog = await f.bridge.store.read();
  for (const snapshot of [selection(f, { selectedCount: 0, item: null }), selection(f, { selectedCount: 2, item: null }),
    selection(f, { item: { ...selection(f).item, bridgeMetadata: null } }),
    selection(f, { item: { ...selection(f).item, bridgeMetadata: '{broken' } }),
    selection(f, { item: { ...selection(f).item, bridgeMetadata: JSON.stringify({ schemaVersion: 1, bindingId: 'constructor', sourceId: f.source.id }) } })]) {
    assert.equal(selectedSource(catalog, snapshot).canOpen, false);
  }
  assert.deepEqual(f.mh.openCalls, []);
});

test('copied metadata in another project, database, media or artifact cannot impersonate the binding', async t => {
  const f = await fixture(t), catalog = await f.bridge.store.read(), snapshot = selection(f);
  const variants = [
    { ...snapshot, scope: { ...scope, projectId: 'another-project' } },
    { ...snapshot, scope: { ...scope, databaseId: 'another-database' } },
    { ...snapshot, item: { ...snapshot.item, mediaPoolItemId: 'another-media' } },
    { ...snapshot, item: { ...snapshot.item, bridgeMetadata: JSON.stringify({ schemaVersion: 1, bindingId: f.binding.id, sourceId: f.source.id, artifactId: 'wrong-artifact' }) } },
  ];
  for (const snapshot of variants) assert.equal(selectedSource(catalog, snapshot).canOpen, false);
});

test('opening rechecks selection and source location revision before launching the public MotionHarness CLI', async t => {
  const f = await fixture(t);
  let snapshot = selection(f);
  f.host.selection = async () => structuredClone(snapshot);
  const shown = await f.bridge.selectedSource();
  snapshot = selection(f, { selectedCount: 0, item: null, fingerprint: 'nothing-selected' });
  await assert.rejects(f.bridge.openSelectedStudio(shown.fingerprint), { code: 'VERSION_CONFLICT' });
  assert.deepEqual(f.mh.openCalls, []);
  snapshot = selection(f);
  await f.bridge.store.mutate(c => { c.sources[f.source.id].revision++; });
  await assert.rejects(f.bridge.openSelectedStudio(shown.fingerprint), { code: 'VERSION_CONFLICT' });
  assert.deepEqual(f.mh.openCalls, []);
  const current = await f.bridge.selectedSource();
  assert.equal((await f.bridge.openSelectedStudio(current.fingerprint)).sourceId, f.source.id);
  assert.deepEqual(f.mh.openCalls, [f.project]);
});

test('a missing source disables opening while retaining its known project identity', async t => {
  const f = await fixture(t);
  f.host.selection = async () => selection(f);
  await rm(f.project, { recursive: true });
  const result = await f.bridge.selectedSource();
  assert.equal(result.canOpen, false);
  assert.equal(result.status, 'source-missing');
  assert.equal(result.target.sourceId, f.source.id);
  await assert.rejects(f.bridge.openSelectedStudio(result.fingerprint), { code: 'SELECTION_UNAVAILABLE' });
  assert.deepEqual(f.mh.openCalls, []);
});

test('copied, trimmed and multi-track timeline references open one original-media source', async t => {
  const f = await fixture(t), catalog = await f.bridge.store.read();
  f.mh.inspect = () => assert.fail('opening a source must not prepare content');
  f.host.mediaUsages = () => assert.fail('opening a source must not scan references');
  const expected = selectedSource(catalog, selection(f)).target;
  for (const id of ['trimmed-clip', 'track-3-copy', 'freeze-frame']) {
    const snapshot = selection(f); snapshot.item.id = id; snapshot.item.name = id;
    snapshot.fingerprint = id;
    f.host.selection = async () => snapshot;
    const current = await f.bridge.selectedSource();
    assert.deepEqual(current.target, expected);
    await f.bridge.openSelectedStudio(current.fingerprint);
  }
  assert.deepEqual(f.mh.openCalls, [f.project, f.project, f.project]);
});

test('conflicting catalog records for the same native original never pick the first binding', async t => {
  const f = await fixture(t), catalog = await f.bridge.store.read();
  catalog.bindings.other = { ...f.binding, id: 'other' };
  const result = selectedSource(catalog, selection(f));
  assert.equal(result.canOpen, false); assert.equal(result.status, 'binding-conflict');
});
