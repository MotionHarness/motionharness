import type { ExportFrameMetrics } from '@motionharness/core/export-performance';
export interface PerformanceBatch {
  frames: ExportFrameMetrics[];
  stages: Record<string, number>;
  encoder?: Record<string, unknown>;
  diagnosticError?: string;
}
/** Low-frequency delivery; no per-frame I/O, extra frames or encoder flushes. */
export class ExportRecorder {
  private readonly origin = performance.now();
  private readonly frames = new Map<number, ExportFrameMetrics>();
  private readonly dirty = new Set<number>();
  private readonly stages: Record<string, number> = {};
  private encoder?: Record<string, unknown>;
  private failure?: string;
  private sending: Promise<void> = Promise.resolve();
  private busy = false;
  private readonly timer: ReturnType<typeof setInterval>;
  constructor(private readonly start: number, private readonly fps: number, private readonly send: (batch: PerformanceBatch) => Promise<void>) {
    this.timer = setInterval(() => { if (!this.busy) void this.flush(); }, 500);
  }
  now() { return performance.now() - this.origin; }
  frame(index: number, values: Partial<ExportFrameMetrics>) {
    const row = this.frames.get(index) ?? { index, time: this.start + index / this.fps };
    Object.assign(row, values); this.frames.set(index, row); this.dirty.add(index);
  }
  config(value: Record<string, unknown>) { this.encoder = value; }
  duration(name: string, ms: number, index?: number) {
    this.stages[name] = (this.stages[name] ?? 0) + ms;
    if (index !== undefined) this.frame(index, { [name]: ((this.frames.get(index)?.[name as keyof ExportFrameMetrics] as number) ?? 0) + ms });
  }
  async measure<T>(name: string, work: () => Promise<T>, index?: number): Promise<T> {
    const begin = performance.now();
    try { return await work(); } finally { this.duration(name, performance.now() - begin, index); }
  }
  sync<T>(name: string, work: () => T, index?: number): T {
    const begin = performance.now();
    try { return work(); } finally { this.duration(name, performance.now() - begin, index); }
  }
  encodedStart(timestamp: number) {
    this.frame(Math.round(timestamp * this.fps), { encodeStartMs: this.now() });
  }
  encoded(timestamp: number, bytes: number, keyFrame: boolean) {
    const index = Math.round(timestamp * this.fps), row = this.frames.get(index), at = this.now();
    this.frame(index, { encodedAtMs: at, encodedBytes: (row?.encodedBytes ?? 0) + bytes, keyFrame,
      ...(row?.encodeStartMs !== undefined ? { encodeLatencyMs: at - row.encodeStartMs } : {}) });
  }
  flush() {
    this.busy = true;
    this.sending = this.sending.then(async () => {
      // Snapshot only when the preceding request finishes; avoid queued large copies.
      const indexes = [...this.dirty];
      for (let offset = 0; offset < Math.max(1, indexes.length); offset += 128) {
        const selected = indexes.slice(offset, offset + 128);
        const frames = selected.map(index => ({ ...this.frames.get(index)! }));
        selected.forEach(index => this.dirty.delete(index));
        try { await this.send({ frames, stages: { ...this.stages }, encoder: this.encoder, diagnosticError: this.failure }); }
        catch (error) { selected.forEach(index => this.dirty.add(index)); this.failure = String(error); break; }
      }
    }).finally(() => { this.busy = false; });
    return this.sending;
  }
  async finish() { clearInterval(this.timer); await this.flush(); }
}
