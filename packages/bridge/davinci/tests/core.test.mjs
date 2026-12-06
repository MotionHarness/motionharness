import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { BridgeError } from '../dist/core/errors.js';
import { nativeTimelineFrames } from '../dist/core/bridge.js';
import { digest } from '../dist/core/hash.js';
import { fixture, spec, scope, syncRequest, adoptFixture, observation } from './helpers.mjs';

test('atomic catalog serializes concurrent writers and rejects malformed existing state', async t => {
  const f = await fixture(t), before = (await f.bridge.store.read()).revision;
  await Promise.all(Array.from({ length: 25 }, () => f.bridge.store.mutate(() => undefined)));
  assert.equal((await f.bridge.store.read()).revision, before + 25);
  await writeFile(f.bridge.store.path('catalog.json'), '{broken');
  await assert.rejects(f.bridge.initialize());
  assert.equal(await readFile(f.bridge.store.path('catalog.json'), 'utf8'), '{broken');
});
test('same idempotency key returns the original task and different parameters conflict', async t => {
  const f = await fixture(t), request = syncRequest(f.binding);
  const one = await f.bridge.submit('sync', request), two = await f.bridge.submit('sync', request);
  assert.equal(one.taskId, two.taskId);
  await assert.rejects(f.bridge.submit('sync', { ...request, purpose: 'final' }), { code: 'IDEMPOTENCY_CONFLICT' });
});
test('same names at different paths retain distinct source identities; Studio URLs never persist', async t => {
  const f = await fixture(t), second = join(f.root, 'another'); await mkdir(second);
  const bound = await f.bridge.bind({ projectPath: second, name: '同名工程', idempotencyKey: 'second' });
  assert.notEqual(f.source.id, bound.source.id);
  await f.bridge.openStudio(bound.source.id); assert.deepEqual(f.mh.openCalls, [second]);
  assert.equal((await readFile(f.bridge.store.path('catalog.json'), 'utf8')).includes('temporary-session'), false);
});
test('manual adoption copies an immutable version without claiming latest source content', async t => {
  const f = await fixture(t), { artifact, job } = await adoptFixture(f);
  assert.equal(job.phase, 'completed'); assert.equal(artifact.verification, 'unverified'); assert.equal(artifact.contentVersion, undefined);
  await writeFile(join(f.root, 'manual.mp4'), 'changed-after-adoption');
  assert.equal(await readFile(f.bridge.store.artifactPath(artifact.relativePath), 'utf8'), 'fake-manual-file');
  const fixed = await adoptFixture(f, 'manual-pinned', 'pin'); assert.equal(fixed.artifact.verification, 'manual-pinned');
  assert.throws(() => f.bridge.store.artifactPath('../outside.mp4'), { code: 'INVALID_ARTIFACT_PATH' });
});
test('failed MP4 validation never registers an artifact or changes the old binding', async t => {
  const f = await fixture(t); f.media.probe = async () => { throw new BridgeError('INVALID_MEDIA', 'corrupt'); };
  const request = { sourceId: f.source.id, filePath: join(f.root, 'broken.mp4'), outputSpec: spec, policy: 'unverified', idempotencyKey: 'broken' };
  await writeFile(request.filePath, 'not-video');
  const task = await f.bridge.submit('adopt', request); await f.bridge.runJob(task.taskId);
  assert.equal((await f.bridge.job(task.taskId)).phase, 'failed');
  assert.equal(Object.keys((await f.bridge.store.read()).artifacts).length, 0);
  assert.equal((await f.bridge.store.read()).bindings[f.binding.id].revision, 1);
});
test('insert returns actual scoped IDs and exact nonzero half-open frame range', async t => {
  const f = await fixture(t), { artifact } = await adoptFixture(f, 'manual-pinned');
  const insert = f.host.insert.bind(f.host);
  f.host.insert = async input => {
    assert.equal(input.intrinsic, undefined);
    assert.equal(JSON.parse(input.metadata['motionharness.bridge']).sourceId, f.source.id);
    return insert(input);
  };
  const request = { sourceId: f.source.id, artifactId: artifact.id, scope, timelineId: 'timeline-fixture', expectedTimelineFingerprint: 'timeline-v1', track: 2, recordFrame: 86410, sourceIn: 2, sourceOut: 20, idempotencyKey: 'insert' };
  const task = await f.bridge.submit('insert', request); await f.bridge.runJob(task.taskId);
  const job = await f.bridge.job(task.taskId); assert.equal(job.phase, 'completed');
  assert.equal(job.results[0].item.startFrame, 86410); assert.equal(job.results[0].item.endFrame, 86428);
  assert.equal((await f.bridge.store.read()).bindings[job.results[0].bindingId].state, 'manual-pinned');
  await f.bridge.runJob(task.taskId); assert.equal(f.host.insertCalls, 1);
});
test('ambiguous insertion persists recovery identity and never repeats host creation', async t => {
  const f = await fixture(t), { artifact } = await adoptFixture(f); f.host.failInsert = true;
  const request = { sourceId: f.source.id, artifactId: artifact.id, scope, timelineId: 'timeline-fixture', expectedTimelineFingerprint: 'timeline-v1', track: 1, recordFrame: 86410, sourceIn: 0, sourceOut: 20, idempotencyKey: 'ambiguous' };
  const task = await f.bridge.submit('insert', request); await f.bridge.runJob(task.taskId);
  const job = await f.bridge.job(task.taskId); assert.equal(job.phase, 'outcome-unknown'); assert.ok(job.results[0].bindingId);
  await f.bridge.runJob(task.taskId); assert.equal(f.host.insertCalls, 1);
});
test('inserting a shared artifact reuses the binding and media identity', async t => {
  const f = await fixture(t), { artifact } = await adoptFixture(f);
  const request = { sourceId: f.source.id, artifactId: artifact.id, scope, timelineId: 'timeline-fixture', expectedTimelineFingerprint: 'timeline-v1', track: 1, recordFrame: 86410, sourceIn: 0, sourceOut: 20, idempotencyKey: 'shared-first' };
  const first = await f.bridge.submit('insert', request); await f.bridge.runJob(first.taskId);
  const second = await f.bridge.submit('insert', { ...request, recordFrame: 86440, idempotencyKey: 'shared-second' }); await f.bridge.runJob(second.taskId);
  const a = (await f.bridge.job(first.taskId)).results[0], b = (await f.bridge.job(second.taskId)).results[0];
  assert.equal(a.bindingId, b.bindingId); assert.equal(b.actual.uses.length, 2);
  assert.equal((await f.bridge.store.read()).bindings[a.bindingId].revision, 2);
});
test('manual backfill applies a verified file and retains its unknown source version', async t => {
  const f = await fixture(t), { artifact } = await adoptFixture(f);
  const request = { bindingId: f.binding.id, artifactId: artifact.id, expectedRevision: 1, idempotencyKey: 'apply-manual' };
  const task = await f.bridge.submit('apply', request); await f.bridge.runJob(task.taskId);
  const job = await f.bridge.job(task.taskId); assert.equal(job.phase, 'completed'); assert.equal(job.results[0].state, 'version-unverified');
  const bound = (await f.bridge.store.read()).bindings[f.binding.id]; assert.equal(bound.revision, 2); assert.equal(bound.appliedContentVersion, undefined);
  const retry = await f.bridge.submit('apply', request); await f.bridge.runJob(retry.taskId); assert.equal(f.host.replaceCalls, 1);
});
test('manual backfill rejects mismatched media specs before touching Resolve', async t => {
  const f = await fixture(t), { artifact } = await adoptFixture(f);
  f.host.medias['media-fixture'] = await f.host.media(scope, 'media-fixture'); f.host.medias['media-fixture'].clipProperties.Frames = 29;
  const task = await f.bridge.submit('apply', { bindingId: f.binding.id, artifactId: artifact.id, expectedRevision: 1, idempotencyKey: 'bad-spec' });
  await f.bridge.runJob(task.taskId); const job = await f.bridge.job(task.taskId);
  assert.equal(job.phase, 'failed'); assert.equal(job.error.code, 'OUTPUT_SPEC_MISMATCH'); assert.equal(f.host.replaceCalls, 0);
});
test('manual backfill rejects unknown original audio state without replacing the file', async t => {
  const f = await fixture(t), { artifact } = await adoptFixture(f);
  f.host.medias['media-fixture'] = await f.host.media(scope, 'media-fixture'); f.host.medias['media-fixture'].clipProperties['Audio Ch'] = '';
  const task = await f.bridge.submit('apply', { bindingId: f.binding.id, artifactId: artifact.id, expectedRevision: 1, idempotencyKey: 'unknown-audio' });
  await f.bridge.runJob(task.taskId); const job = await f.bridge.job(task.taskId);
  assert.equal(job.phase, 'failed'); assert.equal(job.error.code, 'AUDIO_UNSUPPORTED'); assert.equal(f.host.replaceCalls, 0);
});
test('an explicit host guard rejection is failed rather than outcome-unknown', async t => {
  const f = await fixture(t), { artifact } = await adoptFixture(f);
  f.host.replace = async () => { throw new BridgeError('PLAYBACK_POLICY_UNVERIFIED', 'cache guard'); };
  const task = await f.bridge.submit('apply', { bindingId: f.binding.id, artifactId: artifact.id, expectedRevision: 1, idempotencyKey: 'guard' });
  await f.bridge.runJob(task.taskId); assert.equal((await f.bridge.job(task.taskId)).phase, 'failed');
});
test('sync validates and reads back a new version without upgrading to ready-final', async t => {
  const f = await fixture(t), task = await f.bridge.submit('sync', syncRequest(f.binding));
  await f.bridge.runJob(task.taskId); const job = await f.bridge.job(task.taskId);
  assert.equal(job.phase, 'completed'); assert.equal(f.host.replaceCalls, 1); assert.equal(f.mh.renderCalls, 1);
  const applied = (await f.bridge.store.read()).bindings[f.binding.id];
  assert.equal(applied.state, 'ready-preview'); assert.equal(applied.revision, 2); assert.equal(applied.appliedContentVersion, 'v1');
  assert.equal((await f.bridge.inspect(undefined, applied.id)).state, 'ready-preview');
  f.mh.current.contentVersion = 'v2';
  const status = await f.bridge.inspect(undefined, applied.id);
  assert.equal(status.state, 'ready-preview'); assert.equal(status.contentChecked, false);
});
test('source conflicts and audio block before rendering', async t => {
  for (const mode of ['conflict', 'audio']) {
    const f = await fixture(t);
    if (mode === 'conflict') f.mh.current.contentVersion = 'changed';
    if (mode === 'audio') f.mh.current.audioPresent = true;
    if (mode === 'nested') f.host.medias['media-fixture'] = { ...(await f.host.media(scope, 'media-fixture')), usageScanComplete: false };
    const task = await f.bridge.submit('sync', syncRequest(f.binding)); await f.bridge.runJob(task.taskId);
    assert.equal((await f.bridge.job(task.taskId)).phase, 'failed'); assert.equal(f.mh.renderCalls, 0); assert.equal(f.host.replaceCalls, 0);
  }
});
test('missing historical bytes do not block status but cannot be restored', async t => {
  const f = await fixture(t), task = await f.bridge.submit('sync', syncRequest(f.binding));
  await f.bridge.runJob(task.taskId);
  const catalog = await f.bridge.store.read(), artifact = catalog.artifacts[catalog.bindings[f.binding.id].artifactId];
  await rm(f.bridge.store.artifactPath(artifact.relativePath));
  const checked = await f.bridge.inspect(undefined, f.binding.id);
  assert.equal(checked.state, 'ready-preview'); assert.equal(checked.contentChecked, false);
  const binding = catalog.bindings[f.binding.id];
  const restore = await f.bridge.submit('restore', { bindingId: binding.id, artifactId: artifact.id, expectedRevision: binding.revision, idempotencyKey: 'missing-history' });
  await f.bridge.runJob(restore.taskId);
  assert.equal((await f.bridge.job(restore.taskId)).error.code, 'ARTIFACT_CHANGED');
});
test('content changed while rendering leaves old valid media in place', async t => {
  const f = await fixture(t); f.mh.onRender = async output => { await writeFile(output, 'unit-test-result'); f.mh.current.contentVersion = 'changed-during-render'; };
  const task = await f.bridge.submit('sync', syncRequest(f.binding)); await f.bridge.runJob(task.taskId);
  assert.equal((await f.bridge.job(task.taskId)).error.code, 'VERSION_CONFLICT'); assert.equal(f.host.replaceCalls, 0);
  assert.equal((await f.bridge.store.read()).bindings[f.binding.id].artifactId, undefined);
});
test('queue cancellation is final; rendering cancellation reaches only owned operation', async t => {
  const f = await fixture(t), queued = await f.bridge.submit('sync', syncRequest(f.binding));
  await f.bridge.cancel(queued.taskId); await f.bridge.runJob(queued.taskId); assert.equal(f.mh.renderCalls, 0);
  const next = await f.bridge.submit('sync', syncRequest(f.binding, 'render-cancel'));
  f.mh.onRender = (_output, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new BridgeError('CANCELLED', 'owned cancellation')), { once: true });
    void f.bridge.cancel(next.taskId);
  });
  await f.bridge.runJob(next.taskId); assert.equal((await f.bridge.job(next.taskId)).phase, 'cancelled'); assert.equal(f.host.replaceCalls, 0);
});
test('cancellation after host application reports the completed modification', async t => {
  const f = await fixture(t), task = await f.bridge.submit('sync', syncRequest(f.binding));
  f.host.afterReplace = () => f.bridge.cancel(task.taskId);
  await f.bridge.runJob(task.taskId); const job = await f.bridge.job(task.taskId);
  assert.equal(job.phase, 'completed'); assert.equal(job.cancelRequested, true); assert.equal(job.results.at(-1).applied, true);
});
test('partial batch preserves successful receipts and leaves later host failure unknown', async t => {
  const f = await fixture(t), second = await f.bridge.bind({ projectPath: f.project, resolve: { ...scope, mediaPoolItemId: 'media-second' }, idempotencyKey: 'bind-second' });
  f.host.failOnReplace = 2;
  const request = syncRequest(f.binding); request.targets.push({ bindingId: second.binding.id, expectedRevision: 1, expectedContentVersion: 'v1' });
  const task = await f.bridge.submit('sync', request); await f.bridge.runJob(task.taskId);
  const job = await f.bridge.job(task.taskId); assert.equal(job.phase, 'outcome-unknown'); assert.ok(job.results.some(r => r.bindingId === f.binding.id && r.applied));
  const c = await f.bridge.store.read(); assert.equal(c.bindings[f.binding.id].revision, 2); assert.equal(c.bindings[second.binding.id].revision, 1);
});
test('dead worker is outcome-unknown and preflight never issues a false complete receipt', async t => {
  const f = await fixture(t), task = await f.bridge.submit('sync', syncRequest(f.binding));
  await f.bridge.store.mutate(c => { c.jobs[task.taskId].phase = 'applying'; });
  assert.equal((await f.bridge.job(task.taskId)).phase, 'outcome-unknown');
  const preflight = await f.bridge.preflight(scope, 'timeline-fixture'); assert.equal(preflight.ready, false); assert.equal(preflight.complete, false); assert.equal(preflight.receipt, null);
});
test('relocation preserves source identity, detects mismatched content and supports moved workspaces', async t => {
  const f = await fixture(t), path = join(f.root, 'moved-project'); await rename(f.project, path);
  await assert.rejects(f.bridge.relink({ sourceId: f.source.id, projectPath: path, expectedRevision: 1, expectedContentVersion: 'wrong', idempotencyKey: 'bad-relink' }), { code: 'VERSION_CONFLICT' });
  const result = await f.bridge.relink({ sourceId: f.source.id, projectPath: path, expectedRevision: 1, expectedContentVersion: 'v1', idempotencyKey: 'good-relink' });
  assert.equal(result.source.id, f.source.id); assert.equal(result.source.revision, 2); assert.equal(f.bridge.store.path(result.source.locator), path);
});

test('send acknowledges a durable task before inspecting, then uses ordinary media and records insertion recovery input', async t => {
  const f = await fixture(t);
  f.host.call = async operation => { assert.equal(operation, 'target'); return { scope, timelineId: f.host.timelineData.timelineId, recordFrame: 86400 }; };
  const submitted = await f.bridge.submit('send', { projectPath: f.project, outputSpec: spec, idempotencyKey: 'send-human' });
  assert.equal(submitted.phase, 'queued'); assert.equal(f.mh.renderCalls, 0); assert.equal(f.host.insertCalls, 0);
  await f.bridge.runJob(submitted.taskId);
  const job = await f.bridge.job(submitted.taskId);
  assert.equal(job.phase, 'completed', JSON.stringify(job.error)); assert.equal(f.host.insertCalls, 1);
  assert.equal(job.journal.insertRequest.sourceOut, spec.frameCount);
  assert.equal(job.results[0].item.intrinsicEntry, undefined);
});

test('send refuses a timeline changed during rendering before inserting a clip', async t => {
  const f = await fixture(t);
  f.host.call = async () => ({ scope, timelineId: f.host.timelineData.timelineId, recordFrame: 86400 });
  f.mh.onRender = async output => { await writeFile(output, 'fake-media'); f.host.timelineData.fingerprint = 'another-cut'; return {}; };
  const submitted = await f.bridge.submit('send', { projectPath: f.project, outputSpec: spec, idempotencyKey: 'send-conflict' });
  await f.bridge.runJob(submitted.taskId); const job = await f.bridge.job(submitted.taskId);
  assert.equal(job.phase, 'failed'); assert.equal(job.error.code, 'VERSION_CONFLICT'); assert.equal(f.host.insertCalls, 0);
});

test('send recovery reuses an imported version and its frozen target after an owned track was created', async t => {
  const f = await fixture(t);
  f.host.call = async () => ({ scope, timelineId: f.host.timelineData.timelineId, recordFrame: 86400 });
  const insert = f.host.insert.bind(f.host); let interrupted = false, initialBinding;
  f.host.insert = async input => {
    if (interrupted) return insert(input);
    interrupted = true; initialBinding = JSON.parse(input.metadata['motionharness.bridge']).bindingId;
    f.host.timelineData.fingerprint = 'with-owned-empty-track';
    f.host.medias['media-created'] = { ...(await f.host.media(scope, 'media-created')), path: input.filePath, metadata: {}, uses: [] };
    await mkdir(dirname(input.nativeJournal), { recursive: true });
    await writeFile(input.nativeJournal, JSON.stringify({ schemaVersion: 1, token: input.nativeToken, stage: 'imported', scope,
      timelineId: input.timelineId, metadata: input.metadata, originalFingerprint: input.expectedTimelineFingerprint, timelineFingerprint: f.host.timelineData.fingerprint }));
    throw new BridgeError('APPLY_OUTCOME_UNKNOWN', 'Imported before a later native property was rejected');
  };
  f.host.findBinding = async () => null;
  f.host.findImport = async () => structuredClone(f.host.medias['media-created']);
  f.host.bind = async (_scope, id, metadata) => { f.host.medias[id].metadata = metadata; return structuredClone(f.host.medias[id]); };
  const task = await f.bridge.submit('send', { projectPath: f.project, outputSpec: spec, idempotencyKey: 'recover-import' });
  await f.bridge.runJob(task.taskId); assert.equal((await f.bridge.job(task.taskId)).phase, 'outcome-unknown');
  f.host.call = async () => { throw new Error('Recovery must not read a new current target'); };
  await f.bridge.reconcile(task.taskId, 'resume'); await f.bridge.runJob(task.taskId);
  const recovered = await f.bridge.job(task.taskId);
  assert.equal(recovered.phase, 'completed', JSON.stringify(recovered.error)); assert.equal(f.mh.renderCalls, 1);
  assert.equal(recovered.results[0].bindingId, initialBinding); assert.equal(recovered.results[0].item.startFrame, 86400);
  assert.equal(Object.keys((await f.bridge.store.read()).artifacts).length, 1);
});

test('new renders may use a different output canvas while update retains the original source settings contract', async t => {
  for (const setting of ['width', 'height', 'fps', 'duration']) {
    const f = await fixture(t), custom = { ...spec, width: 3840, height: 2160 };
    f.host.call = async () => ({ scope, timelineId: f.host.timelineData.timelineId, recordFrame: 86400 });
    const sent = await f.bridge.submit('send', { projectPath: f.project, outputSpec: custom, idempotencyKey: `custom-send-${setting}` });
    await f.bridge.runJob(sent.taskId);
    const before = await f.bridge.job(sent.taskId);
    assert.equal(before.phase, 'completed', JSON.stringify(before.error));
    const bindingId = before.results[0].bindingId, previous = (await f.bridge.store.read()).bindings[bindingId];
    const artifact = (await f.bridge.store.read()).artifacts[previous.artifactId];
    assert.equal(artifact.spec.width, 3840); assert.equal(artifact.receipt.before.settings.width, 1920);
    f.mh.current.settings[setting] += 1;
    f.mh.current.contentVersion = 'new-source-spec';
    const update = await f.bridge.submit('update', { bindingId, idempotencyKey: `changed-${setting}` });
    await f.bridge.runJob(update.taskId);
    const rejected = await f.bridge.job(update.taskId);
    assert.equal(rejected.phase, 'failed'); assert.equal(rejected.error.code, 'OUTPUT_SPEC_MISMATCH');
    assert.equal(f.mh.renderCalls, 1); assert.equal(f.host.replaceCalls, 0);
    assert.equal((await f.bridge.store.read()).bindings[bindingId].artifactId, previous.artifactId);
  }
});

test('source defaults to the public project title and insertion passes that name to the native adapter', async t => {
  const f = await fixture(t), directory = join(f.root, 'new-project'); await mkdir(directory);
  f.mh.current.projectTitle = '可辨认的动效工程';
  const bound = await f.bridge.bind({ projectPath: directory, idempotencyKey: 'title-bind' });
  assert.equal(bound.source.name, '可辨认的动效工程');
  f.host.call = async () => ({ scope, timelineId: f.host.timelineData.timelineId, recordFrame: 86400 });
  const originalInsert = f.host.insert.bind(f.host); let actualName;
  f.host.insert = input => { actualName = input.sourceName; return originalInsert(input); };
  const sent = await f.bridge.submit('send', { projectPath: directory, outputSpec: spec, idempotencyKey: 'named-send' });
  await f.bridge.runJob(sent.taskId);
  assert.equal((await f.bridge.job(sent.taskId)).phase, 'completed'); assert.equal(actualName, '可辨认的动效工程');
});

test('29.97 input uses the normalized rational rate for source start and frame count', async t => {
  const f = await fixture(t);
  f.host.call = async () => ({ scope, timelineId: f.host.timelineData.timelineId, recordFrame: 86400 });
  const task = await f.bridge.submit('send', { projectPath: f.project, export: { fps: 29.97, start: 1.001, duration: 1.001 }, idempotencyKey: 'fractional-start' });
  await f.bridge.runJob(task.taskId); const result = await f.bridge.job(task.taskId);
  assert.equal(result.phase, 'completed', JSON.stringify(result.error));
  const artifact = (await f.bridge.store.read()).artifacts[result.results[0].artifactId];
  assert.deepEqual(artifact.spec.fps, { num: 30000, den: 1001 });
  assert.equal(artifact.spec.startFrame, 30); assert.equal(artifact.spec.frameCount, 30);
});

test('mixed frame rates use native floor spans and track occupancy in timeline frames', async t => {
  assert.equal(nativeTimelineFrames(25, { num: 25, den: 1 }, { num: 30, den: 1 }), 30);
  assert.equal(nativeTimelineFrames(30, { num: 30, den: 1 }, { num: 30000, den: 1001 }), 29);
  assert.equal(nativeTimelineFrames(15, { num: 25, den: 1 }, { num: 30000, den: 1001 }), 17);
  const f = await fixture(t); f.host.timelineData.fps = { num: 30, den: 1 };
  f.host.timelineData.items = [{ id: 'footage', track: 1, startFrame: 86426, endFrame: 86500, unsupported: [] }];
  f.host.call = async () => ({ scope, timelineId: f.host.timelineData.timelineId, recordFrame: 86400 });
  const task = await f.bridge.submit('send', { projectPath: f.project, outputSpec: { ...spec, fps: { num: 25, den: 1 }, frameCount: 25 }, idempotencyKey: 'mixed-fps-gap' });
  await f.bridge.runJob(task.taskId); const result = await f.bridge.job(task.taskId);
  assert.equal(result.phase, 'completed', JSON.stringify(result.error)); assert.equal(result.results[0].item.track, 2);
  assert.equal(result.results[0].item.endFrame, 86430);
});

test('an independent instance copies editable source and video while retaining every other media reference', async t => {
  const f = await fixture(t); f.host.timelineData.fps = { num: 30, den: 1 };
  Object.assign(f.mh.current, { coverage: 'public-package-v1', runtimeIdentity: 'fixture-runtime', packageEvidence: { scheme: 'public-vmg-v1', contentHash: 'source-content', documentHash: 'document-content', fileCount: 1 } });
  f.mh.pack = async (_source, output) => writeFile(output, 'public-source-package');
  f.mh.unpack = async (_archive, directory) => { await mkdir(directory); await writeFile(join(directory, 'source-preserved.txt'), 'editable original'); };
  f.host.call = async () => ({ scope, timelineId: f.host.timelineData.timelineId, recordFrame: 86400 });
  const sent = await f.bridge.submit('send', { projectPath: f.project, outputSpec: { ...spec, fps: { num: 30, den: 1 } }, idempotencyKey: 'instance-source' });
  await f.bridge.runJob(sent.taskId); const initial = await f.bridge.job(sent.taskId);
  assert.equal(initial.phase, 'completed', JSON.stringify(initial.error));
  const original = (await f.bridge.store.read()).bindings[initial.results[0].bindingId], media = f.host.medias['media-created'];
  const target = media.uses[0], other = { ...target, id: 'other-reference', track: 2 };
  media.uses.push(other); media.clipProperties.FPS = 30;
  const unchanged = structuredClone(other), originalPath = media.path;
  f.host.call = async (operation, params) => {
    assert.equal(operation, 'duplicate_instance'); assert.equal(params.itemId, target.id); assert.notEqual(params.newFilePath, originalPath);
    const item = { ...target, mediaPoolItemId: 'independent-media' };
    return { item, media: { ...media, mediaPoolItemId: item.mediaPoolItemId, path: params.newFilePath, uses: [item], metadata: params.newMetadata, fingerprint: 'independent-version' },
      oldMedia: { ...media, uses: [other], fingerprint: 'old-with-one-less-reference' }, unchangedOtherUses: true };
  };
  const request = { bindingId: original.id, expectedRevision: original.revision, timelineId: target.timelineId, itemId: target.id,
    expectedMediaFingerprint: media.fingerprint, expectedTimelineFingerprint: f.host.timelineData.fingerprint, projectPath: join(f.root, 'editable-copy'), expectedContentVersion: 'v1', idempotencyKey: 'one-instance' };
  const task = await f.bridge.submit('duplicate', request); await f.bridge.runJob(task.taskId);
  const result = await f.bridge.job(task.taskId); assert.equal(result.phase, 'completed', JSON.stringify(result.error));
  const catalog = await f.bridge.store.read(), detached = catalog.bindings[result.results[0].bindingId];
  assert.notEqual(detached.sourceId, original.sourceId); assert.equal(detached.resolve.mediaPoolItemId, 'independent-media');
  assert.deepEqual(catalog.bindings[original.id].lastReadback.uses, [unchanged]); assert.equal(catalog.bindings[original.id].lastReadback.path, originalPath);
  assert.equal(await readFile(join(f.root, 'editable-copy/source-preserved.txt'), 'utf8'), 'editable original');
  assert.equal(catalog.artifacts[detached.artifactId].sha256, catalog.artifacts[original.artifactId].sha256);
  assert.equal(catalog.artifacts[detached.artifactId].copiedFrom.artifactId, original.artifactId); assert.equal(f.mh.renderCalls, 1);
});

test('explicit restore can apply a historical same-spec artifact while preserving the current source', async t => {
  const f = await fixture(t);
  let submitted = await f.bridge.submit('sync', syncRequest(f.binding, 'first'));
  await f.bridge.runJob(submitted.taskId);
  const first = await f.bridge.job(submitted.taskId), artifactId = first.results[0].artifactId;
  let current = (await f.bridge.store.read()).bindings[f.binding.id];
  f.mh.current = observation('v2');
  submitted = await f.bridge.submit('sync', syncRequest(current, 'second', 'v2'));
  await f.bridge.runJob(submitted.taskId);
  current = (await f.bridge.store.read()).bindings[f.binding.id];
  submitted = await f.bridge.submit('restore', { bindingId: current.id, artifactId, expectedRevision: current.revision, idempotencyKey: 'restore-first' });
  await f.bridge.runJob(submitted.taskId); const restored = await f.bridge.job(submitted.taskId);
  assert.equal(restored.phase, 'completed', JSON.stringify(restored.error));
  assert.equal((await f.bridge.store.read()).bindings[current.id].artifactId, artifactId);
  assert.equal(f.mh.current.contentVersion, 'v2'); assert.equal((await f.bridge.inspect(undefined, current.id)).state, 'stale');
});

test('send accepts occupied mixed-edit timelines and selects a visible unlocked gap without modifying existing clips', async t => {
  const f = await fixture(t);
  f.host.call = async () => ({ scope, timelineId: f.host.timelineData.timelineId, recordFrame: 86400 });
  f.host.timelineData.complete = false;
  f.host.timelineData.unsupported = ['source-audio-unsupported'];
  f.host.timelineData.items = [{id:'live-footage',track:1,startFrame:86400,endFrame:86500,unsupported:['source-audio-unsupported']}];
  f.host.timelineData.videoTracks = [{index:1,locked:false,enabled:true},{index:2,locked:true,enabled:true},{index:3,locked:false,enabled:true}];
  const submitted = await f.bridge.submit('send', {projectPath:f.project,outputSpec:spec,idempotencyKey:'mixed-send'});
  await f.bridge.runJob(submitted.taskId); const job=await f.bridge.job(submitted.taskId);
  assert.equal(job.phase,'completed',JSON.stringify(job.error));assert.equal(job.results[0].item.track,3);
  assert.equal(f.host.timelineData.items[0].id,'live-footage');
});

test('missing association metadata can be restored only for the exact catalog media and immutable bytes', async t => {
  const f = await fixture(t), sent = await f.bridge.submit('sync', syncRequest(f.binding, 'metadata-render'));
  await f.bridge.runJob(sent.taskId);
  const catalog = await f.bridge.store.read(), binding = catalog.bindings[f.binding.id], media = f.host.medias[binding.resolve.mediaPoolItemId];
  const wanted = media.metadata['motionharness.bridge']; delete media.metadata['motionharness.bridge'];
  let binds = 0;
  f.host.bind = async (_scope, id, metadata, fingerprint) => {
    binds++; assert.equal(fingerprint, media.fingerprint); Object.assign(f.host.medias[id].metadata, metadata);
    return structuredClone(f.host.medias[id]);
  };
  const request = { associationOnly: true, bindingId: binding.id, expectedRevision: binding.revision, expectedMediaFingerprint: media.fingerprint, idempotencyKey: 'restore-metadata' };
  const task = await f.bridge.submit('restore', request); await f.bridge.runJob(task.taskId);
  const result = await f.bridge.job(task.taskId);
  assert.equal(result.phase, 'completed', JSON.stringify(result.error)); assert.equal(binds, 1);
  assert.equal(media.metadata['motionharness.bridge'], wanted); assert.equal(f.mh.renderCalls, 1); assert.equal(f.host.replaceCalls, 1);
  const current = (await f.bridge.store.read()).bindings[binding.id];
  assert.equal(current.revision, binding.revision + 1); assert.equal(current.artifactId, binding.artifactId);
  media.metadata['motionharness.bridge'] = JSON.stringify({ bindingId: 'someone-else' });
  const rejected = await f.bridge.submit('restore', { ...request, expectedRevision: current.revision, idempotencyKey: 'foreign-metadata' });
  await f.bridge.runJob(rejected.taskId);
  assert.equal((await f.bridge.job(rejected.taskId)).error.code, 'BINDING_CONFLICT'); assert.equal(binds, 1);
});

test('metadata restoration recovers a lost acknowledgement without touching the media again', async t => {
  const f = await fixture(t), sent = await f.bridge.submit('sync', syncRequest(f.binding, 'metadata-original'));
  await f.bridge.runJob(sent.taskId);
  const binding = (await f.bridge.store.read()).bindings[f.binding.id], media = f.host.medias[binding.resolve.mediaPoolItemId];
  delete media.metadata['motionharness.bridge']; let calls = 0;
  f.host.bind = async (_scope, id, metadata) => {
    calls++; Object.assign(f.host.medias[id].metadata, metadata);
    throw new BridgeError('PROCESS_OUTCOME_UNKNOWN', 'write completed but acknowledgement was lost');
  };
  const task = await f.bridge.submit('restore', { associationOnly: true, bindingId: binding.id, expectedRevision: binding.revision, expectedMediaFingerprint: media.fingerprint, idempotencyKey: 'metadata-lost-reply' });
  await f.bridge.runJob(task.taskId); assert.equal((await f.bridge.job(task.taskId)).phase, 'outcome-unknown');
  const recovered = await f.bridge.reconcile(task.taskId, 'check');
  assert.equal(recovered.phase, 'completed'); assert.equal(calls, 1);
  assert.equal((await f.bridge.store.read()).bindings[binding.id].revision, binding.revision + 1);
});

async function instanceRecoveryFixture(t) {
  const f = await fixture(t); f.host.timelineData.fps = { num: 30, den: 1 };
  Object.assign(f.mh.current, { coverage: 'public-package-v1', runtimeIdentity: 'fixture-runtime', packageEvidence: { scheme: 'public-vmg-v1', contentHash: 'content', documentHash: 'document', fileCount: 1 } });
  let copies = 0;
  f.mh.pack = async (_source, output) => writeFile(output, 'editable-public-package');
  f.mh.unpack = async (_archive, directory) => { copies++; await mkdir(directory); };
  f.host.call = async () => ({ scope, timelineId: f.host.timelineData.timelineId, recordFrame: 86400 });
  const sent = await f.bridge.submit('send', { projectPath: f.project, outputSpec: { ...spec, fps: { num: 30, den: 1 } }, idempotencyKey: 'instance-original' });
  await f.bridge.runJob(sent.taskId);
  const original = (await f.bridge.store.read()).bindings[(await f.bridge.job(sent.taskId)).results[0].bindingId], media = f.host.medias['media-created'], target = media.uses[0];
  const request = { bindingId: original.id, expectedRevision: original.revision, timelineId: target.timelineId, itemId: target.id,
    expectedMediaFingerprint: media.fingerprint, expectedTimelineFingerprint: f.host.timelineData.fingerprint, projectPath: join(f.root, 'instance-copy'), expectedContentVersion: 'v1', idempotencyKey: 'instance-copy' };
  const success = params => {
    const item = { ...target, mediaPoolItemId: 'detached-media' };
    return { item, media: { ...media, mediaPoolItemId: item.mediaPoolItemId, path: params.newFilePath, metadata: params.newMetadata, uses: [item] },
      oldMedia: { ...media, uses: [] }, unchangedOtherUses: true };
  };
  return { ...f, request, original, media, success, copies: () => copies };
}

test('independent instance recovers a committed native result without duplicating source or video', async t => {
  const f = await instanceRecoveryFixture(t); let originalParams, writes = 0;
  f.host.call = async (operation, params) => {
    assert.equal(operation, 'duplicate_instance');
    if (params.recover === 'check') return { ...f.success(originalParams), committed: true, checkpointMatches: true };
    writes++; originalParams = params; throw new BridgeError('PROCESS_OUTCOME_UNKNOWN', 'native commit reply lost');
  };
  const task = await f.bridge.submit('duplicate', f.request); await f.bridge.runJob(task.taskId);
  assert.equal((await f.bridge.job(task.taskId)).phase, 'outcome-unknown');
  const result = await f.bridge.reconcile(task.taskId, 'check');
  assert.equal(result.phase, 'completed'); assert.equal(writes, 1); assert.equal(f.copies(), 1); assert.equal(f.mh.renderCalls, 1);
  assert.equal(Object.keys((await f.bridge.store.read()).artifacts).length, 2);
});

test('instance recovery rolls back only matching checkpoints and reuses immutable copied inputs', async t => {
  const f = await instanceRecoveryFixture(t); let writes = 0, rolls = 0, first;
  f.host.call = async (operation, params) => {
    assert.equal(operation, 'duplicate_instance');
    if (params.recover === 'check') return { committed: false, canRollback: true, checkpointMatches: true };
    if (params.recover === 'rollback') { rolls++; return { rolledBack: true }; }
    writes++;
    if (writes === 1) { first = params; throw new BridgeError('PROCESS_OUTCOME_UNKNOWN', 'interrupted after take selection'); }
    assert.equal(params.newFilePath, first.newFilePath); assert.notEqual(params.nativeToken, first.nativeToken);
    return f.success(params);
  };
  const task = await f.bridge.submit('duplicate', f.request); await f.bridge.runJob(task.taskId);
  const recovered = await f.bridge.reconcile(task.taskId, 'resume'); assert.equal(recovered.phase, 'queued');
  await f.bridge.runJob(task.taskId); assert.equal((await f.bridge.job(task.taskId)).phase, 'completed');
  assert.equal(writes, 2); assert.equal(rolls, 1); assert.equal(f.copies(), 1); assert.equal(f.mh.renderCalls, 1);
});

test('native instance failure with verified rollback is a known failure, not an unknown applied result', async t => {
  const f = await instanceRecoveryFixture(t);
  f.host.call = async () => { throw new BridgeError('APPLY_OUTCOME_UNKNOWN', 'stage failed and original instance was restored', 'applying', false, { rolledBack: true }); };
  const task = await f.bridge.submit('duplicate', f.request); await f.bridge.runJob(task.taskId);
  assert.equal((await f.bridge.job(task.taskId)).phase, 'failed');
  assert.equal((await f.bridge.store.read()).bindings[f.original.id].revision, f.original.revision);
});

async function incompleteSourceCopy(t) {
  const f = await instanceRecoveryFixture(t); let unpacks = 0, nativeCalls = 0;
  f.mh.unpack = async (_archive, directory) => { unpacks++; await mkdir(directory); await writeFile(join(directory, 'preserved-source.txt'), 'partial editable source'); throw new BridgeError('PROCESS_FAILED', 'Dependency integrity check rejected the installation'); };
  f.host.call = async (_operation, params) => { nativeCalls++; return f.success(params); };
  const task = await f.bridge.submit('duplicate', f.request); await f.bridge.runJob(task.taskId);
  return { ...f, task, unpacks: () => unpacks, nativeCalls: () => nativeCalls };
}

test('failed dependency preparation retains the source directory without claiming an unknown native write', async t => {
  const f = await incompleteSourceCopy(t), job = await f.bridge.job(f.task.taskId);
  assert.equal(job.phase, 'failed'); assert.equal(job.error.code, 'PROCESS_FAILED');
  assert.equal(job.results[0].status, 'partial-source-retained'); assert.equal(job.results[0].nativeStarted, false);
  assert.equal(job.journal.instance, undefined); assert.equal(f.nativeCalls(), 0);
  const before = await f.bridge.store.read();
  assert.equal(before.sources[job.journal.duplicate.sourceId], undefined);
  // The same recovery also accepts tasks written by the older applying-phase
  // implementation; checking or ending them must not load the broken source.
  await f.bridge.store.mutate(catalog => { catalog.jobs[job.id].phase = 'outcome-unknown'; });
  f.mh.inspect = async () => { throw new Error('Do not restart dependency installation while checking retained files'); };
  const checked = await f.bridge.reconcile(job.id, 'check');
  assert.equal(checked.phase, 'outcome-unknown'); assert.equal(checked.recovery.canKeepOriginal, true);
  const ended = await f.bridge.reconcile(job.id, 'keep-original');
  assert.equal(ended.phase, 'cancelled'); assert.equal(ended.results[0].originalNativeUnchanged, true);
  assert.equal(ended.results[0].sourceRegistered, false); assert.equal(ended.results[0].applied, false);
  assert.equal(await readFile(join(f.request.projectPath, 'preserved-source.txt'), 'utf8'), 'partial editable source');
  const after = await f.bridge.store.read();
  assert.deepEqual(after.sources, before.sources); assert.deepEqual(after.bindings, before.bindings); assert.deepEqual(after.artifacts, before.artifacts);
  assert.equal((await f.bridge.reconcile(job.id, 'keep-original')).phase, 'cancelled');
  await assert.rejects(f.bridge.reconcile(job.id, 'resume'), { code: 'RECOVERY_CONFLICT' });
});

test('a repaired source copy resumes the same task only after full content verification and is not unpacked again', async t => {
  const f = await incompleteSourceCopy(t), inspect = f.mh.inspect.bind(f.mh);
  f.mh.inspect = async path => path === f.request.projectPath ? { ...await inspect(path), contentVersion: 'wrong-copy-content' } : inspect(path);
  await assert.rejects(f.bridge.reconcile(f.task.taskId, 'resume'), { code: 'RECOVERY_CONFLICT' });
  assert.equal(f.nativeCalls(), 0); assert.equal(f.unpacks(), 1);
  f.mh.inspect = inspect;
  const resumed = await f.bridge.reconcile(f.task.taskId, 'resume'); assert.equal(resumed.phase, 'queued');
  await f.bridge.runJob(f.task.taskId);
  assert.equal((await f.bridge.job(f.task.taskId)).phase, 'completed');
  assert.equal(f.nativeCalls(), 1); assert.equal(f.unpacks(), 1);
  assert.equal(await readFile(join(f.request.projectPath, 'preserved-source.txt'), 'utf8'), 'partial editable source');
});

test('ending source preparation rejects registered copies, original changes and any native transaction evidence', async t => {
  for (const changed of ['registered', 'original', 'native-file', 'native-intent']) await t.test(changed, async t => {
    const f = await incompleteSourceCopy(t), job = await f.bridge.job(f.task.taskId), checkpoint = job.journal.duplicate;
    if (changed === 'registered') await f.bridge.store.mutate(catalog => { catalog.sources[checkpoint.sourceId] = { ...f.source, id: checkpoint.sourceId, locator: checkpoint.destination }; });
    if (changed === 'original') f.host.timelineData.fingerprint = 'changed-after-copy-failure';
    if (changed === 'native-file') { await mkdir(f.bridge.store.path('.scratch'), { recursive: true }); await writeFile(f.bridge.store.path(`.scratch/native-instance-${digest(job.id).slice(7)}-owned.json`), '{}'); }
    if (changed === 'native-intent') await f.bridge.store.mutate(catalog => { catalog.jobs[job.id].journal.instance = { params: { nativeJournal: 'owned-transaction' } }; });
    await assert.rejects(f.bridge.reconcile(job.id, 'keep-original'), { code: 'RECOVERY_CONFLICT' });
    assert.equal((await f.bridge.job(job.id)).phase, 'failed'); assert.equal(f.nativeCalls(), 0);
    assert.equal(await readFile(join(f.request.projectPath, 'preserved-source.txt'), 'utf8'), 'partial editable source');
  });
});

test('keep-original recovery cannot cancel unrelated native mutation operations', async t => {
  const f = await fixture(t), task = await f.bridge.submit('send', { projectPath: f.project, outputSpec: spec, idempotencyKey: 'not-legacy' });
  await assert.rejects(f.bridge.reconcile(task.taskId, 'keep-original'), { code: 'INVALID_REQUEST' });
  assert.equal((await f.bridge.job(task.taskId)).phase, 'queued'); assert.equal(f.host.insertCalls, 0);
});

test('unchanged source content must render again after the verified host runtime changes', async t => {
  const f = await fixture(t);
  Object.assign(f.mh.current, { coverage: 'public-package-v1', runtimeIdentity: 'runtime-one', packageEvidence: { scheme: 'public-vmg-v1', contentHash: 'content', documentHash: 'document', fileCount: 1 } });
  const first = await f.bridge.submit('sync', syncRequest(f.binding, 'runtime-one')); await f.bridge.runJob(first.taskId);
  const original = (await f.bridge.store.read()).bindings[f.binding.id], originalArtifact = (await f.bridge.store.read()).artifacts[original.artifactId];
  assert.equal(originalArtifact.verification, 'bridge-verified');
  f.mh.current.runtimeIdentity = 'runtime-two';
  assert.equal((await f.bridge.inspect(undefined, original.id)).contentChecked, false);
  const second = await f.bridge.submit('sync', syncRequest(original, 'runtime-two')); await f.bridge.runJob(second.taskId);
  const result = await f.bridge.job(second.taskId); assert.equal(result.phase, 'completed', JSON.stringify(result.error));
  assert.equal(f.mh.renderCalls, 2); assert.notEqual(result.results[0].artifactId, originalArtifact.id);
  assert.equal((await f.bridge.store.read()).artifacts[originalArtifact.id].receipt.runtimeIdentity, 'runtime-one');
});

test('a recovered render journal cannot reuse bytes certified by a different stable runtime', async t => {
  const f = await fixture(t);
  Object.assign(f.mh.current, { coverage: 'public-package-v1', runtimeIdentity: 'runtime-one', packageEvidence: { scheme: 'public-vmg-v1', contentHash: 'content', documentHash: 'document', fileCount: 1 } });
  const first = await f.bridge.submit('sync', syncRequest(f.binding, 'before-runtime-recovery')); await f.bridge.runJob(first.taskId);
  const binding = (await f.bridge.store.read()).bindings[f.binding.id];
  f.mh.current.runtimeIdentity = 'runtime-two';
  const second = await f.bridge.submit('sync', syncRequest(binding, 'after-runtime-recovery'));
  await f.bridge.store.mutate(catalog => { catalog.jobs[second.taskId].journal = { render: { sourceId: f.source.id, artifactId: binding.artifactId, validated: true } }; });
  await f.bridge.runJob(second.taskId);
  const job = await f.bridge.job(second.taskId);
  assert.equal(job.phase, 'completed', JSON.stringify(job.error)); assert.equal(f.mh.renderCalls, 2);
  assert.notEqual(job.results[0].artifactId, binding.artifactId);
});

test('restoring a confirmed historical version rejects native usage changes after confirmation', async t => {
  const f = await fixture(t), rendered = await f.bridge.submit('sync', syncRequest(f.binding, 'before-restore-confirmation'));
  await f.bridge.runJob(rendered.taskId);
  const binding = (await f.bridge.store.read()).bindings[f.binding.id];
  const requested = await f.bridge.submit('restore', { bindingId: binding.id, artifactId: binding.artifactId, expectedRevision: binding.revision,
    expectedMediaFingerprint: 'old-confirmed-use-set', idempotencyKey: 'restore-old-confirmation' });
  await f.bridge.runJob(requested.taskId);
  const result = await f.bridge.job(requested.taskId);
  assert.equal(result.phase, 'failed'); assert.equal(result.error.code, 'VERSION_CONFLICT'); assert.equal(f.host.replaceCalls, 1);
});

test('a new session on the same verified host reuses existing media without rerendering', async t => {
  const f = await fixture(t);
  Object.assign(f.mh.current, { coverage: 'public-package-v1', runtimeIdentity: 'stable-host', sessionIdentity: 'session-one', packageEvidence: { scheme: 'public-vmg-v1', contentHash: 'content', documentHash: 'document', fileCount: 1 } });
  const first = await f.bridge.submit('sync', syncRequest(f.binding, 'session-one')); await f.bridge.runJob(first.taskId);
  const binding = (await f.bridge.store.read()).bindings[f.binding.id];
  f.mh.current.sessionIdentity = 'session-two';
  assert.notEqual((await f.bridge.inspect(undefined, binding.id)).state, 'stale');
  const second = await f.bridge.submit('sync', syncRequest(binding, 'session-two')); await f.bridge.runJob(second.taskId);
  const result = await f.bridge.job(second.taskId); assert.equal(result.phase, 'completed'); assert.equal(result.results[0].reused, true);
  assert.equal(f.mh.renderCalls, 1); assert.equal(f.host.replaceCalls, 1);
});

test('an in-flight session change cannot certify a render even when the stable host is the same', async t => {
  const f = await fixture(t);
  Object.assign(f.mh.current, { runtimeIdentity: 'stable-host', sessionIdentity: 'session-one' });
  f.mh.onRender = async output => { await writeFile(output, 'fake-media'); f.mh.current.sessionIdentity = 'session-two'; return {}; };
  const task = await f.bridge.submit('sync', syncRequest(f.binding, 'session-changed-during-render')); await f.bridge.runJob(task.taskId);
  const result = await f.bridge.job(task.taskId); assert.equal(result.phase, 'failed'); assert.equal(result.error.code, 'VERSION_CONFLICT');
  assert.equal(f.host.replaceCalls, 0); assert.equal(Object.keys((await f.bridge.store.read()).artifacts).length, 0);
});

test('successful updates retain the latest source evidence for relocation without a separate inspect', async t => {
  const f = await fixture(t); f.mh.current = observation('changed-source');
  const task = await f.bridge.submit('sync', syncRequest(f.binding, 'latest-observation', 'changed-source')); await f.bridge.runJob(task.taskId);
  assert.equal((await f.bridge.job(task.taskId)).phase, 'completed');
  const current = (await f.bridge.store.read()).sources[f.source.id];
  assert.equal(current.observation.contentVersion, 'changed-source'); assert.equal(current.revision, f.source.revision);
  const destination = join(f.root, 'moved-after-update'); await rename(f.project, destination);
  const relocated = await f.bridge.relink({ sourceId: current.id, projectPath: destination, expectedRevision: current.revision, expectedContentVersion: current.observation.contentVersion, idempotencyKey: 'move-latest-source' });
  assert.equal(relocated.source.id, current.id); assert.equal(relocated.source.observation.contentVersion, 'changed-source');
});

test('concurrent read-only inspections never prepare content or change source evidence', async t => {
  const f = await fixture(t), before = (await f.bridge.store.read()).sources[f.source.id];
  f.mh.inspect = () => assert.fail('read-only inspection must not prepare source content');
  const results = await Promise.all([f.bridge.inspect(f.source.id), f.bridge.inspect(f.source.id)]);
  assert(results.every(result => result.contentChecked === false));
  assert.deepEqual((await f.bridge.store.read()).sources[f.source.id], before);
});

test('render and reuse receipts do not overwrite a later inspection of the source', async t => {
  const f = await fixture(t);
  Object.assign(f.mh.current, { coverage: 'public-package-v1', runtimeIdentity: 'stable-host', observedAt: '2026-01-02T00:00:00Z', packageEvidence: { scheme: 'public-vmg-v1', contentHash: 'content', documentHash: 'document', fileCount: 1 } });
  const newer = { ...observation('newer-source'), observedAt: '2026-01-03T00:00:00Z' };
  await f.bridge.store.mutate(catalog => { catalog.sources[f.source.id].observation = newer; });
  const rendered = await f.bridge.submit('sync', syncRequest(f.binding, 'old-observation-render')); await f.bridge.runJob(rendered.taskId);
  assert.equal((await f.bridge.job(rendered.taskId)).phase, 'completed');
  const binding = (await f.bridge.store.read()).bindings[f.binding.id];
  const reused = await f.bridge.submit('sync', syncRequest(binding, 'old-observation-reuse')); await f.bridge.runJob(reused.taskId);
  assert.equal((await f.bridge.job(reused.taskId)).results[0].reused, true);
  assert.deepEqual((await f.bridge.store.read()).sources[f.source.id].observation, newer);
  assert.equal(f.mh.renderCalls, 1);
});
