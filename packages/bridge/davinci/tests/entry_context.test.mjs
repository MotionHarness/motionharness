import assert from 'node:assert/strict';
import test from 'node:test';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fixture, adoptFixture, scope } from './helpers.mjs';
import { EntryContext, appliedHistory, entryInspectSchema } from '../dist/core/entry-context.js';
import { execute } from '../dist/runner.js';
import { ResolveAdapter } from '../dist/adapters/resolve.js';
import { Bridge } from '../dist/core/bridge.js';

async function setup(t) {
  const f = await fixture(t);
  const { artifact: originalArtifact } = await adoptFixture(f, 'manual-pinned');
  const artifact = { ...originalArtifact, spec: { ...originalArtifact.spec, fps: { num: 30, den: 1 } } };
  const selection = { scope, timelineId: 'timeline-selected', itemId: 'item-selected', mediaPoolItemId: f.binding.resolve.mediaPoolItemId };
  const metadata = { 'motionharness.bridge': JSON.stringify({ schemaVersion: 1, bindingId: f.binding.id, sourceId: f.source.id, artifactId: artifact.id }) };
  const target = { ...selection, name: 'Selected animation', path: f.bridge.store.artifactPath(artifact.relativePath), metadata };
  const item = { id: selection.itemId, timelineId: selection.timelineId, track: 2, startFrame: 200, endFrame: 230,
    sourceIn: 0, sourceOut: 30, mediaPoolItemId: selection.mediaPoolItemId, unsupported: [], kind: 'video' };
  f.host.timelineData = { ...f.host.timelineData, timelineId: selection.timelineId, fps: { num: 30, den: 1 }, items: [item], fingerprint: 'timeline-before-confirmation' };
  f.host.medias[selection.mediaPoolItemId] = { scope, mediaPoolItemId: selection.mediaPoolItemId, path: target.path, metadata,
    uses: [item, { ...item, id: 'other-use', timelineId: 'other-timeline' }], usageScanComplete: true, fingerprint: 'media-before-confirmation' };
  let inspectCalls = 0, mediaCalls = 0, timelineCalls = 0;
  const inspect = f.mh.inspect.bind(f.mh), media = f.host.media.bind(f.host), timeline = f.host.timeline.bind(f.host);
  f.mh.inspect = async (...args) => { inspectCalls++; return inspect(...args); };
  f.mh.current.coverage = 'public-package-v1';
  f.host.media = async (...args) => { mediaCalls++; return media(...args); };
  f.host.timeline = async (...args) => { timelineCalls++; return timeline(...args); };
  f.host.call = async (operation) => { assert.equal(operation, 'entry_target'); return structuredClone(target); };
  await f.bridge.store.mutate(catalog => {
    catalog.artifacts[artifact.id] = artifact;
    Object.assign(catalog.bindings[f.binding.id], { artifactId: artifact.id, state: 'manual-pinned' });
  });
  const context = new EntryContext(f.bridge.store, f.host, f.mh);
  const addVersion = async (id, { applied = true, bindingId = f.binding.id, phase = 'completed' } = {}) => {
    const previous = { ...artifact, id, relativePath: `artifacts/${id}/render.mp4` };
    await mkdir(dirname(f.bridge.store.artifactPath(previous.relativePath)), { recursive: true });
    await copyFile(target.path, f.bridge.store.artifactPath(previous.relativePath));
    await f.bridge.store.mutate(catalog => {
      catalog.artifacts[id] = previous;
      catalog.jobs['job-' + id] = { id: 'job-' + id, operation: 'apply', request: { bindingId, artifactId: id }, phase,
        createdAt: '2026-10-17T01:00:00Z', updatedAt: '2026-10-17T01:00:01Z', cancelRequested: false,
        progress: { completed: 1, total: 1, stage: phase }, results: [{ bindingId, artifactId: id, applied }] };
    });
  };
  return { ...f, artifact, selection, target, context, addVersion, counts: () => ({ inspectCalls, mediaCalls, timelineCalls }) };
}

test('initial management context is lightweight and offers relink when source is missing', async t => {
  const f = await setup(t);
  await rm(f.project, { recursive: true });
  const result = await f.context.inspect({ selection: f.selection });
  assert.equal(result.status, 'source-missing');
  assert.equal(result.actions.edit.enabled, false);
  assert.equal(result.actions.relink.enabled, true);
  assert.equal(result.selection.bindingId, f.binding.id);
  assert.equal(result.sourceDirectory, f.project);
  assert.deepEqual(f.counts(), { inspectCalls: 0, mediaCalls: 0, timelineCalls: 0 });
});

test('restore history excludes unapplied renders and applications to another binding', async t => {
  const f = await setup(t);
  await f.addVersion('confirmed-version');
  await f.addVersion('render-only', { applied: false });
  await f.addVersion('other-binding-version', { bindingId: 'other-binding' });
  const result = await f.context.inspect({ selection: f.selection });
  assert.deepEqual(result.history.map(version => version.artifactId), ['confirmed-version']);
  assert.equal(result.actions.restore.enabled, true);
  const catalog = await f.bridge.store.read();
  assert.deepEqual(appliedHistory(catalog, catalog.bindings[f.binding.id]).map(item => item.artifactId), ['confirmed-version']);
  assert.deepEqual(f.counts(), { inspectCalls: 0, mediaCalls: 0, timelineCalls: 0 });
});

test('restore preparation freezes actual scope and fingerprints and supplies a retry key', async t => {
  const f = await setup(t); await f.addVersion('previous');
  const prepared = await f.context.prepare({ selection: f.selection, operation: 'restore', artifactId: 'previous' });
  assert.equal(prepared.command, 'restore');
  assert.match(prepared.message, /全部引用/);
  assert.equal(prepared.request.expectedMediaFingerprint, 'media-before-confirmation');
  assert.equal(prepared.request.selection.expectedTimelineFingerprint, undefined);
  assert.equal(prepared.request.selection.itemId, f.selection.itemId);
  assert.equal(prepared.request.artifactId, 'previous');
  assert.match(prepared.request.idempotencyKey, /^[0-9a-f-]{36}$/);
  assert.equal(f.mh.renderCalls + f.host.insertCalls + f.host.replaceCalls, 0);
  await assert.rejects(f.context.prepare({ selection: f.selection, operation: 'restore', artifactId: f.artifact.id }), /请选择此关联以前/);
});

test('confirmed application in a partially failed sync remains history, but unknown application does not', async t => {
  const f = await setup(t);
  await f.addVersion('confirmed-before-other-target-failed', { phase: 'failed' });
  await f.addVersion('uncertain-target', { phase: 'outcome-unknown', applied: false });
  const catalog = await f.bridge.store.read();
  assert.deepEqual(appliedHistory(catalog, catalog.bindings[f.binding.id]).map(item => item.artifactId), ['confirmed-before-other-target-failed']);
});

test('missing metadata can be repaired only through one matching native registration', async t => {
  const f = await setup(t);
  f.target.metadata = {};
  f.host.medias[f.selection.mediaPoolItemId].metadata = {};
  const result = await f.context.inspect({ selection: f.selection });
  assert.equal(result.status, 'association-missing');
  assert.equal(result.actions.repairAssociation.enabled, true);
  assert.equal(result.actions.update.enabled, false);
  const prepared = await f.context.prepare({ selection: result.selection, operation: 'repair-association' });
  assert.equal(prepared.command, 'restore');
  assert.equal(prepared.request.associationOnly, true);
  assert.equal(prepared.request.bindingId, f.binding.id);
  assert.equal(prepared.request.expectedMediaFingerprint, 'media-before-confirmation');
  await f.bridge.store.mutate(catalog => { catalog.bindings.ambiguous = { ...catalog.bindings[f.binding.id], id: 'ambiguous' }; });
  await assert.rejects(f.context.inspect({ selection: f.selection }), error => error.code === 'BINDING_CONFLICT');
});

test('conflicting or malformed metadata never enables automatic repair or replacement', async t => {
  const f = await setup(t);
  for (const encoded of ['not-json', JSON.stringify({ schemaVersion: 1, bindingId: 'foreign' })]) {
    f.target.metadata = { 'motionharness.bridge': encoded };
    const result = await f.context.inspect({ selection: f.selection });
    assert.equal(result.status, 'association-conflict');
    assert.equal(result.sourceDirectory, undefined);
    for (const value of Object.values(result.actions)) assert.equal(value.enabled, false);
  }
});

test('independent copy always contains the selected instance and source package version', async t => {
  const f = await setup(t);
  const prepared = await f.context.prepare({ selection: f.selection, operation: 'duplicate', projectPath: join(f.root, 'new-source') });
  assert.equal(prepared.command, 'duplicate');
  assert.equal(prepared.request.bindingId, f.binding.id);
  assert.equal(prepared.request.itemId, f.selection.itemId);
  assert.equal(prepared.request.timelineId, f.selection.timelineId);
  assert.equal(prepared.request.expectedContentVersion, 'v1');
  assert.equal(prepared.request.expectedTimelineFingerprint, 'timeline-before-confirmation');
  assert.equal(prepared.request.expectedMediaFingerprint, 'media-before-confirmation');
  f.host.timelineData.fps = { num: 25, den: 1 };
  await assert.rejects(f.context.prepare({ selection: f.selection, operation: 'duplicate', projectPath: join(f.root, 'another-source') }), error => error.code === 'CAPABILITY_UNAVAILABLE');
});

test('relink uses an explicit directory and rejects a matching name with different content', async t => {
  const f = await setup(t), destination = join(f.root, 'relocated'); await mkdir(destination);
  const prepared = await f.context.prepare({ selection: f.selection, operation: 'relink', projectPath: destination });
  assert.equal(prepared.command, 'relink');
  assert.equal(prepared.request.sourceId, f.source.id);
  assert.equal(prepared.request.selection.bindingId, f.binding.id);
  assert.equal(prepared.request.projectPath, destination);
  assert.equal(prepared.request.expectedContentVersion, 'v1');
  assert.equal(prepared.request.expectedRevision, f.source.revision);
  assert.deepEqual(prepared.request.selection, { ...f.selection, bindingId: f.binding.id, sourceId: f.source.id, artifactId: f.artifact.id });
  assert.match(prepared.request.idempotencyKey, /^[0-9a-f-]{36}$/);
  assert.equal(prepared.request.selection.expectedMediaFingerprint, undefined);
  assert.equal(prepared.request.selection.expectedTimelineFingerprint, undefined);
  assert.deepEqual(f.counts(), { inspectCalls: 1, mediaCalls: 0, timelineCalls: 0 });
  f.mh.current.contentVersion = 'different-content';
  await assert.rejects(f.context.prepare({ selection: f.selection, operation: 'relink', projectPath: destination }), error => error.code === 'VERSION_CONFLICT');
});

test('an unresolved task is exposed and blocks more mutations without source startup', async t => {
  const f = await setup(t); await f.addVersion('unresolved', { phase: 'outcome-unknown' });
  const result = await f.context.inspect({ selection: f.selection });
  assert.equal(result.status, 'outcome-unknown');
  assert.equal(result.activeTask.taskId, 'job-unresolved');
  for (const name of ['update', 'duplicate', 'restore', 'relink', 'repairAssociation']) assert.equal(result.actions[name].enabled, false);
  assert.deepEqual(f.counts(), { inspectCalls: 0, mediaCalls: 0, timelineCalls: 0 });
});

test('changing selected identity never redirects a prepared operation to the next matching clip', async t => {
  const f = await setup(t);
  await assert.rejects(f.context.inspect({ selection: { ...f.selection, itemId: 'another-item' } }), error => error.code === 'VERSION_CONFLICT');
  const inspected = await f.context.inspect({ selection: f.selection });
  await assert.rejects(f.context.prepare({ selection: { ...inspected.selection, sourceId: 'different-source' }, operation: 'duplicate', projectPath: join(f.root, 'copy') }), error => error.code === 'VERSION_CONFLICT');
  assert.equal(f.mh.renderCalls + f.host.insertCalls + f.host.replaceCalls, 0);
});

function scopedJob(operation,request,phase='rendering') {
  return {id:'task-scope',operation,request,phase,createdAt:'2026-10-18T01:00:00Z',updatedAt:'2026-10-18T01:00:01Z',
    cancelRequested:false,progress:{completed:0,total:1,stage:phase},results:[]};
}
test('same-source tasks on another binding only block the selected binding',async t=>{
  const f=await setup(t), other='same-source-other-binding';
  await f.bridge.store.mutate(c=>{c.bindings[other]={...c.bindings[f.binding.id],id:other,
    resolve:{...f.binding.resolve,projectId:'another-project',mediaPoolItemId:'another-media'}};});
  for(const [operation,request] of [['update',{bindingId:other}],['sync',{targets:[{bindingId:other}]}],['render',{sourceId:f.source.id}]]) {
    await f.bridge.store.mutate(c=>{c.jobs['task-scope']=scopedJob(operation,request);});
    const current=await f.context.inspect({selection:f.selection});
    assert.equal(current.activeTask.taskId,'task-scope');assert.equal(current.activeTaskScope.kind,'other-targets');assert.equal(current.activeTaskScope.canControl,false);
    assert.equal(current.actions.update.enabled,false);assert.equal(current.selection.bindingId,f.binding.id);assert.equal(current.selection.artifactId,f.artifact.id);
    await f.bridge.store.mutate(c=>{c.jobs['task-scope'].phase='completed';});
    const after=await f.context.inspect({selection:f.selection});assert.equal(after.activeTask,null);assert.equal(after.actions.update.enabled,true);assert.equal(after.selection.artifactId,f.artifact.id);
  }
  assert.deepEqual(f.counts(),{inspectCalls:0,mediaCalls:0,timelineCalls:0});
});
test('multi-binding sync exposes its whole scope without local task control',async t=>{
  const f=await setup(t),other='other-binding';
  await f.bridge.store.mutate(c=>{c.bindings[other]={...c.bindings[f.binding.id],id:other,resolve:{...f.binding.resolve,mediaPoolItemId:'other-media'}};
    c.jobs['task-scope']=scopedJob('sync',{targets:[{bindingId:f.binding.id},{bindingId:other}]});});
  let current=await f.context.inspect({selection:f.selection});assert.equal(current.activeTaskScope.kind,'multiple-targets');assert.equal(current.activeTaskScope.canControl,false);
  assert.deepEqual(new Set(current.activeTaskScope.bindingIds),new Set([f.binding.id,other]));assert.match(current.scopeLabel,/2 个素材/);assert.equal(current.actions.update.enabled,false);
  await f.bridge.store.mutate(c=>{c.jobs['task-scope'].phase='outcome-unknown';});current=await f.context.inspect({selection:f.selection});assert.equal(current.status,'outcome-unknown');assert.equal(current.activeTaskScope.canControl,false);
});
test('only exact single-binding tasks or selected duplicate instances grant control',async t=>{
  const f=await setup(t);const cases=[['update',{bindingId:f.binding.id},true],['restore',{bindingId:f.binding.id},true],['apply',{bindingId:f.binding.id},true],
    ['sync',{targets:[{bindingId:f.binding.id}]},true],['prepare',{targets:[{bindingId:f.binding.id}]},true],
    ['duplicate',{bindingId:f.binding.id,timelineId:f.selection.timelineId,itemId:f.selection.itemId},true],
    ['duplicate',{bindingId:f.binding.id,timelineId:f.selection.timelineId,itemId:'another-instance'},false],['duplicate',{sourceId:f.source.id,projectPath:'/other-copy'},false]];
  for(const [operation,request,canControl]of cases){await f.bridge.store.mutate(c=>{c.jobs['task-scope']=scopedJob(operation,request);});const current=await f.context.inspect({selection:f.selection});assert.equal(current.activeTaskScope.canControl,canControl);assert.equal(current.activeTaskScope.kind,canControl?'selected-binding':'other-targets');}
});


function currentSnapshot(f) {
  return { scope: structuredClone(f.selection.scope), timelineId: f.selection.timelineId, selectedCount: 1,
    fingerprint: 'selected-before-open', item: { id: f.selection.itemId, name: f.target.name,
      mediaPoolItemId: f.selection.mediaPoolItemId, bridgeMetadata: f.target.metadata['motionharness.bridge'] } };
}

function selectionHost(f, snapshots) {
  const calls = [];
  let reads = 0;
  f.host.call = async (operation, params) => {
    calls.push({ operation, params: structuredClone(params) });
    if (operation === 'selection') {
      assert.deepEqual(params, { plainMediaOnly: true });
      return structuredClone(snapshots[Math.min(reads++, snapshots.length - 1)]);
    }
    assert.equal(operation, 'entry_target');
    assert.equal(params.selection.itemId, f.selection.itemId);
    assert.equal(params.selection.mediaPoolItemId, f.selection.mediaPoolItemId);
    return structuredClone(f.target);
  };
  return calls;
}

test('entry inspect accepts mutually exclusive fixed-selection and current-selection review requests', () => {
  const selection = { scope, timelineId: 'timeline', itemId: 'item', mediaPoolItemId: 'media' };
  assert.equal(entryInspectSchema.safeParse({ selection }).success, true);
  assert.equal(entryInspectSchema.safeParse({ currentSelection: true }).success, true);
  for (const input of [{}, { currentSelection: false }, { currentSelection: true, selection },
    { currentSelection: true, operation: 'update' }, { currentSelection: true, ofxSource: { path: '/old.mov' } }]) {
    assert.equal(entryInspectSchema.safeParse(input).success, false);
  }
});

test('current selection review fixes one target without opening, rendering, applying or writing catalog', async t => {
  const f = await setup(t), snapshot = currentSnapshot(f), calls = selectionHost(f, [snapshot]);
  const before = await f.bridge.store.read();
  f.mh.openStudio = async () => { throw new Error('Read-only review must not open Studio'); };
  f.mh.render = async () => { throw new Error('Read-only review must not render'); };
  const result = await f.context.inspect({ currentSelection: true });
  assert.equal(result.status, 'linked');
  assert.deepEqual(result.selection, { ...f.selection, bindingId: f.binding.id, sourceId: f.source.id, artifactId: f.artifact.id });
  assert.equal(result.actions.edit.enabled, true);
  assert.equal(result.actions.update.enabled, true);
  assert.deepEqual(calls.map(call => call.operation), ['selection', 'entry_target', 'selection']);
  assert.deepEqual(await f.bridge.store.read(), before);
  assert.deepEqual(f.counts(), { inspectCalls: 0, mediaCalls: 0, timelineCalls: 0 });
  assert.equal(f.host.insertCalls + f.host.replaceCalls + f.mh.renderCalls, 0);
});

for (const [label, patch, code] of [
  ['no project', { scope: null, timelineId: null, selectedCount: 0, item: null }, 'SELECTION_UNAVAILABLE'],
  ['no selection', { selectedCount: 0, item: null }, 'SELECTION_UNAVAILABLE'],
  ['multiple videos', { selectedCount: 2, item: null }, 'SELECTION_UNAVAILABLE'],
  ['missing directly backed media', { noMedia: true }, 'UNSUPPORTED_TIMELINE_ITEM'],
  ['incomplete selection response', { fingerprint: '' }, 'CAPABILITY_UNAVAILABLE'],
]) {
  test(`current selection review refuses ${label} before reading a target`, async t => {
    const f = await setup(t), snapshot = currentSnapshot(f);
    if (patch.noMedia) snapshot.item.mediaPoolItemId = null;
    else Object.assign(snapshot, patch);
    const calls = selectionHost(f, [snapshot]);
    await assert.rejects(f.context.inspect({ currentSelection: true }), { code });
    assert.deepEqual(calls.map(call => call.operation), ['selection']);
    assert.deepEqual(f.counts(), { inspectCalls: 0, mediaCalls: 0, timelineCalls: 0 });
  });
}

for (const [label, mutate] of [
  ['selection fingerprint', snapshot => { snapshot.fingerprint = 'new-selection'; }],
  ['timeline item despite unchanged fingerprint', snapshot => { snapshot.item.id = 'other-item'; }],
  ['media identity despite unchanged fingerprint', snapshot => { snapshot.item.mediaPoolItemId = 'other-media'; }],
  ['project scope', snapshot => { snapshot.scope.projectId = 'other-project'; }],
  ['timeline', snapshot => { snapshot.timelineId = 'other-timeline'; }],
  ['media path despite unchanged fingerprint', snapshot => { snapshot.item.path = '/changed/media.mov'; }],
  ['metadata despite unchanged fingerprint', snapshot => { snapshot.item.bridgeMetadata = 'changed'; }],
  ['selection cleared', snapshot => { snapshot.selectedCount = 0; snapshot.item = null; }],
  ['multiple selection', snapshot => { snapshot.selectedCount = 2; snapshot.item = null; }],
]) {
  test(`current selection review rejects a changed ${label} before displaying a target`, async t => {
    const f = await setup(t), before = currentSnapshot(f), after = structuredClone(before);
    mutate(after);
    const calls = selectionHost(f, [before, after]);
    await assert.rejects(f.context.inspect({ currentSelection: true }), { code: 'VERSION_CONFLICT' });
    assert.deepEqual(calls.map(call => call.operation), ['selection', 'entry_target', 'selection']);
    assert.equal(f.host.insertCalls + f.host.replaceCalls + f.mh.renderCalls, 0);
  });
}

test('reviewed selection stays fixed during later refresh even after global selection changes', async t => {
  const f = await setup(t), calls = selectionHost(f, [currentSnapshot(f)]);
  const reviewed = await f.context.inspect({ currentSelection: true });
  const oldCall = f.host.call;
  f.host.call = async (operation, params) => {
    assert.notEqual(operation, 'selection', 'A fixed-target refresh must not reread the current selection');
    return oldCall(operation, params);
  };
  const refreshed = await f.context.inspect({ selection: reviewed.selection });
  assert.deepEqual(refreshed.selection, reviewed.selection);
  assert.deepEqual(calls.map(call => call.operation), ['selection', 'entry_target', 'selection', 'entry_target']);
});

test('current selection review propagates the native ordinary-video gate instead of trying a fallback', async t => {
  const f = await setup(t), calls = [];
  f.host.call = async (operation, params) => {
    calls.push(operation); assert.equal(operation, 'selection'); assert.deepEqual(params, { plainMediaOnly: true });
    throw Object.assign(new Error('Selected item is not directly backed by ordinary video'), { code: 'CAPABILITY_UNAVAILABLE' });
  };
  await assert.rejects(f.context.inspect({ currentSelection: true }), { code: 'CAPABILITY_UNAVAILABLE' });
  assert.deepEqual(calls, ['selection']);
});


test('switching to an unsupported native selection during review returns a version conflict', async t => {
  const f = await setup(t);
  let reads = 0;
  f.host.call = async operation => {
    if (operation === 'entry_target') return structuredClone(f.target);
    assert.equal(operation, 'selection');
    if (++reads === 1) return currentSnapshot(f);
    throw Object.assign(new Error('Selected item is now a generator'), { code: 'CAPABILITY_UNAVAILABLE' });
  };
  await assert.rejects(f.context.inspect({ currentSelection: true }), { code: 'VERSION_CONFLICT' });
});


test('review names the fixed Resolve project and timeline while retaining all-reference scope', async t => {
  const f = await setup(t);
  f.target.projectName = '剪辑工程 A'; f.target.timelineName = '时间线一';
  selectionHost(f, [currentSnapshot(f)]);
  const context = await f.context.inspect({ currentSelection: true });
  assert.equal(context.scopeLabel, '剪辑工程 A / 时间线一 · 更新或恢复版本会影响此素材在当前达芬奇工程中的全部引用。');
  assert.equal(context.title, f.source.name);
  assert.deepEqual(context.selection.scope, scope);
  for (const key of ['timelineId', 'itemId', 'mediaPoolItemId']) assert.equal(context.selection[key], f.selection[key]);
});


function routeRelinkThroughRunner(t, f) {
  const originalCall = ResolveAdapter.prototype.call, originalRelink = Bridge.prototype.relink;
  t.after(() => { ResolveAdapter.prototype.call = originalCall; Bridge.prototype.relink = originalRelink; });
  const calls = [];
  ResolveAdapter.prototype.call = async (operation, params) => {
    calls.push(operation);
    if (operation === 'entry_target') return structuredClone(f.target);
    if (operation === 'media_identity') return f.host.media(params.scope, params.mediaPoolItemId);
    if (operation === 'timeline') return f.host.timeline(params.scope, params.timelineId);
    throw new Error(`Unexpected native operation: ${operation}`);
  };
  // Run the real catalog relocation against the fixture's public-MH adapter;
  // no CLI executable, editor, renderer or Resolve process is launched.
  Bridge.prototype.relink = input => originalRelink.call(f.bridge, input);
  const submit = input => execute({ operation: 'relink', workspace: f.bridge.store.root, input,
    configRoot: join(f.root, 'config'), componentRoot: join(f.root, 'component'), cliPath: '/fixture/mh', workerMode: 'manual' });
  return { submit, calls };
}

test('source relink remains valid after unrelated editing without scanning or mutating native edits', async t => {
  const f = await setup(t), destination = join(f.root, 'relocated-with-new-cut'); await mkdir(destination);
  f.host.media = async () => { throw new Error('Source relocation must not scan all native media uses'); };
  f.host.timeline = async () => { throw new Error('Source relocation must not scan native timeline edits'); };
  const prepared = await f.context.prepare({ selection: f.selection, operation: 'relink', projectPath: destination });
  // A different native edit fingerprint is irrelevant to changing only the
  // source locator; the explicit selected-item identity remains unchanged.
  f.host.timelineData.fingerprint = 'unrelated-new-retime-point';
  f.host.medias[f.selection.mediaPoolItemId].fingerprint = 'native-export-changed';
  const before = await f.bridge.store.read();
  const { submit, calls } = routeRelinkThroughRunner(t, f);
  const result = await submit(prepared.request);
  assert.equal(f.bridge.store.path(result.source.locator), destination);
  assert.equal(result.source.revision, f.source.revision + 1);
  assert.deepEqual(calls, ['entry_target']);
  const after = await f.bridge.store.read();
  assert.deepEqual(after.bindings, before.bindings);
  assert.deepEqual(after.artifacts, before.artifacts);
  assert.deepEqual(after.jobs, before.jobs);
  assert.equal(f.host.insertCalls + f.host.replaceCalls + f.mh.renderCalls, 0);
});

for (const [label, mutate] of [
  ['project scope', f => { f.target.scope = { ...scope, projectId: 'changed-project' }; }],
  ['selected instance', f => { f.target.itemId = 'changed-item'; }],
  ['native media', f => { f.target.mediaPoolItemId = 'changed-media'; }],
  ['native association', f => { f.target.metadata = { 'motionharness.bridge': JSON.stringify({ schemaVersion: 1, bindingId: 'other-binding', sourceId: 'other-source', artifactId: f.artifact.id }) }; }],
]) {
  test(`source relink still rejects a changed ${label} after confirmation`, async t => {
    const f = await setup(t), destination = join(f.root, 'relocated'); await mkdir(destination);
    const prepared = await f.context.prepare({ selection: f.selection, operation: 'relink', projectPath: destination });
    const before = await f.bridge.store.read(); mutate(f);
    const { submit, calls } = routeRelinkThroughRunner(t, f);
    await assert.rejects(submit(prepared.request), error => ['VERSION_CONFLICT', 'BINDING_CONFLICT'].includes(error.code));
    assert.deepEqual(calls, ['entry_target']);
    assert.deepEqual(await f.bridge.store.read(), before);
  });
}

test('source relink validates media guards without pulling timeline guards into a source-location repair', async t => {
  const f = await setup(t), destination = join(f.root, 'relocated'); await mkdir(destination);
  const prepared = await f.context.prepare({ selection: f.selection, operation: 'relink', projectPath: destination });
  const { submit, calls } = routeRelinkThroughRunner(t, f);
  await assert.rejects(submit({ ...prepared.request, selection: { ...prepared.request.selection, expectedMediaFingerprint: 'old-media' } }), { code: 'VERSION_CONFLICT' });
  assert.deepEqual(calls, ['entry_target', 'media_identity']);
  calls.length = 0;
  await submit({ ...prepared.request, selection: { ...prepared.request.selection, expectedTimelineFingerprint: 'old-timeline' } });
  assert.deepEqual(calls, ['entry_target']);
});

test('source relink revalidates source revision and selected-directory content on submission', async t => {
  for (const change of ['source-revision', 'directory-content']) await t.test(change, async nested => {
    const f = await setup(nested), destination = join(f.root, 'relocated'); await mkdir(destination);
    const prepared = await f.context.prepare({ selection: f.selection, operation: 'relink', projectPath: destination });
    if (change === 'source-revision') await f.bridge.store.mutate(catalog => { catalog.sources[f.source.id].revision++; });
    else f.mh.current.contentVersion = 'different-content';
    const before = await f.bridge.store.read(), { submit } = routeRelinkThroughRunner(nested, f);
    await assert.rejects(submit(prepared.request), { code: 'VERSION_CONFLICT' });
    assert.deepEqual(await f.bridge.store.read(), before);
  });
});

async function sidebarSetup(t) {
  const f = await setup(t), calls = [];
  f.host.call = async (operation, params) => {
    calls.push(operation);
    if (operation === 'discover') return { scope, timelines: [{ id: f.selection.timelineId, name: '主剪辑' }, { id: 'other-timeline', name: '副本' }] };
    if (operation === 'ofx_source_target') {
      assert.equal(params.path, f.target.path);
      assert.equal(params.mediaPoolItemId, f.selection.mediaPoolItemId);
      return { scope, mediaPoolItemId: f.selection.mediaPoolItemId, path: f.target.path, metadata: f.target.metadata, unique: true, fingerprint: 'media-before-confirmation' };
    }
    assert.equal(operation, 'entry_target');
    assert.equal(params.selection.path, f.target.path);
    return { ...f.target, timelineId: params.selection.timelineId, itemId: params.selection.itemId };
  };
  return { ...f, calls };
}

test('sidebar more pins its own media and prepares history without choosing any timeline occurrence', async t => {
  const f = await sidebarSetup(t); await f.addVersion('earlier');
  const result = await f.context.inspect({ ofxSource: { path: f.target.path } });
  assert.equal(result.selection.bindingId, f.binding.id);
  assert.equal(result.selection.path, f.target.path);
  assert.equal(result.selection.itemId, undefined);
  assert.deepEqual(result.instances, []);
  assert.deepEqual(f.calls, ['ofx_source_target']);
  assert.deepEqual(f.counts(), { inspectCalls: 0, mediaCalls: 0, timelineCalls: 0 });
  const prepared = await f.context.prepare({ selection: result.selection, operation: 'restore', artifactId: 'earlier' });
  assert.equal(prepared.request.bindingId, f.binding.id);
  assert.equal(prepared.request.selection.path, f.target.path);
  assert.equal(prepared.request.selection.expectedTimelineFingerprint, undefined);
  assert.equal(f.counts().timelineCalls, 0);
  assert(!f.calls.includes('selection'));
  await assert.rejects(f.context.prepare({ selection: result.selection, operation: 'duplicate', projectPath: join(f.root, 'copy') }), /具体时间线片段/);
});

test('sidebar more stays reachable when source and metadata are missing, and still refuses a foreign identity', async t => {
  const f = await sidebarSetup(t);
  await rm(f.project, { recursive: true });
  f.target.metadata = {}; f.host.medias[f.selection.mediaPoolItemId].metadata = {};
  const result = await f.context.inspect({ ofxSource: { path: f.target.path } });
  assert.equal(result.actions.repairAssociation.enabled, true);
  assert.equal(result.actions.relink.enabled, true);
  const prepared = await f.context.prepare({ selection: result.selection, operation: 'repair-association' });
  assert.equal(prepared.request.associationOnly, true);
  f.target.metadata = { 'motionharness.bridge': JSON.stringify({ schemaVersion: 1, bindingId: 'foreign' }) };
  await assert.rejects(f.context.inspect({ ofxSource: { path: f.target.path } }), { code: 'BINDING_CONFLICT' });
  assert(!f.calls.includes('selection'));
});

test('sidebar loads reference choices only for an explicit independent-copy request', async t => {
  const f = await sidebarSetup(t);
  const initial = await f.context.inspect({ ofxSource: { path: f.target.path } });
  assert.equal(initial.instancesLoaded, false);
  assert.equal(initial.actions.duplicate.enabled, true);
  assert.equal(f.counts().mediaCalls, 0);
  const choices = await f.context.inspect({ selection: initial.selection, includeInstances: true });
  assert.equal(choices.instancesLoaded, true);
  assert.equal(choices.instances.length, 2);
  assert.match(choices.instances[0].label, /主剪辑/);
  assert.equal(choices.selection.bindingId, f.binding.id);
  assert.equal(f.counts().mediaCalls, 1);
});
