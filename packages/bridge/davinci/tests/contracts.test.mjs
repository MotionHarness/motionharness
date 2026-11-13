import test from 'node:test';
import assert from 'node:assert/strict';
import { observeState } from '../dist/adapters/mh.js';
import { parseProbe, checkMedia } from '../dist/adapters/media.js';
import { idempotencySchema, outputSpecSchema } from '../dist/core/model.js';
import { digest } from '../dist/core/hash.js';
import { spec, info } from './helpers.mjs';

function state() { return { sourceHash: 'source-one', sourceCurrent: true, sourceRevision: 1, preparing: false, sourceAssets: [{ $asset: 'original-one', kind: 'image' }], schema: { components: { title: { parameters: {} } } }, document: { revision: 1, settings: { width: 1920, height: 1080, fps: 30, duration: 5 }, instances: { first: { componentId: 'title', values: { text: 'hello' } } } } }; }
const observe = data => observeState(data, 'mh-fixture', 'sdk-fixture', 'dependency-fixture');
test('content observation detects code, saved data, assets and toolchain independently', () => {
  const base = state(), version = observe(base).contentVersion;
  for (const mutate of [s => { s.sourceHash = 'changed'; }, s => { s.document.instances.first.values.text = 'changed'; }, s => { s.sourceAssets[0].$asset = 'changed'; }]) {
    const changed = structuredClone(base); mutate(changed); assert.notEqual(observe(changed).contentVersion, version);
  }
  assert.notEqual(observeState(base, 'different-cli', 'sdk-fixture', 'dependency-fixture').contentVersion, version);
  assert.notEqual(observeState(base, 'mh-fixture', 'sdk-fixture', 'changed-lock').contentVersion, version);
});
test('session, UI, export progress and document revision do not change observation', () => {
  const base = state(), updated = structuredClone(base);
  updated.document.revision = 50; updated.sourceRevision = 50; updated.uiPreferences = { selected: 'other' }; updated.export = { progress: 0.7 }; updated.buildId = 'new-session';
  assert.equal(observe(base).contentVersion, observe(updated).contentVersion);
  assert.equal(observe(base).coverage, 'observed-public-state');
});
test('stale builds, conflicts and missing public fields fail closed', () => {
  for (const patch of [{ sourceCurrent: false }, { preparing: true }, { migration: {} }, { documentConflict: {} }, { lifecycle: { saveError: 'full' } }, { sourceHash: undefined }]) assert.throws(() => observe({ ...state(), ...patch }));
});
test('audio detection uses the actual instance component audio contract', () => {
  const data = state(); data.schema.components.title.audio = { asset: 'file' };
  assert.equal(observe(data).audioPresent, true);
});
test('MP4 validation preserves 30000/1001 and rejects wrong frames, audio and malformed rates', () => {
  const raw = { format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2' }, streams: [{ codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '30000/1001', r_frame_rate: '30000/1001', nb_read_frames: '30' }] };
  assert.deepEqual(parseProbe(raw), { ...info, container: 'mp4' }); checkMedia(info, spec);
  assert.throws(() => checkMedia({ ...info, frameCount: 29 }, spec), { code: 'OUTPUT_SPEC_MISMATCH' });
  assert.throws(() => checkMedia({ ...info, fps: { num: 30, den: 1 } }, spec), { code: 'OUTPUT_SPEC_MISMATCH' });
  assert.throws(() => checkMedia({ ...info, audioStreams: 1 }, spec), { code: 'AUDIO_UNSUPPORTED' });
  for (const value of ['0/0', 'NaN/1', '30/0']) { const invalid = structuredClone(raw); invalid.streams[0].avg_frame_rate = value; assert.throws(() => parseProbe(invalid)); }
});
test('schema rejects ambiguous units, extra fields and invalid counts', () => {
  assert.throws(() => outputSpecSchema.parse({ ...spec, fps: 29.97 }));
  assert.throws(() => outputSpecSchema.parse({ ...spec, frameCount: 0 }));
  assert.throws(() => outputSpecSchema.parse({ ...spec, alpha: 'premultiplied' }));
  assert.throws(() => idempotencySchema.parse('__proto__'));
  assert.equal(digest({ a: 1, b: 2 }), digest({ b: 2, a: 1 }));
});
