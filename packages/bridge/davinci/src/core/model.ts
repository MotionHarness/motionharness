import { z } from 'zod';
import { digest } from './hash.js';

export const fpsSchema = z.strictObject({ num: z.number().int().positive().max(240000), den: z.number().int().positive().max(10000) }).transform(({ num, den }) => { let a = num, b = den; while (b) [a, b] = [b, a % b]; return { num: num / a, den: den / a }; });
export const scopeSchema = z.strictObject({ databaseId: z.string().min(1), projectId: z.string().min(1) });
export const outputSpecSchema = z.strictObject({
  width: z.number().int().positive().max(8192), height: z.number().int().positive().max(8192),
  fps: fpsSchema, startFrame: z.number().int().nonnegative().safe(), frameCount: z.number().int().positive().safe(),
  quality: z.enum(['balanced', 'high', 'master']).default('high'),
  color: z.literal('sdr-rec709').default('sdr-rec709'), alpha: z.enum(['none', 'straight']).default('none'),
  format: z.enum(['mp4', 'mov']).optional(), codec: z.enum(['h264', 'prores-4444', 'prores-4444-xq']).optional(),
}).superRefine((spec, context) => {
  const format = spec.format ?? 'mp4', codec = spec.codec ?? (format === 'mov' ? 'prores-4444' : 'h264');
  if (format === 'mp4' && (codec !== 'h264' || spec.alpha !== 'none') || format === 'mov' && codec === 'h264') context.addIssue({ code: 'custom', message: '透明视频使用 MOV / ProRes 4444；MP4 使用 H.264。' });
});
export type OutputSpec = z.infer<typeof outputSpecSchema>;

/** Older artifacts omitted the MP4/codec defaults; compare their output meaning. */
export function sameOutputSpec(a: OutputSpec, b: OutputSpec) {
  const normalized = (spec: OutputSpec) => ({ ...spec, format: spec.format ?? 'mp4',
    codec: spec.codec ?? (spec.format === 'mov' ? 'prores-4444' : 'h264') });
  return digest(normalized(a)) === digest(normalized(b));
}

export type Scope = z.infer<typeof scopeSchema>;
export type Observation = {
  contentVersion: string; coverage: 'observed-public-state' | 'public-package-v1'; cliVersion: string; sdkVersion: string;
  projectTitle?: string;
  settings: { width: number; height: number; fps: number; duration: number }; audioPresent: boolean; observedAt: string;
  packageEvidence?: { contentHash: string; documentHash: string; fileCount: number; scheme: 'public-vmg-v1' };
  runtimeIdentity?: string; // Stable toolchain and actual host build, independent of session lifetime.
  sessionIdentity?: string; // Used only to verify an uninterrupted render observation.
};
export type Source = { id: string; name: string; locator: string; revision: number; createdAt: string; observation?: Observation };
export type MediaInfo = { width: number; height: number; fps: { num: number; den: number }; frameCount: number; audioStreams: number; codec: string; container?: 'mp4' | 'mov';
  color?: { space: string; transfer: string; primaries: string; range: string };
  validation?: { fullDecode: true; constantFrameRate: true; alpha: 'none' | 'straight'; firstTimestamp: number; lastTimestamp: number; pixelFormat: string } };
export type Artifact = {
  id: string; sourceId: string; relativePath: string; sha256: string; bytes: number; spec: OutputSpec; media: MediaInfo;
  origin: 'bridge-render' | 'manual'; purpose: 'preview' | 'final'; contentVersion?: string;
  verification: 'observed-public-state' | 'bridge-verified' | 'unverified' | 'manual-pinned'; createdAt: string;
  receipt?: { taskId: string; cliResult: Record<string, unknown>; before: Observation; after: Observation; runtimeIdentity?: string; completedAt: string };
  copiedFrom?: { sourceId: string; artifactId: string; sha256: string };
};
export type BindingState = 'unbound' | 'ready-preview' | 'ready-final' | 'manual-pinned' | 'version-unverified' | 'stale' | 'rendering' | 'source-missing' | 'unsupported' | 'failed';
export type Binding = {
  id: string; sourceId: string; resolve: Scope & { mediaPoolItemId: string }; revision: number; state: BindingState;
  mediaRelativePath?: string; // Stable per-binding playback file; artifacts remain immutable history.
  artifactId?: string; appliedContentVersion?: string; lastReadback?: ResolveMedia; createdAt: string;
};
export type TimelineItem = {
  id: string; timelineId: string; track: number; startFrame: number; endFrame: number;
  sourceIn: number; sourceOut: number; mediaPoolItemId: string | null; unsupported: string[];
  kind?: string; speed?: Record<string, unknown> | null; properties?: Record<string, unknown> | null; fades?: Record<string, unknown> | null; otioHash?: string | null;
  sourceStartTime?: number | null; sourceEndTime?: number | null;
  intrinsicEntry?: { schemaVersion: number; identity: Scope & { workspaceKey: string; sourceId: string; bindingId: string; mediaPoolItemId: string }; graphFingerprint: string };
};
export type ResolveMedia = {
  scope: Scope; projectName?: string; mediaPoolItemId: string; path: string; metadata: Record<string, string>;
  // media_identity leaves usages unscanned; only mediaUsages populates them.
  // The fingerprint always describes the original media, independently of cuts.
  uses: TimelineItem[]; usageScanComplete: boolean; fingerprint: string;
  clipProperties?: Record<string, unknown>; playbackPolicy?: Record<string, unknown>;
};
export type ResolveSelection = {
  scope: Scope | null; timelineId: string | null; selectedCount: number; fingerprint: string;
  item: { id: string; name: string; mediaPoolItemId: string | null; bridgeMetadata: string | null } | null;
};
export type Timeline = {
  scope: Scope; timelineId: string; name: string; fps: { num: number; den: number }; startFrame: number; endFrame: number;
  items: TimelineItem[]; complete: boolean; unsupported: string[]; fingerprint: string;
  dropFrame?: boolean;
  playbackPolicy?: Record<string, unknown>; projectSettingsHash?: string; audioItems?: number; missingMedia?: string[];
  resolution?: { width: number; height: number };
  videoTracks?: { index: number; locked: boolean; enabled: boolean }[];
  colorPolicy?: { supported: boolean; science: string; timeline: string; output: string };
};
export type JobPhase = 'queued' | 'preparing' | 'rendering' | 'validating' | 'applying' | 'completed' | 'failed' | 'cancelled' | 'outcome-unknown';
export const terminalPhases: JobPhase[] = ['completed', 'failed', 'cancelled', 'outcome-unknown'];
export type Job = {
  id: string; operation: 'send' | 'update' | 'restore' | 'sync' | 'insert' | 'adopt' | 'apply' | 'render' | 'export' | 'duplicate' | 'prepare' | 'legacy-convert'; request: Record<string, unknown>; phase: JobPhase;
  createdAt: string; updatedAt: string; workerPid?: number; cancelRequested: boolean;
  progress: { completed: number; total: number; stage: string }; results: Record<string, unknown>[];
  error?: ReturnType<typeof import('./errors.js').errorResult>;
  journal?: Record<string, unknown>; resolveJobId?: string;
};
export type PreflightReceipt = { id: string; createdAt: string; request: z.infer<typeof preflightSchema>; fingerprint: string; timelineFingerprint: string;
  playbackPolicy?: Record<string, unknown>; bindings: { bindingId: string; revision: number; sourceId: string; contentVersion: string; artifactId: string; sha256: string; state: BindingState }[] };
export type Catalog = {
  schemaVersion: 1; revision: number; sources: Record<string, Source>; bindings: Record<string, Binding>;
  artifacts: Record<string, Artifact>; jobs: Record<string, Job>;
  idempotency: Record<string, { hash: string; result: Record<string, unknown>; selectionHash?: string }>;
  receipts?: Record<string, PreflightReceipt>;
};
export const idempotencySchema = z.string().min(1).max(200).refine(key => !['__proto__', 'constructor', 'prototype'].includes(key), '不支持保留的对象属性名。');
export const bindSchema = z.strictObject({
  projectPath: z.string().min(1), name: z.string().min(1).max(160).optional(),
  resolve: scopeSchema.extend({ mediaPoolItemId: z.string().min(1) }).optional(), idempotencyKey: idempotencySchema,
});
export const syncSchema = z.strictObject({
  targets: z.array(z.strictObject({ bindingId: z.string().min(1), expectedRevision: z.number().int().positive(), expectedContentVersion: z.string().min(1), expectedMediaFingerprint: z.string().min(1).optional() })).min(1).max(100),
  outputSpec: outputSpecSchema, purpose: z.enum(['preview', 'final']).default('preview'), idempotencyKey: idempotencySchema,
  preserveSourceRange: z.boolean().default(false),
});
export const renderSchema = z.strictObject({ sourceId: z.string().min(1), expectedContentVersion: z.string().min(1), outputSpec: outputSpecSchema, purpose: z.enum(['preview', 'final']).default('final'), idempotencyKey: idempotencySchema });
export const prepareSchema = z.strictObject({ targets: z.array(syncSchema.shape.targets.element.extend({ outputSpec: outputSpecSchema })).min(1).max(100),
  purpose: z.enum(['preview', 'final']).default('final'), preserveSourceRange: z.boolean().default(false), idempotencyKey: idempotencySchema });
export const adoptSchema = z.strictObject({
  sourceId: z.string().min(1), filePath: z.string().min(1), outputSpec: outputSpecSchema,
  policy: z.enum(['unverified', 'manual-pinned', 'verify-recorded']), recordedArtifactId: z.string().min(1).optional(), idempotencyKey: idempotencySchema,
});
export const insertSchema = z.strictObject({
  sourceId: z.string().min(1), artifactId: z.string().min(1), scope: scopeSchema,
  timelineId: z.string().min(1), expectedTimelineFingerprint: z.string().min(1),
  track: z.number().int().positive(), recordFrame: z.number().int().nonnegative().safe(),
  sourceIn: z.number().int().nonnegative().safe(), sourceOut: z.number().int().positive().safe(),
  idempotencyKey: idempotencySchema,
});
export const relinkSchema = z.strictObject({ sourceId: z.string().min(1), projectPath: z.string().min(1), expectedRevision: z.number().int().positive(), expectedContentVersion: z.string().min(1), idempotencyKey: idempotencySchema });
export const applyArtifactSchema = z.strictObject({ bindingId: z.string().min(1), artifactId: z.string().min(1), expectedRevision: z.number().int().positive(),
  expectedMediaFingerprint: z.string().min(1).optional(), idempotencyKey: idempotencySchema });
const duplicateDestination = { projectPath: z.string().min(1), expectedContentVersion: z.string().min(1), name: z.string().min(1).max(160).optional(), idempotencyKey: idempotencySchema };
export const duplicateSchema = z.union([
  z.strictObject({ ...duplicateDestination, sourceId: z.string().min(1) }),
  z.strictObject({ ...duplicateDestination, sourceId: z.string().min(1).optional(), bindingId: z.string().min(1), expectedRevision: z.number().int().positive(),
    timelineId: z.string().min(1), itemId: z.string().min(1), expectedTimelineFingerprint: z.string().min(1), expectedMediaFingerprint: z.string().min(1) }),
]);
export const exportOutputSchema = z.strictObject({ filePath: z.string().min(1), width: z.number().int().positive().max(8192), height: z.number().int().positive().max(8192), fps: fpsSchema,
  format: z.literal('mp4').default('mp4'), codec: z.literal('H264').default('H264'), quality: z.enum(['High', 'Best']).default('Best'), color: z.literal('sdr-rec709').default('sdr-rec709'), mediaPolicy: z.literal('originals').default('originals') });
export const preflightSchema = z.strictObject({ scope: scopeSchema, timelineId: z.string().min(1), range: z.strictObject({ startFrame: z.number().int().nonnegative().safe(), endFrame: z.number().int().positive().safe() }), output: exportOutputSchema,
  manualPolicy: z.enum(['latest-only', 'allow-pinned']).default('latest-only') });
export const exportSchema = z.strictObject({ receiptId: z.string().min(1), idempotencyKey: idempotencySchema });
export const reconcileSchema = z.strictObject({ taskId: z.string().min(1), action: z.enum(['check', 'resume', 'keep-original']).default('check') });
export const previewSchema = z.union([
  z.strictObject({ sourceId: z.string().min(1), timeSeconds: z.number().nonnegative(), expectedContentVersion: z.string().min(1) }),
  z.strictObject({ scope: scopeSchema, timelineId: z.string().min(1), frame: z.number().int().nonnegative().safe(), expectedTimelineFingerprint: z.string().min(1) }),
]);

// Human-facing commands freeze the requested options in the durable task before
// inspection or rendering starts, so callers receive an acknowledgement promptly.
export const bridgeExportSchema = z.strictObject({
  format: z.enum(['mp4', 'mov']).optional(), codec: z.enum(['h264', 'prores-4444', 'prores-4444-xq']).optional(),
  alpha: z.enum(['none', 'straight']).optional(), quality: z.enum(['balanced', 'high', 'master']).optional(),
  width: z.number().int().positive().max(8192).optional(), height: z.number().int().positive().max(8192).optional(),
  fps: z.number().positive().max(240).optional(), start: z.number().nonnegative().optional(), duration: z.number().positive().optional(),
});
export const sendSchema = z.strictObject({
  projectPath: z.string().min(1), name: z.string().min(1).max(160).optional(),
  export: bridgeExportSchema.optional(), outputSpec: outputSpecSchema.optional(),
  scope: scopeSchema.optional(), timelineId: z.string().min(1).optional(),
  track: z.number().int().positive().optional(), recordFrame: z.number().int().nonnegative().safe().optional(),
  expectedTimelineFingerprint: z.string().min(1).optional(), expectedContentVersion: z.string().min(1).optional(),
  idempotencyKey: idempotencySchema,
});
export const updateSchema = z.strictObject({ bindingId: z.string().min(1),
  export: bridgeExportSchema.optional(), outputSpec: outputSpecSchema.optional(),
  expectedRevision: z.number().int().positive().optional(), expectedContentVersion: z.string().min(1).optional(),
  expectedMediaFingerprint: z.string().min(1).optional(), idempotencyKey: idempotencySchema,
});
export const actionPrepareSchema = z.discriminatedUnion('operation', [
  sendSchema.omit({ expectedTimelineFingerprint: true, expectedContentVersion: true }).extend({ operation: z.literal('send') }),
  z.strictObject({ operation: z.literal('update'), bindingId: z.string().min(1), idempotencyKey: idempotencySchema }),
]);
export const associationRestoreSchema = z.strictObject({ associationOnly: z.literal(true), bindingId: z.string().min(1),
  expectedRevision: z.number().int().positive(), expectedMediaFingerprint: z.string().min(1), idempotencyKey: idempotencySchema });
export const restoreSchema = z.union([applyArtifactSchema, associationRestoreSchema]);
