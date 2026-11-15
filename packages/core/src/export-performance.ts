/** Private diagnostic format. Times are durations unless explicitly page-relative.
 * Host/page clocks are independent. Nested stages and packet latency are not additive. */
export interface ExportFrameMetrics {
  index: number;
  time: number;
  startMs?: number;
  totalMs?: number;
  prepareMs?: number;
  workerIndex?: number;
  queueWaitMs?: number;
  reactMs?: number;
  readyMs?: number;
  captureMs?: number;
  hostCaptureMs?: number;
  decodeMs?: number;
  drawMs?: number;
  submitMs?: number;
  audioMs?: number;
  audioMixMs?: number;
  audioSubmitMs?: number;
  imageReadyMs?: number;
  encodeStartMs?: number;
  encodedAtMs?: number;
  encodeLatencyMs?: number;
  encodedBytes?: number;
  pngBytes?: number;
  sampleCount?: number;
  blendMs?: number;
  keyFrame?: boolean;
}
export interface ExportPerformanceReport {
  format: 'MH_EXPORT_PERFORMANCE_V1';
  id: string;
  createdAt: string;
  status: string;
  context: Record<string, unknown>;
  environment: Record<string, unknown>;
  request: { format: string; width: number; height: number; fps: number; start: number; duration: number; quality: string; codec?:string; alpha?:string; motionBlur?:{shutterAngle:number;samples:number} };
  expectedFrames: number;
  totalMs?: number;
  outputBytes?: number;
  stages: Record<string, number>;
  frames: ExportFrameMetrics[];
  encoder?: Record<string, unknown>;
  error?: string;
  diagnosticError?: string;
}
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Imported reports are data, never trusted code or project commands. */
export function parseExportPerformance(value: unknown, legacySide: 'baseline'|'current' = 'current'): ExportPerformanceReport {
  if (object(value) && value.format === 'MH_EXPORT_BENCHMARK_V1') {
    const plan = object(value.plan) ? value.plan : {};
    const rows = Array.isArray(value.results) ? value.results.filter(row => object(row) && row.side === legacySide && row.valid === true && finite(row.elapsedMs)) as Record<string,unknown>[] : [];
    const times = rows.map(row => row.elapsedMs as number).sort((a,b)=>a-b);
    return parseExportPerformance({
      format:'MH_EXPORT_PERFORMANCE_V1',id:String(value.id??'legacy')+'-'+legacySide,createdAt:'legacy',status:'legacy-summary',
      context:{project:String(value.project??'历史对比报告')+' · '+legacySide,sourceHash:value.sourceHash,documentHash:value.documentHash},
      environment:object(value.environment)?value.environment:{},request:{...(object(plan.request)?plan.request:{}),quality:object(plan.request)?plan.request.quality??'unknown':'unknown'},
      expectedFrames:plan.frameCount,totalMs:times.length?times[Math.floor(times.length/2)]:undefined,stages:{},frames:[],
    });
  }
  if (!object(value) || value.format !== 'MH_EXPORT_PERFORMANCE_V1') throw new Error('不支持的性能报告格式，请导入单次导出性能报告');
  if (typeof value.id !== 'string' || typeof value.createdAt !== 'string' || typeof value.status !== 'string'
    || !object(value.context) || !object(value.environment) || !object(value.request) || !object(value.stages)
    || !Array.isArray(value.frames) || !Number.isSafeInteger(value.expectedFrames) || !finite(value.expectedFrames)
    || value.frames.length > value.expectedFrames) throw new Error('性能报告结构不完整');
  for (const name of ['width','height','fps','duration']) if (!finite(value.request[name]) || value.request[name] === 0) throw new Error('性能报告导出设置无效');
  if (!finite(value.request.start) || typeof value.request.format !== 'string' || typeof value.request.quality !== 'string') throw new Error('性能报告导出设置无效');
  if (value.totalMs !== undefined && !finite(value.totalMs)) throw new Error('性能报告计时无效');
  if (Object.values(value.stages).some(v => !finite(v))) throw new Error('性能报告阶段计时无效');
  const seen = new Set<number>();
  for (const row of value.frames) {
    if (!object(row) || !Number.isSafeInteger(row.index) || !finite(row.index) || row.index >= value.expectedFrames || seen.has(row.index) || !finite(row.time)) throw new Error('性能报告帧号无效或重复');
    seen.add(row.index);
    for (const [key, v] of Object.entries(row)) if (key === 'keyFrame' ? typeof v !== 'boolean' : !finite(v)) throw new Error('性能报告逐帧数据无效');
    const expected = (value.request.start as number) + row.index / (value.request.fps as number);
    if (Math.abs(row.time - expected) > 0.00001) throw new Error('性能报告帧时间与设置不一致');
  }
  return { ...value, frames: [...value.frames].sort((a,b)=>a.index-b.index) } as unknown as ExportPerformanceReport;
}
export function exportReportIssues(a: ExportPerformanceReport, b: ExportPerformanceReport): string[] {
  const issues: string[] = [];
  for (const key of ['sourceHash','documentHash','assetsHash','lockfileHash']) {
    if (!a.context[key] || !b.context[key]) issues.push(`缺少工程指纹：${key}`);
    else if (a.context[key] !== b.context[key]) issues.push(`工程内容不同：${key}`);
  }
  for (const key of ['format','width','height','fps','start','duration','quality','codec','alpha'] as const) if (a.request[key] !== b.request[key]) issues.push(`导出设置不同：${key}`);
  if (a.request.motionBlur?.shutterAngle !== b.request.motionBlur?.shutterAngle || a.request.motionBlur?.samples !== b.request.motionBlur?.samples) issues.push('导出设置不同：motionBlur');
  for (const key of ['os','architecture','machine','browser','sdk']) if (!a.environment[key] || !b.environment[key] || a.environment[key] !== b.environment[key]) issues.push(`环境不同或未记录：${key}`);
  if (a.environment.debug !== b.environment.debug) issues.push('构建模式不同');
  for (const report of [a,b]) {
    if (report.status !== 'completed' || report.diagnosticError || !report.totalMs || report.frames.length !== report.expectedFrames
      || report.frames.some(f => f.totalMs === undefined || (report.request.format === 'mp4' && report.environment.exportPipeline !== 'native-ffmpeg' && f.encodedAtMs === undefined))) {
      issues.push('报告未完成或逐帧采集不完整'); break;
    }
  }
  return issues;
}
