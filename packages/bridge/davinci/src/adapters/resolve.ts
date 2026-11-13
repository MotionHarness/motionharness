import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import { BridgeError } from '../core/errors.js';
import type { ResolveMedia, ResolveSelection, Scope, Timeline, TimelineItem } from '../core/model.js';
import { parseJson, run } from './process.js';

const scoped = (scope: Scope): Scope => ({ databaseId: scope.databaseId, projectId: scope.projectId });

export function defaultResolvePython() {
  if (process.env.MH_BRIDGE_PYTHON) return process.env.MH_BRIDGE_PYTHON;
  const builtin = '/Applications/DaVinci Resolve/DaVinci Resolve.app/Contents/Applications/ResolvePython';
  return process.platform === 'darwin' && existsSync(builtin) ? builtin : 'python3';
}

export class ResolveAdapter {
  constructor(readonly python = defaultResolvePython(), readonly script = process.env.MH_BRIDGE_RESOLVE_SCRIPT ?? fileURLToPath(new URL('../resolve_rpc.py', import.meta.url))) {}
  async call<T = Record<string, unknown>>(operation: string, params: Record<string, unknown> = {}): Promise<T> {
    // Read-only screenshots/LUT inspection also select a native UI context. Serialize our
    // scripting calls across workspaces; this does not lock out Resolve or official MCP.
    const directory = process.env.MH_BRIDGE_STATE_DIR ?? join(process.cwd(), '.tmp', 'bridge-davinci');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const release = await lockfile.lock(join(directory, 'context'), { realpath: false, stale: 15000, update: 3000, retries: { retries: 600, minTimeout: 50, maxTimeout: 100 } });
    let result;
    // Structural operations include native OTIO and per-item color readbacks.
    // A short monitoring timeout must not interrupt an insertion's readback.
    const timeoutMs = (operation === 'duplicate_instance' && params.recover !== 'check' || operation === 'legacy_convert') ? 15 * 60_000
      : ['discover', 'selection', 'render_status', 'cancel_render', 'finish_render', 'find_render'].includes(operation) ? 30000 : 120000;
    try { result = await run(this.python, [this.script], { input: { operation, params }, timeoutMs }); }
    finally { await release(); }
    const response = parseJson(result.stdout) as { ok: boolean; result?: T; error?: { code: string; message: string; details?: Record<string, unknown> } };
    if (!response.ok) {
      const code = response.error?.code ?? 'RESOLVE_ERROR';
      const next: Record<string, string> = {
        VERSION_CONFLICT: '确认当前工程，重新读取 inspect / timeline；结果不明时先用 recover 核对原任务。',
        TARGET_LOCKED: '解锁目标视频轨，重新读取时间线指纹后提交。',
        TARGET_OCCUPIED: '选择空闲的轨道区间或新的输出文件位置，重新读取目标状态。',
        RESOLVE_BUSY: '等待当前渲染结束后重新检查；不要取消其他控制端的任务。',
        UNSUPPORTED_TIMELINE_ITEM: '按详情处理音频、变速、嵌套或未支持效果，再重新检查支持范围。',
        PLAYBACK_POLICY_UNVERIFIED: '核对该素材的代理及优化媒体状态；桥接支持原生 None、Smart、User 缓存，不自动改动工程设置。',
        APPLY_OUTCOME_UNKNOWN: '保留原 taskId，用 recover/check 核对实际媒体与原生队列，不要直接重复创建。',
        RECOVERY_CONFLICT: '保留原清单和产物，核对实际身份及修改后再恢复。',
      };
      throw new BridgeError(code, response.error?.message ?? 'Resolve 调用失败。', 'resolve', false, response.error?.details, next[code] ?? '启动 Resolve Studio 并启用本机外部脚本访问；按错误详情处理工程或对象冲突。');
    }
    return response.result as T;
  }
  capabilities() { return this.call('discover'); }
  selection() { return this.call<ResolveSelection>('selection'); }
  inspector(params: Record<string, unknown>) { return this.call('inspector', params); }
  media(scope: Scope, mediaPoolItemId: string) { return this.call<ResolveMedia>('media_identity', { scope: scoped(scope), mediaPoolItemId }); }
  // Only operations that inspect or change timeline instances need this scan.
  mediaUsages(scope: Scope, mediaPoolItemId: string) { return this.call<ResolveMedia>('media', { scope: scoped(scope), mediaPoolItemId }); }
  findImport(scope: Scope, filePath: string) { return this.call<ResolveMedia | null>('find_import', { scope: scoped(scope), filePath }); }
  timeline(scope: Scope, timelineId: string) { return this.call<Timeline>('timeline', { scope: scoped(scope), timelineId }); }
  bind(scope: Scope, mediaPoolItemId: string, metadata: Record<string, string>, expectedFingerprint: string) {
    return this.call<ResolveMedia>('bind', { scope: scoped(scope), mediaPoolItemId, metadata, expectedFingerprint });
  }
  replace(scope: Scope, mediaPoolItemId: string, filePath: string, expectedFingerprint: string, metadata: Record<string, string>, offlineRepair?: { sha256: string; previousPath: string }, publication?: { sourcePath: string; sha256: string; previousSha256?: string }) {
    return this.call<ResolveMedia>('replace', { scope: scoped(scope), mediaPoolItemId, filePath, expectedFingerprint, metadata, offlineRepair, publication });
  }
  insert(params: Record<string, unknown>) { return this.call<{ media: ResolveMedia; item: TimelineItem }>('insert', params); }
  preview(scope: Scope, timelineId: string, frame: number, expectedFingerprint: string, outputPath: string) {
    return this.call<{ origin: 'resolve-composite'; timelineId: string; frame: number; timecode: string; fingerprint: string; uiRestored: boolean; mediaPolicy?: string }>('preview', { scope: scoped(scope), timelineId, frame, expectedFingerprint, outputPath, mediaPolicy: 'originals' });
  }
  createRender(params: Record<string, unknown>) { return this.call<{ jobId: string; job: Record<string, unknown>; jobFingerprint: string }>('create_render', params); }
  startRender(scope: Scope, timelineId: string, jobId: string, expectedFingerprint: string, expectedJobFingerprint?: string) { return this.call('start_render', { scope: scoped(scope), timelineId, jobId, expectedFingerprint, expectedJobFingerprint }); }
  renderStatus(scope: Scope, jobId: string, expectedJobFingerprint?: string) { return this.call('render_status', { scope: scoped(scope), jobId, expectedJobFingerprint }); }
  cancelRender(scope: Scope, jobId: string, expectedJobFingerprint?: string) { return this.call('cancel_render', { scope: scoped(scope), jobId, expectedJobFingerprint }); }
  finishRender(scope: Scope, jobId: string, playbackPolicy: Record<string, unknown>) { return this.call('finish_render', { scope: scoped(scope), jobId, playbackPolicy }); }
  exportReferences(params: Record<string, unknown>) { return this.call<{ frames: { frame: number; index: number; filePath: string }[] }>('export_references', params); }
  findRender(scope: Scope, filePath: string, expected?: Record<string, unknown>) { return this.call<{ jobId: string; status: Record<string, unknown>; jobFingerprint: string } | null>('find_render', { scope: scoped(scope), filePath, expected }); }
  findBinding(scope: Scope, bindingId: string) { return this.call<ResolveMedia | null>('find_binding', { scope: scoped(scope), bindingId }); }
}
