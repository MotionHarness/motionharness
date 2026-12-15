import { mkdtemp, mkdir, readFile, writeFile, rm, realpath, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Bridge } from '../dist/core/bridge.js';
import { BridgeError } from '../dist/core/errors.js';
import { digest } from '../dist/core/hash.js';

export const scope = { databaseId: 'database-fixture', projectId: 'project-fixture' };
export const spec = { width: 1920, height: 1080, fps: { num: 30000, den: 1001 }, startFrame: 0, frameCount: 30, quality: 'high', color: 'sdr-rec709', alpha: 'none' };
export const info = { width: spec.width, height: spec.height, fps: spec.fps, frameCount: spec.frameCount, audioStreams: 0, codec: 'h264' };
export function observation(version = 'v1') { return { contentVersion: version, coverage: 'observed-public-state', cliVersion: 'mh-fixture', sdkVersion: 'sdk-fixture', audioPresent: false, observedAt: '2026-01-01T00:00:00Z', settings: { width: 1920, height: 1080, fps: 30, duration: 5 } }; }

export async function tempDir(t, prefix = 'mh-bridge-test-') {
  const temporary = fileURLToPath(new URL('../../../../.tmp/bridge-tests/', import.meta.url));
  await mkdir(temporary, { recursive: true });
  const root = await realpath(await mkdtemp(join(temporary, prefix)));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
export function withEnv(t, overrides) {
  const keys = Object.keys(overrides), saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  t.after(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
}
export function stub(t, target, key, impl) {
  const original = target[key];
  target[key] = impl;
  t.after(() => { target[key] = original; });
}
export const runnerRequest = (f, operation, input = {}, workspace = f.bridge.store.root) => ({
  operation, workspace, input, configRoot: join(f.root, 'config'), componentRoot: join(f.root, 'component'), cliPath: '/fixture/mh', workerMode: 'manual',
});
export const bridgeMetadata = (binding, artifactId) => JSON.stringify({
  schemaVersion: 1, bindingId: binding.id, sourceId: binding.sourceId, ...(artifactId === undefined ? {} : { artifactId }),
});
export const catalogBytes = target => readFile(('store' in target ? target.store : target).path('catalog.json'));

export class FakeMh {
  current = observation(); renderCalls = 0; openCalls = []; failRender = false;
  async projectPath(path) { try { return await realpath(path); } catch { throw new BridgeError('SOURCE_MISSING', 'missing'); } }
  async inspect(path) { await this.projectPath(path); return structuredClone(this.current); }
  async plan() { return { frameCount: 30 }; }
  async render(_path, output, _spec, signal) {
    this.renderCalls++;
    if (this.onRender) return this.onRender(output, signal);
    if (this.failRender) throw new BridgeError('BUILD_FAILED', 'fixture failure');
    await writeFile(output, 'fake-mp4-for-unit-test-only');
    return { id: 'fixture-mh-render', path: output, format: 'mp4', complete: true };
  }
  async openStudio(path) { this.openCalls.push(path); return { url: 'http://localhost:1234/temporary-session' }; }
  async capabilities() { return { version: 'mh-fixture' }; }
}
export class FakeHost {
  replaceCalls = 0; insertCalls = 0; medias = {}; failOnReplace = 0;
  timelineData = { scope, timelineId: 'timeline-fixture', name: 'fixture', fps: spec.fps, startFrame: 86400, endFrame: 86500, items: [], complete: true, unsupported: [], fingerprint: 'timeline-v1' };
  async capabilities() { return { version: 'fixture' }; }
  async findImport() { return null; }
  async timeline() { return structuredClone(this.timelineData); }
  async media(_scope, id) { return structuredClone(this.medias[id] ?? { scope, mediaPoolItemId: id, path: '/fixture/old.mp4', metadata: {}, uses: [], usageScanComplete: true, fingerprint: `media-${id}-v1`, clipProperties: { Frames: spec.frameCount, FPS: spec.fps.num / spec.fps.den, Resolution: `${spec.width}x${spec.height}`, 'Audio Ch': '0', 'Proxy Media Path': '' } }); }
  async mediaUsages(s, id) { return this.media(s, id); }
  async replace(s, id, path, expectedFingerprint, metadata, _repair, publication) {
    this.replaceCalls++;
    if (this.replaceCalls === this.failOnReplace) throw new BridgeError('PROCESS_FAILED', 'fixture adapter interrupted');
    const before = await this.media(s, id);
    if (before.fingerprint !== expectedFingerprint) throw new BridgeError('VERSION_CONFLICT', 'fixture conflict');
    if (publication) { await mkdir(join(path, '..'), { recursive: true }); await copyFile(publication.sourcePath, path); }
    const actual = { ...before, path, metadata, fingerprint: digest({ path, metadata }) };
    this.medias[id] = actual;
    if (this.afterReplace) await this.afterReplace();
    return structuredClone(actual);
  }
  async insert(p) {
    this.insertCalls++;
    if (this.failInsert) throw new BridgeError('PROCESS_TIMEOUT', 'fixture ambiguous host result');
    const sourceFps = p.outputSpec?.fps ?? spec.fps, rate = sourceFps.num / sourceFps.den, timelineRate = this.timelineData.fps.num / this.timelineData.fps.den;
    const frames = Math.floor((p.sourceOut - p.sourceIn) * timelineRate / rate + 1e-9);
    const sourceStartTime = p.sourceIn / rate, sourceEndTime = Math.min((p.outputSpec?.frameCount ?? spec.frameCount) / rate, sourceStartTime + (frames - 1) / timelineRate + 1 / rate);
    const item = { id: `item-fixture-${this.insertCalls}`, timelineId: p.timelineId, track: p.track, startFrame: p.recordFrame, endFrame: p.recordFrame + frames, sourceIn: p.sourceIn, sourceOut: p.sourceOut, sourceStartTime, sourceEndTime, mediaPoolItemId: 'media-created', unsupported: [] };
    if (p.intrinsic) item.intrinsicEntry = { schemaVersion: 1, identity: { ...p.scope, ...p.intrinsic, mediaPoolItemId: item.mediaPoolItemId }, graphFingerprint: 'fixture-owned-graph' };
    const before = await this.media(p.scope, p.existingMediaPoolItemId ?? 'media-created');
    const media = { ...before, scope: p.scope, mediaPoolItemId: p.existingMediaPoolItemId ?? 'media-created', path: p.filePath, metadata: p.metadata, uses: [...before.uses, item], usageScanComplete: true, fingerprint: 'media-created-v1' };
    this.medias['media-created'] = media;
    return { media, item };
  }
}
export async function fixture(t) {
  const root = await tempDir(t);
  const project = join(root, 'project'); await mkdir(project);
  const mh = new FakeMh(), host = new FakeHost();
  const media = { capabilities: async () => ({ version: 'fixture' }), probe: async () => structuredClone(info) };
  const bridge = new Bridge(join(root, 'workspace'), mh, host, media);
  await bridge.initialize();
  const bound = await bridge.bind({ projectPath: project, name: '同名工程', resolve: { ...scope, mediaPoolItemId: 'media-fixture' }, idempotencyKey: 'bind-fixture' });
  return { root, project, bridge, mh, host, media, source: bound.source, binding: bound.binding };
}
export async function runTask(f, operation, input) {
  const submitted = await f.bridge.submit(operation, input);
  await f.bridge.runJob(submitted.taskId);
  return f.bridge.job(submitted.taskId);
}
export async function adoptFixture(f, policy = 'unverified', key = 'adopt-fixture') {
  const file = join(f.root, 'manual.mp4'); await writeFile(file, 'fake-manual-file');
  const job = await runTask(f, 'adopt', { sourceId: f.source.id, filePath: file, outputSpec: spec, policy, idempotencyKey: key });
  return { taskId: job.id, job, artifact: (await f.bridge.store.read()).artifacts[job.results[0].artifactId] };
}
export function syncRequest(binding, key = 'sync-fixture', version = 'v1') { return { targets: [{ bindingId: binding.id, expectedRevision: binding.revision, expectedContentVersion: version }], outputSpec: spec, purpose: 'preview', idempotencyKey: key }; }
