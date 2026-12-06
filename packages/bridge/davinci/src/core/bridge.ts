import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, resolve } from 'node:path';
import { constants } from 'node:fs';
import lockfile from 'proper-lockfile';
import { MhAdapter } from '../adapters/mh.js';
import { ResolveAdapter } from '../adapters/resolve.js';
import { MediaAdapter } from '../adapters/media.js';
import { assert, BridgeError, errorResult } from './errors.js';
import { digest, fileDigest } from './hash.js';
import { actionPrepareSchema, adoptSchema, applyArtifactSchema, associationRestoreSchema, bindSchema, duplicateSchema, exportSchema, insertSchema, preflightSchema, prepareSchema, relinkSchema, renderSchema, syncSchema, sendSchema, updateSchema, restoreSchema, outputSpecSchema, sameOutputSpec, terminalPhases } from './model.js';
import type { Artifact, Binding, Catalog, Job, JobPhase, Observation, OutputSpec, PreflightReceipt, ResolveMedia, Scope, Source, TimelineItem } from './model.js';
import { Store } from './store.js';
import { BRIDGE_VERSION } from '../version.js';
import { selectedSource } from './selection.js';
import { LegacyConversion, legacyConvertSchema } from './legacy-conversion.js';

const now = () => new Date().toISOString();
const id = (prefix: string) => `${prefix}-${randomUUID()}`;
type InstanceJournal = { sourceId: string; artifactId: string; bindingId: string; originalBindingId: string; expectedRevision: number; params: Record<string, unknown> };
type InstanceResult = { media: ResolveMedia; item: TimelineItem; oldMedia: ResolveMedia; unchangedOtherUses: boolean };
type DuplicateJournal = { sourceId: string; originalSourceId: string; destination: string; contentVersion: string; artifactId?: string };
function get<T>(map: Record<string, T>, key: string, type: string): T {
  const value = Object.hasOwn(map, key) ? map[key] : undefined;
  assert(value, 'OBJECT_MISSING', `${type} 不存在。`, { id: key });
  return value;
}
function prior(catalog: Catalog, key: string, hash: string) {
  const found = Object.hasOwn(catalog.idempotency, key) ? catalog.idempotency[key] : undefined;
  if (found) assert(found.hash === hash, 'IDEMPOTENCY_CONFLICT', '同一幂等键已用于不同参数。');
  return found?.result;
}
export function normalizeJobRequest(operation: Job['operation'], input: unknown) {
  const schemas = { send: sendSchema, update: updateSchema, restore: restoreSchema, sync: syncSchema, insert: insertSchema, apply: applyArtifactSchema, adopt: adoptSchema, render: renderSchema, export: exportSchema, duplicate: duplicateSchema, prepare: prepareSchema, 'legacy-convert': legacyConvertSchema };
  return schemas[operation].parse(input);
}
function metadata(bindingId: string, sourceId: string, artifactId: string) {
  return { 'motionharness.bridge': JSON.stringify({ schemaVersion: 1, bindingId, sourceId, artifactId }) };
}
function rememberObservation(source: Source, observation: Observation) {
  const previousTime = Date.parse(source.observation?.observedAt ?? ''), observedTime = Date.parse(observation.observedAt);
  // Inspection and rendering can finish out of order. Keep the newest observed
  // source evidence without changing the source's location revision.
  if (!source.observation || !Number.isFinite(previousTime) || Number.isFinite(observedTime) && observedTime >= previousTime) source.observation = observation;
}
export function nativeTimelineFrames(sourceFrames: number, sourceFps: OutputSpec['fps'], timelineFps: OutputSpec['fps']) {
  const frames = Number(BigInt(sourceFrames) * BigInt(timelineFps.num) * BigInt(sourceFps.den) / (BigInt(timelineFps.den) * BigInt(sourceFps.num)));
  assert(Number.isSafeInteger(frames) && frames > 0, 'INVALID_RANGE', '源区间不足一个目标时间线帧。');
  return frames;
}
function insertionMatches(item: TimelineItem, request: ReturnType<typeof insertSchema.parse>, spec: OutputSpec, timelineFps: OutputSpec['fps']) {
  const frames = nativeTimelineFrames(request.sourceOut - request.sourceIn, spec.fps, timelineFps);
  if (item.timelineId !== request.timelineId || item.track !== request.track || item.startFrame !== request.recordFrame || item.endFrame !== request.recordFrame + frames) return false;
  if (timelineFps.num * spec.fps.den === spec.fps.num * timelineFps.den) return item.sourceIn === request.sourceIn && item.sourceOut === request.sourceOut;
  const start = request.sourceIn * spec.fps.den / spec.fps.num;
  const end = Math.min(spec.frameCount * spec.fps.den / spec.fps.num, start + (frames - 1) * timelineFps.den / timelineFps.num + spec.fps.den / spec.fps.num);
  return typeof item.sourceStartTime === 'number' && typeof item.sourceEndTime === 'number' && Math.abs(item.sourceStartTime - start) < 1e-6 && Math.abs(item.sourceEndTime - end) < 1e-6;
}
function artifactState(artifact: Artifact): Binding['state'] {
  if (artifact.verification === 'manual-pinned') return 'manual-pinned';
  if (artifact.verification === 'bridge-verified' && artifact.receipt && artifact.media.validation?.fullDecode) return artifact.purpose === 'final' ? 'ready-final' : 'ready-preview';
  return artifact.purpose === 'preview' && artifact.verification === 'observed-public-state' ? 'ready-preview' : 'version-unverified';
}
function recordBindingApplication(binding: Binding, artifact: Artifact, actual: ResolveMedia, revision: number, mediaRelativePath = binding.mediaRelativePath) {
  Object.assign(binding, { ...(mediaRelativePath ? { mediaRelativePath } : {}), artifactId: artifact.id,
    appliedContentVersion: artifact.contentVersion, state: artifactState(artifact), lastReadback: actual, revision });
  return { bindingId: binding.id, artifactId: artifact.id, revision: binding.revision, state: binding.state, actual, applied: true };
}
function assertInstanceUsages(media: ResolveMedia) {
  assert(media.usageScanComplete && media.uses.every(i => i.unsupported.length === 0), 'UNSUPPORTED_TIMELINE_ITEM', '当前片段包含尚未验证的处理，未执行自动更新。', { uses: media.uses, usageScanComplete: media.usageScanComplete });
}
function checkOwnership(binding: Binding, media: ResolveMedia) {
  assert(media.mediaPoolItemId === binding.resolve.mediaPoolItemId && digest(media.scope) === digest({ databaseId: binding.resolve.databaseId, projectId: binding.resolve.projectId }),
    'VERSION_CONFLICT', '读取的原素材与绑定目标不同。');
  if (!binding.artifactId) return;
  let link: { schemaVersion?: number; bindingId?: string; sourceId?: string; artifactId?: string } = {};
  try {
    const value: unknown = JSON.parse(media.metadata['motionharness.bridge'] ?? '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) link = value;
  } catch { /* Unknown metadata is a conflict. */ }
  assert(link.schemaVersion === 1 && link.bindingId === binding.id && link.sourceId === binding.sourceId && link.artifactId === binding.artifactId, 'VERSION_CONFLICT', 'Resolve 关联元数据已改变，未覆盖其他控制端的关联。');
}
function checkObservation(obs: Observation, spec: OutputSpec) {
  assert(!obs.audioPresent, 'AUDIO_UNSUPPORTED', 'MotionHarness 工程包含音频组件或视频原件音轨，首版画面桥接不丢弃这些声音。');
  assert([[25, 1], [30, 1], [30000, 1001]].some(([n, d]) => n! * spec.fps.den === spec.fps.num * d!), 'UNSUPPORTED_FPS', '首版支持 25、30 和 30000/1001 fps。');
  assert((spec.startFrame + spec.frameCount - 1) * spec.fps.den / spec.fps.num < obs.settings.duration + 1e-8, 'OUTPUT_SPEC_MISMATCH', '指定源区间超过 MotionHarness 工程时长。');
}
function checkReplacementSpec(media: ResolveMedia, artifact: { spec: OutputSpec }) {
  const properties = media.clipProperties;
  assert(properties, 'OUTPUT_SPEC_UNVERIFIED', '无法读取现有 Resolve 素材规格，未执行替换。');
  assert(properties['Audio Ch'] === '0' || properties['Audio Ch'] === 0, 'AUDIO_UNSUPPORTED', '现有媒体含音频或音频状态未知，未执行画面替换。');
  const resolution = /^(\d+)\s*x\s*(\d+)$/i.exec(String(properties.Resolution));
  assert(resolution && Number(resolution[1]) === artifact.spec.width && Number(resolution[2]) === artifact.spec.height
    && Number(properties.Frames) === artifact.spec.frameCount
    && Math.abs(Number(properties.FPS) - artifact.spec.fps.num / artifact.spec.fps.den) < 0.0001,
  'OUTPUT_SPEC_MISMATCH', '替换必须保留原媒体的尺寸、帧数和帧率。', { actual: properties, expected: artifact.spec });
  assert(!properties['Proxy Media Path'], 'PROXY_UNSUPPORTED', '素材已关联代理，当前自动替换路径尚未验收。');
}

export class Bridge {
  readonly store: Store;
  constructor(root: string, readonly mh = new MhAdapter(), readonly host = new ResolveAdapter(), readonly media = new MediaAdapter()) { this.store = new Store(root); }

  async initialize() { await this.store.mutate(() => undefined); return { workspace: this.store.root, schemaVersion: 1 }; }
  async legacyPreview(input: unknown) {
    return this.store.withLock('operations', () => new LegacyConversion(this.store, this.host).preview(input));
  }
  async capabilities() {
    const results = await Promise.allSettled([this.mh.capabilities(), this.host.capabilities(), this.media.capabilities()]);
    const names = ['cli', 'resolveScripting', 'media'];
    return {
      bridge: { version: BRIDGE_VERSION, component: 'davinci', platform: `${process.platform}-${process.arch}` },
      dependencies: Object.fromEntries(results.map((result, index) => [names[index]!, result.status === 'fulfilled' ? { available: true, details: result.value } : { available: false, error: errorResult(result.reason) }])),
      carrier: 'rendered-media',
      entry: { implementation: 'thin-native-entry', automaticAttachment: false, nativeValidation: 'pending' },
      outputs: [{ format: 'mp4', codec: 'h264', alpha: 'none' }, { format: 'mov', codec: 'prores-4444', alpha: 'straight' }, { format: 'mov', codec: 'prores-4444-xq', alpha: 'straight' }],
      legacyConversion: { stability: 'experimental', structuralAndPictureValidation: 'isolated-cases-passed', subsequentHostStability: 'not-validated',
        reason: '含旧 Fusion 生成器的隔离工程在后续切换时间线设置时出现过宿主无响应；转换仅在复制时间线上进行。' },
      limitations: ['固定路径更新后暂停预览可能保留旧帧；定格画面可能仍显示旧版本。', '侧栏入口需手动附加；已关联代理的原素材暂不支持自动更新。', '旧生成器转换为实验性功能，后续宿主稳定性尚未通过验收。'],
    };
  }

  async bind(input: unknown) {
    const request = bindSchema.parse(input), hash = digest({ operation: 'bind', request });
    const existing = prior(await this.store.read(), request.idempotencyKey, hash);
    if (existing) return existing;
    const path = await this.mh.projectPath(resolve(request.projectPath));
    const observation = await this.mh.inspect(path);
    const actual = request.resolve ? await this.host.media(request.resolve, request.resolve.mediaPoolItemId) : undefined;
    return this.store.mutate(catalog => {
      const cached = prior(catalog, request.idempotencyKey, hash);
      if (cached) return cached;
      let source = Object.values(catalog.sources).find(s => this.store.path(s.locator) === path);
      if (!source) {
        source = { id: id('source'), name: request.name ?? observation.projectTitle ?? basename(path), locator: this.store.locate(path), revision: 1, createdAt: now(), observation };
        catalog.sources[source.id] = source;
      } else { rememberObservation(source, observation); if (request.name) source.name = request.name; }
      let binding: Binding | undefined;
      if (request.resolve && actual) {
        if (actual.metadata['motionharness.bridge']) {
          let link: { bindingId?: string; sourceId?: string; artifactId?: string } = {};
          try { link = JSON.parse(actual.metadata['motionharness.bridge']); } catch { /* Invalid ownership data is not replaced. */ }
          const known = link.bindingId ? catalog.bindings[link.bindingId] : undefined;
          const importedScope = known && (known.resolve.projectId !== request.resolve.projectId || known.resolve.databaseId !== request.resolve.databaseId);
          assert(link.sourceId === source.id && known && (importedScope || known.resolve.mediaPoolItemId === actual.mediaPoolItemId), 'BINDING_CONFLICT', '该媒体携带其他工作目录或对象的桥接身份；先恢复对应清单或显式处理迁移，未覆盖其关联。');
        }
        const matches = Object.values(catalog.bindings).filter(b => digest(b.resolve) === digest(request.resolve));
        assert(matches.length <= 1, 'BINDING_CONFLICT', '同一原素材存在多个关联，未猜测目标。');
        binding = matches[0];
        assert(!binding || binding.sourceId === source.id, 'BINDING_CONFLICT', '该媒体池对象已关联其他 MotionHarness 工程。');
        if (!binding) {
          binding = { id: id('binding'), sourceId: source.id, resolve: request.resolve, revision: 1, state: 'unbound', lastReadback: actual, createdAt: now() };
          catalog.bindings[binding.id] = binding;
        }
      }
      const result = { source, binding: binding ?? null };
      catalog.idempotency[request.idempotencyKey] = { hash, result };
      return result;
    });
  }

  async listBindings(scope?: Scope, offset = 0, limit = 100) {
    const catalog = await this.store.read();
    const bindings = Object.values(catalog.bindings).filter(b => !scope || (b.resolve.databaseId === scope.databaseId && b.resolve.projectId === scope.projectId));
    return { sources: Object.values(catalog.sources), bindings: bindings.slice(offset, offset + limit), artifacts: Object.values(catalog.artifacts), total: bindings.length, nextOffset: offset + limit < bindings.length ? offset + limit : null };
  }

  async inspect(sourceId?: string, bindingId?: string) {
    assert(Boolean(sourceId) !== Boolean(bindingId), 'INVALID_REQUEST', '需要且只能提供 sourceId 或 bindingId。');
    if (bindingId) return this.inspectStatus(bindingId);
    const source = get((await this.store.read()).sources, sourceId!, '源');
    const present = await stat(this.store.path(source.locator)).then(info => info.isDirectory(), () => false);
    return { source, current: source.observation, contentChecked: false, state: present ? 'unbound' : 'source-missing',
      ...(!present ? { error: { code: 'SOURCE_MISSING', message: '找不到源工程目录。' } } : {}) };
  }

  // Export requires fresh content and full file evidence. Routine reads do not.
  private async inspectForExport(bindingId: string) {
    const catalog = await this.store.read();
    const binding = get(catalog.bindings, bindingId, '绑定');
    const source = get(catalog.sources, binding.sourceId, '源');
    const artifact = binding.artifactId ? catalog.artifacts[binding.artifactId] : undefined;
    const artifactAvailable = artifact ? await fileDigest(this.store.artifactPath(artifact.relativePath)).then(hash => hash === artifact.sha256, () => false) : false;
    let current: Observation;
    try { current = await this.mh.inspect(this.store.path(source.locator)); }
    catch (error) { return { source, binding, artifact, state: (error as BridgeError).code === 'SOURCE_MISSING' ? 'source-missing' : 'failed', error: errorResult(error), priorArtifactRemainsAvailable: artifactAvailable }; }
    await this.store.mutate(c => {
      const saved = get(c.sources, source.id, '源');
      assert(saved.revision === source.revision && saved.locator === source.locator, 'VERSION_CONFLICT', '检查期间工程位置已改变。');
      rememberObservation(saved, current);
    });
    const actual = await this.host.media(binding.resolve, binding.resolve.mediaPoolItemId);
    let state = binding.state;
    if (artifact && resolve(actual.path) !== this.store.bindingPath(binding, artifact)) state = 'stale';
    else if (binding.appliedContentVersion && binding.appliedContentVersion !== current.contentVersion) state = 'stale';
    else if (artifact?.verification === 'bridge-verified' && (!current.runtimeIdentity || artifact.receipt?.runtimeIdentity !== current.runtimeIdentity)) state = 'stale';
    if (artifact && (!artifactAvailable || await fileDigest(this.store.bindingPath(binding, artifact)).catch(() => null) !== artifact.sha256)) state = 'failed';
    if (artifact) {
      try { checkOwnership(binding, actual); }
      catch { state = 'failed'; }
    }
    if (current.audioPresent) state = 'unsupported';
    const jobs = Object.values(catalog.jobs).filter(j => !terminalPhases.includes(j.phase) && JSON.stringify(j.request).includes(binding.id));
    return { source, current, binding, artifact, actual, state, activeJobs: jobs, priorArtifactRemainsAvailable: artifactAvailable };
  }
  /** Routine status checks identity and availability, not content or timelines.
   * Fresh content and complete file validation happen before mutations/export. */
  async inspectStatus(bindingId: string) {
    const catalog = await this.store.read(), binding = get(catalog.bindings, bindingId, '绑定');
    const source = get(catalog.sources, binding.sourceId, '源');
    const artifact = binding.artifactId ? catalog.artifacts[binding.artifactId] : undefined;
    const base = { source, binding, artifact, current: source.observation, contentChecked: false };
    try {
      const sourcePresent = await stat(this.store.path(source.locator)).then(info => info.isDirectory(), () => false);
      if (!sourcePresent) return { ...base, state: 'source-missing', error: { code: 'SOURCE_MISSING', message: '找不到源工程，请从“更多…”重新定位。' } };
      const identity = await this.host.media(binding.resolve, binding.resolve.mediaPoolItemId);
      checkOwnership(binding, identity);
      const associationVerified = Boolean(artifact && artifact.sourceId === source.id && resolve(identity.path) === this.store.bindingPath(binding, artifact));
      assert(associationVerified, 'BINDING_CONFLICT', '原素材的视频路径与已记录关联不一致。');
      const mediaPresent = await stat(identity.path).then(info => info.isFile(), () => false);
      const latest = await this.store.read();
      assert(digest(latest.bindings[binding.id]) === digest(binding) && latest.sources[source.id]?.revision === source.revision,
        'VERSION_CONFLICT', '核对期间关联或源位置已改变，请刷新状态。');
      const knownStale = binding.appliedContentVersion && source.observation && binding.appliedContentVersion !== source.observation.contentVersion;
      return { ...base, state: !mediaPresent || knownStale ? 'stale' : binding.state,
        actual: { associationVerified },
        ...(!mediaPresent ? { error: { message: '播放视频缺失，请从“更多…”恢复已应用版本。' } } : {}) };
    } catch (error) { return { ...base, state: 'failed', actual: { associationVerified: false }, error: errorResult(error) }; }
  }

  /** Prepare a fixed human-readable action. No catalog writes, tasks or media rendering. */
  async actionPrepare(input: unknown) {
    const request = actionPrepareSchema.parse(input);
    if (request.operation === 'send') {
      const projectPath = await this.mh.projectPath(request.projectPath);
      const current = await this.mh.inspect(projectPath);
      const spec = request.outputSpec ?? this.requestedSpec(current, request.export);
      checkObservation(current, spec);
      const destination = await this.sendDestination(spec, request);
      const connection = await this.host.call<{ scope: Scope; projectName: string }>('connection');
      assert(digest(connection.scope) === digest(destination.scope) && typeof connection.projectName === 'string' && connection.projectName.length > 0,
        'VERSION_CONFLICT', '准备发送时目标工程已改变，请重新准备。');
      return { command: 'send', title: '确认发送到达芬奇', message: '生成完整视频并插入以下位置。确认后不会改用后来选择的工程或时间线。',
        target: { projectName: connection.projectName, timelineName: destination.timeline.name, track: destination.track,
          recordFrame: destination.recordFrame, timecode: destination.timecode },
        request: { scope: destination.scope, timelineId: destination.timelineId, track: destination.track, recordFrame: destination.recordFrame,
          ...(request.name ? { name: request.name } : {}), outputSpec: spec, expectedTimelineFingerprint: destination.timeline.fingerprint,
          expectedContentVersion: current.contentVersion, idempotencyKey: request.idempotencyKey } };
    }
    const catalog = await this.store.read(), binding = get(catalog.bindings, request.bindingId, '绑定');
    assert(binding.artifactId, 'ARTIFACT_MISSING', '此关联尚无已应用视频，请先发送。');
    const source = get(catalog.sources, binding.sourceId, '源'), artifact = get(catalog.artifacts, binding.artifactId, '产物');
    const current = await this.mh.inspect(this.store.path(source.locator));
    checkObservation(current, artifact.spec);
    const previousSettings = artifact.receipt?.before.settings;
    if (previousSettings) assert(digest(previousSettings) === digest(current.settings), 'OUTPUT_SPEC_MISMATCH', '源时长、分辨率或帧率已改变，请发送为新素材。');
    const actual = await this.host.media(binding.resolve, binding.resolve.mediaPoolItemId);
    checkOwnership(binding, actual); checkReplacementSpec(actual, artifact);
    const latest = await this.store.read();
    assert(digest(latest.bindings[binding.id]) === digest(binding) && latest.sources[source.id]?.revision === source.revision,
      'VERSION_CONFLICT', '核对期间关联或源位置已改变，请重新准备。');
    assert(typeof actual.projectName === 'string' && actual.projectName.length > 0, 'INVALID_RESPONSE', '无法确认目标工程名称。');
    return { command: 'update', title: '确认更新到达芬奇', message: '生成并更新此素材的全部引用，保留当前剪辑。确认后关联或动效内容变化时会停止。',
      target: { projectName: actual.projectName, mediaName: String(actual.clipProperties?.['Clip Name'] ?? source.name) },
      request: { bindingId: binding.id, expectedRevision: binding.revision, expectedMediaFingerprint: actual.fingerprint,
        expectedContentVersion: current.contentVersion, idempotencyKey: request.idempotencyKey } };
  }

  async openStudio(sourceId: string) {
    const source = get((await this.store.read()).sources, sourceId, '源');
    // Studio URLs belong to sessions and are deliberately never persisted.
    return this.mh.openStudio(this.store.path(source.locator));
  }
  async selectedSource() {
    const selection = await this.host.selection();
    const catalog = await this.store.read();
    const result = selectedSource(catalog, selection);
    if (result.canOpen && result.target) {
      try { await this.mh.projectPath(this.store.path(catalog.sources[result.target.sourceId]!.locator)); }
      catch (error) {
        if (!(error instanceof BridgeError) || error.code !== 'SOURCE_MISSING') throw error;
        return { ...result, canOpen: false as const, status: 'source-missing', message: 'MotionHarness 工程目录不可用，请通过更多桥接操作恢复或重定位工程。' };
      }
    }
    return result;
  }
  async openSelectedStudio(expectedFingerprint: string) {
    const current = await this.selectedSource();
    assert(current.fingerprint === expectedFingerprint, 'VERSION_CONFLICT', '所选片段或关联记录已改变，请重新选择。');
    assert(current.canOpen && current.target, 'SELECTION_UNAVAILABLE', current.message);
    await this.openStudio(current.target.sourceId);
    return { opened: true, ...current.target };
  }

  async submit(operation: Job['operation'], input: unknown, selectionHash?: string) {
    const request = normalizeJobRequest(operation, input);
    const hash = digest({ operation, request });
    return this.store.mutate(catalog => {
      const cached = prior(catalog, request.idempotencyKey, hash);
      if (cached) {
        assert(catalog.idempotency[request.idempotencyKey]!.selectionHash === selectionHash, 'IDEMPOTENCY_CONFLICT', '同一幂等键已用于不同的原生片段选择。');
        return cached;
      }
      const job: Job = { id: id('task'), operation, request, phase: 'queued', createdAt: now(), updatedAt: now(), cancelRequested: false,
        progress: { completed: 0, total: operation === 'sync' || operation === 'prepare' ? (request as { targets: unknown[] }).targets.length : 1, stage: 'queued' }, results: [] };
      catalog.jobs[job.id] = job;
      const result = { taskId: job.id, phase: job.phase };
      catalog.idempotency[request.idempotencyKey] = { hash, result, ...(selectionHash ? { selectionHash } : {}) };
      return result;
    });
  }
  async job(taskId: string) {
    const job = get((await this.store.read()).jobs, taskId, '任务');
    if (!terminalPhases.includes(job.phase) && job.phase !== 'queued') {
      const active = await lockfile.check(this.store.path(`locks/job-${taskId}`), { realpath: false, stale: 15000 });
      if (!active) await this.store.mutate(c => { const current = get(c.jobs, taskId, '任务'); if (current.phase === job.phase && !terminalPhases.includes(current.phase)) Object.assign(current, { phase: 'outcome-unknown', updatedAt: now(), error: errorResult(new BridgeError('APPLY_OUTCOME_UNKNOWN', '原 worker 已不再持有任务锁，需只读核对源、产物和 Resolve 后恢复。', job.phase)) }); });
    }
    return get((await this.store.read()).jobs, taskId, '任务');
  }
  async cancel(taskId: string) {
    return this.store.mutate(c => {
      const job = get(c.jobs, taskId, '任务');
      if (terminalPhases.includes(job.phase)) return { taskId, cancelRequested: false, phase: job.phase, results: job.results };
      job.cancelRequested = true;
      if (job.phase === 'queued') job.phase = 'cancelled';
      job.updatedAt = now();
      return { taskId, cancelRequested: true, phase: job.phase, note: '取消请求与实际终态不同；应用开始后先读回结果。' };
    });
  }
  async reconcile(taskId: string, action: 'check' | 'resume' | 'keep-original' = 'check') {
    get((await this.store.read()).jobs, taskId, '任务');
    try {
      return await this.store.withLock(`job-${taskId}`, () => this.store.withLock('operations', async () => {
        let job = get((await this.store.read()).jobs, taskId, '任务');
        assert(action !== 'keep-original' || ['legacy-convert', 'duplicate'].includes(job.operation), 'INVALID_REQUEST', 'keep-original 仅用于取消旧生成器隔离转换，或尚未进入原生步骤的源副本准备。');
        if (job.operation === 'duplicate' && job.phase === 'cancelled' && job.results.some(result => result.status === 'partial-source-retained' && result.keptOriginal === true)) {
          assert(action !== 'resume', 'RECOVERY_CONFLICT', '该次复制已明确结束，保留的目录不会被重新写入；请使用新的保存位置提交新任务。');
          return { ...job, recovery: { checked: true, keptOriginal: true, nativeStarted: false } };
        }
        if (job.phase === 'completed' || job.phase === 'queued' && action !== 'keep-original') return job;
        if (job.error?.code === 'WORKER_START_FAILED' && job.error.details?.neverStarted === true) {
          assert(job.phase === 'failed' && !job.workerPid && !job.resolveJobId && Object.keys(job.journal ?? {}).length === 0 && job.results.length === 0,
            'RECOVERY_CONFLICT', '任务已有执行记录，不能按尚未启动恢复。');
          assert(action !== 'keep-original', 'INVALID_REQUEST', '此任务尚未启动，可恢复原任务或直接保留失败记录。');
          if (action === 'resume') await this.patchJob(taskId, { phase: 'queued', cancelRequested: false, error: undefined });
          return { ...get((await this.store.read()).jobs, taskId, '任务'), recovery: { checked: true, neverStarted: true, canResume: true, resumed: action === 'resume' } };
        }
        const catalog = await this.store.read();
        const journal = job.journal ?? {};
        let reconciled = false, nativeRecovery: Record<string, unknown> | undefined;
        if (job.operation === 'legacy-convert') {
          const recovered = await new LegacyConversion(this.store, this.host).recover(job.request, { taskId, action });
          nativeRecovery = recovered.native;
          if (recovered.keptOriginal && recovered.result) {
            await this.patchJob(taskId, { phase: 'cancelled', cancelRequested: true, error: undefined, results: [recovered.result], progress: { ...job.progress, stage: 'partial-copy-retained' } });
            return { ...get((await this.store.read()).jobs, taskId, '任务'), recovery: { keptOriginal: true, native: nativeRecovery } };
          }
          if (recovered.completed && recovered.result) { await this.patchJob(taskId, { results: [recovered.result] }); reconciled = true; }
          else if (action === 'resume') assert(recovered.canResume, 'RECOVERY_CONFLICT', '隔离副本中的转换尚未确认完成。原时间线保留，未重新创建副本或覆盖后续修改。', recovered);
        } else if (job.operation === 'insert' || (job.operation === 'send' && journal.insert)) {
          const request = insertSchema.parse(job.operation === 'send' ? journal.insertRequest : job.request), checkpoint = journal.insert as { bindingId: string; mediaRelativePath?: string; previousBinding?: Binding; previousItemIds: string[]; intrinsicEntryRequired?: boolean; nativeJournal?: string; nativeToken?: string; timelineFps?: OutputSpec['fps'] } | undefined;
          let actual = checkpoint ? await this.host.findBinding(request.scope, checkpoint.bindingId) : null;
          const artifact = get(catalog.artifacts, request.artifactId, '产物');
          const expectedMetadata = checkpoint ? metadata(checkpoint.bindingId, request.sourceId, artifact.id) : undefined;
          if (checkpoint?.nativeJournal) {
            const progress = await readFile(this.store.path(checkpoint.nativeJournal), 'utf8').then(JSON.parse).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
            if (progress) {
              assert(progress.schemaVersion === 1 && progress.token === checkpoint.nativeToken && progress.originalFingerprint === request.expectedTimelineFingerprint
                && digest(progress.scope) === digest(request.scope) && progress.timelineId === request.timelineId && digest(progress.metadata) === digest(expectedMetadata), 'RECOVERY_CONFLICT', '原生插入记录与任务身份不同，未继续执行。');
              request.expectedTimelineFingerprint = progress.timelineFingerprint;
            }
          }
          if (!actual && checkpoint) {
            actual = await this.host.findImport(request.scope, this.store.artifactPath(checkpoint.mediaRelativePath ?? artifact.relativePath));
            if (actual) assert(actual.usageScanComplete && actual.uses.length === 0 && !actual.metadata['motionharness.bridge'], 'RECOVERY_CONFLICT', '待恢复的导入媒体已被其他关联或剪辑使用。');
          }
          if (actual) {
            assert(checkpoint, 'RECOVERY_EVIDENCE_MISSING', '缺少宿主创建前的日志。');
            assert(resolve(actual.path) === this.store.artifactPath(checkpoint.mediaRelativePath ?? artifact.relativePath) && await fileDigest(actual.path) === artifact.sha256, 'RECOVERY_CONFLICT', 'Resolve 中的绑定文件与记录不一致。');
            const matches = actual.uses.filter(i => !checkpoint.previousItemIds.includes(i.id) && insertionMatches(i, request, artifact.spec, checkpoint.timelineFps ?? artifact.spec.fps));
            if (checkpoint.intrinsicEntryRequired) assert(matches.every(i => i.intrinsicEntry?.identity.bindingId === checkpoint.bindingId
              && i.intrinsicEntry.identity.sourceId === request.sourceId && i.intrinsicEntry.identity.workspaceKey === digest(this.store.root)),
            'RECOVERY_CONFLICT', '目标位置存在片段，但其固有入口已丢失或身份不同，未把普通片段当作成功插入。');
            assert(matches.length <= 1, 'RECOVERY_CONFLICT', '发现多个符合位置的对象，未猜测恢复结果。');
            if (matches.length === 1) {
              const recoveredMedia = actual;
              await this.store.mutate(c => {
                c.bindings[checkpoint.bindingId] = { id: checkpoint.bindingId, mediaRelativePath: checkpoint.mediaRelativePath, sourceId: request.sourceId, resolve: { ...request.scope, mediaPoolItemId: recoveredMedia.mediaPoolItemId }, revision: (checkpoint.previousBinding?.revision ?? 0) + 1,
                  state: artifactState(artifact), artifactId: artifact.id, appliedContentVersion: artifact.contentVersion, lastReadback: recoveredMedia, createdAt: checkpoint.previousBinding?.createdAt ?? now() };
                const saved = get(c.jobs, taskId, '任务'); saved.results = [{ bindingId: checkpoint.bindingId, artifactId: artifact.id, item: matches[0], actual: recoveredMedia, applied: true, recovered: true }];
              });
              reconciled = true;
            } else {
              assert((await this.host.timeline(request.scope, request.timelineId)).fingerprint === request.expectedTimelineFingerprint, 'RECOVERY_CONFLICT', '没有已创建片段，目标时间线却已改变；请读取新快照并提交新请求。');
              // Import may have succeeded before AppendToTimeline. Retain that exact media identity.
              if (action === 'resume' && !checkpoint.previousBinding) {
                if (!actual.metadata['motionharness.bridge']) actual = await this.host.bind(request.scope, actual.mediaPoolItemId, expectedMetadata!, actual.fingerprint);
                const imported = actual;
                await this.store.mutate(c => {
                  c.bindings[checkpoint.bindingId] = { id: checkpoint.bindingId, mediaRelativePath: checkpoint.mediaRelativePath, sourceId: request.sourceId, resolve: { ...request.scope, mediaPoolItemId: imported.mediaPoolItemId }, revision: 1, state: artifactState(artifact), artifactId: artifact.id, appliedContentVersion: artifact.contentVersion, lastReadback: imported, createdAt: now() };
                  c.jobs[taskId]!.journal!.insert = { ...checkpoint, initializeImported: true };
                });
              }
            }
          } else assert((await this.host.timeline(request.scope, request.timelineId)).fingerprint === request.expectedTimelineFingerprint, 'RECOVERY_CONFLICT', '无法确认未插入且目标时间线保持原样。');
          if (action === 'resume') await this.store.mutate(c => { if (job.operation === 'send') c.jobs[taskId]!.journal!.insertRequest = request; else c.jobs[taskId]!.request = request; });
        } else if (job.operation === 'restore' && journal.association) {
          const checkpoint = journal.association as { bindingId: string; artifactId: string; expectedRevision: number };
          const binding = get(catalog.bindings, checkpoint.bindingId, '绑定'), artifact = get(catalog.artifacts, checkpoint.artifactId, '产物');
          const actual = await this.host.media(binding.resolve, binding.resolve.mediaPoolItemId);
          if (actual.metadata['motionharness.bridge'] === metadata(binding.id, binding.sourceId, artifact.id)['motionharness.bridge']
            && resolve(actual.path) === this.store.bindingPath(binding, artifact) && await fileDigest(actual.path) === artifact.sha256) {
            await this.finishAssociationRestore(taskId, binding.id, checkpoint.expectedRevision, artifact, actual); reconciled = true;
          }
        } else if (job.operation === 'restore' || job.operation === 'update' || job.operation === 'apply' || job.operation === 'sync' || job.operation === 'prepare') {
          const checkpoint = journal.apply as { bindingId: string; artifactId: string; sourceId: string; expectedRevision: number; before: ResolveMedia; offlineRepair?: boolean; mediaRelativePath?: string; publication?: { sourcePath: string; sha256: string; previousSha256?: string } } | undefined;
          if (checkpoint) {
            let actual = await this.host.media(checkpoint.before.scope, checkpoint.before.mediaPoolItemId);
            const artifact = get(catalog.artifacts, checkpoint.artifactId, '产物');
            assert(catalog.bindings[checkpoint.bindingId]?.revision === checkpoint.expectedRevision || catalog.bindings[checkpoint.bindingId]?.revision === checkpoint.expectedRevision + 1 && catalog.bindings[checkpoint.bindingId]?.artifactId === artifact.id, 'RECOVERY_CONFLICT', '关联在任务中断后已经改变。');
            if (checkpoint.publication && action === 'resume' && actual.metadata['motionharness.bridge'] === checkpoint.before.metadata['motionharness.bridge']) {
              assert(actual.path === checkpoint.before.path && digest(actual.clipProperties) === digest(checkpoint.before.clipProperties),
                'RECOVERY_CONFLICT', '发布中断后原素材的路径或解释已改变。');
              actual = await this.host.replace(actual.scope, actual.mediaPoolItemId, this.store.artifactPath(checkpoint.mediaRelativePath!), actual.fingerprint,
                metadata(checkpoint.bindingId, checkpoint.sourceId, artifact.id), undefined, checkpoint.publication);
            }
            const encoded = actual.metadata['motionharness.bridge'];
            let link: { bindingId?: string; sourceId?: string; artifactId?: string } = {};
            try { link = JSON.parse(encoded ?? '{}'); } catch { /* A malformed link cannot establish an applied result. */ }
            if (resolve(actual.path) === this.store.artifactPath(checkpoint.mediaRelativePath ?? artifact.relativePath) && link.bindingId === checkpoint.bindingId && link.sourceId === checkpoint.sourceId && link.artifactId === artifact.id && await fileDigest(actual.path) === artifact.sha256) {
              await this.store.mutate(c => {
                const binding = get(c.bindings, checkpoint.bindingId, '绑定');
                assert(binding.revision === checkpoint.expectedRevision || (binding.revision === checkpoint.expectedRevision + 1 && binding.artifactId === artifact.id), 'RECOVERY_CONFLICT', '本地绑定在中断后发生其他修改。');
                const result = recordBindingApplication(binding, artifact, actual, checkpoint.expectedRevision + 1, checkpoint.mediaRelativePath);
                const saved = get(c.jobs, taskId, '任务');
                saved.results = saved.results.filter(r => r.bindingId !== binding.id);
                saved.results.push({ ...result, recovered: true });
                saved.progress.completed = saved.results.filter(r => r.applied === true).length;
              });
            } else assert(actual.fingerprint === checkpoint.before.fingerprint || checkpoint.publication && actual.path === checkpoint.before.path && digest(actual.metadata) === digest(checkpoint.before.metadata) && digest(actual.clipProperties) === digest(checkpoint.before.clipProperties) && [checkpoint.publication.sha256, checkpoint.publication.previousSha256].includes(await fileDigest(actual.path)), 'RECOVERY_CONFLICT', '宿主结果既不是旧状态，也不是可核实的新版本。');
          }
          job = get((await this.store.read()).jobs, taskId, '任务');
          if (job.operation === 'restore' || job.operation === 'update' || job.operation === 'apply') reconciled = job.results.some(r => r.applied === true);
          else {
            const request = job.operation === 'prepare' ? prepareSchema.parse(job.request) : syncSchema.parse(job.request);
            reconciled = request.targets.every(target => job.results.some(r => r.bindingId === target.bindingId && r.applied === true));
            for (const target of request.targets.filter(t => !job.results.some(r => r.bindingId === t.bindingId && r.applied === true))) {
              const binding = get((await this.store.read()).bindings, target.bindingId, '绑定'), source = get(catalog.sources, binding.sourceId, '源');
              assert(!(await this.mh.renderStatus(this.store.path(source.locator))).locked, 'RECOVERY_WAIT', 'MotionHarness 仍有渲染持锁，请等待该任务释放后核对。');
            }
          }
        } else if (job.operation === 'render') {
          const checkpoint = journal.render as { sourceId?: string; artifactId?: string } | undefined;
          if (checkpoint?.artifactId) {
            const artifact = get(catalog.artifacts, checkpoint.artifactId, '产物');
            assert(await fileDigest(this.store.artifactPath(artifact.relativePath)) === artifact.sha256, 'ARTIFACT_CHANGED', '中断后的产物文件已改变。');
            await this.patchJob(taskId, { results: [{ sourceId: artifact.sourceId, artifactId: artifact.id, verification: artifact.verification, applied: false, recovered: true }] });
            reconciled = true;
          } else {
            const source = get(catalog.sources, renderSchema.parse(job.request).sourceId, '源');
            assert(!(await this.mh.renderStatus(this.store.path(source.locator))).locked, 'RECOVERY_WAIT', 'MotionHarness 仍有渲染持锁，请等待清理。');
          }
        } else if (job.operation === 'duplicate') {
          const checkpoint = journal.duplicate as DuplicateJournal | undefined;
          const instance = journal.instance as InstanceJournal | undefined;
          const preparingSource = checkpoint && !instance && !checkpoint.artifactId && !catalog.sources[checkpoint.sourceId];
          assert(action !== 'keep-original' || preparingSource, 'RECOVERY_CONFLICT', '复制已登记源、产物或原生事务，不能按尚未修改达芬奇的任务结束；请核对原事务。');
          if (preparingSource) {
            const retained = await this.incompleteDuplicate(job, catalog, checkpoint);
            if (action === 'keep-original') {
              await this.store.mutate(current => {
                const saved = get(current.jobs, taskId, '任务');
                assert(!saved.journal?.instance && digest(saved.journal?.duplicate) === digest(checkpoint)
                  && !current.sources[checkpoint.sourceId] && !Object.values(current.sources).some(source => this.store.path(source.locator) === retained.projectPath)
                  && !Object.values(current.artifacts).some(artifact => artifact.sourceId === checkpoint.sourceId)
                  && !Object.values(current.bindings).some(binding => binding.sourceId === checkpoint.sourceId)
                  && (!retained.bindingId || digest(current.bindings[retained.bindingId]) === digest(catalog.bindings[retained.bindingId])),
                'RECOVERY_CONFLICT', '准备结束复制时记录发生变化，未取消未知的原生事务。');
                Object.assign(saved, { phase: 'cancelled', cancelRequested: true, error: undefined, updatedAt: now(),
                  results: [{ ...retained, status: 'partial-source-retained', keptOriginal: true, applied: false }], progress: { ...saved.progress, stage: 'partial-source-retained' } });
              });
              return { ...get((await this.store.read()).jobs, taskId, '任务'), recovery: { checked: true, keptOriginal: true, nativeStarted: false } };
            }
            if (action === 'check') return { ...job, recovery: { checked: true, canKeepOriginal: true, nativeStarted: false,
              projectPath: retained.projectPath, sourceDirectoryRetained: retained.destinationExists, resumeRequiresVerifiedSource: true } };
            assert(retained.destinationExists, 'RECOVERY_CONFLICT', '未找到可验证的源副本；可结束本次复制并选择新位置，未自动重复解包。');
          }
          if (instance) {
            const state = await this.host.call<InstanceResult & { committed?: boolean; rolledBack?: boolean; canRollback?: boolean }>('duplicate_instance', { ...instance.params, recover: 'check' });
            nativeRecovery = state;
            if (state.committed) { await this.completeInstance(taskId, instance, state); reconciled = true; }
            else if (action === 'resume' && !state.rolledBack) {
              assert(state.canRollback, 'RECOVERY_CONFLICT', '原生临时状态与复制任务记录不一致，请先核对，未自动覆盖。', state);
              const restored = await this.host.call<{ rolledBack: boolean }>('duplicate_instance', { ...instance.params, recover: 'rollback' });
              assert(restored.rolledBack, 'APPLY_OUTCOME_UNKNOWN', '原实例未确认恢复，未重试复制。'); nativeRecovery = restored;
            }
          }
          if (checkpoint && await stat(this.store.path(checkpoint.destination)).then(() => true, () => false)) {
            const observation = await this.mh.inspect(this.store.path(checkpoint.destination));
            assert(observation.coverage === 'public-package-v1' && observation.contentVersion === checkpoint.contentVersion, 'RECOVERY_CONFLICT', '副本目录不完整或内容已改变，保留现场且不重新解包。');
            await this.store.mutate(c => {
              const source = c.sources[checkpoint.sourceId] ?? { id: checkpoint.sourceId, name: duplicateSchema.parse(job.request).name ?? 'MotionHarness 独立副本', locator: checkpoint.destination, revision: 1, createdAt: now(), observation };
              c.sources[source.id] = source;
              if (!('bindingId' in duplicateSchema.parse(job.request))) get(c.jobs, taskId, '任务').results = [{ source, originalSourceId: checkpoint.originalSourceId, independent: true, applied: true, recovered: true }];
            });
            if (!('bindingId' in duplicateSchema.parse(job.request))) reconciled = true;
          }
        } else if (job.operation === 'export') {
          const receipt = get(catalog.receipts ?? {}, exportSchema.parse(job.request).receiptId, '回执');
          const proof = journal.export as { jobFingerprint?: string } | undefined;
          const live = job.resolveJobId ? await this.host.renderStatus(receipt.request.scope, job.resolveJobId, proof?.jobFingerprint) : undefined;
          const found = job.resolveJobId && live?.JobStatus === 'Rendering' && proof?.jobFingerprint
            ? { jobId: job.resolveJobId, status: live, jobFingerprint: proof.jobFingerprint }
            : await this.host.findRender(receipt.request.scope, receipt.request.output.filePath, receipt.request);
          assert(!job.resolveJobId || found, 'RENDER_JOB_MISSING', '已记录的指定队列项不存在，不会重新创建或启动其他任务。');
          if (found) {
            assert(!job.resolveJobId || found.jobId === job.resolveJobId, 'RECOVERY_CONFLICT', '指定渲染 ID 与路径核对得到的任务不一致。');
            const previous = journal.export as { jobFingerprint?: string } | undefined;
            assert(!previous?.jobFingerprint || previous.jobFingerprint === found.jobFingerprint, 'RECOVERY_CONFLICT', '指定队列任务的设置在中断后发生变化。');
            assert(['Ready', 'Rendering', 'Complete'].includes(String(found.status.JobStatus)), 'RESOLVE_RENDER_FAILED', '原输出任务已失败或取消；请用新输出路径重新预检。', { status: found.status });
            await this.patchJob(taskId, { resolveJobId: found.jobId, journal: { ...journal, export: { ...journal.export as object, jobFingerprint: found.jobFingerprint } }, results: [{ resolveJobId: found.jobId, status: found.status, outputPath: receipt.request.output.filePath, applied: true, recovered: true }] });
          }
          // The worker continues monitoring or validates Complete; it never recreates a found job.
        }
        if (reconciled) await this.patchJob(taskId, { phase: 'completed', error: undefined, progress: { ...job.progress, completed: job.progress.total, stage: 'completed' } });
        else if (action === 'resume') { const current = get((await this.store.read()).jobs, taskId, '任务'); await this.patchJob(taskId, { phase: 'queued', cancelRequested: false, error: undefined, results: current.results.filter(r => r.applied === true || !r.bindingId) }); }
        return { ...get((await this.store.read()).jobs, taskId, '任务'), recovery: { checked: true, resumed: action === 'resume' && !reconciled, actualStepsRecovered: reconciled, ...(nativeRecovery ? { native: nativeRecovery } : {}) } };
      }, 0), 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ELOCKED') throw new BridgeError('TASK_BUSY', '任务仍由 worker 或另一次桥接操作持有，未重复执行。', 'recovery', true);
      throw error;
    }
  }
  private async incompleteDuplicate(job: Job, catalog: Catalog, checkpoint: DuplicateJournal) {
    const request = duplicateSchema.parse(job.request), instance = 'bindingId' in request ? request : undefined;
    const binding = instance ? get(catalog.bindings, instance.bindingId, '原绑定') : undefined;
    const projectPath = this.store.path(checkpoint.destination);
    assert(projectPath === resolve(request.projectPath) && checkpoint.contentVersion === request.expectedContentVersion
      && checkpoint.originalSourceId === (request.sourceId ?? binding?.sourceId) && catalog.sources[checkpoint.originalSourceId]
      && !Object.values(catalog.sources).some(source => this.store.path(source.locator) === projectPath)
      && !Object.values(catalog.artifacts).some(artifact => artifact.sourceId === checkpoint.sourceId)
      && !Object.values(catalog.bindings).some(value => value.sourceId === checkpoint.sourceId),
    'RECOVERY_CONFLICT', '源副本身份或登记状态不符合原任务，未结束未知复制。');
    const nativePrefix = `native-instance-${digest(job.id).slice(7)}-`;
    const nativeFiles = await readdir(this.store.path('.scratch')).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    assert(!nativeFiles.some(name => name.startsWith(nativePrefix)), 'RECOVERY_CONFLICT', '发现本次复制的原生事务文件，必须先核对该事务。');
    if (instance && binding) {
      assert(binding.revision === instance.expectedRevision && binding.sourceId === checkpoint.originalSourceId, 'RECOVERY_CONFLICT', '原关联在复制中断后发生变化，未自动结束。');
      const [timeline, media] = await Promise.all([this.host.timeline(binding.resolve, instance.timelineId), this.host.mediaUsages(binding.resolve, binding.resolve.mediaPoolItemId)]);
      assert(timeline.fingerprint === instance.expectedTimelineFingerprint && media.fingerprint === instance.expectedMediaFingerprint,
        'RECOVERY_CONFLICT', '原时间线或媒体与复制前不一致，未宣称原状态保持。');
      checkOwnership(binding, media);
    }
    return { projectPath, destinationExists: await stat(projectPath).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; }),
      originalSourceId: checkpoint.originalSourceId, ...(binding ? { bindingId: binding.id, originalNativeUnchanged: true } : {}),
      nativeStarted: false, sourceRegistered: false };
  }
  private async patchJob(taskId: string, patch: Partial<Job>) {
    return this.store.mutate(c => { const job = get(c.jobs, taskId, '任务'); Object.assign(job, patch, { updatedAt: now() }); if (patch.phase && !patch.progress) job.progress.stage = patch.phase; return job; });
  }
  private async phase(taskId: string, phase: JobPhase) {
    await this.store.mutate(c => {
      const job = get(c.jobs, taskId, '任务');
      if (job.cancelRequested && phase !== 'completed') throw new BridgeError('CANCELLED', '任务已收到取消请求。', job.phase);
      job.phase = phase; job.progress.stage = phase; job.updatedAt = now();
    });
  }

  private async withJobOperations(taskId: string, action: () => Promise<void>) {
    for (;;) {
      const waiting = get((await this.store.read()).jobs, taskId, '任务');
      if (waiting.cancelRequested) { await this.patchJob(taskId, { phase: 'cancelled' }); return; }
      let entered = false;
      try {
        return await this.store.withLock('operations', async () => { entered = true; await action(); }, 0);
      } catch (error) {
        // Retry only acquisition. Never replay an action which entered the lock.
        if (entered || (error as NodeJS.ErrnoException).code !== 'ELOCKED') throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  async runJob(taskId: string, started?: () => void) {
    try {
      await this.store.withLock(`job-${taskId}`, async () => {
        const original = get((await this.store.read()).jobs, taskId, '任务');
        if (terminalPhases.includes(original.phase)) { started?.(); return; }
        if (original.phase !== 'queued') {
          await this.patchJob(taskId, { phase: 'outcome-unknown', error: errorResult(new BridgeError('APPLY_OUTCOME_UNKNOWN', '任务在上次执行中中断，不自动重复创建对象。', original.phase)) });
          started?.(); return;
        }
        await this.patchJob(taskId, { workerPid: process.pid, phase: 'preparing' });
        // Readiness means this process owns the task and has persisted its
        // non-queued phase, before waiting for another task or doing any work.
        started?.();
        await this.withJobOperations(taskId, async () => {
          const controller = new AbortController();
          const timer = setInterval(() => {
            void this.store.read().then(c => { if (c.jobs[taskId]?.cancelRequested) controller.abort(); }).catch(() => controller.abort());
          }, 200);
          try {
            await this.phase(taskId, 'preparing');
            if (original.operation === 'send' && original.journal?.insertRequest) await this.insert(taskId, original.journal.insertRequest);
            else if (original.operation === 'send') await this.sendToResolve(taskId, original.request, controller.signal);
            else if (original.operation === 'update') await this.updateBinding(taskId, original.request, controller.signal);
            else if (original.operation === 'restore' && original.request.associationOnly === true) await this.restoreAssociation(taskId, original.request);
            else if (original.operation === 'restore') await this.applyArtifact(taskId, original.request, true);
            else if (original.operation === 'adopt') await this.adopt(taskId, original.request, controller.signal);
            else if (original.operation === 'insert') await this.insert(taskId, original.request);
            else if (original.operation === 'apply') await this.applyArtifact(taskId, original.request);
            else if (original.operation === 'render') await this.renderSource(taskId, original.request, controller.signal);
            else if (original.operation === 'duplicate') await this.duplicateSource(taskId, original.request, controller.signal);
            else if (original.operation === 'legacy-convert') {
              const result = await new LegacyConversion(this.store, this.host).convert(original.request, { taskId, signal: controller.signal });
              await this.patchJob(taskId, { results: [result] });
            }
            else if (original.operation === 'export') await this.exportTimeline(taskId, original.request, controller.signal);
            else if (original.operation === 'prepare') await this.prepareBindings(taskId, original.request, controller.signal);
            else await this.sync(taskId, original.request, controller.signal);
            // Applying may have completed just before a cancellation request. Preserve that actual result.
            const finished = get((await this.store.read()).jobs, taskId, '任务');
            await this.patchJob(taskId, { phase: 'completed', progress: { completed: finished.progress.total, total: finished.progress.total, stage: 'completed' } });
          } catch (error) {
            const current = get((await this.store.read()).jobs, taskId, '任务');
            const e = errorResult(error);
            const rejectedBeforeMutation = ['VERSION_CONFLICT', 'PREFLIGHT_STALE', 'RESOLVE_BUSY', 'UNSUPPORTED_TIMELINE_ITEM', 'CAPABILITY_UNAVAILABLE', 'PLAYBACK_POLICY_UNVERIFIED', 'PROXY_UNSUPPORTED', 'ARTIFACT_MISSING', 'TARGET_OCCUPIED', 'TARGET_LOCKED', 'INVALID_RANGE', 'INVALID_REQUEST', 'BASENAME_CONFLICT', 'INSTANCE_ROLLED_BACK'].includes(e.code)
              || e.details?.rolledBack === true
              || (current.operation === 'export' && current.resolveJobId && current.results.some(r => r.started === false) && e.code === 'CANCELLED');
            const uncertain = e.details?.rolledBack !== true && ((current.phase === 'applying' && !rejectedBeforeMutation) || (current.operation === 'export' && current.resolveJobId && current.phase === 'rendering' && !['CANCELLED', 'RESOLVE_RENDER_FAILED', 'PREFLIGHT_STALE'].includes(e.code)) || e.code === 'APPLY_OUTCOME_UNKNOWN' || e.code === 'PROCESS_OUTCOME_UNKNOWN');
            if (original.operation === 'sync' || original.operation === 'prepare') await this.store.mutate(c => {
              const job = get(c.jobs, taskId, '任务'), targets = (original.request as { targets: { bindingId: string }[] }).targets;
              const pending = targets.filter(t => !job.results.some(r => r.bindingId === t.bindingId && r.applied === true));
              const active = job.journal?.activeBindingId ?? job.journal?.validationTarget ?? pending[0]?.bindingId;
              for (const target of pending) job.results.push({ bindingId: target.bindingId, applied: false, status: target.bindingId !== active ? 'not-executed' : uncertain ? 'outcome-unknown' : e.code === 'CANCELLED' ? 'cancelled' : 'failed', ...(target.bindingId === active ? { error: e } : {}) });
            });
            await this.patchJob(taskId, { phase: uncertain ? 'outcome-unknown' : e.code === 'CANCELLED' ? 'cancelled' : 'failed', error: e });
          } finally { clearInterval(timer); }
        });
      }, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ELOCKED') throw error;
    }
  }

  private requestedSpec(observation: Observation, options?: Record<string, unknown>, fixed?: OutputSpec): OutputSpec {
    const values = options ?? {};
    const fps = Number(values.fps ?? (fixed ? fixed.fps.num / fixed.fps.den : observation.settings.fps));
    const requestedRate = Number.isFinite(fps) && fps > 0 ? fps : observation.settings.fps;
    const rational = Math.abs(requestedRate - 30000 / 1001) < 0.0001 || Math.abs(requestedRate - 29.97) < 0.0001 ? { num: 30000, den: 1001 } : { num: Math.round(requestedRate * 1000), den: 1000 };
    const rate = rational.num / rational.den;
    const start = Number(values.start ?? (fixed ? fixed.startFrame * fixed.fps.den / fixed.fps.num : 0));
    assert(Math.abs(start * rate - Math.round(start * rate)) < 0.00001, 'INVALID_RANGE', '发送到达芬奇的源起点需要对齐导出帧，避免改变采样时间。');
    const duration = Number(values.duration ?? (fixed ? fixed.frameCount * fixed.fps.den / fixed.fps.num : observation.settings.duration));
    const format = values.format ?? fixed?.format ?? 'mp4';
    return outputSpecSchema.parse({ width: values.width ?? fixed?.width ?? observation.settings.width, height: values.height ?? fixed?.height ?? observation.settings.height,
      fps: rational, startFrame: Math.round(start * rate), frameCount: Math.ceil(duration * rate - 1e-9), quality: values.quality ?? fixed?.quality ?? 'high',
      color: 'sdr-rec709', alpha: values.alpha ?? fixed?.alpha ?? (format === 'mov' ? 'straight' : 'none'), format, codec: values.codec ?? fixed?.codec ?? (format === 'mov' ? 'prores-4444' : 'h264') });
  }

  private async sendDestination(spec: OutputSpec, request: ReturnType<typeof sendSchema.parse>) {
    const target: { scope: Scope; timelineId: string; recordFrame: number; timecode?: string } = request.scope && request.timelineId && request.recordFrame !== undefined ? { scope: request.scope, timelineId: request.timelineId, recordFrame: request.recordFrame }
      : await this.host.call<{ scope: Scope; timelineId: string; recordFrame: number; timecode?: string }>('target');
    const scope = request.scope ?? target.scope, timelineId = request.timelineId ?? target.timelineId;
    assert(request.scope || !request.timelineId || request.timelineId === target.timelineId, 'INVALID_REQUEST', '跨时间线插入需要同时指定 Resolve 工程身份。');
    assert(timelineId === target.timelineId || request.recordFrame !== undefined, 'INVALID_REQUEST', '指定其他时间线时，需要明确该时间线的 recordFrame。');
    const timeline = await this.host.timeline(scope, timelineId);
    const recordFrame = request.recordFrame ?? target.recordFrame;
    const timelineFrames = nativeTimelineFrames(spec.frameCount, spec.fps, timeline.fps);
    assert(timeline.items.every(item => Number.isFinite(item.startFrame) && Number.isFinite(item.endFrame) && Number.isSafeInteger(item.track)), 'UNSUPPORTED_TIMELINE_ITEM', '无法完整读取轨道占用区间。');
    let track = request.track ?? 1;
    const occupied = (candidate: number) => timeline.items.some(item => item.track === candidate && item.startFrame < recordFrame + timelineFrames && item.endFrame > recordFrame);
    const unavailable = (candidate: number) => timeline.videoTracks?.some(track => track.index === candidate && (track.locked || !track.enabled));
    if (request.track) { assert(!occupied(track), 'TARGET_OCCUPIED', '指定轨道区间已被占用。'); assert(!unavailable(track), 'TARGET_LOCKED', '指定轨道被锁定或不可见。'); }
    else while (occupied(track) || unavailable(track)) track++;
    if (request.expectedTimelineFingerprint) assert(timeline.fingerprint === request.expectedTimelineFingerprint, 'VERSION_CONFLICT', '确认后目标时间线已改变，请重新准备。');
    return { scope, timelineId, recordFrame, track, timeline, timecode: target.recordFrame === recordFrame ? target.timecode : undefined };
  }

  private async sendToResolve(taskId: string, input: unknown, signal: AbortSignal) {
    const request = sendSchema.parse(input);
    const bound = await this.bind({ projectPath: request.projectPath, name: request.name, idempotencyKey: `${digest(request.idempotencyKey)}:source` }) as { source: { id: string } };
    const source = get((await this.store.read()).sources, bound.source.id, '源');
    const observation = await this.mh.inspect(this.store.path(source.locator));
    if (request.expectedContentVersion) assert(observation.contentVersion === request.expectedContentVersion, 'VERSION_CONFLICT', '确认后动效内容已改变，请重新准备。');
    const spec = request.outputSpec ?? this.requestedSpec(observation, request.export);
    checkObservation(observation, spec);
    const { scope, timelineId, recordFrame, track, timeline } = await this.sendDestination(spec, request);
    // The fingerprint is captured before rendering. A concurrent cut is never overwritten.
    await this.patchJob(taskId, { journal: { send: { sourceId: source.id, scope, timelineId, track, recordFrame, expectedTimelineFingerprint: timeline.fingerprint } } });
    const artifact = await this.renderArtifact(taskId, source.id, observation, spec, 'final', signal);
    await this.insert(taskId, { sourceId: source.id, artifactId: artifact.id, scope, timelineId, track, recordFrame,
      expectedTimelineFingerprint: timeline.fingerprint, sourceIn: 0, sourceOut: spec.frameCount, idempotencyKey: request.idempotencyKey });
  }

  private async updateBinding(taskId: string, input: unknown, signal: AbortSignal) {
    const request = updateSchema.parse(input), catalog = await this.store.read();
    const binding = get(catalog.bindings, request.bindingId, '绑定');
    if (request.expectedRevision !== undefined) assert(binding.revision === request.expectedRevision, 'VERSION_CONFLICT', '关联已被另一个操作更新。');
    assert(binding.artifactId, 'ARTIFACT_MISSING', '关联尚未应用视频，请先发送到达芬奇。');
    const previous = get(catalog.artifacts, binding.artifactId, '产物');
    const source = get(catalog.sources, binding.sourceId, '源');
    const observation = await this.mh.inspect(this.store.path(source.locator));
    if (request.expectedContentVersion) assert(observation.contentVersion === request.expectedContentVersion, 'VERSION_CONFLICT', '确认后动效内容已改变，请重新准备。');
    const outputSpec = request.outputSpec ?? (request.export ? this.requestedSpec(observation, request.export, previous.spec) : previous.spec);
    await this.sync(taskId, { targets: [{ bindingId: binding.id, expectedRevision: binding.revision, expectedContentVersion: observation.contentVersion, ...(request.expectedMediaFingerprint ? { expectedMediaFingerprint: request.expectedMediaFingerprint } : {}) }],
      outputSpec, purpose: 'final', idempotencyKey: request.idempotencyKey }, signal);
  }

  private async recordArtifact(sourceId: string, input: string, spec: OutputSpec, purpose: Artifact['purpose'], verification: Artifact['verification'], signal?: AbortSignal, observation?: Observation, receipt?: Artifact['receipt']) {
    const artifactId = id('artifact'), directory = this.store.path(`artifacts/${artifactId}`);
    await mkdir(directory, { recursive: true });
    const catalog = await this.store.read(), extension = `.${spec.format ?? 'mp4'}`;
    const basenames = new Set([
      ...Object.values(catalog.artifacts).filter(artifact => artifact.sourceId === sourceId && extname(artifact.relativePath) === extension).map(artifact => basename(artifact.relativePath)),
      ...Object.values(catalog.bindings).filter(binding => binding.sourceId === sourceId && binding.lastReadback && extname(binding.lastReadback.path) === extension).map(binding => basename(binding.lastReadback!.path)),
    ]);
    assert(basenames.size <= 1, 'BASENAME_CONFLICT', '同一源关联的文件名不一致，无法安全重连；请分别建立源关联或发送为新素材。');
    const filename = [...basenames][0] ?? `render${extension}`;
    const pending = resolve(directory, `pending${extension}`), output = resolve(directory, filename);
    try {
      await copyFile(input, pending, constants.COPYFILE_EXCL);
      const media = await this.media.probe(pending, spec, signal);
      const [sha256, info] = await Promise.all([fileDigest(pending), stat(pending)]);
      assert(info.size > 0, 'INVALID_MEDIA', '产物为空。');
      await rename(pending, output);
      const artifact: Artifact = { id: artifactId, sourceId, relativePath: this.store.locate(output), sha256, bytes: info.size, media, spec,
        origin: observation ? 'bridge-render' : 'manual', purpose, verification, contentVersion: observation?.contentVersion, receipt, createdAt: now() };
      await this.store.mutate(c => { c.artifacts[artifact.id] = artifact; });
      return artifact;
    } finally { await rm(pending, { force: true }); }
  }
  private async adopt(taskId: string, input: unknown, signal: AbortSignal) {
    const request = adoptSchema.parse(input);
    get((await this.store.read()).sources, request.sourceId, '源');
    assert(isAbsolute(request.filePath), 'INVALID_REQUEST', '手动产物必须指定绝对文件位置。');
    await this.phase(taskId, 'validating');
    let artifact: Artifact;
    if (request.policy === 'verify-recorded') {
      const hash = await fileDigest(request.filePath), catalog = await this.store.read();
      const recorded = request.recordedArtifactId ? get(catalog.artifacts, request.recordedArtifactId, '已记录产物') : Object.values(catalog.artifacts).find(a => a.sourceId === request.sourceId && a.sha256 === hash && a.verification === 'bridge-verified' && sameOutputSpec(a.spec, request.outputSpec));
      assert(recorded && recorded.sourceId === request.sourceId && recorded.sha256 === hash && sameOutputSpec(recorded.spec, request.outputSpec) && recorded.verification === 'bridge-verified' && recorded.receipt, 'VERSION_UNVERIFIED', '文件与指定的 Bridge 渲染记录不一致。');
      await this.media.probe(request.filePath, request.outputSpec, signal);
      assert(await fileDigest(this.store.artifactPath(recorded.relativePath)) === hash, 'ARTIFACT_CHANGED', 'Bridge 原有产物已改变；请先恢复原有记录文件。');
      artifact = recorded;
    } else artifact = await this.recordArtifact(request.sourceId, request.filePath, request.outputSpec, 'preview', request.policy, signal);
    await this.store.mutate(c => { get(c.jobs, taskId, '任务').results.push({ artifactId: artifact.id, verification: artifact.verification, applied: false }); });
  }
  private async insert(taskId: string, input: unknown) {
    const request = insertSchema.parse(input), catalog = await this.store.read();
    const source = get(catalog.sources, request.sourceId, '源');
    const artifact = get(catalog.artifacts, request.artifactId, '产物');
    assert(artifact.sourceId === request.sourceId, 'ARTIFACT_SOURCE_MISMATCH', '产物与请求的源不一致。');
    assert(request.sourceOut > request.sourceIn && request.sourceOut <= artifact.spec.frameCount, 'INVALID_RANGE', '源区间必须采用 [sourceIn, sourceOut)，且位于产物内。');
    const timeline = await this.host.timeline(request.scope, request.timelineId);
    assert(timeline.fingerprint === request.expectedTimelineFingerprint, 'VERSION_CONFLICT', '目标时间线已修改。');
    nativeTimelineFrames(request.sourceOut - request.sourceIn, artifact.spec.fps, timeline.fps);
    let filePath = this.store.artifactPath(artifact.relativePath);
    assert(await fileDigest(filePath) === artifact.sha256, 'ARTIFACT_CHANGED', '产物摘要发生变化。');
    const sharedBinding = Object.values(catalog.bindings).find(binding => binding.sourceId === request.sourceId && binding.artifactId === artifact.id
      && binding.resolve.projectId === request.scope.projectId && binding.resolve.databaseId === request.scope.databaseId);
    const previousInsert = (await this.job(taskId)).journal?.insert as { bindingId?: string; initializeImported?: boolean } | undefined;
    const bindingId = sharedBinding?.id ?? previousInsert?.bindingId ?? id('binding');
    const mediaRelativePath = sharedBinding ? sharedBinding.mediaRelativePath : await this.store.createPlayback(bindingId, artifact);
    filePath = this.store.bindingPath({ id: bindingId, mediaRelativePath }, artifact);
    const nativeJournal = `.scratch/native-insert-${digest(taskId).slice(7)}.json`, nativeToken = randomUUID();
    // Persist the identity before any Resolve side effect, so ambiguous outcomes can be reconciled.
    await this.store.mutate(c => { const job = get(c.jobs, taskId, '任务'); job.results.push({ bindingId, sourceId: request.sourceId, artifactId: artifact.id, applied: false }); job.journal = { ...job.journal, insertRequest: request, insert: { bindingId, mediaRelativePath, previousBinding: sharedBinding, previousItemIds: timeline.items.map(i => i.id), intrinsicEntryRequired: false, nativeJournal, nativeToken, timelineFps: timeline.fps } }; });
    await this.phase(taskId, 'applying');
    const actual = await this.host.insert({ ...request, filePath, sourceName: source.name, outputSpec: artifact.spec, existingMediaPoolItemId: sharedBinding?.resolve.mediaPoolItemId,
      nativeJournal: this.store.path(nativeJournal), nativeToken, initializeImported: previousInsert?.initializeImported === true,
      metadata: metadata(bindingId, request.sourceId, artifact.id) });
    assert(actual.item.mediaPoolItemId === actual.media.mediaPoolItemId, 'APPLY_OUTCOME_UNKNOWN', '插入结果没有读回普通视频的媒体引用。');
    assert(insertionMatches(actual.item, request, artifact.spec, timeline.fps), 'APPLY_OUTCOME_UNKNOWN', '插入后的时间线区间或源采样没有完整匹配。');
    assert(resolve(actual.media.path) === filePath, 'APPLY_OUTCOME_UNKNOWN', '插入后媒体路径不匹配。');
    await this.store.mutate(c => {
      if (sharedBinding) assert(c.bindings[bindingId]?.revision === sharedBinding.revision, 'APPLY_OUTCOME_UNKNOWN', '共享绑定在插入期间已改变，需核对实际结果。');
      c.bindings[bindingId] = { id: bindingId, mediaRelativePath, sourceId: request.sourceId, resolve: { ...request.scope, mediaPoolItemId: actual.media.mediaPoolItemId }, revision: 1,
        artifactId: artifact.id, state: artifactState(artifact), appliedContentVersion: artifact.contentVersion, lastReadback: actual.media, createdAt: sharedBinding?.createdAt ?? now() };
      c.bindings[bindingId]!.revision = (sharedBinding?.revision ?? 0) + 1;
      get(c.jobs, taskId, '任务').results = [{ bindingId, artifactId: artifact.id, item: actual.item, actual: actual.media, applied: true }];
    });
  }

  private async replacePlayback(taskId: string, binding: Binding, artifact: Artifact, before: ResolveMedia, offlineRepair?: { sha256: string; previousPath: string }) {
    const catalog = await this.store.read(), previous = binding.artifactId ? catalog.artifacts[binding.artifactId] : undefined;
    assert(artifact.sourceId === binding.sourceId && (!previous || previous.sourceId === binding.sourceId), 'BINDING_CONFLICT', '视频产物不属于关联的源工程。');
    if (previous && !offlineRepair) {
      assert(resolve(before.path) === this.store.bindingPath(binding, previous), 'VERSION_CONFLICT', '原素材已被重新链接，未覆盖其他视频。');
      assert(await fileDigest(before.path).catch(() => null) === previous.sha256, 'ARTIFACT_CHANGED', '当前播放视频与已登记产物不同，未覆盖。');
    }
    // Old bindings migrate once; existing OFX instances may require reattachment.
    const mediaRelativePath = binding.mediaRelativePath ?? this.store.stableLocator(binding.id, artifact);
    const path = this.store.bindingPath({ ...binding, mediaRelativePath }, artifact);
    const publication = { sourcePath: this.store.artifactPath(artifact.relativePath), sha256: artifact.sha256,
      ...(binding.mediaRelativePath && previous ? { previousSha256: previous.sha256 } : {}) };
    const journal = (await this.job(taskId)).journal;
    await this.patchJob(taskId, { journal: { ...journal, apply: { ...(journal?.apply as object), mediaRelativePath, publication } } });
    const actual = await this.host.replace(binding.resolve, binding.resolve.mediaPoolItemId, path, before.fingerprint,
      metadata(binding.id, binding.sourceId, artifact.id), offlineRepair, publication);
    checkOwnership({ ...binding, artifactId: artifact.id }, actual);
    assert(resolve(actual.path) === path, 'APPLY_OUTCOME_UNKNOWN', '视频替换后的原素材路径读回不一致。');
    return actual;
  }

  private async applyArtifact(taskId: string, input: unknown, restore = false) {
    const request = applyArtifactSchema.parse(input), catalog = await this.store.read();
    const binding = get(catalog.bindings, request.bindingId, '绑定'), artifact = get(catalog.artifacts, request.artifactId, '产物');
    assert(binding.revision === request.expectedRevision, 'VERSION_CONFLICT', '绑定版本已改变。');
    assert(binding.sourceId === artifact.sourceId, 'ARTIFACT_SOURCE_MISMATCH', '产物不属于该绑定的源。');
    if (binding.artifactId) assert(sameOutputSpec(get(catalog.artifacts, binding.artifactId, '产物').spec, artifact.spec), 'OUTPUT_SPEC_MISMATCH', '人工回填不能改变已应用的源区间或输出规格。');
    const filePath = this.store.artifactPath(artifact.relativePath);
    await this.phase(taskId, 'validating');
    assert(await fileDigest(filePath).catch(() => null) === artifact.sha256, 'ARTIFACT_CHANGED', '产物文件缺失或已改变。');
    const before = await this.host.media(binding.resolve, binding.resolve.mediaPoolItemId);
    if (request.expectedMediaFingerprint) assert(before.fingerprint === request.expectedMediaFingerprint, 'VERSION_CONFLICT', '所确认的原素材身份或关联已经改变，未应用历史画面。');
    const offlineRepair = binding.artifactId === artifact.id && binding.lastReadback?.path === before.path
      && !(await stat(before.path).then(() => true, () => false));
    checkOwnership(binding, before); checkReplacementSpec(before, artifact);
    if (artifact.contentVersion && !restore) {
      const source = get(catalog.sources, binding.sourceId, '源');
      assert((await this.mh.inspect(this.store.path(source.locator))).contentVersion === artifact.contentVersion, 'VERSION_CONFLICT', 'Bridge 渲染产物与当前源内容不一致。');
    }
    assert((await this.store.read()).bindings[binding.id]?.revision === binding.revision, 'VERSION_CONFLICT', '绑定在校验期间已改变。');
    await this.store.mutate(c => { const job = get(c.jobs, taskId, '任务'); job.results.push({ bindingId: binding.id, artifactId: artifact.id, applied: false }); job.journal = { apply: { bindingId: binding.id, artifactId: artifact.id, sourceId: binding.sourceId, expectedRevision: binding.revision, before, offlineRepair } }; });
    await this.phase(taskId, 'applying');
    const actual = await this.replacePlayback(taskId, binding, artifact, before, offlineRepair ? { sha256: artifact.sha256, previousPath: before.path } : undefined);
    await this.store.mutate(c => {
      const saved = get(c.bindings, binding.id, '绑定');
      assert(saved.revision === binding.revision, 'APPLY_OUTCOME_UNKNOWN', '宿主已更新，本地绑定发生冲突。');
      get(c.jobs, taskId, '任务').results = [recordBindingApplication(saved, artifact, actual, saved.revision + 1,
        binding.mediaRelativePath ?? this.store.stableLocator(binding.id, artifact))];
    });
  }

  private async restoreAssociation(taskId: string, input: unknown) {
    const request = associationRestoreSchema.parse(input), catalog = await this.store.read(), binding = get(catalog.bindings, request.bindingId, '绑定');
    assert(binding.revision === request.expectedRevision && binding.artifactId, 'VERSION_CONFLICT', '原关联版本已改变或缺少产物记录。');
    const artifact = get(catalog.artifacts, binding.artifactId!, '产物'), before = await this.host.media(binding.resolve, binding.resolve.mediaPoolItemId);
    assert(before.fingerprint === request.expectedMediaFingerprint, 'VERSION_CONFLICT', '原生素材在恢复前发生变化。');
    assert(resolve(before.path) === this.store.bindingPath(binding, artifact) && await fileDigest(before.path).catch(() => null) === artifact.sha256,
      'RECOVERY_CONFLICT', '素材身份、路径或内容与已记录产物不一致，未按名称猜测关联。');
    const wanted = metadata(binding.id, binding.sourceId, artifact.id), existing = before.metadata['motionharness.bridge'];
    assert(!existing || existing === wanted['motionharness.bridge'], 'BINDING_CONFLICT', '原生素材已有其他桥接身份，未覆盖。');
    await this.patchJob(taskId, { journal: { ...(await this.job(taskId)).journal, association: { bindingId: binding.id, artifactId: artifact.id, expectedRevision: binding.revision, before } } });
    await this.phase(taskId, 'applying');
    const actual = existing ? before : await this.host.bind(binding.resolve, binding.resolve.mediaPoolItemId, wanted, before.fingerprint);
    assert(actual.metadata['motionharness.bridge'] === wanted['motionharness.bridge'] && actual.path === before.path,
      'APPLY_OUTCOME_UNKNOWN', '关联恢复后的原素材身份读回不一致。');
    await this.finishAssociationRestore(taskId, binding.id, binding.revision, artifact, actual);
  }

  private async finishAssociationRestore(taskId: string, bindingId: string, expectedRevision: number, artifact: Artifact, actual: ResolveMedia) {
    await this.store.mutate(c => {
      const binding = get(c.bindings, bindingId, '绑定');
      assert(binding.artifactId === artifact.id && [expectedRevision, expectedRevision + 1].includes(binding.revision), 'APPLY_OUTCOME_UNKNOWN', '本地关联在恢复期间发生变化。');
      if (binding.revision === expectedRevision) binding.revision++;
      binding.lastReadback = actual;
      c.jobs[taskId]!.results = [{ bindingId, artifactId: artifact.id, revision: binding.revision, associationOnly: true, applied: true, actual }];
    });
  }

  private async renderArtifact(taskId: string, sourceId: string, observation: Observation, spec: OutputSpec, purpose: Artifact['purpose'], signal: AbortSignal) {
    const source = get((await this.store.read()).sources, sourceId, '源'), path = this.store.path(source.locator);
    checkObservation(observation, spec);
    await this.store.mutate(catalog => {
      const current = get(catalog.sources, sourceId, '源');
      assert(current.revision === source.revision && current.locator === source.locator, 'VERSION_CONFLICT', '源位置在读取期间改变。');
      rememberObservation(current, observation);
    });
    const previous = (await this.job(taskId)).journal?.render as { sourceId?: string; artifactId?: string } | undefined;
    if (previous?.sourceId === sourceId && previous.artifactId) {
      const artifact = get((await this.store.read()).artifacts, previous.artifactId, '恢复产物');
      if (artifact.contentVersion === observation.contentVersion && artifact.receipt?.runtimeIdentity === observation.runtimeIdentity
        && sameOutputSpec(artifact.spec, spec) && artifact.purpose === purpose && await fileDigest(this.store.artifactPath(artifact.relativePath)) === artifact.sha256) return artifact;
    }
    const reusable = Object.values((await this.store.read()).artifacts).find(a => a.sourceId === sourceId && a.contentVersion === observation.contentVersion
      && a.purpose === purpose && sameOutputSpec(a.spec, spec) && a.verification === 'bridge-verified' && a.receipt?.runtimeIdentity && a.receipt.runtimeIdentity === observation.runtimeIdentity);
    if (reusable && await fileDigest(this.store.artifactPath(reusable.relativePath)).then(hash => hash === reusable.sha256, () => false)) return reusable;
    await this.mh.plan(path, spec, observation.settings.duration);
    const staging = this.store.path(`artifacts/.render-${taskId}-${randomUUID()}`);
    await mkdir(staging, { recursive: true });
    await this.patchJob(taskId, { journal: { ...(await this.job(taskId)).journal, render: { sourceId, contentVersion: observation.contentVersion, outputSpec: spec, staging: this.store.locate(staging) } } });
    try {
      await this.phase(taskId, 'rendering');
      const cliResult = await this.mh.render(path, resolve(staging, `output.${spec.format ?? 'mp4'}`), spec, signal, observation.settings.duration, taskId) as Record<string, unknown>;
      await this.phase(taskId, 'validating');
      const after = await this.mh.inspect(path);
      assert(after.contentVersion === observation.contentVersion && after.runtimeIdentity === observation.runtimeIdentity && after.sessionIdentity === observation.sessionIdentity,
        'VERSION_CONFLICT', '渲染前后的 MotionHarness 内容、运行时或会话不一致，未应用新结果。');
      await this.store.mutate(catalog => {
        const current = get(catalog.sources, sourceId, '源');
        assert(current.revision === source.revision && current.locator === source.locator, 'VERSION_CONFLICT', '源位置在渲染期间改变。');
        rememberObservation(current, after);
      });
      const verified = observation.coverage === 'public-package-v1' && after.coverage === 'public-package-v1' && observation.packageEvidence && observation.runtimeIdentity;
      const artifact = await this.recordArtifact(sourceId, resolve(staging, `output.${spec.format ?? 'mp4'}`), spec, purpose, verified ? 'bridge-verified' : 'observed-public-state', signal, observation,
        { taskId, cliResult, before: observation, after, runtimeIdentity: observation.runtimeIdentity, completedAt: now() });
      await this.patchJob(taskId, { journal: { ...(await this.job(taskId)).journal, render: { sourceId, artifactId: artifact.id, validated: true } } });
      return artifact;
    } finally { await rm(staging, { recursive: true, force: true }); }
  }

  private async renderSource(taskId: string, input: unknown, signal: AbortSignal) {
    const request = renderSchema.parse(input), source = get((await this.store.read()).sources, request.sourceId, '源');
    const observation = await this.mh.inspect(this.store.path(source.locator));
    assert(observation.contentVersion === request.expectedContentVersion, 'VERSION_CONFLICT', 'MotionHarness 内容与请求的版本不一致。');
    const artifact = await this.renderArtifact(taskId, source.id, observation, request.outputSpec, request.purpose, signal);
    await this.store.mutate(c => { get(c.jobs, taskId, '任务').results = [{ sourceId: source.id, artifactId: artifact.id, verification: artifact.verification, applied: false }]; });
  }

  private async duplicateSource(taskId: string, input: unknown, signal: AbortSignal) {
    const request = duplicateSchema.parse(input), catalog = await this.store.read(), instance = 'bindingId' in request ? request : undefined;
    const originalBinding = instance ? get(catalog.bindings, instance.bindingId, '绑定') : undefined;
    const original = get(catalog.sources, request.sourceId ?? originalBinding!.sourceId, '源');
    assert(!originalBinding || originalBinding.sourceId === original.id, 'BINDING_CONFLICT', '实例关联与源身份不同。');
    assert(isAbsolute(request.projectPath), 'INVALID_REQUEST', '独立副本需要明确的绝对工程路径。');
    const destination = resolve(request.projectPath);
    let checkpoint = (await this.job(taskId)).journal?.duplicate as DuplicateJournal | undefined;
    if (instance) {
      assert(originalBinding!.revision === instance.expectedRevision && originalBinding!.artifactId, 'VERSION_CONFLICT', '原实例关联已改变或尚未应用视频。');
      const [timeline, media] = await Promise.all([this.host.timeline(originalBinding!.resolve, instance.timelineId), this.host.mediaUsages(originalBinding!.resolve, originalBinding!.resolve.mediaPoolItemId)]);
      assert(timeline.fingerprint === instance.expectedTimelineFingerprint && media.fingerprint === instance.expectedMediaFingerprint, 'VERSION_CONFLICT', '复制前时间线或素材已改变。');
      assertInstanceUsages(media); checkOwnership(originalBinding!, media);
      const target = media.uses.find(item => item.timelineId === instance.timelineId && item.id === instance.itemId);
      assert(target && !target.intrinsicEntry && target.kind !== 'generator', 'UNSUPPORTED_TIMELINE_ITEM', '需要明确的普通视频实例。');
      const artifact = get(catalog.artifacts, originalBinding!.artifactId!, '产物');
      assert(artifact.spec.fps.num === 30 * artifact.spec.fps.den && timeline.fps.num === 30 * timeline.fps.den, 'CAPABILITY_UNAVAILABLE', '单实例独立副本当前只开放已验证的源与时间线均为 30 fps 的普通视频。');
    }
    if (!checkpoint) {
      assert(!(await stat(destination).then(() => true, () => false)), 'TARGET_OCCUPIED', '独立副本的位置已存在，未覆盖其内容。');
      const before = await this.mh.inspect(this.store.path(original.locator));
      assert(before.contentVersion === request.expectedContentVersion && before.coverage === 'public-package-v1', 'VERSION_CONFLICT', '独立副本需要当前公开工程包的完整内容版本。');
      const directory = this.store.path(`transfers/${taskId}`), output = resolve(directory, 'source.vmg');
      await mkdir(directory, { recursive: true });
      await this.mh.pack(this.store.path(original.locator), output);
      assert((await this.mh.inspect(this.store.path(original.locator))).contentVersion === before.contentVersion, 'VERSION_CONFLICT', '打包独立副本期间源内容发生变化。');
      checkpoint = { sourceId: id('source'), originalSourceId: original.id, destination: this.store.locate(destination), contentVersion: before.contentVersion };
      await this.patchJob(taskId, { journal: { ...(await this.job(taskId)).journal, duplicate: checkpoint } });
      // The editable source is still being prepared. A dependency failure here
      // cannot be an ambiguous Resolve mutation: no native intent exists yet.
      try { await this.mh.unpack(output, destination, signal); }
      catch (error) {
        await this.patchJob(taskId, { results: [{ status: 'partial-source-retained', projectPath: destination,
          destinationExists: await stat(destination).then(() => true, () => false), nativeStarted: false, sourceRegistered: false, applied: false }] });
        throw error;
      }
    } else assert(checkpoint.originalSourceId === original.id && this.store.path(checkpoint.destination) === destination && checkpoint.contentVersion === request.expectedContentVersion,
      'RECOVERY_CONFLICT', '副本记录与当前请求不一致。');
    const after = await this.mh.inspect(destination);
    assert(after.contentVersion === checkpoint.contentVersion, 'VERSION_CONFLICT', '公开 unpack 后的内容版本与源包不一致；保留新目录以便检查。');
    const sourceId = checkpoint.sourceId;
    const source = await this.store.mutate(c => {
      assert(!Object.values(c.sources).some(s => this.store.path(s.locator) === destination && s.id !== sourceId), 'BINDING_CONFLICT', '副本位置已被其他源关联。');
      const source = c.sources[sourceId] ?? { id: sourceId, name: request.name ?? `${original.name} 副本`, locator: this.store.locate(destination), revision: 1, createdAt: now(), observation: after };
      c.sources[source.id] = source;
      if (!instance) get(c.jobs, taskId, '任务').results = [{ source, originalSourceId: original.id, independent: true, applied: true }];
      return source;
    });
    if (!instance) return;
    assert(!signal.aborted, 'CANCELLED', '已取消单实例复制；编辑源副本已保留，达芬奇未修改。');
    await this.phase(taskId, 'validating');
    const originalArtifact = get(catalog.artifacts, originalBinding!.artifactId!, '产物');
    assert(await fileDigest(this.store.artifactPath(originalArtifact.relativePath)) === originalArtifact.sha256, 'ARTIFACT_CHANGED', '原视频产物已改变。');
    let artifact = checkpoint.artifactId ? get((await this.store.read()).artifacts, checkpoint.artifactId, '副本产物') : undefined;
    if (!artifact) {
      artifact = await this.recordArtifact(source.id, this.store.artifactPath(originalArtifact.relativePath), originalArtifact.spec, originalArtifact.purpose, originalArtifact.verification,
        signal, originalArtifact.receipt?.before, originalArtifact.receipt);
      const copied = artifact;
      await this.store.mutate(c => {
        c.artifacts[copied.id]!.copiedFrom = { sourceId: original.id, artifactId: originalArtifact.id, sha256: originalArtifact.sha256 };
        (c.jobs[taskId]!.journal!.duplicate as Record<string, unknown>).artifactId = copied.id;
      });
    }
    assert(artifact.sha256 === originalArtifact.sha256, 'ARTIFACT_CHANGED', '独立视频副本与原视频不同。');
    const earlierInstance = (await this.job(taskId)).journal?.instance as InstanceJournal | undefined;
    const bindingId = earlierInstance?.bindingId ?? id('binding'), nativeToken = randomUUID();
    const mediaRelativePath = await this.store.createPlayback(bindingId, artifact);
    const params = { scope: { databaseId: originalBinding!.resolve.databaseId, projectId: originalBinding!.resolve.projectId }, timelineId: instance.timelineId, itemId: instance.itemId, oldMediaPoolItemId: originalBinding!.resolve.mediaPoolItemId,
      newFilePath: this.store.artifactPath(mediaRelativePath), newMetadata: metadata(bindingId, source.id, artifact.id), sourceName: source.name, outputSpec: artifact.spec,
      expectedTimelineFingerprint: instance.expectedTimelineFingerprint, expectedMediaFingerprint: instance.expectedMediaFingerprint,
      nativeJournal: this.store.path(`.scratch/native-instance-${digest(taskId).slice(7)}-${nativeToken}.json`), nativeToken };
    const instanceJournal: InstanceJournal = { sourceId: source.id, artifactId: artifact.id, bindingId, originalBindingId: originalBinding!.id, expectedRevision: originalBinding!.revision, params };
    await this.patchJob(taskId, { journal: { ...(await this.job(taskId)).journal, instance: instanceJournal } });
    assert(!signal.aborted, 'CANCELLED', '已取消单实例复制；副本产物保留，达芬奇未修改。');
    await this.phase(taskId, 'applying');
    const result = await this.host.call<InstanceResult>('duplicate_instance', params);
    await this.completeInstance(taskId, instanceJournal, result);
  }

  private async completeInstance(taskId: string, journal: InstanceJournal, result: InstanceResult) {
    assert(result.unchangedOtherUses && result.item.id === journal.params.itemId && result.item.mediaPoolItemId === result.media.mediaPoolItemId
      && result.media.mediaPoolItemId !== journal.params.oldMediaPoolItemId && result.oldMedia.mediaPoolItemId === journal.params.oldMediaPoolItemId,
    'APPLY_OUTCOME_UNKNOWN', '独立实例的身份或其他引用未完整读回。');
    await this.store.mutate(c => {
      const artifact = get(c.artifacts, journal.artifactId, '产物'), source = get(c.sources, journal.sourceId, '源'), original = get(c.bindings, journal.originalBindingId, '原绑定');
      assert(result.media.path === journal.params.newFilePath && result.media.metadata['motionharness.bridge'] === metadata(journal.bindingId, source.id, artifact.id)['motionharness.bridge'],
        'APPLY_OUTCOME_UNKNOWN', '独立实例的产物或关联元数据不匹配。');
      if (!c.bindings[journal.bindingId]) {
        assert(original.revision === journal.expectedRevision, 'APPLY_OUTCOME_UNKNOWN', '原绑定在复制期间发生变化。');
        original.revision++; original.lastReadback = result.oldMedia;
        c.bindings[journal.bindingId] = { id: journal.bindingId, ...(this.store.locate(String(journal.params.newFilePath)) === this.store.stableLocator(journal.bindingId, artifact) ? { mediaRelativePath: this.store.locate(String(journal.params.newFilePath)) } : {}), sourceId: source.id, resolve: { ...result.media.scope, mediaPoolItemId: result.media.mediaPoolItemId }, revision: 1,
          artifactId: artifact.id, appliedContentVersion: artifact.contentVersion, lastReadback: result.media, createdAt: now(),
          state: artifact.contentVersion && source.observation?.contentVersion !== artifact.contentVersion ? 'stale' : artifactState(artifact) };
      }
      c.jobs[taskId]!.results = [{ source, originalSourceId: original.sourceId, bindingId: journal.bindingId, originalBindingId: original.id,
        artifactId: artifact.id, item: result.item, actual: result.media, independent: true, unchangedOtherUses: true, applied: true }];
    });
  }

  private async checkSyncTargets(taskId: string, request: ReturnType<typeof syncSchema.parse>) {
    // Validate the entire batch before any rendering or host writes.
    for (const target of request.targets) {
      if ((await this.job(taskId)).results.some(r => r.bindingId === target.bindingId && r.applied === true)) continue;
      await this.patchJob(taskId, { journal: { ...(await this.job(taskId)).journal, activeBindingId: undefined, validationTarget: target.bindingId } });
      const c = await this.store.read(), binding = get(c.bindings, target.bindingId, '绑定'), source = get(c.sources, binding.sourceId, '源');
      assert(binding.revision === target.expectedRevision, 'VERSION_CONFLICT', '绑定版本已改变。');
      const obs = await this.mh.inspect(this.store.path(source.locator));
      assert(obs.contentVersion === target.expectedContentVersion, 'VERSION_CONFLICT', 'MotionHarness 内容已改变。');
      checkObservation(obs, request.outputSpec);
      if (binding.artifactId) assert(sameOutputSpec(get(c.artifacts, binding.artifactId, '产物').spec, request.outputSpec), 'OUTPUT_SPEC_MISMATCH', '同步不能改变已应用的帧区间、尺寸、帧率或颜色解释。');
      const previousSettings = binding.artifactId ? c.artifacts[binding.artifactId]?.receipt?.before.settings : undefined;
      if (previousSettings && !request.preserveSourceRange) assert(digest(previousSettings) === digest(obs.settings), 'OUTPUT_SPEC_MISMATCH', '源时长、分辨率或帧率已改变；若要保留原源区间，请显式指定 preserveSourceRange。', { previousSettings, currentSettings: obs.settings });
      const actual = await this.host.media(binding.resolve, binding.resolve.mediaPoolItemId);
      if (target.expectedMediaFingerprint) assert(actual.fingerprint === target.expectedMediaFingerprint, 'VERSION_CONFLICT', '确认后原素材的身份、关联或规格已改变，请重新准备。');
      checkOwnership(binding, actual); checkReplacementSpec(actual, { spec: request.outputSpec });
    }
  }
  private async prepareBindings(taskId: string, input: unknown, signal: AbortSignal) {
    const request = prepareSchema.parse(input);
    assert(new Set(request.targets.map(t => t.bindingId)).size === request.targets.length, 'INVALID_REQUEST', '批量准备不能重复指定绑定。');
    const requests = request.targets.map(({ outputSpec, ...target }) => ({ targets: [target], outputSpec, purpose: request.purpose, preserveSourceRange: request.preserveSourceRange, idempotencyKey: request.idempotencyKey }));
    for (const item of requests) await this.checkSyncTargets(taskId, item);
    for (const item of requests) await this.sync(taskId, item, signal);
  }

  private async sync(taskId: string, input: unknown, signal: AbortSignal) {
    const request = syncSchema.parse(input);
    assert(new Set(request.targets.map(t => t.bindingId)).size === request.targets.length, 'INVALID_REQUEST', '同一批次不能重复指定绑定。');
    await this.checkSyncTargets(taskId, request);
    for (const target of request.targets) {
      if ((await this.job(taskId)).results.some(r => r.bindingId === target.bindingId && r.applied === true)) continue;
      await this.phase(taskId, 'preparing');
      await this.patchJob(taskId, { journal: { ...(await this.job(taskId)).journal, activeBindingId: target.bindingId } });
      const c = await this.store.read(), binding = get(c.bindings, target.bindingId, '绑定'), source = get(c.sources, binding.sourceId, '源');
      const path = this.store.path(source.locator), observation = await this.mh.inspect(path);
      assert(binding.revision === target.expectedRevision && observation.contentVersion === target.expectedContentVersion, 'VERSION_CONFLICT', '源或绑定在排队期间已改变。');
      const before = await this.host.media(binding.resolve, binding.resolve.mediaPoolItemId);
      if (target.expectedMediaFingerprint) assert(before.fingerprint === target.expectedMediaFingerprint, 'VERSION_CONFLICT', '准备完成后素材状态已改变，请重新准备。');
      checkOwnership(binding, before);
      const appliedArtifact = binding.artifactId ? c.artifacts[binding.artifactId] : undefined;
      if (appliedArtifact && appliedArtifact.verification === 'bridge-verified' && observation.runtimeIdentity && appliedArtifact.receipt?.runtimeIdentity === observation.runtimeIdentity
        && appliedArtifact.contentVersion === observation.contentVersion && sameOutputSpec(appliedArtifact.spec, request.outputSpec) && appliedArtifact.purpose === request.purpose
        && resolve(before.path) === this.store.bindingPath(binding, appliedArtifact) && await fileDigest(before.path).then(hash => hash === appliedArtifact.sha256, () => false)) {
        await this.store.mutate(c => {
          const current = get(c.sources, source.id, '源');
          assert(current.revision === source.revision && current.locator === source.locator, 'VERSION_CONFLICT', '源位置在复用期间改变。'); rememberObservation(current, observation);
          const job = get(c.jobs, taskId, '任务'); job.results.push({ bindingId: binding.id, artifactId: appliedArtifact.id, revision: binding.revision, state: binding.state, actual: before, applied: true, reused: true }); job.progress.completed++;
        });
        continue;
      }
      const artifact = await this.renderArtifact(taskId, source.id, observation, request.outputSpec, request.purpose, signal);
      const latestSource = await this.mh.inspect(path), latest = await this.store.read();
      assert(latestSource.contentVersion === observation.contentVersion && latest.bindings[binding.id]?.revision === binding.revision && latest.sources[source.id]?.revision === source.revision, 'VERSION_CONFLICT', '应用前内容、关联或源位置发生变化。');
      const latestMedia = await this.host.media(binding.resolve, binding.resolve.mediaPoolItemId);
      assert(latestMedia.fingerprint === before.fingerprint, 'VERSION_CONFLICT', 'Resolve 在渲染期间已改变。');
      checkReplacementSpec(latestMedia, artifact);
      if (binding.artifactId === artifact.id && resolve(latestMedia.path) === this.store.bindingPath(binding, artifact)) {
        assert(await fileDigest(latestMedia.path).catch(() => null) === artifact.sha256,
          'ARTIFACT_CHANGED', '当前播放视频与已登记产物不同，未将其标记为已更新。请核对并恢复视频后重试。');
        await this.store.mutate(c => { const job = get(c.jobs, taskId, '任务'); job.results.push({ bindingId: binding.id, artifactId: artifact.id, revision: binding.revision, state: binding.state, actual: latestMedia, applied: true, reused: true }); job.progress.completed++; });
        continue;
      }
      await this.patchJob(taskId, { journal: { ...(await this.job(taskId)).journal, apply: { bindingId: binding.id, artifactId: artifact.id, sourceId: source.id, expectedRevision: binding.revision, before } } });
      await this.phase(taskId, 'applying');
      const actual = await this.replacePlayback(taskId, binding, artifact, before);
      await this.store.mutate(c => {
        const b = get(c.bindings, binding.id, '绑定');
        assert(b.revision === binding.revision, 'APPLY_OUTCOME_UNKNOWN', '宿主已更新，但本地关联在应用期间发生变化。');
        const job = get(c.jobs, taskId, '任务');
        job.results.push(recordBindingApplication(b, artifact, actual, b.revision + 1,
          binding.mediaRelativePath ?? this.store.stableLocator(binding.id, artifact)));
        job.progress.completed++;
      });
    }
  }

  async preflight(input: unknown, legacyTimelineId?: string) {
    if (legacyTimelineId) {
      const timeline = await this.host.timeline(input as Scope, legacyTimelineId);
      return { timeline, complete: false, ready: false, blockers: [{ code: 'OUTPUT_RANGE_REQUIRED', message: '请明确输出区间、输出设置和手动产物策略后重新预检。' }], receipt: null };
    }
    const request = preflightSchema.parse(input), { scope, timelineId } = request;
    const timeline = await this.host.timeline(scope, timelineId), catalog = await this.store.read();
    const blockers: Record<string, unknown>[] = [];
    const bindings: PreflightReceipt['bindings'] = [];
    assert(isAbsolute(request.output.filePath) && /\.mp4$/i.test(request.output.filePath), 'INVALID_REQUEST', '最终输出需要明确的绝对 MP4 文件位置。');
    assert(request.range.startFrame >= timeline.startFrame && request.range.startFrame < request.range.endFrame && request.range.endFrame <= timeline.endFrame, 'INVALID_RANGE', '预检区间必须是目标时间线内的半开帧区间。');
    assert(request.output.fps.num * timeline.fps.den === timeline.fps.num * request.output.fps.den, 'OUTPUT_SPEC_MISMATCH', '首版受检导出不改变时间线帧率。');
    if (!timeline.resolution || request.output.width !== timeline.resolution.width || request.output.height !== timeline.resolution.height) blockers.push({ code: 'OUTPUT_RESOLUTION_MISMATCH', expected: timeline.resolution, requested: { width: request.output.width, height: request.output.height }, nextStep: '首版受检输出采用时间线尺寸；先明确调整目标时间线，或匹配其当前输出尺寸。' });
    if (!timeline.complete) blockers.push({ code: 'SCAN_INCOMPLETE', reasons: timeline.unsupported });
    if (!timeline.colorPolicy?.supported) blockers.push({ code: 'COLOR_POLICY_UNVERIFIED', actual: timeline.colorPolicy, nextStep: '首版受检输出仅支持已验证的 DaVinci YRGB / Rec.709 SDR 时间线与输出颜色配置。' });
    if (timeline.audioItems) blockers.push({ code: 'AUDIO_UNSUPPORTED', message: '首版受检输出限无音频时间线。', count: timeline.audioItems });
    if (timeline.missingMedia?.length) blockers.push({ code: 'MEDIA_MISSING', mediaPoolItemIds: timeline.missingMedia });
    const policy = timeline.playbackPolicy;
    if (!policy || !['0', '1', '2'].includes(String(policy.perfProxyMediaMode)) || !['0', '1'].includes(String(policy.perfOptimisedMediaOn)) || !['none', 'smart', 'user'].includes(String(policy.perfRenderCacheMode))) blockers.push({ code: 'PLAYBACK_POLICY_UNVERIFIED', policy, nextStep: '原生代理、优化媒体或缓存设置不可读取，先处理工程能力后重新预检。' });
    for (const item of timeline.items) {
      if (item.endFrame <= request.range.startFrame || item.startFrame >= request.range.endFrame) continue;
      if (item.unsupported.length) blockers.push({ code: 'UNSUPPORTED_TIMELINE_ITEM', itemId: item.id, reasons: item.unsupported });
      const binding = Object.values(catalog.bindings).find(b => b.resolve.databaseId === scope.databaseId && b.resolve.projectId === scope.projectId && b.resolve.mediaPoolItemId === item.mediaPoolItemId);
      if (!binding) continue;
      if (bindings.some(b => b.bindingId === binding.id)) continue;
      const fixed = binding.artifactId ? catalog.artifacts[binding.artifactId] : undefined;
      if (request.manualPolicy === 'allow-pinned' && fixed?.verification === 'manual-pinned') {
        const actual = await this.host.mediaUsages(binding.resolve, binding.resolve.mediaPoolItemId);
        const valid = fixed.media.validation?.fullDecode && resolve(actual.path) === this.store.bindingPath(binding, fixed)
          && await fileDigest(this.store.bindingPath(binding, fixed)).then(hash => hash === fixed.sha256, () => false);
        let ownership = true; try { checkOwnership(binding, actual); } catch { ownership = false; }
        if (!valid || !ownership || !actual.usageScanComplete || actual.uses.some(i => i.unsupported.length)) blockers.push({ code: 'PINNED_ARTIFACT_UNAVAILABLE', bindingId: binding.id });
        bindings.push({ bindingId: binding.id, revision: binding.revision, sourceId: binding.sourceId, contentVersion: `manual-pinned:${fixed.sha256}`, artifactId: fixed.id, sha256: fixed.sha256, state: 'manual-pinned' });
        continue;
      }
      const result = await this.inspectForExport(binding.id);
      const pinnedAllowed = request.manualPolicy === 'allow-pinned' && result.state === 'manual-pinned';
      if (result.state !== 'ready-final' && !pinnedAllowed) blockers.push({ code: 'BINDING_NOT_FINAL', bindingId: binding.id, state: result.state, error: 'error' in result ? result.error : undefined });
      if (!result.artifact || !result.priorArtifactRemainsAvailable || !('current' in result) || !result.current) continue;
      bindings.push({ bindingId: binding.id, revision: binding.revision, sourceId: binding.sourceId, contentVersion: result.current.contentVersion, artifactId: result.artifact.id, sha256: result.artifact.sha256, state: result.state as Binding['state'] });
    }
    const sources = (timeline as typeof timeline & { sources?: { mediaPoolItemId: string; bridgeMetadata?: string }[] }).sources ?? [];
    for (const media of sources) if (media.bridgeMetadata && !Object.values(catalog.bindings).some(b => b.resolve.databaseId === scope.databaseId && b.resolve.projectId === scope.projectId && b.resolve.mediaPoolItemId === media.mediaPoolItemId)) blockers.push({ code: 'CATALOG_BINDING_MISSING', mediaPoolItemId: media.mediaPoolItemId });
    const latest = await this.host.timeline(scope, timelineId);
    assert(latest.fingerprint === timeline.fingerprint, 'VERSION_CONFLICT', '预检期间时间线发生变化，请重新检查。');
    bindings.sort((a, b) => a.bindingId.localeCompare(b.bindingId));
    const fingerprint = digest({ request, timeline: timeline.fingerprint, bindings });
    const receipt: PreflightReceipt | null = blockers.length ? null : { id: id('receipt'), createdAt: now(), request, fingerprint, timelineFingerprint: timeline.fingerprint, playbackPolicy: policy, bindings };
    if (receipt) await this.store.mutate(c => { (c.receipts ??= {})[receipt.id] = receipt; });
    return { timeline, range: request.range, output: request.output, manualPolicy: request.manualPolicy, deliveryPolicy: 'Original media only; project proxy/optimized/cache switches are disabled while the owned job renders, then restored by guarded readback.', complete: timeline.complete, ready: blockers.length === 0, blockers, receipt,
      concurrency: 'Bridge cannot lock out other controllers; target state is checked again before creating and starting the single render job.' };
  }

  private async validateReceipt(receipt: PreflightReceipt) {
    const current = await this.preflight(receipt.request);
    assert(current.ready && current.receipt?.fingerprint === receipt.fingerprint, 'PREFLIGHT_STALE', '源内容、绑定、时间线、缓存策略或输出设置已改变，请重新准备与预检。', { blockers: current.blockers });
  }

  private async exportTimeline(taskId: string, input: unknown, signal: AbortSignal) {
    const request = exportSchema.parse(input), receipt = get((await this.store.read()).receipts ?? {}, request.receiptId, '预检回执');
    await this.media.finalCapabilities();
    const currentJob = await this.job(taskId), existingJobId = currentJob.resolveJobId;
    const previousCheckpoint = currentJob.journal?.export as { jobFingerprint?: string } | undefined;
    const existingStatus = existingJobId ? await this.host.renderStatus(receipt.request.scope, existingJobId, previousCheckpoint?.jobFingerprint) : undefined;
    if (existingJobId && existingStatus?.JobStatus !== 'Rendering' && receipt.playbackPolicy) await this.host.finishRender(receipt.request.scope, existingJobId, receipt.playbackPolicy);
    if (existingStatus?.JobStatus !== 'Rendering') await this.validateReceipt(receipt);
    const output = resolve(receipt.request.output.filePath);
    if (!existingJobId) assert(!(await stat(output).then(() => true, () => false)), 'TARGET_OCCUPIED', '最终输出文件已存在，未覆盖。');
    await mkdir(dirname(output), { recursive: true });
    await this.patchJob(taskId, { journal: { export: { receiptId: receipt.id, outputPath: output, scope: receipt.request.scope, timelineId: receipt.request.timelineId, jobFingerprint: previousCheckpoint?.jobFingerprint } } });
    await this.phase(taskId, 'applying');
    const created = existingJobId ? { jobId: existingJobId, jobFingerprint: previousCheckpoint?.jobFingerprint } : await this.host.createRender({ ...receipt.request, expectedTimelineFingerprint: receipt.timelineFingerprint, taskId });
    await this.patchJob(taskId, { resolveJobId: created.jobId, results: [{ resolveJobId: created.jobId, outputPath: output, started: false, applied: true }] });
    await this.patchJob(taskId, { journal: { export: { ...(await this.job(taskId)).journal?.export as object, jobFingerprint: created.jobFingerprint } } });
    if (existingStatus?.JobStatus !== 'Rendering') await this.validateReceipt(receipt);
    await this.phase(taskId, 'rendering');
    const initialStatus = await this.host.renderStatus(receipt.request.scope, created.jobId, created.jobFingerprint);
    if (initialStatus.JobStatus === 'Ready') await this.host.startRender(receipt.request.scope, receipt.request.timelineId, created.jobId, receipt.timelineFingerprint, created.jobFingerprint);
    else assert(['Rendering', 'Complete'].includes(String(initialStatus.JobStatus)), 'RESOLVE_RENDER_FAILED', '原任务不能继续，请为新的输出位置重新预检。', { status: initialStatus });
    await this.patchJob(taskId, { results: [{ resolveJobId: created.jobId, outputPath: output, started: true, applied: true }] });
    let status: Record<string, unknown>;
    while (true) {
      status = await this.host.renderStatus(receipt.request.scope, created.jobId, created.jobFingerprint);
      await this.patchJob(taskId, { results: [{ resolveJobId: created.jobId, outputPath: output, started: true, status, applied: true }] });
      if (['Complete', 'Cancelled', 'Failed', 'Background Render Cancelled', 'Remote Render Cancelled'].includes(String(status.JobStatus))) break;
      if (signal.aborted) await this.host.cancelRender(receipt.request.scope, created.jobId, created.jobFingerprint);
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (receipt.playbackPolicy) await this.host.finishRender(receipt.request.scope, created.jobId, receipt.playbackPolicy);
    assert(status.JobStatus === 'Complete', status.JobStatus === 'Cancelled' ? 'CANCELLED' : 'RESOLVE_RENDER_FAILED', '指定 Resolve 输出任务未完成。', { resolveJobId: created.jobId, status });
    await this.patchJob(taskId, { phase: 'validating' });
    const { range, output: settings } = receipt.request;
    const outputSpec: OutputSpec = { width: settings.width, height: settings.height, fps: settings.fps, startFrame: 0, frameCount: range.endFrame - range.startFrame, quality: 'high', color: settings.color, alpha: 'none' };
    const actualMedia = await this.media.probe(output, outputSpec);
    const sha256 = await fileDigest(output);
    await this.validateReceipt(receipt);
    const directory = this.store.path(`export-checks/${taskId}-${randomUUID()}`);
    await mkdir(directory, { recursive: true });
    const references = await this.host.exportReferences({ scope: receipt.request.scope, timelineId: receipt.request.timelineId, range, expectedTimelineFingerprint: receipt.timelineFingerprint, outputDirectory: directory });
    const imageVerification = await this.media.verifyFrames(output, references.frames);
    assert(await fileDigest(output) === sha256, 'ARTIFACT_CHANGED', '输出检查期间最终文件已改变。');
    await this.validateReceipt(receipt);
    await this.patchJob(taskId, { results: [{ resolveJobId: created.jobId, outputPath: output, receiptId: receipt.id, sha256, actualMedia, imageVerification, status, applied: true, verified: true }] });
  }
  async relink(input: unknown) {
    const request = relinkSchema.parse(input), hash = digest({ operation: 'relink', request });
    const cached = prior(await this.store.read(), request.idempotencyKey, hash);
    if (cached) return cached;
    const original = get((await this.store.read()).sources, request.sourceId, '源');
    assert(original.observation?.contentVersion === request.expectedContentVersion, 'VERSION_CONFLICT', '重定位需要与原源已记录的内容指纹一致，不能把其他工程改成同一源。');
    const path = await this.mh.projectPath(resolve(request.projectPath)), observation = await this.mh.inspect(path);
    assert(observation.contentVersion === request.expectedContentVersion, 'VERSION_CONFLICT', '新位置的内容与指定的预期指纹不一致，未按名称重新关联。');
    return this.store.mutate(c => {
      const cached = prior(c, request.idempotencyKey, hash);
      if (cached) return cached;
      const source = get(c.sources, request.sourceId, '源');
      assert(source.revision === request.expectedRevision, 'VERSION_CONFLICT', '源定位版本已改变。');
      assert(!Object.values(c.sources).some(s => s.id !== source.id && this.store.path(s.locator) === path), 'BINDING_CONFLICT', '该工程位置属于另一个源。');
      source.locator = this.store.locate(path); source.revision++; source.observation = observation;
      const result = { source };
      c.idempotency[request.idempotencyKey] = { hash, result };
      return result;
    });
  }
  async preview(sourceId: string, time: number, expectedContentVersion: string) {
    const source = get((await this.store.read()).sources, sourceId, '源');
    const path = this.store.path(source.locator), before = await this.mh.inspect(path);
    assert(before.contentVersion === expectedContentVersion, 'VERSION_CONFLICT', '源画面预期版本已改变。');
    assert(time >= 0 && time < before.settings.duration, 'INVALID_RANGE', '检查时间必须位于工程时长内。');
    const directory = this.store.path(`previews/${id('preview')}`);
    await mkdir(directory, { recursive: true });
    const output = resolve(directory, 'source.png');
    await this.mh.preview(path, time, output);
    assert((await this.mh.inspect(path)).contentVersion === before.contentVersion, 'VERSION_CONFLICT', '截图期间 MotionHarness 内容已改变。');
    const image = await readFile(output);
    assert(image.length <= 10 * 1024 * 1024 && image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), 'INVALID_IMAGE', '检查图片不是受支持大小的 PNG。');
    return { origin: 'mh-source', sourceId, contentVersion: before.contentVersion, timeSeconds: time, filePath: output, mimeType: 'image/png' as const, data: image.toString('base64'), provesResolveComposite: false };
  }

  async previewResolve(scope: Scope, timelineId: string, frame: number, expectedTimelineFingerprint: string) {
    const snapshot = await this.host.timeline(scope, timelineId);
    assert(snapshot.fingerprint === expectedTimelineFingerprint, 'VERSION_CONFLICT', 'Resolve 时间线已发生变化。');
    assert(frame >= snapshot.startFrame && frame < snapshot.endFrame, 'INVALID_RANGE', '帧坐标超出目标时间线。');
    const directory = this.store.path(`previews/${id('resolve-preview')}`);
    await mkdir(directory, { recursive: true });
    const output = resolve(directory, 'resolve.png');
    const actual = await this.host.preview(scope, timelineId, frame, expectedTimelineFingerprint, output);
    assert(actual.origin === 'resolve-composite' && actual.frame === frame && actual.timelineId === timelineId && actual.fingerprint === expectedTimelineFingerprint,
      'PREVIEW_READBACK_MISMATCH', 'Resolve 画面回执与请求不一致。');
    const image = await readFile(output);
    assert(image.length <= 10 * 1024 * 1024 && image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), 'INVALID_IMAGE', 'Resolve 未生成有效 PNG。');
    const catalog = await this.store.read();
    const sourceMappings = snapshot.items.filter(i => i.startFrame <= frame && frame < i.endFrame).flatMap(item => {
      const binding = Object.values(catalog.bindings).find(b => b.resolve.projectId === scope.projectId && b.resolve.databaseId === scope.databaseId && b.resolve.mediaPoolItemId === item.mediaPoolItemId);
      const artifact = binding?.artifactId ? catalog.artifacts[binding.artifactId] : undefined;
      if (!binding || !artifact) return [];
      return [{ itemId: item.id, bindingId: binding.id, sourceId: binding.sourceId, artifactId: artifact.id, encodedContentVersion: artifact.contentVersion ?? null,
        sourceTimeSeconds: !item.unsupported.length && (item.speed?.Percentage ?? 100) === 100 && artifact.contentVersion ? artifact.spec.startFrame * artifact.spec.fps.den / artifact.spec.fps.num + (item.sourceStartTime ?? item.sourceIn * artifact.spec.fps.den / artifact.spec.fps.num) + (frame - item.startFrame) * snapshot.fps.den / snapshot.fps.num : null,
        mapping: !item.unsupported.length ? 'original-speed-frame-sampling' : 'unavailable-for-unsupported-item' }];
    });
    return { ...actual, sourceMappings, filePath: output, mimeType: 'image/png' as const, data: image.toString('base64'), contentVersionKind: 'resolve-timeline-observation' };
  }
}
