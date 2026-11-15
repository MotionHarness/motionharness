import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { fixture, adoptFixture, scope } from './helpers.mjs';
import { LegacyConversion } from '../dist/core/legacy-conversion.js';
import { BridgeError } from '../dist/core/errors.js';
import { digest, fileDigest } from '../dist/core/hash.js';

async function setup(t, options = {}) {
  const f = await fixture(t);
  const { artifact } = await adoptFixture(f, 'manual-pinned');
  await f.bridge.store.mutate(catalog => {
    catalog.bindings[f.binding.id].artifactId = artifact.id;
    catalog.bindings[f.binding.id].state = 'manual-pinned';
  });
  const binding = (await f.bridge.store.read()).bindings[f.binding.id];
  const calls = [], native = { copies: 0, result: null, lostAck: false, partial: false };
  f.host.call = async (operation, params) => {
    calls.push({ operation, params: structuredClone(params) });
    if (operation === 'legacy_preview') {
      const candidates = [{ itemId: 'legacy-item', name: 'Legacy animation', track: 2, startFrame: 200, endFrame: 220, sourceIn: 3, sourceOut: 23,
        status: 'convert', reasons: [], identity: { ...scope, workspaceKey: 'old-workspace', sourceId: binding.sourceId, bindingId: binding.id, mediaPoolItemId: binding.resolve.mediaPoolItemId },
        media: { mediaPoolItemId: binding.resolve.mediaPoolItemId, path: f.bridge.store.artifactPath(artifact.relativePath), fingerprint: 'native-media-v1' } }];
      if (options.retainedFusion) candidates.push({ itemId: 'animated-generator', name: 'Animated', track: 3, startFrame: 200, endFrame: 220,
        status: 'keep', reasons: [{ code: 'legacy-inspector-keyframes', message: 'Keep animation' }] });
      if (options.missingCatalog) candidates.push({ ...structuredClone(candidates[0]), itemId: 'missing-generator', name: 'Missing legacy record',
        identity: { ...candidates[0].identity, bindingId: 'missing-binding' } });
      const fusionItems = candidates.map(item => ({ itemId: item.itemId, name: item.name, trackType: 'video', track: item.track }));
      const blockers = options.nonzeroFades ? [{ itemId: 'ordinary-neighbor', name: 'Faded neighbor', trackType: 'video', track: 1,
        code: 'legacy-fades-persistence-unverified', message: 'SetFades persistence is unverified', fades: { FadeIn: 2, FadeOut: 3 } }] : [];
      return { scope, timelineId: 'legacy-timeline', name: 'Legacy cut', fingerprint: 'native-original-v1', originalPreserved: true,
        limits: ['Review native picture after conversion'], candidates, copySafety: { supported: blockers.length === 0, fusionItems, blockers } };
    }
    if (operation === 'legacy_check') return { completed: !!native.result, canResume: !!native.result, result: native.result,
      originalPreserved: true, timelineId: 'copy-timeline', imports: native.partial ? [{ bindingId: 'retained-partial', mediaPoolItemId: 'partial-media' }] : [], mappings: [] };
    assert.equal(operation, 'legacy_convert');
    if (native.result) return structuredClone(native.result);
    if (native.partial) throw new BridgeError('APPLY_OUTCOME_UNKNOWN', 'Partially applied in owned copy');
    native.copies++;
    const replacement = params.replacements[0];
    assert.notEqual(replacement.bindingId, binding.id);
    assert.notEqual(replacement.artifactId, artifact.id);
    assert.notEqual(replacement.filePath, f.bridge.store.artifactPath(artifact.relativePath));
    assert.deepEqual(await readFile(replacement.filePath), await readFile(f.bridge.store.artifactPath(artifact.relativePath)));
    native.result = {
      originalTimelineId: 'legacy-timeline', timelineId: 'copy-timeline', originalPreserved: true, structuralVerified: true, pictureValidation: 'review-required',
      mappings: [{ oldItemId: 'legacy-item', copiedItemId: 'copied-legacy', newItemId: 'new-video', oldBindingId: binding.id, bindingId: replacement.bindingId, mediaPoolItemId: 'new-media' }],
      kept: [],
      media: [{ scope, mediaPoolItemId: 'new-media', path: replacement.filePath, metadata: replacement.metadata, uses: [], usageScanComplete: false, fingerprint: 'new-native-media' }],
    };
    if (native.lostAck) throw new BridgeError('PROCESS_TIMEOUT', 'Native completed, response lost');
    return structuredClone(native.result);
  };
  const converter = new LegacyConversion(f.bridge.store, f.host);
  const preview = await f.bridge.legacyPreview({ scope, timelineId: 'legacy-timeline' });
  const request = { previewId: preview.previewId, expectedPreviewFingerprint: preview.expectedPreviewFingerprint, idempotencyKey: 'legacy-job' };
  return { ...f, artifact, binding, converter, preview, request, calls, native };
}

test('preview reports eligible scope without native or catalog mutation', async t => {
  const f = await setup(t);
  assert.deepEqual(f.preview.summary, { convert: 1, keep: 0 });
  assert.equal(f.preview.copySafety.supported, true);
  assert.equal(f.preview.requiresExplicitConversion, true);
  assert.equal(f.native.copies, 0);
  assert.equal(Object.keys((await f.bridge.store.read()).bindings).length, 1);
  assert.deepEqual(f.calls.map(call => call.operation), ['legacy_preview']);
});

test('Bridge job creates independent binding and bytes, preserves old records, and deduplicates submission', async t => {
  const f = await setup(t);
  const before = await f.bridge.store.read();
  const submitted = await f.bridge.submit('legacy-convert', f.request);
  assert.deepEqual(await f.bridge.submit('legacy-convert', f.request), submitted);
  await f.bridge.runJob(submitted.taskId);
  const task = await f.bridge.job(submitted.taskId), catalog = await f.bridge.store.read();
  assert.equal(task.phase, 'completed');
  assert.equal(task.results[0].pictureValidation, 'review-required');
  assert.deepEqual(task.results[0].kept, []);
  assert.deepEqual(catalog.bindings[f.binding.id], before.bindings[f.binding.id]);
  assert.deepEqual(catalog.artifacts[f.artifact.id], before.artifacts[f.artifact.id]);
  const newBinding = Object.values(catalog.bindings).find(item => item.id !== f.binding.id);
  assert.equal(newBinding.sourceId, f.binding.sourceId);
  assert.equal(newBinding.resolve.mediaPoolItemId, 'new-media');
  assert.equal(newBinding.state, 'manual-pinned');
  assert.equal(await fileDigest(f.bridge.store.artifactPath(catalog.artifacts[newBinding.artifactId].relativePath)), f.artifact.sha256);
  assert.equal(f.mh.renderCalls, 0);
  await f.bridge.runJob(submitted.taskId);
  assert.equal(f.native.copies, 1);
});

test('lost native response recovers the same task and copy before catalog commit', async t => {
  const f = await setup(t); f.native.lostAck = true;
  const submitted = await f.bridge.submit('legacy-convert', f.request);
  await f.bridge.runJob(submitted.taskId);
  const unknown = await f.bridge.job(submitted.taskId);
  assert.equal(unknown.phase, 'outcome-unknown');
  assert.ok(unknown.journal.legacy.nativeStarted);
  assert.equal(Object.keys((await f.bridge.store.read()).bindings).length, 1);
  const check = await f.bridge.reconcile(submitted.taskId, 'check');
  assert.equal(check.phase, 'outcome-unknown');
  assert.equal(check.recovery.native.completed, true);
  const restored = await f.bridge.reconcile(submitted.taskId, 'resume');
  assert.equal(restored.phase, 'completed');
  assert.equal(f.native.copies, 1);
  assert.equal(Object.keys((await f.bridge.store.read()).bindings).length, 2);
});

async function earlierPreview(f) {
  const path = f.bridge.store.path(`.scratch/${f.preview.previewId}.json`);
  const { fingerprint: _fingerprint, ...body } = JSON.parse(await readFile(path, 'utf8'));
  delete body.native.copySafety;
  const preview = { ...body, fingerprint: digest(body) };
  await writeFile(path, JSON.stringify(preview));
  return { ...f.request, expectedPreviewFingerprint: preview.fingerprint };
}

test('an earlier preview without preservation checks cannot start new native work', async t => {
  const f = await setup(t), request = await earlierPreview(f);
  const submitted = await f.bridge.submit('legacy-convert', request);
  await f.bridge.runJob(submitted.taskId);
  const task = await f.bridge.job(submitted.taskId);
  assert.equal(task.phase, 'failed');
  assert.equal(task.error.code, 'UNSUPPORTED_TIMELINE_ITEM');
  assert.deepEqual(f.calls.map(call => call.operation), ['legacy_preview']);
  assert.equal(task.journal?.legacy, undefined);
});

test('recovery of an earlier accepted native task still reads its facts and uses the same copy', async t => {
  const f = await setup(t); f.native.lostAck = true;
  const submitted = await f.bridge.submit('legacy-convert', f.request);
  await f.bridge.runJob(submitted.taskId);
  assert.equal((await f.bridge.job(submitted.taskId)).phase, 'outcome-unknown');
  // Model a durable pre-protection receipt, already accepted by the native host.
  const request = await earlierPreview(f);
  await f.bridge.store.mutate(catalog => {
    const job = catalog.jobs[submitted.taskId];
    job.request = request;
    job.journal.legacy.requestHash = digest(request);
  });
  const restored = await f.bridge.reconcile(submitted.taskId, 'resume');
  assert.equal(restored.phase, 'completed');
  assert.equal(f.native.copies, 1);
  assert.equal(restored.results[0].timelineId, 'copy-timeline');
});

test('partially applied copy stays visible and is never automatically duplicated again', async t => {
  const f = await setup(t); f.native.partial = true;
  const submitted = await f.bridge.submit('legacy-convert', f.request);
  await f.bridge.runJob(submitted.taskId);
  assert.equal((await f.bridge.job(submitted.taskId)).phase, 'outcome-unknown');
  const state = await f.bridge.reconcile(submitted.taskId, 'check');
  assert.equal(state.recovery.native.timelineId, 'copy-timeline');
  assert.equal(state.recovery.native.imports[0].mediaPoolItemId, 'partial-media');
  await assert.rejects(f.bridge.reconcile(submitted.taskId, 'resume'), error => error.code === 'RECOVERY_CONFLICT');
  assert.equal(f.calls.filter(call => call.operation === 'legacy_convert').length, 1);
  assert.equal(Object.keys((await f.bridge.store.read()).bindings).length, 1);
  const retained = await f.bridge.reconcile(submitted.taskId, 'keep-original');
  assert.equal(retained.phase, 'cancelled');
  assert.equal(retained.results[0].status, 'partial-copy-retained');
  assert.equal(retained.results[0].timelineId, 'copy-timeline');
  assert.equal(retained.results[0].imports[0].mediaPoolItemId, 'partial-media');
  assert.equal(f.calls.filter(call => call.operation === 'legacy_convert').length, 1);
});

test('changed original binding invalidates approved preview before any native mutation', async t => {
  const f = await setup(t);
  await f.bridge.store.mutate(catalog => catalog.bindings[f.binding.id].revision++);
  const submitted = await f.bridge.submit('legacy-convert', f.request);
  await f.bridge.runJob(submitted.taskId);
  const job = await f.bridge.job(submitted.taskId);
  assert.equal(job.phase, 'failed');
  assert.equal(job.error.code, 'VERSION_CONFLICT');
  assert.equal(f.calls.filter(call => call.operation === 'legacy_convert').length, 0);
});

test('unavailable recorded artifact remains a retained generator in preview', async t => {
  const f = await setup(t);
  await writeFile(f.bridge.store.artifactPath(f.artifact.relativePath), 'changed content');
  const preview = await f.converter.preview({ scope, timelineId: 'legacy-timeline' });
  assert.equal(preview.summary.convert, 0);
  assert.equal(preview.candidates[0].reasons[0].code, 'legacy-artifact-changed');
  assert.equal(preview.copySafety.supported, false);
  assert.equal(preview.copySafety.blockers[0].itemId, 'legacy-item');
  assert.equal(f.native.copies, 0);
});

for (const [name, options, itemId, code] of [
  ['retained Fusion animation', { retainedFusion: true }, 'animated-generator', 'legacy-unconverted-fusion'],
  ['generator demoted by missing catalog', { missingCatalog: true }, 'missing-generator', 'legacy-unconverted-fusion'],
  ['nonzero fades on an ordinary neighbor', { nonzeroFades: true }, 'ordinary-neighbor', 'legacy-fades-persistence-unverified'],
]) test(`${name} refuses the entire conversion before any native write`, async t => {
  const f = await setup(t, options), before = await f.bridge.store.read();
  assert.equal(f.preview.copySafety.supported, false);
  assert.equal(f.preview.summary.convert, 0);
  assert.ok(f.preview.copySafety.blockers.some(blocker => blocker.itemId === itemId && blocker.code === code && blocker.name));
  const submitted = await f.bridge.submit('legacy-convert', f.request);
  await f.bridge.runJob(submitted.taskId);
  const task = await f.bridge.job(submitted.taskId), after = await f.bridge.store.read();
  assert.equal(task.phase, 'failed');
  assert.equal(task.error.code, 'UNSUPPORTED_TIMELINE_ITEM');
  assert.deepEqual(f.calls.map(call => call.operation), ['legacy_preview']);
  assert.equal(f.native.copies, 0);
  assert.deepEqual(after.bindings, before.bindings);
  assert.deepEqual(after.artifacts, before.artifacts);
  assert.equal(task.journal?.legacy, undefined);
});

test('damaged preview cannot change the scope of a recovery lookup', async t => {
  const f = await setup(t); f.native.partial = true;
  const submitted = await f.bridge.submit('legacy-convert', f.request);
  await f.bridge.runJob(submitted.taskId);
  const path = f.bridge.store.path(`.scratch/${f.preview.previewId}.json`);
  const preview = JSON.parse(await readFile(path, 'utf8')); preview.request.timelineId = 'unapproved-timeline';
  await writeFile(path, JSON.stringify(preview));
  await assert.rejects(f.bridge.reconcile(submitted.taskId, 'check'), error => error.code === 'RECOVERY_CONFLICT');
  assert.equal(f.calls.filter(call => call.operation === 'legacy_check').length, 0);
});
