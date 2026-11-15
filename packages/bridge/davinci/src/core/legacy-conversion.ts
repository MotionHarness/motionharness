import { constants } from 'node:fs';
import { copyFile, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { assert, BridgeError } from './errors.js';
import { digest, fileDigest } from './hash.js';
import { idempotencySchema, scopeSchema } from './model.js';
import type { Artifact, Binding, ResolveMedia, Scope } from './model.js';
import type { Store } from './store.js';

export const legacyPreviewSchema = z.strictObject({
  scope: scopeSchema, timelineId: z.string().min(1),
  itemIds: z.array(z.string().min(1)).min(1).max(100).refine(ids => new Set(ids).size === ids.length).optional(),
});
export const legacyConvertSchema = z.strictObject({
  previewId: z.string().regex(/^legacy-preview-[0-9a-f-]{36}$/),
  expectedPreviewFingerprint: z.string().min(1),
  name: z.string().trim().min(1).max(160).optional(), idempotencyKey: idempotencySchema,
});

type Host = { call<T>(operation: string, params: Record<string, unknown>): Promise<T> };
type Reason = { code: string; message: string };
type CopyItem = { itemId: string; name: string; trackType: string; track: number };
type CopySafety = { supported: boolean; fusionItems: CopyItem[]; blockers: (CopyItem & Reason & { fades?: Record<string, number> })[] };
type Candidate = {
  itemId: string; name: string; track: number; startFrame: number; endFrame: number;
  sourceIn?: number; sourceOut?: number; status: 'convert' | 'keep'; reasons: Reason[];
  identity?: Scope & { workspaceKey: string; sourceId: string; bindingId: string; mediaPoolItemId: string };
  media?: { mediaPoolItemId: string; path: string; fingerprint: string };
};
type NativePreview = {
  scope: Scope; timelineId: string; name: string; fingerprint: string;
  candidates: Candidate[]; copySafety: CopySafety; limits: string[]; originalPreserved: true;
};
type BindingProof = { binding: Binding; artifact: Artifact; nativePath: string };
type Preview = {
  schemaVersion: 1; previewId: string; fingerprint: string; createdAt: string;
  request: z.infer<typeof legacyPreviewSchema>; native: NativePreview;
  bindings: Record<string, BindingProof>; summary: { convert: number; keep: number };
};
type Replacement = {
  oldBindingId: string; oldMediaPoolItemId: string; sourceId: string;
  bindingId: string; artifactId: string; artifact: Artifact; filePath: string;
  sha256: string; metadata: Record<string, string>; outputSpec: Artifact['spec'];
};
type NativeResult = {
  originalTimelineId: string; timelineId: string; originalPreserved: boolean;
  structuralVerified: boolean; pictureValidation: string;
  mappings: { oldItemId: string; copiedItemId: string; newItemId: string; oldBindingId: string; bindingId: string; mediaPoolItemId: string }[];
  kept: { oldItemId: string; copiedItemId: string; reasons: Reason[] }[];
  media: ResolveMedia[]; [key: string]: unknown;
};
type Journal = {
  schemaVersion: 1; requestHash: string; previewId: string; nativeJournal: string; nativeToken: string;
  replacements: Replacement[]; nativeStarted?: boolean; nativeResult?: NativeResult; result?: Record<string, unknown>;
};

async function atomicJson(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const pending = `${path}.${randomUUID()}.pending`;
  try {
    const file = await open(pending, 'wx', 0o600);
    try { await file.writeFile(JSON.stringify(value)); await file.sync(); } finally { await file.close(); }
    await rename(pending, path);
    const directory = await open(dirname(path), 'r');
    try { await directory.sync(); } finally { await directory.close(); }
  } finally { await rm(pending, { force: true }); }
}

/** Conversion is a separate, explicitly requested job. It never renders, rewrites
 * an existing binding, or applies edits to the original native timeline. */
export class LegacyConversion {
  constructor(readonly store: Store, readonly host: Host) {}

  async recover(input: unknown, context: { taskId: string; action: 'check' | 'resume' | 'keep-original' }) {
    const request = legacyConvertSchema.parse(input);
    const job = (await this.store.read()).jobs[context.taskId];
    assert(job, 'TASK_MISSING', '转换任务不存在。');
    const journal = job.journal?.legacy as Journal | undefined;
    if (journal?.result) return { completed: true, canResume: false, result: journal.result };
    if (!journal?.nativeStarted) return context.action === 'keep-original'
      ? { completed: false, canResume: false, keptOriginal: true, result: { status: 'partial-copy-retained', originalPreserved: true, nativeStarted: false, timelineId: null, imports: [], mappings: [] } }
      : { completed: false, canResume: true };
    assert(journal.requestHash === digest(request), 'RECOVERY_CONFLICT', '恢复请求与转换任务不同。');
    const preview = JSON.parse(await readFile(this.store.path(`.scratch/${request.previewId}.json`), 'utf8')) as Preview;
    const { fingerprint, ...body } = preview;
    assert(preview.schemaVersion === 1 && preview.previewId === request.previewId && digest(body) === fingerprint
      && fingerprint === request.expectedPreviewFingerprint, 'RECOVERY_CONFLICT', '恢复预览已损坏或改变，未扩大原任务范围。');
    const native = await this.host.call<{ completed: boolean; canResume: boolean; originalPreserved?: boolean; timelineId?: string; imports?: unknown[]; mappings?: unknown[]; result?: NativeResult }>('legacy_check', {
      ...preview.request, expectedFingerprint: preview.native.fingerprint,
      nativeJournal: this.store.path(journal.nativeJournal), nativeToken: journal.nativeToken,
    });
    if (context.action === 'keep-original') {
      assert(native.originalPreserved, 'RECOVERY_CONFLICT', '原时间线与迁移前记录不一致，未结束结果不明的任务。');
      return { completed: false, canResume: false, keptOriginal: true, native,
        result: { status: 'partial-copy-retained', originalTimelineId: preview.request.timelineId, originalPreserved: true,
          timelineId: native.timelineId ?? null, imports: native.imports ?? [], mappings: native.mappings ?? [],
          message: '已取消剩余转换；原时间线继续使用。隔离副本和已导入媒体保留供核对，未执行回滚或删除。' } };
    }
    if (context.action === 'resume' && native.canResume) {
      const result = await this.convert(request, { taskId: context.taskId });
      return { completed: true, canResume: false, result, native };
    }
    return { completed: false, canResume: native.canResume, native };
  }

  async preview(input: unknown) {
    const request = legacyPreviewSchema.parse(input);
    await this.store.initialize();
    const native = await this.host.call<NativePreview>('legacy_preview', request);
    assert(native.scope && digest(native.scope) === digest(request.scope) && native.timelineId === request.timelineId
      && typeof native.fingerprint === 'string' && Array.isArray(native.candidates)
      && native.copySafety && Array.isArray(native.copySafety.fusionItems) && Array.isArray(native.copySafety.blockers),
    'INVALID_RESPONSE', '旧生成器预览的工程身份、结构或整条时间线复制检查不完整。');
    const catalog = await this.store.read(), bindings: Record<string, BindingProof> = {};
    for (const candidate of native.candidates) {
      if (candidate.status !== 'convert') continue;
      const identity = candidate.identity, media = candidate.media;
      const binding = identity ? catalog.bindings[identity.bindingId] : undefined;
      const artifact = binding?.artifactId ? catalog.artifacts[binding.artifactId] : undefined;
      const keep = (code: string, message: string) => {
        candidate.status = 'keep'; candidate.reasons.push({ code, message });
      };
      if (!identity || !media || !binding || !artifact || !catalog.sources[binding.sourceId]) {
        keep('legacy-catalog-missing', '旧关联或产物尚未导入当前桥接目录；保留旧片段，请先迁移旧记录。'); continue;
      }
      if (binding.sourceId !== identity.sourceId || digest(binding.resolve) !== digest({ ...request.scope, mediaPoolItemId: identity.mediaPoolItemId })
        || media.mediaPoolItemId !== identity.mediaPoolItemId || artifact.sourceId !== binding.sourceId) {
        keep('legacy-identity-conflict', '旧片段、当前关联与媒体身份不一致，未按名称猜测。'); continue;
      }
      try {
        const [storedHash, nativeHash, info] = await Promise.all([
          fileDigest(this.store.artifactPath(artifact.relativePath)), fileDigest(media.path), stat(media.path),
        ]);
        if (storedHash !== artifact.sha256 || nativeHash !== artifact.sha256 || info.size !== artifact.bytes) {
          keep('legacy-artifact-changed', '旧生成器实际使用的视频与已记录不可变产物不同；保留旧结构。'); continue;
        }
      } catch {
        keep('legacy-artifact-unavailable', '旧视频或已记录产物离线，无法证明复制内容一致；保留旧结构。'); continue;
      }
      bindings[binding.id] = { binding, artifact, nativePath: media.path };
    }
    // Catalog/bytes checks can demote an eligible generator. It would then be
    // retained by DuplicateTimeline, whose persistence we cannot guarantee.
    const convertedIds = new Set(native.candidates.filter(item => item.status === 'convert').map(item => item.itemId));
    const blockers = native.copySafety.blockers.filter(item => item.code !== 'legacy-unconverted-fusion');
    for (const item of native.copySafety.fusionItems) {
      if (!convertedIds.has(item.itemId)) blockers.push({ ...item, code: 'legacy-unconverted-fusion',
        message: '此 Fusion 片段不会在本次转换；尚不能保证副本保存重开后保留其时间映射，原时间线保持，不创建副本。' });
    }
    native.copySafety = { ...native.copySafety, supported: blockers.length === 0, blockers };
    if (!native.copySafety.supported) {
      for (const candidate of native.candidates) {
        if (candidate.status !== 'convert') continue;
        candidate.status = 'keep';
        candidate.reasons.push({ code: 'legacy-copy-preservation-unverified',
          message: '整条时间线的副本无法保证保留；预览已列出阻止转换的片段与原因，本次不创建副本。' });
      }
    }
    const previewId = `legacy-preview-${randomUUID()}`;
    const body = { schemaVersion: 1 as const, previewId, createdAt: new Date().toISOString(), request, native, bindings,
      summary: { convert: native.candidates.filter(item => item.status === 'convert').length, keep: native.candidates.filter(item => item.status === 'keep').length } };
    const preview: Preview = { ...body, fingerprint: digest(body) };
    await atomicJson(this.store.path(`.scratch/${previewId}.json`), preview);
    return { previewId, expectedPreviewFingerprint: preview.fingerprint, scope: request.scope, timelineId: request.timelineId,
      name: native.name, candidates: native.candidates, summary: preview.summary, copySafety: native.copySafety, limits: native.limits,
      originalPreserved: true, execution: 'duplicate-timeline-only', requiresExplicitConversion: true };
  }

  async convert(input: unknown, context: { taskId: string; signal?: AbortSignal }) {
    const request = legacyConvertSchema.parse(input), requestHash = digest(request);
    const preview = await readFile(this.store.path(`.scratch/${request.previewId}.json`), 'utf8').then(text => JSON.parse(text) as Preview)
      .catch(() => { throw new BridgeError('LEGACY_PREVIEW_MISSING', '迁移预览不存在，请先重新运行预览。'); });
    const { fingerprint, ...body } = preview;
    assert(preview.schemaVersion === 1 && preview.previewId === request.previewId && digest(body) === fingerprint
      && fingerprint === request.expectedPreviewFingerprint, 'VERSION_CONFLICT', '迁移预览已改变，请重新审核范围与限制。');
    assert(preview.summary.convert > 0, 'UNSUPPORTED_TIMELINE_ITEM', '预览中没有可完整转换的旧生成器，原时间线保持原状。',
      { candidates: preview.native.candidates, copySafety: preview.native.copySafety });
    assert(preview.summary.convert <= 20, 'INVALID_REQUEST', '请按预览选择最多 20 个旧生成器分批转换。');
    return this.store.withLock('legacy-conversion', async () => {
      const task = (await this.store.read()).jobs[context.taskId];
      assert(task, 'TASK_MISSING', '旧生成器转换需要持久桥接任务。');
      let journal = task.journal?.legacy as Journal | undefined;
      if (journal) assert(journal.requestHash === requestHash && journal.previewId === preview.previewId, 'IDEMPOTENCY_CONFLICT', '已有转换任务使用了不同的预览或参数。');
      if (journal?.result) return journal.result;
      if (!journal?.nativeStarted) assert(preview.native.copySafety?.supported === true, 'UNSUPPORTED_TIMELINE_ITEM',
        '预览未通过整条时间线的保留检查，请重新预览；未创建副本或导入媒体。', { copySafety: preview.native.copySafety });
      const save = async (value: Journal, stage: 'preparing' | 'validating' | 'applying', message: string) => {
        await this.store.mutate(catalog => {
          const job = catalog.jobs[context.taskId]; assert(job, 'TASK_MISSING', '转换任务不存在。');
          job.journal = { ...job.journal, legacy: value }; job.phase = stage;
          job.progress = { completed: 0, total: preview.summary.convert, stage: message }; job.updatedAt = new Date().toISOString();
        });
      };
      if (!journal) {
        assert(!context.signal?.aborted, 'CANCELLED', '转换已取消，尚未修改 Resolve。');
        const catalog = await this.store.read();
        for (const proof of Object.values(preview.bindings)) {
          assert(digest(catalog.bindings[proof.binding.id]) === digest(proof.binding)
            && digest(catalog.artifacts[proof.artifact.id]) === digest(proof.artifact), 'VERSION_CONFLICT', '预览后的旧关联或视频版本已改变，未创建副本。');
        }
        const replacements = Object.entries(preview.bindings).map(([oldBindingId, proof]): Replacement => {
          const artifactId = `artifact-${randomUUID()}`, bindingId = `binding-${randomUUID()}`;
          const relativePath = `artifacts/${artifactId}/${basename(proof.artifact.relativePath)}`;
          const artifact = { ...proof.artifact, id: artifactId, relativePath, createdAt: new Date().toISOString(),
            copiedFrom: { sourceId: proof.binding.sourceId, artifactId: proof.artifact.id, sha256: proof.artifact.sha256 } };
          return { oldBindingId, oldMediaPoolItemId: proof.binding.resolve.mediaPoolItemId, sourceId: proof.binding.sourceId,
            bindingId, artifactId, artifact, filePath: this.store.artifactPath(relativePath), sha256: artifact.sha256, outputSpec: artifact.spec,
            metadata: { 'motionharness.bridge': JSON.stringify({ schemaVersion: 1, bindingId, sourceId: proof.binding.sourceId, artifactId }) } };
        });
        journal = { schemaVersion: 1, requestHash, previewId: preview.previewId, replacements,
          nativeJournal: `.scratch/legacy-native-${digest(context.taskId).slice(7)}.json`, nativeToken: randomUUID() };
        await save(journal, 'preparing', '准备独立的视频与关联');
      }
      if (!journal.nativeStarted) {
        assert(!context.signal?.aborted, 'CANCELLED', '转换已取消，尚未修改 Resolve。');
        for (const replacement of journal.replacements) {
          const original = preview.bindings[replacement.oldBindingId]!;
          const sourcePath = this.store.artifactPath(original.artifact.relativePath);
          assert(await fileDigest(sourcePath) === replacement.sha256 && await fileDigest(original.nativePath) === replacement.sha256,
            'ARTIFACT_CHANGED', '旧视频在预览后发生变化，未修改 Resolve。');
          await mkdir(dirname(replacement.filePath), { recursive: true });
          try { await copyFile(sourcePath, replacement.filePath, constants.COPYFILE_EXCL); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
          assert(await fileDigest(replacement.filePath) === replacement.sha256 && (await stat(replacement.filePath)).size === replacement.artifact.bytes,
            'ARTIFACT_CHANGED', '转换副本未通过字节校验。');
        }
        assert(!context.signal?.aborted, 'CANCELLED', '转换已取消，尚未修改 Resolve。');
        journal.nativeStarted = true;
        await save(journal, 'applying', '在复制时间线中转换旧生成器');
      }
      // Repeating an interrupted call addresses the same durable native journal.
      // The native boundary never starts a second DuplicateTimeline for it.
      const native = journal.nativeResult ?? await this.host.call<NativeResult>('legacy_convert', {
        ...preview.request, expectedFingerprint: preview.native.fingerprint,
        convertItemIds: preview.native.candidates.filter(item => item.status === 'convert').map(item => item.itemId),
        name: request.name,
        replacements: journal.replacements.map(({ artifact: _artifact, ...replacement }) => replacement),
        nativeJournal: this.store.path(journal.nativeJournal), nativeToken: journal.nativeToken,
      });
      journal.nativeResult = native;
      await save(journal, 'validating', '核对新关联与原时间线');
      assert(native.originalPreserved && native.structuralVerified && native.originalTimelineId === preview.request.timelineId
        && native.timelineId !== native.originalTimelineId && native.mappings.length === preview.summary.convert
        && new Set(native.mappings.map(item => item.oldItemId)).size === preview.summary.convert
        && new Set(native.mappings.map(item => item.newItemId)).size === preview.summary.convert
        && native.mappings.every(item => item.newItemId !== item.oldItemId && item.newItemId !== item.copiedItemId
          && preview.native.candidates.some(candidate => candidate.status === 'convert' && candidate.itemId === item.oldItemId)),
      'APPLY_OUTCOME_UNKNOWN', '转换读回没有完整证明原时间线、区间与属性保留，请核对原任务。', { nativeJournal: journal.nativeJournal });
      const replacements = journal.replacements;
      await this.store.mutate(catalog => {
        for (const replacement of replacements) {
          const original = preview.bindings[replacement.oldBindingId]!;
          assert(digest(catalog.bindings[original.binding.id]) === digest(original.binding)
            && digest(catalog.artifacts[original.artifact.id]) === digest(original.artifact), 'APPLY_OUTCOME_UNKNOWN', '转换期间旧记录发生变化，未覆盖任何关联。');
          const media = native.media.find(item => item.metadata['motionharness.bridge'] === replacement.metadata['motionharness.bridge']);
          assert(media && media.mediaPoolItemId !== replacement.oldMediaPoolItemId && media.path === replacement.filePath
            && digest(media.scope) === digest(preview.request.scope), 'APPLY_OUTCOME_UNKNOWN', '普通视频没有读回独立的媒体身份。');
          assert(native.mappings.filter(item => item.oldBindingId === replacement.oldBindingId).every(item => item.bindingId === replacement.bindingId
            && item.mediaPoolItemId === media.mediaPoolItemId), 'APPLY_OUTCOME_UNKNOWN', '新旧实例映射与新关联不一致。');
          assert(!catalog.bindings[replacement.bindingId] && !catalog.artifacts[replacement.artifactId], 'APPLY_OUTCOME_UNKNOWN', '新关联身份已被占用，未覆盖。');
          catalog.artifacts[replacement.artifactId] = replacement.artifact;
          catalog.bindings[replacement.bindingId] = { id: replacement.bindingId, sourceId: replacement.sourceId,
            resolve: { ...preview.request.scope, mediaPoolItemId: media.mediaPoolItemId }, revision: 1,
            state: replacement.artifact.verification === 'manual-pinned' ? 'manual-pinned'
              : replacement.artifact.verification === 'bridge-verified' && replacement.artifact.receipt && replacement.artifact.media.validation?.fullDecode
                ? replacement.artifact.purpose === 'final' ? 'ready-final' : 'ready-preview'
                : replacement.artifact.verification === 'observed-public-state' && replacement.artifact.purpose === 'preview' ? 'ready-preview' : 'version-unverified',
            artifactId: replacement.artifactId, appliedContentVersion: replacement.artifact.contentVersion, lastReadback: media, createdAt: new Date().toISOString() };
        }
        const result = { ...native, previewId: preview.previewId, applied: true,
          bindings: replacements.map(item => ({ oldBindingId: item.oldBindingId, bindingId: item.bindingId, artifactId: item.artifactId })) };
        journal!.result = result;
        const job = catalog.jobs[context.taskId]!;
        job.journal = { ...job.journal, legacy: journal }; job.progress = { completed: preview.summary.convert, total: preview.summary.convert, stage: '隔离副本转换完成；请对照画面后使用' };
      });
      return journal.result!;
    });
  }
}
