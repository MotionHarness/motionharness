import test from 'node:test';
import assert from 'node:assert/strict';
import { MhAdapter } from '../dist/adapters/mh.js';
import { spec } from './helpers.mjs';
import { BridgeError } from '../dist/core/errors.js';

function rendered(statusChanges = {}, resultChanges = {}) {
  const adapter = new MhAdapter('public-mh-fixture');
  const output = '/fixture/immutable.mp4';
  const result = { id: 'owned-render', rendered: true, saved: true, output, format: 'mp4', progress: { completed: spec.frameCount, total: spec.frameCount }, ...resultChanges };
  const status = { id: result.id, phase: 'completed', locked: false, saved: true, cleanup: 'scene-complete', ...statusChanges };
  const calls = [];
  adapter.json = async args => { calls.push(args); return args[1] === 'status' ? status : result; };
  return { adapter, output, calls };
}

test('MotionHarness accepts both observed successful cleanup paths after a saved, unlocked, matching render', async () => {
  for (const cleanup of ['scene-complete', 'browser-terminated']) {
    const { adapter, output, calls } = rendered({ cleanup });
    const receipt = await adapter.render('/fixture/project', output, spec, new AbortController().signal);
    assert.equal(receipt.status.cleanup, cleanup);
    assert.equal(calls.length, 2);
  }
});

test('MotionHarness cleanup fallback cannot certify an unfinished, unsaved or locked render', async () => {
  for (const change of [{ phase: 'failed' }, { saved: false }, { locked: true }, { cleanup: 'unknown' }, { cleanup: null }]) {
    const { adapter, output } = rendered({ cleanup: 'browser-terminated', ...change });
    await assert.rejects(adapter.render('/fixture/project', output, spec, new AbortController().signal), error => error.code === 'MH_RENDER_STATUS_UNVERIFIED' && error.stage === 'render');
  }
});

test('a successful browser cleanup still rejects another render ID, output or frame count', async () => {
  for (const [status, result] of [[{ id: 'another-render' }, {}], [{}, { output: '/fixture/another.mp4' }], [{}, { progress: { completed: spec.frameCount - 1, total: spec.frameCount } }]]) {
    const { adapter, output } = rendered({ cleanup: 'browser-terminated', ...status }, result);
    await assert.rejects(adapter.render('/fixture/project', output, spec, new AbortController().signal), { code: 'RENDER_RECEIPT_MISMATCH' });
  }
});

test('fractional frame sampling clamps the export range to the source while keeping the planned frame count', () => {
  const adapter = new MhAdapter('fixture');
  const output = adapter.renderOptions({...spec,frameCount:180},6);
  assert.equal(output.duration,6);
  assert.equal(Math.ceil(output.duration*output.fps-1e-9),180);
  assert.equal(adapter.renderOptions({...spec,format:'mov',codec:'prores-4444',alpha:'straight'},5).alpha,'straight');
});

test('bridge render labels its persistent owner independently from image settings', async () => {
  const { adapter, output, calls } = rendered();
  await adapter.render('/fixture/project', output, spec, new AbortController().signal, 5, 'task-fixture');
  assert.deepEqual(calls[0].slice(-2), ['--owner', 'bridge-davinci:task-fixture']);
  assert.equal(JSON.parse(calls[0][3]).owner, undefined);
});

function sourceConflict(statusChanges = {}, diagnostic = { error: 'Workspace inputs changed during export' }) {
  const adapter = new MhAdapter('public-mh-fixture'), calls = [];
  const failure = new BridgeError('PROCESS_FAILED', 'CLI failed', 'process', false, { stderr: JSON.stringify(diagnostic) });
  const status = { id: 'owned-export', owner: 'bridge-davinci:task-owned', phase: 'failed', locked: false, saved: false,
    error: 'Workspace inputs changed during export', ...statusChanges };
  adapter.json = async args => { calls.push(args); if (args[1] === 'status') return status; throw failure; };
  return { adapter, failure, calls };
}

test('source edits during an owned bridge render explain the conflict after terminal host readback', async () => {
  for (const phase of ['failed', 'cancelled']) {
    const { adapter, calls } = sourceConflict({ phase });
    await assert.rejects(adapter.render('/fixture/project', '/fixture/output.mov', spec, new AbortController().signal, 5, 'task-owned'), error => {
      assert.equal(error.code, 'VERSION_CONFLICT'); assert.equal(error.stage, 'render');
      assert.match(error.message, /工程内容已改变/); assert.match(error.nextStep, /重新确认/);
      assert.deepEqual(error.details, { taskId: 'task-owned', renderId: 'owned-export' }); return true;
    });
    assert.equal(calls.length, 2);
  }
});

test('source-conflict explanations never infer another, active or saved export as our failed render', async () => {
  for (const change of [{ owner: 'bridge-davinci:another-task' }, { owner: undefined }, { phase: 'rendering' }, { locked: true },
    { saved: true }, { error: 'Export cancelled' }, { id: undefined }]) {
    const { adapter, failure } = sourceConflict(change);
    await assert.rejects(adapter.render('/fixture/project', '/fixture/output.mov', spec, new AbortController().signal, 5, 'task-owned'), error => error === failure);
  }
  const { adapter, failure, calls } = sourceConflict({}, { error: 'Encoder failed' });
  await assert.rejects(adapter.render('/fixture/project', '/fixture/output.mov', spec, new AbortController().signal, 5, 'task-owned'), error => error === failure);
  assert.equal(calls.length, 1);
});

test('unavailable source-conflict readback retains the original failure without retrying or cancelling', async () => {
  const { adapter, failure, calls } = sourceConflict();
  const read = adapter.json; adapter.json = async args => { if (args[1] === 'status') throw new Error('Disconnected'); return read(args); };
  await assert.rejects(adapter.render('/fixture/project', '/fixture/output.mov', spec, new AbortController().signal, 5, 'task-owned'), error => error === failure);
  assert.equal(calls.length, 1);
});
