import { ZodError } from 'zod';

export class BridgeError extends Error {
  constructor(
    public code: string,
    message: string,
    public stage = 'request',
    public retryable = false,
    public details: Record<string, unknown> = {},
    public nextStep = '检查请求参数并重试。',
  ) { super(message); }
}

export function errorResult(error: unknown) {
  const fsCode = (error as NodeJS.ErrnoException | undefined)?.code;
  const filesystem = fsCode === 'ENOSPC' || fsCode === 'EDQUOT' ? new BridgeError('DISK_FULL', '工作目录或输出磁盘空间不足，旧有效产物已保留。', 'storage', true, {}, '释放磁盘空间后查询原 taskId，使用 recover 核对已完成步骤。')
    : fsCode === 'EACCES' || fsCode === 'EPERM' ? new BridgeError('PERMISSION_DENIED', '无法访问指定工程或输出位置。', 'storage', false, {}, '检查该目录的读写权限，保留现有清单与产物。') : undefined;
  const e = error instanceof BridgeError ? error : filesystem ?? (error instanceof ZodError ? new BridgeError('INVALID_REQUEST', '输入或适配契约校验失败。', 'validation', false, { issues: error.issues }) : new BridgeError('INTERNAL_ERROR', error instanceof Error ? error.message : String(error)));
  return { code: e.code, message: e.message, stage: e.stage, retryable: e.retryable, details: e.details, nextStep: e.nextStep };
}

export function assert(condition: unknown, code: string, message: string, details: Record<string, unknown> = {}): asserts condition {
  const next: Record<string, string> = {
    VERSION_CONFLICT: '重新读取 inspect / timeline，并使用新的预期版本和幂等键提交；结果不明时先 recover 核对。',
    PREFLIGHT_STALE: '重新准备源素材并运行 preflight，使用新的 receiptId 导出。',
    OUTPUT_SPEC_MISMATCH: '保持已应用视频的尺寸、帧率及帧区间；源时长改变时可明确选择 preserveSourceRange，其他剪辑调整通过 Resolve 完成。',
    OUTPUT_PIXEL_MISMATCH: '保留实际输出和 export-checks 参考图片，核对原始媒体与合成画面；处理差异后为新输出位置重新预检。',
    RECOVERY_CONFLICT: '保留清单和原任务，检查实际媒体、任务 ID 与剪辑位置；不要使用旧参数重新创建对象。',
    OFX_SOURCE_STALE: '选中要编辑的视频，从固定菜单使用「编辑工程」或「更新到达芬奇」；不要把旧路径自动转到最新工程。',
    SOURCE_MISSING: '恢复源目录，或通过 relink 指定内容指纹一致的新目录。',
    ARTIFACT_CHANGED: '恢复该不可变产物，或校验并接收新视频后显式应用。',
    TARGET_OCCUPIED: '选择新的输出文件或空闲轨道区间，并重新读取目标状态。',
    VERSION_UNVERIFIED: '使用 Bridge 发起并记录的渲染，或显式采用 manual-pinned 及 allow-pinned 策略。',
    BUILD_FAILED: '通过公开 mh inspect 查看源码诊断，修复编译、缺失素材或保存问题；需要迁移时先执行公开的迁移流程，再重新检查。',
    AUDIO_UNSUPPORTED: '首版仅桥接无音频画面；请将声音保留在独立的 Resolve 音轨流程中。',
    PACKAGE_TOO_LARGE: '保留原工程，拆分源工程或减少公开包携带的素材后重新检查；上限为展开 8 GiB、单清单或文档 32 MiB。',
  };
  if (!condition) throw new BridgeError(code, message, 'validation', false, details, next[code]);
}
