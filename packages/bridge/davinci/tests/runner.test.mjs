import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execute } from '../dist/runner.js';
import { fixture, spec, adoptFixture } from './helpers.mjs';
import { Store } from '../dist/core/store.js';
import { ResolveAdapter } from '../dist/adapters/resolve.js';
import { Bridge } from '../dist/core/bridge.js';
import { OfxEntry } from '../dist/core/ofx-entry.js';
import { digest } from '../dist/core/hash.js';
const envelope = (f,operation,input={},workspace=f.bridge.store.root) => ({ operation, workspace, input, configRoot:join(f.root,'config'), componentRoot:join(f.root,'component'), cliPath:'/fixture/mh', workerMode:'manual' });

test('task lookup recovers a lost acknowledgement by idempotency key without contacting Resolve', async t => {
  const f = await fixture(t);
  const submitted = await f.bridge.submit('send', {projectPath:f.project,outputSpec:spec,idempotencyKey:'lost-response'});
  const result = await execute(envelope(f,'task',{idempotencyKey:'lost-response'}));
  assert.equal(result.taskId,submitted.taskId); assert.equal(result.phase,'queued');
  assert.equal(result.sidebarHint, undefined);
  await f.bridge.store.mutate(catalog => {
    const job = catalog.jobs[submitted.taskId]; job.phase = 'completed';
    job.results = [{ bindingId: 'binding-fixture', applied: true }];
  });
  const completed = await execute(envelope(f, 'task', { taskId: submitted.taskId }));
  assert.equal(completed.sidebarHint.optional, true);
  assert.match(completed.sidebarHint.steps[0], /特效库/);
  assert.equal(completed.sidebarHint.guideCommand, 'mh bridge davinci sidebar-guide');
  await assert.rejects(execute(envelope(f,'task',{idempotencyKey:'never-submitted'})),{code:'TASK_MISSING'});
});

test('legacy migration validates a copy and never edits the original catalog or resumes old jobs', async t => {
  const f = await fixture(t), adopted = await adoptFixture(f);
  const original = await readFile(f.bridge.store.path('catalog.json'));
  const destination = join(f.root,'new-workspace');
  let request = envelope(f,'migrate',{legacyWorkspace:f.bridge.store.root},destination);
  assert.equal((await execute(request)).applied,false);
  request = {...request,input:{...request.input,apply:true}};
  const applied = await execute(request);assert.equal(applied.applied,true);assert.equal(applied.originalPreserved,true);
  assert.deepEqual(await readFile(f.bridge.store.path('catalog.json')),original);
  const copy = new Store(destination), catalog = await copy.read();
  assert.equal(Object.keys(catalog.jobs).length,0);
  assert.equal(copy.path(catalog.sources[f.source.id].locator),f.project);
  assert.deepEqual(await readFile(copy.artifactPath(catalog.artifacts[adopted.artifact.id].relativePath)),await readFile(f.bridge.store.artifactPath(adopted.artifact.relativePath)));
  assert.equal((await execute(request)).reused,true);
});

test('migration rejects damaged artifacts before registering copied associations', async t => {
  const f=await fixture(t), adopted=await adoptFixture(f), destination=join(f.root,'new-workspace');
  await writeFile(f.bridge.store.artifactPath(adopted.artifact.relativePath),'tampered');
  await assert.rejects(execute(envelope(f,'migrate',{legacyWorkspace:f.bridge.store.root,apply:true},destination)),{code:'ARTIFACT_CHANGED'});
  assert.deepEqual((await new Store(destination).read()).bindings,{});
});

test('a Studio project cannot update another source through its binding id', async t => {
  const f=await fixture(t), other=join(f.root,'other');await mkdir(other);
  await assert.rejects(execute({...envelope(f,'update',{bindingId:f.binding.id,idempotencyKey:'wrong-source'}),projectPath:other}),{code:'VERSION_CONFLICT'});
});

test('native selection proof rejects copied metadata before opening or updating another target', async t => {
  const f = await fixture(t);
  const selection = { projectId: f.binding.resolve.projectId, mediaPoolItemId: 'other-native-media', sourceId: f.source.id, artifactId: 'old-artifact' };
  for (const operation of ['edit', 'update']) await assert.rejects(execute(envelope(f, operation, { bindingId: f.binding.id, selection, idempotencyKey: 'native-selection' })), { code: 'VERSION_CONFLICT' });
  assert.equal(Object.keys((await f.bridge.store.read()).jobs).length, 0);
});

test('repair installation does not switch resources underneath an active bridge task', async t => {
  const f = await fixture(t);
  await f.bridge.submit('send', { projectPath: f.project, outputSpec: spec, idempotencyKey: 'active-install' });
  await assert.rejects(execute(envelope(f, 'install')), { code: 'TASK_BUSY' });
});

test('an unknown send survives Studio reopening and blocks a new key until reconciliation', async t => {
  const f = await fixture(t), request = { projectPath: f.project, outputSpec: spec, idempotencyKey: 'uncertain-send' };
  const queued = await f.bridge.submit('send', request);
  await f.bridge.store.mutate(catalog => { catalog.jobs[queued.taskId].phase = 'outcome-unknown'; });
  const context = envelope(f, 'status'); await mkdir(context.configRoot, { recursive: true });
  await writeFile(join(context.configRoot, 'connection.json'), JSON.stringify({ at: Date.now(), value: { connected: true } }));
  const status = await execute({ ...context, projectPath: f.project });
  assert.equal(status.activeTask.taskId, queued.taskId); assert.equal(status.activeTask.phase, 'outcome-unknown');
  assert.equal(status.entry.menusInstalled, false); assert.equal(status.entry.restoration, 'native-entry-unavailable');
  const retried = await execute(envelope(f, 'send', request)); assert.equal(retried.taskId, queued.taskId); assert.equal(retried.phase, 'outcome-unknown');
  await assert.rejects(execute(envelope(f, 'send', { ...request, idempotencyKey: 'new-key' })), error => error.code === 'APPLY_OUTCOME_UNKNOWN' && error.details.taskId === queued.taskId);
  assert.equal(Object.keys((await f.bridge.store.read()).jobs).length, 1);
});

test('full native selection refuses a changed timeline item before accepting a mutation', async t => {
  const f = await fixture(t), original = ResolveAdapter.prototype.call;
  t.after(() => { ResolveAdapter.prototype.call = original; });
  const selection = { scope: { databaseId: f.binding.resolve.databaseId, projectId: f.binding.resolve.projectId }, timelineId: 'captured-timeline', itemId: 'captured-item', mediaPoolItemId: f.binding.resolve.mediaPoolItemId,
    bindingId: f.binding.id, sourceId: f.source.id };
  ResolveAdapter.prototype.call = async operation => {
    assert.equal(operation, 'entry_target');
    return { ...selection, itemId: 'later-selected-item', metadata: {} };
  };
  await assert.rejects(execute(envelope(f, 'restore', { bindingId: f.binding.id, artifactId: 'old-video', expectedRevision: 1, idempotencyKey: 'changed-entry', selection })), { code: 'VERSION_CONFLICT' });
  assert.equal(Object.keys((await f.bridge.store.read()).jobs).length, 0);
});

test('confirmed entry guards are compared with native state and are never refreshed during submission', async t => {
  const f = await fixture(t), original = ResolveAdapter.prototype.call;
  t.after(() => { ResolveAdapter.prototype.call = original; });
  await f.bridge.store.mutate(catalog => { catalog.bindings[f.binding.id].artifactId = 'current-video'; });
  const selection = { scope: { databaseId: f.binding.resolve.databaseId, projectId: f.binding.resolve.projectId }, timelineId: 'captured-timeline', itemId: 'captured-item', mediaPoolItemId: f.binding.resolve.mediaPoolItemId,
    bindingId: f.binding.id, sourceId: f.source.id, artifactId: 'current-video', expectedMediaFingerprint: 'confirmed-old-state', expectedTimelineFingerprint: 'confirmed-timeline' };
  const operations = [];
  ResolveAdapter.prototype.call = async operation => {
    operations.push(operation);
    if (operation === 'entry_target') return { ...selection, metadata: { 'motionharness.bridge': JSON.stringify({ schemaVersion: 1, bindingId: f.binding.id, sourceId: f.source.id, artifactId: 'current-video' }) } };
    assert.equal(operation, 'media_identity'); return { fingerprint: 'changed-after-human-confirmation' };
  };
  await assert.rejects(execute(envelope(f, 'restore', { bindingId: f.binding.id, artifactId: 'old-video', expectedRevision: 1, idempotencyKey: 'changed-confirmation', selection })), { code: 'VERSION_CONFLICT' });
  assert.deepEqual(operations, ['entry_target', 'media_identity']); assert.equal(Object.keys((await f.bridge.store.read()).jobs).length, 0);
});

test('a lost synchronous relink reply replays its exact receipt without re-reading a subsequently edited timeline', async t => {
  const f = await fixture(t), destination = join(f.root, 'relocated-source'); await mkdir(destination);
  const request = { sourceId: f.source.id, projectPath: destination, expectedRevision: f.source.revision, expectedContentVersion: f.source.observation.contentVersion, idempotencyKey: 'relink-lost-ack' };
  const receipt = await f.bridge.relink(request);
  const original = ResolveAdapter.prototype.call; t.after(() => { ResolveAdapter.prototype.call = original; });
  ResolveAdapter.prototype.call = async () => { throw new Error('A cached receipt must not inspect a changed native timeline'); };
  const selection = { scope: { databaseId: f.binding.resolve.databaseId, projectId: f.binding.resolve.projectId }, timelineId: 'old-timeline', itemId: 'old-item', mediaPoolItemId: f.binding.resolve.mediaPoolItemId,
    bindingId: f.binding.id, sourceId: f.source.id, expectedMediaFingerprint: 'old-media-fingerprint', expectedTimelineFingerprint: 'old-timeline-fingerprint' };
  assert.deepEqual(await execute(envelope(f, 'relink', { ...request, selection })), receipt);
  await assert.rejects(execute(envelope(f, 'relink', { ...request, projectPath: f.project, selection })), { code: 'IDEMPOTENCY_CONFLICT' });
});

test('an accepted native mutation replays its exact task after identity changes without host calls or a new worker', async t => {
  const f = await fixture(t), originalCall = ResolveAdapter.prototype.call, originalSubmit = Bridge.prototype.submit;
  t.after(() => { ResolveAdapter.prototype.call = originalCall; Bridge.prototype.submit = originalSubmit; });
  await f.bridge.store.mutate(catalog => { catalog.bindings[f.binding.id].artifactId = 'current-video'; });
  const selection = { scope: { databaseId: f.binding.resolve.databaseId, projectId: f.binding.resolve.projectId }, timelineId: 'captured-timeline', itemId: 'captured-item', mediaPoolItemId: f.binding.resolve.mediaPoolItemId,
    bindingId: f.binding.id, sourceId: f.source.id, artifactId: 'current-video', expectedMediaFingerprint: 'confirmed-media', expectedTimelineFingerprint: 'confirmed-timeline' };
  ResolveAdapter.prototype.call = async operation => {
    if (operation === 'entry_target') return { ...selection, metadata: { 'motionharness.bridge': JSON.stringify({ schemaVersion: 1, bindingId: f.binding.id, sourceId: f.source.id, artifactId: 'current-video' }) } };
    if (operation === 'media_identity') return { fingerprint: 'confirmed-media' };
    assert.equal(operation, 'timeline'); return { fingerprint: 'confirmed-timeline' };
  };
  // Only the worker is substituted: exercise the real selection validation,
  // normalized submission, durable receipt and acknowledgement paths.
  Bridge.prototype.submit = async function(...args) {
    const submitted = await originalSubmit.apply(this, args);
    await this.store.mutate(catalog => { catalog.jobs[submitted.taskId].phase = 'completed'; });
    return submitted;
  };
  const input = { bindingId: f.binding.id, artifactId: 'historical-video', expectedRevision: 1, idempotencyKey: 'native-lost-ack', selection };
  const accepted = await execute(envelope(f, 'restore', input));
  const receipt = (await f.bridge.store.read()).idempotency[input.idempotencyKey];
  assert.equal(receipt.selectionHash, digest(selection));
  await f.bridge.store.mutate(catalog => { catalog.bindings[f.binding.id].artifactId = 'historical-video'; catalog.bindings[f.binding.id].revision++; });
  ResolveAdapter.prototype.call = async () => { throw new Error('Replay must not touch native state'); };
  Bridge.prototype.submit = async () => { throw new Error('Replay must not submit another job'); };
  const before = await readFile(f.bridge.store.path('catalog.json'));
  const replayed = await execute({ ...envelope(f, 'restore', input), projectPath: f.project });
  assert.equal(replayed.taskId, accepted.taskId); assert.equal(replayed.phase, 'completed');
  assert.deepEqual(await readFile(f.bridge.store.path('catalog.json')), before);
  await assert.rejects(execute(envelope(f, 'restore', { ...input, selection: { ...selection, itemId: 'different-item' } })), { code: 'IDEMPOTENCY_CONFLICT' });
  await assert.rejects(execute(envelope(f, 'restore', { ...input, artifactId: 'different-version' })), { code: 'IDEMPOTENCY_CONFLICT' });
  await assert.rejects(execute(envelope(f, 'apply', input)), { code: 'IDEMPOTENCY_CONFLICT' });
  await assert.rejects(execute({ ...envelope(f, 'restore', input), projectPath: join(f.root, 'another-studio') }), { code: 'VERSION_CONFLICT' });
});

test('an implicit update retry observes its originally frozen binding and never follows a new selection', async t => {
  const f = await fixture(t), original = ResolveAdapter.prototype.call;
  t.after(() => { ResolveAdapter.prototype.call = original; });
  const submitted = await f.bridge.submit('update', { bindingId: f.binding.id, idempotencyKey: 'implicit-target' });
  await f.bridge.store.mutate(catalog => { catalog.jobs[submitted.taskId].phase = 'completed'; });
  ResolveAdapter.prototype.call = async () => { throw new Error('An exact retry must not inspect the current selection'); };
  const result = await execute(envelope(f, 'update', { idempotencyKey: 'implicit-target' }));
  assert.equal(result.taskId, submitted.taskId); assert.equal(result.request.bindingId, f.binding.id);
});

test('replaying an accepted queued request only observes it and does not start another worker', async t => {
  const f = await fixture(t), input = { projectPath: f.project, outputSpec: spec, idempotencyKey: 'queued-replay' };
  const submitted = await f.bridge.submit('send', input), before = await readFile(f.bridge.store.path('catalog.json'));
  const result = await execute(envelope(f, 'send', input));
  assert.equal(result.taskId, submitted.taskId); assert.equal(result.phase, 'queued');
  assert.deepEqual(await readFile(f.bridge.store.path('catalog.json')), before);
});

test('manual runner mode queues work without spawning an unleased worker', async t => {
  const f = await fixture(t), filePath = join(f.root, 'manual-mode.mp4');
  await writeFile(filePath, 'fixture media');
  const request = { sourceId: f.source.id, filePath, outputSpec: spec, policy: 'unverified', idempotencyKey: 'manual-worker' };
  const queued = await execute(envelope(f, 'adopt', request));
  assert.equal(queued.phase, 'queued'); assert.equal(queued.workerPid, undefined);
  assert.equal(Object.keys((await f.bridge.store.read()).artifacts).length, 0);
  await f.bridge.runJob(queued.taskId);
  assert.equal((await f.bridge.job(queued.taskId)).phase, 'completed');
});

test('a production runner cannot queue work without a matching installation lease', async t => {
  const f = await fixture(t);
  for (const workerMode of [undefined, 'unavailable', 'supervised']) {
    await assert.rejects(execute({ ...envelope(f, 'adopt', {
      sourceId: f.source.id, filePath: join(f.root, 'not-read.mp4'), outputSpec: spec, policy: 'unverified',
      idempotencyKey: 'missing-lease-' + String(workerMode),
    }), workerMode }), { code: 'WORKER_LEASE_REQUIRED' });
  }
  assert.deepEqual((await f.bridge.store.read()).jobs, {});
});

test('recover check observes a queued task without a worker lease or a hidden launch', async t => {
  const f = await fixture(t);
  const queued = await f.bridge.submit('send', { projectPath: f.project, outputSpec: spec, idempotencyKey: 'check-only-queued' });
  const before = await readFile(f.bridge.store.path('catalog.json'));
  const checked = await execute({ ...envelope(f, 'recover', { taskId: queued.taskId, action: 'check' }), workerMode: 'unavailable' });
  assert.equal(checked.taskId, queued.taskId); assert.equal(checked.phase, 'queued');
  assert.deepEqual(await readFile(f.bridge.store.path('catalog.json')), before);
});

test('readiness follows a durable task claim and cancellation does not wait for another operation', { timeout: 5000 }, async t => {
  const f = await fixture(t);
  const queued = await f.bridge.submit('adopt', { sourceId: f.source.id, filePath: join(f.root, 'never-read.mp4'), outputSpec: spec, policy: 'unverified', idempotencyKey: 'cancel-waiting' });
  let unlock, acquired, started, calls = 0;
  const gate = new Promise(resolve => { unlock = resolve; }), locked = new Promise(resolve => { acquired = resolve; }), ready = new Promise(resolve => { started = resolve; });
  const held = f.bridge.store.withLock('operations', async () => { acquired(); await gate; });
  await locked;
  f.media.probe = async () => { calls++; throw new Error('Cancelled queued work must not read media'); };
  let running;
  try {
    running = f.bridge.runJob(queued.taskId, started);
    await ready;
    const claimed = (await f.bridge.store.read()).jobs[queued.taskId];
    assert.equal(claimed.phase, 'preparing'); assert.equal(claimed.workerPid, process.pid);
    await f.bridge.cancel(queued.taskId);
    await running;
    assert.equal((await f.bridge.job(queued.taskId)).phase, 'cancelled');
    assert.equal(calls, 0);
  } finally {
    unlock(); await held; await running;
  }
});

test('a cancellation before task claim is acknowledged immediately without starting task work', async t => {
  const f = await fixture(t);
  const queued = await f.bridge.submit('send', { projectPath: f.project, outputSpec: spec, idempotencyKey: 'cancel-before-claim' });
  await f.bridge.cancel(queued.taskId);
  const before = await readFile(f.bridge.store.path('catalog.json'));
  let started = 0;
  await f.bridge.runJob(queued.taskId, () => { started++; });
  assert.equal(started, 1);
  assert.equal((await f.bridge.job(queued.taskId)).phase, 'cancelled');
  assert.deepEqual(await readFile(f.bridge.store.path('catalog.json')), before);
});

test('a verified pre-start failure can resume send, adopt and legacy tasks with their original IDs', async t => {
  const f = await fixture(t);
  const cases = [
    ['send', { projectPath: f.project, outputSpec: spec }],
    ['adopt', { sourceId: f.source.id, filePath: join(f.root, 'not-read.mp4'), outputSpec: spec, policy: 'unverified' }],
    ['legacy-convert', { previewId: 'legacy-preview-00000000-0000-0000-0000-000000000000', expectedPreviewFingerprint: 'fixture-preview' }],
  ];
  f.mh.inspect = async () => { throw new Error('No source/Resolve calls are needed before first startup'); };
  f.host.call = async () => { throw new Error('No source/Resolve calls are needed before first startup'); };
  for (const [operation, input] of cases) {
    const idempotencyKey = 'start-failure-' + operation;
    const queued = await f.bridge.submit(operation, { ...input, idempotencyKey });
    await f.bridge.store.mutate(catalog => {
      const job = catalog.jobs[queued.taskId]; job.phase = 'failed';
      job.error = { code: 'WORKER_START_FAILED', message: 'fixture startup failed', retryable: true, details: { neverStarted: true } };
    });
    const before = await readFile(f.bridge.store.path('catalog.json'));
    const checked = await f.bridge.reconcile(queued.taskId, 'check');
    assert.equal(checked.recovery.canResume, true); assert.equal(checked.phase, 'failed');
    assert.deepEqual(await readFile(f.bridge.store.path('catalog.json')), before);
    const resumed = await f.bridge.reconcile(queued.taskId, 'resume');
    assert.equal(resumed.id, queued.taskId); assert.equal(resumed.phase, 'queued');
    assert.equal((await f.bridge.store.read()).idempotency[idempotencyKey].result.taskId, queued.taskId);
  }
  assert.equal(Object.keys((await f.bridge.store.read()).jobs).length, cases.length);
});

test('a pre-start recovery marker cannot override an existing journal or execution owner', async t => {
  const f = await fixture(t);
  for (const evidence of [{ journal: { apply: { fixture: true } } }, { workerPid: 12345 }, { resolveJobId: 'native-job' }, { results: [{ applied: true }] }]) {
    const queued = await f.bridge.submit('send', { projectPath: f.project, outputSpec: spec, idempotencyKey: JSON.stringify(evidence) });
    await f.bridge.store.mutate(catalog => {
      Object.assign(catalog.jobs[queued.taskId], evidence, { phase: 'failed', error: { code: 'WORKER_START_FAILED', details: { neverStarted: true } } });
    });
    const before = await readFile(f.bridge.store.path('catalog.json'));
    await assert.rejects(f.bridge.reconcile(queued.taskId, 'resume'), { code: 'RECOVERY_CONFLICT' });
    assert.deepEqual(await readFile(f.bridge.store.path('catalog.json')), before);
  }
});

function readOnlyConnections(t) {
  const original = ResolveAdapter.prototype.call, calls = [];
  ResolveAdapter.prototype.call = async function (operation) { calls.push(operation); assert.equal(operation, 'connection'); return { connected: false, reason: 'isolated runner fixture' }; };
  t.after(() => { ResolveAdapter.prototype.call = original; }); return calls;
}
test('mixed-source tasks are observable but cannot be cancelled or resumed from a partial source scope', async t => {
  const f = await fixture(t), other = join(f.root, 'project-b'), unrelated = join(f.root, 'project-c'); await mkdir(other); await mkdir(unrelated);
  const second = await f.bridge.bind({ projectPath: other, resolve: { ...f.binding.resolve, mediaPoolItemId: 'media-b' }, idempotencyKey: 'bind-project-b' });
  const request = { targets: [f.binding, second.binding].map(binding => ({ bindingId: binding.id, expectedRevision: binding.revision, expectedContentVersion: 'v1' })), outputSpec: spec, purpose: 'preview', idempotencyKey: 'mixed-source-task' };
  const submitted = await f.bridge.submit('sync', request), before = await readFile(f.bridge.store.path('catalog.json'));
  const calls = readOnlyConnections(t), scoped = (operation, input, projectPath) => execute({ ...envelope(f, operation, input), projectPath });
  for (const projectPath of [f.project, other]) {
    assert.equal((await scoped('status', {}, projectPath)).activeTask.taskId, submitted.taskId);
    for (const selector of [{ taskId: submitted.taskId }, { idempotencyKey: request.idempotencyKey }]) {
      const task = await scoped('task', selector, projectPath); assert.equal(task.taskId, submitted.taskId); assert.equal(task.request.targets.length, 2);
    }
    await assert.rejects(scoped('cancel', { taskId: submitted.taskId }, projectPath), { code: 'VERSION_CONFLICT' });
    await assert.rejects(scoped('recover', { taskId: submitted.taskId, action: 'resume' }, projectPath), { code: 'VERSION_CONFLICT' });
    await assert.rejects(scoped('sync', request, projectPath), { code: 'VERSION_CONFLICT' });
  }
  await assert.rejects(scoped('task', { taskId: submitted.taskId }, unrelated), { code: 'VERSION_CONFLICT' });
  assert.deepEqual(await readFile(f.bridge.store.path('catalog.json')), before); assert.equal((await f.bridge.job(submitted.taskId)).cancelRequested, false);
  assert(calls.every(operation => operation === 'connection'));
});
test('cancelling a batch is allowed when every target belongs to the current source', async t => {
  const f = await fixture(t), second = await f.bridge.bind({ projectPath: f.project, resolve: { ...f.binding.resolve, mediaPoolItemId: 'second-reference' }, idempotencyKey: 'bind-second-reference' });
  assert.equal(second.source.id, f.source.id);
  const submitted = await f.bridge.submit('sync', { targets: [f.binding, second.binding].map(binding => ({ bindingId: binding.id, expectedRevision: binding.revision, expectedContentVersion: 'v1' })), outputSpec: spec, purpose: 'preview', idempotencyKey: 'same-source-task' });
  readOnlyConnections(t);
  const result = await execute({ ...envelope(f, 'cancel', { taskId: submitted.taskId }), projectPath: f.project });
  assert.equal(result.phase, 'cancelled'); assert.equal(result.cancelRequested, true);
});
test('source render tasks survive selected-binding filters while foreign bindings remain outside the Studio source', async t => {
  const f = await fixture(t), other = join(f.root, 'project-b'); await mkdir(other);
  const second = await f.bridge.bind({ projectPath: other, resolve: { ...f.binding.resolve, mediaPoolItemId: 'media-b' }, idempotencyKey: 'bind-project-b' });
  const rendered = await f.bridge.submit('render', { sourceId: f.source.id, expectedContentVersion: 'v1', outputSpec: spec, purpose: 'preview', idempotencyKey: 'source-render-task' });
  await f.bridge.submit('update', { bindingId: second.binding.id, idempotencyKey: 'foreign-source-update' }); readOnlyConnections(t);
  const scoped = (operation, input) => execute({ ...envelope(f, operation, input), projectPath: f.project });
  for (const filter of [{}, { bindingId: f.binding.id }]) { const status = await scoped('status', filter); assert.equal(status.activeTask.taskId, rendered.taskId); assert.equal((await scoped('task', { taskId: rendered.taskId })).taskId, rendered.taskId); }
  const foreign = await scoped('status', { bindingId: second.binding.id }); assert.equal(foreign.binding, null); assert.equal(foreign.activeTask, null);
});


test('OFX update freezes its path target and guards, then replays after the artifact becomes historical without host calls', async t => {
  const f = await fixture(t), originalResolve = OfxEntry.prototype.resolve, originalHost = ResolveAdapter.prototype.call;
  t.after(() => { OfxEntry.prototype.resolve = originalResolve; ResolveAdapter.prototype.call = originalHost; });
  const ofxSource = { path: join(f.root, 'clicked-current.mov') };
  const target = { bindingId: f.binding.id, sourceId: f.source.id, artifactId: 'clicked-artifact', expectedRevision: 1, expectedMediaFingerprint: 'clicked-media' };
  let resolveCalls = 0;
  OfxEntry.prototype.resolve = async input => { resolveCalls++; assert.deepEqual(input, ofxSource); return target; };
  ResolveAdapter.prototype.call = async () => { throw new Error('OFX runner must not follow the current UI selection'); };
  const request = { ofxSource, idempotencyKey: 'ofx-lost-response' };
  const accepted = await execute(envelope(f, 'update', request));
  assert.equal(resolveCalls, 1); assert.equal(accepted.request.bindingId, target.bindingId);
  assert.equal(accepted.request.expectedRevision, target.expectedRevision);
  assert.equal(accepted.request.expectedMediaFingerprint, target.expectedMediaFingerprint);
  assert.equal(accepted.request.ofxSource, undefined);
  assert.equal((await f.bridge.store.read()).idempotency[request.idempotencyKey].selectionHash, digest({ ofxSource }));
  await f.bridge.store.mutate(catalog => {
    catalog.jobs[accepted.taskId].phase = 'completed';
    catalog.bindings[f.binding.id].artifactId = 'new-artifact'; catalog.bindings[f.binding.id].revision++;
  });
  OfxEntry.prototype.resolve = async () => { throw new Error('The accepted path is historical; replay must not resolve it again'); };
  const before = await readFile(f.bridge.store.path('catalog.json'));
  const replayed = await execute(envelope(f, 'update', request));
  assert.equal(replayed.taskId, accepted.taskId); assert.equal(replayed.phase, 'completed');
  assert.deepEqual(await readFile(f.bridge.store.path('catalog.json')), before);
  for (const changes of [
    { ofxSource: { path: join(f.root, 'another.mov') } }, { bindingId: 'persistent-other-binding' },
    { expectedRevision: 2 }, { expectedMediaFingerprint: 'later-media' }, { expectedContentVersion: 'different-content' },
    { outputSpec: spec },
  ]) await assert.rejects(execute(envelope(f, 'update', { ...request, ...changes })), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.equal(Object.keys((await f.bridge.store.read()).jobs).length, 1);
});

test('OFX runner refuses stale explicit targets and guards before creating any job', async t => {
  const f = await fixture(t), originalResolve = OfxEntry.prototype.resolve;
  t.after(() => { OfxEntry.prototype.resolve = originalResolve; });
  OfxEntry.prototype.resolve = async () => ({ bindingId: f.binding.id, sourceId: f.source.id, artifactId: 'clicked-artifact', expectedRevision: 1, expectedMediaFingerprint: 'clicked-media' });
  const request = { ofxSource: { path: join(f.root, 'clicked-current.mov') }, idempotencyKey: 'ofx-changed' };
  for (const changed of [{ bindingId: 'persistent-other-binding' }, { sourceId: 'other-source' }, { expectedRevision: 2 }, { expectedMediaFingerprint: 'other-media' }]) {
    await assert.rejects(execute(envelope(f, 'update', { ...request, ...changed })), { code: 'VERSION_CONFLICT' });
  }
  assert.deepEqual((await f.bridge.store.read()).jobs, {});
});

test('OFX edit and status use the clicked source without following the later native selection', async t => {
  const f = await fixture(t), originalResolve = OfxEntry.prototype.resolve, originalOpen = Bridge.prototype.openStudio, originalHost = ResolveAdapter.prototype.call;
  t.after(() => { OfxEntry.prototype.resolve = originalResolve; Bridge.prototype.openStudio = originalOpen; ResolveAdapter.prototype.call = originalHost; });
  const ofxSource = { path: join(f.root, 'clicked-current.mov') }, opened = [];
  OfxEntry.prototype.resolve = async input => {
    assert.deepEqual(input, ofxSource);
    return { bindingId: f.binding.id, sourceId: f.source.id, artifactId: 'clicked-artifact', expectedRevision: 1, expectedMediaFingerprint: 'clicked-media' };
  };
  Bridge.prototype.openStudio = async sourceId => { opened.push(sourceId); };
  ResolveAdapter.prototype.call = async operation => { assert.equal(operation, 'connection'); return { connected: true }; };
  const edited = await execute(envelope(f, 'edit', { ofxSource }));
  assert.equal(edited.sourceId, f.source.id); assert.deepEqual(opened, [f.source.id]);
  const status = await execute(envelope(f, 'status', { ofxSource }));
  assert.equal(status.binding.id, f.binding.id); assert.equal(status.activeTask, null);
  assert.deepEqual((await f.bridge.store.read()).jobs, {});
});

test('OFX snapshots cannot mix with selection or reach other commands, including existing receipts', async t => {
  const f = await fixture(t), originalResolve = OfxEntry.prototype.resolve;
  t.after(() => { OfxEntry.prototype.resolve = originalResolve; });
  OfxEntry.prototype.resolve = async () => { throw new Error('Invalid snapshot must fail before native resolution'); };
  const ofxSource = { path: join(f.root, 'clicked-current.mov') };
  for (const operation of ['task', 'selection', 'send', 'relink', 'entry-prepare', 'restore', 'doctor']) {
    await assert.rejects(execute(envelope(f, operation, { ofxSource })), { code: 'INVALID_REQUEST' });
  }
  for (const operation of ['edit', 'update', 'status', 'entry-inspect']) {
    await assert.rejects(execute(envelope(f, operation, { ofxSource, selection: {} })), { code: 'INVALID_REQUEST' });
    for (const invalid of [{ path: 'relative.mov' }, { path: '' }, { path: '/invalid\0.mov' }, { path: ofxSource.path, bindingId: 'copied' }]) {
      await assert.rejects(execute(envelope(f, operation, { ofxSource: invalid })));
    }
  }
  const submitted = await f.bridge.submit('update', { bindingId: f.binding.id, idempotencyKey: 'ordinary-update' });
  await assert.rejects(execute(envelope(f, 'update', { ofxSource, idempotencyKey: 'ordinary-update' })), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.equal(Object.keys((await f.bridge.store.read()).jobs).length, 1);
  assert.equal((await f.bridge.job(submitted.taskId)).phase, 'queued');
});
