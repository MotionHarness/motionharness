import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, rm } from 'node:fs/promises';
import { fixture, adoptFixture, scope, spec, observation } from './helpers.mjs';
function trackHost(f) {
  const calls = { rpc: [], media: 0, timeline: 0, plan: 0, inserted: [] };
  const controls = { target: { scope, timelineId: f.host.timelineData.timelineId, recordFrame: 86400, timecode: '01:00:00:00' },
    connection: { scope, projectName: '确认时的达芬奇工程' }, identityOverride: {}, beforeIdentity: undefined };
  const media = f.host.media.bind(f.host), timeline = f.host.timeline.bind(f.host);
  const insert = f.host.insert.bind(f.host), plan = f.mh.plan.bind(f.mh);
  f.host.media = async (...args) => { calls.media++; if (controls.beforeIdentity) await controls.beforeIdentity(); return { ...await media(...args), ...controls.identityOverride }; };
  f.host.timeline = async (requestedScope, timelineId) => {
    calls.timeline++; assert.deepEqual(requestedScope, scope); assert.equal(timelineId, f.host.timelineData.timelineId);
    return timeline(requestedScope, timelineId);
  };
  f.host.insert = async request => { calls.inserted.push(structuredClone(request)); return insert(request); };
  f.mh.plan = async (...args) => { calls.plan++; return plan(...args); };
  f.host.call = async (operation, params) => {
    calls.rpc.push({ operation, params: structuredClone(params) });
    if (operation === 'target') return structuredClone(controls.target);
    if (operation === 'connection') return structuredClone(controls.connection);
    assert.equal(operation, 'media_identity');
    assert.deepEqual(params, { scope, mediaPoolItemId: f.binding.resolve.mediaPoolItemId });
    if (controls.beforeIdentity) await controls.beforeIdentity();
    const current = f.host.medias[params.mediaPoolItemId];
    return structuredClone({ scope, mediaPoolItemId: params.mediaPoolItemId, path: current.path,
      metadata: current.metadata, clipProperties: current.clipProperties, ...controls.identityOverride });
  };
  return { ...f, calls, controls };
}
async function sendFixture(t) {
  const f = await fixture(t);
  f.host.timelineData.name = '确认时的时间线';
  f.host.timelineData.items = [{ id: 'ordinary-neighbour', timelineId: f.host.timelineData.timelineId, track: 1,
    startFrame: 86400, endFrame: 86430, sourceIn: 0, sourceOut: 30, mediaPoolItemId: 'unrelated-media', unsupported: [] }];
  return trackHost(f);
}
async function appliedFixture(t) {
  const f = await fixture(t), { artifact } = await adoptFixture(f, 'manual-pinned');
  const mediaPoolItemId = f.binding.resolve.mediaPoolItemId, old = await f.host.media(scope, mediaPoolItemId);
  const use = { id: 'confirmed-use', timelineId: f.host.timelineData.timelineId, track: 1,
    startFrame: 86400, endFrame: 86430, sourceIn: 0, sourceOut: 30, mediaPoolItemId, unsupported: [] };
  f.host.medias[mediaPoolItemId] = { ...old, scope, projectName: '确认时的达芬奇工程', path: f.bridge.store.artifactPath(artifact.relativePath),
    metadata: { 'motionharness.bridge': JSON.stringify({ schemaVersion: 1, sourceId: f.source.id, bindingId: f.binding.id, artifactId: artifact.id }) },
    uses: [use, { ...use, id: 'another-use', timelineId: 'another-timeline' }], fingerprint: 'confirmed-media', usageScanComplete: true,
    clipProperties: { ...old.clipProperties, 'Clip Name': '用户命名的动效' } };
  await f.bridge.store.mutate(catalog => { Object.assign(catalog.bindings[f.binding.id], { artifactId: artifact.id, state: 'manual-pinned' }); });
  return { ...trackHost(f), artifact };
}
function untouched(f) {
  assert.equal(f.mh.renderCalls, 0); assert.equal(f.host.insertCalls, 0); assert.equal(f.host.replaceCalls, 0); assert.equal(f.calls.plan, 0);
}
const catalogBytes = f => readFile(f.bridge.store.path('catalog.json'));
const prepareSend = f => f.bridge.actionPrepare({ operation: 'send', projectPath: f.project, outputSpec: spec, idempotencyKey: 'confirmed-send' });
const prepareUpdate = f => f.bridge.actionPrepare({ operation: 'update', bindingId: f.binding.id, idempotencyKey: 'confirmed-update' });
test('send preparation is read-only and freezes content, timeline, position and chosen track', async t => {
  const f = await sendFixture(t), before = await catalogBytes(f), files = await readdir(f.bridge.store.path('artifacts'));
  const prepared = await prepareSend(f);
  assert.equal(prepared.command, 'send');
  assert.deepEqual(prepared.target, { projectName: '确认时的达芬奇工程', timelineName: '确认时的时间线', track: 2, recordFrame: 86400, timecode: '01:00:00:00' });
  assert.deepEqual(prepared.request.scope, scope); assert.equal(prepared.request.timelineId, f.host.timelineData.timelineId);
  assert.equal(prepared.request.track, 2); assert.equal(prepared.request.recordFrame, 86400);
  assert.equal(prepared.request.expectedTimelineFingerprint, 'timeline-v1'); assert.equal(prepared.request.expectedContentVersion, 'v1');
  assert.equal(prepared.request.idempotencyKey, 'confirmed-send'); assert.equal(prepared.request.outputSpec.frameCount, spec.frameCount);
  assert.equal(prepared.request.projectPath, undefined);
  assert.deepEqual(await catalogBytes(f), before); assert.deepEqual(await readdir(f.bridge.store.path('artifacts')), files);
  assert.equal(f.calls.media, 0); untouched(f);
});
test('confirmed send retains its target after the selected timeline moves', async t => {
  const f = await sendFixture(t), prepared = await prepareSend(f);
  f.controls.target = { scope, timelineId: 'later-selected-timeline', recordFrame: 99999 };
  const callsBefore = f.calls.rpc.length;
  const task = await f.bridge.submit('send', { ...prepared.request, projectPath: f.project }); await f.bridge.runJob(task.taskId);
  const job = await f.bridge.job(task.taskId); assert.equal(job.phase, 'completed', JSON.stringify(job.error));
  assert.equal(f.calls.rpc.length, callsBefore); assert.equal(f.calls.inserted.length, 1);
  const inserted = f.calls.inserted[0]; assert.deepEqual(inserted.scope, scope);
  assert.equal(inserted.timelineId, prepared.request.timelineId); assert.equal(inserted.recordFrame, 86400); assert.equal(inserted.track, 2);
});
test('preparation rejects a project switch between destination and connection reads', async t => {
  const f = await sendFixture(t), before = await catalogBytes(f); f.controls.connection.scope = { ...scope, projectId: 'later-project' };
  await assert.rejects(prepareSend(f), { code: 'VERSION_CONFLICT' }); assert.deepEqual(await catalogBytes(f), before); untouched(f);
});
test('confirmed send conflicts reject before rendering or insertion', async t => {
  for (const changed of ['content', 'timeline']) await t.test(changed, async t => {
    const f = await sendFixture(t), prepared = await prepareSend(f);
    if (changed === 'content') f.mh.current = observation('changed-after-confirmation'); else f.host.timelineData.fingerprint = 'changed-after-confirmation';
    const task = await f.bridge.submit('send', { ...prepared.request, projectPath: f.project }); await f.bridge.runJob(task.taskId);
    const job = await f.bridge.job(task.taskId); assert.equal(job.phase, 'failed', JSON.stringify(job.error)); assert.equal(job.error.code, 'VERSION_CONFLICT');
    assert.deepEqual(await readdir(f.bridge.store.path('artifacts')), []); untouched(f);
  });
});
test('update preparation freezes original-media evidence without requiring timeline references', async t => {
  const f = await appliedFixture(t), before = await catalogBytes(f), prepared = await prepareUpdate(f);
  assert.equal(prepared.command, 'update'); assert.deepEqual(prepared.target, { projectName: '确认时的达芬奇工程', mediaName: '用户命名的动效' });
  assert.equal(prepared.usageCount, undefined);
  assert.match(prepared.message, /全部引用/);
  assert.deepEqual(prepared.request, { bindingId: f.binding.id, expectedRevision: f.binding.revision, expectedMediaFingerprint: 'confirmed-media', expectedContentVersion: 'v1', idempotencyKey: 'confirmed-update' });
  assert.deepEqual(await catalogBytes(f), before); assert.equal(f.calls.media, 1); assert.equal(f.calls.timeline, 0); untouched(f);
});
test('confirmed update rejects changed revision, content or original-media identity before render and replacement', async t => {
  for (const changed of ['revision', 'content', 'media']) await t.test(changed, async t => {
    const f = await appliedFixture(t), prepared = await prepareUpdate(f), artifacts = await readdir(f.bridge.store.path('artifacts'));
    if (changed === 'revision') await f.bridge.store.mutate(catalog => { catalog.bindings[f.binding.id].revision++; });
    else if (changed === 'content') f.mh.current = observation('changed-after-confirmation'); else f.host.medias[f.binding.resolve.mediaPoolItemId].fingerprint = 'changed-after-confirmation';
    const task = await f.bridge.submit('update', prepared.request); await f.bridge.runJob(task.taskId);
    const job = await f.bridge.job(task.taskId); assert.equal(job.phase, 'failed', JSON.stringify(job.error)); assert.equal(job.error.code, 'VERSION_CONFLICT');
    assert.deepEqual(await readdir(f.bridge.store.path('artifacts')), artifacts); untouched(f);
  });
});
test('update preparation treats scalar and null ownership metadata as a version conflict', async t => {
  const f = await appliedFixture(t), before = await catalogBytes(f);
  for (const encoded of ['null', '[]', '1', '"text"', '{']) {
    f.host.medias[f.binding.resolve.mediaPoolItemId].metadata['motionharness.bridge'] = encoded;
    await assert.rejects(prepareUpdate(f), { code: 'VERSION_CONFLICT' });
  }
  assert.deepEqual(await catalogBytes(f), before); untouched(f);
});
test('status preserves manual state without full media or timeline scans', async t => {
  const f = await appliedFixture(t), before = await catalogBytes(f), status = await f.bridge.inspectStatus(f.binding.id);
  assert.equal(status.state, 'manual-pinned'); assert.equal(status.actual.associationVerified, true);
  assert.deepEqual(f.calls.rpc, []);
  assert.equal(status.contentChecked, false);
  assert.equal(f.calls.media, 1); assert.equal(f.calls.timeline, 0); assert.deepEqual(await catalogBytes(f), before); untouched(f);
});
test('status uses cached content observations while checking live identity and scoped revision', async t => {
  const f = await appliedFixture(t);
  await f.bridge.store.mutate(catalog => { catalog.bindings[f.binding.id].state = 'ready-final'; catalog.bindings[f.binding.id].appliedContentVersion = 'old-content'; });
  assert.equal((await f.bridge.inspectStatus(f.binding.id)).state, 'stale');
  await f.bridge.store.mutate(catalog => { catalog.bindings[f.binding.id].appliedContentVersion = 'v1'; catalog.artifacts[f.artifact.id].verification = 'bridge-verified'; catalog.artifacts[f.artifact.id].receipt = { runtimeIdentity: 'previous-host' }; });
  f.mh.current.runtimeIdentity = 'current-host';
  f.mh.inspect = () => assert.fail('Status must not build or hash the MotionHarness source');
  assert.equal((await f.bridge.inspectStatus(f.binding.id)).state, 'ready-final');
  const media = f.host.medias[f.binding.resolve.mediaPoolItemId];
  for (const encoded of ['null', '[]', '1', '"text"', '{']) {
    media.metadata['motionharness.bridge'] = encoded; const status = await f.bridge.inspectStatus(f.binding.id);
    assert.equal(status.state, 'failed'); assert.equal(status.actual.associationVerified, false);
  }
  media.metadata['motionharness.bridge'] = JSON.stringify({ schemaVersion: 1, bindingId: f.binding.id, sourceId: f.source.id, artifactId: f.artifact.id });
  f.controls.beforeIdentity = async () => { await f.bridge.store.mutate(catalog => { catalog.bindings[f.binding.id].revision++; }); };
  const conflict = await f.bridge.inspectStatus(f.binding.id); assert.equal(conflict.state, 'failed'); assert.equal(conflict.error.code, 'VERSION_CONFLICT');
  assert(f.calls.media > 0); assert.equal(f.calls.timeline, 0); untouched(f);
});
test('missing source status never contacts Resolve or claims current applied media', async t => {
  const f = await appliedFixture(t); await rm(f.project, { recursive: true }); const status = await f.bridge.inspectStatus(f.binding.id);
  assert.equal(status.state, 'source-missing'); assert.equal(status.error.code, 'SOURCE_MISSING'); assert.equal(f.calls.rpc.length, 0);
  assert.equal(f.calls.media + f.calls.timeline, 0); untouched(f);
});

test('status does not hash a changed video or inspect the MotionHarness project', async t => {
  const f = await appliedFixture(t);
  await import('node:fs/promises').then(fs => fs.writeFile(f.host.medias[f.binding.resolve.mediaPoolItemId].path, 'different bytes'));
  f.mh.inspect = () => assert.fail('status must not prepare source content');
  f.host.mediaUsages = () => assert.fail('status must not read timelines');
  const status = await f.bridge.inspectStatus(f.binding.id);
  assert.equal(status.state, 'manual-pinned');
  assert.equal(status.actual.associationVerified, true);
  assert.equal(status.contentChecked, false);
});
