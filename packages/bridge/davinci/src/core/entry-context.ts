import { bridgeLocale, bridgeText, bridgeMessage } from '../i18n.js';
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';
import { assert } from './errors.js';
import { digest, fileDigest } from './hash.js';
import { OfxEntry, ofxSourceSchema } from './ofx-entry.js';
import { scopeSchema, sameOutputSpec, terminalPhases } from './model.js';
import type { Binding, Catalog, Job, Observation, ResolveMedia, Scope, Timeline } from './model.js';
import type { Store } from './store.js';

export const entrySelectionSchema = z.strictObject({
  scope: scopeSchema, timelineId: z.string().min(1).optional(), itemId: z.string().min(1).optional(), path: ofxSourceSchema.shape.path.optional(), mediaPoolItemId: z.string().min(1),
  bindingId: z.string().min(1).optional(), sourceId: z.string().min(1).optional(), artifactId: z.string().min(1).optional(),
});
export const entryInspectSchema = z.union([
  z.strictObject({ selection: entrySelectionSchema, includeInstances: z.literal(true).optional() }),
  z.strictObject({ currentSelection: z.literal(true) }),
  z.strictObject({ ofxSource: ofxSourceSchema }),
]);
const currentSelectionSchema = z.object({
  scope: scopeSchema.nullable(), timelineId: z.string().min(1).nullable(), selectedCount: z.number().int().nonnegative(),
  fingerprint: z.string().min(1), item: z.object({ id: z.string().min(1), mediaPoolItemId: z.string().min(1).nullable(),
    name: z.string(), bridgeMetadata: z.string().nullable(), path: z.string().min(1).optional() }).nullable(),
});
export const entryPrepareSchema = z.strictObject({
  selection: entrySelectionSchema, operation: z.enum(['restore', 'duplicate', 'relink', 'repair-association']),
  artifactId: z.string().min(1).optional(), projectPath: z.string().min(1).optional(),
});
type Selection = z.infer<typeof entrySelectionSchema>;
type NativeTarget = {
  scope: Scope; timelineId?: string; itemId?: string; mediaPoolItemId: string; name: string;
  metadata: Record<string, string>; path: string; projectName?: string; timelineName?: string;
};
type Host = {
  call<T>(operation: string, params: Record<string, unknown>): Promise<T>;
  media(scope: Scope, mediaPoolItemId: string): Promise<ResolveMedia>;
  mediaUsages(scope: Scope, mediaPoolItemId: string): Promise<ResolveMedia>;
  timeline(scope: Scope, timelineId: string): Promise<Timeline>;
};
type Mh = { projectPath(path: string): Promise<string>; inspect(path: string): Promise<Observation> };
type Action = { enabled: boolean; reason?: string };
type History = { artifactId: string; label: string; appliedAt: string; current: false; available: boolean };
const action = (enabled: boolean, reason: string): Action => enabled ? { enabled } : { enabled, reason };
/** Historical versions are confirmed applications of this binding. A render
 * that was never applied, or an application to another binding, is not history. */
export function appliedHistory(catalog: Catalog, binding: Binding) {
  const found = new Map<string, string>();
  for (const job of Object.values(catalog.jobs)) {
    for (const result of job.results) {
      // A multi-target job can fail after a different target was fully read
      // back. Its confirmed per-binding result remains a real application.
      if (result.applied !== true || result.associationOnly === true) continue;
      const applications = [result, ...(Array.isArray(result.bindings) ? result.bindings as Record<string, unknown>[] : [])];
      for (const applied of applications) {
        if (applied.bindingId !== binding.id || typeof applied.artifactId !== 'string') continue;
        const artifact = catalog.artifacts[applied.artifactId];
        if (!artifact || artifact.sourceId !== binding.sourceId) continue;
        const at = job.updatedAt || job.createdAt;
        if (!found.has(artifact.id) || found.get(artifact.id)! < at) found.set(artifact.id, at);
      }
    }
  }
  return [...found].sort((a, b) => b[1].localeCompare(a[1])).map(([artifactId, appliedAt]) => ({ artifactId, appliedAt }));
}

function taskBindingIds(job: Job): string[] {
  const targets = Array.isArray(job.request.targets) ? job.request.targets as { bindingId?: unknown }[] : [];
  const replacements = (job.journal?.legacy as { replacements?: { oldBindingId?: unknown }[] } | undefined)?.replacements ?? [];
  return [...new Set([job.request.bindingId, ...targets.map(target => target?.bindingId), ...replacements.map(item => item?.oldBindingId)]
    .filter((value): value is string => typeof value === 'string' && value.length > 0))];
}
function activeTaskScope(job: Job, binding: Binding, selection: Selection) {
  const bindingIds = taskBindingIds(job);
  const targets = Array.isArray(job.request.targets) ? job.request.targets as { bindingId?: unknown }[] : undefined;
  const multiple = bindingIds.length > 1 || (targets?.length ?? 0) > 1;
  const direct = ['update', 'apply', 'restore'].includes(job.operation) && job.request.bindingId === binding.id;
  const singleBatch = ['sync', 'prepare'].includes(job.operation) && targets?.length === 1 && targets[0]?.bindingId === binding.id;
  const instance = job.operation === 'duplicate' && job.request.bindingId === binding.id
    && job.request.timelineId === selection.timelineId && job.request.itemId === selection.itemId;
  const canControl = !multiple && Boolean(direct || singleBatch || instance);
  const kind = canControl ? 'selected-binding' : multiple ? 'multiple-targets' : 'other-targets';
  const message = canControl ? (instance ? bridgeText('仅影响选定的一个时间线实例。') : bridgeText('此任务影响所选素材在当前达芬奇工程中的全部引用。'))
    : multiple ? bridgeMessage('此任务涉及 {0} 个素材；请从原任务入口管理完整范围。', [Math.max(bindingIds.length, targets?.length ?? 0)])
    : bridgeText('同一源工程的其他任务正在处理；这里仅查看状态，请从原任务入口管理。');
  return { kind, canControl, bindingIds, message };
}

function activeTask(catalog: Catalog, binding: Binding, sourcePath?: string): Job | undefined {
  return Object.values(catalog.jobs).filter(job => {
    if (terminalPhases.includes(job.phase) && job.phase !== 'outcome-unknown') return false;
    const targets = Array.isArray(job.request.targets) ? job.request.targets as { bindingId?: string }[] : [];
    const replacements = (job.journal?.legacy as { replacements?: { sourceId: string; oldBindingId: string }[] } | undefined)?.replacements ?? [];
    return job.request.bindingId === binding.id || job.request.sourceId === binding.sourceId
      || (typeof job.request.bindingId === 'string' && catalog.bindings[job.request.bindingId]?.sourceId === binding.sourceId)
      || (typeof job.request.projectPath === 'string' && resolve(job.request.projectPath) === sourcePath)
      || targets.some(target => target.bindingId === binding.id
        || (typeof target.bindingId === 'string' && catalog.bindings[target.bindingId]?.sourceId === binding.sourceId))
      || replacements.some(item => item.oldBindingId === binding.id || item.sourceId === binding.sourceId);
  }).sort((a, b) => Number(b.phase === 'outcome-unknown') - Number(a.phase === 'outcome-unknown') || b.createdAt.localeCompare(a.createdAt))[0];
}

export class EntryContext {
  constructor(readonly store: Store, readonly host: Host, readonly mh: Mh) {}

  private async currentSelection(checking = false) {
    const changed = bridgeText('读取期间所选片段已改变，请重新打开片段管理。');
    let raw: unknown;
    try { raw = await this.host.call('selection', { plainMediaOnly: true }); }
    catch (error) {
      if (checking && ['CAPABILITY_UNAVAILABLE', 'UNSUPPORTED_TIMELINE_ITEM', 'SELECTION_UNAVAILABLE']
        .includes((error as { code?: string })?.code ?? '')) assert(false, 'VERSION_CONFLICT', changed);
      throw error;
    }
    const response = currentSelectionSchema.safeParse(raw);
    assert(response.success, checking ? 'VERSION_CONFLICT' : 'CAPABILITY_UNAVAILABLE',
      checking ? changed : bridgeText('无法完整核对当前选择，请从达芬奇菜单重新打开管理。'));
    const snapshot = response.data;
    assert(snapshot.scope && snapshot.timelineId, checking ? 'VERSION_CONFLICT' : 'SELECTION_UNAVAILABLE',
      checking ? changed : bridgeText('请先打开达芬奇工程与时间线。'));
    assert(snapshot.selectedCount === 1 && snapshot.item, checking ? 'VERSION_CONFLICT' : 'SELECTION_UNAVAILABLE',
      checking ? changed : snapshot.selectedCount === 0 ? bridgeText('请选择一个普通视频片段。') : bridgeText('请只选择一个普通视频片段。'));
    assert(snapshot.item.mediaPoolItemId, checking ? 'VERSION_CONFLICT' : 'UNSUPPORTED_TIMELINE_ITEM',
      checking ? changed : bridgeText('所选片段不是可直接管理的普通视频素材。'));
    const selection: Selection = { scope: snapshot.scope, timelineId: snapshot.timelineId,
      itemId: snapshot.item.id, mediaPoolItemId: snapshot.item.mediaPoolItemId };
    return { snapshot, selection };
  }

  private async target(selection: Selection, resolved?: NativeTarget) {
    assert(Boolean(selection.timelineId) === Boolean(selection.itemId) && (selection.timelineId || selection.path), 'INVALID_REQUEST', bridgeText('需要完整的时间线实例或侧栏源路径。'));
    const native = resolved ?? await this.host.call<NativeTarget>('entry_target', { selection });
    assert(digest(native.scope) === digest(selection.scope) && native.timelineId === selection.timelineId
      && native.itemId === selection.itemId && native.mediaPoolItemId === selection.mediaPoolItemId
      && native.metadata && typeof native.metadata === 'object' && !Array.isArray(native.metadata),
    'VERSION_CONFLICT', bridgeText('所选片段的原生身份已改变，请重新打开片段管理。'));
    const catalog = await this.store.read();
    const matches = Object.values(catalog.bindings).filter(binding => digest(binding.resolve) === digest({ ...selection.scope, mediaPoolItemId: selection.mediaPoolItemId }));
    assert(matches.length <= 1, 'BINDING_CONFLICT', bridgeText('同一媒体身份存在多条登记，未按名称或列表顺序猜测。'));
    const binding = matches[0];
    let link: Record<string, unknown> | undefined;
    const encoded = native.metadata?.['motionharness.bridge'];
    if (encoded) {
      try { const parsed = JSON.parse(encoded); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) link = parsed; } catch { /* A malformed value is a conflict, not an absent association. */ }
    }
    const conflict = Boolean(encoded && (!binding || !link || link.schemaVersion !== 1 || link.bindingId !== binding.id
      || link.sourceId !== binding.sourceId || link.artifactId !== binding.artifactId));
    if (binding) {
      assert((!selection.bindingId || selection.bindingId === binding.id) && (!selection.sourceId || selection.sourceId === binding.sourceId)
        && (!selection.artifactId || selection.artifactId === binding.artifactId), 'VERSION_CONFLICT', bridgeText('打开管理窗口后关联身份发生变化，未改用其他目标。'));
    } else assert(!selection.bindingId && !selection.sourceId && !selection.artifactId, 'VERSION_CONFLICT', bridgeText('原关联登记已经不可用。'));
    const verified: Selection = binding ? { ...selection, bindingId: binding.id, sourceId: binding.sourceId,
      ...(binding.artifactId ? { artifactId: binding.artifactId } : {}) } : selection;
    return { native, catalog, binding, selection: verified, conflict, missingAssociation: Boolean(binding && !encoded) };
  }

  async inspect(input: unknown) {
    const request = entryInspectSchema.parse(input);
    // This only discovers a target for the management view. No edit or update
    // is implied; later actions use the returned immutable selection snapshot.
    const captured = 'currentSelection' in request ? await this.currentSelection() : undefined;
    let selection: Selection;
    let resolved: NativeTarget | undefined;
    if ('ofxSource' in request) {
      const entry = await new OfxEntry(this.store, this.host).resolve(request.ofxSource, true);
      const binding = (await this.store.read()).bindings[entry.bindingId];
      assert(binding && binding.revision === entry.expectedRevision, 'VERSION_CONFLICT', bridgeText('打开更多操作时关联已改变。'));
      resolved = { ...entry.target, name: String(entry.target.clipProperties?.['Clip Name'] ?? '') };
      selection = { scope: { databaseId: binding.resolve.databaseId, projectId: binding.resolve.projectId },
        mediaPoolItemId: binding.resolve.mediaPoolItemId, bindingId: binding.id, sourceId: binding.sourceId,
        artifactId: binding.artifactId, path: request.ofxSource.path };
    } else selection = 'selection' in request ? request.selection : captured!.selection;
    const target = await this.target(selection, resolved), { binding, catalog, conflict, missingAssociation } = target;
    const source = binding ? catalog.sources[binding.sourceId] : undefined;
    const artifact = binding?.artifactId ? catalog.artifacts[binding.artifactId] : undefined;
    const sourcePresent = source ? await stat(this.store.path(source.locator)).then(info => info.isDirectory(), () => false) : false;
    const currentAvailable = artifact ? await stat(this.store.artifactPath(artifact.relativePath)).then(info => info.isFile() && info.size === artifact.bytes, () => false) : false;
    const history: History[] = [];
    if (binding && artifact) {
      for (const version of appliedHistory(catalog, binding)) {
        const previous = catalog.artifacts[version.artifactId]!;
        if (previous.id === artifact.id || !sameOutputSpec(previous.spec, artifact.spec)) continue;
        const available = await stat(this.store.artifactPath(previous.relativePath)).then(info => info.isFile() && info.size === previous.bytes, () => false);
        const spec = previous.spec;
        const codec = spec.codec === 'prores-4444-xq' ? 'ProRes 4444 XQ' : spec.format === 'mov' ? 'ProRes 4444' : 'MP4';
        const at = new Date(version.appliedAt).toLocaleString(bridgeLocale(), { hour12: false });
        history.push({ ...version, label: `${at} · ${codec} · ${spec.width}×${spec.height}`, current: false, available });
      }
    }
    const instances: { timelineId: string; itemId: string; label: string; mediaPoolItemId: string | null }[] = [];
    const instancesLoaded = 'includeInstances' in request && request.includeInstances === true;
    if (instancesLoaded && !conflict && !missingAssociation) {
      const media = await this.host.mediaUsages(selection.scope, selection.mediaPoolItemId);
      const discovery = await this.host.call<{ scope: Scope; timelines: { id: string; name: string }[] }>('discover', {});
      assert(digest(discovery.scope) === digest(selection.scope), 'VERSION_CONFLICT', bridgeText('打开更多操作期间工程已改变。'));
      if (media.usageScanComplete) for (const use of media.uses) instances.push({ timelineId: use.timelineId, itemId: use.id,
        label: bridgeMessage('{0} · 视频轨 {1} · 起始帧 {2}', [discovery.timelines.find(timeline => timeline.id === use.timelineId)?.name ?? bridgeText('时间线'), use.track, use.startFrame]), mediaPoolItemId: use.mediaPoolItemId });
    }
    const task = binding ? activeTask(catalog, binding, source ? this.store.path(source.locator) : undefined) : undefined;
    const taskScope = task && binding ? activeTaskScope(task, binding, target.selection) : null;
    const ready = Boolean(binding && source && !conflict && !missingAssociation), busy = Boolean(task);
    const blocked = conflict ? bridgeText('此素材携带不同的关联身份，不能覆盖。') : missingAssociation ? bridgeText('请先修复此素材的关联。')
      : !binding || !source ? bridgeText('此素材没有可核对的本机关联。') : task?.phase === 'outcome-unknown' ? bridgeText('请先核实已有任务的结果。') : busy ? bridgeText('请等待当前任务结束。') : '';
    const status = conflict ? 'association-conflict' : !binding || !source ? 'unlinked' : task?.phase === 'outcome-unknown' ? 'outcome-unknown'
      : busy ? 'busy' : missingAssociation ? 'association-missing' : !sourcePresent ? 'source-missing' : 'linked';
    const message = blocked || (!sourcePresent ? bridgeText('找不到源工程。现有视频仍保留，可选择“重新定位源工程”。')
      : selection.path ? bridgeText('管理此素材的历史版本与工程关联。') : bridgeText('片段已关联 MotionHarness。可以编辑源工程或更新画面。'));
    const location = [target.native.projectName, target.native.timelineName]
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0).join(' / ');
    const scopeMessage = taskScope?.message ?? bridgeText('更新或恢复版本会影响此素材在当前达芬奇工程中的全部引用。');
    const context = { selection: target.selection, title: source?.name ?? target.native.name ?? 'MotionHarness', status, message,
      sourceDirectory: source && !conflict ? this.store.path(source.locator) : undefined,
      scopeLabel: location ? `${location} · ${scopeMessage}` : scopeMessage, history, instances, instancesLoaded,
      actions: {
        edit: action(ready && sourcePresent, blocked || bridgeText('找不到源工程，请先重新定位。')),
        update: action(ready && sourcePresent && Boolean(artifact) && !busy, blocked || (!sourcePresent ? bridgeText('找不到源工程，请先重新定位。') : bridgeText('此关联尚无可更新的视频规格。'))),
        restore: action(ready && history.some(item => item.available) && !busy, blocked || bridgeText('没有可恢复的已应用版本，或历史视频文件不可用。')),
        duplicate: action(ready && sourcePresent && currentAvailable && !busy && Boolean(selection.itemId || selection.path && (!instancesLoaded || instances.length)), blocked || bridgeText('独立副本需要可用的源工程与当前视频。')),
        relink: action(Boolean(binding && source?.observation?.contentVersion && !conflict && !busy), blocked || bridgeText('缺少原工程的内容指纹，不能按目录名重新关联。')),
        repairAssociation: action(Boolean(binding && missingAssociation && artifact && currentAvailable && !conflict && !busy), blocked || bridgeText('当前关联无需修复，或已记录的视频不可用。')),
      }, activeTask: task ? { ...task, taskId: task.id } : null, activeTaskScope: taskScope };
    if (captured) {
      const current = await this.currentSelection(true);
      assert(current.snapshot.fingerprint === captured.snapshot.fingerprint
        && digest(current.selection) === digest(captured.selection)
        && digest(current.snapshot) === digest(captured.snapshot),
      'VERSION_CONFLICT', bridgeText('读取期间所选片段已改变，请重新打开片段管理。'));
    }
    return context;
  }

  async prepare(input: unknown) {
    const request = entryPrepareSchema.parse(input), context = await this.inspect({ selection: request.selection });
    const key = request.operation === 'repair-association' ? 'repairAssociation' : request.operation;
    assert(context.actions[key].enabled, 'ENTRY_ACTION_UNAVAILABLE', context.actions[key].reason ?? bridgeText('当前片段不能执行此操作。'));
    const catalog = await this.store.read(), binding = catalog.bindings[context.selection.bindingId!];
    const source = binding ? catalog.sources[binding.sourceId] : undefined;
    const selection = context.selection, idempotencyKey = randomUUID();
    assert(binding && source && binding.sourceId === selection.sourceId && binding.artifactId === selection.artifactId
      && digest(binding.resolve) === digest({ ...selection.scope, mediaPoolItemId: selection.mediaPoolItemId }),
      'VERSION_CONFLICT', bridgeText('准备操作时关联版本发生变化，请重新打开片段管理。'));
    // Source relocation changes only the catalog locator. Its fixed native
    // identity is already checked above and checked again on submission; media
    // edit fingerprints are needed only by operations that change native media.
    if (request.operation === 'relink') {
      assert(request.projectPath && isAbsolute(request.projectPath) && source.observation?.contentVersion, 'INVALID_REQUEST', bridgeText('请选择源工程目录。'));
      const projectPath = await this.mh.projectPath(resolve(request.projectPath)), observation = await this.mh.inspect(projectPath);
      assert(observation.contentVersion === source.observation.contentVersion, 'VERSION_CONFLICT', bridgeText('所选目录的内容与原工程指纹不同，未按同名目录重新关联。'));
      return { title: bridgeText('使用这个源工程位置？'), message: bridgeText('工程内容指纹已匹配。只修复源目录位置，当前达芬奇视频保持原样。'),
        scopeLabel: bridgeText('同一源工程的所有关联使用新目录。'), command: 'relink', request: { sourceId: source.id, projectPath,
          expectedRevision: source.revision, expectedContentVersion: source.observation.contentVersion, idempotencyKey, selection } };
    }
    if (request.operation === 'duplicate') assert(selection.timelineId && selection.itemId, 'INVALID_REQUEST', bridgeText('请选择要创建独立副本的具体时间线片段。'));
    const media = request.operation === 'duplicate'
      ? await this.host.mediaUsages(selection.scope, selection.mediaPoolItemId)
      : await this.host.media(selection.scope, selection.mediaPoolItemId);
    assert(digest(media.scope) === digest(selection.scope) && media.mediaPoolItemId === selection.mediaPoolItemId,
      'VERSION_CONFLICT', bridgeText('素材作用域已改变。'));
    const target = selection.itemId ? media.uses.filter(item => item.timelineId === selection.timelineId && item.id === selection.itemId) : [];
    const scopeLabel = bridgeText('更新或恢复版本会影响此素材在当前达芬奇工程中的全部引用。');
    const timeline = request.operation === 'duplicate' && selection.timelineId ? await this.host.timeline(selection.scope, selection.timelineId) : undefined;
    if (timeline) assert(timeline.items.some(item => item.id === selection.itemId && item.mediaPoolItemId === selection.mediaPoolItemId), 'VERSION_CONFLICT', bridgeText('所选实例不再属于当前媒体。'));
    const guard = { expectedMediaFingerprint: media.fingerprint, ...(timeline ? { expectedTimelineFingerprint: timeline.fingerprint } : {}) };
    const fixedSelection = { ...selection, ...guard };
    if (request.operation === 'restore') {
      assert(request.artifactId && context.history.some(version => version.artifactId === request.artifactId && version.available),
        'INVALID_REQUEST', bridgeText('请选择此关联以前确实应用过、且规格相同的版本。'));
      const artifact = catalog.artifacts[request.artifactId]!;
      assert(await fileDigest(this.store.artifactPath(artifact.relativePath)) === artifact.sha256, 'ARTIFACT_CHANGED', bridgeText('历史视频与已记录内容不同。'));
      const version = context.history.find(value => value.artifactId === artifact.id)!;
      return { title: bridgeText('恢复这个已应用版本？'), message: bridgeMessage('{0}。{1}源工程保持当前内容。', [version.label, scopeLabel]), scopeLabel,
        command: 'restore', request: { bindingId: binding.id, artifactId: artifact.id, expectedRevision: binding.revision,
          expectedMediaFingerprint: media.fingerprint, idempotencyKey, selection: fixedSelection } };
    }
    if (request.operation === 'duplicate') {
      assert(media.usageScanComplete && target.length === 1 && target[0]!.mediaPoolItemId === selection.mediaPoolItemId,
        'UNSUPPORTED_TIMELINE_ITEM', bridgeText('不能完整核对该素材的使用范围，未准备修改。'));
      assert(timeline && selection.timelineId && selection.itemId, 'INVALID_REQUEST', bridgeText('请选择要创建独立副本的具体时间线片段。'));
      assert(request.projectPath && isAbsolute(request.projectPath), 'INVALID_REQUEST', bridgeText('请选择独立工程的新保存位置。'));
      assert(!(await stat(request.projectPath).then(() => true, () => false)), 'TARGET_OCCUPIED', bridgeText('新位置已经存在，未覆盖现有工程。'));
      const observation = await this.mh.inspect(this.store.path(source.locator));
      assert(observation.coverage === 'public-package-v1', 'CAPABILITY_UNAVAILABLE', bridgeText('独立副本需要可完整校验的公开工程包。'));
      const artifact = binding.artifactId ? catalog.artifacts[binding.artifactId] : undefined;
      assert(artifact && artifact.spec.fps.num === 30 * artifact.spec.fps.den && timeline.fps.num === 30 * timeline.fps.den,
        'CAPABILITY_UNAVAILABLE', bridgeText('单实例独立副本当前仅支持已验证的素材和时间线均为 30 fps 的情况。'));
      assert(media.uses.every(item => !item.unsupported.length) && !target[0]!.intrinsicEntry && target[0]!.kind === 'video',
        'UNSUPPORTED_TIMELINE_ITEM', bridgeText('所选实例的处理不能完整保留，未退回只复制源工程。'));
      return { title: bridgeText('仅为这个片段创建独立副本？'), message: bridgeMessage('复制可编辑工程，并只改变所选“{0}”片段的素材关联。其他引用继续使用原工程。', [context.title]),
        scopeLabel: bridgeText('仅影响选定的一个时间线实例。'), command: 'duplicate',
        request: { bindingId: binding.id, sourceId: source.id, projectPath: resolve(request.projectPath), expectedContentVersion: observation.contentVersion,
          expectedRevision: binding.revision, timelineId: selection.timelineId, itemId: selection.itemId, ...guard, idempotencyKey, selection: fixedSelection } };
    }
    const artifact = binding.artifactId ? catalog.artifacts[binding.artifactId] : undefined;
    assert(!media.metadata['motionharness.bridge'], 'BINDING_CONFLICT', bridgeText('此素材已有其他关联身份，不能覆盖。'));
    assert(artifact && resolve(media.path) === this.store.bindingPath(binding, artifact)
      && await fileDigest(media.path).catch(() => null) === artifact.sha256, 'RECOVERY_CONFLICT', bridgeText('媒体身份、路径或内容不符合原登记，不能自动修复。'));
    return { title: bridgeText('修复所选素材的关联？'), message: bridgeMessage('已按原生媒体身份和视频内容匹配“{0}”。只补回关联元数据，不重新生成视频。', [context.title]), scopeLabel,
      command: 'restore', request: { associationOnly: true, bindingId: binding.id, expectedRevision: binding.revision,
        expectedMediaFingerprint: media.fingerprint, idempotencyKey, selection: fixedSelection } };
  }
}
