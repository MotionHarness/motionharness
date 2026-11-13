import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { fixture, adoptFixture, spec, scope, syncRequest } from './helpers.mjs';
import { fileDigest } from '../dist/core/hash.js';

test('unchanged-source updates do not report success for altered playback bytes or association metadata', async t => {
  for (const altered of ['playback', 'association']) await t.test(altered, async t => {
    const f = await fixture(t);
    Object.assign(f.mh.current, { coverage: 'public-package-v1', runtimeIdentity: 'stable-host',
      packageEvidence: { scheme: 'public-vmg-v1', contentHash: 'content', documentHash: 'document', fileCount: 1 } });
    const initial = await f.bridge.submit('sync', { ...syncRequest(f.binding, 'initial'), purpose: 'final' });
    await f.bridge.runJob(initial.taskId);
    assert.equal((await f.bridge.job(initial.taskId)).phase, 'completed');
    const catalog = await f.bridge.store.read(), binding = catalog.bindings[f.binding.id], artifact = catalog.artifacts[binding.artifactId];
    const playback = f.bridge.store.bindingPath(binding, artifact);
    const renderCalls = f.mh.renderCalls, replaceCalls = f.host.replaceCalls;
    if (altered === 'playback') await writeFile(playback, 'externally replaced video');
    else {
      const media = f.host.media.bind(f.host);
      let reads = 0;
      f.host.media = async (...args) => {
        const value = await media(...args);
        // The first read passes preflight; another controller changes ownership
        // before the unchanged-content fast path reads the target again.
        if (++reads === 2) value.metadata['motionharness.bridge'] = JSON.stringify({ schemaVersion: 1, bindingId: 'another-binding' });
        return value;
      };
    }
    const update = await f.bridge.submit('update', { bindingId: binding.id, idempotencyKey: 'unchanged-source' });
    await f.bridge.runJob(update.taskId);
    const result = await f.bridge.job(update.taskId);
    assert.equal(result.phase, 'failed');
    assert.equal(result.error.code, altered === 'playback' ? 'ARTIFACT_CHANGED' : 'VERSION_CONFLICT');
    assert.equal(f.mh.renderCalls, renderCalls);
    assert.equal(f.host.replaceCalls, replaceCalls);
    assert.equal(await fileDigest(f.bridge.store.artifactPath(artifact.relativePath)), artifact.sha256);
  });
});

test('two updates and a restore retain the playback path and immutable history; failed render leaves it intact', async t => {
  const f = await fixture(t), { artifact: first } = await adoptFixture(f);
  const insert = await f.bridge.submit('insert', { sourceId: f.source.id, artifactId: first.id, scope, timelineId: 'timeline-fixture', expectedTimelineFingerprint: 'timeline-v1', track: 1, recordFrame: 86410, sourceIn: 0, sourceOut: 20, idempotencyKey: 'insert' });
  await f.bridge.runJob(insert.taskId);
  const inserted = await f.bridge.job(insert.taskId);
  assert.equal(inserted.phase, 'completed');
  const bindingId = inserted.results[0].bindingId;
  let binding = (await f.bridge.store.read()).bindings[bindingId];
  const path = f.bridge.store.bindingPath(binding, first);
  assert.notEqual(path, f.bridge.store.artifactPath(first.relativePath));
  const mediaId = binding.resolve.mediaPoolItemId;
  for (const version of ['second', 'third']) {
    f.mh.current.contentVersion = version;
    f.mh.onRender = async output => { await writeFile(output, version); return { id: version, complete: true }; };
    const update = await f.bridge.submit('update', { bindingId, idempotencyKey: version });
    await f.bridge.runJob(update.taskId);
    assert.equal((await f.bridge.job(update.taskId)).phase, 'completed');
    binding = (await f.bridge.store.read()).bindings[bindingId];
    assert.equal(binding.lastReadback.path, path);
    assert.equal(binding.resolve.mediaPoolItemId, mediaId);
    assert.equal(await readFile(path, 'utf8'), version);
    assert.equal(await fileDigest(f.bridge.store.artifactPath(first.relativePath)), first.sha256);
  }
  f.mh.onRender = undefined; f.mh.failRender = true; f.mh.current.contentVersion = 'failed';
  const failed = await f.bridge.submit('update', { bindingId, idempotencyKey: 'failed' });
  await f.bridge.runJob(failed.taskId);
  assert.equal((await f.bridge.job(failed.taskId)).phase, 'failed');
  assert.equal(await readFile(path, 'utf8'), 'third');
  const restore = await f.bridge.submit('restore', { bindingId, artifactId: first.id, expectedRevision: binding.revision, idempotencyKey: 'restore' });
  await f.bridge.runJob(restore.taskId);
  assert.equal((await f.bridge.job(restore.taskId)).phase, 'completed');
  assert.equal(await fileDigest(path), first.sha256);
});

test('a frozen reference retains its edit while the video updates without a refresh refusal', async t => {
  const f = await fixture(t), { artifact } = await adoptFixture(f);
  const apply = await f.bridge.submit('apply', { bindingId: f.binding.id, artifactId: artifact.id, expectedRevision: 1, idempotencyKey: 'first' });
  await f.bridge.runJob(apply.taskId);
  const binding = (await f.bridge.store.read()).bindings[f.binding.id];
  f.host.medias[binding.resolve.mediaPoolItemId].uses = [{ id: 'freeze', unsupported: [], speed: { Percentage: 0 } }];
  const frozen = structuredClone(f.host.medias[binding.resolve.mediaPoolItemId].uses), calls = f.host.replaceCalls;
  const update = await f.bridge.submit('update', { bindingId: binding.id, idempotencyKey: 'freeze' });
  await f.bridge.runJob(update.taskId);
  assert.equal((await f.bridge.job(update.taskId)).phase, 'completed');
  assert.equal(f.mh.renderCalls, 1); assert.equal(f.host.replaceCalls, calls + 1);
  assert.deepEqual(f.host.medias[binding.resolve.mediaPoolItemId].uses, frozen);
});

test('interrupted publication resumes the recorded target without rendering again', async t => {
  const f = await fixture(t), { artifact } = await adoptFixture(f);
  const initial = await f.bridge.submit('apply', { bindingId: f.binding.id, artifactId: artifact.id, expectedRevision: 1, idempotencyKey: 'initial' });
  await f.bridge.runJob(initial.taskId);
  const replace = f.host.replace.bind(f.host);
  let interrupt = true;
  f.host.replace = async (...args) => {
    if (interrupt) {
      interrupt = false;
      await writeFile(args[2], await readFile(args[6].sourcePath));
      f.host.medias[f.binding.resolve.mediaPoolItemId].fingerprint = 'published-before-host-refresh';
      throw Object.assign(new Error('interrupted'), { code: 'PROCESS_FAILED' });
    }
    return replace(...args);
  };
  const task = await f.bridge.submit('update', { bindingId: f.binding.id, idempotencyKey: 'interrupted' });
  await f.bridge.runJob(task.taskId);
  assert.equal((await f.bridge.job(task.taskId)).phase, 'outcome-unknown');
  const calls = f.mh.renderCalls;
  f.host.medias[f.binding.resolve.mediaPoolItemId].uses = [{ id: 'edited-after-interruption', unsupported: ['retime'] }];
  f.host.medias[f.binding.resolve.mediaPoolItemId].usageScanComplete = false;
  f.host.mediaUsages = () => assert.fail('publication recovery must not inspect timelines');
  const result = await f.bridge.reconcile(task.taskId, 'resume');
  assert.equal(result.phase, 'completed');
  assert.equal(f.mh.renderCalls, calls);
  const binding = (await f.bridge.store.read()).bindings[f.binding.id];
  assert.equal(binding.lastReadback.path, f.bridge.store.bindingPath(binding, (await f.bridge.store.read()).artifacts[binding.artifactId]));
});


test('a bound original updates through copied, trimmed, retimed and effect-bearing references without scanning them', async t => {
  const f = await fixture(t), { artifact } = await adoptFixture(f);
  const initial = await f.bridge.submit('apply', { bindingId: f.binding.id, artifactId: artifact.id, expectedRevision: 1, idempotencyKey: 'initial-edited' });
  await f.bridge.runJob(initial.taskId);
  const binding = (await f.bridge.store.read()).bindings[f.binding.id], media = f.host.medias[binding.resolve.mediaPoolItemId];
  const path = media.path;
  media.uses = [
    { id: 'trimmed', track: 1, startFrame: 100, endFrame: 110, sourceIn: 5, sourceOut: 15, unsupported: ['unknown-effect'] },
    { id: 'copy', track: 3, speed: { Percentage: 50 }, unsupported: ['unsupported-otio-effect-or-retime'] },
    { id: 'freeze', speed: { Percentage: 0 }, unsupported: ['nested-media-reference'] },
  ];
  media.usageScanComplete = false;
  f.host.mediaUsages = () => assert.fail('updating the original must not inspect references');
  f.host.timeline = () => assert.fail('updating the original must not read timelines');
  f.mh.current.contentVersion = 'edited-source';
  f.mh.onRender = async output => {
    media.uses[0].startFrame = 300; // The user continues cutting during rendering.
    media.uses.push({ id: 'new-copy', track: 5, unsupported: ['unknown-effect'] });
    await writeFile(output, 'edited motion graphic');
    return { id: 'render-edited', complete: true };
  };
  const expected = structuredClone(media.uses);
  expected[0].startFrame = 300; expected.push({ id: 'new-copy', track: 5, unsupported: ['unknown-effect'] });
  const update = await f.bridge.submit('update', { bindingId: binding.id, expectedRevision: binding.revision,
    expectedMediaFingerprint: media.fingerprint, expectedContentVersion: 'edited-source', idempotencyKey: 'edited-references' });
  await f.bridge.runJob(update.taskId);
  const result = await f.bridge.job(update.taskId);
  assert.equal(result.phase, 'completed', JSON.stringify(result.error));
  assert.equal(f.host.medias[binding.resolve.mediaPoolItemId].path, path);
  assert.deepEqual(f.host.medias[binding.resolve.mediaPoolItemId].uses, expected);
  assert.equal((await f.bridge.store.read()).bindings[binding.id].resolve.mediaPoolItemId, binding.resolve.mediaPoolItemId);
});
