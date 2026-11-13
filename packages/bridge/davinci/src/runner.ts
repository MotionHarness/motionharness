import { spawn } from 'node:child_process';
import { closeSync, fstatSync, statSync, writeSync } from 'node:fs';
import type { Readable } from 'node:stream';
import { Socket } from 'node:net';
import { open, mkdir, readFile, writeFile, copyFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import lockfile from 'proper-lockfile';
import { randomUUID } from 'node:crypto';
import { Bridge, normalizeJobRequest } from './core/bridge.js';
import { legacyPreviewSchema, legacyConvertSchema } from './core/legacy-conversion.js';
import { legacyEntryRegistration, legacyEntryRegistrationSchema, legacyEntrySchema, resolveLegacyEntry } from './legacy-entry.js';
import { retireLegacyMcp, legacyRetireMcpSchema, type LegacyMcpGate } from './legacy-mcp.js';
import { retireLegacyEntries, legacyRetireEntriesSchema } from './legacy-entries.js';
import { finishNativeInstall } from './native-transaction.js';
import { EntryContext, entrySelectionSchema, entryInspectSchema, entryPrepareSchema } from './core/entry-context.js';
import { OfxEntry, ofxSourceSchema } from './core/ofx-entry.js';
import { Store } from './core/store.js';
import { actionPrepareSchema, sendSchema, updateSchema, insertSchema, syncSchema, bindSchema, renderSchema, adoptSchema, applyArtifactSchema, restoreSchema, duplicateSchema, relinkSchema, reconcileSchema, terminalPhases } from './core/model.js';
import type { Catalog, Job } from './core/model.js';
import { assert, BridgeError, errorResult } from './core/errors.js';
import { fileDigest, digest } from './core/hash.js';
import { BRIDGE_VERSION } from './version.js';
import { installNative, nativeStatus, repairNativeConnection, uninstallNative } from './native-install.js';
import { sidebarHintForLocale, readSidebarGuide } from './sidebar-guide.js';
import { bridgeLocale } from './i18n.js';

export type RunnerRequest = { operation: string; workspace: string; projectPath?: string; input?: Record<string, unknown>; configRoot: string; componentRoot: string; cliPath: string;
  // Direct unit callers use manual mode and run Bridge.runJob themselves.
  // The public CLI supplies supervised/unavailable, never manual.
  workerMode?: 'manual' | 'supervised' | 'unavailable'; };
const taskView = (job: Job) => ({ ...job, taskId: job.id, message: job.error?.message ?? job.progress.stage,
  ...(job.operation === 'send' && job.phase === 'completed' && job.results.some(result => result.applied === true && result.bindingId)
    ? { sidebarHint: sidebarHintForLocale() } : {}) });
const jobOperations: Record<string, Job['operation']> = { send: 'send', update: 'update', insert: 'insert', render: 'render', adopt: 'adopt', apply: 'apply', restore: 'restore', duplicate: 'duplicate', sync: 'sync', 'legacy-convert': 'legacy-convert' };
function assertJobScope(bridge: Bridge, catalog: Catalog, job: Job, projectPath?: string, readOnly = false) {
  if (!projectPath) return;
  const path = resolve(projectPath);
  const sourceIds = new Set(Object.values(catalog.sources).filter(source => bridge.store.path(source.locator) === path).map(source => source.id));
  const bindingIds = new Set(Object.values(catalog.bindings).filter(binding => sourceIds.has(binding.sourceId)).map(binding => binding.id));
  const targets = Array.isArray(job.request.targets) ? job.request.targets as { bindingId?: string }[] : [];
  assert(job.request.projectPath === path || sourceIds.has(String(job.request.sourceId)) || bindingIds.has(String(job.request.bindingId))
    || targets.length > 0 && (readOnly ? targets.some(target => bindingIds.has(String(target.bindingId))) : targets.every(target => bindingIds.has(String(target.bindingId)))), 'VERSION_CONFLICT', '任务不属于当前 Studio 工程。');
}
async function replayTask(bridge: Bridge, request: RunnerRequest, catalog: Catalog, operation: Job['operation'], payload: Record<string, unknown>, selectionHash?: string) {
  const normalized = normalizeJobRequest(operation, payload), receipt = catalog.idempotency[normalized.idempotencyKey];
  assert(receipt && receipt.hash === digest({ operation, request: normalized }) && receipt.selectionHash === selectionHash,
    'IDEMPOTENCY_CONFLICT', '同一幂等键的操作、参数或原生选择快照不同；可按原键查询任务结果。');
  const taskId = receipt.result.taskId, job = typeof taskId === 'string' ? catalog.jobs[taskId] : undefined;
  assert(job && job.operation === operation, 'IDEMPOTENCY_CONFLICT', '该幂等键不属于此操作的已有任务。');
  assertJobScope(bridge, catalog, job, request.projectPath);
  // A replay observes the original task. It never starts a second worker or
  // rechecks a native identity that the accepted task may already have changed.
  return taskView(await bridge.job(job.id));
}
function workerLease(request: Pick<RunnerRequest, 'workerMode' | 'configRoot'>): number | undefined {
  if (request.workerMode === 'manual') return undefined;
  const fd = Number(process.env.MH_BRIDGE_INSTALL_LEASE_FD);
  let matches = false;
  if (request.workerMode === 'supervised' && process.platform !== 'win32' && Number.isSafeInteger(fd) && fd >= 3) {
    try {
      const actual = fstatSync(fd, { bigint: true }), expected = statSync(join(request.configRoot, 'install.lock'), { bigint: true });
      matches = actual.isFile() && actual.dev === expected.dev && actual.ino === expected.ino;
    } catch { /* Missing/incompatible production leases fail before queuing. */ }
  }
  assert(matches, 'WORKER_LEASE_REQUIRED', '后台任务缺少有效的组件运行租约，请通过支持此能力的主 CLI 启动。');
  return fd;
}
async function recordWorkerStartFailure(bridge: Bridge, taskId: string, cause: unknown) {
  try {
    await bridge.store.withLock('job-' + taskId, () => bridge.store.mutate(catalog => {
      const job = catalog.jobs[taskId];
      // No task code can begin while its job lock is held. Preserve any
      // cancellation or phase already published by a worker which did start.
      if (job?.phase !== 'queued') return;
      const neverStarted = job.workerPid === undefined && !job.resolveJobId && Object.keys(job.journal ?? {}).length === 0 && job.results.length === 0;
      job.phase = 'failed'; job.progress.stage = 'failed'; job.updatedAt = new Date().toISOString();
      job.workerPid = undefined;
      job.error = errorResult(new BridgeError('WORKER_START_FAILED', '后台任务未能启动，原任务和已有记录已保留。', 'queued', true,
        { cause: errorResult(cause), neverStarted }, '请查询原 taskId，修复启动原因后使用 recover resume；不要重新发送。'));
    }), 0);
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ELOCKED') throw error; }
}
async function launchWorker(bridge: Bridge, taskId: string, request: RunnerRequest) {
  const job = await bridge.job(taskId);
  if (job.phase !== 'queued') return;
  const installationFd = workerLease(request);
  if (installationFd === undefined) return; // Explicit manual/unit scheduling.
  await mkdir(bridge.store.path('logs'), { recursive: true });
  const log = await open(bridge.store.path(`logs/${taskId}.log`), 'a', 0o600);
  try {
    const child = spawn(request.cliPath, ['--internal-bridge-worker', '3', '4', request.configRoot, request.componentRoot, bridge.store.root, taskId, process.execPath], {
      detached: true, windowsHide: true, stdio: ['ignore', log.fd, log.fd, installationFd, 'pipe'], shell: false, env: process.env,
    });
    // A normal supervisor exit means its owned group has been cleaned (or
    // spawning failed before a group existed). SIGKILL is not such evidence.
    const cleaned = child.exitCode !== null || child.signalCode !== null ? Promise.resolve(child.signalCode === null) : new Promise<boolean>(resolve => {
      child.once('exit', (_code, signal) => resolve(signal === null));
      child.once('error', () => resolve(child.pid === undefined));
    });
    const readiness = child.stdio[4] as Readable | null;
    try {
      assert(readiness, 'WORKER_LEASE_REQUIRED', '后台监督进程缺少启动确认通道。');
      await new Promise<void>((resolve, reject) => {
        let text = '', settled = false;
        const finish = (error?: Error) => {
          if (settled) return; settled = true;
          clearTimeout(timer);
          child.off('error', failed); readiness.off('data', data); readiness.off('end', ended); readiness.off('error', failed);
          if (error) reject(error); else resolve();
        };
        const failed = (error: Error) => finish(error);
        const ended = () => finish(new BridgeError('WORKER_START_FAILED', '后台 worker 未确认领取任务；请查询原 taskId，未重复创建任务。'));
        const data = (chunk: Buffer) => {
          text += chunk.toString('utf8');
          if (text.length > 4096) return finish(new BridgeError('WORKER_START_FAILED', '后台监督进程的启动确认超出限制。'));
          if (!text.includes('\n')) return;
          if (child.signalCode !== null) return finish(new BridgeError('WORKER_START_FAILED', '后台监督进程已异常退出，请核对原任务。'));
          try { assert(JSON.parse(text.trim()).ready === true, 'WORKER_START_FAILED', '后台监督进程未就绪。'); finish(); }
          catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
        };
        const timer = setTimeout(ended, 10000);
        child.once('error', failed); readiness.on('data', data); readiness.once('end', ended); readiness.once('error', failed);
      });
    } catch (error) {
      // TERM lets the supervisor clean its owned group before releasing the
      // installation lease. Never SIGKILL the supervisor from the inline call.
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
      const cleanupObserved = await Promise.race([cleaned, new Promise<boolean>(resolve => { cleanupTimer = setTimeout(() => resolve(false), 3000); })]);
      clearTimeout(cleanupTimer);
      if (cleanupObserved) await recordWorkerStartFailure(bridge, taskId, error);
      throw error;
    } finally { readiness?.destroy(); child.unref(); }
  } finally { await log.close(); }
}

export async function execute(request: RunnerRequest) {
  assert(request.workspace && request.configRoot && request.componentRoot && request.cliPath, 'INVALID_REQUEST', '缺少宿主安装上下文。');
  process.env.MH_BRIDGE_MH = request.cliPath;
  process.env.MH_BRIDGE_RESOLVE_SCRIPT = join(request.componentRoot, 'dist', 'resolve_rpc.py');
  process.env.MH_BRIDGE_SCRATCH = join(request.workspace, '.scratch');
  process.env.MH_BRIDGE_STATE_DIR = join(request.configRoot, 'locks');
  const bridge = new Bridge(request.workspace), input = { ...request.input };
  assert(input.ofxSource === undefined || input.selection === undefined, 'INVALID_REQUEST', '不能同时使用侧栏来源和菜单选择快照。');
  if (input.ofxSource !== undefined && request.operation !== 'entry-inspect') {
    assert(['edit', 'update', 'status'].includes(request.operation), 'INVALID_REQUEST', '该操作不接受侧栏来源快照。');
    input.ofxSource = ofxSourceSchema.parse(input.ofxSource);
  }
  const selectionHash = input.ofxSource !== undefined ? digest({ ofxSource: input.ofxSource })
    : input.selection === undefined ? undefined : digest(input.selection);
  const requestedOperation = jobOperations[request.operation];
  if (requestedOperation && typeof input.idempotencyKey === 'string') {
    const catalog = await bridge.store.read(), receipt = catalog.idempotency[input.idempotencyKey];
    if (receipt) {
      const { selection: _selection, ofxSource: _ofxSource, ...payload } = input;
      if (input.ofxSource !== undefined) {
        assert(receipt.selectionHash === selectionHash, 'IDEMPOTENCY_CONFLICT', '同一幂等键的侧栏来源快照不同；请查询原任务结果。');
        const accepted = catalog.jobs[String(receipt.result.taskId)];
        assert(accepted?.operation === 'update', 'IDEMPOTENCY_CONFLICT', '该幂等键不属于侧栏更新任务。');
        // The first request froze these values before rendering. Its path may
        // now refer to a historical artifact, so replay never resolves it again.
        for (const field of ['bindingId', 'expectedRevision', 'expectedMediaFingerprint'] as const) {
          assert(payload[field] === undefined || payload[field] === accepted.request[field], 'IDEMPOTENCY_CONFLICT', '同一幂等键的更新目标或确认参数不同。');
          payload[field] ??= accepted.request[field];
        }
      }
      if (requestedOperation === 'send') { payload.projectPath ??= request.projectPath; if (typeof payload.projectPath === 'string') payload.projectPath = resolve(payload.projectPath); }
      // An implicit selection was frozen at first acceptance. Retrying its key
      // must observe that target instead of following a later UI selection.
      if (requestedOperation === 'update' && !payload.bindingId) payload.bindingId = catalog.jobs[String(receipt.result.taskId)]?.request.bindingId;
      return replayTask(bridge, request, catalog, requestedOperation, payload, selectionHash);
    }
  }
  if (input.ofxSource !== undefined && request.operation !== 'entry-inspect') {
    const target = await new OfxEntry(bridge.store, bridge.host).resolve(input.ofxSource);
    assert((input.bindingId === undefined || input.bindingId === target.bindingId)
      && (input.sourceId === undefined || input.sourceId === target.sourceId),
    'VERSION_CONFLICT', '侧栏来源与请求中的关联不同，请重新点击该片段的入口。');
    input.bindingId = target.bindingId;
    if (request.operation === 'update') {
      for (const field of ['expectedRevision', 'expectedMediaFingerprint'] as const) {
        assert(input[field] === undefined || input[field] === target[field], 'VERSION_CONFLICT', '侧栏来源的确认状态已改变，请重新点击该片段的入口。');
        input[field] = target[field];
      }
    }
    delete input.ofxSource;
  }
  // A synchronous relink can lose its reply after the source locator changed.
  // Replay its exact business request before re-reading a later native cut.
  // A different request under the same key still fails in core prior().
  if (request.operation === 'relink' && typeof input.idempotencyKey === 'string'
      && Object.hasOwn((await bridge.store.read()).idempotency, input.idempotencyKey)) {
    const { selection: _selection, ...payload } = input;
    return bridge.relink(relinkSchema.parse(payload));
  }
  if (input.selection !== undefined && !['entry-inspect', 'entry-prepare'].includes(request.operation)) {
    assert(['edit', 'update', 'restore', 'duplicate', 'relink'].includes(request.operation), 'INVALID_REQUEST', '该操作不接受原生选择快照。');
    const catalog = await bridge.store.read();
    if (input.selection && typeof input.selection === 'object' && 'scope' in input.selection) {
      const selection = entrySelectionSchema.extend({ expectedMediaFingerprint: z.string().min(1).optional(), expectedTimelineFingerprint: z.string().min(1).optional() }).parse(input.selection);
      const native = await bridge.host.call<{ scope: unknown; timelineId: string; itemId: string; mediaPoolItemId: string; metadata: Record<string, string> }>('entry_target', { selection });
      assert(digest(native.scope) === digest(selection.scope) && native.timelineId === selection.timelineId && native.itemId === selection.itemId && native.mediaPoolItemId === selection.mediaPoolItemId,
        'VERSION_CONFLICT', '所点击片段的原生身份已改变，未使用后来的选择。');
      const matches = Object.values(catalog.bindings).filter(binding => digest(binding.resolve) === digest({ ...selection.scope, mediaPoolItemId: selection.mediaPoolItemId }));
      assert(matches.length === 1, 'BINDING_CONFLICT', '所点击媒体没有唯一的本机关联。');
      const binding = matches[0]!;
      assert((!selection.bindingId || selection.bindingId === binding.id) && (!selection.sourceId || selection.sourceId === binding.sourceId)
        && (!selection.artifactId || selection.artifactId === binding.artifactId) && (!input.bindingId || input.bindingId === binding.id) && (!input.sourceId || input.sourceId === binding.sourceId),
      'VERSION_CONFLICT', '所点击片段的关联身份已改变。');
      const encoded = native.metadata['motionharness.bridge']; let link: Record<string, unknown> | undefined;
      try { if (encoded) link = JSON.parse(encoded); } catch { /* Invalid metadata cannot establish ownership. */ }
      assert(encoded ? link?.schemaVersion === 1 && link.bindingId === binding.id && link.sourceId === binding.sourceId && link.artifactId === binding.artifactId
        : request.operation === 'relink' || request.operation === 'restore' && input.associationOnly === true,
      'BINDING_CONFLICT', '原生素材的关联缺失或不同，请先核对管理入口中的修复操作。');
      if (selection.expectedMediaFingerprint) assert((await bridge.host.media(selection.scope, selection.mediaPoolItemId)).fingerprint === selection.expectedMediaFingerprint,
        'VERSION_CONFLICT', '确认后的原素材身份或关联已改变，请重新核对。');
      if (request.operation === 'duplicate' && selection.expectedTimelineFingerprint) { assert(selection.timelineId, 'INVALID_REQUEST', '时间线指纹缺少对应实例。'); assert((await bridge.host.timeline(selection.scope, selection.timelineId)).fingerprint === selection.expectedTimelineFingerprint,
        'VERSION_CONFLICT', '确认后的时间线已改变，请重新核对。'); }
      if (['edit', 'update'].includes(request.operation)) input.bindingId ??= binding.id;
    } else {
      assert(['edit', 'update'].includes(request.operation) && typeof input.bindingId === 'string', 'INVALID_REQUEST', '旧版选择快照仅用于编辑或更新明确关联。');
      const selection = z.strictObject({ projectId: z.string().min(1), mediaPoolItemId: z.string().min(1), sourceId: z.string().min(1), artifactId: z.string().min(1) }).parse(input.selection);
      const binding = catalog.bindings[input.bindingId];
      assert(binding && binding.resolve.projectId === selection.projectId && binding.resolve.mediaPoolItemId === selection.mediaPoolItemId
        && binding.sourceId === selection.sourceId && binding.artifactId === selection.artifactId, 'VERSION_CONFLICT', '所点击片段的关联身份已改变或来自另一工程，请重新选择后再试。');
    }
    delete input.selection;
  }
  if (request.projectPath && typeof input.bindingId === 'string' && request.operation !== 'status') {
    const catalog = await bridge.store.read(), binding = catalog.bindings[input.bindingId];
    assert(binding && catalog.sources[binding.sourceId], 'OBJECT_MISSING', '关联不存在。');
    const requestedProject = await realpath(request.projectPath);
    assert(await realpath(bridge.store.path(catalog.sources[binding.sourceId]!.locator)) === requestedProject, 'VERSION_CONFLICT', '关联不属于当前 Studio 工程。');
  }
  if (request.operation === 'install-complete') return finishNativeInstall(request.configRoot);
  if (request.operation === 'sidebar-guide') return readSidebarGuide(request.componentRoot, input.inline === true, bridgeLocale(input.locale));
  if (request.operation === 'install') {
    assert(!Object.values((await bridge.store.read()).jobs).some(job => !terminalPhases.includes(job.phase)), 'TASK_BUSY', '桥接仍有任务运行，请等待完成或取消后修复安装。');
    return installNative({ cliPath: request.cliPath, componentRoot: request.componentRoot, configRoot: request.configRoot, workspace: request.workspace, requireComplete: true, activationToken: typeof input.activationToken === 'string' ? input.activationToken : undefined });
  }
  if (request.operation === 'uninstall') {
    assert(!Object.values((await bridge.store.read()).jobs).some(job => !terminalPhases.includes(job.phase)), 'TASK_BUSY', '桥接仍有任务运行，请等待完成或取消后卸载。');
    return uninstallNative({ configRoot: request.configRoot });
  }
  if (request.operation === 'describe') {
    const schemas = { 'legacy-retire-entries': legacyRetireEntriesSchema, 'legacy-retire-mcp': legacyRetireMcpSchema, 'legacy-entry': legacyEntrySchema, 'action-prepare': actionPrepareSchema, send: sendSchema, update: updateSchema, insert: insertSchema, sync: syncSchema, bind: bindSchema, render: renderSchema, adopt: adoptSchema, apply: applyArtifactSchema, restore: restoreSchema, duplicate: duplicateSchema, relink: relinkSchema, recover: reconcileSchema, 'legacy-preview': legacyPreviewSchema, 'legacy-convert': legacyConvertSchema, 'entry-inspect': entryInspectSchema, 'entry-prepare': entryPrepareSchema };
    const name = String(input.operation); assert(Object.hasOwn(schemas, name), 'INVALID_REQUEST', '未知修改操作。', { operations: Object.keys(schemas) });
    return { operation: name, cli: `mh bridge davinci ${name.startsWith('legacy-retire-') ? name.replaceAll('-', ' ') : name.replace(/^(legacy|entry|action)-/, '$1 ')} --json <JSON>`, requestSchema: z.toJSONSchema(schemas[name as keyof typeof schemas], { io: 'input' }) };
  }
  if (request.operation === 'doctor') {
    if (input.repairConnection === true) {
      const connection = await repairNativeConnection(request);
      // The current CLI is already running. Only Resolve connectivity remains
      // to be checked; repairing the launcher needs no media or render scan.
      const native = await bridge.host.call<Record<string, unknown>>('connection');
      return { ...connection, ...native };
    }
    return bridge.capabilities();
  }
  if (request.operation === 'status') {
    const catalog = await bridge.store.read();
    const projectPath = request.projectPath ? await realpath(request.projectPath).catch(() => resolve(request.projectPath!)) : undefined;
    const sources = Object.values(catalog.sources).filter(source => !projectPath || bridge.store.path(source.locator) === projectPath);
    const sourceIds = new Set(sources.map(source => source.id));
    const bindings = Object.values(catalog.bindings).filter(binding => sourceIds.has(binding.sourceId)).map(binding => {
      const artifact = binding.artifactId ? catalog.artifacts[binding.artifactId] : undefined, spec = artifact?.spec;
      const use = binding.lastReadback?.uses[0], nativeName = binding.lastReadback?.clipProperties?.['Clip Name'];
      const name = [typeof nativeName === 'string' && nativeName.trim() ? nativeName : catalog.sources[binding.sourceId]?.name,
        spec ? `${(spec.format ?? 'mp4').toUpperCase()} ${spec.width}×${spec.height}` : undefined,
        binding.lastReadback?.projectName, use ? `V${use.track} / ${use.startFrame}` : undefined].filter(Boolean).join(' · ');
      return { id: binding.id, sourceId: binding.sourceId, revision: binding.revision, state: binding.state, name,
        outputSpec: spec, lastKnownUsageCount: binding.lastReadback?.usageScanComplete ? binding.lastReadback.uses.length : null };
    });
    const tasks = Object.values(catalog.jobs).filter(job => {
      if (terminalPhases.includes(job.phase) && job.phase !== 'outcome-unknown') return false;
      const targets = Array.isArray(job.request.targets) ? job.request.targets as { bindingId?: string }[] : [];
      if (input.bindingId) {
        const selected = bindings.find(binding => binding.id === input.bindingId);
        if (!selected) return false;
        const source = catalog.sources[selected.sourceId];
        return job.request.bindingId === selected.id || targets.some(target => target.bindingId === selected.id)
          || job.request.sourceId === selected.sourceId || source && job.request.projectPath === bridge.store.path(source.locator);
      }
      return !projectPath || job.request.projectPath === projectPath || sourceIds.has(String(job.request.sourceId)) || bindings.some(binding => binding.id === job.request.bindingId)
        || targets.some(target => bindings.some(binding => binding.id === target.bindingId));
    }).sort((a,b) => b.createdAt.localeCompare(a.createdAt));
    let connection: Record<string, unknown>;
    const cachePath = join(request.configRoot, 'connection.json');
    const cached = await readFile(cachePath, 'utf8').then(JSON.parse).catch(() => null) as { at?: number; value?: Record<string, unknown> } | null;
    if (cached?.at && Date.now() - cached.at < 1500 && cached.value) connection = cached.value;
    else {
      connection = await bridge.host.call<Record<string, unknown>>('connection').catch(error => ({ connected: false, reason: errorResult(error).message }));
      await mkdir(request.configRoot, { recursive: true, mode: 0o700 });
      await writeFile(cachePath, JSON.stringify({ at: Date.now(), value: connection }), { mode: 0o600 });
    }
    const contexts = await Promise.all(sources.map(source => readFile(bridge.store.path(`.scratch/edit-context-${digest(source.id).slice(7)}.json`), 'utf8').then(JSON.parse).catch(() => null)));
    const editContext = contexts.filter(context => context && bindings.some(binding => binding.id === context.bindingId)).sort((a, b) => Number(b.at) - Number(a.at))[0];
    return { installed: true, component: 'davinci', version: BRIDGE_VERSION, ...connection, sources: sources.map(source => ({ id: source.id, name: source.name, revision: source.revision })), bindings,
      ...(editContext ? { editContext: { bindingId: editContext.bindingId, nonce: editContext.nonce } } : {}),
      binding: input.bindingId ? bindings.find(binding => binding.id === input.bindingId) ?? null : bindings.length === 1 ? bindings[0] : null,
      activeTask: tasks[0] ? taskView(await bridge.job(tasks[0].id)) : null,
      entry: await nativeStatus(request.configRoot).catch(() => ({ automaticAttachment: false, menusInstalled: false, statusHelper: 'needs-repair', ofx: 'not-installed',
        restoration: 'native-entry-unavailable', reason: '无法核对原生入口安装记录，请运行安装命令修复。' })) };
  }
  const scopedJob = async (taskId: string, readOnly = false) => {
    const catalog = await bridge.store.read(), job = catalog.jobs[taskId];
    assert(job, 'TASK_MISSING', '没有找到该请求对应的任务。');
    assertJobScope(bridge, catalog, job, request.projectPath, readOnly);
    return bridge.job(taskId);
  };
  if (request.operation === 'task') {
    const catalog = await bridge.store.read();
    const taskId = input.taskId ?? (typeof input.idempotencyKey === 'string' ? catalog.idempotency[input.idempotencyKey]?.result.taskId : undefined);
    assert(typeof taskId === 'string' && catalog.jobs[taskId], 'TASK_MISSING', '没有找到该请求对应的任务。');
    return taskView(await scopedJob(taskId, true));
  }
  if (request.operation === 'cancel') { await scopedJob(String(input.taskId)); return bridge.cancel(String(input.taskId)); }
  if (request.operation === 'inspect') {
    assert(input.mode === undefined || input.mode === 'full' || input.mode === 'status', 'INVALID_REQUEST', '未知检查模式。');
    if (input.mode === 'status') {
      assert(typeof input.bindingId === 'string' && input.sourceId === undefined, 'INVALID_REQUEST', '状态检查需要明确素材关联。');
      return bridge.inspectStatus(input.bindingId);
    }
    return bridge.inspect(typeof input.sourceId === 'string' ? input.sourceId : undefined, typeof input.bindingId === 'string' ? input.bindingId : undefined);
  }
  if (request.operation === 'legacy-entry') return resolveLegacyEntry(bridge, input);
  if (request.operation === 'legacy-retire-entries') return retireLegacyEntries({ bridge, cliPath: request.cliPath, componentRoot: request.componentRoot, configRoot: request.configRoot }, input);
  if (request.operation === 'legacy-retire-mcp') return retireLegacyMcp(input, { store: bridge.store, gate: legacyMcpGate() });
  if (request.operation === 'action-prepare') {
    const prepared = { ...input };
    if (prepared.operation === 'send') prepared.projectPath ??= request.projectPath;
    return bridge.actionPrepare(prepared);
  }
  if (request.operation === 'selection') return bridge.selectedSource();
  if (request.operation === 'timeline') return bridge.host.call('timeline', input);
  if (request.operation === 'bind') return bridge.bind({ ...input, projectPath: input.projectPath ?? request.projectPath });
  if (request.operation === 'edit') {
    const catalog = await bridge.store.read();
    let sourceId: string, bindingId: string | undefined;
    if (typeof input.bindingId === 'string') {
      const binding = catalog.bindings[input.bindingId]; assert(binding, 'OBJECT_MISSING', '关联不存在。'); sourceId = binding.sourceId; bindingId = binding.id;
    } else if (typeof input.sourceId === 'string') sourceId = input.sourceId;
    else { const selection = await bridge.selectedSource(); assert(selection.canOpen && selection.target, 'SELECTION_UNAVAILABLE', selection.message); sourceId = selection.target.sourceId; bindingId = selection.target.bindingId; }
    const key = digest(sourceId).slice(7), marker = bridge.store.path(`.scratch/editor-${key}.json`);
    return bridge.store.withLock(`editor-${key}`, async () => {
      if (bindingId) {
        await mkdir(dirname(marker), { recursive: true });
        await writeFile(bridge.store.path(`.scratch/edit-context-${key}.json`), JSON.stringify({ bindingId, nonce: randomUUID(), at: Date.now() }), { mode: 0o600 });
      }
      const previous = await readFile(marker, 'utf8').then(JSON.parse).catch(() => null) as { at?: number } | null;
      if (previous?.at && Date.now() - previous.at < 1500) return { opened: true, reused: true, sourceId };
      await bridge.openStudio(sourceId);
      await mkdir(dirname(marker), { recursive: true }); await writeFile(marker, JSON.stringify({ at: Date.now() }), { mode: 0o600 });
      return { opened: true, sourceId };
    });
  }
  if (request.operation === 'entry-restore') throw new BridgeError('CAPABILITY_UNAVAILABLE', '达芬奇公开接口尚不支持自动重新附加侧栏入口。工程关联仍保留，可从「工作区 → 脚本 → Utility → MotionHarness 桥接组件」编辑或更新。', 'entry', false, { automaticAttachment: false }, '使用固定脚本菜单继续编辑。实验侧栏只可在宿主提供有效源路径并完成严格身份核对时处理请求，自动附加仍未开放。');
  if (request.operation === 'relink') return bridge.relink(input);
  if (request.operation === 'recover') { const checked = reconcileSchema.parse(input);
    await scopedJob(checked.taskId);
    if (checked.action === 'resume') workerLease(request);
    const recovered = await bridge.reconcile(checked.taskId, checked.action);
    if (checked.action === 'resume' && recovered.phase === 'queued') await launchWorker(bridge, recovered.id, request); return taskView(recovered); }
  if (request.operation === 'migrate') return migrate(bridge, input);
  if (request.operation === 'entry-inspect') return new EntryContext(bridge.store, bridge.host, bridge.mh).inspect(input);
  if (request.operation === 'entry-prepare') return bridge.store.withLock('operations', () => new EntryContext(bridge.store, bridge.host, bridge.mh).prepare(input));
  if (request.operation === 'legacy-preview') return bridge.legacyPreview(input);
  const operation = jobOperations[request.operation];
  assert(operation, 'INVALID_REQUEST', '未知桥接命令。');
  const payload = { ...input };
  if (operation === 'send') { payload.projectPath ??= request.projectPath; if (typeof payload.projectPath === 'string') payload.projectPath = resolve(payload.projectPath); }
  if (operation === 'update' && !payload.bindingId) {
    const selected = await bridge.selectedSource();
    assert(selected.target, 'OBJECT_MISSING', '选中片段没有可更新的关联。');
    payload.bindingId = selected.target.bindingId;
  }
  // An idempotency key is mandatory for mutation: repeat clicks must not create
  // another render or clip, and agents can safely retry the same request.
  assert(typeof payload.idempotencyKey === 'string' && payload.idempotencyKey.length > 0, 'INVALID_REQUEST', '请提供 idempotencyKey，用于重复点击和断线重试去重。');
  const normalized = normalizeJobRequest(operation, payload);
  workerLease(request);
  await bridge.initialize();
  return bridge.store.withLock('submission', async () => {
  const catalog = await bridge.store.read();
  if (catalog.idempotency[String(payload.idempotencyKey)]) {
    return replayTask(bridge, request, catalog, operation, payload, selectionHash);
  }
  const sourceKeys = (value: Record<string, unknown>, job?: Job) => {
    const legacy = job?.journal?.legacy as { replacements?: { sourceId: string }[] } | undefined;
    const sourceIds = new Set([typeof value.sourceId === 'string' ? value.sourceId : undefined,
      typeof value.bindingId === 'string' ? catalog.bindings[value.bindingId]?.sourceId : undefined,
      ...(legacy?.replacements?.map(replacement => replacement.sourceId) ?? []),
      ...(Array.isArray(value.targets) ? value.targets.map(target => catalog.bindings[(target as { bindingId: string }).bindingId]?.sourceId) : [])].filter((value): value is string => Boolean(value)));
    return new Set([...(typeof value.projectPath === 'string' ? [resolve(value.projectPath)] : []),
      ...[...sourceIds].map(sourceId => catalog.sources[sourceId] ? bridge.store.path(catalog.sources[sourceId]!.locator) : `source:${sourceId}`)]);
  };
  const requestedSources = sourceKeys(normalized);
  const unknown = Object.values(catalog.jobs).find(job => job.phase === 'outcome-unknown'
    && (operation === 'legacy-convert' || [...sourceKeys(job.request, job)].some(key => requestedSources.has(key))));
  assert(!unknown, 'APPLY_OUTCOME_UNKNOWN', '同一源有尚未核对结果的任务。请先恢复或确认原任务，未创建重复任务。', { taskId: unknown?.id });
  let active = Object.values(catalog.jobs).find(job => !terminalPhases.includes(job.phase) && job.operation === operation
    && (operation === 'update' ? job.request.bindingId === payload.bindingId : operation === 'send' ? job.request.projectPath === payload.projectPath : false));
  if (active) {
    const running = await bridge.job(active.id);
    assert(!terminalPhases.includes(running.phase), 'APPLY_OUTCOME_UNKNOWN', '已有任务的执行状态需要核对，请先查询或恢复原任务。', { taskId: running.id });
    assert(digest({ ...running.request, idempotencyKey: undefined }) === digest({ ...normalized, idempotencyKey: undefined }), 'TASK_BUSY', '同一素材已有任务进行中，请等待其完成。');
    await bridge.store.mutate(catalog => { const key = String(payload.idempotencyKey), hash = digest({ operation, request: normalized });
      const previous = catalog.idempotency[key]; assert(!previous || previous.hash === hash, 'IDEMPOTENCY_CONFLICT', '幂等键已用于其他参数。');
      catalog.idempotency[key] = { hash, result: { taskId: running.id, phase: running.phase }, ...(selectionHash ? { selectionHash } : {}) }; });
    if (running.phase === 'queued') await launchWorker(bridge, running.id, request);
    return { ...taskView(running), reused: true };
  }
  const submitted = await bridge.submit(operation, normalized, selectionHash);
  await launchWorker(bridge, String(submitted.taskId), request);
  return taskView(await bridge.job(String(submitted.taskId)));
  });
}

type MigrationBlocker = { code: string; message: string; taskIds?: string[]; locks?: string[] };
async function migrationSnapshot(store: Store) {
  // A missing old catalog must not become an empty import.
  const bytes = await readFile(store.path('catalog.json'));
  const catalog = JSON.parse(bytes.toString('utf8')) as Catalog;
  assert(catalog?.schemaVersion === 1 && Number.isSafeInteger(catalog.revision)
    && ['sources', 'bindings', 'artifacts', 'jobs', 'idempotency'].every(key => {
      const value = (catalog as unknown as Record<string, unknown>)[key];
      return value !== null && typeof value === 'object' && !Array.isArray(value);
    }), 'CATALOG_SCHEMA_UNSUPPORTED', '旧清单版本或结构不受支持，原文件未改变。');
  return { catalog, bytes, fingerprint: digest(catalog) };
}
function migrationTaskBlockers(catalog: Catalog): MigrationBlocker[] {
  const rows = Object.entries(catalog.jobs);
  const unknown = rows.filter(([, job]) => job?.phase === 'outcome-unknown').map(([id]) => id);
  const active = rows.filter(([, job]) => !['completed', 'failed', 'cancelled', 'outcome-unknown'].includes(job?.phase)).map(([id]) => id);
  return [
    ...(unknown.length ? [{ code: 'APPLY_OUTCOME_UNKNOWN', message: '旧工作目录有结果不明的任务，请先在旧版本中核对；迁移不会删除或代为恢复它们。', taskIds: unknown }] : []),
    ...(active.length ? [{ code: 'TASK_BUSY', message: '旧工作目录仍有未结束的任务，请完成或明确取消后重新预览。', taskIds: active }] : []),
  ];
}
function assertMigrationReady(blockers: MigrationBlocker[], old: Store) {
  assert(blockers.length === 0, blockers[0]?.code ?? 'TASK_BUSY', blockers[0]?.message ?? '旧工作目录尚不能迁移。',
    { legacyWorkspace: old.root, blockers });
}
async function proposedWorkspaceRoot(path: string): Promise<string> {
  let existing = resolve(path);
  const suffix: string[] = [];
  for (;;) {
    try { return resolve(await realpath(existing), ...suffix); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = dirname(existing);
      if (parent === existing) throw error;
      suffix.unshift(basename(existing)); existing = parent;
    }
  }
}
function assertSeparateMigrationRoots(oldRoot: string, targetRoot: string) {
  const prefix = (root: string) => root.endsWith(sep) ? root : root + sep;
  assert(targetRoot !== oldRoot && !targetRoot.startsWith(prefix(oldRoot)) && !oldRoot.startsWith(prefix(targetRoot)),
    'INVALID_REQUEST', '迁移目录不能相同或互相包含，原目录必须保持独立。');
}
function migrationTargetEmpty(catalog: Catalog) {
  return ['sources', 'bindings', 'artifacts', 'jobs', 'idempotency', 'receipts'].every(key => {
    const value = (catalog as unknown as Record<string, unknown>)[key];
    return Object.keys(value as object ?? {}).length === 0;
  });
}
async function withLegacyMigrationLocks<T>(old: Store, action: () => Promise<T>): Promise<T> {
  const take = async (name: string) => {
    try {
      // Match the legacy Store protocol without initializing its workspace.
      return await lockfile.lock(old.path(`locks/${name}`), { realpath: false, stale: 15000, update: 3000, retries: 0 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ELOCKED')
        throw new BridgeError('TASK_BUSY', '旧工作目录正在使用，未中断原操作，请稍后重新预览。', 'migration', true, { lock: name });
      throw error;
    }
  };
  const releaseOperations = await take('operations');
  try {
    const releaseCatalog = await take('catalog');
    try { return await action(); } finally { await releaseCatalog(); }
  } finally { await releaseOperations(); }
}
function legacyMcpGate(): LegacyMcpGate {
  const inspect = async (root: string) => {
    const old = new Store(root);
    const locks = await stat(old.path('locks'));
    assert(locks.isDirectory(), 'LEGACY_LOCKS_MISSING', '旧目录缺少协作锁目录，未退役配置。');
    const snapshot = await migrationSnapshot(old);
    assertMigrationReady(migrationTaskBlockers(snapshot.catalog), old);
    return snapshot.fingerprint;
  };
  return {
    inspect,
    withIdle: async (root, expected, action) => {
      const old = new Store(await realpath(root));
      return withLegacyMigrationLocks(old, async () => {
        assert(await inspect(old.root) === expected, 'VERSION_CONFLICT', '旧工作目录已不同于退役预览，原配置已保留。');
        return action();
      });
    },
  };
}
async function migrate(bridge: Bridge, input: Record<string, unknown>) {
  assert(typeof input.legacyWorkspace === 'string', 'INVALID_REQUEST', '需要旧版桥接工作目录 legacyWorkspace。');
  assert(input.registerLegacyEntry === undefined || typeof input.registerLegacyEntry === 'boolean', 'INVALID_REQUEST', 'registerLegacyEntry 必须是布尔值。');
  const old = new Store(await realpath(input.legacyWorkspace));
  const targetRoot = await proposedWorkspaceRoot(bridge.store.root);
  assertSeparateMigrationRoots(old.root, targetRoot);
  const snapshot = await migrationSnapshot(old), catalog = snapshot.catalog;
  const blockers = migrationTaskBlockers(catalog);
  const locksDirectory = await stat(old.path('locks')).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  });
  if (!locksDirectory?.isDirectory()) blockers.push({ code: 'LEGACY_LOCKS_MISSING', message: '旧工作目录缺少协作锁目录，无法安全确认可迁移状态。' });
  else {
    const names = ['operations', 'catalog'];
    const held = await Promise.all(names.map(name => lockfile.check(old.path(`locks/${name}`), { realpath: false, stale: 15000 })));
    const busy = names.filter((_, index) => held[index]);
    if (busy.length) blockers.push({ code: 'TASK_BUSY', message: '旧工作目录正在读取或修改，迁移未开始。', locks: busy });
  }
  const summary = { sources: Object.keys(catalog.sources).length, bindings: Object.keys(catalog.bindings).length,
    artifacts: Object.keys(catalog.artifacts).length, historicalJobs: Object.keys(catalog.jobs).length,
    legacyFingerprint: snapshot.fingerprint, legacyEntry: legacyEntryRegistration(old.root, input.legacyWorkspace), originalPreserved: true, nativeGeneratorMigration: 'not-automatic',
    nextStep: '旧生成器片段保持可播放；数据导入不自动修改时间线结构。' };
  if (input.apply !== true) return { ...summary, applied: false, canApply: blockers.length === 0, blockers };
  assertMigrationReady(blockers, old);
  if (input.expectedLegacyFingerprint !== undefined) assert(input.expectedLegacyFingerprint === snapshot.fingerprint,
    'VERSION_CONFLICT', '旧工作目录已不同于预览，请重新预览。');
  const receiptKey = 'legacy-migration:' + digest({ root: old.root, fingerprint: snapshot.fingerprint }).slice(7);
  const receiptHash = digest({ operation: 'legacy-migration', root: old.root, fingerprint: snapshot.fingerprint });
  const backupLocator = `migration-${receiptKey.slice('legacy-migration:'.length)}.json`;
  return bridge.store.withLock('migration', () => bridge.store.withLock('operations', async () => {
    assertSeparateMigrationRoots(old.root, bridge.store.root);
    assert(bridge.store.root === targetRoot, 'VERSION_CONFLICT', '迁移目标目录在检查后发生了变化。');
    const current = await bridge.store.read(), receipt = current.idempotency[receiptKey];
    if (receipt) {
      assert(receipt.hash === receiptHash, 'IDEMPOTENCY_CONFLICT', '迁移记录与旧目录快照不一致。');
      assert(receipt.result.backupLocator === backupLocator, 'RECOVERY_CONFLICT', '迁移回执中的备份位置不匹配。');
      const backup = bridge.store.path(backupLocator);
      assert(digest(JSON.parse(await readFile(backup, 'utf8'))) === snapshot.fingerprint, 'MIGRATION_BACKUP_CONFLICT', '迁移备份已被修改，未重复导入。');
      let replay = receipt.result;
      if (input.registerLegacyEntry === true) {
        const previous = legacyEntryRegistrationSchema.safeParse(receipt.result.legacyEntry);
        assert(receipt.result.legacyEntry === undefined || previous.success && previous.data.legacyRoot === old.root,
          'RECOVERY_CONFLICT', '已有旧入口登记不匹配，未覆盖。');
        const registration = legacyEntryRegistrationSchema.parse({ ...summary.legacyEntry,
          workspaceKeys: [...new Set([...(previous.success ? previous.data.workspaceKeys : []), ...summary.legacyEntry.workspaceKeys])] });
        if (digest(receipt.result.legacyEntry) !== digest(registration)) {
          const updated = { ...receipt.result, legacyEntry: registration };
          await bridge.store.mutate(next => {
            assert(digest(next.idempotency[receiptKey]) === digest(receipt), 'VERSION_CONFLICT', '补登记期间迁移回执已改变。');
            next.idempotency[receiptKey] = { ...receipt, result: updated };
          });
          replay = updated;
        }
      }
      return { ...replay, backup, reused: true };
    }
    assert(migrationTargetEmpty(current), 'TARGET_OCCUPIED', '迁移只写入空的目标工作目录，已有记录未被覆盖。');
    const targetFingerprint = digest(current), artifacts = structuredClone(catalog.artifacts);
    for (const artifact of Object.values(artifacts)) {
      const source = old.artifactPath(artifact.relativePath);
      assert(await fileDigest(source) === artifact.sha256, 'ARTIFACT_CHANGED', '旧版不可变产物校验失败，原文件未改变。');
      const destination = bridge.store.artifactPath(artifact.relativePath);
      await mkdir(dirname(destination), { recursive: true });
      try { await copyFile(source, destination, 1); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || await fileDigest(destination) !== artifact.sha256) throw error; }
      assert((await stat(destination)).size === artifact.bytes && await fileDigest(destination) === artifact.sha256,
        'ARTIFACT_CHANGED', '迁移副本校验失败。');
    }
    for (const binding of Object.values(catalog.bindings)) if (binding.mediaRelativePath && binding.artifactId) {
      const artifact = artifacts[binding.artifactId];
      assert(artifact && await fileDigest(old.bindingPath(binding, artifact)) === artifact.sha256, 'ARTIFACT_CHANGED', '固定视频校验失败，原目录未改变。');
      await bridge.store.createPlayback(binding.id, artifact);
    }
    return withLegacyMigrationLocks(old, async () => {
      const latest = await migrationSnapshot(old);
      assertMigrationReady(migrationTaskBlockers(latest.catalog), old);
      assert(latest.fingerprint === snapshot.fingerprint, 'VERSION_CONFLICT', '复制期间旧工作目录已变化，未登记旧快照；请重新预览。');
      const backup = bridge.store.path(backupLocator);
      try { await writeFile(backup, snapshot.bytes, { flag: 'wx', mode: 0o600 }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        assert((await readFile(backup)).equals(snapshot.bytes), 'MIGRATION_BACKUP_CONFLICT', '迁移备份已被修改，未覆盖。');
      }
      const result = { ...summary, applied: true, backupLocator, reused: false };
      await bridge.store.mutate(next => {
        assert(digest(next) === targetFingerprint && migrationTargetEmpty(next), 'VERSION_CONFLICT',
          '复制期间目标目录已有新记录，未覆盖；已复制文件保留供检查。');
        next.sources = Object.fromEntries(Object.values(catalog.sources).map(source => [source.id,
          { ...source, locator: bridge.store.locate(old.path(source.locator)) }]));
        next.bindings = structuredClone(catalog.bindings); next.artifacts = artifacts;
        next.jobs = {}; next.idempotency = { [receiptKey]: { hash: receiptHash, result } };
      });
      return { ...result, backup };
    });
  }, 0), 0).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ELOCKED') throw new BridgeError('TASK_BUSY', '迁移目标正在使用，请稍后重试。', 'migration', true);
    throw error;
  });
}

if (process.argv[2] === '--worker') {
  const [, , , workspace, taskId, configRoot] = process.argv;
  let supervisor: Socket | undefined;
  try {
    assert(workspace && taskId && configRoot, 'INVALID_REQUEST', '缺少任务上下文。');
    const fd = Number(process.env.MH_BRIDGE_WORKER_LEASE_FD), readyFd = Number(process.env.MH_BRIDGE_WORKER_READY_FD);
    const installationFd = workerLease({ workerMode: 'supervised', configRoot });
    assert(Number.isSafeInteger(fd) && fd >= 3 && fstatSync(fd).isSocket()
      && Number.isSafeInteger(readyFd) && readyFd >= 3 && readyFd !== fd && readyFd !== installationFd,
    'WORKER_LEASE_REQUIRED', '后台任务必须由主 CLI 的独立监督进程启动。');
    // Rust created this Node process as the leader of its own process group.
    // Keep the socket referenced through completion. If the supervisor dies,
    // this still-live leader can clean only its own group without a stale PID.
    supervisor = new Socket({ fd, readable: true, writable: true });
    const supervisorLost = () => { process.kill(-process.pid, 'SIGKILL'); };
    supervisor.once('end', supervisorLost); supervisor.once('error', supervisorLost); supervisor.resume();
    await new Bridge(workspace).runJob(taskId, () => {
      writeSync(readyFd, '{"ready":true}\n');
      closeSync(readyFd);
    });
  }
  catch (error) { process.stderr.write(JSON.stringify(errorResult(error)) + '\n'); process.exitCode = 1; }
  finally {
    // The supervisor consumes this byte, kills the owned group, and only then
    // releases its installation lease. Do not drop the worker's final lease here.
    supervisor?.write(Buffer.from([0]));
  }
} else if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    let text = ''; for await (const chunk of process.stdin) { text += String(chunk); assert(Buffer.byteLength(text) <= 1024 * 1024, 'INVALID_REQUEST', '请求超过 1 MiB。'); }
    const result = await execute(JSON.parse(text)); process.stdout.write(JSON.stringify({ ok: true, result }) + '\n');
  } catch (error) { process.stdout.write(JSON.stringify({ ok: false, error: errorResult(error) }) + '\n'); process.exitCode = 1; }
}
