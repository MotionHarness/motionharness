import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { zipSync } from 'fflate';
import { MhAdapter, dependencyHash } from '../dist/adapters/mh.js';
import { spec, tempDir } from './helpers.mjs';
import { BridgeError } from '../dist/core/errors.js';

for (const projectType of ['standard', 'pro']) test(projectType + ' verifies VMG content with legacy and native builder diagnostics', async t => {
  const project = await tempDir(t, 'bridge-source-');
  const standard = projectType === 'standard';
  if (!standard) {
    await writeFile(join(project, 'package.json'), '{}');
    await writeFile(join(project, 'pnpm-lock.yaml'), 'lockfileVersion: 9');
  }
  const version = '1.2.3';
  let runtime = { host: { versions: { sdk: version } }, environment: {} };
  const config = { version: 3, projectType, entry: 'scene.js' };
  await writeFile(join(project, 'mh.json'), JSON.stringify(config));
  const document = { revision: 1, projectType, settings: { width: 1280, height: 720, fps: 30, duration: 4 }, ...(standard ? { audio: [] } : { instances: {} }) };
  const state = { projectType, sourceCurrent: true, sourceHash: 'scene-source', document, sourceAssets: [], schema: { components: {} } };
  const adapter = new MhAdapter('public-mh-fixture');
  adapter.version = async () => `mh ${version}`;
  adapter.json = async (args, directory) => {
    switch (args[0]) {
      case 'inspect':
        assert.deepEqual(args, ['inspect', '--view', 'full']);
        assert.equal(directory, project);
        return state;
      case 'doctor':
        return { project: { sdk: { version }, dependencies: { required: !standard, prepared: true } }, ...runtime };
      case 'bridge':
        return { sha256: 'host' };
      case 'daemon':
        return { running: true, instanceId: 'daemon', version, hostIdentity: 'host', sessions: [{ directory: project, sessionId: 'session' }] };
      case 'pack': {
        const files = {
          'work/mh.json': Buffer.from(JSON.stringify(config)),
          'work/document.json': Buffer.from(JSON.stringify(document)),
          'work/scene.js': Buffer.from('export function mount() {}'),
        };
        const inventory = Object.entries(files).map(([path, bytes]) => ({ path, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }));
        const manifest = { format: 'mh-project', version: 2, projectType, files: inventory };
        await writeFile(args[1], zipSync({ ...files, 'manifest.json': Buffer.from(JSON.stringify(manifest)) }));
        return;
      }
      default:
        assert.fail(`Unexpected CLI command: ${args.join(' ')}`);
    }
  };
  const silent = await adapter.inspect(project);
  assert.equal(silent.coverage, 'public-package-v1');
  assert.equal(silent.audioPresent, false);
  runtime = { host: { builder: 'rust-rolldown', builderVersion: 'rust-rolldown-4', prebuiltShellsDigest: 'a'.repeat(64) } };
  const native = await adapter.inspect(project);
  assert.equal(native.coverage, 'public-package-v1');
  assert.notEqual(native.runtimeIdentity, silent.runtimeIdentity);
  runtime.host.sceneBuilder = join(project, 'relocated');
  assert.equal((await adapter.inspect(project)).contentVersion, native.contentVersion);
  runtime.host.prebuiltShellsDigest = 'b'.repeat(64);
  assert.notEqual((await adapter.inspect(project)).contentVersion, native.contentVersion);
  runtime.host.prebuiltShellsDigest = 'invalid';
  await assert.rejects(adapter.inspect(project), { name: 'ZodError' });
  runtime.host.prebuiltShellsDigest = 'a'.repeat(64);
  if (!standard) return;
  document.audio.push({ src: 'voice.wav', start: 0 });
  const withAudio = await adapter.inspect(project);
  assert.equal(withAudio.audioPresent, true);
  assert.notEqual(withAudio.contentVersion, native.contentVersion);
});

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

test('a Pro project without its dependency files is reported as an incomplete project, not a raw file error', async t => {
  const project = await tempDir(t, 'pro-deps-');
  await writeFile(join(project, 'package.json'), '{}');
  await assert.rejects(dependencyHash(project, true), error => error instanceof BridgeError && error.code === 'SOURCE_MISSING' && /pnpm-lock\.yaml/.test(error.message));
  assert.equal(typeof await dependencyHash(project, false), 'string');
});
